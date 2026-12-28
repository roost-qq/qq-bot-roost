/**
 * Roost 内建 MCP 服务端（Streamable HTTP，双时代协议兼容）
 * =====================================================
 *
 * - 纯 Node 实现，运行时零依赖、不需要 `ws`；
 * - 同时兼容：
 *   - `2026-07-28` 无状态代（`server/discover` 秒回、MRTR `input_required`、`resultType`）
 *   - `2025-11-25` / `2025-06-18` / `2025-03-26` / `2024-11-05` 握手会话代（`initialize`）
 * - 401 不带 `WWW-Authenticate`，且 `/.well-known/oauth-*` 回 404：防止客户端误入 OAuth 授权流；
 * - 会话过期回 HTTP 404（SDK 2.x / Claude / Codex 自动重连重握手）；
 * - 默认不发 2025 代反向弹窗（可用 `legacyElicitation:true` 显式开启）；不实现协议级 `tasks/*`。
 */
import http from 'node:http';
import crypto from 'node:crypto';
import { normalizeMcpConfig } from '../../config.js';
import { SPECIAL_TOOL_DEFS, buildMethodIndex, isExcludedForMcp, confirmPolicyOf, mcpEffectiveScopes, } from './policy.js';
import { listMcpTools, executeMcpTool } from './tools.js';
import { JobManager, toToolResult, toToolError } from './extras.js';
import { STATIC_RESOURCES, RESOURCE_TEMPLATES, PROMPTS, listResources, getPromptMessages, completeValue, } from './resources.js';
import { createLogger } from '../../logger.js';
const baseLog = createLogger('mcp');
const MAX_BODY = 16 * 1024 * 1024;
const MAX_SESSIONS = 64;
const MRTR_TTL_MS = 120_000;
const DEFAULT_LEGACY_VERSION = '2025-11-25';
const MODERN_VERSION = '2026-07-28';
const SUPPORTED_LEGACY = ['2025-11-25', '2025-06-18', '2025-03-26', '2024-11-05'];
const LOG_LEVELS = new Set(['debug', 'info', 'notice', 'warning', 'error', 'critical', 'alert', 'emergency']);
class RpcFault extends Error {
    code;
    constructor(code, message) {
        super(message);
        this.code = code;
    }
}
function tokenOk(given, want) {
    if (!want)
        return false;
    const a = Buffer.from(String(given ?? ''));
    const b = Buffer.from(String(want));
    if (a.length !== b.length)
        return false;
    return crypto.timingSafeEqual(a, b);
}
function tokenFromReq(req, url) {
    const m = /^Bearer\s+(.+)$/i.exec(String(req.headers?.authorization ?? ''));
    if (m)
        return m[1].trim();
    const q = url.searchParams.get('access_token');
    if (q)
        return q;
    return String(req.headers?.['x-roost-token'] ?? '').trim();
}
function sendJson(res, code, body, headers = {}) {
    if (res.writableEnded)
        return;
    const out = { 'Content-Type': 'application/json; charset=utf-8', ...headers };
    res.writeHead(code, out);
    res.end(body === undefined ? '' : JSON.stringify(body));
}
function stableStringify(v) {
    if (Array.isArray(v))
        return `[${v.map(stableStringify).join(',')}]`;
    if (v && typeof v === 'object') {
        return `{${Object.keys(v).sort().map((k) => `${JSON.stringify(k)}:${stableStringify(v[k])}`).join(',')}}`;
    }
    return JSON.stringify(v ?? null);
}
function redactPreview(v, depth = 0) {
    if (Array.isArray(v))
        return v.slice(0, 30).map((x) => redactPreview(x, depth + 1));
    if (!v || typeof v !== 'object' || depth > 4)
        return v;
    const out = {};
    for (const [k, val] of Object.entries(v)) {
        out[k] = /(secret|token|password|apikey|appSecret)/i.test(k) ? '***' : redactPreview(val, depth + 1);
    }
    return out;
}
function stripControlParams(params) {
    const out = { ...(params || {}) };
    for (const k of ['requestState', 'inputResponses', 'async'])
        delete out[k];
    return out;
}
function hashParams(params) {
    const clean = stripControlParams(params);
    delete clean.confirm;
    return crypto.createHash('sha256').update(stableStringify(clean)).digest('hex');
}
function instructionsText(mcpCfg, botId) {
    const mode = mcpCfg.toolMode || 'standard';
    return `Roost（栖）QQ 机器人框架内建 MCP（当前机器人 ${botId || 'main'}）。首次使用或连接异常时先调用 roost_verify 自检；回复群里/单聊消息优先用 msg_reply（传原消息 msgId 或 eventId），主动发消息用 msg_send，普通发消息不需要 confirm。精简模式 toolMode=${mode} 没铺出的能力可用 roost_tools_search 搜索、roost_describe 查参数，或用 roost_rpc 按方法原名调用全部非黑名单方法。收消息用 roost_events_wait 长轮询（传上次返回的 nextCursor 作 since，timeoutMs 不要超过 55000）：MCP 是客户端主动拉取模型，实时自动搭话请接 dsh-roost 宿主链路。超时长的操作可传 async:true 后用 roost_job 查询结果。改 owners/插件装卸等高危操作会走弹窗确认或要求向用户核实后传 confirm:true；manage 权限默认关闭。`;
}
function serverCapabilities() {
    return {
        tools: { listChanged: true },
        resources: { subscribe: true, listChanged: true },
        prompts: { listChanged: true },
        logging: {},
        completions: {},
    };
}
export class McpEndpoint {
    constructor(opts = {}) {
        this.bridge = opts.bridge || null;
        this.runtime = opts.runtime || opts.bridge?.runtime || {};
        this.methodsObj = opts.methods || null;
        this.getHostCfgFn = opts.getHostCfg || null;
        this.mcpCfgDirect = opts.mcpCfg || null;
        this.version = String(opts.version || '0.0.0');
        this.log = opts.log || ((m) => baseLog.info(m));
        this.sessions = new Map();
        this.sseClients = new Map();
        this.nextSseId = 0;
        this.jobs = new JobManager();
        this.hmacSecret = crypto.randomBytes(32);
        this.usedNonces = new Map();
        this.waiters = new Set();
        this.running = false;
        this.stopped = false;
        this.httpServer = null;
        this.httpPort = 0;
        this.standalone = false;
        this.indexCache = null;
        this.indexKey = '';
        this.toolMethodMap = new Map();
        this.lastToolGuardInfo = { unknownTools: [], unknownDisabled: [] };
        this.toolsNotifyTimer = null;
        this.unsubBridge = null;
        if (typeof this.bridge?.onEventItem === 'function') {
            this.unsubBridge = this.bridge.onEventItem(() => this.onBridgeEvent());
        }
        // lifecycle-safe: SSE 保活定时器单实例一份，句柄存 this.pingTimer，stop() 中 clearInterval
        this.pingTimer = setInterval(() => this.pingSseClients(), 25_000);
        this.pingTimer.unref?.();
    }
    /* ---------------- 配置与状态 ---------------- */
    currentHostCfg() {
        if (this.getHostCfgFn)
            return this.getHostCfgFn() || {};
        return this.bridge?.cfg || {};
    }
    currentMcpCfg() {
        const m = this.mcpCfgDirect ? this.mcpCfgDirect() : this.currentHostCfg().mcp;
        return normalizeMcpConfig(m);
    }
    methodsApi() {
        const m = this.bridge?.methods || this.methodsObj;
        if (!m)
            throw new Error('宿主方法表未就绪');
        return m;
    }
    describeMethods() {
        try {
            return this.methodsApi().describe();
        }
        catch {
            return [];
        }
    }
    effectiveScopes() {
        return mcpEffectiveScopes(this.currentMcpCfg());
    }
    resolveToken() {
        const mcpCfg = this.currentMcpCfg();
        return String(mcpCfg.token || this.currentHostCfg().token || '').trim();
    }
    getSpecialTool(name) {
        return SPECIAL_TOOL_DEFS.find((s) => s.name === name) || null;
    }
    getIndex() {
        const cfg = this.currentMcpCfg();
        const m = this.methodsApi();
        const sig = `${m.toolSignature?.() || ''}|${m.names().length}|${cfg.allowExcluded === true}`;
        if (!this.indexCache || this.indexKey !== sig) {
            this.indexCache = buildMethodIndex(this.describeMethods(), cfg);
            this.indexKey = sig;
        }
        return this.indexCache;
    }
    snapshot() {
        const cfg = this.currentMcpCfg();
        return {
            enabled: cfg.enabled,
            running: this.running,
            port: this.httpPort || 0,
            url: this.httpPort ? `http://${this.currentHostCfg().host || '127.0.0.1'}:${this.httpPort}/mcp` : '',
            sessions: this.sessions.size,
            toolMode: cfg.toolMode,
            confirmMode: cfg.confirmMode,
            scopes: [...this.effectiveScopes()],
            allowManage: cfg.allowManage,
            lastToolGuard: this.lastToolGuardInfo,
        };
    }
    /* ---------------- 生命周期与监听 ---------------- */
    start(opts = {}) {
        this.stopped = false;
        this.running = true;
        if (!opts.standalone) {
            this.standalone = false;
            this.httpPort = Number(opts.port) || this.bridge?.port || 0;
            return Promise.resolve(this.httpPort);
        }
        this.standalone = true;
        return this.listenStandalone(String(opts.host || '127.0.0.1'), opts.candidatePorts || [opts.port || 0]);
    }
    async listenStandalone(host, ports) {
        let lastErr = null;
        for (const p of ports) {
            const server = http.createServer((req, res) => {
                const url = new URL(req.url || '/', `http://${req.headers.host || '127.0.0.1'}`);
                void this.routeStandaloneHttp(req, res, url);
            });
            try {
                const bound = await new Promise((resolve, reject) => {
                    server.once('error', reject);
                    server.listen(p, host, () => {
                        server.removeListener('error', reject);
                        resolve(Number(server.address()?.port || p));
                    });
                });
                this.httpServer = server;
                this.httpPort = bound;
                return bound;
            }
            catch (e) {
                lastErr = e;
                try {
                    server.close();
                }
                catch { /* 忽略 */ }
                if (e?.code !== 'EADDRINUSE' && e?.code !== 'EACCES')
                    break;
            }
        }
        this.running = false;
        throw lastErr || new Error('MCP 端口监听失败');
    }
    async routeStandaloneHttp(req, res, url) {
        if (url.pathname === '/mcp' || url.pathname.startsWith('/mcp/') || url.pathname.startsWith('/.well-known/')) {
            await this.handleHttp(req, res, url);
            return;
        }
        sendJson(res, 404, { ok: false, error: { code: 'NOT_FOUND', message: '当前仅开放 /mcp 端点（未开启 /rpc、/events、/ws）' } });
    }
    async stop() {
        this.running = false;
        this.stopped = true;
        if (this.pingTimer)
            clearInterval(this.pingTimer);
        this.pingTimer = null;
        if (this.toolsNotifyTimer)
            clearTimeout(this.toolsNotifyTimer);
        this.toolsNotifyTimer = null;
        for (const s of this.sessions.values()) {
            for (const [, p] of s.pending || new Map()) {
                try {
                    clearTimeout(p.timer);
                }
                catch { /* 忽略 */ }
                p.resolve({ action: 'cancel' });
            }
            s.pending = new Map();
        }
        for (const c of this.sseClients.values()) {
            try {
                c.res.end();
            }
            catch { /* 忽略 */ }
        }
        this.sseClients.clear();
        this.sessions.clear();
        for (const wake of this.waiters)
            wake();
        this.waiters.clear();
        this.jobs.stop();
        try {
            this.unsubBridge?.();
        }
        catch { /* 忽略 */ }
        this.unsubBridge = null;
        if (this.httpServer) {
            const srv = this.httpServer;
            this.httpServer = null;
            await new Promise((resolve) => {
                const t = setTimeout(() => {
                    srv.closeAllConnections?.();
                    resolve();
                }, 1500);
                t.unref?.();
                srv.close(() => { clearTimeout(t); resolve(); });
                srv.closeAllConnections?.();
            });
        }
        this.httpPort = 0;
    }
    /* ---------------- HTTP 入口 ---------------- */
    originAllowed(req) {
        const origin = String(req.headers?.origin || '');
        if (!origin)
            return true;
        const cfg = this.currentMcpCfg();
        try {
            if (cfg.allowedOrigins.includes(origin))
                return true;
            return new URL(origin).host === String(req.headers.host || '');
        }
        catch {
            return false;
        }
    }
    async handleHttp(req, res, url) {
        try {
            if (url.pathname.startsWith('/.well-known/oauth') || url.pathname.startsWith('/mcp/.well-known/oauth')) {
                return sendJson(res, 404, { error: 'not_found' });
            }
            if (!this.currentMcpCfg().enabled) {
                return sendJson(res, 404, { ok: false, error: { code: 'NOT_FOUND', message: 'MCP 服务未启用' } });
            }
            if (!this.originAllowed(req)) {
                return sendJson(res, 403, { ok: false, error: { code: 'FORBIDDEN', message: '跨源请求被拒绝（可在 host.mcp.allowedOrigins 配置白名单）' } });
            }
            if (!tokenOk(tokenFromReq(req, url), this.resolveToken())) {
                // 故意不带 WWW-Authenticate：避免纯 Bearer 静态令牌触发客户端 OAuth 授权流程
                return sendJson(res, 401, { jsonrpc: '2.0', id: null, error: { code: -32001, message: 'Unauthorized: MCP access token 不正确' } });
            }
            if (req.method === 'DELETE') {
                const sid = String(req.headers['mcp-session-id'] || '');
                if (sid)
                    this.sessions.delete(sid);
                return sendJson(res, 200, { ok: true });
            }
            if (req.method === 'GET') {
                const sid = String(req.headers['mcp-session-id'] || '');
                if (sid && !this.sessions.has(sid)) {
                    return sendJson(res, 404, { jsonrpc: '2.0', id: null, error: { code: -32001, message: 'Session not found' } });
                }
                return this.openSseStream(req, res, sid);
            }
            if (req.method !== 'POST') {
                res.writeHead(405, { Allow: 'GET, POST, DELETE' });
                return res.end();
            }
            const raw = await this.readBody(req);
            if (raw === null)
                return sendJson(res, 413, { jsonrpc: '2.0', id: null, error: { code: -32600, message: 'Request body too large' } });
            let payload;
            try {
                payload = JSON.parse(raw.trim() || 'null');
            }
            catch {
                return sendJson(res, 400, { jsonrpc: '2.0', id: null, error: { code: -32700, message: 'Parse error' } });
            }
            const headerVer = String(req.headers['mcp-protocol-version'] || '');
            const sid = String(req.headers['mcp-session-id'] || '');
            let session = sid ? this.sessions.get(sid) || null : null;
            // 2026-07-28 探测端点：零阻塞同步秒回，不建会话（SDK 2.x / Claude Code 首选探测）
            if (!Array.isArray(payload) && payload?.method === 'server/discover') {
                return sendJson(res, 200, {
                    jsonrpc: '2.0',
                    id: payload.id ?? null,
                    result: {
                        protocolVersion: MODERN_VERSION,
                        capabilities: serverCapabilities(),
                        serverInfo: { name: 'roost', version: this.version },
                        instructions: instructionsText(this.currentMcpCfg(), String(this.runtime.id || '')),
                    },
                }, { 'Mcp-Protocol-Version': MODERN_VERSION });
            }
            if (sid && !session) {
                return sendJson(res, 404, { jsonrpc: '2.0', id: null, error: { code: -32001, message: 'Session not found or expired; please re-initialize' } });
            }
            if (Array.isArray(payload)) {
                if (!payload.length || payload.length > 50) {
                    return sendJson(res, 400, { jsonrpc: '2.0', id: null, error: { code: -32600, message: 'Batch must contain 1..50 items' } });
                }
                const ctx = this.makeContext(session, headerVer, null);
                const out = [];
                for (const item of payload) {
                    const r = await this.handleRpcSafe(item, ctx);
                    if (r !== null)
                        out.push(r);
                }
                if (!out.length) {
                    res.writeHead(202);
                    return res.end();
                }
                return sendJson(res, 200, out, session ? { 'Mcp-Session-Id': session.id } : {});
            }
            if (!session && payload?.method === 'initialize') {
                session = this.createSession(payload.params || {});
            }
            const ctx = this.makeContext(session, headerVer, payload);
            if (session) {
                session.lastSeenAt = Date.now();
            }
            const out = await this.handleRpcSafe(payload, ctx);
            if (out === null) {
                res.writeHead(202);
                return res.end();
            }
            return sendJson(res, 200, out, session?.id ? { 'Mcp-Session-Id': session.id } : {});
        }
        catch (e) {
            this.log(`MCP HTTP 处理异常：${e?.message || e}`);
            return sendJson(res, 500, { jsonrpc: '2.0', id: null, error: { code: -32603, message: String(e?.message || e) } });
        }
    }
    async readBody(req) {
        const chunks = [];
        let total = 0;
        for await (const c of req) {
            const b = Buffer.isBuffer(c) ? c : Buffer.from(c);
            total += b.length;
            if (total > MAX_BODY)
                return null;
            chunks.push(b);
        }
        return Buffer.concat(chunks).toString('utf8');
    }
    createSession(initParams) {
        const want = String(initParams.protocolVersion || '');
        const version = SUPPORTED_LEGACY.includes(want) ? want : DEFAULT_LEGACY_VERSION;
        while (this.sessions.size >= MAX_SESSIONS) {
            const oldestKey = this.sessions.keys().next().value;
            if (!oldestKey)
                break;
            this.sessions.delete(oldestKey);
        }
        const s = {
            id: crypto.randomUUID(),
            version,
            modern: false,
            clientCapabilities: initParams.capabilities && typeof initParams.capabilities === 'object' ? initParams.capabilities : {},
            subs: new Set(),
            logLevel: '',
            pending: new Map(),
            lastSeenAt: Date.now(),
            lastSubNotify: 0,
        };
        this.sessions.set(s.id, s);
        return s;
    }
    makeContext(session, headerVer, payload) {
        const ver = session ? session.version : (headerVer || DEFAULT_LEGACY_VERSION);
        const modern = ver === MODERN_VERSION || (headerVer === MODERN_VERSION && !session);
        const metaCaps = payload?.params?._meta?.['io.modelcontextprotocol/client-capabilities'];
        const caps = metaCaps && typeof metaCaps === 'object' ? metaCaps : (session?.clientCapabilities || {});
        return { session, version: ver, modern, clientCapabilities: caps, startedAt: Date.now() };
    }
    wrapResult(result, ctx, withTtl = false) {
        if (!ctx.modern)
            return withTtl ? { ...result, ttlMs: 0 } : result;
        return {
            resultType: 'complete',
            ...result,
            ...(withTtl ? { ttlMs: 0, cacheScope: 'private' } : {}),
        };
    }
    async handleRpcSafe(msg, ctx) {
        if (!msg || typeof msg !== 'object' || Array.isArray(msg)) {
            return { jsonrpc: '2.0', id: null, error: { code: -32600, message: 'Invalid Request' } };
        }
        const id = msg.id !== undefined ? msg.id : null;
        // 客户端对服务端反向请求的回执（有 id、无 method）：投递给 pending 挂起 Promise
        if (!msg.method) {
            if (msg.id !== undefined && ctx.session?.pending?.has(String(msg.id))) {
                const p = ctx.session.pending.get(String(msg.id));
                ctx.session.pending.delete(String(msg.id));
                clearTimeout(p.timer);
                p.resolve(msg.error ? { action: 'cancel' } : (msg.result || {}));
            }
            return null;
        }
        try {
            const result = await this.handleRpc(msg.method, msg.params || {}, ctx);
            if (result === null)
                return null;
            if (result && result.__rawRpcResult)
                return { jsonrpc: '2.0', id, result: result.value };
            return { jsonrpc: '2.0', id, result };
        }
        catch (e) {
            return {
                jsonrpc: '2.0', id,
                error: { code: Number(e?.code) || -32603, message: String(e?.message ?? e) },
            };
        }
    }
    async handleRpc(method, params, ctx) {
        if (method.startsWith('notifications/')) {
            if (method === 'notifications/initialized' && ctx.session)
                ctx.session.initialized = true;
            return null;
        }
        switch (method) {
            case 'initialize': {
                // initialize 永远正常应答，且绝不回 2026-07-28 给握手客户端（保持握手代语义）
                const s = ctx.session || this.createSession(params);
                ctx.session = s;
                const result = {
                    protocolVersion: s.version,
                    capabilities: serverCapabilities(),
                    serverInfo: { name: 'roost', version: this.version },
                    instructions: instructionsText(this.currentMcpCfg(), String(this.runtime.id || '')),
                };
                return this.wrapResult(result, ctx);
            }
            case 'ping':
                return this.wrapResult({}, ctx);
            case 'tools/list':
                return this.wrapResult({ tools: listMcpTools(this) }, ctx, true);
            case 'tools/call':
                return await this.handleToolsCall(params, ctx);
            case 'resources/list':
                return this.wrapResult({ resources: STATIC_RESOURCES }, ctx, true);
            case 'resources/templates/list':
                return this.wrapResult({ resourceTemplates: RESOURCE_TEMPLATES }, ctx, true);
            case 'resources/read': {
                const uri = String(params?.uri || '');
                const contents = uri ? await listResources(this, uri) : null;
                if (!contents)
                    throw new RpcFault(-32602, `未知资源：${uri || '(空)'}`);
                return this.wrapResult({ contents }, ctx);
            }
            case 'resources/subscribe': {
                const uri = String(params?.uri || '');
                if (!uri.startsWith('roost://'))
                    throw new RpcFault(-32602, '不支持的资源 URI');
                if (ctx.session && uri && ctx.session.subs.size < 32)
                    ctx.session.subs.add(uri);
                return this.wrapResult({}, ctx);
            }
            case 'resources/unsubscribe': {
                if (ctx.session)
                    ctx.session.subs.delete(String(params?.uri || ''));
                return this.wrapResult({}, ctx);
            }
            case 'prompts/list':
                return this.wrapResult({ prompts: PROMPTS }, ctx, true);
            case 'prompts/get': {
                const p = getPromptMessages(this, String(params?.name || ''), params?.arguments || {});
                if (!p)
                    throw new RpcFault(-32602, `未知 Prompt：${String(params?.name || '')}`);
                return this.wrapResult(p, ctx);
            }
            case 'completion/complete':
                return this.wrapResult(await completeValue(this, params), ctx);
            case 'logging/setLevel': {
                const lv = String(params?.level || '');
                if (!LOG_LEVELS.has(lv))
                    throw new RpcFault(-32602, `不支持的日志级别：${lv}`);
                if (ctx.session)
                    ctx.session.logLevel = lv;
                return this.wrapResult({}, ctx);
            }
            default:
                throw new RpcFault(-32601, `Method not found: ${method}`);
        }
    }
    /* ---------------- 工具调用、确认（MRTR / confirm / legacy） ---------------- */
    listTools() {
        return listMcpTools(this);
    }
    async handleToolsCall(params, ctx) {
        try {
            const name = String(params?.name || '');
            const rawArgs = params?.arguments && typeof params.arguments === 'object' && !Array.isArray(params.arguments)
                ? { ...params.arguments } : {};
            const requestState = params?.requestState ?? rawArgs.requestState ?? params?._meta?.['io.modelcontextprotocol/request-state'];
            const inputResponses = params?.inputResponses ?? rawArgs.inputResponses;
            delete rawArgs.requestState;
            delete rawArgs.inputResponses;
            if (requestState) {
                const vr = this.verifyMrtr(requestState, name, rawArgs, inputResponses);
                if (!vr.ok)
                    return toToolError({ code: vr.code || 'CONFIRM_REJECTED', message: vr.message });
                ctx.mrtrProof = { method: vr.method, hash: hashParams(vr.params) };
            }
            const out = await executeMcpTool(this, name, rawArgs, { ...ctx, fromToolCall: true });
            if (out && out.__mrtr)
                return { __rawRpcResult: true, value: out.value };
            return this.wrapResult(out, ctx);
        }
        catch (e) {
            return toToolError({ code: e?.code || 'TOOL_INTERNAL', message: String(e?.message ?? e) });
        }
    }
    /** 供 tools.ts 调用：统一做黑名单/scope/确认检查并调用宿主方法 */
    async invokeMethod(method, params, ctx = {}) {
        const cfg = this.currentMcpCfg();
        if (isExcludedForMcp(method, cfg)) {
            return toToolError({ code: 'EXCLUDED_METHOD', message: `方法 ${method} 在 MCP 默认剔除名单中（内部回执/本机弹窗登录/开放平台高危写/纯网页渲染），已拦截` });
        }
        if (!this.methodsApi().names().includes(method)) {
            return toToolError({ code: 'NOT_FOUND', message: `宿主协议没有方法 ${method}（可用 roost_tools_search 或 system.capabilities 查清单）` });
        }
        const scope = this.describeMethods().find((x) => x.name === method)?.scope || 'read';
        if (!this.effectiveScopes().has(scope)) {
            return toToolError({ code: 'NO_SCOPE', message: `方法 ${method} 需要 ${scope} 权限，当前 MCP token 权限为 ${[...this.effectiveScopes()].join('+')}。如需 manage 请由管理员在面板「外接 → MCP」显式开启 allowManage（不能通过 config.set 修改）。` });
        }
        const clean = stripControlParams(params || {});
        const policy = cfg.confirmMode === 'off' ? { level: 'none', summary: method } : confirmPolicyOf(method, clean, scope);
        if (policy.level === 'confirm') {
            const mrtrOk = ctx.mrtrProof && ctx.mrtrProof.method === method && ctx.mrtrProof.hash === hashParams(clean);
            if (mrtrOk) {
                clean.confirm = true;
            }
            else if (!ctx.modern && cfg.legacyElicitation === true && this.clientSupportsElicitation(ctx)) {
                const action = await this.requestLegacyElicitation(ctx.session, policy.summary, method);
                if (action !== 'accept') {
                    return toToolError({ code: 'CONFIRM_NOT_ACCEPTED', message: `用户未确认或弹窗超时（结果：${action}），操作未执行，也不会自动降级。` });
                }
                clean.confirm = true;
            }
            else if (ctx.modern && this.clientSupportsElicitation(ctx)) {
                // 2026 代且声明了 elicitation：优先弹真人窗（MRTR），不直接信模型自填 confirm:true
                const raw = this.buildMrtrChallenge(method, clean, policy.summary);
                if (ctx.fromToolCall)
                    return { __mrtr: true, value: raw };
                return raw;
            }
            else if (params.confirm === true) {
                clean.confirm = true;
            }
            else {
                return toToolError({ code: 'CONFIRM_REQUIRED', message: `高危操作待确认：${policy.summary}。请先把下面预览告知用户并征得明确同意，然后在参数中加 confirm:true 重新调用（本次未执行、未自动降级）。` }, { confirmRequired: true, preview: { method, summary: policy.summary, params: redactPreview(clean) } });
            }
        }
        try {
            const result = await this.methodsApi().call(method, clean, {
                scopes: this.effectiveScopes(),
                client: 'mcp',
                via: 'mcp',
            });
            return toToolResult(result);
        }
        catch (e) {
            return toToolError(e);
        }
    }
    clientSupportsElicitation(ctx) {
        return Boolean(ctx.clientCapabilities?.elicitation);
    }
    buildMrtrChallenge(method, params, summary) {
        const nonce = crypto.randomBytes(16).toString('hex');
        const payload = { m: method, h: hashParams(params), n: nonce, exp: Date.now() + MRTR_TTL_MS };
        const body = Buffer.from(JSON.stringify(payload)).toString('base64url');
        const sig = crypto.createHmac('sha256', this.hmacSecret).update(body).digest('base64url');
        return {
            resultType: 'input_required',
            inputRequests: {
                confirm: {
                    method: 'elicitation/create',
                    params: {
                        mode: 'form',
                        message: `Roost 请求执行高危操作：${summary}\n\n目标参数：${JSON.stringify(redactPreview(params)).slice(0, 400)}\n\n确认执行请勾选同意后提交；取消或拒绝将不会执行。`,
                        requestedSchema: {
                            type: 'object',
                            properties: { approved: { type: 'boolean', title: '确认执行该高危操作', description: '勾选并提交即视为同意本次操作' } },
                            required: [],
                        },
                    },
                },
            },
            requestState: `${body}.${sig}`,
        };
    }
    verifyMrtr(requestState, toolName, args, inputResponses) {
        const parts = String(requestState).split('.');
        if (parts.length !== 2)
            return { ok: false, code: 'CONFIRM_STATE_INVALID', message: '确认状态格式无效，请重新发起操作' };
        const [body, sig] = parts;
        const expected = crypto.createHmac('sha256', this.hmacSecret).update(body).digest();
        const got = Buffer.from(sig, 'base64url');
        if (got.length !== expected.length || !crypto.timingSafeEqual(got, expected)) {
            return { ok: false, code: 'CONFIRM_STATE_INVALID', message: '确认签名无效（可能是伪造或跨实例重放），请重新发起操作' };
        }
        let payload;
        try {
            payload = JSON.parse(Buffer.from(body, 'base64url').toString('utf8'));
        }
        catch {
            return { ok: false, code: 'CONFIRM_STATE_INVALID', message: '确认状态无法解析' };
        }
        if (!payload.exp || payload.exp < Date.now())
            return { ok: false, code: 'CONFIRM_EXPIRED', message: '确认已超时失效，请重新发起高危操作' };
        if (this.usedNonces.has(payload.n))
            return { ok: false, code: 'CONFIRM_REPLAYED', message: '该确认已被使用过一次（防重复执行），如需再次操作请重新发起' };
        let method = '';
        if (toolName === 'roost_rpc')
            method = String(args?.method || '');
        else {
            const idx = this.getIndex();
            method = idx.byTool.get(toolName)?.method || (idx.byMethod.has(toolName) ? toolName : '');
        }
        if (!method || method !== payload.m)
            return { ok: false, code: 'CONFIRM_MISMATCH', message: '确认状态与目标方法不匹配' };
        const clean = toolName === 'roost_rpc' ? { ...(args?.params || {}) } : { ...args };
        if (hashParams(clean) !== payload.h)
            return { ok: false, code: 'CONFIRM_PARAMS_CHANGED', message: '确认后参数发生变化，出于安全已拒绝执行（请重新发起确认）' };
        const ir = inputResponses && typeof inputResponses === 'object'
            ? (inputResponses.confirm || inputResponses[Object.keys(inputResponses)[0]] || inputResponses)
            : null;
        const action = String(ir?.action || '').toLowerCase();
        if (action === 'decline' || action === 'cancel' || !ir) {
            return { ok: false, code: 'USER_DECLINED', message: action === 'cancel' ? '用户取消了本次高危操作，未执行。' : '用户拒绝了本次高危操作，未执行。' };
        }
        if (action !== 'accept' && ir?.content?.approved !== true) {
            return { ok: false, code: 'USER_DECLINED', message: '未收到明确的用户同意（未勾选确认），操作未执行。' };
        }
        // 全部通过后才消费一次性 nonce（校验失败不烧 nonce，允许客户端修正弹窗结构重试）
        this.usedNonces.set(payload.n, payload.exp);
        for (const [k, exp] of this.usedNonces)
            if (exp < Date.now())
                this.usedNonces.delete(k);
        return { ok: true, method, params: clean };
    }
    /** 可选（默认关）：2025 代通过 SSE GET 流反向发 elicitation/create，超时/拒绝一律不执行 */
    async requestLegacyElicitation(session, summary, method) {
        if (!session || !session.id)
            return 'decline';
        const hasStream = [...this.sseClients.values()].some((c) => c.sessionId === session.id);
        if (!hasStream)
            return 'decline';
        const id = `elicit-${crypto.randomUUID()}`;
        return await new Promise((resolve) => {
            const timer = setTimeout(() => {
                session.pending.delete(id);
                resolve('cancel');
            }, 30_000);
            timer.unref?.();
            session.pending.set(id, {
                timer,
                resolve: (r) => {
                    if (r?.action === 'accept' && r?.content?.approved !== false)
                        resolve('accept');
                    else if (r?.action === 'decline')
                        resolve('decline');
                    else
                        resolve('cancel');
                },
            });
            const ok = this.sendToSession(session.id, {
                jsonrpc: '2.0', id, method: 'elicitation/create',
                params: {
                    mode: 'form',
                    message: `Roost 高危操作确认：${summary}`,
                    requestedSchema: { type: 'object', properties: { approved: { type: 'boolean', title: '确认执行' } }, required: [] },
                },
            });
            if (!ok) {
                clearTimeout(timer);
                session.pending.delete(id);
                resolve('decline');
            }
        });
    }
    /* ---------------- 内部执行 / 事件与通知 ---------------- */
    async invokeRaw(method, params) {
        return await this.methodsApi().call(method, params, { scopes: this.effectiveScopes(), client: 'mcp-internal' });
    }
    toolMethodNameOf(toolName) {
        return this.toolMethodMap?.get(toolName) || toolName;
    }
    async callMethodWithInternalConfirm(method, params) {
        return await this.invokeMethod(method, params, { modern: false, mrtrConfirmed: true });
    }
    /* ---------------- 事件唤醒 / 长轮询 / SSE 通知 ---------------- */
    onBridgeEvent() {
        for (const wake of [...this.waiters])
            wake();
        this.waiters.clear();
        const now = Date.now();
        for (const s of this.sessions.values()) {
            if (!s.subs?.size || now - s.lastSubNotify < 1500)
                continue;
            for (const uri of s.subs) {
                s.lastSubNotify = now;
                this.sendToSession(s.id, { jsonrpc: '2.0', method: 'notifications/resources/updated', params: { uri } });
            }
        }
    }
    waitForEvent(timeoutMs) {
        return new Promise((resolve) => {
            let done = false;
            const finish = () => {
                if (done)
                    return;
                done = true;
                clearTimeout(timer);
                this.waiters.delete(finish);
                resolve();
            };
            const timer = setTimeout(finish, Math.max(10, timeoutMs));
            this.waiters.add(finish);
        });
    }
    emitAuditLog(session, method, ok, startedAt) {
        if (!session?.logLevel || !['debug', 'info', 'notice'].includes(session.logLevel))
            return;
        this.sendToSession(session.id, {
            jsonrpc: '2.0',
            method: 'notifications/message',
            params: { level: 'info', logger: 'roost.mcp', data: { method, ok, ms: Math.max(0, Date.now() - startedAt) } },
        });
    }
    notifyToolsChanged() {
        if (this.toolsNotifyTimer)
            clearTimeout(this.toolsNotifyTimer);
        this.toolsNotifyTimer = setTimeout(() => {
            this.toolsNotifyTimer = null;
            const msg = { jsonrpc: '2.0', method: 'notifications/tools/list_changed' };
            for (const c of this.sseClients.values()) {
                try {
                    c.res.write(`event: message\ndata: ${JSON.stringify(msg)}\n\n`);
                }
                catch { /* 忽略 */ }
            }
        }, 200);
        this.toolsNotifyTimer.unref?.();
    }
    sendToSession(sessionId, obj) {
        let sent = false;
        for (const c of this.sseClients.values()) {
            if (c.sessionId !== sessionId)
                continue;
            try {
                c.res.write(`event: message\ndata: ${JSON.stringify(obj)}\n\n`);
                sent = true;
            }
            catch { /* 忽略 */ }
        }
        return sent;
    }
    openSseStream(req, res, sessionId) {
        res.writeHead(200, {
            'Content-Type': 'text/event-stream; charset=utf-8',
            'Cache-Control': 'no-cache, no-transform',
            Connection: 'keep-alive',
            'X-Accel-Buffering': 'no',
            ...(sessionId ? { 'Mcp-Session-Id': sessionId } : {}),
        });
        res.write(': roost-mcp\n\n');
        const id = ++this.nextSseId;
        this.sseClients.set(id, { res, sessionId });
        req.on('close', () => { this.sseClients.delete(id); });
    }
    pingSseClients() {
        if (!this.sseClients.size)
            return;
        for (const c of this.sseClients.values()) {
            try {
                c.res.write(': keepalive\n\n');
            }
            catch { /* 忽略 */ }
        }
    }
}
