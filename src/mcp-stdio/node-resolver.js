/**
 * `resolveNodeBinary` 与便携 Node 确保（`--ensure-node`）
 *
 * 绝不盲目相信 `process.execPath`（Bun 单文件、Electron 的 `ELECTRON_RUN_AS_NODE` 下指向宿主 exe），
 * 每个候选都用 `<候选> -e "process.stdout.write(process.versions.node)"` 实测 ≥22.13。
 */
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { execFileSync } from 'node:child_process';
import https from 'node:https';
import crypto from 'node:crypto';
import { createRequire } from 'node:module';
import { readJsonSafe } from './local.js';
export const MIN_NODE_MAJOR = 22;
export const MIN_NODE_MINOR = 13;
export function isNodeAtLeast(vStr, major = MIN_NODE_MAJOR, minor = MIN_NODE_MINOR) {
    const m = /^v?(\d+)\.(\d+)\.(\d+)/.exec(String(vStr || '').trim());
    if (!m)
        return false;
    const M = Number(m[1]);
    const N = Number(m[2]);
    return M > major || (M === major && N >= minor);
}
export function probeNodeExe(exe) {
    if (!exe || !fs.existsSync(exe))
        return null;
    try {
        const out = execFileSync(exe, ['-e', 'process.stdout.write(process.versions.node)'], {
            encoding: 'utf8', timeout: 6000, windowsHide: true, stdio: ['ignore', 'pipe', 'ignore'],
        }).trim();
        return isNodeAtLeast(out) ? out : null;
    }
    catch {
        return null;
    }
}
function commonNodeCandidates(dir, platform, env) {
    const exeName = platform === 'win32' ? 'node.exe' : 'node';
    const home = os.homedir();
    const list = [];
    const push = (p) => { if (p && !list.includes(p))
        list.push(p); };
    // 1. Roost 自带便携 Node（优先：不随 AI 客户端升级被清理，在线升级也不覆盖 node/ 目录）
    //    官方包解压后的布局：Windows zip 是 node/node.exe；Linux/macOS tar.gz 是 node/bin/node
    if (platform === 'win32') {
        push(path.join(dir, 'node', exeName));
        push(path.join(dir, 'node', 'bin', exeName));
    }
    else {
        push(path.join(dir, 'node', 'bin', exeName));
        push(path.join(dir, 'node', exeName));
    }
    try {
        const ptr = String(fs.readFileSync(path.join(dir, 'node-path.txt'), 'utf8')).trim();
        if (ptr)
            push(path.resolve(dir, ptr));
    }
    catch { /* 无 node-path.txt */ }
    // 2. 当前进程自身的 node（先排除 Bun/Electron 伪装，靠 probeNodeExe 实测）
    push(process.execPath);
    // 3. 框架最近启动用的 nodePath 记录（来自 data/roost-launch.json）
    const launch = readJsonSafe(path.join(dir, 'data', 'roost-launch.json'));
    if (launch?.nodePath)
        push(String(launch.nodePath));
    // 4. PATH 与常见固定安装位置（不依赖 GUI PATH）
    const pathDirs = String(env.PATH || env.Path || '').split(platform === 'win32' ? ';' : ':').filter(Boolean);
    for (const pd of pathDirs)
        push(path.join(pd, exeName));
    if (platform === 'win32') {
        push(path.join(process.env.ProgramFiles || 'C:/Program Files', 'nodejs', 'node.exe'));
        push(path.join(process.env['ProgramFiles(x86)'] || 'C:/Program Files (x86)', 'nodejs', 'node.exe'));
        push(path.join(env.LOCALAPPDATA || path.join(home, 'AppData', 'Local'), 'Programs', 'nodejs', 'node.exe'));
        push(path.join(home, 'scoop', 'shims', 'node.exe'));
        push(path.join(home, 'AppData', 'Roaming', 'nvm', 'nodejs', 'node.exe'));
    }
    else {
        for (const p of ['/usr/local/bin/node', '/usr/bin/node', '/opt/homebrew/bin/node', '/opt/local/bin/node'])
            push(p);
        push(path.join(home, '.volta', 'bin', 'node'));
        push(path.join(home, '.nvm', 'current', 'bin', 'node'));
    }
    // 5. 其他 harness 自带的独立 Node（兜底；升级可能清理旧版本目录，报告中提示来源）
    if (platform === 'win32') {
        const localPrograms = env.LOCALAPPDATA ? path.join(env.LOCALAPPDATA, 'Programs') : '';
        const wbVersions = path.join(home, '.workbuddy', 'binaries', 'node', 'versions');
        try {
            for (const sub of fs.readdirSync(wbVersions))
                push(path.join(wbVersions, sub, exeName));
        }
        catch { /* 无 WorkBuddy 托管 node */ }
        push(path.join(home, '.workbuddy', 'binaries', 'node', 'versions', 'current', exeName));
        if (localPrograms) {
            for (const sub of ['DeepSeek Harness', 'WorkDaddy', 'WorkDaddy AI']) {
                push(path.join(localPrograms, sub, 'scripts', 'runtime', 'node', 'node.exe'));
            }
        }
        const dshRt = path.join(home, '.dsh', 'dsh-runtimes');
        try {
            for (const sub of fs.readdirSync(dshRt))
                push(path.join(dshRt, sub, 'dependencies', 'node', 'bin', exeName));
        }
        catch { /* 无 DSH runtime */ }
    }
    return list;
}
export function resolveNodeBinary(opts = {}) {
    const dir = String(opts.dir || process.cwd());
    const platform = opts.platform || process.platform;
    const env = opts.env || process.env;
    const verify = opts.verify || probeNodeExe;
    if (opts.explicit) {
        const v = verify(opts.explicit);
        if (!v)
            throw new Error(`指定的 node 路径不可用或低于 22.13：${opts.explicit}`);
        return { path: opts.explicit, version: v, source: 'explicit' };
    }
    for (const cand of commonNodeCandidates(dir, platform, env)) {
        if (opts.forbidSpace && cand.includes(' '))
            continue;
        const v = verify(cand);
        if (v)
            return { path: cand, version: v, source: cand.startsWith(path.join(dir, 'node')) ? 'roost-portable' : 'found' };
    }
    return null;
}
function downloadToFile(url, dest, timeoutMs = 120_000, fetchImpl = null) {
    if (fetchImpl)
        return fetchImpl(url, dest);
    return new Promise((resolve, reject) => {
        const get = (u, hops) => {
            if (hops > 5)
                return reject(new Error('下载重定向次数过多'));
            const mod = u.startsWith('https:') ? https : createRequire(import.meta.url)('node:http');
            const req = mod.get(u, { timeout: timeoutMs }, (res) => {
                if ([301, 302, 307, 308].includes(res.statusCode)) {
                    res.resume();
                    return get(new URL(res.headers.location, u).href, hops + 1);
                }
                if (res.statusCode !== 200) {
                    res.resume();
                    return reject(new Error(`下载失败 HTTP ${res.statusCode}: ${u}`));
                }
                const out = fs.createWriteStream(dest);
                res.pipe(out);
                out.on('finish', () => out.close(() => resolve()));
                out.on('error', reject);
            });
            req.on('timeout', () => req.destroy(new Error('下载超时')));
            req.on('error', reject);
        };
        get(url, 0);
    });
}
/** 获取 Node 22 最新 LTS 文件名与 SHA256（走 SHASUMS256.txt 校验完整性） */
export async function fetchText(url, timeoutMs = 20_000, fetchTextImpl = null) {
    if (fetchTextImpl)
        return fetchTextImpl(url);
    return await new Promise((resolve, reject) => {
        const mod = url.startsWith('https:') ? https : createRequire(import.meta.url)('node:http');
        const req = mod.get(url, { timeout: timeoutMs }, (res) => {
            if (res.statusCode !== 200) {
                res.resume();
                return reject(new Error(`HTTP ${res.statusCode} ${url}`));
            }
            const chunks = [];
            res.on('data', (c) => chunks.push(Buffer.from(c)));
            res.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
        });
        req.on('timeout', () => req.destroy(new Error('请求超时')));
        req.on('error', reject);
    });
}
/** 下载官方便携 Node 22 LTS 并解压到 `<ROOST_DIR>/node`（去掉最外层目录；同时写 node-path.txt 给 start.bat） */
export async function ensurePortableNode(opts = {}) {
    const dir = path.resolve(String(opts.dir || process.cwd()));
    const platform = opts.platform || process.platform;
    const arch = process.arch === 'arm64' ? 'arm64' : 'x64';
    const existing = resolveNodeBinary({ dir, platform, env: opts.env || process.env });
    if (existing && opts.forceDownload !== true) {
        return { ...existing, downloaded: false };
    }
    const base = opts.source === 'npmmirror'
        ? 'https://registry.npmmirror.com/-/binary/node/latest-v22.x/'
        : 'https://nodejs.org/dist/latest-v22.x/';
    const sumsText = await fetchText(`${base}SHASUMS256.txt`, 20_000, opts.fetchTextImpl);
    const platTag = platform === 'win32' ? `win-${arch}` : (platform === 'darwin' ? `darwin-${arch}` : `linux-${arch}`);
    const ext = platform === 'win32' ? 'zip' : 'tar.gz';
    const line = String(sumsText).split(/\r?\n/).find((l) => l.trim().endsWith(`${platTag}.${ext}`));
    if (!line)
        throw new Error(`官方 SHASUMS256.txt 里没有找到 ${platTag}.${ext}`);
    const [sha256, fileName] = line.trim().split(/\s+/);
    const tmpZip = path.join(os.tmpdir(), `roost-node-${Date.now()}.${ext}`);
    await downloadToFile(`${base}${fileName}`, tmpZip, 180_000, opts.downloadImpl);
    const hash = crypto.createHash('sha256').update(fs.readFileSync(tmpZip)).digest('hex');
    if (hash.toLowerCase() !== sha256.toLowerCase()) {
        await fsp.rm(tmpZip, { force: true }).catch(() => { });
        throw new Error('下载的 Node 包 SHA256 与官方 SHASUMS256.txt 不一致，已删除拒绝使用');
    }
    const unpack = path.join(os.tmpdir(), `roost-node-unpack-${Date.now()}`);
    await fsp.mkdir(unpack, { recursive: true });
    try {
        execFileSync('tar', ['-xf', tmpZip, '-C', unpack], { timeout: 120_000, windowsHide: true });
        const sub = (await fsp.readdir(unpack)).find((n) => n.startsWith('node-'));
        if (!sub)
            throw new Error('Node 压缩包内容不符合预期（没有顶层 node-* 目录）');
        const targetNodeDir = path.join(dir, 'node');
        const bak = fs.existsSync(targetNodeDir) ? `${targetNodeDir}.old-${Date.now()}` : '';
        if (bak)
            fs.renameSync(targetNodeDir, bak);
        await fsp.rename(path.join(unpack, sub), targetNodeDir).catch(async () => {
            await fsp.cp(path.join(unpack, sub), targetNodeDir, { recursive: true });
        });
        if (bak)
            await fsp.rm(bak, { recursive: true, force: true }).catch(() => { });
    }
    finally {
        await fsp.rm(tmpZip, { force: true }).catch(() => { });
        await fsp.rm(unpack, { recursive: true, force: true }).catch(() => { });
    }
    const exeRel = platform === 'win32' ? 'node/node.exe' : 'node/bin/node';
    await fsp.writeFile(path.join(dir, 'node-path.txt'), `${exeRel}\n`, 'utf8').catch(() => { });
    const verified = resolveNodeBinary({ dir, platform, env: opts.env || process.env });
    if (!verified)
        throw new Error('便携 Node 解压后验证未通过');
    return { ...verified, downloaded: true, source: 'portable-downloaded' };
}
