/**
 * 各主流 AI 客户端的 MCP 配置模板、路径解析与「备份后深合并」写入/卸载
 *
 * 写盘安全原则：
 * - 自动写前必生成 `.bak-roost-<时间戳>` 备份；
 * - 只合并/删除容器键下的 `roost` 条目，绝不覆盖其他 MCP server；
 * - 带注释的 JSONC、DSH `cordis.patch.yml`（含托管块）、Goose YAML、Cherry Studio、
 *   默认路径不固定的 Windsurf 与 Zed **绝不自动改写**（只 `--print` 给片段）。
 */
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { execFileSync } from 'node:child_process';
import { resolveNodeBinary } from './node-resolver.js';
const fwd = (p) => String(p).replace(/\\/g, '/');
export const CLIENT_ALIASES = {
    'workbuddy': 'workbuddy', 'wb': 'workbuddy',
    'claude-code': 'claude-code', 'claude': 'claude-code',
    'claude-desktop': 'claude-desktop', 'desktop': 'claude-desktop',
    'codex': 'codex', 'codex-cli': 'codex',
    'cursor': 'cursor',
    'vscode': 'vscode', 'vs-code': 'vscode', 'code': 'vscode',
    'cline': 'cline',
    'gemini': 'gemini', 'gemini-cli': 'gemini',
    'qwen': 'qwen', 'qwen-code': 'qwen',
    'opencode': 'opencode',
    'kiro': 'kiro',
    'dsh': 'dsh', 'deepseek-harness': 'dsh',
    'kimi': 'kimi', 'kimi-code': 'kimi',
    'roo': 'roo', 'roo-code': 'roo',
    'zed': 'zed',
    'cherrystudio': 'cherrystudio', 'cherry-studio': 'cherrystudio',
    'trae': 'trae',
    'codebuddy': 'codebuddy-cli', 'codebuddy-cli': 'codebuddy-cli', 'codebuddy-code': 'codebuddy-cli',
    'codebuddy-ide': 'codebuddy-ide',
    'windsurf': 'windsurf', 'cascade': 'windsurf',
    'goose': 'goose',
};
const appdata = (env, home) => env.APPDATA || path.join(home, 'AppData', 'Roaming');
export const CLIENT_DEFS = {
    'workbuddy': { key: 'workbuddy', label: 'WorkBuddy', container: ['mcpServers'], format: 'json', writeMode: 'json', fileFor: ({ home }) => path.join(home, '.workbuddy', 'mcp.json') },
    'claude-code': { key: 'claude-code', label: 'Claude Code', container: ['mcpServers'], format: 'json', writeMode: 'cli-first-json', fileFor: ({ home }) => path.join(home, '.claude.json') },
    'claude-desktop': {
        key: 'claude-desktop', label: 'Claude Desktop', container: ['mcpServers'], format: 'json', writeMode: 'json',
        fileFor: ({ home, env, platform }) => platform === 'darwin'
            ? path.join(home, 'Library', 'Application Support', 'Claude', 'claude_desktop_config.json')
            : platform === 'win32' ? path.join(appdata(env, home), 'Claude', 'claude_desktop_config.json')
                : path.join(env.XDG_CONFIG_HOME || path.join(home, '.config'), 'Claude', 'claude_desktop_config.json'),
    },
    'codex': { key: 'codex', label: 'Codex CLI', container: ['mcp_servers'], format: 'toml', writeMode: 'cli-first-toml', fileFor: ({ home }) => path.join(home, '.codex', 'config.toml') },
    'cursor': { key: 'cursor', label: 'Cursor', container: ['mcpServers'], format: 'json', writeMode: 'json', fileFor: ({ home }) => path.join(home, '.cursor', 'mcp.json') },
    'vscode': {
        key: 'vscode', label: 'VS Code', container: ['servers'], format: 'json', writeMode: 'json',
        fileFor: ({ home, env, platform, scope, cwd }) => scope === 'project'
            ? path.join(cwd, '.vscode', 'mcp.json')
            : path.join(env.XDG_CONFIG_HOME || (platform === 'win32' ? appdata(env, home) : path.join(home, '.config')), 'Code', 'User', 'mcp.json'),
    },
    'cline': {
        key: 'cline', label: 'Cline', container: ['mcpServers'], format: 'json', writeMode: 'json',
        fileFor: ({ home, env, platform }) => path.join(env.XDG_CONFIG_HOME || (platform === 'win32' ? appdata(env, home) : path.join(home, '.config')), 'Code', 'User', 'globalStorage', 'saoudrizwan.claude-dev', 'settings', 'cline_mcp_settings.json'),
    },
    'gemini': { key: 'gemini', label: 'Gemini CLI', container: ['mcpServers'], format: 'json', writeMode: 'json', fileFor: ({ home }) => path.join(home, '.gemini', 'settings.json') },
    'qwen': { key: 'qwen', label: 'Qwen Code', container: ['mcpServers'], format: 'json', writeMode: 'json', fileFor: ({ home }) => path.join(home, '.qwen', 'settings.json') },
    'opencode': {
        key: 'opencode', label: 'OpenCode V2', container: ['mcp', 'servers'], format: 'json', writeMode: 'json',
        fileFor: ({ home, env, platform }) => platform === 'win32'
            ? path.join(appdata(env, home), 'opencode', 'opencode.json')
            : path.join(env.XDG_CONFIG_HOME || path.join(home, '.config'), 'opencode', 'opencode.json'),
    },
    'kiro': { key: 'kiro', label: 'Kiro', container: ['mcpServers'], format: 'json', writeMode: 'json', fileFor: ({ home }) => path.join(home, '.kiro', 'settings', 'mcp.json') },
    'dsh': { key: 'dsh', label: 'DeepSeek Harness (DSH)', container: [], format: 'dsh-yaml', writeMode: 'print-only', fileFor: ({ home, env }) => path.join(home, '.dsh', 'profiles', String(env.DSH_PROFILE || 'desktop'), 'cordis.patch.yml') },
    'kimi': {
        key: 'kimi', label: 'Kimi Code', container: ['mcpServers'], format: 'json', writeMode: 'json',
        fileFor: ({ home, env }) => {
            if (env.KIMI_CODE_HOME)
                return path.join(env.KIMI_CODE_HOME, 'mcp.json');
            const newP = path.join(home, '.kimi-code', 'mcp.json');
            const oldP = path.join(home, '.kimi', 'mcp.json');
            if (!fs.existsSync(newP) && !fs.existsSync(path.dirname(newP)) && fs.existsSync(oldP))
                return oldP;
            return newP;
        },
    },
    'roo': {
        key: 'roo', label: 'Roo Code', container: ['mcpServers'], format: 'json', writeMode: 'json',
        fileFor: ({ home, env, platform }) => path.join(env.XDG_CONFIG_HOME || (platform === 'win32' ? appdata(env, home) : path.join(home, '.config')), 'Code', 'User', 'globalStorage', 'rooveterinaryinc.roo-cline', 'settings', 'mcp_settings.json'),
    },
    'zed': { key: 'zed', label: 'Zed', container: ['context_servers'], format: 'json', writeMode: 'print-only', fileFor: ({ home, env }) => path.join(env.XDG_CONFIG_HOME || path.join(home, '.config'), 'zed', 'settings.json') },
    'cherrystudio': { key: 'cherrystudio', label: 'Cherry Studio', container: ['mcpServers'], format: 'json', writeMode: 'print-only', fileFor: ({ home }) => path.join(home, '.cherrystudio', 'mcp-paste.json') },
    'trae': { key: 'trae', label: 'Trae', container: ['mcpServers'], format: 'json', writeMode: 'json', fileFor: ({ home }) => path.join(home, '.trae', 'mcp.json') },
    'codebuddy-cli': {
        key: 'codebuddy-cli', label: 'CodeBuddy CLI', container: ['mcpServers'], format: 'json', writeMode: 'cli-first-json',
        fileFor: ({ home }) => {
            const p1 = path.join(home, '.codebuddy', '.mcp.json');
            const p2 = path.join(home, '.codebuddy', 'mcp.json');
            const p3 = path.join(home, '.codebuddy.json');
            for (const p of [p1, p2, p3])
                if (fs.existsSync(p))
                    return p;
            return p1;
        },
    },
    'codebuddy-ide': { key: 'codebuddy-ide', label: 'CodeBuddy IDE', container: ['mcpServers'], format: 'json', writeMode: 'json', fileFor: ({ home }) => path.join(home, '.codebuddy', 'mcp.json') },
    'windsurf': {
        key: 'windsurf', label: 'Windsurf', container: ['mcpServers'], format: 'json', writeMode: 'print-only',
        fileFor: ({ home, env }) => (fs.existsSync(path.join(home, '.codeium', 'windsurf', 'mcp_config.json'))
            ? path.join(home, '.codeium', 'windsurf', 'mcp_config.json')
            : path.join(appdata(env, home), 'devin', 'mcp_config.json')),
    },
    'goose': { key: 'goose', label: 'Goose', container: [], format: 'goose-yaml', writeMode: 'print-only', fileFor: ({ home, env, platform }) => platform === 'win32' ? path.join(appdata(env, home), 'Block', 'goose', 'config', 'config.yaml') : path.join(env.XDG_CONFIG_HOME || path.join(home, '.config'), 'goose', 'config.yaml') },
};
export function normalizeClientKey(raw) {
    const k = String(raw || '').trim().toLowerCase();
    const hit = CLIENT_ALIASES[k];
    if (!hit || !CLIENT_DEFS[hit])
        throw new Error(`不支持的客户端名 "${raw}"；支持：${Object.keys(CLIENT_DEFS).join(', ')}`);
    return hit;
}
function tomlStr(s) {
    const v = String(s);
    if (!v.includes("'") && !v.includes('\n'))
        return `'${v}'`;
    return JSON.stringify(v);
}
const typeHttp = (url, headers) => ({ type: 'http', url, headers });
const HTTP_BUILDERS = {
    gemini: (url, headers) => ({ httpUrl: url, headers, timeout: 120000 }),
    qwen: (url, headers) => ({ httpUrl: url, headers, timeout: 120000 }),
    opencode: (url, headers) => ({ type: 'remote', url, headers, oauth: false }),
    roo: (url, headers) => ({ type: 'streamable-http', url, headers, timeout: 65 }),
    cline: (url, headers) => ({ type: 'http', url, headers, timeout: 65 }),
    'codebuddy-ide': (url, headers) => ({ type: 'streamableHttp', url, headers, disabled: false }),
    'codebuddy-cli': (url, headers) => ({ type: 'http', url, headers }),
    windsurf: (url, headers) => ({ serverUrl: url, headers }),
    vscode: typeHttp, workbuddy: typeHttp, 'claude-code': typeHttp,
    trae: (url, headers) => ({ url, headers: { ...headers, RUN_MCP_TIMEOUT_MS: '65000' } }),
    codex: (url, headers) => ({ url, http_headers: headers }),
};
function buildHttpEntry(clientKey, opts) {
    const url = opts.url;
    const tokenVal = opts.withToken && opts.token ? opts.token : '<MCP_TOKEN>';
    const headers = { Authorization: `Bearer ${tokenVal}` };
    return (HTTP_BUILDERS[clientKey] || ((u, h) => ({ url: u, headers: h })))(url, headers);
}
const simpleStdio = (o, args) => ({ command: o.nodePath, args });
const STDIO_BUILDERS = {
    workbuddy: (o, args) => ({ command: o.explicitNode ? o.nodePath : 'node', args }),
    cline: (o, args) => ({ type: 'stdio', command: o.nodePath, args, timeout: 65, disabled: false }),
    roo: (o, args) => ({ type: 'stdio', command: o.nodePath, args, disabled: false }),
    gemini: (o, args) => ({ command: o.nodePath, args, timeout: 120000, trust: false }),
    qwen: (o, args) => ({ command: o.nodePath, args, timeout: 120000, trust: false }),
    opencode: (o, args) => ({ type: 'local', command: [o.nodePath, ...args] }),
    kimi: (o, args) => ({ command: o.nodePath, args, toolTimeoutMs: 120000 }),
    'codebuddy-cli': (o, args) => ({ type: 'stdio', command: o.nodePath, args }),
    'codebuddy-ide': (o, args) => ({ command: o.nodePath, args, disabled: false }),
    kiro: (o, args) => ({ command: o.nodePath, args, timeout: 65 }),
    codex: (o, args) => ({ command: o.nodePath, args, tool_timeout_sec: 65 }),
};
function buildTraeStdio(o, args) {
    const env = { RUN_MCP_TIMEOUT_MS: '65000' };
    if (!o.nodePath.includes(' '))
        return { command: o.nodePath, args, env };
    const win = o.platform === 'win32' || (!o.platform && process.platform === 'win32');
    return { command: win ? 'cmd' : o.nodePath, args: win ? ['/c', o.nodePath, ...args] : args, env };
}
/** 构造单个 `roost` 服务器条目（表驱动，避免巨型 switch） */
export function buildServerEntry(clientKey, opts) {
    if ((opts.transport || 'stdio') === 'http')
        return buildHttpEntry(clientKey, opts);
    const args = [fwd(opts.scriptPath), '--bot', opts.botId || 'main'];
    const builder = STDIO_BUILDERS[clientKey] || (clientKey === 'trae' ? buildTraeStdio : simpleStdio);
    return builder(opts, args);
}
function wrapForPrint(container, entry) {
    if (container.length === 1)
        return { [container[0]]: { roost: entry } };
    return { mcp: { servers: { roost: entry } } };
}
function renderTomlSnippet(entry) {
    const lines = ['[mcp_servers.roost]'];
    if (entry.url) {
        lines.push(`url = ${tomlStr(entry.url)}`);
        const pairs = Object.entries(entry.http_headers || entry.headers || {})
            .map(([k, v]) => `${k} = ${tomlStr(String(v))}`).join(', ');
        if (pairs)
            lines.push(`http_headers = { ${pairs} }`);
    }
    else {
        lines.push(`command = ${tomlStr(entry.command)}`);
        lines.push(`args = [${(entry.args || []).map(tomlStr).join(', ')}]`);
    }
    lines.push('tool_timeout_sec = 65', '');
    return lines.join('\n');
}
function yamlSingle(s) {
    return `'${String(s).replace(/'/g, "''")}'`;
}
export function renderPrintSnippet(def, entry) {
    if (def.format === 'dsh-yaml') {
        const a = entry.args || [];
        const lines = [
            '  - insert:',
            "      name: '@deepseek-ai/dsh-mcp-client'",
            '      config:',
            "        serverName: 'roost'",
            entry.url ? '        transport: streamable-http' : '        transport: stdio',
            ...(entry.url
                ? [`        url: ${yamlSingle(entry.url)}`, '        headers:', `          Authorization: ${yamlSingle(entry.headers?.Authorization || '')}`]
                : [`        command: ${yamlSingle(entry.command)}`, '        args:', ...a.map((x) => `          - ${yamlSingle(x)}`)]),
            '        toolCallTimeoutMs: 65000',
            '        failOnStartupError: false',
        ];
        return lines.join('\n');
    }
    if (def.format === 'goose-yaml') {
        const a = entry.args || [];
        return [
            'extensions:',
            '  roost:',
            '    enabled: true',
            entry.url ? '    type: streamable_http' : '    type: stdio',
            entry.url ? `    uri: ${yamlSingle(entry.url)}` : `    cmd: ${yamlSingle(entry.command)}`,
            ...(!entry.url ? ['    args:', ...a.map((x) => `      - ${yamlSingle(x)}`)] : []),
            '    timeout: 300',
            '    name: roost',
            '    description: "Roost QQ 机器人框架内建 MCP"',
        ].join('\n');
    }
    if (def.format === 'toml')
        return renderTomlSnippet(entry);
    return JSON.stringify(wrapForPrint(def.container, entry), null, 2);
}
/** 检测 JSONC（字符串之外的 // 或 /* 注释）：有注释时拒绝自动改写以免丢注释 */
export function hasJsonComments(text) {
    let inStr = false;
    let esc = false;
    for (let i = 0; i < text.length; i++) {
        const c = text[i];
        if (inStr) {
            if (esc)
                esc = false;
            else if (c === '\\')
                esc = true;
            else if (c === '"')
                inStr = false;
            continue;
        }
        if (c === '"') {
            inStr = true;
            continue;
        }
        if (c === '/' && (text[i + 1] === '/' || text[i + 1] === '*'))
            return true;
    }
    return false;
}
export function computeNodeForClient(clientKey, opts) {
    if (opts.nodePath)
        return opts.nodePath;
    const dir = opts.dir || process.cwd();
    const r = resolveNodeBinary({ dir, explicit: opts.explicitNodePath, forbidSpace: clientKey === 'trae' });
    if (!r)
        throw new Error(`没有找到满足 Node ≥22.13 的可执行文件；请先跑 src/mcp-stdio.js --ensure-node 安装便携 Node`);
    return r.path;
}
export function resolveTargetFile(def, opts) {
    if (opts.configPath)
        return path.resolve(opts.configPath);
    return def.fileFor({
        home: opts.home || os.homedir(),
        env: opts.env || process.env,
        platform: opts.platform || process.platform,
        scope: opts.scope || 'user',
        cwd: opts.cwd || process.cwd(),
    });
}
function writeWithBackup(file, content) {
    if (fs.existsSync(file)) {
        const bak = `${file}.bak-roost-${Date.now()}`;
        fs.copyFileSync(file, bak);
    }
    fs.mkdirSync(path.dirname(file), { recursive: true });
    const tmp = `${file}.tmp-${process.pid}-${Math.random().toString(36).slice(2, 6)}`;
    fs.writeFileSync(tmp, content, 'utf8');
    fs.renameSync(tmp, file);
}
function tryOfficialCli(def, entry, opts) {
    const win = (opts.platform || process.platform) === 'win32';
    const bins = (name) => (win ? [`${name}.cmd`, name] : [name]);
    const run = (name, args) => {
        for (const bin of bins(name)) {
            try {
                execFileSync(bin, args, { stdio: 'ignore', timeout: 15_000, windowsHide: true });
                return true;
            }
            catch { /* 试下一个候选可执行名 */ }
        }
        return false;
    };
    if (def.key === 'claude-code') {
        const scope = opts.scope === 'project' ? 'project' : 'user';
        if (run('claude', ['mcp', 'add-json', 'roost', JSON.stringify(entry), '--scope', scope]))
            return true;
    }
    if (def.key === 'codebuddy-cli' && run('codebuddy', ['mcp', 'add-json', '--scope', 'user', 'roost', JSON.stringify(entry)]))
        return true;
    return false;
}
function mergeTomlBlock(existing, block) {
    const header = '[mcp_servers.roost]';
    const lines = String(existing || '').split(/\r?\n/);
    const start = lines.findIndex((l) => l.trim() === header);
    if (start === -1)
        return `${String(existing || '').trimEnd()}\n\n${block}`;
    let end = start + 1;
    while (end < lines.length && !lines[end].trim().startsWith('['))
        end++;
    const next = [...lines.slice(0, start), ...block.split(/\r?\n/), ...lines.slice(end)];
    return next.join('\n');
}
export function installClientConfig(rawClient, opts = {}) {
    const key = normalizeClientKey(rawClient);
    const def = CLIENT_DEFS[key];
    const transportMode = opts.transport || 'stdio';
    const nodePath = opts.entry
        ? (Array.isArray(opts.entry.command) ? opts.entry.command[0] : opts.entry.command)
        : (transportMode === 'http' ? '' : computeNodeForClient(key, opts));
    const entry = opts.entry || buildServerEntry(key, {
        transport: opts.transport || 'stdio',
        botId: opts.botId || 'main',
        scriptPath: opts.scriptPath,
        nodePath: opts.transport === 'http' ? '' : nodePath,
        url: opts.url,
        token: opts.token,
        withToken: opts.withToken === true,
        explicitNode: opts.explicitNode === true,
        platform: opts.platform || process.platform,
    });
    if (def.writeMode === 'print-only' || (key === 'windsurf' && !opts.configPath) || (key === 'zed' && !opts.configPath)) {
        const reason = key === 'dsh' ? 'DSH 的 cordis.patch.yml 含托管块，不自动改写'
            : key === 'goose' ? 'Goose 配置是 YAML，不自动改写'
                : key === 'cherrystudio' ? 'Cherry Studio 不读外部 mcp.json，请在面板「粘贴 JSON」'
                    : 'Windsurf/Zed 请把片段粘贴到客户端打开的配置文件（或用 --config-path 指定 Zed settings.json 且自行处理 JSONC）';
        return { ok: false, code: 'PRINT_ONLY', error: `${def.label}：${reason}`, snippet: renderPrintSnippet(def, entry) };
    }
    const file = resolveTargetFile(def, opts);
    const snippet = renderPrintSnippet(def, entry);
    if (def.writeMode === 'cli-first-json' && tryOfficialCli(def, entry, opts)) {
        return { ok: true, via: 'official-cli', client: key };
    }
    if (def.format === 'toml') {
        const existing = fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : '';
        writeWithBackup(file, mergeTomlBlock(existing, snippet));
        return { ok: true, via: 'file', file, backup: true, snippet };
    }
    const text = fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : '';
    if (text.trim() && hasJsonComments(text)) {
        return { ok: false, code: 'JSONC_COMMENTS', error: `${file} 含 JSONC 注释，自动重写会丢注释，已停止未改文件。请手动合并片段（原文件未动）：`, snippet };
    }
    let doc = {};
    if (text.trim()) {
        try {
            doc = JSON.parse(text);
        }
        catch (e) {
            return { ok: false, code: 'JSON_INVALID', error: `${file} JSON 解析失败（已停止未改文件）：${e?.message}` };
        }
    }
    if (!doc || typeof doc !== 'object' || Array.isArray(doc)) {
        return { ok: false, code: 'JSON_SHAPE', error: `${file} 顶层不是对象，已停止未改文件` };
    }
    let cur = doc;
    for (let i = 0; i < def.container.length - 1; i++) {
        const k = def.container[i];
        if (!cur[k] || typeof cur[k] !== 'object' || Array.isArray(cur[k]))
            cur[k] = {};
        cur = cur[k];
    }
    const lastK = def.container[def.container.length - 1];
    if (!cur[lastK] || typeof cur[lastK] !== 'object' || Array.isArray(cur[lastK]))
        cur[lastK] = {};
    cur[lastK].roost = entry;
    writeWithBackup(file, JSON.stringify(doc, null, 2) + '\n');
    return { ok: true, via: 'file', file, entry };
}
export function uninstallClientConfig(rawClient, opts = {}) {
    const key = normalizeClientKey(rawClient);
    const def = CLIENT_DEFS[key];
    if (def.writeMode === 'print-only')
        return { ok: false, code: 'PRINT_ONLY', error: `${def.label} 不支持自动卸载，请手动移除 roost 配置项` };
    const file = resolveTargetFile(def, opts);
    if (!fs.existsSync(file))
        return { ok: true, file, removed: false, note: '文件不存在，无需卸载' };
    const text = fs.readFileSync(file, 'utf8');
    if (def.format === 'toml') {
        const next = text.split(/\r?\n/);
        const start = next.findIndex((l) => l.trim() === '[mcp_servers.roost]');
        if (start === -1)
            return { ok: true, file, removed: false };
        let end = start + 1;
        while (end < next.length && !next[end].trim().startsWith('['))
            end++;
        next.splice(start, end - start);
        writeWithBackup(file, next.join('\n'));
        return { ok: true, file, removed: true };
    }
    if (hasJsonComments(text))
        return { ok: false, code: 'JSONC_COMMENTS', error: 'JSONC 含注释，未自动改动' };
    const doc = JSON.parse(text || '{}');
    let cur = doc;
    for (let i = 0; i < def.container.length; i++) {
        if (!cur?.[def.container[i]] || typeof cur[def.container[i]] !== 'object')
            return { ok: true, file, removed: false };
        cur = cur[def.container[i]];
    }
    const had = Object.prototype.hasOwnProperty.call(cur, 'roost');
    if (had)
        delete cur.roost;
    if (had)
        writeWithBackup(file, JSON.stringify(doc, null, 2) + '\n');
    return { ok: true, file, removed: had };
}
