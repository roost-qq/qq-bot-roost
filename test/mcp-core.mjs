import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { createMethods } from '../src/host/methods.js';
import { McpEndpoint } from '../src/host/mcp/server.js';
import { JobManager, toToolResult } from '../src/host/mcp/extras.js';
import { MCP_EXCLUDED_METHODS } from '../src/host/mcp/policy.js';

const TOKEN = 'test-mcp-token-0123456789abcdef';
const BASE_H = { Authorization: `Bearer ${TOKEN}`, 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream' };

async function startFixture(overrides = {}, hostOverrides = {}) {
  const calls = { clearData: [], pluginList: 0, installExtCommands: 0 };
  const plugins = {
    loaded: new Map([['p1', { id: 'p1' }]]),
    list: () => [{ id: 'p1', name: '插件一', enabled: true }],
    clearData: async (id) => { calls.clearData.push(id); return { removed: 3 }; },
    panelOf: async () => ({ configPresets: [] }),
    dashboards: () => [],
  };
  const rt = {
    id: 'main', name: '测试鸟', online: true, state: 'online',
    cfg: { commandPrefix: '/', owners: [], name: '测试鸟' },
    plugins,
    registry: { commands: new Map() },
    api: {
      async sendGroup(chatId, body) { return { id: 'sent-' + chatId + '-' + body.content }; },
      async sendC2C(chatId, body) { return { id: 'c2c-' + chatId }; },
    },
    outbound: { async send(p) { return { id: 'ob-' + p.target + '-' + (p.payload?.content || ''), requestId: '' }; } },
    ...overrides.runtime,
  };
  const extBridge = {
    list: () => [],
    call: async () => ({}),
    register: () => { calls.installExtCommands += 1; return {}; },
    command: async () => ({}),
  };
  const methods = createMethods({
    runtime: rt, getState: () => ({ seq: bridge.seq, version: '1.2.9' }), log: () => {}, extBridge,
  });
  const listeners = new Set();
  const bridge = {
    methods, cfg: { enabled: false, host: '127.0.0.1', forwardAll: true, ...hostOverrides }, seq: 0, buffer: [],
    replaySince(since) {
      const oldest = this.buffer.length ? this.buffer[0].seq : this.seq + 1;
      if (since < oldest - 1) return [{ type: 'gap', since, seq: this.seq, oldest, message: '缓冲过期' }];
      return this.buffer.filter((e) => e.seq > since).map((e) => ({ type: 'event', ...e }));
    },
    onEventItem(fn) { listeners.add(fn); return () => listeners.delete(fn); },
    push(event, data) {
      const item = { seq: ++this.seq, event, data, at: Date.now() };
      this.buffer.push(item);
      for (const fn of listeners) fn(item);
    },
    snapshot() { return { state: 'running', seq: this.seq, port: 0 }; },
  };
  let mcpCfgState = {
    enabled: true, token: TOKEN, scopes: ['read', 'message', 'manage'], allowManage: true,
    confirmMode: 'auto', toolMode: 'standard', ...overrides.mcpCfg,
  };
  const hostCfgState = bridge.cfg;
  const mcp = new McpEndpoint({
    bridge, runtime: rt, getHostCfg: () => hostCfgState,
    mcpCfg: () => mcpCfgState, version: '1.2.9',
  });
  await mcp.start({ standalone: true, host: '127.0.0.1', candidatePorts: [0] });
  const base = `http://127.0.0.1:${mcp.httpPort}`;

  async function rawPost(body, extraH = {}) {
    const r = await fetch(`${base}/mcp`, { method: 'POST', headers: { ...BASE_H, ...extraH }, body: JSON.stringify(body) });
    const text = await r.text();
    let json = null;
    try { json = text ? JSON.parse(text) : null; } catch { /* 空体 */ }
    return { status: r.status, headers: r.headers, text, json };
  }
  async function openSession(ver = '2025-11-25', caps = {}) {
    const r = await rawPost({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: ver, capabilities: caps, clientInfo: { name: 't', version: '1' } } });
    const sid = r.headers.get('mcp-session-id');
    await rawPost({ jsonrpc: '2.0', method: 'notifications/initialized' }, { 'Mcp-Session-Id': sid });
    return sid;
  }
  async function callTool(name, args = {}, ctx = {}) {
    const r = await rawPost({ jsonrpc: '2.0', id: Math.floor(Math.random() * 1e9), method: 'tools/call', params: { name, arguments: args } }, ctx.sessionId ? { 'Mcp-Session-Id': ctx.sessionId } : {});
    assert.equal(r.status, 200, `tools/call HTTP 应 200，实际 ${r.status} ${r.text.slice(0, 120)}`);
    return r.json.result;
  }
  async function rpc(method, params = {}, ctx = {}) {
    const r = await rawPost({ jsonrpc: '2.0', id: 99, method, params }, ctx.sessionId ? { 'Mcp-Session-Id': ctx.sessionId, ...(ctx.modern ? { 'Mcp-Protocol-Version': '2026-07-28' } : {}) } : {});
    return r;
  }

  return {
    mcp, bridge, rt, calls, base, rawPost, openSession, callTool, rpc,
    setMcpCfg: (patch) => { mcpCfgState = { ...mcpCfgState, ...patch }; },
    close: async () => { await mcp.stop(); },
  };
}

