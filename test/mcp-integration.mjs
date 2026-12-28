import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import net from 'node:net';
import { HostBridge } from '../src/host/index.js';
import { handleQrApply } from '../src/web/qr-apply.js';

function fakeRuntime(id = 'main') {
  return {
    id, name: `鸟-${id}`, state: 'online', online: true, cfg: { appId: '12345', name: `鸟-${id}` },
    status: { online: true, state: 'online' },
    api: { async getMe() { return { id: 'bot1' }; } },
    outbound: { async send() { return { id: 'm-out' }; } },
    groupNames: new Map(),
  };
}

async function postJson(url, body, token, extra = {}) {
  const r = await fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Connection: 'close', Accept: 'application/json, text/event-stream', ...(token ? { Authorization: `Bearer ${token}` } : {}), ...extra },
    body: JSON.stringify(body),
  });
  const text = await r.text();
  let json = null;
  try { json = JSON.parse(text); } catch { /* */ }
  return { status: r.status, headers: r.headers, json, text };
}

test('HostBridge：host.enabled=false 时单独开 /mcp（不需要 ws、/rpc 404、能收消息缓冲、发现文件不含 token）', async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'roost-mcp-disc-'));
  const discFile = path.join(tmp, 'mcp-endpoints.json');
  const rt = fakeRuntime('solo');
  const bridge = new HostBridge({
    runtime: rt,
    botId: 'solo',
    cfg: { enabled: false, host: '127.0.0.1', port: 0, token: '', mcp: { enabled: true, token: 'test-solo-mcp-token-123456', scopes: ['read', 'message'], allowManage: false } },
    mcpDiscoveryFile: discFile,
  });
  try {
    await bridge.start();
    assert.equal(bridge.state, 'running');
    assert.equal(bridge.port, 0, 'host.enabled=false 时不应起 /rpc 端口');
    assert.ok(bridge.mcpPort > 0, 'MCP 独立端口已监听');

    // 发现文件写好且绝无 token 字段明文
    const rawDisc = fs.readFileSync(discFile, 'utf8');
    assert.ok(!rawDisc.includes('test-solo-mcp-token-123456'), '发现文件里绝不能出现明文 token');
    const disc = JSON.parse(rawDisc);
    assert.equal(disc.bots.solo.port, bridge.mcpPort);
    assert.match(disc.bots.solo.url, /\/mcp$/);

    const base = `http://127.0.0.1:${bridge.mcpPort}`;
    // 只开 MCP 的服务器上 /rpc、/events、/ws 都是 404
    assert.equal((await postJson(`${base}/rpc`, { method: 'system.ping' }, 'test-solo-mcp-token-123456')).status, 404);
    assert.equal((await fetch(`${base}/events`)).status, 404);

    // 用外层（不存在的 host.token）/错误 token 调 /mcp → 401；专属 mcp.token → 200
    assert.equal((await postJson(`${base}/mcp`, { jsonrpc: '2.0', id: 1, method: 'ping' }, 'wrong')).status, 401);
    const mcpUrl = `${base}/mcp`;
    const init = await postJson(mcpUrl, { jsonrpc: '2.0', id: 2, method: 'initialize', params: { protocolVersion: '2025-11-25', capabilities: {} } }, 'test-solo-mcp-token-123456');
    assert.equal(init.status, 200);
    const sid = init.headers.get('mcp-session-id');

    // 模拟入站消息进入 HostBridge（host.enabled=false 也必须能进缓冲供 MCP 拉取）
    bridge.onMessage({ kind: 'group', chatId: 'g-solo', groupId: 'g-solo', id: 'msg-solo-1', content: 'MCP 单开也能收到', addressed: true, receivedAt: Date.now(), raw: {} });
    assert.ok(bridge.buffer.some((e) => e.data?.msgId === 'msg-solo-1'), 'MCP-only 模式下 HostBridge 必须仍然入事件缓冲');

    const waitRes = await postJson(mcpUrl, {
      jsonrpc: '2.0', id: 3, method: 'tools/call',
      params: { name: 'roost_events_wait', arguments: { since: 0, timeoutMs: 500 } },
    }, 'test-solo-mcp-token-123456', { 'Mcp-Session-Id': sid });
    assert.equal(waitRes.status, 200);
    assert.ok(waitRes.json.result.structuredContent.events.some((e) => e.data?.content === 'MCP 单开也能收到'));

    const ping = await postJson(mcpUrl, { jsonrpc: '2.0', id: 4, method: 'tools/call', params: { name: 'system_ping', arguments: {} } }, 'test-solo-mcp-token-123456', { 'Mcp-Session-Id': sid });
    assert.equal(ping.json.result.isError, false);
  } finally {
    await bridge.stop();
    fs.rmSync(tmp, { recursive: true, force: true });
  }
  // 停止后端口已释放
  await assert.rejects(fetch(`http://127.0.0.1:${bridge.mcpPort || 1}/health`));
});

