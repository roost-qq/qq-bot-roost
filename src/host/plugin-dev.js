/**
 * 插件远程开发方法：plugin.dev.read / plugin.dev.write
 * ==================================================
 *
 * 场景：远端 AI（通过 MCP 或宿主协议）没有目标机器的文件写入工具时，
 * 也能把自写插件源码送进 `<ROOST_DIR>/plugins/<id>/`，自动热加载并拿到加载结果与工具清单。
 *
 * 安全边界：
 * - `plugin.dev.read` 是 `read` scope；`plugin.dev.write` 是 `manage` scope，且被 MCP 确认策略标记为
 *   高危写（客户端支持时弹真人确认 / 否则要求 confirm:true），因为写插件等于在主进程执行新代码。
 * - 严格防路径穿越、白名单文本后缀、单文件/总量上限、禁写依赖与运行时产物子目录。
 * - **先全量预检，后动磁盘**：任何文件 JSON 非法、JS 语法错误或 index.js 声明 id 与目录不一致，
 *   整批拒绝写入，不留写了一半的插件目录。
 * - 覆盖已有文件前自动备份到 `<data>/plugin-dev-backups/<botId>/<id>/<时间戳>/`（不在插件目录内，避免干扰热重载签名）。
 */
import fs from 'node:fs/promises';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { DIRS } from '../paths.js';
import { suspendPluginWatch } from '../services/plugin-watch.js';
/** 与 ops.ts SAFE_ID 同口径（不含点与斜杠，天然不能路径穿越） */
const SAFE_ID = /^[a-z0-9][a-z0-9_-]{0,63}$/;
/** 可读文本后缀（读源码时） */
const READ_EXTS = new Set(['.js', '.mjs', '.cjs', '.json', '.md', '.txt', '.py', '.yml', '.yaml']);
/** 可写文本后缀（拒绝 .sh/.bat/.ps1/exe 等可执行或脚本包装） */
const WRITE_EXTS = new Set(['.js', '.mjs', '.cjs', '.json', '.md', '.txt', '.py']);
/** 禁写与遍历时跳过的子目录（与热重载忽略项对齐） */
const SKIP_DIRS = new Set(['node_modules', '.git', '.venv', '__pycache__', 'data', 'dist', 'build']);
const MAX_READ_BYTES = 512 * 1024;
const MAX_FILE_BYTES = 256 * 1024;
const MAX_TOTAL_BYTES = 1024 * 1024;
const MAX_FILES = 30;
const MAX_LIST_ITEMS = 500;
function paramError(message) {
    return Object.assign(new Error(message), { name: 'ParamError', code: 'BAD_PARAMS', http: 400 });
}
/** 规范化并校验插件目录内的相对路径；返回 POSIX 风格相对路径 */
export function normalizeRelPath(relInput, allowedExts) {
    const raw = String(relInput ?? '').trim();
    if (!raw || raw.includes('\0'))
        throw paramError('文件相对路径不能为空或含 NUL');
    if (path.isAbsolute(raw) || /^[a-zA-Z]:/.test(raw))
        throw paramError(`不允许绝对路径：${raw}`);
    const rel = raw.replace(/\\/g, '/');
    const parts = rel.split('/');
    if (parts.some((seg) => !seg || seg === '.' || seg === '..')) {
        throw paramError(`相对路径不合法（不能含空段、. 或 ..）：${raw}`);
    }
    if (SKIP_DIRS.has(parts[0])) {
        throw paramError(`不允许写入/读取保留子目录 ${parts[0]}（依赖与运行时产物不属于插件源码）`);
    }
    const ext = path.extname(parts[parts.length - 1]).toLowerCase();
    if (!allowedExts.has(ext)) {
        throw paramError(`不支持的文件后缀 "${ext}"，允许：${[...allowedExts].join(', ')}`);
    }
    return parts.join('/');
}
/** 校验 id 并把相对路径安全拼到插件目录内（双保险：resolve 后必须仍在目录内） */
export function resolveInsidePlugin(pluginsDir, idInput, relInput, allowedExts = READ_EXTS) {
    const id = String(idInput ?? '').trim();
    if (!SAFE_ID.test(id))
        throw paramError(`插件 id 不合法：${id || '(空)'}`);
    const base = path.resolve(pluginsDir, id);
    if (relInput === undefined || relInput === null || relInput === '') {
        return { id, base, file: '', rel: '' };
    }
    const rel = normalizeRelPath(relInput, allowedExts);
    const file = path.resolve(base, rel);
    if (!file.startsWith(base + path.sep))
        throw paramError('路径越界，已拒绝');
    return { id, base, file, rel };
}
/** ESM 语法预检（package.json 为 type:module，插件 index.js 用 export default） */
export function checkJsSyntax(code) {
    const r = spawnSync(process.execPath, ['--input-type=module', '--check'], {
        input: code,
        encoding: 'utf8',
        timeout: 10_000,
        windowsHide: true,
    });
    if (r.error || r.status !== 0) {
        const stderr = String(r.stderr || r.error?.message || '语法检查失败')
            .split(/\r?\n/)
            .filter((l) => l.trim() && !/^node:/.test(l) && !/^\s+at /.test(l))
            .slice(0, 8)
            .join('\n');
        return { ok: false, error: stderr };
    }
    return { ok: true, error: '' };
}
/** 骨架模板：AI 工具型（默认，execute 返回结果不自动发群） */
export function buildToolPluginSkeleton(opts) {
    const title = opts.title || opts.id;
    const desc = opts.description || `${title}（AI 写的辅助工具）`;
    const defaultTool = `${opts.id.replace(/-/g, '_')}_hello`.slice(0, 40);
    const toolName = String(opts.toolName || defaultTool).replace(/[^a-zA-Z0-9_]/g, '_').slice(0, 40);
    return `/**
 * ${title} —— 由 Roost MCP 远程开发接口生成
 * 规范：AI 工具在 execute 里只计算与返回结果，不主动往 QQ 发消息；
 * 如需给群友斜杠命令，可在 setup 里另加 ctx.command 调用同一个核心函数再 msg.reply。
 */
export default {
  id: ${JSON.stringify(opts.id)},
  name: ${JSON.stringify(title)},
  version: '0.1.0',
  description: ${JSON.stringify(desc)},

  setup(ctx) {
    ctx.registerTool({
      name: ${JSON.stringify(toolName)},
      description: ${JSON.stringify(desc + '（返回结构化结果给调用方，不主动发群消息）')},
      parameters: {
        type: 'object',
        properties: {
          text: { type: 'string', description: '要处理的文本' },
        },
      },
      async execute(args, call) {
        const text = String(args?.text ?? '');
        return {
          ok: true,
          text: text ? \`收到：\${text}\` : '插件已就位',
          contextChatId: call?.chatId || '',
        };
      },
    });

    ctx.menu('AI 工具', [
      { text: ${JSON.stringify(toolName)}, desc: '已通过 MCP 工具提供给 AI 调用' },
    ]);
  },

  teardown() {
    // 如启动过定时器或长连接，在这里清理（句柄挂在 ctx.state 上）
  },
};
`;
}
/** 骨架模板：命令 + 工具双通道（逻辑共用，命令发群、工具 return 给模型） */
export function buildCommandPluginSkeleton(opts) {
    const title = opts.title || opts.id;
    const desc = opts.description || `${title}（由 AI 编写的插件）`;
    const cmd = String(opts.command || 'hello').replace(/[^a-z0-9_-]/g, '').slice(0, 24) || 'hello';
    const defaultTool = `${opts.id.replace(/-/g, '_')}_hello`.slice(0, 40);
    return `/** ${title} —— 核心逻辑共用：命令发给当前群，工具把结果返回给 AI */
export default {
  id: ${JSON.stringify(opts.id)},
  name: ${JSON.stringify(title)},
  version: '0.1.0',
  description: ${JSON.stringify(desc)},

  setup(ctx) {
    async function coreRun(text) {
      const s = String(text || '').trim();
      return { text: s ? \`你好，\${s}！\` : '在呢～', at: Date.now() };
    }

    ctx.command(${JSON.stringify(cmd)} + ' [内容]', { desc: ${JSON.stringify(desc)} }, async (msg) => {
      const r = await coreRun(msg.args?.join(' '));
      await msg.reply(r.text);
    });

    ctx.registerTool({
      name: ${JSON.stringify(defaultTool)},
      description: ${JSON.stringify(desc + '：返回结果给 AI，不主动发群')},
      parameters: { type: 'object', properties: { text: { type: 'string' } } },
      async execute(args) {
        return await coreRun(args?.text);
      },
    });
  },
};
`;
}
async function walkPluginFiles(root, cur = '', out = []) {
    if (out.length >= MAX_LIST_ITEMS)
        return out;
    const absDir = path.join(root, cur);
    let entries = [];
    try {
        entries = await fs.readdir(absDir, { withFileTypes: true });
    }
    catch {
        return out;
    }
    for (const e of entries) {
        if (out.length >= MAX_LIST_ITEMS)
            break;
        if (e.isDirectory() && SKIP_DIRS.has(e.name))
            continue;
        const rel = cur ? `${cur}/${e.name}` : e.name;
        if (e.isDirectory()) {
            await walkPluginFiles(root, rel, out);
        }
        else if (e.isFile()) {
            const st = await fs.stat(path.join(root, rel)).catch(() => null);
            out.push({ path: rel, size: st?.size ?? 0, mtime: st ? Math.round(st.mtimeMs) : 0 });
        }
    }
    return out;
}
/** 在写盘前校验整批文件（任何一条不合法抛 paramError，保证零文件落盘） */
export function validateBatchFiles(id, filesMap, checkSyntax) {
    if (!filesMap || typeof filesMap !== 'object' || Array.isArray(filesMap)) {
        throw paramError('要给 files 对象（形如 { "index.js": "..." }）');
    }
    const entries = Object.entries(filesMap);
    if (!entries.length)
        throw paramError('files 不能为空');
    if (entries.length > MAX_FILES)
        throw paramError(`单次最多写 ${MAX_FILES} 个文件`);
    const prepared = [];
    let total = 0;
    for (const [rawRel, rawContent] of entries) {
        const rel = normalizeRelPath(rawRel, WRITE_EXTS);
        if (typeof rawContent !== 'string')
            throw paramError(`文件 ${rel} 的内容必须是字符串`);
        const size = Buffer.byteLength(rawContent, 'utf8');
        if (size > MAX_FILE_BYTES)
            throw paramError(`文件 ${rel} 超过单文件上限 ${MAX_FILE_BYTES / 1024}KiB`);
        total += size;
        if (total > MAX_TOTAL_BYTES)
            throw paramError('本次写入总大小超过 1MiB 上限');
        validateOneFileSyntax(rel, rawContent, id, checkSyntax);
        prepared.push({ rel, content: rawContent, size });
    }
    return prepared;
}
function validateOneFileSyntax(rel, content, id, checkSyntax) {
    const ext = path.extname(rel).toLowerCase();
    if (ext === '.json') {
        try {
            JSON.parse(content);
        }
        catch (e) {
            throw paramError(`JSON 文件 ${rel} 格式非法：${e.message}（整批未写入）`);
        }
    }
    if (checkSyntax && (ext === '.js' || ext === '.mjs' || ext === '.cjs')) {
        if (ext === '.cjs')
            return; // CommonJS 片段不强求 ESM 语法检查
        const chk = checkJsSyntax(content);
        if (!chk.ok)
            throw paramError(`JS 语法检查未通过（${rel}，整批未写入）：\n${chk.error}`);
    }
    if (rel === 'index.js') {
        const m = content.match(/\bid\s*:\s*['"]([a-zA-Z0-9_-]+)['"]/);
        if (m && m[1] !== id) {
            throw paramError(`index.js 导出的 id "${m[1]}" 与插件目录名 "${id}" 不一致（规范要求两者一致，整批未写入）`);
        }
    }
}
/** 备份将发生变化的已有文件；返回备份目录（无文件需要备份则空串） */
async function backupExisting(base, prepared, backupRoot) {
    const backups = [];
    for (const item of prepared) {
        const from = path.join(base, item.rel);
        try {
            const old = await fs.readFile(from, 'utf8');
            if (old !== item.content) {
                backups.push({ from, to: path.join(backupRoot, item.rel), content: old });
            }
        }
        catch {
            /* 不存在的新文件无需备份 */
        }
    }
    for (const b of backups) {
        await fs.mkdir(path.dirname(b.to), { recursive: true });
        await fs.writeFile(b.to, b.content, 'utf8');
    }
    return backups.length ? backupRoot : '';
}
async function writePreparedFiles(base, prepared) {
    for (const item of prepared) {
        const dest = path.join(base, item.rel);
        await fs.mkdir(path.dirname(dest), { recursive: true });
        const tmp = `${dest}.dev-write-${process.pid}-${Date.now()}.tmp`;
        await fs.writeFile(tmp, item.content, 'utf8');
        await fs.rename(tmp, dest);
    }
}
function toolsOfPlugin(R, id) {
    const list = R.registry?.listTools?.({ includeHidden: true }) ?? [];
    return list
        .filter((t) => t.pluginId === id)
        .map((t) => ({
        name: t.name,
        method: `tool.${t.name}`,
        scope: t.ownerOnly || t.admin ? 'manage' : 'message',
    }));
}
/** 写完后显式同步加载/重载（配合 suspendPluginWatch，恢复监视时只建基线不重复触发） */
async function applyPluginRuntime(R, id, err, ensureInList, enable) {
    const p = R.plugins;
    if (!p)
        return { loaded: false, loadError: '当前机器人插件管理器未就绪' };
    try {
        if (!enable) {
            return { loaded: Boolean(p.loaded?.has?.(id)), loadError: '' };
        }
        const wasLoaded = Boolean(p.loaded?.has?.(id));
        if (ensureInList)
            await ensureInList(R, id, true, err);
        if (wasLoaded) {
            await p.reload(id);
        }
        else {
            await p.setEnabled?.(id, true);
            if (!p.loaded?.has?.(id) && typeof p.rescan === 'function')
                await p.rescan();
            if (!p.loaded?.has?.(id) && typeof p.load === 'function')
                await p.load(id);
        }
    }
    catch (e) {
        return {
            loaded: Boolean(p.loaded?.has?.(id)),
            loadError: String(p.errors?.get?.(id) || e?.message || e),
        };
    }
    const loaded = Boolean(p.loaded?.has?.(id));
    const errMsg = loaded ? '' : String(p.errors?.get?.(id) || '插件未进入已加载列表（可能被安全模式/插件名单过滤）');
    return { loaded, loadError: errMsg };
}
export function registerPluginDev(def, ctx) {
    const { R, err, ensureInList } = ctx;
    const pluginsDir = ctx.pluginsDir || DIRS.plugins;
    const dataDir = ctx.dataDir || DIRS.data;
    def('plugin.dev.read', 'read', '读取本地插件源码：不传 path 列目录文件树与元信息，传 path 返回文本内容（白名单后缀、上限 512KiB）', async (p) => {
        const { id, base, file, rel } = resolveInsidePlugin(pluginsDir, p?.id, p?.path, READ_EXTS);
        let exists = false;
        try {
            const st = await fs.stat(base);
            exists = st.isDirectory();
        }
        catch { /* 目录不存在 */ }
        if (rel) {
            if (!exists)
                throw err.notFound(`插件目录不存在：${id}`);
            const st = await fs.stat(file).catch(() => null);
            if (!st || !st.isFile())
                throw err.notFound(`插件文件不存在：${rel}`);
            if (st.size > MAX_READ_BYTES)
                throw paramError(`文件超过 ${MAX_READ_BYTES / 1024}KiB，太大不便一次读入`);
            const content = await fs.readFile(file, 'utf8');
            return { id, dir: base, path: rel, content, size: st.size };
        }
        const files = exists ? await walkPluginFiles(base) : [];
        return {
            id,
            dir: base,
            exists,
            hasIndex: files.some((f) => f.path === 'index.js'),
            hasManifest: files.some((f) => f.path === 'plugin.json'),
            files,
            sharedAcrossBots: true,
        };
    });
    def('plugin.dev.write', 'manage', '远程写入插件源码到 plugins/<id>/（自动预检语法/JSON/id 一致、备份原文件、防路径穿越），写后自动热加载并返回加载结果与本插件工具清单。AI 辅助工具请优先用 ctx.registerTool 返回结果、不自动发群。', async (p) => {
        const id = String(p?.id ?? '').trim();
        if (!SAFE_ID.test(id))
            throw err.bad(`插件 id 不合法：${id || '(空)'}`);
        let filesMap = p?.files;
        if (!filesMap && p?.path) {
            filesMap = { [String(p.path)]: String(p.content ?? '') };
        }
        const isSkeleton = !filesMap;
        if (isSkeleton) {
            const code = p?.template === 'command'
                ? buildCommandPluginSkeleton({ id, title: p?.name, description: p?.description, command: p?.command })
                : buildToolPluginSkeleton({ id, title: p?.name, description: p?.description, toolName: p?.toolName });
            filesMap = { 'index.js': code };
        }
        const prepared = validateBatchFiles(id, filesMap, p?.checkSyntax !== false);
        const base = path.resolve(pluginsDir, id);
        const stamp = new Date().toISOString().replace(/[:.]/g, '-');
        const backupRoot = path.join(dataDir, 'plugin-dev-backups', String(R.id || 'main'), id, stamp);
        const enable = p?.enable !== false;
        suspendPluginWatch(15_000);
        try {
            const backupDir = p?.backup === false ? '' : await backupExisting(base, prepared, backupRoot);
            await writePreparedFiles(base, prepared);
            const rt = await applyPluginRuntime(R, id, err, ensureInList, enable);
            const tools = toolsOfPlugin(R, id);
            return {
                ok: true,
                id,
                dir: base,
                skeleton: isSkeleton,
                written: prepared.map((x) => x.rel),
                bytes: prepared.reduce((n, x) => n + x.size, 0),
                backupDir,
                enable,
                loaded: rt.loaded,
                loadError: rt.loadError || undefined,
                tools,
                sharedAcrossBots: true,
                hint: rt.loaded
                    ? `插件已热加载；可直接调用工具验证（如 ${tools[0] ? tools[0].method : '无注册工具'}）。AI 调工具拿返回值即可，不必发到群里。`
                    : enable
                        ? '文件已写入但本次未成功加载，请按 loadError 修改后重新调用 plugin.dev.write 覆盖，或查 runtime.logs。'
                        : '文件已写入（enable:false 未改动运行状态）；就绪后调用 plugin.rescan 或 plugin.enable 加载。',
            };
        }
        finally {
            suspendPluginWatch(1500);
        }
    });
}