test('协议双代：server/discover 秒回最小集、initialize 只回握手代、resultType/ttlMs 分代注入', async () => {
  const f = await startFixture();
  try {
    const t0 = Date.now();
    const d = await f.rawPost({ jsonrpc: '2.0', id: 7, method: 'server/discover' });
    assert.equal(d.status, 200);
    assert.ok(Date.now() - t0 < 1000);
    const keys = Object.keys(d.json.result).sort();
    assert.deepEqual(keys, ['capabilities', 'instructions', 'protocolVersion', 'serverInfo']);
    assert.equal(d.json.result.protocolVersion, '2026-07-28');
    assert.equal(d.headers.get('mcp-session-id'), null, 'server/discover 不应创建会话');

    // 2026 要求 initialize 不给 2026-07-28
    const init2026 = await f.rawPost({ jsonrpc: '2.0', id: 8, method: 'initialize', params: { protocolVersion: '2026-07-28', capabilities: {} } });
    assert.equal(init2026.json.result.protocolVersion, '2025-11-25');
    const initInstructions = init2026.json.result.instructions.slice(0, 512);
    for (const kw of ['roost_verify', 'msg_reply', 'roost_rpc']) assert.ok(initInstructions.includes(kw), `instructions 前 512 字缺 ${kw}`);

    const s2025 = await f.openSession('2025-11-25');
    const lLegacy = await f.rpc('tools/list', {}, { sessionId: s2025 });
    assert.equal(lLegacy.json.result.resultType, undefined, '2025 会话不注入 resultType');
    assert.equal(lLegacy.json.result.ttlMs, 0, '带 ttlMs:0 防缓存');

    // 无状态 2026 客户端：带 header 与 _meta 能力声明，无 session 也能 tools/list
    const lModern = await f.rawPost({ jsonrpc: '2.0', id: 9, method: 'tools/list', params: {} }, { 'Mcp-Protocol-Version': '2026-07-28' });
    assert.equal(lModern.json.result.resultType, 'complete');
    assert.equal(lModern.json.result.ttlMs, 0);
    assert.equal(lModern.json.result.cacheScope, 'private');
    assert.ok(!('nextCursor' in lModern.json.result) || lModern.json.result.nextCursor === undefined);

    const unknownVer = await f.rawPost({ jsonrpc: '2.0', id: 10, method: 'initialize', params: { protocolVersion: '1999-01-01', capabilities: {} } });
    assert.equal(unknownVer.json.result.protocolVersion, '2025-11-25');
  } finally { await f.close(); }
});

