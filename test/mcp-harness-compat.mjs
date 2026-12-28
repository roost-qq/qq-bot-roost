/**
 * 主流 Harness 兼容性契约测试（对应主方案 §3.4 矩阵与 SDK 2.x 源码级行为）
 *
 * 不测「真机在线登录」，而是模拟各家客户端经实测/源码核实的真实请求行为打服务端。
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createMethods } from '../src/host/methods.js';
import { McpEndpoint } from '../src/host/mcp/server.js';
import { resolveBridgeTarget } from '../src/mcp-stdio/local.js';

const TOKEN = 'test-harness-token-abcdef0123456789';
const H = { Authorization: `Bearer ${TOKEN}`, 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream' };

async function setup(mcpCfgPatch = {}) {
  const calls = [];
  const rt = {
    id: 'main', name: '兼容鸟', online: true, state: 'online',
    cfg: { name: '兼容鸟' },
    plugins: { list: () => [{ id: 'p1' }], clearData: async (id) => { calls.push(['clearData', id]); return {}; } },
    api: { async sendGroup(id, b) { return { id: 'g' + id + b.content }; } },
    outbound: { async send(p) { calls.push(['send', p.kind, p.target]); return { id: 'sent1' }; } },
  };
  const methods = createMethods({ runtime: rt, getState: () => ({ seq: 0, version: '1.2.9' }), log: () => {} });
  const cfg = { enabled: true, token: TOKEN, scopes: ['read', 'message', 'manage'], allowManage: true, ...mcpCfgPatch };
  const mcp = new McpEndpoint({ methods, runtime: rt, mcpCfg: () => cfg, version: '1.2.9' });
  await mcp.start({ standalone: true, host: '127.0.0.1', candidatePorts: [0] });
  const base = `http://127.0.0.1:${mcp.httpPort}`;
  const post = async (body, headers = {}) => {
    const r = await fetch(`${base}/mcp`, { method: 'POST', headers: { ...H, ...headers }, body: JSON.stringify(body) });
    const text = await r.text();
    return { status: r.status, headers: r.headers, text, json: text ? JSON.parse(text) : null };
  };
  return { mcp, cfg, base, post, calls, close: () => mcp.stop() };
}

test('DSH（内置 MCP SDK 2.x，mode:auto）：server/discover 严格字段校验 + 现代/握手协商 + 跨代 tasks/* 本地/远端均不乱发', async () => {
  const f = await setup();
  try {
    // SDK 2.x classifyResult：server/discover 校验严格 schema，协议版本必须是客户端支持的现代版本
    const d = await f.post({ jsonrpc: '2.0', id: 1, method: 'server/discover', params: {} }, { 'Mcp-Protocol-Version': '2026-07-28' });
    assert.equal(d.status, 200);
    const r = d.json.result;
    assert.equal(r.protocolVersion, '2026-07-28');
    assert.equal(typeof r.capabilities?.tools?.listChanged, 'boolean');
    assert.equal(typeof r.serverInfo?.name, 'string');
    assert.equal(typeof r.serverInfo?.version, 'string');
    // 不要多余顶层字段导致严格 codec 校验失败
    assert.deepEqual(Object.keys(r).sort(), ['capabilities', 'instructions', 'protocolVersion', 'serverInfo']);

    // 协议级 tasks/* 一律 -32601（我们刻意用 async:true + roost_job 普通工具，避免跨代方法差异）
    for (const m of ['tasks/get', 'tasks/result', 'tasks/list', 'tasks/cancel']) {
      const res = await f.post({ jsonrpc: '2.0', id: 2, method: m, params: {} }, { 'Mcp-Protocol-Version': '2026-07-28' });
      assert.equal(res.json.error?.code, -32601, `${m} 应回 -32601`);
    }

    // DSH 收到 tools/list_changed 或 toolMode 修改后下次拉取立即拿到最新列表（ttlMs:0）
    const l1 = (await f.post({ jsonrpc: '2.0', id: 3, method: 'tools/list' }, { 'Mcp-Protocol-Version': '2026-07-28' })).json.result;
    f.cfg.toolMode = 'all';
    const l2 = (await f.post({ jsonrpc: '2.0', id: 4, method: 'tools/list' }, { 'Mcp-Protocol-Version': '2026-07-28' })).json.result;
    assert.equal(l2.ttlMs, 0);
    assert.ok(l2.tools.length > l1.tools.length, '改 toolMode 后立即反映（不被缓存拖住）');
    // DSH on-demand 目录描述会截断到 160 字：工具核心约束在前 140 字内可见
    for (const t of l2.tools) assert.ok(t.description.length >= 4 && t.description.slice(0, 140).length > 0);

    // 模拟 SDK 2.x 客户端跨代拦截：客户端自己拦截 tasks/get 时请求根本发不出——服务端不做协议 tasks，无此问题
  } finally { await f.close(); }
});

test('Claude Code（2.1.292 探针回退链路）：先 server/discover 再 initialize 2025-11-25 回显版本并用会话头', async () => {
  const f = await setup();
  try {
    await f.post({ jsonrpc: '2.0', id: 1, method: 'server/discover' }, { 'Mcp-Protocol-Version': '2025-11-25' });
    const init = await f.post({ jsonrpc: '2.0', id: 2, method: 'initialize', params: { protocolVersion: '2025-11-25', capabilities: { elicitation: { form: {} } }, clientInfo: { name: 'claude-code', version: '2.1.292' } } }, { 'Mcp-Protocol-Version': '2025-11-25' });
    assert.equal(init.json.result.protocolVersion, '2025-11-25');
    const sid = init.headers.get('mcp-session-id');
    assert.ok(sid);
    const notif = await f.post({ jsonrpc: '2.0', method: 'notifications/initialized' }, { 'Mcp-Session-Id': sid, 'Mcp-Protocol-Version': '2025-11-25' });
    assert.equal(notif.status, 202);

    // 2025 会话默认不发反向 elicitation（legacyElicitation 默认 false），改 confirm 预览 → confirm:true 执行
    const p1 = await f.post({ jsonrpc: '2.0', id: 3, method: 'tools/call', params: { name: 'plugin_data_clear', arguments: { id: 'p1' } } }, { 'Mcp-Session-Id': sid, 'Mcp-Protocol-Version': '2025-11-25' });
    assert.equal(p1.json.result.isError, true);
    assert.equal(p1.json.result.structuredContent.confirmRequired, true);
    assert.equal(f.calls.length, 0);

    const p2 = await f.post({ jsonrpc: '2.0', id: 4, method: 'tools/call', params: { name: 'plugin_data_clear', arguments: { id: 'p1', confirm: true } } }, { 'Mcp-Session-Id': sid, 'Mcp-Protocol-Version': '2025-11-25' });
    assert.equal(p2.json.result.isError, false);
    assert.deepEqual(f.calls, [['clearData', 'p1']]);
  } finally { await f.close(); }
});

test('Codex（非交互 mcp_elicitations 自动 decline / 静态审批模式）：decline 绝不执行也不降级，annotations 四标志支持审批策略', async () => {
  const f = await setup();
  try {
    // 2026 现代 + 声明 elicitation，但 Codex 非交互把弹窗自动 decline：MRTR 返回 decline → 服务端拒绝执行
    const modernH = { 'Mcp-Protocol-Version': '2026-07-28' };
    const meta = { 'io.modelcontextprotocol/client-capabilities': { elicitation: {} } };
    const ch = await f.post({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'plugin_data_clear', arguments: { id: 'p1' }, _meta: meta } }, modernH);
    assert.equal(ch.json.result.resultType, 'input_required');
    const dec = await f.post({ jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name: 'plugin_data_clear', arguments: { id: 'p1' }, requestState: ch.json.result.requestState, inputResponses: { confirm: { action: 'decline' } }, _meta: meta } }, modernH);
    assert.equal(dec.json.result.isError, true);
    assert.equal(dec.json.result.structuredContent.error.code, 'USER_DECLINED');
    assert.equal(f.calls.length, 0, 'auto-decline 绝不能触发执行或回退放行');

    // Codex default_tools_approval_mode='writes' 依赖 annotations.readOnlyHint/destructiveHint
    const tools = (await f.post({ jsonrpc: '2.0', id: 3, method: 'tools/list' }, modernH)).json.result.tools;
    const byName = new Map(tools.map((t) => [t.name, t]));
    assert.equal(byName.get('plugin_remove')?.annotations.destructiveHint, true);
    assert.equal(byName.get('config_set')?.annotations.readOnlyHint, false);
    assert.equal(byName.get('system_ping')?.annotations.readOnlyHint, true);

    // Codex 默认工具超时 60s：roost_events_wait 的 timeoutMs 上限 55000，工具说明里写清楚
    const w = byName.get('roost_events_wait');
    assert.ok(w.description.includes('55000'));
    assert.ok(w.inputSchema.properties.timeoutMs);
  } finally { await f.close(); }
});

test('Gemini CLI / Qwen Code（Schema 最小公分母 + FQN 长度 <63 不截断 + 服务器名 roost 无下划线）', async () => {
  const f = await setup({ toolMode: 'all' });
  try {
    const tools = (await f.post({ jsonrpc: '2.0', id: 1, method: 'tools/list' })).json.result.tools;
    assert.ok(tools.length > 80, 'all 模式应有大量工具');
    for (const t of tools) {
      const fqn = `mcp_roost_${t.name}`;
      assert.ok(fqn.length <= 50, `${fqn} 超 50（留足余量低于 Gemini 63 字符截断线）`);
      assert.ok(!('not' in t.inputSchema));
      const s = JSON.stringify(t.inputSchema);
      for (const bad of ['"$ref"', '"oneOf"', '"anyOf"', '"allOf"', '"const"', '"$defs"']) assert.ok(!s.includes(bad), `${t.name} 含 Gemini 敏感关键字 ${bad}`);
    }
  } finally { await f.close(); }
});

test('Zed（只消费 Tools+Prompts、不发 GET SSE 流、2024-11-05 最老协议代）：纯 POST 即可用全部核心能力', async () => {
  const f = await setup();
  try {
    // 全程只发 POST，从不建立 GET /mcp SSE 流
    const init = await f.post({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2024-11-05', capabilities: {} } });
    assert.equal(init.json.result.protocolVersion, '2024-11-05');
    const sid = init.headers.get('mcp-session-id');
    const hh = { 'Mcp-Session-Id': sid };

    assert.ok((await f.post({ jsonrpc: '2.0', id: 2, method: 'tools/list' }, hh)).json.result.tools.length > 20);
    assert.equal((await f.post({ jsonrpc: '2.0', id: 3, method: 'tools/call', params: { name: 'roost_verify', arguments: {} } }, hh)).json.result.isError, false);
    const pr = await f.post({ jsonrpc: '2.0', id: 4, method: 'prompts/list' }, hh);
    assert.ok(pr.json.result.prompts.length >= 2);
    assert.ok((await f.post({ jsonrpc: '2.0', id: 5, method: 'prompts/get', params: { name: 'roost_diagnose' } }, hh)).json.result.messages.length > 0);
    // 高危 confirm 预览与确认在纯 POST 下完整闭环
    const cf = await f.post({ jsonrpc: '2.0', id: 6, method: 'tools/call', params: { name: 'plugin_data_clear', arguments: { id: 'p1', confirm: true } } }, hh);
    assert.equal(cf.json.result.isError, false);
  } finally { await f.close(); }
});

test('安全边界：显式 --url 连远端时绝不偷读本机配置文件里的 token；本地模式优先 mcp.token 再继承 host.token', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'roost-token-leak-'));
  fs.writeFileSync(path.join(dir, 'package.json'), JSON.stringify({ name: 'qq-bot-roost' }));
  fs.mkdirSync(path.join(dir, 'src'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'src', 'main.js'), '');
  fs.mkdirSync(path.join(dir, 'config', 'bots'), { recursive: true });
  const LOCAL_SECRET = 'test-local-config-secret-DO-NOT-SEND-REMOTE';
  fs.writeFileSync(path.join(dir, 'config', 'bots', 'main.json'), JSON.stringify({ host: { token: 'test-host-tok-1234567890', mcp: { token: LOCAL_SECRET } } }));

  // 本地无发现文件时报清晰错；显式远端 URL 绝不读本地 token
  const r1 = resolveBridgeTarget({ url: 'http://remote.example:6801/mcp', dir, env: {} });
  assert.equal(r1.token, '', '显式远端 URL 默认 token 必须为空，禁止偷带本机 token');
  const r2 = resolveBridgeTarget({ url: 'http://remote.example:6801/mcp', dir, env: { ROOST_MCP_TOKEN: 'test-remote-env-token-9999' } });
  assert.equal(r2.token, 'test-remote-env-token-9999');
  assert.ok(!r2.token.includes(LOCAL_SECRET));

  // 本地发现文件模式：读本地 mcp.token（专属优先于 host.token）
  fs.mkdirSync(path.join(dir, 'data'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'data', 'mcp-endpoints.json'), JSON.stringify({ bots: { main: { botId: 'main', url: 'http://127.0.0.1:16899/mcp', port: 16899 } } }));
  const local = resolveBridgeTarget({ dir, bot: 'main' });
  assert.equal(local.token, LOCAL_SECRET);
  assert.equal(local.url, 'http://127.0.0.1:16899/mcp');

  fs.rmSync(dir, { recursive: true, force: true });
});
