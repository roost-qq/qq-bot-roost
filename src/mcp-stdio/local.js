/**
 * 本地 Roost 目录、配置、面板 API 与 `/mcp` 端点发现（纯本地文件与回环 HTTP，不读外网）
 */
import fs from 'node:fs';
import path from 'node:path';
import http from 'node:http';
import crypto from 'node:crypto';
import os from 'node:os';
export function readJsonSafe(file) {
    try {
        return JSON.parse(fs.readFileSync(file, 'utf8'));
    }
    catch {
        return null;
    }
}
export function dirHashOf(dir) {
    const normalized = path.resolve(String(dir || '')).replace(/^([a-z]):/, (_, d) => d.toUpperCase() + ':');
    return crypto.createHash('sha256').update(normalized).digest('hex').slice(0, 12);
}
export function isRoostDir(dir) {
    if (!dir)
        return false;
    const pkg = readJsonSafe(path.join(dir, 'package.json'));
    if (pkg?.name === 'qq-bot-roost')
        return true;
    return fs.existsSync(path.join(dir, 'src', 'main.js')) && fs.existsSync(path.join(dir, 'src', 'host', 'methods.js'));
}
/** 按给定目录、当前工作目录、`~/roost` 顺序找 Roost 根目录；found 可包含「目录候选但缺 MCP 文件」情况 */
export function findRoostRoots(hintDir = '', cwd = process.cwd()) {
    const out = [];
    const add = (d) => {
        const abs = d ? path.resolve(d) : '';
        if (abs && !out.includes(abs) && isRoostDir(abs))
            out.push(abs);
    };
    if (hintDir)
        add(hintDir);
    add(cwd);
    // 工作区可能是 monorepo 子目录：向上找两级 douluo/bot 或同级 bot
    add(path.join(cwd, '..', 'douluo', 'bot'));
    add(path.join(cwd, '..', 'bot'));
    add(path.join(os.homedir(), 'roost'));
    return out;
}
export function resolvePrimaryRoot(hintDir = '') {
    const roots = findRoostRoots(hintDir);
    if (hintDir && isRoostDir(hintDir))
        return path.resolve(hintDir);
    if (!roots.length)
        throw new Error('没找到本机 Roost 目录（请用 --dir 指定包含 package.json 与 src/main.js 的 Roost 安装目录）');
    return roots[0];
}
/** 面板真实监听端口：data/ports.json 的 roost.actual 优先（并校验 PID 存活），退回配置里的 webui.port */
export function panelInfo(dir) {
    const globalCfg = readJsonSafe(path.join(dir, 'config', 'bot.json')) || {};
    const w = globalCfg.webui || {};
    const portsFile = readJsonSafe(path.join(dir, 'data', 'ports.json'));
    const lease = portsFile?.roost;
    let port = Number(w.port) || 15207;
    let pid = 0;
    if (lease && Number(lease.actual) > 0) {
        const p = Number(lease.pid) || 0;
        let alive = true;
        if (p > 0) {
            try {
                process.kill(p, 0);
                alive = true;
            }
            catch (e) {
                alive = e?.code === 'EPERM';
            }
        }
        if (alive) {
            port = Number(lease.actual);
            pid = p;
        }
    }
    return {
        port,
        pid,
        host: String(w.host || '127.0.0.1'),
        accessKey: String(w.accessKey || w.token || ''),
        loginPassword: String(w.loginPassword || ''),
        enabled: w.enabled !== false,
        baseUrl: `http://127.0.0.1:${port}`,
    };
}
function rawHttpJson(port, method, pathname, body, headers, timeoutMs) {
    return new Promise((resolve, reject) => {
        const payload = body !== undefined ? Buffer.from(JSON.stringify(body)) : null;
        const req = http.request({
            host: '127.0.0.1', port, path: pathname, method,
            headers: {
                Accept: 'application/json',
                ...(payload ? { 'Content-Type': 'application/json', 'Content-Length': payload.length } : {}),
                ...headers,
            },
            timeout: timeoutMs,
        }, (res) => {
            const chunks = [];
            res.on('data', (c) => chunks.push(Buffer.isBuffer(c) ? c : Buffer.from(c)));
            res.on('end', () => {
                const text = Buffer.concat(chunks).toString('utf8');
                let parsed = null;
                try {
                    parsed = text ? JSON.parse(text) : null;
                }
                catch {
                    parsed = { rawText: text.slice(0, 500) };
                }
                resolve({ status: Number(res.statusCode || 0), headers: res.headers, body: parsed });
            });
        });
        req.on('timeout', () => req.destroy(new Error(`面板请求超时（${timeoutMs}ms）`)));
        req.on('error', reject);
        if (payload)
            req.write(payload);
        req.end();
    });
}
/** 带本地凭证（X-Access-Key，或 loginPassword 走 /api/login 换 Cookie）调用面板 API；不写日志到 stdout */
export async function panelApi(dir, pathname, { method = 'GET', body, timeoutMs = 15000 } = {}) {
    const info = panelInfo(dir);
    const headers = {};
    if (info.accessKey)
        headers['X-Access-Key'] = info.accessKey;
    let out = await rawHttpJson(info.port, method, pathname, body, headers, timeoutMs);
    if (out.status === 401 || out.status === 403) {
        const loginKey = info.loginPassword || info.accessKey;
        if (loginKey) {
            const login = await rawHttpJson(info.port, 'POST', '/api/login', { key: loginKey }, {}, 8000);
            const setCookie = login.headers['set-cookie'];
            const cookieLine = Array.isArray(setCookie) ? setCookie[0] : String(setCookie || '');
            const m = /roost_sid=([a-f0-9]{64})/.exec(cookieLine);
            if (m)
                out = await rawHttpJson(info.port, method, pathname, body, { Cookie: `roost_sid=${m[1]}` }, timeoutMs);
        }
    }
    return out;
}
/** 读取面板 HTTP 探活：/healthz 即使返回 503（如缺凭证）也算面板进程已活着，核对 dirHash 防认错目录 */
export async function probePanelHealth(dir, timeoutMs = 2000) {
    const info = panelInfo(dir);
    const wantHash = dirHashOf(dir);
    const r = await new Promise((resolve) => {
        const req = http.get({ host: '127.0.0.1', port: info.port, path: '/healthz', timeout: timeoutMs }, (res) => {
            const chunks = [];
            res.on('data', (c) => chunks.push(Buffer.isBuffer(c) ? c : Buffer.from(c)));
            res.on('end', () => {
                let j = null;
                try {
                    j = JSON.parse(Buffer.concat(chunks).toString('utf8'));
                }
                catch { /* 非 JSON */ }
                resolve({ ok: true, httpStatus: Number(res.statusCode || 0), body: j });
            });
        });
        req.on('timeout', () => { req.destroy(); resolve({ ok: false, error: 'timeout' }); });
        req.on('error', (e) => resolve({ ok: false, error: String(e?.message || e) }));
    });
    if (!r.ok)
        return { reachable: false, port: info.port, baseUrl: info.baseUrl, error: r.error };
    const hashMatch = Boolean(r.body?.dirHash && r.body.dirHash === wantHash);
    return {
        reachable: true, port: info.port, baseUrl: info.baseUrl, httpStatus: r.httpStatus,
        dirHash: r.body?.dirHash || '', expectedDirHash: wantHash, dirHashMatch: hashMatch,
        body: r.body,
    };
}
export function mcpDiscoveryFile(dir) {
    return path.join(dir, 'data', 'mcp-endpoints.json');
}
export function listLocalBotIds(dir) {
    try {
        return fs.readdirSync(path.join(dir, 'config', 'bots'))
            .filter((f) => f.endsWith('.json'))
            .map((f) => f.slice(0, -5))
            .sort();
    }
    catch {
        return [];
    }
}
export function readLocalTokenForBot(dir, botId) {
    const c = readJsonSafe(path.join(dir, 'config', 'bots', `${botId}.json`)) || {};
    return String(c?.host?.mcp?.token || c?.host?.token || '').trim();
}
/**
 * 解析 stdio/HTTP 桥要连的目标 `/mcp` URL 和 token。
 *
 * 安全铁律：显式给了 `--url`（远端/跨机）时，绝不偷读本机配置文件的 token 发过去；
 * 远端 token 只能来自 `--token` 或环境变量 `ROOST_MCP_TOKEN`。
 */