test('会话/鉴权/Origin/防 OAuth 诱导：无效 session 回 404，401 无 WWW-Authenticate，Origin 拦截', async () => {
  const f = await startFixture();
  try {
    const badS = await f.rawPost({ jsonrpc: '2.0', id: 1, method: 'tools/list' }, { 'Mcp-Session-Id': 'no-such-session-uuid' });
    assert.equal(badS.status, 404);

    const badTok = await fetch(`${f.base}/mcp`, { method: 'POST', headers: { Authorization: 'Bearer wrong-token', 'Content-Type': 'application/json' }, body: '{}' });
    assert.equal(badTok.status, 401);
    assert.equal(badTok.headers.get('www-authenticate'), null, '401 严禁带 WWW-Authenticate 诱导 OAuth');
    await badTok.text();

    const meta = await fetch(`${f.base}/.well-known/oauth-protected-resource`);
    assert.equal(meta.status, 404);
    assert.equal(meta.headers.get('www-authenticate'), null);
    await meta.text();

    const badOrigin = await f.rawPost({ jsonrpc: '2.0', id: 2, method: 'ping' }, { Origin: 'https://evil.example' });
    assert.equal(badOrigin.status, 403);

    const okOrigin = await f.rawPost({ jsonrpc: '2.0', id: 3, method: 'ping' }, { Origin: `http://127.0.0.1:${new URL(f.base).port}` });
    assert.equal(okOrigin.status, 200);

    const notifyOnly = await f.rawPost({ jsonrpc: '2.0', method: 'notifications/initialized' });
    assert.equal(notifyOnly.status, 202);

    const unknownM = await f.rpc('no/such/method', {});
    assert.equal(unknownM.json.error.code, -32601);
  } finally { await f.close(); }
});

test('工具清单：standard/all、黑名单不露面、annotations 四标志、名称长度与 Schema 最小子集', async () => {
  const f = await startFixture();
  try {
    const s = await f.openSession();
    const listStd = (await f.rpc('tools/list', {}, { sessionId: s })).json.result.tools;
    const names = new Set(listStd.map((t) => t.name));
    for (const must of ['msg_send', 'msg_reply', 'group_mute', 'roost_verify', 'roost_tools_search', 'roost_describe', 'roost_rpc', 'roost_batch', 'roost_events_wait', 'roost_job', 'roost_media_upload']) {
      assert.ok(names.has(must), `standard 工具列表缺少 ${must}`);
    }
    assert.equal(names.has('dev_bot_set'), false);
    assert.equal(names.has('dev_bots'), false, 'standard 不收冷门只读，但 roost_rpc 可达');

    assert.equal(listStd.length, names.size, '工具名不得重复');
    for (const t of listStd) {
      assert.ok(t.name.length <= 40, `${t.name} 超长`);
      for (const k of ['readOnlyHint', 'destructiveHint', 'idempotentHint', 'openWorldHint']) assert.equal(typeof t.annotations?.[k], 'boolean', `${t.name} 缺 annotations.${k}`);
      assert.equal(t.inputSchema?.type, 'object');
      const js = JSON.stringify(t.inputSchema);
      for (const bad of ['"$ref"', '"oneOf"', '"anyOf"', '"allOf"', '"const"']) assert.ok(!js.includes(bad), `${t.name} schema 含 ${bad}`);
    }
    // read scope 方法 readOnlyHint=true；qq_call 开放透传 write 所以标 false
    const ping = listStd.find((t) => t.name === 'system_ping');
    assert.equal(ping.annotations.readOnlyHint, true);

    // manage 关闭时不下发 manage 工具，且直接调用也被 scope 拒绝
    f.setMcpCfg({ allowManage: false, scopes: ['read', 'message'] });
    const listNoManage = (await f.rpc('tools/list', {}, { sessionId: s })).json.result.tools.map((t) => t.name);
    assert.ok(!listNoManage.includes('config_set'));
    const denyCfg = await f.callTool('roost_rpc', { method: 'config.set', params: { commandPrefix: '!' } }, { sessionId: s });
    assert.equal(denyCfg.isError, true);
    assert.equal(denyCfg.structuredContent.error.code, 'NO_SCOPE');

    // all 模式铺开更多非黑名单方法
    f.setMcpCfg({ allowManage: true, scopes: ['read', 'message', 'manage'], toolMode: 'all' });
    const listAll = (await f.rpc('tools/list', {}, { sessionId: s })).json.result.tools.map((t) => t.name);
    assert.ok(listAll.length > listStd.length + 20);
    assert.ok(listAll.includes('dev_bots'));
    assert.ok(!listAll.includes('dev_bot_set') && !listAll.includes('qr_svg'));
  } finally { await f.close(); }
});