test('HostBridge：host.enabled=true 时 /mcp 与 /rpc 同端口，关闭 mcp.enabled 后热重配 /mcp 立即 404 而 /rpc 保留', async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'roost-mcp-shared-'));
  const bridge = new HostBridge({
    runtime: fakeRuntime('shared'),
    botId: 'shared',
    cfg: { enabled: true, host: '127.0.0.1', port: 0, token: 'test-host-shared-token-9876', mcp: { enabled: true, token: '', scopes: ['read', 'message'] } },
    mcpDiscoveryFile: path.join(tmp, 'mcp-endpoints.json'),
  });
  try {
    await bridge.start();
    assert.equal(bridge.state, 'running');
    assert.equal(bridge.mcpPort, bridge.port, '同端口模式下 mcpPort == port');

    const base = `http://127.0.0.1:${bridge.port}`;
    // 继承 host.token 时 /mcp 接受 host.token；继承模式也接受 /rpc
    const mcpPing = await postJson(`${base}/mcp`, { jsonrpc: '2.0', id: 1, method: 'ping' }, 'test-host-shared-token-9876');
    assert.equal(mcpPing.status, 200);
    const rpcPing = await fetch(`${base}/rpc`, { method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: 'Bearer test-host-shared-token-9876' }, body: JSON.stringify({ method: 'system.ping' }) });
    assert.equal(rpcPing.status, 200);
    await rpcPing.text();

    // 仅改 toolMode（监听不变）→ 热快路径不重启监听器、端口不变
    const portBefore = bridge.port;
    await bridge.reconfigure({ ...bridge.cfg, mcp: { ...bridge.cfg.mcp, toolMode: 'all' } });
    assert.equal(bridge.port, portBefore, '仅改 toolMode 不应重启 HTTP 监听器');
    assert.equal(bridge.mcp.currentMcpCfg().toolMode, 'all');

    // 热关闭 MCP（需卸载 /mcp 路由）但保留 /rpc：走重配且 /rpc 继续 200
    await bridge.reconfigure({ ...bridge.cfg, mcp: { ...bridge.cfg.mcp, enabled: false } });
    const afterOff = await postJson(`${base}/mcp`, { jsonrpc: '2.0', id: 2, method: 'ping' }, 'test-host-shared-token-9876');
    assert.equal(afterOff.status, 404);
    const rpcStill = await fetch(`${base}/rpc`, { method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: 'Bearer test-host-shared-token-9876' }, body: JSON.stringify({ method: 'system.ping' }) });
    assert.equal(rpcStill.status, 200);
    await rpcStill.text();
  } finally {
    await bridge.stop();
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('handleQrApply：扫码成功服务端落盘上线，返回 JSON 永不包含 appSecret；冲突与 pending 分支安全', async () => {
  const SECRET = 'test-only-secret-MUST-NOT-LEAK-123456789';
  const qrTasks = new Map([['task-ok', { bindKey: 'k' }]]);
  const saved = [];
  const targetRt = {
    id: 'main', name: '默认', state: 'error', online: false, cfg: { appId: '', appSecret: '' }, tokens: {},
    async goOnline() { this.online = true; this.state = 'online'; return 'online'; },
  };
  const deps = {
    qrTasks,
    pollBindResult: async () => ({ status: 'done', appId: 'app-777', appSecret: SECRET }),
    runtimes: [targetRt],
    onBotAdd: null,
    listBotIds: async () => ['main'],
    readBotFile: async () => ({ appId: '' }),
    saveBotConfig: async (id, cfg) => { saved.push([id, cfg.appId, cfg.appSecret]); },
  };
  const out = await handleQrApply(deps, { taskId: 'task-ok' });
  assert.equal(out.http, 200);
  assert.equal(out.body.ok, true);
  assert.equal(out.body.online, true);
  assert.equal(out.body.appId, 'app-777');
  assert.ok(!JSON.stringify(out).includes(SECRET), '响应里绝不能有 appSecret 明文');
  assert.ok(!JSON.stringify(out).includes('appSecret'), '响应字段名都不该出现 appSecret');
  assert.deepEqual(saved, [['main', 'app-777', SECRET]], '服务端落盘必须写入了真实 secret');
  assert.equal(qrTasks.has('task-ok'), false, 'done 后二维码任务应删除');

  // 冲突：另一个 bot 占用 appId → 409 且不泄 secret
  const qrTasks2 = new Map([['t2', { bindKey: 'k' }]]);
  const conflictOut = await handleQrApply({
    ...deps, qrTasks: qrTasks2, runtimes: [],
    listBotIds: async () => ['other'], readBotFile: async () => ({ appId: 'app-conflict' }),
    pollBindResult: async () => ({ status: 'done', appId: 'app-conflict', appSecret: SECRET }),
  }, { taskId: 't2' });
  assert.equal(conflictOut.http, 409);
  assert.ok(!JSON.stringify(conflictOut).includes(SECRET));

  // pending → 200 pending
  const pend = await handleQrApply({ ...deps, pollBindResult: async () => ({ status: 'pending' }), qrTasks: new Map([['tp', { bindKey: 'k' }]]) }, { taskId: 'tp' });
  assert.equal(pend.body.status, 'pending');
});

async function freePort() {
  return await new Promise((resolve, reject) => {
    const s = net.createServer();
    s.once('error', reject);
    s.listen(0, '127.0.0.1', () => { const p = s.address().port; s.close(() => resolve(p)); });
  });
}

test('面板 API：PUT /api/host 热开 MCP + token:auto 一次性回传且 GET 不回明文；/api/system/shutdown 触发优雅停机钩子', async (t) => {
  const port = await freePort();
  const accessKey = 'test-panel-access-key-abcdef1234';
  const savedCalls = [];
  let shutdownCalled = 0;
  const rt = {
    id: 'main', name: '测试', cfg: { host: { enabled: false, host: '127.0.0.1', port: 0, token: '', mcp: { enabled: false } } },
    host: {
      reconfigure: async (next) => { rt.host.lastReconf = next; },
      lastReconf: null,
      snapshot: () => ({ state: 'running', mcp: { enabled: true, running: true, toolMode: 'standard' }, mcpPort: 18777 }),
      capability: () => ({ methods: [] }),
    },
  };
  const { startWebServer } = await import('../src/web/server.js');
  const svc = await startWebServer({
    globalCfg: { webui: { host: '127.0.0.1', port, accessKey, portTries: 1, openBrowser: false } },
    runtimes: [rt],
    saveBotConfig: async (id, cfg) => { savedCalls.push([id, JSON.parse(JSON.stringify(cfg.host))]); },
    saveGlobalConfig: async () => {},
    onBotAdd: async () => {},
    onBotRemove: async () => {},
    onShutdown: () => { shutdownCalled += 1; },
    mock: true,
  });
  t.after(() => svc.close());
  const H = { 'Content-Type': 'application/json', 'X-Access-Key': accessKey };

  // 无 token 又没 host.token 时开 MCP 拒绝
  const noTok = await fetch(`http://127.0.0.1:${port}/api/host`, { method: 'PUT', headers: H, body: JSON.stringify({ mcp: { enabled: true } }) });
  assert.equal(noTok.status, 400);

  // token:auto 生成并开启成功
  const put = await fetch(`http://127.0.0.1:${port}/api/host`, { method: 'PUT', headers: H, body: JSON.stringify({ mcp: { enabled: true, token: 'auto', allowManage: false, toolMode: 'standard' } }) });
  assert.equal(put.status, 200);
  const pj = await put.json();
  assert.equal(pj.ok, true);
  assert.match(pj.issuedMcpToken, /^[0-9a-f]{32}$/);
  assert.equal(rt.host.lastReconf.mcp.enabled, true, 'reconfigure 热调用收到 mcp.enabled=true');
  assert.ok(savedCalls.length >= 1, 'saveBotConfig 已落盘');

  const getR = await fetch(`http://127.0.0.1:${port}/api/host`, { headers: { 'X-Access-Key': accessKey } });
  const gj = await getR.json();
  assert.equal(gj.cfg.mcp.tokenSet, true);
  assert.equal(gj.cfg.mcp.useOwnToken, true);
  assert.ok(!('token' in gj.cfg.mcp), 'GET cfg.mcp 不带 token 字段');
  assert.ok(!JSON.stringify(gj).includes(pj.issuedMcpToken), 'GET /api/host 绝不回传 token 明文');

  // 只传 allowManage:true → 自动补齐 manage scope，两道闸一起打开
  const putManage = await fetch(`http://127.0.0.1:${port}/api/host`, { method: 'PUT', headers: H, body: JSON.stringify({ mcp: { allowManage: true } }) });
  assert.equal(putManage.status, 200);
  assert.equal((await putManage.json()).ok, true);
  const getManageR = await fetch(`http://127.0.0.1:${port}/api/host`, { headers: { 'X-Access-Key': accessKey } });
  const gjManage = await getManageR.json();
  assert.equal(gjManage.cfg.mcp.allowManage, true);
  assert.ok(gjManage.cfg.mcp.scopes.includes('manage'), '只传 {"mcp":{"allowManage":true}} 后 cfg.mcp.scopes 含 manage');
  assert.ok(savedCalls.at(-1)[1].mcp.scopes.includes('manage'), '落盘的 host.mcp.scopes 也含 manage');

  // 纯无 session Cookie 回环调用 /api/system/shutdown（带合法 X-Access-Key）触发 onShutdown
  const sd = await fetch(`http://127.0.0.1:${port}/api/system/shutdown`, { method: 'POST', headers: H, body: '{}' });
  assert.equal(sd.status, 200);
  await sd.json();
  await new Promise((r) => setTimeout(r, 400));
  assert.ok(shutdownCalled >= 1, '应调用优雅停机 onShutdown');
});
