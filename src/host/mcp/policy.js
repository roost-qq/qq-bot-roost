/**
 * MCP 工具策略：默认剔除名单、工具清单裁剪、Schema 清洗、参数确认分级与权限计算
 */
import crypto from 'node:crypto';
import { qqApiRisk } from '../methods.js';
/** MCP 默认不暴露的 14 个方法：内部回执、本机 GUI 弹窗/票据、开放平台高危写、纯网页 SVG */
export const MCP_EXCLUDED_METHODS = new Set([
    'ext.register', 'ext.call.reply', 'ext.command.reply',
    'dev.login.scan', 'dev.login.scan.cancel', 'dev.login.import', 'dev.login.logout',
    'dev.session.remember', 'dev.browser.set', 'dev.bot.focus',
    'dev.bot.set', 'dev.scope.set', 'dev.bot.avatar',
    'qr.svg',
]);
/** standard 模式下直接平铺的内置方法（冷门能力经搜索 / roost_rpc 全量可达） */
export const STANDARD_METHODS = [
    'system.hello', 'system.ping', 'runtime.status', 'runtime.logs', 'system.capabilities',
    'config.get', 'config.set', 'gate.get', 'gate.set',
    'msg.send', 'msg.reply', 'msg.retract', 'msg.get', 'msg.typing',
    'ledger.recent', 'ledger.search', 'ledger.around', 'ledger.context',
    'group.info', 'group.members', 'group.mute', 'group.kick', 'group.join', 'group.ban_all',
    'plugin.list', 'plugin.get', 'plugin.enable', 'plugin.disable', 'plugin.reload',
    'plugin.config.get', 'plugin.config.set', 'plugin.tool.list', 'plugin.tool.call',
    'media.upload', 'media.send', 'media.fetch', 'media.image.list',
    'qq.methods', 'qq.call', 'identity.list', 'identity.resolve', 'identity.bind', 'identity.unbind',
    'delivery.recent', 'commands.list', 'plugin.install', 'plugin.update', 'plugin.update.all', 'plugin.remove',
    'plugin.dev.read', 'plugin.dev.write',
];
/** 防锁死保留的特殊工具：即使 enabledTools/disabledTools 配错也始终保留 */
export const PROTECTED_SPECIAL_TOOLS = new Set([
    'roost_verify', 'roost_tools_search', 'roost_describe', 'roost_rpc', 'roost_job', 'roost_events_wait',
]);
export const SPECIAL_TOOL_DEFS = [
    {
        name: 'roost_verify',
        scope: 'read',
        desc: '自检 Roost MCP 是否装好并工作：核对 token/scope、工具黑名单、网关在线、forwardAll 收消息设置与未知裁剪工具名，返回 checklist 与修复建议。改完配置后或连不上时先调它。',
        inputSchema: { type: 'object', properties: {} },
        readOnly: true,
    },
    {
        name: 'roost_tools_search',
        scope: 'read',
        desc: '按关键词搜索 Roost 全部内置方法与插件工具（含未在精简模式直接铺出的冷门能力），返回方法名、所需 scope 与说明，随后用 roost_describe 查参数或直接调用。',
        inputSchema: {
            type: 'object',
            properties: {
                query: { type: 'string', description: '关键词（支持中文/英文，如 群禁言、公告、markdown）' },
                limit: { type: 'number', description: '最多返回多少条，默认 20，上限 50' },
            },
            required: ['query'],
        },
        readOnly: true,
    },
    {
        name: 'roost_describe',
        scope: 'read',
        desc: '查看指定方法/工具的完整 JSON Schema 参数表、所需权限和是否需要确认。可传单个 name 或 names 数组批量查。',
        inputSchema: {
            type: 'object',
            properties: {
                name: { type: 'string', description: '方法名（如 group.strategy_admin）或工具名（如 group_strategy_admin）' },
                names: { type: 'array', items: { type: 'string' }, description: '批量查询名称数组（最多 20 个）' },
            },
        },
        readOnly: true,
    },
    {
        name: 'roost_rpc',
        scope: 'read',
        desc: '兜底直调任意未被默认剔除的宿主协议方法（即使未在 tools/list 铺出）。受 scope 与黑名单约束；高危操作仍需 confirm 或弹窗确认。用于补全精简模式下没直接列出的全部能力。',
        inputSchema: {
            type: 'object',
            properties: {
                method: { type: 'string', description: '宿主方法名，如 group.strategy / plugin.market / dev.bots' },
                params: { type: 'object', description: '方法参数对象' },
                confirm: { type: 'boolean', description: '已获用户确认的高危操作传 true' },
                async: { type: 'boolean', description: 'true 则后台执行并立即返回 jobId，配合 roost_job 查询' },
            },
            required: ['method'],
        },
        readOnly: false,
    },
    {
        name: 'roost_batch',
        scope: 'read',
        desc: '按顺序批量执行多个 Roost 方法（单次最多 20 个），逐个独立做权限与黑名单校验，部分失败不影响其余项。可用 async:true 转后台执行。',
        inputSchema: {
            type: 'object',
            properties: {
                calls: {
                    type: 'array',
                    items: {
                        type: 'object',
                        properties: {
                            name: { type: 'string', description: '方法名或工具名' },
                            params: { type: 'object', description: '该方法参数' },
                        },
                        required: ['name'],
                    },
                    description: '调用列表，顺序执行',
                },
                async: { type: 'boolean', description: '后台异步执行并返回 jobId' },
            },
            required: ['calls'],
        },
        readOnly: false,
    },
    {
        name: 'roost_job',
        scope: 'read',
        desc: '查询或取消 async:true 返回的后台任务（插件安装/大批量调用等）。waitMs 可阻塞等待最多 30 秒直到完成，兼容所有不支持协议级 Tasks 的客户端。',
        inputSchema: {
            type: 'object',
            properties: {
                jobId: { type: 'string', description: '任务 id' },
                waitMs: { type: 'number', description: '最多等待毫秒数（0–30000，默认 0）' },
                cancel: { type: 'boolean', description: 'true 取消任务' },
            },
            required: ['jobId'],
        },
        readOnly: false,
    },
    {
        name: 'roost_events_wait',
        scope: 'read',
        desc: '长轮询收取新 QQ 消息与事件（从 since 游标之后开始，返回 nextCursor 供下一次续传，gap 提示缓冲丢失）。默认只收用户发来的入站消息；includeOutbound:true 可同时收机器人和插件发出的出站回复（outbound 事件）。默认等 25 秒，timeoutMs ≤55000。',
        inputSchema: {
            type: 'object',
            properties: {
                since: { type: 'number', description: '起始 seq（不给=从当前最新往后等新事件；0=拉取现有缓冲）' },
                timeoutMs: { type: 'number', description: '最长等待毫秒数，默认 25000，上限 55000' },
                limit: { type: 'number', description: '单次最多返回多少条事件，默认 20，上限 100' },
                chatIds: { type: 'array', items: { type: 'string' }, description: '只收这些会话的 chatId' },
                kinds: { type: 'array', items: { type: 'string' }, description: '只收这些会话类型，如 group / c2c' },
                events: { type: 'array', items: { type: 'string' }, description: '只收这些事件名，如 message / notice / outbound' },
                includeOutbound: { type: 'boolean', description: '是否同时返回机器人出站消息（event=outbound），默认 false' },
            },
        },
        readOnly: true,
    },
    {
        name: 'roost_media_upload',
        scope: 'message',
        desc: '上传图片/视频/语音/文件到 QQ 获取 file_info 再发送。优先传 url 或框架本机 path（不要直接把大段 base64 塞进上下文）；支持 kind/chatId 或 scene/target 指定群或单聊。',
        inputSchema: {
            type: 'object',
            properties: {
                url: { type: 'string', description: '公网媒体 URL（推荐）' },
                path: { type: 'string', description: '框架所在机器上的本地文件路径（推荐）' },
                dataBase64: { type: 'string', description: 'base64 字符串（也兼容 data URL 前缀）' },
                fileType: { type: 'number', description: '1 图片 / 2 视频 / 3 语音 / 4 文件（默认 1）' },
                fileName: { type: 'string', description: '文件名（如 a.png）' },
                kind: { type: 'string', description: '会话类型 group 或 c2c（scene 的别名）' },
                chatId: { type: 'string', description: '目标会话 openid（target 的别名）' },
                scene: { type: 'string', description: 'group 或 c2c' },
                target: { type: 'string', description: '群或单聊 openid' },
            },
        },
        readOnly: false,
    },
];
/** 计算 MCP 实际生效的 scope 集合（read 始终有，manage 需 allowManage 总闸） */
export function mcpEffectiveScopes(mcpCfg = {}, hostCfg = {}) {
    const want = Array.isArray(mcpCfg.scopes) ? mcpCfg.scopes : ['read', 'message'];
    const out = new Set(['read']);
    for (const s of want)
        if (s === 'message' || s === 'manage')
            out.add(s);
    if (mcpCfg.allowManage !== true)
        out.delete('manage');
    void hostCfg;
    return out;
}
/** 清洗后的工具名（`.` 等转 `_`，≤40 字符，超长加 6 位哈希后缀并保证映射唯一） */
export function sanitizeToolName(methodName, used = new Set()) {
    const raw = String(methodName).replace(/[^a-zA-Z0-9_-]/g, '_').replace(/_+/g, '_').slice(0, 40);
    let candidate = raw || 'tool';
    if (used.has(candidate)) {
        const h = crypto.createHash('sha1').update(methodName).digest('hex').slice(0, 6);
        candidate = `${candidate.slice(0, 33)}_${h}`;
    }
    used.add(candidate);
    return candidate;
}
const SCHEMA_KEYS = new Set(['type', 'description', 'properties', 'required', 'items', 'enum', 'minimum', 'maximum', 'minLength', 'maxLength']);
/** 把任意 JSON Schema 递归裁剪成 Gemini 友好的最小子集（禁 $ref/oneOf/anyOf/allOf/const） */
export function cleanJsonSchema(schema, depth = 0) {
    if (!schema || typeof schema !== 'object' || Array.isArray(schema) || depth > 8)
        return {};
    const out = {};
    for (const k of Object.keys(schema)) {
        if (!SCHEMA_KEYS.has(k))
            continue;
        if (k === 'properties') {
            const props = {};
            for (const [pk, pv] of Object.entries(schema.properties || {}))
                props[pk] = cleanJsonSchema(pv, depth + 1);
            out.properties = props;
        }
        else if (k === 'items') {
            out.items = cleanJsonSchema(schema.items, depth + 1);
        }
        else if (k === 'required' && Array.isArray(schema.required)) {
            out.required = schema.required.filter((x) => typeof x === 'string');
        }
        else {
            out[k] = schema[k];
        }
    }
    if (out.type === 'object' && !out.properties)
        out.properties = {};
    if (!out.type) {
        if (out.properties)
            out.type = 'object';
        else if (out.enum)
            out.type = typeof out.enum[0] === 'number' ? 'number' : 'string';
    }
    return out;
}
export function methodAnnotations(name, methodScope, specialReadOnly) {
    const readOnly = specialReadOnly !== undefined ? specialReadOnly : methodScope === 'read' && name !== 'qq.call';
    const destructive = ['msg.retract', 'group.kick', 'group.ban_all', 'plugin.remove', 'plugin.forget', 'identity.unbind', 'plugin.data.clear', 'plugin.config.reset'].includes(name);
    return {
        title: name,
        readOnlyHint: Boolean(readOnly),
        destructiveHint: Boolean(destructive || name === 'config.set'),
        idempotentHint: Boolean(readOnly && name !== 'media.fetch'),
        openWorldHint: true,
    };
}
/** 精简工具列表裁剪：enabledTools/disabledTools 支持工具名或方法名；含防锁死与拼写告警 */
export function filterToolList(allTools, mcpCfg = {}, methodNameOf) {
    const knownToolNames = new Set(allTools.map((t) => t.name));
    const knownMethodNames = new Set(allTools.map((t) => methodNameOf(t)).filter(Boolean));
    const enabled = Array.isArray(mcpCfg.enabledTools) ? mcpCfg.enabledTools.map(String) : [];
    const disabled = new Set(Array.isArray(mcpCfg.disabledTools) ? mcpCfg.disabledTools.map(String) : []);
    let list = allTools.filter((t) => !disabled.has(t.name) && !disabled.has(methodNameOf(t)));
    if (enabled.length) {
        const allow = new Set(enabled);
        list = allTools.filter((t) => allow.has(t.name) || allow.has(methodNameOf(t)));
    }
    // 防配置锁死：自检/搜索/兜底入口不可被裁剪掉
    for (const t of allTools) {
        if (PROTECTED_SPECIAL_TOOLS.has(t.name) && !list.some((x) => x.name === t.name))
            list.push(t);
    }
    const unknownTools = enabled.filter((n) => !knownToolNames.has(n) && !knownMethodNames.has(n));
    const unknownDisabled = [...disabled].filter((n) => !knownToolNames.has(n) && !knownMethodNames.has(n));
    return { tools: list, unknownTools, unknownDisabled: [...unknownDisabled] };
}
/** 构造按名称/方法名双向索引的描述表（排除黑名单项） */
export function buildMethodIndex(describeList, mcpCfg = {}) {
    const allowExcluded = mcpCfg.allowExcluded === true && mcpCfg.allowManage === true;
    const byTool = new Map();
    const byMethod = new Map();
    const used = new Set(SPECIAL_TOOL_DEFS.map((t) => t.name));
    for (const m of describeList) {
        if (MCP_EXCLUDED_METHODS.has(m.name) && !allowExcluded)
            continue;
        const tname = sanitizeToolName(m.name, used);
        const entry = { method: m.name, toolName: tname, scope: m.scope, desc: m.desc || '', parameters: cleanJsonSchema(m.parameters), item: m };
        byTool.set(tname, entry);
        byMethod.set(m.name, entry);
    }
    return { byTool, byMethod };
}
export function isExcludedForMcp(method, mcpCfg = {}) {
    if (!MCP_EXCLUDED_METHODS.has(method))
        return false;
    return !(mcpCfg.allowExcluded === true && mcpCfg.allowManage === true);
}
/** 高危方法摘要生成表：命中表键即为需确认操作（放模块级避免每次调用重建） */
const CONFIRM_DESCRIBERS = {
    'plugin.install': (p) => `安装插件 ${String(p.id || '')}`,
    'plugin.remove': (p) => `卸载并删除插件目录 ${String(p.id || '')}`,
    'plugin.update': (p) => `更新插件 ${String(p.id || '')}`,
    'plugin.update.all': () => '更新全部已安装插件',
    'plugin.load': (p) => `加载本地插件 ${String(p.id || '')}`,
    'plugin.dev.write': (p) => `写入并热加载执行插件源码到主进程 plugins/${String(p.id || '')}（将在框架内运行新代码）`,
    'plugin.unload': (p) => `卸载运行中的插件 ${String(p.id || '')}`,
    'plugin.forget': (p) => `移除插件记录 ${String(p.id || '')}`,
    'plugin.config.set': (p) => `修改插件配置 ${String(p.id || '')}`,
    'plugin.config.reset': (p) => `恢复插件出厂设置（会清掉插件 API Key 等）${String(p.id || '')}`,
    'plugin.tool.call': (p) => `以宿主身份调用插件工具 ${String(p.name || '')}`,
    'identity.bind': (p) => `绑定身份映射（uin ${String(p.uin || '')} → openid）`,
    'identity.unbind': (p) => `解绑身份映射（uin ${String(p.uin || '')}）`,
    'group.ban_all': (p) => `${p.mode === 'none' || p.enable === false ? '关闭' : '开启'}群全员禁言（群 ${String(p.groupOpenid || p.groupId || '')}）`,
    'plugin.data.clear': (p) => `清空插件 ${String(p.id || '')} 的全部存档数据`,
    'media.image.delete': (p) => `删除 Markdown 图片素材 ${String(p.imageId || p.id || '')}`,
};
/** 判断高危确认级别：返回 'none' 或 'confirm' 以及一句中文摘要 */
export function confirmPolicyOf(method, params = {}, specialScope = '') {
    void specialScope;
    const p = params && typeof params === 'object' ? params : {};
    if (method === 'config.set') {
        if (p.owners === undefined && p.whitelist === undefined)
            return { level: 'none', summary: '改运行时配置' };
        const count = Array.isArray(p.owners) ? p.owners.length : '?';
        return { level: 'confirm', summary: `修改敏感配置（owners/whitelist），会直接改变谁能指挥机器人${p.owners ? `；新 owners 数量 ${count}` : ''}` };
    }
    if (method === 'qq.call') {
        if (qqApiRisk(p.method) === 'danger')
            return { level: 'confirm', summary: `调用不可逆官方接口 ${String(p.method || '')}（平台危险级）` };
        return { level: 'none', summary: `调用官方接口 ${String(p.method || '')}` };
    }
    const describer = CONFIRM_DESCRIBERS[method];
    return describer ? { level: 'confirm', summary: describer(p) } : { level: 'none', summary: method };
}