test('工具裁剪：enabledTools/disabledTools 过滤、拼错告警与防锁死保留', async () => {
  const f = await startFixture({ mcpCfg: { enabledTools: ['msg.send', 'typo-tool'], disabledTools: ['roost_verify'] } });
  try {
    const s = await f.openSession();
    const list = (await f.rpc('tools/list', {}, { sessionId: s })).json.result.tools.map((t) => t.name);
    assert.ok(list.includes('msg_send'));
    assert.ok(!list.includes('group_mute'), 'enabledTools 生效时未列工具不应下发');
    assert.ok(list.includes('roost_verify'), '防锁死：即使 disabledTools 写了 roost_verify 也保留');
    assert.ok(list.includes('roost_rpc'));

    const v = await f.callTool('roost_verify', {}, { sessionId: s });
    const toolsCheck = v.structuredContent.checklist.find((c) => c.id === 'tools');
    assert.equal(toolsCheck.ok, 'warn');
    assert.ok(String(toolsCheck.fix).includes('typo-tool'));
  } finally { await f.close(); }
});

test('14 个默认剔除名单双重拦截：直接工具名与 roost_rpc 都不留旁路，DSH ext.* 不受影响', async () => {
  const f = await startFixture({ mcpCfg: { toolMode: 'all' } });
  try {
    assert.equal(MCP_EXCLUDED_METHODS.size, 14);
    const s = await f.openSession();
    const listed = (await f.rpc('tools/list', {}, { sessionId: s })).json.result.tools.map((t) => t.name);
    for (const excludedMethod of MCP_EXCLUDED_METHODS) {
      const viaRpc = await f.callTool('roost_rpc', { method: excludedMethod, params: { text: 'x', tools: [], commands: [] } }, { sessionId: s });
      assert.equal(viaRpc.isError, true, `roost_rpc 必须拦下 ${excludedMethod}`);
      assert.equal(viaRpc.structuredContent.error.code, 'EXCLUDED_METHOD', `${excludedMethod} 错误码应为 EXCLUDED_METHOD`);
    }
    for (const t of listed) {
      for (const prefix of ['dev_bot_set', 'dev_login_scan', 'qr_svg', 'ext_register']) assert.ok(!t.startsWith(prefix), `黑名单工具 ${t} 不应出现在列表`);
    }
    const direct = await f.callTool('ext_register', { tools: [] }, { sessionId: s });
    assert.equal(direct.isError, true);
  } finally { await f.close(); }
});

test('搜索 / 描述 / 参数别名调用 / 批量部分失败隔离 / roost_rpc 兜底非铺出方法', async () => {
  const f = await startFixture();
  try {
    const s = await f.openSession();
    const search = await f.callTool('roost_tools_search', { query: '禁言' }, { sessionId: s });
    assert.ok(search.structuredContent.results.some((r) => r.method === 'group.mute' || r.method === 'group.ban_all'));

    const desc = await f.callTool('roost_describe', { names: ['group.mute', 'roost_events_wait'] }, { sessionId: s });
    const gm = desc.structuredContent.items[0];
    assert.equal(gm.method, 'group.mute');
    assert.ok(gm.parameters.properties.groupOpenid && gm.parameters.properties.memberOpenids);
    assert.ok(gm.parameters.required.includes('groupOpenid'));

    // roost_rpc 调 standard 未直接铺出的冷门方法 commands.list
    const viaRpc = await f.callTool('roost_rpc', { method: 'commands.list', params: {} }, { sessionId: s });
    assert.equal(viaRpc.isError, false);
    assert.equal(viaRpc.structuredContent.ok, true);

    const batch = await f.callTool('roost_batch', {
      calls: [
        { name: 'system.ping', params: {} },
        { name: 'msg.get', params: {} }, // 缺 msgId 必失败
        { name: 'plugin.list', params: {} },
      ],
    }, { sessionId: s });
    assert.equal(batch.structuredContent.total, 3);
    assert.equal(batch.structuredContent.okCount, 2);
    assert.equal(batch.structuredContent.failCount, 1);
  } finally { await f.close(); }
});

