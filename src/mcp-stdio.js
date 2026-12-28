#!/usr/bin/env node
/**
 * Roost 内建 MCP 独立启动入口与安装引导 CLI（编译产物 `src/mcp-stdio.js`）
 *
 * - 运行时零依赖、不加载框架 logger/业务模块，保证 stdout 纯净与毫秒级启动；
 * - 默认模式为本地 stdio 桥（L2）；也提供 --http（L3）、--print/--install/--uninstall、
 *   --check/--discover，以及场景 A/B 的 --probe/--start-roost/--stop-roost/--qr-start/--qr-poll/--apply-credentials。
 */
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { fileURLToPath } from 'node:url';
import { parseArgv, cliHelpText } from './mcp-stdio/args.js';
import { resolveBridgeTarget, mcpDiscoveryFile, readJsonSafe, readLocalTokenForBot, findRoostRoots, isRoostDir } from './mcp-stdio/local.js';
import { runStdioBridge, runHttpBridge, preflightCheck } from './mcp-stdio/bridge.js';
import { CLIENT_DEFS, normalizeClientKey, buildServerEntry, renderPrintSnippet, installClientConfig, uninstallClientConfig } from './mcp-stdio/clients.js';
import { resolveNodeBinary, ensurePortableNode } from './mcp-stdio/node-resolver.js';
import { runProbe, runStartRoost, runStopRoost, runQrStart, runQrPoll, runApplyCredentials, runEnableMcp } from './mcp-stdio/bootstrap.js';
const scriptPath = path.resolve(fileURLToPath(import.meta.url));
// 脚本位于 `<Roost>/src/mcp-stdio.js`，其上级即 Roost 根：客户端从任意工作目录拉起时的兜底
const scriptRoot = path.resolve(path.dirname(scriptPath), '..');
const scriptRootFallback = isRoostDir(scriptRoot) ? scriptRoot : '';
function outJson(obj, pretty = true) {
    process.stdout.write(`${JSON.stringify(obj, null, pretty ? 2 : 0)}\n`);
}
function exitCodeFor(r) {
    process.exitCode = r?.ok === false ? 1 : 0;
}
function readVersion() {
    try {
        const p = JSON.parse(fs.readFileSync(new URL('../package.json', import.meta.url), 'utf8'));
        return String(p.version || '0.0.0');
    }
    catch {
        return '0.0.0';
    }
}
function buildClientCtx(argv) {
    const root = argv.get('--dir') || findRoostRoots('')[0] || scriptRootFallback || process.cwd();
    const botId = argv.get('--bot') || 'main';
    const transport = argv.get('--transport') === 'http' ? 'http' : 'stdio';
    let url = argv.get('--url');
    let token = argv.get('--token');
    if (transport === 'http') {
        if (!url) {
            try {
                url = resolveBridgeTarget({ dir: root, bot: botId }).url;
            }
            catch {
                url = '<填 http://127.0.0.1:端口/mcp 或运行 --discover 查地址>';
            }
        }
        if (argv.has('--with-token') && !token) {
            try {
                token = readLocalTokenForBot(root, botId) || process.env.ROOST_MCP_TOKEN || '';
            }
            catch {
                token = '';
            }
        }
    }
    const nodePath = argv.get('--node') || '';
    return { root, botId, transport, url, token, nodePath };
}
async function main(argv = process.argv.slice(2)) {
    const a = parseArgv(argv);
    if (a.has('--help') || a.has('-h')) {
        process.stdout.write(`${cliHelpText()}\n`);
        return 0;
    }
    if (a.has('--version') || a.has('-v')) {
        process.stdout.write(`${readVersion()}\n`);
        return 0;
    }
    // 目录优先级：显式 --dir → cwd 链（findRoostRoots）→ 脚本所在 Roost 根兜底 → 最终默认
    const foundRoot = a.get('--dir') || findRoostRoots('')[0] || scriptRootFallback;
    const rootDir = foundRoot || process.cwd();
    const ensureNodeDir = foundRoot || path.join(os.homedir(), 'roost');
    if (a.has('--probe')) {
        const r = await runProbe({ dir: a.get('--dir') });
        outJson(r);
        return r.ok ? 0 : 1;
    }
    if (a.has('--ensure-node')) {
        try {
            const r = await ensurePortableNode({ dir: ensureNodeDir, source: a.get('--source') || undefined });
            outJson({ ok: true, nodePath: r.path, version: r.version, source: r.source, downloaded: Boolean(r.downloaded) });
            return 0;
        }
        catch (e) {
            outJson({ ok: false, error: String(e?.message ?? e) });
            return 1;
        }
    }
    if (a.has('--enable-mcp')) {
        const r = await runEnableMcp({
            dir: rootDir,
            bot: a.get('--bot'),
            allowManage: a.has('--allow-manage'),
            inheritToken: a.has('--inherit-token'),
            showToken: a.has('--show-token'),
            toolMode: a.get('--tool-mode') || undefined,
            confirmMode: a.get('--confirm-mode') || undefined,
        });
        outJson(r);
        return r.ok ? 0 : 1;
    }
    if (a.has('--start-roost') || a.has('--stop-roost')) {
        if (a.has('--stop-roost')) {
            const r = await runStopRoost({ dir: a.get('--dir') || process.cwd() });
            outJson(r);
            return r.ok ? 0 : 1;
        }
        const r = await runStartRoost({ dir: a.get('--dir') || process.cwd(), nodePath: a.get('--node') });
        outJson(r);
        return r.ok ? 0 : 1;
    }
    if (a.has('--qr-start')) {
        const r = await runQrStart({ dir: a.get('--dir') || process.cwd(), qrOut: a.get('--qr-out') || undefined });
        outJson(r);
        return r.ok ? 0 : 1;
    }
    if (a.has('--qr-poll')) {
        const r = await runQrPoll({ dir: a.get('--dir') || process.cwd(), taskId: a.get('--task'), bot: a.get('--bot'), waitSec: Number(a.get('--wait') || 15) });
        outJson(r);
        return r.ok ? 0 : 1;
    }
    if (a.has('--apply-credentials')) {
        const r = await runApplyCredentials({ dir: a.get('--dir') || process.cwd(), bot: a.get('--bot'), file: a.get('--file'), name: a.get('--name') });
        outJson(r);
        return r.ok ? 0 : 1;
    }
    if (a.has('--discover')) {
        const doc = readJsonSafe(mcpDiscoveryFile(rootDir)) || { bots: {} };
        outJson({ ok: true, root: rootDir, discoveryFile: mcpDiscoveryFile(rootDir), bots: doc.bots || {} });
        return 0;
    }
    if (a.has('--print') || a.has('--install') || a.has('--uninstall')) {
        const rawClient = a.get('--client') || 'workbuddy';
        try {
            const key = normalizeClientKey(rawClient);
            const ctx = buildClientCtx(a);
            const nodePath = key === 'trae'
                ? (ctx.nodePath || computeTraeNode(ctx.root))
                : (ctx.nodePath || (ctx.transport === 'stdio' ? resolveNodeBinary({ dir: ctx.root })?.path || '' : ''));
            if (ctx.transport === 'stdio' && !nodePath && key !== 'workbuddy') {
                outJson({ ok: false, error: '未找到 Node ≥22.13，请先执行 --ensure-node 安装便携 Node，或用 --node 指定' });
                return 1;
            }
            const entry = buildServerEntry(key, {
                transport: ctx.transport,
                botId: ctx.botId,
                scriptPath,
                nodePath,
                url: ctx.url,
                token: ctx.token,
                withToken: a.has('--with-token'),
                explicitNode: a.has('--node'),
                platform: process.platform,
            });
            const opts = {
                transport: ctx.transport, botId: ctx.botId, scriptPath, url: ctx.url, token: ctx.token,
                nodePath, explicitNode: a.has('--explicit-node'), withToken: a.has('--with-token'),
                scope: a.get('--scope') || 'user', configPath: a.get('--config-path') || '',
            };
            if (a.has('--print')) {
                const def = CLIENT_DEFS[key];
                process.stdout.write(`${renderPrintSnippet(def, entry)}\n`);
                if (key === 'dsh') {
                    process.stderr.write(`\n[说明] 把上面 YAML 合并到 ${def.fileFor({ home: os.homedir(), env: process.env, platform: process.platform, scope: 'user', cwd: process.cwd() })} 的顶层独立 \`- insert:\`（严禁放进 dsh-roost managed extensions 托管块内，改完完全重启 DSH）。\n`);
                }
                return 0;
            }
            if (a.has('--install')) {
                const r = installClientConfig(key, { ...opts, entry });
                outJson(r);
                if (r.snippet)
                    process.stderr.write(`\n请手动合并以上片段到配置文件（未自动改动原文件）。\n`);
                return r.ok ? 0 : 1;
            }
            const r = uninstallClientConfig(key, opts);
            outJson(r);
            return r.ok ? 0 : 1;
        }
        catch (e) {
            outJson({ ok: false, error: String(e?.message ?? e) });
            return 1;
        }
    }
    // 显式 --dir 优先；未传时以脚本所在 Roost 根兜底，保持原有 findRoostRoots 兜底次序
    const resolveTarget = () => resolveBridgeTarget({
        dir: a.get('--dir') || scriptRoot, bot: a.get('--bot'), url: a.get('--url'), token: a.get('--token'),
    });
    if (a.has('--check')) {
        try {
            const target = resolveTarget();
            const r = await preflightCheck({ target });
            if (a.has('--json'))
                outJson(r);
            else if (r.ok)
                process.stdout.write(`Roost MCP 预检通过：${r.url}（协议 ${r.protocolVersion}，${r.toolCount} 个工具；示例：${r.sampleTools.join(', ')}）\n`);
            else
                process.stdout.write(`Roost MCP 预检未通过：${r.error}\n请确认 Roost 正在运行并已开启 MCP（可在面板「外接 → MCP」打开，或用 --start-roost 启动）。\n`);
            exitCodeFor(r);
            return r.ok ? 0 : 1;
        }
        catch (e) {
            outJson({ ok: false, error: String(e?.message ?? e) });
            return 1;
        }
    }
    if (a.has('--http')) {
        try {
            const h = await runHttpBridge({
                host: a.get('--host') || '127.0.0.1',
                port: Number(a.get('--port') || 8931),
                resolveTarget,
            });
            process.stderr.write(`[roost-mcp] 独立 HTTP 桥已监听 ${h.url}（转发到本机 Roost /mcp）\n`);
            const stop = () => { h.server.close(() => process.exit(0)); setTimeout(() => process.exit(0), 1000).unref(); };
            process.once('SIGINT', stop);
            process.once('SIGTERM', stop);
            return new Promise(() => { });
        }
        catch (e) {
            process.stderr.write(`[roost-mcp] HTTP 桥启动失败：${e?.message || e}\n`);
            return 1;
        }
    }
    // 默认：L2 stdio 桥
    await runStdioBridge({ resolveTarget });
    return 0;
}
function computeTraeNode(root) {
    return resolveNodeBinary({ dir: root, forbidSpace: true })?.path || resolveNodeBinary({ dir: root })?.path || '';
}
// 仅当作为主模块被直接执行时运行（被测试 import 时只导出纯函数，不阻塞 stdin）
if (process.argv[1] && path.resolve(process.argv[1]) === scriptPath) {
    main().then((code) => { if (code !== 0)
        process.exitCode = code; }, (e) => { process.stderr.write(`[roost-mcp] ${e?.stack || e}\n`); process.exitCode = 1; });
}
export { main, buildClientCtx };