export function resolveBridgeTarget(opts = {}) {
    const env = opts.env || process.env;
    const explicitUrl = String(opts.url || '').trim();
    if (explicitUrl) {
        const token = String(opts.token || env.ROOST_MCP_TOKEN || '').trim();
        return { url: explicitUrl, token, botId: String(opts.bot || ''), source: 'explicit-url' };
    }
    const dir = resolvePrimaryRoot(String(opts.dir || ''));
    const disc = readJsonSafe(mcpDiscoveryFile(dir));
    const botsMap = disc?.bots && typeof disc.bots === 'object' ? disc.bots : {};
    const entries = Object.values(botsMap).filter((e) => e && e.url);
    const bot = String(opts.bot || '').trim();
    let chosen = bot ? botsMap[bot] : null;
    if (!bot && !chosen && entries.length === 1)
        chosen = entries[0];
    if (!chosen && !bot && entries.length > 1) {
        chosen = entries.find((e) => e.botId === 'main') || null;
    }
    if (bot && !chosen) {
        const avail = Object.keys(botsMap).join('、') || '(空)';
        throw new Error(`本机 MCP 发现文件里没有机器人 "${bot}"（已发现的机器人：${avail}）。请核对 --bot 或确认该机器人已开 MCP。`);
    }
    const botId = bot || String(chosen?.botId || 'main');
    if (!chosen)
        throw new Error(`本机发现文件里没有找到机器人 ${botId} 的 MCP 监听记录（请确认 Roost 已开启 MCP 并在运行中；可先用 --discover 查看已发现的机器人）`);
    const token = String(opts.token || readLocalTokenForBot(dir, String(chosen.botId || botId)) || '').trim();
    return { url: String(chosen.url), token, botId: String(chosen.botId || botId), source: 'discovery', root: dir };
}