test('确认双轨：高危未确认拒绝并给预览（不自动降级）；confirm:true 放行；普通 msg.send 不弹确认', async () => {
  const f = await startFixture();
  try {
    const s = await f.openSession('2025-11-25', {});
    const p1 = await f.callTool('plugin_data_clear', { id: 'p1' }, { sessionId: s });
    assert.equal(p1.isError, true);
    assert.equal(p1.structuredContent.error.code, 'CONFIRM_REQUIRED');
    assert.ok(p1.structuredContent.preview.summary);
    assert.deepEqual(f.calls.clearData, [], '未确认绝不能执行 clearData');

    const p2 = await f.callTool('plugin_data_clear', { id: 'p1', confirm: true }, { sessionId: s });
    assert.equal(p2.isError, false);
    assert.deepEqual(f.calls.clearData, ['p1']);

    // 普通发消息不需要 confirm
    const m = await f.callTool('msg_send', { kind: 'group', chatId: 'g1', content: '普通回复不弹窗' }, { sessionId: s });
    assert.equal(m.isError, false);
  } finally { await f.close(); }
});

test('2026 MRTR：HMAC 签名确认、一次性防重放、参数篡改拒绝、decline 拒绝', async () => {
  const f = await startFixture();
  try {
    const mh = { 'Mcp-Protocol-Version': '2026-07-28' };
    const meta = { 'io.modelcontextprotocol/client-capabilities': { elicitation: {} } };
    const callModern = async (params, id) => {
      const r = await f.rawPost({ jsonrpc: '2.0', id, method: 'tools/call', params: { ...params, _meta: meta } }, mh);
      return r.json.result;
    };

    const c1 = await callModern({ name: 'plugin_data_clear', arguments: { id: 'p1' } }, 101);
    assert.equal(c1.resultType, 'input_required');
    const req = c1.inputRequests.confirm.params;
    assert.equal(req.requestedSchema.properties.approved.type, 'boolean');
    assert.deepEqual(req.requestedSchema.required, [], 'boolean 不放进 required');
    assert.equal(typeof c1.requestState, 'string');
    assert.equal(f.calls.clearData.length, 0, '挑战阶段未执行');

    // 参数篡改拒绝
    const tampered = await callModern({ name: 'plugin_data_clear', arguments: { id: 'p2-other' }, requestState: c1.requestState, inputResponses: { confirm: { action: 'accept' } } }, 102);
    assert.equal(tampered.isError, true);
    assert.equal(tampered.structuredContent.error.code, 'CONFIRM_PARAMS_CHANGED');
    assert.equal(f.calls.clearData.length, 0);

    // 伪造签名拒绝
    const forged = c1.requestState.slice(0, -4) + 'abcd';
    const forgedRes = await callModern({ name: 'plugin_data_clear', arguments: { id: 'p1' }, requestState: forged, inputResponses: { confirm: { action: 'accept' } } }, 103);
    assert.equal(forgedRes.isError, true);
    assert.equal(f.calls.clearData.length, 0);

    // 正确接受 → 执行一次；再重放同一 requestState → 拒绝
    const ok = await callModern({ name: 'plugin_data_clear', arguments: { id: 'p1' }, requestState: c1.requestState, inputResponses: { confirm: { action: 'accept' } } }, 104);
    assert.equal(ok.isError, false, JSON.stringify(ok));
    assert.deepEqual(f.calls.clearData, ['p1']);

    const replay = await callModern({ name: 'plugin_data_clear', arguments: { id: 'p1' }, requestState: c1.requestState, inputResponses: { confirm: { action: 'accept' } } }, 105);
    assert.equal(replay.isError, true);
    assert.equal(replay.structuredContent.error.code, 'CONFIRM_REPLAYED');
    assert.deepEqual(f.calls.clearData, ['p1'], '重放不得再次执行');

    // decline → 不执行
    const c2 = await callModern({ name: 'plugin_data_clear', arguments: { id: 'p9' } }, 106);
    const dec = await callModern({ name: 'plugin_data_clear', arguments: { id: 'p9' }, requestState: c2.requestState, inputResponses: { confirm: { action: 'decline' } } }, 107);
    assert.equal(dec.isError, true);
    assert.equal(dec.structuredContent.error.code, 'USER_DECLINED');
    assert.equal(f.calls.clearData.length, 1);
  } finally { await f.close(); }
});

