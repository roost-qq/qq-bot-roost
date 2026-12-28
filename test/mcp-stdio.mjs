import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn, execFile, execFileSync } from 'node:child_process';

function runCliAsync(args, opts = {}) {
  return new Promise((resolve) => {
    execFile(process.execPath, [opts.script || SCRIPT, ...args], {
      encoding: 'utf8', cwd: opts.cwd || ROOT, env: opts.env || process.env,
    }, (err, stdout, stderr) => {
      resolve({ code: err ? (err.code ?? 1) : 0, stdout: String(stdout || ''), stderr: String(stderr || '') });
    });
  });
}
import { fileURLToPath, pathToFileURL } from 'node:url';
import { createMethods } from '../src/host/methods.js';
import { McpEndpoint } from '../src/host/mcp/server.js';
import { runHttpBridge } from '../src/mcp-stdio/bridge.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const SCRIPT = path.join(ROOT, 'src', 'mcp-stdio.js');
const TOKEN = 'test-stdio-bridge-token-abcdef012345';

async function makeUpstream() {
  const methods = createMethods({ runtime: { id: 'b1', name: 'b1', online: true, state: 'online', cfg: {} }, getState: () => ({ seq: 0, version: '1.2.9' }), log: () => {} });
  const mcp = new McpEndpoint({
    methods, runtime: { id: 'b1', name: 'b1', online: true, state: 'online' },
    mcpCfg: () => ({ enabled: true, token: TOKEN, scopes: ['read', 'message'] }),
    version: '1.2.9',
  });
  await mcp.start({ standalone: true, host: '127.0.0.1', candidatePorts: [0] });
  return { mcp, port: mcp.httpPort, url: `http://127.0.0.1:${mcp.httpPort}/mcp` };
}

function spawnBridge(args, opts = {}) {
  const child = spawn(process.execPath, [opts.script || SCRIPT, ...args], {
    cwd: opts.cwd || ROOT, env: opts.env || process.env, stdio: ['pipe', 'pipe', 'pipe'],
  });
  const pending = [];
  const waiters = [];
  const allLines = [];
  let buf = '';
  let stderrText = '';
  child.stderr.setEncoding('utf8');
  child.stderr.on('data', (chunk) => { stderrText += chunk; });
  child.stdout.setEncoding('utf8');
  child.stdout.on('data', (chunk) => {
    buf += chunk;
    const lines = buf.split(/\r?\n/);
    buf = lines.pop() ?? '';
    for (const line of lines) {
      if (!line.trim()) continue;
      // stdout 纯度：每一行都必须是合法 JSON 协议帧，混进任何日志都会在这炸掉
      const parsed = JSON.parse(line);
      assert.ok(parsed && typeof parsed === 'object' && parsed.jsonrpc === '2.0', `非 JSON-RPC 输出混入 stdout: ${line.slice(0, 80)}`);
      allLines.push(parsed);
      pending.push(parsed);
      for (const w of [...waiters]) w();
    }
  });
  const exited = new Promise((resolve) => child.once('exit', (code) => resolve(code)));
  function waitFor(pred, timeoutMs = 6000) {
    const hit = () => {
      const idx = pending.findIndex(pred);
      if (idx !== -1) return pending.splice(idx, 1)[0];
      return null;
    };
    const found = hit();
    if (found) return Promise.resolve(found);
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        const wi = waiters.indexOf(onMsg);
        if (wi !== -1) waiters.splice(wi, 1);
        reject(new Error(`等待响应超时；已收到帧：${JSON.stringify(allLines).slice(0, 400)}`));
      }, timeoutMs);
      const onMsg = () => {
        const m = hit();
        if (m) {
          clearTimeout(timer);
          const wi = waiters.indexOf(onMsg);
          if (wi !== -1) waiters.splice(wi, 1);
          resolve(m);
        }
      };
      waiters.push(onMsg);
    });
  }
  function send(obj) {
    child.stdin.write(`${JSON.stringify(obj)}\n`);
  }
  return { child, send, waitFor, allLines, exited, getStderr: () => stderrText };
}

/** 临时 Roost 安装目录（含编译产物 mcp-stdio.js 与本地配置）+ 外部空目录（模拟客户端 cwd） */
function makeRoostFixture() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'roost-fixture-'));
  const outside = fs.mkdtempSync(path.join(os.tmpdir(), 'roost-cwd-'));
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'roost-home-'));
  fs.mkdirSync(path.join(root, 'src'), { recursive: true });
  fs.copyFileSync(path.join(ROOT, 'src', 'mcp-stdio.js'), path.join(root, 'src', 'mcp-stdio.js'));
  fs.cpSync(path.join(ROOT, 'src', 'mcp-stdio'), path.join(root, 'src', 'mcp-stdio'), { recursive: true });
  fs.writeFileSync(path.join(root, 'package.json'), JSON.stringify({ name: 'qq-bot-roost', version: '1.2.9', type: 'module' }));
  fs.mkdirSync(path.join(root, 'config', 'bots'), { recursive: true });
  fs.writeFileSync(path.join(root, 'config', 'bots', 'main.json'), JSON.stringify({ id: 'main', host: { mcp: { token: TOKEN } } }));
  fs.mkdirSync(path.join(root, 'data'), { recursive: true });
  // 隔离 HOME，确保 findRoostRoots('') 不会命中真实机器上的 ~/roost
  const env = { ...process.env, HOME: home, USERPROFILE: home };
  return {
    root, outside, env,
    script: path.join(root, 'src', 'mcp-stdio.js'),
    cleanup: () => {
      for (const d of [root, outside, home]) fs.rmSync(d, { recursive: true, force: true });
    },
  };
}

