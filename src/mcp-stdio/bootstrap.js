/**
 * 场景 A / 场景 B 的框架定位、后台启停、扫码登录与凭证上线原语
 *
 * 输出契约：导出函数只返回**脱敏 JSON 对象**（绝不包含 `appSecret`、token 或票据）；
 * 文件读写严格限定在目标 Roost 目录内，启停只针对属于本目录的进程 PID。
 */
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import { spawn, execFileSync } from 'node:child_process';
import { findRoostRoots, readJsonSafe, panelInfo, panelApi, probePanelHealth, listLocalBotIds, mcpDiscoveryFile, dirHashOf, } from './local.js';
import { resolveNodeBinary } from './node-resolver.js';
function redactBotSummary(c) {
    return {
        id: String(c?.id || ''),
        name: String(c?.name || ''),
        enabled: c?.enabled !== false,
        hasCredentials: Boolean(c?.appId && c?.appSecret),
        appId: c?.appId ? String(c.appId) : '',
        mcpEnabled: c?.host?.mcp?.enabled === true,
        hostEnabled: c?.host?.enabled === true,
    };
}
async function probeOneCandidate(dir) {
    const pkg = readJsonSafe(path.join(dir, 'package.json')) || {};
    const bots = listLocalBotIds(dir)
        .map((id) => redactBotSummary({ id, ...(readJsonSafe(path.join(dir, 'config', 'bots', `${id}.json`)) || {}) }));
    const info = panelInfo(dir);
    const health = info.enabled ? await probePanelHealth(dir, 1500) : { reachable: false, panelDisabled: true };
    const disc = readJsonSafe(mcpDiscoveryFile(dir));
    return {
        dir,
        dirHash: dirHashOf(dir),
        version: pkg.version || '',
        hasMcpBridgeFile: fs.existsSync(path.join(dir, 'src', 'mcp-stdio.js')),
        hasMcpCode: fs.existsSync(path.join(dir, 'src', 'host', 'mcp', 'server.js')),
        nodeModulesPresent: fs.existsSync(path.join(dir, 'node_modules')),
        panel: { enabled: info.enabled, port: info.port, accessKeySet: Boolean(info.accessKey), loginPasswordSet: Boolean(info.loginPassword) },
        panelHealth: {
            reachable: Boolean(health.reachable), httpStatus: health.httpStatus || 0,
            dirHashMatch: Boolean(health.dirHashMatch),
        },
        bots,
        mcpDiscovery: disc?.bots ? Object.keys(disc.bots) : [],
    };
}
export async function runProbe(opts = {}) {
    const roots = opts.dir && fs.existsSync(path.resolve(opts.dir))
        ? [path.resolve(opts.dir), ...findRoostRoots('', opts.cwd || process.cwd())]
        : findRoostRoots('', opts.cwd || process.cwd());
    const candidates = [];
    for (const dir of [...new Set(roots)])
        candidates.push(await probeOneCandidate(dir));
    const running = candidates.filter((c) => c.panelHealth.reachable);
    const hint = candidates.length === 0
        ? '本机未找到 Roost 安装目录（场景 B：请引导下载安装框架并启动，再走 --qr-start/--qr-poll）'
        : running.length > 1 ? '有多个 Roost 面板在运行，请把多个目录列给用户确认后指定 --dir' : undefined;
    return {
        ok: candidates.length > 0,
        runningCount: running.length,
        recommendation: running.length === 1 ? 'use-running' : candidates.length ? 'use-first' : 'install-new',
        candidates,
        hint,
    };
}
export function pidAlive(pid) {
    if (!pid || pid <= 0)
        return false;
    try {
        process.kill(pid, 0);
        return true;
    }
    catch (e) {
        return e?.code === 'EPERM';
    }
}
/** 查询 PID 命令行并校验确实属于该 Roost 目录（防止误杀别的 node 进程） */
export function isOwnRoostProcess(pid, dir, fromLaunch = false) {
    if (!pidAlive(pid))
        return false;
    const norm = (s) => String(s || '').toLowerCase().replace(/\\/g, '/');
    const rootNorm = norm(path.resolve(dir));
    try {
        let cmdline = '';
        if (process.platform === 'win32') {
            const out = execFileSync('powershell.exe', [
                '-NoProfile', '-NonInteractive', '-Command',
                `(Get-CimInstance Win32_Process -Filter "ProcessId=${pid}").CommandLine`,
            ], { encoding: 'utf8', timeout: 8000, windowsHide: true }).trim();
            cmdline = norm(out);
        }
        else {
            cmdline = norm(execFileSync('ps', ['-p', String(pid), '-o', 'args='], { encoding: 'utf8', timeout: 5000 }).trim());
        }
        if (!cmdline.includes('main.js'))
            return false;
        return cmdline.includes(rootNorm) || fromLaunch;
    }
    catch {
        return false;
    }
}
/** 场景 A 一键热开 MCP（走面板 PUT /api/host 落盘 + reconfigure，不重启机器人，不打印明文密钥） */
export async function runEnableMcp(opts = {}) {
    const dir = path.resolve(String(opts.dir || ''));
    const apiPath = opts.bot ? `/api/host?bot=${encodeURIComponent(String(opts.bot))}` : '/api/host';
    const get = await panelApi(dir, apiPath, { timeoutMs: 10000 });
    if (get.status !== 200) {
        return { ok: false, error: `读取 /api/host 失败（HTTP ${get.status}）：${get.body?.error || '面板未就绪或鉴权未通过'}`, httpStatus: get.status };
    }
    const cur = get.body?.cfg?.mcp || {};
    const hostTokenSet = Boolean(get.body?.cfg?.tokenSet);
    const mcpBody = { enabled: true, allowManage: opts.allowManage === true };
    if (opts.toolMode)
        mcpBody.toolMode = opts.toolMode;
    if (opts.confirmMode)
        mcpBody.confirmMode = opts.confirmMode;
    if (opts.inheritToken)
        mcpBody.token = null;
    else if (!cur.tokenSet && !hostTokenSet)
        mcpBody.token = 'auto';
    const r = await panelApi(dir, apiPath, { method: 'PUT', body: { mcp: mcpBody }, timeoutMs: 20000 });
    if (r.status !== 200 || !r.body?.ok) {
        return { ok: false, error: r.body?.error || `开启 MCP 失败（HTTP ${r.status}）`, httpStatus: r.status };
    }
    const botId = String(opts.bot || '');
    const url = r.body?.mcp?.url || '';
    return {
        ok: true,
        url,
        running: Boolean(r.body?.mcp?.running),
        scopes: r.body?.mcp?.scopes || [],
        allowManage: Boolean(mcpBody.allowManage),
        generatedOwnToken: Boolean(r.body?.issuedMcpToken),
        ...(opts.showToken && r.body?.issuedMcpToken ? { issuedToken: r.body.issuedMcpToken } : {}),
        ...(r.body?.warning ? { warning: r.body.warning } : {}),
        botId,
        hint: url ? `MCP 已开启：${url}（stdio 本地桥会自动从本机配置读取 token）` : '配置已保存；请用 --check 确认实际端口（可能顺延）',
    };
}
export async function runStartRoost(opts = {}) {
    const dir = path.resolve(String(opts.dir || ''));
    if (!dir || !fs.existsSync(path.join(dir, 'src', 'main.js'))) {
        return { ok: false, error: `目录下没有 src/main.js：${dir || '(空)'}` };
    }
    const portBefore = await probePanelHealth(dir, 1000);
    if (portBefore.reachable) {
        return { ok: true, alreadyRunning: true, pid: portBefore.body?.pid || 0, dir, port: portBefore.port, dirHashMatch: portBefore.dirHashMatch, message: 'Roost 已在运行，未重复拉起' };
    }
    const node = resolveNodeBinary({ dir, explicit: opts.nodePath || '' });
    if (!node)
        return { ok: false, error: '没有找到 Node ≥22.13，请先用 --ensure-node 安装便携 Node 或用 --node 指定' };
    const logsDir = path.join(dir, 'logs');
    await fsp.mkdir(logsDir, { recursive: true });
    const logFile = path.join(logsDir, 'roost-launch.log');
    const fd = fs.openSync(logFile, 'a');
    const extra = Array.isArray(opts.extraArgs) ? opts.extraArgs : [];
    const mainArgs = [path.join(dir, 'src', 'main.js'), '--no-open', ...extra];
    let child;
    try {
        child = spawn(node.path, mainArgs, {
            cwd: dir,
            detached: process.platform !== 'win32',
            windowsHide: true,
            stdio: ['ignore', fd, fd],
            env: { ...process.env, ROOST_HOME: dir },
        });
    }
    finally {
        fs.closeSync(fd);
    }
    child.unref();
    const pid = child.pid || 0;
    await fsp.mkdir(path.join(dir, 'data'), { recursive: true });
    await fsp.writeFile(path.join(dir, 'data', 'roost-launch.json'), JSON.stringify({ pid, nodePath: node.path, startedAt: new Date().toISOString(), dir }, null, 2), { mode: 0o600 });
    return {
        ok: pid > 0, pid, dir, nodeVersion: node.version, nodePath: node.path, logFile,
        hint: '进程已后台拉起（日志见 logFile）；请轮询 --probe 或 --qr-start 直到面板就绪（未填凭证时 /healthz 返回 503 但目录 dirHash 匹配即面板已就绪）',
    };
}
export async function runStopRoost(opts = {}) {
    const dir = path.resolve(String(opts.dir || ''));
    const launch = readJsonSafe(path.join(dir, 'data', 'roost-launch.json'));
    const info = panelInfo(dir);
    let pid = Number(launch?.pid) || Number(info.pid) || 0;
    // 1. 优先走面板优雅停机接口（清理 SQLite、实例锁与信号回调），等进程退出
    if (info.enabled) {
        const r = await panelApi(dir, '/api/system/shutdown', { method: 'POST', body: {}, timeoutMs: 5000 }).catch(() => null);
        if (r && r.status === 200) {
            const deadline = Date.now() + 10_000;
            while (Date.now() < deadline) {
                if (!pidAlive(pid))
                    break;
                await new Promise((res) => { const t = setTimeout(res, 400); t.unref?.(); });
            }
            if (!pidAlive(pid))
                return { ok: true, stopped: true, via: 'graceful-api', pid };
        }
    }
    // 2. 兜底强杀：必须先核对命令行属于本目录 Roost，严禁宽泛杀 node.exe
    if (!pid || !isOwnRoostProcess(pid, dir, Boolean(launch && Number(launch.pid) === pid))) {
        return { ok: true, stopped: false, pid, note: '没有找到属于本目录的存活进程（或优雅停机已完成）' };
    }
    try {
        if (process.platform === 'win32') {
            execFileSync('taskkill', ['/PID', String(pid), '/T', '/F'], { stdio: 'ignore', timeout: 8000, windowsHide: true });
        }
        else {
            process.kill(pid, 'SIGKILL');
        }
        return { ok: true, stopped: true, via: 'verified-force-kill', pid };
    }
    catch (e) {
        return { ok: false, stopped: false, pid, error: String(e?.message ?? e) };
    }
}
export async function runQrStart(opts = {}) {
    const dir = path.resolve(String(opts.dir || ''));
    const r = await panelApi(dir, '/api/bots/qr/start', { method: 'POST', body: {}, timeoutMs: 20000 });
    if (r.status !== 200 || !r.body?.taskId) {
        return { ok: false, error: `创建扫码任务失败（HTTP ${r.status}）：${r.body?.error || r.body?.message || '面板未就绪或未鉴权通过'}`, httpStatus: r.status };
    }
    const qrFile = path.resolve(opts.qrOut || path.join(dir, 'data', `roost-login-qr-${r.body.taskId.slice(0, 8)}.svg`));
    await fsp.mkdir(path.dirname(qrFile), { recursive: true });
    await fsp.writeFile(qrFile, String(r.body.qrSvg || ''), 'utf8');
    return {
        ok: true, taskId: String(r.body.taskId), qrFile,
        hint: '请立即把 qrFile 指向的 SVG 二维码展示给用户，请用户用手机 QQ 扫码并在手机上确认绑定。随后每 15–20 秒执行一次：node src/mcp-stdio.js --qr-poll --task <taskId> --bot main --wait 20 --dir <Roost目录>',
    };
}
/** 深脱敏：任何层级出现 appSecret / secret / token 字段一律剔除（保证 stdout 永不打印密钥） */
function stripSecretsDeep(v) {
    if (Array.isArray(v))
        return v.map(stripSecretsDeep);
    if (!v || typeof v !== 'object')
        return v;
    const out = {};
    for (const [k, val] of Object.entries(v)) {
        if (/^(appSecret|secret|token|accessToken|refreshToken|password)$/i.test(k))
            continue;
        out[k] = stripSecretsDeep(val);
    }
    return out;
}
export async function runQrPoll(opts = {}) {
    const dir = path.resolve(String(opts.dir || ''));
    const taskId = String(opts.taskId || '').trim();
    const botId = String(opts.bot || '').trim();
    const waitSec = Math.max(0, Math.min(25, Number(opts.waitSec ?? opts.wait) || 0));
    const deadline = Date.now() + waitSec * 1000;
    for (;;) {
        const r = await panelApi(dir, '/api/bots/qr/apply', {
            method: 'POST',
            body: { taskId, ...(botId ? { botId } : {}) },
            timeoutMs: 15000,
        });
        const safe = stripSecretsDeep(r.body);
        if (r.status !== 200 || !safe || safe.status !== 'pending') {
            return { ok: Boolean(safe?.ok), httpStatus: r.status, ...safe };
        }
        if (Date.now() >= deadline) {
            return { ok: true, status: 'pending', botId: botId || 'main', hint: '仍在等待手机 QQ 扫码确认；请稍后再次执行 --qr-poll（不要重新生成二维码，除非提示 expired）' };
        }
        await new Promise((res) => { const t = setTimeout(res, 2000); t.unref?.(); });
    }
}
/** 从本地临时 JSON 文件读取手填凭证：读取后默认立刻删除原文件，经面板保存并上线 */
export async function runApplyCredentials(opts = {}) {
    const dir = path.resolve(String(opts.dir || ''));
    const file = path.resolve(String(opts.file || ''));
    let raw = null;
    try {
        raw = JSON.parse(await fsp.readFile(file, 'utf8'));
    }
    catch (e) {
        return { ok: false, error: `读取凭证文件失败：${e?.message || e}` };
    }
    finally {
        if (opts.keepFile !== true && file && fs.existsSync(file)) {
            await fsp.rm(file, { force: true }).catch(() => { });
        }
    }
    const appId = String(raw?.appId || '').trim();
    const appSecret = String(raw?.appSecret || '').trim();
    const botId = String(opts.bot || raw?.botId || 'main').trim();
    if (!appId || !appSecret)
        return { ok: false, error: '凭证文件里要有非空 appId 和 appSecret' };
    if (!/^[a-z0-9][a-z0-9_-]{0,31}$/.test(botId))
        return { ok: false, error: 'botId 格式不合法' };
    const save = await panelApi(dir, `/api/config?bot=${encodeURIComponent(botId)}`, {
        method: 'PUT', body: { appId, appSecret, ...(raw?.name || opts.name ? { name: String(opts.name || raw.name) } : {}) },
        timeoutMs: 15000,
    });
    if (save.status !== 200) {
        return { ok: false, botId, appId, step: 'save', httpStatus: save.status, error: save.body?.error || '保存凭证失败（检查面板是否就绪/鉴权）' };
    }
    const up = await panelApi(dir, `/api/bots/${encodeURIComponent(botId)}/online`, { method: 'POST', body: {}, timeoutMs: 30000 });
    return {
        ok: up.status === 200 && up.body?.online !== false,
        botId, appId,
        online: Boolean(up.body?.online),
        state: up.body?.state || '',
        ...(up.body?.error || up.body?.errorHint ? { error: String(up.body.error || up.body.errorHint).slice(0, 300) } : {}),
        hint: up.body?.online ? '凭证已保存且机器人已上线' : '凭证已保存但当前未上线（常见原因：4014 未开群聊能力/权限、IP 白名单或沙箱限制、凭证填错；请查看面板状态或 runtime_logs）',
    };
}