test('async:true + roost_job 后台任务与 JobManager 取消/超时边界', async () => {
  const f = await startFixture();
  try {
    const s = await f.openSession();
    const started = await f.callTool('roost_rpc', { method: 'system.ping', params: {}, async: true }, { sessionId: s });
    assert.equal(started.isError, false);
    const jobId = started.structuredContent.jobId;
    assert.ok(jobId);
    const done = await f.callTool('roost_job', { jobId, waitMs: 2000 }, { sessionId: s });
    assert.equal(done.structuredContent.status, 'complete');
    assert.ok(done.structuredContent.result.pong);

    const jm = new JobManager();
    try {
      const slow = jm.start('slow', async (job) => { await new Promise((r) => setTimeout(r, 1500)); return job.cancelled ? 'cancelled' : 'finished'; });
      const c = await jm.wait(slow.jobId, 0, true);
      assert.equal(c.status, 'cancelled');
      const again = await jm.wait(slow.jobId, 100, false);
      assert.equal(again.status, 'cancelled');
      const missing = await jm.wait('no-job');
      assert.equal(missing.ok, false);
    } finally { jm.stop(); }
  } finally { await f.close(); }
});

test('roost_events_wait 长轮询：新事件即时唤醒、游标推进、chatIds 过滤、gap 显式上报', async () => {
  const f = await startFixture();
  try {
    const s = await f.openSession();
    f.bridge.push('message', { chat: { kind: 'group', chatId: 'old-g' }, msgId: 'm0', content: '老消息' });

    // 后台发起等待新事件，150ms 后推入目标消息
    const pending = f.callTool('roost_events_wait', { timeoutMs: 4000, limit: 5 }, { sessionId: s });
    await new Promise((r) => setTimeout(r, 120));
    f.bridge.push('message', { chat: { kind: 'group', chatId: 'g-live' }, msgId: 'm1', content: '来了' });
    const w = await pending;
    assert.equal(w.structuredContent.timeout, false);
    assert.equal(w.structuredContent.events.length, 1);
    assert.equal(w.structuredContent.events[0].data.msgId, 'm1');
    const nextCursor = w.structuredContent.nextCursor;
    assert.ok(nextCursor > 0);

    // 过滤掉不感兴趣的会话，短超时返回 timeout:true 且不丢游标
    const fOut = await f.callTool('roost_events_wait', { since: nextCursor, timeoutMs: 300, chatIds: ['only-this'] }, { sessionId: s });
    assert.equal(fOut.structuredContent.count, 0);
    assert.equal(fOut.structuredContent.timeout, true);

    // gap：传入远早于缓冲的 since
    f.bridge.buffer = [];
    f.bridge.seq = 50;
    f.bridge.buffer.push({ seq: 50, event: 'message', data: { chat: { chatId: 'g', kind: 'group' } }, at: Date.now() });
    const g = await f.callTool('roost_events_wait', { since: 10, timeoutMs: 100 }, { sessionId: s });
    assert.ok(g.structuredContent.gap, '缓冲过期必须显式返回 gap 信息');
    assert.equal(g.structuredContent.nextCursor, 50, 'gap 后游标推进到最新，避免重复卡 gap');
  } finally { await f.close(); }
});

