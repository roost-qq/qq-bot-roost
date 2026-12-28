/**
 * L2 stdio ↔ Streamable HTTP 桥 与 L3 独立 HTTP 桥
 *
 * stdout 纪律：stdout 只写 JSON-RPC 协议帧（一行一 JSON），所有日志一律写 stderr。
 */
import http from 'node:http';
import https from 'node:https';
import readline from 'node:readline';
function writeStdout(obj) {
    try {
        process.stdout.write(`${JSON.stringify(obj)}\n`);
    }
    catch { /* 忽略管道写失败 */ }
}
function logStderr(msg) {
    try {
        process.stderr.write(`[roost-mcp] ${msg}\n`);
    }
    catch { /* 忽略 */ }
}
function timeoutForMessage(msg) {
    const name = String(msg?.params?.name || '');
    if (name === 'roost_events_wait') {
        const t = Number(msg?.params?.arguments?.timeoutMs) || 25000;
        return Math.min(80_000, Math.max(20_000, t + 15_000));
    }
    return 60_000;
}
/** 解析 SSE 响应文本块，支持跨 chunk 半行缓冲 */
function makeSseParser(onObj) {
    let buf = '';
    const flushEvent = (block) => {
        const dataLines = block.split(/\r?\n/)
            .filter((l) => l.startsWith('data:'))
            .map((l) => l.slice(5).trimStart());
        if (!dataLines.length)
            return;
        const data = dataLines.join('\n');
        try {
            onObj(JSON.parse(data));
        }
        catch { /* 非 JSON 注释/心跳跳过 */ }
    };
    return {
        feed(chunk) {
            buf += chunk;
            const blocks = buf.split(/\r?\n\r?\n/);
            buf = blocks.pop() ?? '';
            for (const b of blocks)
                flushEvent(b);
        },
        end() {
            if (buf.trim())
                flushEvent(buf);
            buf = '';
        },
    };
}
/** 向目标 `/mcp` 发一次 HTTP 请求，支持 JSON 与 SSE 两种响应（SSE 帧实时回调 onFrame） */
export function postUpstream(target, bodyObj, opts = {}) {
    return new Promise((resolve, reject) => {
        const u = new URL(target.url);
        const mod = u.protocol === 'https:' ? https : http;
        const body = Buffer.from(JSON.stringify(bodyObj));
        const headers = {
            'Content-Type': 'application/json',
            Accept: 'application/json, text/event-stream',
            'Content-Length': body.length,
            ...(target.token ? { Authorization: `Bearer ${target.token}` } : {}),
            ...(opts.sessionId ? { 'Mcp-Session-Id': opts.sessionId } : {}),
            ...(opts.protocolVersion ? { 'Mcp-Protocol-Version': opts.protocolVersion } : {}),
            ...opts.headers,
        };
        let responded = false;
        const req = mod.request(u, { method: 'POST', headers, timeout: opts.timeoutMs || 60_000 }, (res) => {
            const status = Number(res.statusCode || 0);
            const ct = String(res.headers['content-type'] || '');
            const sid = String(res.headers['mcp-session-id'] || '');
            if (status === 202 || (status >= 200 && status < 300 && !ct.includes('json') && !ct.includes('event-stream') && !ct)) {
                res.resume();
                res.on('end', () => {
                    responded = true;
                    resolve({ status, sessionId: sid, frames: [], empty: true });
                });
                return;
            }
            if (ct.includes('text/event-stream')) {
                const parser = makeSseParser((obj) => { opts.onFrame?.(obj); });
                res.setEncoding('utf8');
                res.on('data', (chunk) => parser.feed(String(chunk)));
                res.on('end', () => {
                    parser.end();
                    responded = true;
                    resolve({ status, sessionId: sid, streamed: true });
                });
                return;
            }
            const chunks = [];
            res.on('data', (c) => chunks.push(Buffer.isBuffer(c) ? c : Buffer.from(c)));
            res.on('end', () => {
                responded = true;
                const text = Buffer.concat(chunks).toString('utf8');
                let parsed = null;
                try {
                    parsed = text ? JSON.parse(text) : null;
                }
                catch {
                    parsed = null;
                }
                resolve({ status, sessionId: sid, json: parsed, text });
            });
        });
        req.on('timeout', () => req.destroy(new Error(`上游 MCP 请求超时（${opts.timeoutMs || 60000}ms）`)));
        req.on('error', (e) => {
            if (responded)
                return;
            reject(e);
        });
        opts.registerCancel?.(() => req.destroy(new Error('客户端取消了该请求')));
        req.write(body);
        req.end();
    });
}
export class StdioBridge {
    constructor(opts = {}) {
        this.targetOpts = opts;
        this.target = null;
        this.sessionId = '';
        this.protocolVersion = '';
        this.initParams = null;
        this.modernMode = false;
        this.inflight = new Map();
        this.getStreamReq = null;
        this.closed = false;
        this.initPromise = null;
        this.seq = 0;
    }
    refreshTarget() {
        this.target = typeof this.targetOpts.resolveTarget === 'function'
            ? this.targetOpts.resolveTarget() : this.targetOpts.target;
        return this.target;
    }
    async doInitialize() {
        this.refreshTarget();
        const params = this.initParams || { protocolVersion: '2025-11-25', capabilities: {}, clientInfo: { name: 'roost-stdio-bridge', version: '1.0.0' } };
        const initId = `bridge-init-${++this.seq}`;
        const r = await postUpstream(this.target, { jsonrpc: '2.0', id: initId, method: 'initialize', params }, {
            timeoutMs: 20_000,
        });
        if (r.status !== 200)
            throw new Error(`上游 initialize 失败（HTTP ${r.status}）：${JSON.stringify(r.json || r.text || '').slice(0, 200)}`);
        this.sessionId = r.sessionId || '';
        this.protocolVersion = String(r.json?.result?.protocolVersion || params.protocolVersion || '2025-11-25');
        // 握手后补 notifications/initialized（2026 无会话模式下同样无害）
        await this.postRaw({ jsonrpc: '2.0', method: 'notifications/initialized' }).catch(() => { });
        this.openGetStream();
    }
    async ensureSession() {
        if (this.sessionId || this.modernMode)
            return;
        if (!this.initPromise) {
            this.initPromise = this.doInitialize().finally(() => { this.initPromise = null; });
        }
        await this.initPromise;
    }
    openGetStream() {
        if (!this.sessionId)
            return;
        try {
            this.getStreamReq?.destroy();
        }
        catch { /* 忽略 */ }
        try {
            const u = new URL(this.refreshTarget().url);
            const mod = u.protocol === 'https:' ? https : http;
            const req = mod.request(u, {
                method: 'GET',
                headers: {
                    Accept: 'text/event-stream',
                    ...(this.target.token ? { Authorization: `Bearer ${this.target.token}` } : {}),
                    'Mcp-Session-Id': this.sessionId,
                },
                timeout: 0,
            }, (res) => {
                if (res.statusCode !== 200) {
                    res.resume();
                    return;
                }
                res.setEncoding('utf8');
                const parser = makeSseParser((obj) => { if (!this.closed)
                    writeStdout(obj); });
                res.on('data', (c) => parser.feed(String(c)));
                res.on('error', () => { });
            });
            req.on('error', () => { });
            this.getStreamReq = req;
            req.end();
        }
        catch { /* GET 流只是辅助通知，失败不影响 POST 主链路 */ }
    }
    async postRaw(payload, timeoutMs, cancelKey = '') {
        this.refreshTarget();
        try {
            const res = await postUpstream(this.target, payload, {
                sessionId: this.sessionId,
                protocolVersion: this.protocolVersion || (this.modernMode ? '2026-07-28' : ''),
                timeoutMs: timeoutMs || 60_000,
                onFrame: (obj) => { if (!this.closed)
                    writeStdout(obj); },
                registerCancel: (fn) => { if (cancelKey)
                    this.inflight.set(String(cancelKey), fn); },
            });
            if (res.sessionId)
                this.sessionId = res.sessionId;
            return res;
        }
        finally {
            if (cancelKey)
                this.inflight.delete(String(cancelKey));
        }
    }
    /** 转发一条客户端 JSON-RPC 消息并把该回给客户端的帧写回 stdout */
    async forwardMessage(msg) {
        // 客户端取消在途请求：既转发通知给上游，又立刻销毁本地挂起的 HTTP 请求
        if (msg?.method === 'notifications/cancelled') {
            const rid = msg.params?.requestId;
            if (rid !== undefined && this.inflight.has(String(rid))) {
                try {
                    this.inflight.get(String(rid))();
                }
                catch { /* 忽略 */ }
                this.inflight.delete(String(rid));
            }
            await this.postRaw(msg, 8000).catch(() => { });
            return;
        }
        // 客户端给上游反向请求（如 elicitation/create）的回执：转发给上游即可，本地无需回帧
        if (!msg?.method) {
            await this.postRaw(msg, 15000).catch(() => { });
            return;
        }
        if (msg.method === 'initialize') {
            this.initParams = msg.params || null;
            // 2026-07-28 无 initialize 走 server/discover，若客户端仍发 initialize 则透传并回写响应
            this.sessionId = '';
            this.protocolVersion = '';
        }
        if (msg.method === 'server/discover') {
            this.modernMode = true;
            this.protocolVersion = '2026-07-28';
        }
        try {
            if (msg.method !== 'initialize' && msg.method !== 'server/discover')
                await this.ensureSession();
            let res = null;
            const forward = async () => {
                const isInit = msg.method === 'initialize';
                res = await this.postRaw(msg, isInit ? 20_000 : timeoutForMessage(msg), isInit ? '' : String(msg.id ?? ''));
                return res;
            };
            await forward();
            // 框架重启后会话失效 → 上游回 HTTP 404 → 清掉旧 sessionId 重握手并重试一次
            if (res.status === 404 && msg.method !== 'server/discover') {
                this.sessionId = '';
                if (this.modernMode && !this.initParams) {
                    // 纯无状态模式无需会话
                }
                else {
                    await this.doInitialize();
                }
                await forward();
            }
            const payload = res.json !== null && res.json !== undefined ? res.json : (res.text ? { raw: res.text } : null);
            if (res.status === 202 || res.empty || msg.method.startsWith('notifications/'))
                return;
            if (res.streamed)
                return; // SSE 帧已通过 onFrame 实时写给客户端？注意：onFrame 在 postUpstream 回调里
            if (res.status >= 200 && res.status < 300) {
                if (payload !== null && payload !== undefined)
                    writeStdout(payload);
                return;
            }
            writeStdout({
                jsonrpc: '2.0', id: msg.id ?? null,
                error: { code: -32000, message: `Roost MCP 上游返回 HTTP ${res.status}：${String(payload?.error?.message || payload?.message || res.text || '').slice(0, 200)}` },
            });
        }
        catch (e) {
            if (this.closed)
                return;
            const isCancel = /取消/.test(String(e?.message || ''));
            if (isCancel)
                return;
            writeStdout({
                jsonrpc: '2.0', id: msg.id ?? null,
                error: { code: -32000, message: `连接 Roost MCP 失败：${String(e?.message ?? e).slice(0, 200)}。请确认本机 Roost 正在运行且已开启 MCP（可用 src/mcp-stdio.js --check 自检）` },
            });
        }
    }
    close() {
        this.closed = true;
        for (const fn of this.inflight.values()) {
            try {
                fn();
            }
            catch { /* 忽略 */ }
        }
        this.inflight.clear();
        try {
            this.getStreamReq?.destroy();
        }
        catch { /* 忽略 */ }
    }
}
export async function runStdioBridge(opts = {}) {
    const bridge = new StdioBridge(opts);
    const rl = readline.createInterface({ input: process.stdin, terminal: false, crlfDelay: Infinity });
    let closing = false;
    const shutdown = (code = 0) => {
        if (closing)
            return;
        closing = true;
        bridge.close();
        try {
            rl.close();
        }
        catch { /* 忽略 */ }
        // lifecycle-safe: 退出前给 stdout 一个短冲刷窗口，定时器 unref 不会卡常驻
        setTimeout(() => process.exit(code), 100).unref();
    };
    process.once('SIGINT', () => shutdown(0));
    process.once('SIGTERM', () => shutdown(0));
    process.once('exit', () => bridge.close());
    rl.on('line', (line) => {
        const s = line.trim();
        if (!s)
            return;
        let msg = null;
        try {
            msg = JSON.parse(s);
        }
        catch {
            writeStdout({ jsonrpc: '2.0', id: null, error: { code: -32700, message: 'Parse error' } });
            return;
        }
        if (Array.isArray(msg)) {
            for (const m of msg)
                void bridge.forwardMessage(m);
            return;
        }
        void bridge.forwardMessage(msg);
    });
    rl.on('close', () => shutdown(0));
    process.stdin.on('end', () => shutdown(0));
    process.stdin.on('close', () => shutdown(0));
    logStderr(`stdio 桥已启动（本地桥模式，日志只写 stderr）`);
    return new Promise(() => { });
}
/** L3 独立 HTTP 桥：在本地开一个转发端口，收到 /mcp 后转到本机或指定的目标 /mcp */
export async function runHttpBridge(opts = {}) {
    const host = String(opts.host || '127.0.0.1');
    const port = opts.port !== undefined && opts.port !== null && opts.port !== '' ? Number(opts.port) : 8931;
    const resolveTarget = opts.resolveTarget || (() => opts.target);
    const server = http.createServer((req, res) => {
        const url = new URL(req.url || '/', `http://${req.headers.host || '127.0.0.1'}`);
        if (url.pathname !== '/mcp' && url.pathname !== '/mcp/') {
            res.writeHead(404, { 'Content-Type': 'application/json' });
            res.end(JSON.stringify({ ok: false, error: { code: 'NOT_FOUND', message: '仅支持 /mcp' } }));
            return;
        }
        let target;
        try {
            target = resolveTarget();
        }
        catch (e) {
            res.writeHead(503, { 'Content-Type': 'application/json' });
            res.end(JSON.stringify({ ok: false, error: String(e?.message || e) }));
            return;
        }
        const incomingAuth = String(req.headers.authorization || '').trim();
        const u = new URL(target.url);
        const mod = u.protocol === 'https:' ? https : http;
        const headers = { ...req.headers, host: u.host };
        delete headers['content-length'];
        if (!incomingAuth && target.token)
            headers.authorization = `Bearer ${target.token}`;
        const body = [];
        req.on('data', (c) => body.push(Buffer.from(c)));
        req.on('end', () => {
            const buf = Buffer.concat(body);
            if (buf.length)
                headers['content-length'] = String(buf.length);
            else
                delete headers['content-length'];
            const up = mod.request(u, { method: req.method, headers, timeout: 90_000 }, (ur) => {
                const h = { ...ur.headers };
                delete h['transfer-encoding'];
                delete h['connection'];
                res.writeHead(Number(ur.statusCode || 502), h);
                ur.pipe(res);
            });
            up.on('timeout', () => up.destroy(new Error('上游超时')));
            up.on('error', (e) => {
                if (!res.headersSent)
                    res.writeHead(502, { 'Content-Type': 'application/json' });
                res.end(JSON.stringify({ ok: false, error: String(e?.message || e) }));
            });
            if (buf.length)
                up.write(buf);
            up.end();
        });
    });
    const bound = await new Promise((resolve, reject) => {
        server.once('error', reject);
        server.listen(port, host, () => resolve(Number(server.address()?.port || port)));
    });
    return { server, port: bound, url: `http://${host}:${bound}/mcp` };
}
/** `--check` 预检：验证本地桥到目标 `/mcp` 的初始化与 tools/list 可用 */
export async function preflightCheck(opts = {}) {
    const target = opts.target || (opts.resolveTarget ? opts.resolveTarget() : null);
    if (!target?.url)
        return { ok: false, error: '无法解析目标 /mcp 地址' };
    try {
        const init = await postUpstream(target, {
            jsonrpc: '2.0', id: 'check-init', method: 'initialize',
            params: { protocolVersion: '2025-11-25', capabilities: {}, clientInfo: { name: 'roost-mcp-check', version: '1.0' } },
        }, { timeoutMs: 10000 });
        if (init.status !== 200) {
            return { ok: false, url: target.url, httpStatus: init.status, error: init.status === 401 ? 'token 不匹配（401）：本地配置 token 与服务端不一致' : `initialize 返回 HTTP ${init.status}` };
        }
        const proto = init.json?.result?.protocolVersion || '2025-11-25';
        await postUpstream(target, { jsonrpc: '2.0', method: 'notifications/initialized' }, { sessionId: init.sessionId, protocolVersion: proto, timeoutMs: 5000 }).catch(() => { });
        const list = await postUpstream(target, { jsonrpc: '2.0', id: 'check-tools', method: 'tools/list', params: {} }, { sessionId: init.sessionId, protocolVersion: proto, timeoutMs: 10000 });
        const tools = list.json?.result?.tools;
        if (!Array.isArray(tools) || !tools.length)
            return { ok: false, url: target.url, error: 'tools/list 未返回有效工具列表' };
        if (init.sessionId) {
            // 预检会话随手关闭，不占服务端会话名额
            const u = new URL(target.url);
            const req = (u.protocol === 'https:' ? https : http).request(u, { method: 'DELETE', headers: { Authorization: target.token ? `Bearer ${target.token}` : '', 'Mcp-Session-Id': init.sessionId } });
            req.on('error', () => { });
            req.end();
        }
        return {
            ok: true, url: target.url, botId: target.botId || '', protocolVersion: proto,
            toolCount: tools.length, sampleTools: tools.slice(0, 8).map((t) => t.name),
            serverInfo: list.json?.result?.serverInfo || init.json?.result?.serverInfo || null,
            auth: target.token ? 'token 已加载（未打印）' : '未带 token',
        };
    }
    catch (e) {
        return { ok: false, url: target.url, error: String(e?.message ?? e) };
    }
}
