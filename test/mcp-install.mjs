import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import crypto from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { isNodeAtLeast, resolveNodeBinary, ensurePortableNode } from '../src/mcp-stdio/node-resolver.js';
import {
  CLIENT_DEFS, normalizeClientKey, buildServerEntry, renderPrintSnippet,
  installClientConfig, uninstallClientConfig, hasJsonComments,
} from '../src/mcp-stdio/clients.js';
import {
  runProbe, runQrStart, runQrPoll, runApplyCredentials, runEnableMcp,
} from '../src/mcp-stdio/bootstrap.js';
import { normalizeMcpConfig } from '../src/config.js';
import { mcpEffectiveScopes } from '../src/host/mcp/policy.js';

const SCRIPT_PATH = 'D:/roost/src/mcp-stdio.js';
const MCP_STDIO = path.join(path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..'), 'src', 'mcp-stdio.js');

function tempDir(prefix) {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

test('resolveNodeBinary：版本底线 ≥22.13、实测拒绝 Bun/Electron 伪 node、优先 Roost 便携目录、forbidSpace 过滤', () => {
  assert.equal(isNodeAtLeast('22.13.0'), true);
  assert.equal(isNodeAtLeast('22.12.9'), false);
  assert.equal(isNodeAtLeast('24.22.3'), true);
  assert.equal(isNodeAtLeast('20.19.0'), false);
  assert.equal(isNodeAtLeast('not-a-version'), false);

  assert.throws(() => resolveNodeBinary({ explicit: '/fake/electron.exe', verify: () => null }), /指定的 node 路径不可用/);
  const ok = resolveNodeBinary({ explicit: '/real/node', verify: () => '22.15.0' });
  assert.equal(ok.path, '/real/node');

  const dir = tempDir('roost-node-dir-');
  const portable = path.join(dir, 'node', process.platform === 'win32' ? 'node.exe' : process.platform === 'darwin' ? 'bin/node' : 'bin/node');
  fs.mkdirSync(path.dirname(portable), { recursive: true });
  fs.writeFileSync(portable, '');
  const picked = resolveNodeBinary({ dir, verify: (c) => (c === portable ? '22.14.0' : '24.0.0') });
  assert.equal(picked.path, portable, '便携 Node 必须排在 system/execPath 之前');

  // 所有候选都验证失败 → 返回 null，绝不把未验证的 process.execPath 写进配置
  const none = resolveNodeBinary({ dir: tempDir('roost-empty-node-'), verify: () => null });
  assert.equal(none, null);

  // forbidSpace 跳过带空格候选
  const spaced = '/path with space/node.exe';
  const clean = '/clean/bin/node.exe';
  const ns = resolveNodeBinary({ dir: tempDir('roost-nosp-'), forbidSpace: true, verify: (c) => (c === spaced ? '22.14.0' : c === clean ? '22.14.0' : null) });
  if (ns) assert.ok(!ns.path.includes(' '));
  fs.rmSync(dir, { recursive: true, force: true });
});

test('ensurePortableNode：SHASUMS256 校验不通过时拒绝解压并清理临时包', async () => {
  const dir = tempDir('roost-portable-test-');
  const tag = process.platform === 'win32' ? 'win-x64.zip' : (process.platform === 'darwin' ? `darwin-${process.arch === 'arm64' ? 'arm64' : 'x64'}.tar.gz` : `linux-${process.arch === 'arm64' ? 'arm64' : 'x64'}.tar.gz`);
  const fakeSums = `${'a'.repeat(64)}  node-v22.14.0-${tag}\n`;
  await assert.rejects(
    ensurePortableNode({
      dir, forceDownload: true,
      fetchTextImpl: async () => fakeSums,
      downloadImpl: async (_url, dest) => { fs.writeFileSync(dest, Buffer.from('corrupted-node-archive')); },
    }),
    /SHA256 与官方 SHASUMS256\.txt 不一致/,
  );
  assert.equal(fs.existsSync(path.join(dir, 'node', 'node.exe')), false);
  fs.rmSync(dir, { recursive: true, force: true });
});

test('各客户端 buildServerEntry 模板：HTTP url/type 规则、OpenCode oauth:false、WorkBuddy node、Trae 空格包装', () => {
  const mk = (k, extra = {}) => buildServerEntry(k, { scriptPath: SCRIPT_PATH, nodePath: 'C:/Program Files/nodejs/node.exe', botId: 'main', url: 'http://127.0.0.1:6801/mcp', token: 'test-real-token-abcdefghij', ...extra });

  // WorkBuddy 默认 node 托管映射；--explicit-node 时给绝对路径
  assert.equal(mk('workbuddy').command, 'node');
  assert.equal(mk('workbuddy', { explicitNode: true }).command, 'C:/Program Files/nodejs/node.exe');

  // Gemini / Qwen HTTP 只能写 httpUrl（写 url 走 SSE）
  for (const g of ['gemini', 'qwen']) {
    const e = mk(g, { transport: 'http' });
    assert.equal(e.httpUrl, 'http://127.0.0.1:6801/mcp');
    assert.equal('url' in e, false);
    assert.equal('type' in e, false);
  }
  // OpenCode V2 放 mcp.servers、local command 是数组；远程必须 oauth:false
  const ocLocal = mk('opencode');
  assert.equal(ocLocal.type, 'local');
  assert.ok(Array.isArray(ocLocal.command));
  const ocHttp = mk('opencode', { transport: 'http' });
  assert.equal(ocHttp.type, 'remote');
  assert.equal(ocHttp.oauth, false);
  const ocPrint = JSON.parse(renderPrintSnippet(CLIENT_DEFS.opencode, ocHttp));
  assert.ok(ocPrint.mcp.servers.roost, 'OpenCode 打印片段必须在 mcp.servers 下');

  // Roo 带连字符 streamable-http；Cline http + 秒；CodeBuddy IDE 驼峰 streamableHttp
  assert.equal(mk('roo', { transport: 'http' }).type, 'streamable-http');
  assert.equal(mk('cline', { transport: 'http' }).type, 'http');
  assert.equal(mk('codebuddy-ide', { transport: 'http' }).type, 'streamableHttp');
  assert.equal(mk('codebuddy-cli', { transport: 'http' }).type, 'http');
  assert.equal(mk('windsurf', { transport: 'http' }).serverUrl, 'http://127.0.0.1:6801/mcp');
  assert.equal('serverUrl' in mk('windsurf'), false, 'Windsurf stdio 不应带 serverUrl');

  // VS Code / Zed 顶层键
  assert.ok(JSON.parse(renderPrintSnippet(CLIENT_DEFS.vscode, mk('vscode'))).servers.roost);
  assert.ok(JSON.parse(renderPrintSnippet(CLIENT_DEFS.zed, mk('zed'))).context_servers.roost);

  // Trae：command 含空格时 Windows 自动 cmd /c 包装，无空格时直写
  const traeSp = mk('trae', { platform: 'win32' });
  assert.equal(traeSp.command, 'cmd');
  assert.equal(traeSp.args[0], '/c');
  const traeClean = mk('trae', { platform: 'win32', nodePath: 'C:/roost/node/node.exe' });
  assert.equal(traeClean.command, 'C:/roost/node/node.exe');

  // 默认打印不带明文 token（HTTP headers 用占位符）；--with-token 才带真值
  const ph = mk('cursor', { transport: 'http', withToken: false });
  assert.ok(ph.headers.Authorization.includes('<MCP_TOKEN>'));
  assert.ok(!JSON.stringify(ph).includes('test-real-token-abcdefghij'));
  const real = mk('cursor', { transport: 'http', withToken: true });
  assert.equal(real.headers.Authorization, 'Bearer test-real-token-abcdefghij');

  // DSH / Goose / Codex 打印片段非 JSON mcpServers 格式且内容准确
  const dshYml = renderPrintSnippet(CLIENT_DEFS.dsh, mk('dsh'));
  assert.ok(dshYml.includes("serverName: 'roost'") && dshYml.includes('toolCallTimeoutMs: 65000') && !dshYml.includes('mcpServers'));
  const gooseYml = renderPrintSnippet(CLIENT_DEFS.goose, mk('goose'));
  assert.ok(gooseYml.includes('extensions:') && gooseYml.includes('cmd:'));
  const codexToml = renderPrintSnippet(CLIENT_DEFS.codex, mk('codex'));
  assert.ok(codexToml.includes('[mcp_servers.roost]') && codexToml.includes('tool_timeout_sec = 65'));

  // Codex HTTP：TOML 走 http_headers 内联表带 Authorization；默认占位符，--with-token 才写明文
  const codexHttp = mk('codex', { transport: 'http' });
  assert.equal(codexHttp.url, 'http://127.0.0.1:6801/mcp');
  const codexHttpToml = renderPrintSnippet(CLIENT_DEFS.codex, codexHttp);
  assert.ok(codexHttpToml.includes("http_headers = { Authorization = 'Bearer <MCP_TOKEN>' }"), codexHttpToml);
  assert.ok(!codexHttpToml.includes('test-real-token-abcdefghij'));
  const codexHttpRealToml = renderPrintSnippet(CLIENT_DEFS.codex, mk('codex', { transport: 'http', withToken: true }));
  assert.ok(codexHttpRealToml.includes("http_headers = { Authorization = 'Bearer test-real-token-abcdefghij' }"), codexHttpRealToml);
  assert.ok(!codexHttpRealToml.includes('<MCP_TOKEN>'));

  assert.equal(normalizeClientKey('claude'), 'claude-code');
  assert.equal(normalizeClientKey('gemini-cli'), 'gemini');
  assert.throws(() => normalizeClientKey('not-a-client'));
});

test('CLI --print --client codex --transport http：输出含 Authorization 与 Bearer 占位符，--with-token 输出明文 token', () => {
  const base = [MCP_STDIO, '--print', '--client', 'codex', '--transport', 'http', '--url', 'http://127.0.0.1:6801/mcp', '--bot', 'main'];
  const ph = execFileSync(process.execPath, base, { encoding: 'utf8' });
  assert.ok(ph.includes('[mcp_servers.roost]'), ph);
  assert.ok(ph.includes("url = 'http://127.0.0.1:6801/mcp'"), ph);
  assert.ok(ph.includes("http_headers = { Authorization = 'Bearer <MCP_TOKEN>' }"), ph);
  const real = execFileSync(process.execPath, [...base, '--with-token', '--token', 'test-real-token-abcdefghij'], { encoding: 'utf8' });
  assert.ok(real.includes("http_headers = { Authorization = 'Bearer test-real-token-abcdefghij' }"), real);
  assert.ok(!real.includes('<MCP_TOKEN>'));
});

test('install/uninstall 在临时 HOME 下：备份、深合并保留其他 server、幂等、JSONC 拒绝且不碰文件、print-only 拒绝', () => {
  const home = tempDir('roost-fake-home-');
  const env = { ...process.env, APPDATA: path.join(home, 'AppData', 'Roaming'), XDG_CONFIG_HOME: path.join(home, '.config') };
  const common = { home, env, scope: 'user', scriptPath: SCRIPT_PATH, dir: home };

  // 1. WorkBuddy 深合并、备份、幂等与卸载只删 roost
  const wbFile = path.join(home, '.workbuddy', 'mcp.json');
  fs.mkdirSync(path.dirname(wbFile), { recursive: true });
  fs.writeFileSync(wbFile, JSON.stringify({ mcpServers: { other: { command: 'test-other-bin' } }, otherTop: 123 }, null, 2));
  const r1 = installClientConfig('workbuddy', common);
  assert.equal(r1.ok, true);
  const after1 = JSON.parse(fs.readFileSync(wbFile, 'utf8'));
  assert.equal(after1.mcpServers.other.command, 'test-other-bin');
  assert.ok(after1.mcpServers.roost);
  assert.equal(after1.otherTop, 123, '其他顶层键必须保留');
  const baks = fs.readdirSync(path.dirname(wbFile)).filter((f) => f.startsWith('mcp.json.bak-roost-'));
  assert.ok(baks.length >= 1, '写入前必须生成 .bak-roost 备份');
  const bakContent = JSON.parse(fs.readFileSync(path.join(path.dirname(wbFile), baks[0]), 'utf8'));
  assert.equal(bakContent.mcpServers.roost, undefined, '备份文件是修改前的版本');

  const r2 = installClientConfig('workbuddy', common);
  assert.equal(r2.ok, true);
  assert.equal(Object.keys(JSON.parse(fs.readFileSync(wbFile, 'utf8')).mcpServers).length, 2, '重复 install 不产生重复键');
  const u1 = uninstallClientConfig('workbuddy', common);
  assert.equal(u1.removed, true);
  const afterU = JSON.parse(fs.readFileSync(wbFile, 'utf8'));
  assert.deepEqual(Object.keys(afterU.mcpServers), ['other']);
  assert.equal(uninstallClientConfig('workbuddy', common).removed, false);

  // 2. VS Code 自定义 --config-path 写 servers 键，不写 mcpServers
  const vsFile = path.join(home, 'custom', 'vscode-mcp.json');
  const rv = installClientConfig('vscode', { ...common, configPath: vsFile });
  assert.equal(rv.ok, true);
  const vsDoc = JSON.parse(fs.readFileSync(vsFile, 'utf8'));
  assert.ok(vsDoc.servers.roost && !('mcpServers' in vsDoc));

  // 3. OpenCode 写 mcp.servers
  const ocFile = path.join(home, 'oc', 'opencode.json');
  assert.equal(installClientConfig('opencode', { ...common, configPath: ocFile }).ok, true);
  assert.ok(JSON.parse(fs.readFileSync(ocFile, 'utf8')).mcp.servers.roost);

  // 4. JSONC 与坏 JSON 不动原文件、不生成备份
  const jsoncFile = path.join(home, 'jsonc.json');
  const jsoncText = '{\n  // 用户的注释说明\n  "mcpServers": {}\n}\n';
  fs.writeFileSync(jsoncFile, jsoncText);
  const rc = installClientConfig('cursor', { ...common, configPath: jsoncFile });
  assert.equal(rc.ok, false);
  assert.equal(rc.code, 'JSONC_COMMENTS');
  assert.equal(fs.readFileSync(jsoncFile, 'utf8'), jsoncText, 'JSONC 文件一个字节都不许被改');
  assert.equal(fs.readdirSync(home).some((f) => f.startsWith('jsonc.json.bak')), false, '拒绝时不产生备份文件');
  assert.equal(hasJsonComments(jsoncText), true);
  assert.equal(hasJsonComments('{"url":"https://a.com//b"}'), false, '字符串里的 // 不是注释');

  // 5. PRINT_ONLY 保护名单
  for (const pc of ['dsh', 'goose', 'cherrystudio', 'windsurf', 'zed']) {
    const pr = installClientConfig(pc, common);
    assert.equal(pr.ok, false, `${pc} 默认不允许自动写`);
    assert.ok(pr.snippet && pr.snippet.length > 20);
  }
  // Codex TOML 合并保留已有其他段
  const tomlFile = path.join(home, '.codex', 'config.toml');
  fs.mkdirSync(path.dirname(tomlFile), { recursive: true });
  fs.writeFileSync(tomlFile, '[mcp_servers.keepme]\ncommand = \'test-keep\'\n\n');
  const rt1 = installClientConfig('codex', common);
  assert.equal(rt1.ok, true);
  installClientConfig('codex', common);
  const tomlText = fs.readFileSync(tomlFile, 'utf8');
  assert.ok(tomlText.includes('[mcp_servers.keepme]'));
  assert.equal(tomlText.split('[mcp_servers.roost]').length - 1, 1, 'Codex 重复 install 不出现重复 [mcp_servers.roost] 段');
  assert.equal(uninstallClientConfig('codex', common).removed, true);
  assert.ok(!fs.readFileSync(tomlFile, 'utf8').includes('mcp_servers.roost'));
  assert.ok(fs.readFileSync(tomlFile, 'utf8').includes('mcp_servers.keepme'));

  // Codex HTTP --install 写入的 TOML 块同样带 Authorization（--with-token 明文）
  const rtHttp = installClientConfig('codex', {
    ...common, transport: 'http', url: 'http://127.0.0.1:6801/mcp',
    token: 'test-real-token-abcdefghij', withToken: true,
  });
  assert.equal(rtHttp.ok, true);
  const tomlHttp = fs.readFileSync(tomlFile, 'utf8');
  assert.ok(tomlHttp.includes("url = 'http://127.0.0.1:6801/mcp'"), tomlHttp);
  assert.ok(tomlHttp.includes("http_headers = { Authorization = 'Bearer test-real-token-abcdefghij' }"), tomlHttp);
  assert.ok(tomlHttp.includes('[mcp_servers.keepme]'));
  uninstallClientConfig('codex', common);

  // CodeBuddy CLI 三文件优先级：.mcp.json 优先于 mcp.json
  const cbDir = path.join(home, '.codebuddy');
  fs.mkdirSync(cbDir, { recursive: true });
  fs.writeFileSync(path.join(cbDir, 'mcp.json'), '{}');
  assert.equal(CLIENT_DEFS['codebuddy-cli'].fileFor({ home }), path.join(cbDir, 'mcp.json'));
  fs.writeFileSync(path.join(cbDir, '.mcp.json'), '{}');
  assert.equal(CLIENT_DEFS['codebuddy-cli'].fileFor({ home }), path.join(cbDir, '.mcp.json'));

  fs.rmSync(home, { recursive: true, force: true });
});

test('场景 A/B 引导原语端到端（真实本地假面板）：503+dirHash 识别就绪、扫码与手填凭证 stdout 零泄密、凭证文件用完即删、loginPassword Cookie 回退', async () => {
  const dir = tempDir('roost-bootstrap-e2e-');
  const SECRET_QR = 'test-qr-secret-LEAK-CHECK-123456789';
  const SECRET_FILE = 'test-file-secret-LEAK-CHECK-987654321';
  let qrPollCount = 0;
  let credReceived = null;
  let onlineCalled = false;
  let hostState = { tokenSet: false, mcp: { ...normalizeMcpConfig({ allowManage: false }), tokenSet: false } };
  const LOGIN_KEY = 'test-human-login-pass-123';

  const panel = http.createServer(async (req, res) => {
    const chunks = [];
    for await (const c of req) chunks.push(c);
    const body = chunks.length ? JSON.parse(Buffer.concat(chunks).toString('utf8')) : {};
    const u = new URL(req.url, 'http://127.0.0.1');
    const send = (code, obj, headers = {}) => {
      res.writeHead(code, { 'Content-Type': 'application/json', ...headers });
      res.end(JSON.stringify(obj));
    };
    const keyOk = req.headers['x-access-key'] === 'test-good-access-key-123456';
    const cookieOk = /roost_sid=[a-f0-9]{64}/.test(String(req.headers.cookie || ''));
    if (u.pathname === '/healthz') {
      // 故意返回 503（未配凭证时的真实行为），只要 dirHash 对就是本目录面板已就绪
      const norm = path.resolve(dir).replace(/^([a-z]):/, (_, d) => d.toUpperCase() + ':');
      return send(503, { ok: false, dirHash: crypto.createHash('sha256').update(norm).digest('hex').slice(0, 12) });
    }
    if (u.pathname === '/api/login') {
      if (body.key === LOGIN_KEY) return send(200, { ok: true }, { 'Set-Cookie': `roost_sid=${'a'.repeat(64)}; Path=/; HttpOnly` });
      return send(401, { error: 'bad login' });
    }
    if (!keyOk && !cookieOk) return send(401, { error: 'unauthorized' });
    if (u.pathname === '/api/bots/qr/start') return send(200, { taskId: 'qr-task-abc', qrUrl: 'https://q.qq.com/x', qrSvg: '<svg>fake-qr</svg>' });
    if (u.pathname === '/api/bots/qr/apply') {
      qrPollCount++;
      if (qrPollCount === 1) return send(200, { ok: true, status: 'pending' });
      // 恶意模拟上游万一混入 appSecret 字段：runQrPoll 的深脱敏也必须把它剥掉
      return send(200, { ok: true, status: 'online', botId: body.botId || 'main', appId: 'app-9001', appSecret: SECRET_QR, state: 'online', online: true });
    }
    if (u.pathname === '/api/host' && req.method === 'GET') {
      return send(200, { ok: true, cfg: hostState });
    }
    if (u.pathname === '/api/host' && req.method === 'PUT') {
      const mb = body.mcp || {};
      // 与真实面板一致：PUT /api/host 经 normalizeMcpConfig 规范化后落盘
      const merged = { ...hostState.mcp, ...mb };
      if (mb.token === 'auto') merged.token = 'f'.repeat(32);
      else if (mb.token === null) merged.token = '';
      else if (mb.token === undefined) merged.token = hostState.mcp.tokenSet ? 'f'.repeat(32) : '';
      const nextMcp = normalizeMcpConfig(merged);
      const tokenSet = Boolean(nextMcp.token) || hostState.mcp.tokenSet;
      if (nextMcp.enabled && !tokenSet && !hostState.tokenSet) return send(400, { error: 'need token' });
      const { token: _token, ...mcpCfg } = nextMcp;
      hostState = { ...hostState, mcp: { ...mcpCfg, tokenSet } };
      return send(200, {
        ok: true,
        mcp: { running: true, scopes: [...mcpEffectiveScopes(nextMcp)], url: 'http://127.0.0.1:16877/mcp' },
        ...(mb.token === 'auto' ? { issuedMcpToken: 'f'.repeat(32) } : {}),
      });
    }
    if (u.pathname === '/api/config' && req.method === 'PUT') {
      credReceived = { bot: u.searchParams.get('bot'), appId: body.appId, appSecret: body.appSecret };
      return send(200, { ok: true, name: 'x' });
    }
    if (u.pathname === '/api/bots/main/online' && req.method === 'POST') {
      onlineCalled = true;
      return send(200, { ok: true, state: 'online', online: true });
    }
    return send(404, { error: 'nf' });
  });
  const port = await new Promise((res) => panel.listen(0, '127.0.0.1', () => res(panel.address().port)));

  try {
    fs.writeFileSync(path.join(dir, 'package.json'), JSON.stringify({ name: 'qq-bot-roost', version: '1.2.9' }));
    fs.mkdirSync(path.join(dir, 'src'), { recursive: true });
    fs.writeFileSync(path.join(dir, 'src', 'main.js'), '// stub');
    fs.mkdirSync(path.join(dir, 'config', 'bots'), { recursive: true });
    fs.writeFileSync(path.join(dir, 'config', 'bots', 'main.json'), JSON.stringify({ id: 'main', name: '默认', appId: '', appSecret: '' }));
    fs.writeFileSync(path.join(dir, 'config', 'bot.json'), JSON.stringify({ webui: { host: '127.0.0.1', port, accessKey: 'test-good-access-key-123456', loginPassword: '' } }));
    fs.mkdirSync(path.join(dir, 'data'), { recursive: true });
    fs.writeFileSync(path.join(dir, 'data', 'ports.json'), JSON.stringify({ roost: { want: port, actual: port, pid: process.pid } }));

    // 1. runProbe：503 也算面板活着，dirHash 匹配
    const probe = await runProbe({ dir });
    assert.equal(probe.ok, true);
    assert.equal(probe.candidates[0].panelHealth.reachable, true);
    assert.equal(probe.candidates[0].panelHealth.httpStatus, 503);
    assert.equal(probe.candidates[0].panelHealth.dirHashMatch, true);

    // 2. 扫码 start + poll：SVG 落盘，stdout 永不出现 secret
    const qs = await runQrStart({ dir, qrOut: path.join(dir, 'data', 'login-qr.svg') });
    assert.equal(qs.ok, true);
    assert.equal(qs.taskId, 'qr-task-abc');
    assert.equal(fs.readFileSync(qs.qrFile, 'utf8'), '<svg>fake-qr</svg>');
    const qp = await runQrPoll({ dir, taskId: 'qr-task-abc', bot: 'main', waitSec: 3 });
    assert.equal(qp.ok, true);
    assert.equal(qp.status, 'online');
    assert.equal(qp.botId, 'main');
    assert.ok(qrPollCount >= 2, '第一次 pending 后应继续轮询直到 online');
    assert.ok(!JSON.stringify(qp).includes(SECRET_QR) && !JSON.stringify(qp).includes('appSecret'), 'runQrPoll 返回不得含 appSecret');

    // 3. 手填凭证：临时文件用完即删，服务端收到真实凭证并上线，返回只含脱敏结果
    const credFile = path.join(os.tmpdir(), `roost-cred-${Date.now()}.json`);
    fs.writeFileSync(credFile, JSON.stringify({ appId: 'app-1234', appSecret: SECRET_FILE }));
    const ac = await runApplyCredentials({ dir, file: credFile, bot: 'main' });
    assert.equal(fs.existsSync(credFile), false, '凭证临时文件读取后必须删除');
    assert.deepEqual(credReceived, { bot: 'main', appId: 'app-1234', appSecret: SECRET_FILE });
    assert.equal(onlineCalled, true);
    assert.equal(ac.ok, true);
    assert.equal(ac.online, true);
    assert.ok(!JSON.stringify(ac).includes(SECRET_FILE) && !JSON.stringify(ac).includes('appSecret'));

    // 4. 只设 loginPassword（accessKey 故意写错）→ panelApi 自动走 /api/login 换 Cookie 成功调接口
    fs.writeFileSync(path.join(dir, 'config', 'bot.json'), JSON.stringify({ webui: { host: '127.0.0.1', port, accessKey: 'test-wrong-key-123456789012', loginPassword: LOGIN_KEY } }));
    const qsCookie = await runQrStart({ dir, qrOut: path.join(dir, 'data', 'qr2.svg') });
    assert.equal(qsCookie.ok, true, 'X-Access-Key 失败后应用 loginPassword 换 Cookie 重试成功');

    // 5. --enable-mcp 原语：无 token 时自动 token:auto 生成，但不回显明文；manage 默认 false
    const em = await runEnableMcp({ dir, allowManage: false });
    assert.equal(em.ok, true);
    assert.equal(em.generatedOwnToken, true);
    assert.equal(em.url, 'http://127.0.0.1:16877/mcp');
    assert.ok(!('issuedToken' in em), '默认不回传明文 token');
    assert.ok(!JSON.stringify(em).includes('ffffffffffffffffffffffffffffffff'));
    const offRes = await fetch(`http://127.0.0.1:${port}/api/host`, { headers: { 'x-access-key': 'test-good-access-key-123456' } });
    const offCfg = (await offRes.json()).cfg.mcp;
    assert.equal(offCfg.allowManage, false);
    assert.equal(mcpEffectiveScopes(offCfg).has('manage'), false, '不带 --allow-manage 时实际权限不含 manage');
    assert.deepEqual(em.scopes, ['read', 'message'], '不带 --allow-manage 时返回 scopes 不含 manage');
    // showToken:true 显式请求时带出一次性 token（已被 hostState 记为 tokenSet 后不再生成）
    const em2 = await runEnableMcp({ dir, allowManage: true });
    assert.equal(em2.ok, true);
    assert.equal(em2.allowManage, true);
    assert.ok(em2.scopes.includes('manage'), '--enable-mcp --allow-manage 经 PUT /api/host 后返回 scopes 含 manage');
    const onRes = await fetch(`http://127.0.0.1:${port}/api/host`, { headers: { 'x-access-key': 'test-good-access-key-123456' } });
    const onCfg = (await onRes.json()).cfg.mcp;
    assert.equal(onCfg.allowManage, true);
    assert.ok(onCfg.scopes.includes('manage'), '落盘配置的 scopes 含 manage，两道闸同时打开');
  } finally {
    await new Promise((r) => panel.close(() => r()));
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