test('Resources / 模板 / Prompts / Completions / Logging / tools_list_changed 通知与 GET SSE', async () => {
  const f = await startFixture();
  try {
    const s = await f.openSession('2025-11-25', {});
    f.bridge.push('message', { chat: { kind: 'group', chatId: 'g-res' }, msgId: 'm-r', content: '上下文' });

    const rl = (await f.rpc('resources/list', {}, { sessionId: s })).json.result.resources;
    assert.ok(rl.length >= 5);
    const rtpl = (await f.rpc('resources/templates/list', {}, { sessionId: s })).json.result.resourceTemplates;
    assert.equal(rtpl.length, 2);
    const read = await f.rpc('resources/read', { uri: 'roost://messages/recent' }, { sessionId: s });
    assert.ok(read.json.result.contents[0].text.includes('g-res'));
    const readStatus = await f.rpc('resources/read', { uri: 'roost://status' }, { sessionId: s });
    assert.ok(readStatus.json.result.contents[0].text.includes('测试鸟'));
    const readBad = await f.rpc('resources/read', { uri: 'roost://nope' }, { sessionId: s });
    assert.equal(readBad.json.error.code, -32602);
    await f.rpc('resources/subscribe', { uri: 'roost://messages/recent' }, { sessionId: s });

    const pl = (await f.rpc('prompts/list', {}, { sessionId: s })).json.result.prompts.map((p) => p.name);
    for (const p of ['roost_reply_context', 'roost_diagnose', 'roost_setup']) assert.ok(pl.includes(p));
    const pg = (await f.rpc('prompts/get', { name: 'roost_reply_context', arguments: { chatId: 'g-res' } }, { sessionId: s })).json.result;
    assert.ok(pg.messages[0].content.text.includes('msg_reply'));

    const comp = (await f.rpc('completion/complete', { ref: { type: 'ref/prompt', name: 'roost_reply_context' }, argument: { name: 'chatId', value: 'g-' } }, { sessionId: s })).json.result;
    assert.ok(comp.completion.values.includes('g-res'));

    // GET SSE 流收取通知（logging 与 resources/updated / tools/list_changed）
    const got = await new Promise((resolve) => {
      const chunks = [];
      const req = http.get({
        host: '127.0.0.1', port: Number(new URL(f.base).port), path: '/mcp',
        headers: { Authorization: `Bearer ${TOKEN}`, Accept: 'text/event-stream', 'Mcp-Session-Id': s },
      }, (res) => {
        res.on('data', (c) => {
          chunks.push(String(c));
          const all = chunks.join('');
          if (all.includes('notifications/message') && all.includes('roost.mcp')) {
            clearTimeout(timer);
            req.destroy();
            resolve(all);
          }
        });
      });
      req.on('error', () => {});
      const timer = setTimeout(() => { req.destroy(); resolve(chunks.join('')); }, 2500);
      setTimeout(async () => {
        await f.rpc('logging/setLevel', { level: 'info' }, { sessionId: s });
        await f.callTool('system_ping', {}, { sessionId: s });
      }, 150);
    });
    assert.ok(got.includes('notifications/message'), '开启 logging info 后应通过 GET SSE 收到审计日志通知');
  } finally { await f.close(); }
});

test('结果封装：图片 base64 走 image 块不进文本、超长结果截断且 structuredContent 为合法对象', () => {
  const img = toToolResult({ dataBase64: 'aGVsbG8=', contentType: 'image/png', size: 5 });
  assert.ok(img.content.some((c) => c.type === 'image' && c.mimeType === 'image/png'));
  assert.ok(!img.content[0].text.includes('aGVsbG8='), '图片 base64 不该塞进文本块');
  assert.equal(typeof img.structuredContent, 'object');

  const big = toToolResult({ items: ['x'.repeat(65000)] });
  assert.equal(big.structuredContent.truncated, true);
  assert.ok(big.content[0].text.length < 60000);

  const arr = toToolResult([1, 2, 3]);
  assert.ok(Array.isArray(arr.structuredContent.value));
});