function writeDiscovery(root, url) {
  fs.writeFileSync(path.join(root, 'data', 'mcp-endpoints.json'), JSON.stringify({
    bots: { main: { botId: 'main', url, port: Number(new URL(url).port) } },
  }));
}

test('L2 stdio 桥（真实子进程）：stdout 纯净、2025 会话透传与 tools/call、上游重启会话失效自动重握手、stdin 关闭优雅退出', async () => {
  let up = await makeUpstream();
  const b = spawnBridge(['--url', up.url, '--token', TOKEN]);
  try {
    b.send({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-11-25', capabilities: {}, clientInfo: { name: 'test-client', version: '1' } } });
    const initRes = await b.waitFor((m) => m.id === 1);
    assert.equal(initRes.result.protocolVersion, '2025-11-25');
    assert.equal(initRes.result.serverInfo.name, 'roost');

    b.send({ jsonrpc: '2.0', id: 2, method: 'tools/list', params: {} });
    const tl = await b.waitFor((m) => m.id === 2);
    assert.ok(Array.isArray(tl.result.tools) && tl.result.tools.length > 10);

    b.send({ jsonrpc: '2.0', id: 3, method: 'tools/call', params: { name: 'system_ping', arguments: {} } });
    const ping = await b.waitFor((m) => m.id === 3);
    assert.equal(ping.result.isError, false);
    assert.ok(ping.result.structuredContent.pong);

    // 模拟框架重启（端口不变，服务端会话全丢）
    await up.mcp.stop();
    const methods = createMethods({ runtime: { id: 'b1', name: 'b1', online: true, state: 'online', cfg: {} }, getState: () => ({ seq: 0, version: '1.2.9' }), log: () => {} });
    const mcp2 = new McpEndpoint({
      methods, runtime: { id: 'b1', name: 'b1', online: true, state: 'online' },
      mcpCfg: () => ({ enabled: true, token: TOKEN, scopes: ['read', 'message'] }), version: '1.2.9',
    });
    await mcp2.start({ standalone: true, host: '127.0.0.1', candidatePorts: [up.port] });
    up = { mcp: mcp2, port: mcp2.httpPort, url: `http://127.0.0.1:${mcp2.httpPort}/mcp` };
    assert.equal(up.port, b.child.spawnargs.length > 0 ? Number(new URL(up.url).port) : up.port);

    // 旧 sessionId 已失效（上游会回 404）→ 桥应自动重新 initialize 并重试成功
    b.send({ jsonrpc: '2.0', id: 4, method: 'tools/list', params: {} });
    const afterRestart = await b.waitFor((m) => m.id === 4, 10000);
    assert.ok(Array.isArray(afterRestart.result?.tools) && afterRestart.result.tools.length > 10, JSON.stringify(afterRestart).slice(0, 300));

    b.child.stdin.end();
    const code = await Promise.race([b.exited, new Promise((r) => setTimeout(() => r('timeout'), 5000))]);
    assert.equal(code, 0, 'stdin 关闭后子进程应在 5 秒内以退出码 0 干净退出');
  } finally {
    try { b.child.kill(); } catch { /* */ }
    await up.mcp.stop();
  }
});

test('L2 stdio 桥 2026 无状态模式：server/discover → 无 initialize 直接 tools/list', async () => {
  const up = await makeUpstream();
  const b = spawnBridge(['--url', up.url, '--token', TOKEN]);
  try {
    b.send({ jsonrpc: '2.0', id: 10, method: 'server/discover' });
    const d = await b.waitFor((m) => m.id === 10);
    assert.equal(d.result.protocolVersion, '2026-07-28');
    b.send({ jsonrpc: '2.0', id: 11, method: 'tools/list', params: {} });
    const tl = await b.waitFor((m) => m.id === 11);
    assert.equal(tl.result.resultType, 'complete');
    assert.ok(tl.result.tools.length > 10);
  } finally {
    b.child.stdin.end();
    await b.exited;
    await up.mcp.stop();
  }
});

test('L3 独立 HTTP 桥：本地端口转发到 /mcp 并自动注入本地 token，非 /mcp 路径 404', async () => {
  const up = await makeUpstream();
  const target = { url: up.url, token: TOKEN };
  const hb = await runHttpBridge({ host: '127.0.0.1', port: 0, resolveTarget: () => target });
  try {
    const r = await fetch(hb.url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list' }) });
    assert.equal(r.status, 200);
    const j = await r.json();
    assert.ok(j.result.tools.length > 10);
    assert.equal((await fetch(`http://127.0.0.1:${hb.port}/rpc`, { method: 'POST' })).status, 404);
  } finally {
    await new Promise((res) => hb.server.close(() => res()));
    await up.mcp.stop();
  }
});

test('L2 stdio 桥从外部空目录拉起（不传 --dir）：按脚本所在 Roost 根解析配置并正常返回 initialize/tools/list', async () => {
  const up = await makeUpstream();
  const fx = makeRoostFixture();
  writeDiscovery(fx.root, up.url);
  const b = spawnBridge(['--bot', 'main'], { script: fx.script, cwd: fx.outside, env: fx.env });
  try {
    b.send({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-11-25', capabilities: {}, clientInfo: { name: 'outside-cwd', version: '1' } } });
    const initRes = await b.waitFor((m) => m.id === 1);
    assert.equal(initRes.result?.protocolVersion, '2025-11-25', `initialize 失败：${JSON.stringify(initRes)}；stderr=${b.getStderr()}`);
    b.send({ jsonrpc: '2.0', id: 2, method: 'tools/list', params: {} });
    const tl = await b.waitFor((m) => m.id === 2);
    assert.ok(Array.isArray(tl.result?.tools) && tl.result.tools.length > 10);
    assert.ok(!b.getStderr().includes('没找到本机 Roost 目录'), b.getStderr());
  } finally {
    try { b.child.kill(); } catch { /* */ }
    await up.mcp.stop();
    fx.cleanup();
  }
});

test('脚本根兜底：外部工作目录未传 --dir 时 buildClientCtx / resolveBridgeTarget（--check）解析到脚本所在 Roost 根，显式 --dir 仍优先', async () => {
  const up = await makeUpstream();
  const fx = makeRoostFixture();
  writeDiscovery(fx.root, up.url);
  try {
    // buildClientCtx：未传 --dir → 脚本所在 Roost 根；显式 --dir → 显式值优先
    const scriptUrl = pathToFileURL(fx.script).href;
    const argsUrl = pathToFileURL(path.join(fx.root, 'src', 'mcp-stdio', 'args.js')).href;
    const code = [
      `import { buildClientCtx } from ${JSON.stringify(scriptUrl)};`,
      `import { parseArgv } from ${JSON.stringify(argsUrl)};`,
      'process.stdout.write(JSON.stringify({',
      '  fallback: buildClientCtx(parseArgv(["--bot", "main"])).root,',
      '  explicit: buildClientCtx(parseArgv(["--bot", "main", "--dir", process.env.ROOST_TEST_DIR])).root,',
      '}));',
    ].join('');
    const out = execFileSync(process.execPath, ['--input-type=module', '-e', code], {
      cwd: fx.outside, env: { ...fx.env, ROOST_TEST_DIR: fx.outside }, encoding: 'utf8',
    });
    const got = JSON.parse(out);
    assert.equal(path.resolve(got.fallback), path.resolve(fx.root));
    assert.equal(path.resolve(got.explicit), path.resolve(fx.outside));

    // --check 不传 --dir：resolveBridgeTarget 使用脚本根下的发现文件与本地 token
    const chk = await runCliAsync(['--check', '--bot', 'main', '--json'], { script: fx.script, cwd: fx.outside, env: fx.env });
    assert.equal(chk.code, 0, chk.stdout + chk.stderr);
    const chkJson = JSON.parse(chk.stdout);
    assert.equal(chkJson.ok, true, chk.stdout);
    assert.equal(chkJson.url, up.url);
  } finally {
    await up.mcp.stop();
    fx.cleanup();
  }
});

test('CLI：--help、--version、--check 成功与失败退出码（0/1）且不泄露传入的错误 token', async () => {
  const up = await makeUpstream();
  try {
    const help = execFileSync(process.execPath, [SCRIPT, '--help'], { encoding: 'utf8' });
    for (const s of ['--check', '--install', '--start-roost', '--qr-poll', '--apply-credentials', '--ensure-node']) assert.ok(help.includes(s), `help 缺 ${s}`);
    const ver = execFileSync(process.execPath, [SCRIPT, '--version'], { encoding: 'utf8' }).trim();
    assert.match(ver, /^\d+\.\d+\.\d+/);

    const okRun = await runCliAsync(['--check', '--url', up.url, '--token', TOKEN, '--json']);
    assert.equal(okRun.code, 0, okRun.stdout + okRun.stderr);
    const okJ = JSON.parse(okRun.stdout);
    assert.equal(okJ.ok, true);
    assert.ok(okJ.toolCount > 10);

    const badRun = await runCliAsync(['--check', '--url', up.url, '--token', 'test-wrong-token-should-not-echo-9999', '--json']);
    assert.equal(Number(badRun.code), 1);
    assert.equal(JSON.parse(badRun.stdout).ok, false);
    assert.ok(!badRun.stdout.includes('test-wrong-token-should-not-echo-9999'), '失败输出不得回显 token');
  } finally { await up.mcp.stop(); }
});
