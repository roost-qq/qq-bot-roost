import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { createMethods } from '../src/host/methods.js';
import { registerPluginDev } from '../src/host/plugin-dev.js';
import { confirmPolicyOf } from '../src/host/mcp/policy.js';
import { McpEndpoint } from '../src/host/mcp/server.js';

const TOKEN = 'test-mcp-plugin-dev-token-123456';
const H = {
  'Content-Type': 'application/json',
  Accept: 'application/json, text/event-stream',
  Authorization: `Bearer ${TOKEN}`,
};

function mkTemp() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'roost-mcp-devtest-'));
}

/** 轻量但真实的运行时夹具：registry 与插件 loader 行为对齐 ctx.registerTool / load / reload */
function makeRuntime(pluginsDir) {
  const tools = new Map();
  const registry = {
    getTool: (k) => tools.get(k) || null,
    listTools: ({ includeHidden = false } = {}) => [...tools.values()].filter((t) => includeHidden || !t.hidden),
    registerFor: (pluginId) => ({
      registerTool: (spec) => {
        if (!spec?.name || typeof spec.execute !== 'function') throw new Error('registerTool 需要 { name, execute }');
        tools.set(spec.name, { ...spec, handler: spec.execute, pluginId, ownerOnly: Boolean(spec.ownerOnly), admin: Boolean(spec.admin) });
      },
      menu: () => {},
      command: () => {},
    }),
    removePlugin: (pluginId) => {
      for (const [k, t] of tools) if (t.pluginId === pluginId) tools.delete(k);
    },
  };

  const loaded = new Map();
  const errors = new Map();
  const loadFromDisk = async (id) => {
    const dir = path.join(pluginsDir, id);
    const entry = path.join(dir, 'index.js');
    const mod = await import(`${pathToFileURL(entry).href}?t=${Date.now()}-${Math.random().toString(36).slice(2)}`);
    const meta = mod.default;
    if (!meta || typeof meta.setup !== 'function') throw new Error('插件必须默认导出 { id, setup }');
    if (meta.id !== id) throw new Error(`插件导出 id=${meta.id} 与目录 ${id} 不一致`);
    registry.removePlugin(id);
    const ctx = { registerTool: registry.registerFor(id).registerTool, menu: () => {}, command: () => {} };
    meta.setup(ctx);
    loaded.set(id, { id, meta });
    errors.delete(id);
    return true;
  };

  const plugins = {
    loaded,
    errors,
    state: {},
    async load(id) {
      try { return await loadFromDisk(id); } catch (e) { errors.set(id, e.message); return false; }
    },
    async reload(id) {
      loaded.delete(id);
      registry.removePlugin(id);
      return this.load(id);
    },
    async rescan() {
      const ids = await fsp.readdir(pluginsDir).catch(() => []);
      const added = [];
      for (const id of ids) {
        if (loaded.has(id)) continue;
        const ok = await this.load(id);
        if (ok) added.push(id);
      }
      return { added };
    },
    async setEnabled(id, en) {
      this.state[id] = en;
      if (en && !loaded.has(id)) return this.load(id);
      return true;
    },
    list() { return [...loaded.keys()].map((id) => ({ id })); },
  };

  let sentCalls = [];
  return {
    runtime: {
      id: 'main',
      name: '测试鸟',
      online: true,
      state: 'online',
      cfg: { id: 'main', plugins: { mode: 'all', list: [] } },
      registry,
      plugins,
      outbound: { send: async (o) => { sentCalls.push(o); return { id: 'out-1' }; } },
    },
    getSentCalls: () => sentCalls,
  };
}

/** 直接用 registerPluginDev 注册（显式传入临时目录，绝不碰真实 plugins/） */
function makeDevMethods(runtime, pluginsDir, dataDir) {
  const table = new Map();
  const def = (name, scope, desc, run) => table.set(name, { name, scope, desc, run });
  const err = {
    bad: (m) => Object.assign(new Error(m), { name: 'ParamError', code: 'BAD_PARAMS', http: 400 }),
    notFound: (m) => Object.assign(new Error(m), { name: 'HostError', code: 'NOT_FOUND', http: 404 }),
  };
  registerPluginDev(def, { R: runtime, err, log: () => {}, pluginsDir, dataDir });
  return {
    names: () => [...table.keys()],
    describe: () => [...table.values()].map(({ name, scope, desc }) => ({ name, scope, desc, parameters: { type: 'object', properties: {} } })),
    toolSignature: () => '',
    call: async (name, params) => table.get(name).run(params ?? {}, {}),
  };
}

test('plugin.dev.read / write：目录列举、读取、路径穿越与白名单后缀拦截', async (t) => {
  const tmp = mkTemp();
  const pluginsDir = path.join(tmp, 'plugins');
  const dataDir = path.join(tmp, 'data');
  fs.mkdirSync(path.join(pluginsDir, 'demo'), { recursive: true });
  fs.writeFileSync(path.join(pluginsDir, 'demo', 'index.js'), 'export default { id: "demo" };\n');
  fs.writeFileSync(path.join(pluginsDir, 'demo', 'secret.bin'), 'xx');
  t.after(() => fs.rmSync(tmp, { recursive: true, force: true }));

  const m = makeDevMethods({}, pluginsDir, dataDir);
  const list = await m.call('plugin.dev.read', { id: 'demo' });
  assert.equal(list.exists, true);
  assert.equal(list.hasIndex, true);
  assert.ok(list.files.some((f) => f.path === 'index.js'));

  const one = await m.call('plugin.dev.read', { id: 'demo', path: 'index.js' });
  assert.match(one.content, /demo/);
  await assert.rejects(() => m.call('plugin.dev.read', { id: 'demo', path: './index.js' }), /相对路径不合法/);

  await assert.rejects(() => m.call('plugin.dev.read', { id: 'demo', path: '../../package.json' }), /相对路径不合法/);
  await assert.rejects(() => m.call('plugin.dev.read', { id: 'demo', path: 'secret.bin' }), /不支持的文件后缀/);
  await assert.rejects(() => m.call('plugin.dev.read', { id: '../etc' }), /插件 id 不合法/);
});

test('plugin.dev.write 预检原子性：任一文件语法/JSON/id 错误整批不落盘；覆盖前自动备份', async (t) => {
  const tmp = mkTemp();
  const pluginsDir = path.join(tmp, 'plugins');
  const dataDir = path.join(tmp, 'data');
  fs.mkdirSync(path.join(pluginsDir, 'p1'), { recursive: true });
  fs.writeFileSync(path.join(pluginsDir, 'p1', 'index.js'), 'export default { id: "p1", v: 1 };\n');
  t.after(() => fs.rmSync(tmp, { recursive: true, force: true }));

  const m = makeDevMethods({}, pluginsDir, dataDir);

  // 第一个合法 + 第二个语法坏 → 整批拒绝，第一个也不能被改
  await assert.rejects(() => m.call('plugin.dev.write', {
    id: 'p1',
    files: {
      'lib/a.js': 'export const a = 1;',
      'index.js': 'export default { id: "p1", broken: ;;; };',
    },
    enable: false,
  }), /语法检查未通过/);
  assert.match(fs.readFileSync(path.join(pluginsDir, 'p1', 'index.js'), 'utf8'), /v: 1/);
  assert.equal(fs.existsSync(path.join(pluginsDir, 'p1', 'lib', 'a.js')), false, '预检失败必须整批零落盘');

  // id 与目录不一致拒绝
  await assert.rejects(() => m.call('plugin.dev.write', {
    id: 'p1', files: { 'index.js': 'export default { id: "other" };' }, enable: false,
  }), /不一致/);

  // 路径穿越与危险后缀拒绝
  for (const badRel of ['../evil.js', 'node_modules/x.js', 'evil.sh', 'sub/../../evil.js']) {
    await assert.rejects(() => m.call('plugin.dev.write', { id: 'p1', files: { [badRel]: 'hi' }, enable: false }), /不合法|不允许|不支持的文件后缀|越界/);
  }

  // 正常覆盖触发备份，且备份目录在插件目录之外
  const r = await m.call('plugin.dev.write', {
    id: 'p1', files: { 'index.js': 'export default { id: "p1", v: 2 };\n' }, enable: false,
  });
  assert.equal(r.ok, true);
  assert.equal(r.loaded, false);
  assert.ok(r.backupDir && r.backupDir.startsWith(dataDir), '备份必须放在插件目录外的数据目录');
  assert.match(fs.readFileSync(path.join(r.backupDir, 'index.js'), 'utf8'), /v: 1/);
});

test('远程 AI 写插件全链路：工具骨架热加载后 standard 模式直接平铺 tool_*，调用拿返回值且不自动发群', async (t) => {
  const tmp = mkTemp();
  const pluginsDir = path.join(tmp, 'plugins');
  const dataDir = path.join(tmp, 'data');
  fs.mkdirSync(pluginsDir, { recursive: true });
  t.after(() => fs.rmSync(tmp, { recursive: true, force: true }));

  const { runtime, getSentCalls } = makeRuntime(pluginsDir);
  const base = createMethods({ runtime, getState: () => ({ version: 'test' }), log: () => {} });
  const dev = makeDevMethods(runtime, pluginsDir, dataDir);
  const origCall = base.call;
  base.call = async (name, params, ctx) => {
    if (dev.names().includes(name)) return dev.call(name, params);
    return origCall(name, params, ctx);
  };
  const origNames = base.names;
  base.names = () => [...origNames(), ...dev.names()];
  const origDescribe = base.describe;
  base.describe = () => [...origDescribe(), ...dev.describe()];

  const mkMcpWith = (scopes, allowManage) => new McpEndpoint({
    bridge: { buffer: [], seq: 0 },
    methods: base,
    runtime,
    mcpCfg: () => ({ enabled: true, token: TOKEN, scopes, allowManage }),
    version: 'test',
  });

  const mcpAdmin = mkMcpWith(['read', 'message', 'manage'], true);
  const portAdmin = await mcpAdmin.start({ standalone: true, host: '127.0.0.1', candidatePorts: [0] });
  t.after(() => mcpAdmin.stop());
  const callAdmin = async (id, name, args) => (await (await fetch(`http://127.0.0.1:${portAdmin}/mcp`, {
    method: 'POST', headers: H,
    body: JSON.stringify({ jsonrpc: '2.0', id, method: 'tools/call', params: { name, arguments: args } }),
  })).json()).result;

  // 1) allowManage 关时不能写插件源码
  const mcpReadOnly = mkMcpWith(['read', 'message'], false);
  const portRO = await mcpReadOnly.start({ standalone: true, host: '127.0.0.1', candidatePorts: [0] });
  t.after(() => mcpReadOnly.stop());
  const callRO = async (id, name, args) => (await (await fetch(`http://127.0.0.1:${portRO}/mcp`, {
    method: 'POST', headers: H,
    body: JSON.stringify({ jsonrpc: '2.0', id, method: 'tools/call', params: { name, arguments: args } }),
  })).json()).result;

  const denied = await callRO(1, 'plugin_dev_write', { id: 'mcp-notes', template: 'tool', name: '备忘小助手' });
  assert.equal(denied.isError, true, 'manage 未开时 plugin_dev_write 必须拒绝');
  assert.equal(fs.existsSync(path.join(pluginsDir, 'mcp-notes')), false);

  // 2) allowManage 开了但未 confirm：默认触发确认保护 CONFIRM_REQUIRED
  const noConfirm = await callAdmin(2, 'plugin_dev_write', { id: 'mcp-notes', template: 'tool', name: '备忘小助手' });
  assert.equal(noConfirm.isError, true);
  assert.equal(noConfirm.structuredContent.error.code, 'CONFIRM_REQUIRED', 'plugin.dev.write 默认需确认');

  // 3) confirm:true 后写入模板并自动热加载
  const written = await callAdmin(3, 'plugin_dev_write', { id: 'mcp-notes', template: 'tool', name: '备忘小助手', toolName: 'mcp_notes_hello', confirm: true });
  assert.equal(written.isError, false, JSON.stringify(written));
  const info = written.structuredContent;
  assert.equal(info.loaded, true, `插件应已加载：${info.loadError || ''}`);
  assert.ok(info.tools.some((x) => x.name === 'mcp_notes_hello'));

  // 4) standard 模式下 tools/list 直接包含 tool_mcp_notes_hello（即使 allowManage:false 的 read+message 端也看得到）
  const tlRes = await (await fetch(`http://127.0.0.1:${portRO}/mcp`, {
    method: 'POST', headers: H,
    body: JSON.stringify({ jsonrpc: '2.0', id: 4, method: 'tools/list', params: {} }),
  })).json();
  const names = tlRes.result.tools.map((x) => x.name);
  assert.ok(names.includes('tool_mcp_notes_hello'), `standard 应直接平铺插件工具，实际前 20：${names.slice(0, 20)}`);
  assert.ok(!names.includes('plugin_dev_write'), 'read+message 端不列 manage 写工具');

  // 5) message scope（不开 allowManage）也能直接调用普通插件工具并拿到 execute 返回值；msg 上下文正确剥离
  const rCall = await callRO(5, 'tool_mcp_notes_hello', { text: '远程你好', msg: { chatId: 'g-ctx-1', userId: 'u-9', kind: 'group' } });
  assert.equal(rCall.isError, false, JSON.stringify(rCall));
  assert.equal(rCall.structuredContent.result.text, '收到：远程你好');
  assert.equal(rCall.structuredContent.result.contextChatId, 'g-ctx-1', 'msg.chatId 作为上下文传给工具 call.chatId');
  assert.equal(getSentCalls().length, 0, '工具 execute 返回值直接回模型，绝不自动往 QQ 会话发消息');

  // 6) 用 plugin.dev.write 修改工具实现并覆盖热重载，旧工具结果变成新结果
  const codeV2 = `export default {
  id: 'mcp-notes', name: '备忘小助手 v2',
  setup(ctx) { ctx.registerTool({ name: 'mcp_notes_hello', description: 'v2', parameters: { type: 'object', properties: {} }, async execute() { return { version: 2 }; } }); }
};
`;
  const upd = await callAdmin(6, 'plugin_dev_write', { id: 'mcp-notes', files: { 'index.js': codeV2 }, confirm: true });
  assert.equal(upd.structuredContent.loaded, true, JSON.stringify(upd.structuredContent));
  const after = await callRO(7, 'tool_mcp_notes_hello', {});
  assert.equal(after.structuredContent.result.version, 2, '覆盖写入后热重载生效，立即执行新代码');
  assert.ok(upd.structuredContent.backupDir, '覆盖已有插件生成了备份');
  assert.equal(getSentCalls().length, 0);
});

test('includeOutbound：默认只推入站，显式开启后 MCP 长轮询与连接过滤均可收到插件出站回复', async () => {
  // 1) 纯过滤器层：compileEventFilter + server.broadcast 的出站门禁
  const { compileEventFilter } = await import('../src/host/method-schemas.js');
  const defFilter = compileEventFilter({ chatIds: ['g1'] });
  assert.equal(defFilter.frameFilter({ type: 'event', event: 'message', data: { chat: { chatId: 'g1' } } }), true);
  assert.equal(defFilter.frameFilter({ type: 'event', event: 'outbound', data: { chatId: 'g1' } }), false);

  const outFilter = compileEventFilter({ includeOutbound: true });
  assert.equal(outFilter.includeOutbound, true);
  assert.equal(outFilter.frameFilter({ type: 'event', event: 'outbound', data: { chatId: 'g1' } }), true);

  // 2) MCP roost_events_wait：默认屏蔽 buffer 里的 outbound，includeOutbound:true 放行
  const frames = [
    { seq: 1, event: 'message', data: { chat: { chatId: 'g1' }, content: '用户命令' }, at: Date.now() },
    { seq: 2, event: 'outbound', data: { chatId: 'g1', content: '插件回复：签到成功', plugin: 'sign' }, at: Date.now() },
  ];
  const mkMcp = () => new McpEndpoint({
    bridge: { buffer: frames, seq: 2, onEventItem: () => () => {} },
    methods: { names: () => [], describe: () => [] },
    runtime: { id: 'main' },
    mcpCfg: () => ({ enabled: true, token: TOKEN, scopes: ['read', 'message'] }),
  });

  const a = mkMcp();
  await a.start({ standalone: true, host: '127.0.0.1', candidatePorts: [0] });
  const resA = await (await fetch(`http://127.0.0.1:${a.httpPort}/mcp`, {
    method: 'POST', headers: H,
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'roost_events_wait', arguments: { since: 0, timeoutMs: 0 } } }),
  })).json();
  const evA = resA.result.structuredContent.events;
  assert.equal(evA.length, 1, '默认不返回 outbound');
  assert.equal(evA[0].event, 'message');
  await a.stop();

  const b = mkMcp();
  await b.start({ standalone: true, host: '127.0.0.1', candidatePorts: [0] });
  const resB = await (await fetch(`http://127.0.0.1:${b.httpPort}/mcp`, {
    method: 'POST', headers: H,
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'roost_events_wait', arguments: { since: 0, timeoutMs: 0, includeOutbound: true } } }),
  })).json();
  const evB = resB.result.structuredContent.events;
  assert.equal(evB.length, 2, 'includeOutbound:true 返回入站和出站');
  assert.equal(evB[1].event, 'outbound');
  assert.equal(evB[1].data.content, '插件回复：签到成功');
  assert.equal(evB[1].data.plugin, 'sign');
  await b.stop();
});

test('确认策略：plugin.dev.write 属于需确认高危操作，普通 plugin.enable 不需确认', () => {
  assert.equal(confirmPolicyOf('plugin.dev.write', { id: 'x' }).level, 'confirm');
  assert.equal(confirmPolicyOf('plugin.enable', { id: 'x' }).level, 'none');
});

test('SSE 实时推送按连接隔离：未订阅连接收不到 outbound，订阅连接实时收到', async (t) => {
  const { createHostServer } = await import('../src/host/server.js');
  const http = await import('node:http');
  const tmpPort = await new Promise((resolve) => {
    const s = http.createServer();
    s.listen(0, '127.0.0.1', () => { const p = s.address().port; s.close(() => resolve(p)); });
  });

  const server = createHostServer({
    host: '127.0.0.1',
    port: tmpPort,
    token: TOKEN,
    ws: null,
    attach: () => ({ welcome: { seq: 0 }, frames: [] }),
    onRpc: async () => ({ ok: true, data: {} }),
    health: () => ({ state: 'running' }),
  });
  await server.start();
  t.after(() => server.stop());

  const openSse = async (qs) => {
    const ctrl = new AbortController();
    const res = await fetch(`http://127.0.0.1:${server.port}/events?access_token=${encodeURIComponent(TOKEN)}${qs}`, { signal: ctrl.signal });
    assert.equal(res.status, 200);
    const reader = res.body.getReader();
    const dec = new TextDecoder();
    const got = [];
    let buf = '';
    (async () => {
      try {
        while (true) {
          const { value, done } = await reader.read();
          if (done) break;
          buf += dec.decode(value, { stream: true });
          let idx;
          while ((idx = buf.indexOf('\n\n')) >= 0) {
            const chunk = buf.slice(0, idx);
            buf = buf.slice(idx + 2);
            const line = chunk.split('\n').find((l) => l.startsWith('data:'));
            if (line) { try { got.push(JSON.parse(line.slice(5))); } catch { /* ignore */ } }
          }
        }
      } catch { /* 主动关闭 */ }
    })();
    return { ctrl, got };
  };

  const c1 = await openSse('');
  const c2 = await openSse('&includeOutbound=1');
  await new Promise((r) => setTimeout(r, 80));
  server.broadcast({ type: 'event', seq: 1, event: 'message', data: { content: 'hi' }, at: Date.now() });
  server.broadcast({ type: 'event', seq: 2, event: 'outbound', data: { content: '机器人回复' }, at: Date.now() });
  await new Promise((r) => setTimeout(r, 80));
  c1.ctrl.abort();
  c2.ctrl.abort();

  assert.ok(c1.got.some((f) => f.event === 'message'), '默认连接能收普通入站事件');
  assert.equal(c1.got.some((f) => f.event === 'outbound'), false, '默认连接绝不收 outbound');
  assert.ok(c2.got.some((f) => f.event === 'outbound'), '订阅连接的 SSE 实时收到 outbound');
});

test('Outbound.send 真实记账链：onSent 单槽位、多观察者集合与事件账本三路互不干扰，退订生效', async () => {
  const { Outbound } = await import('../src/outbound.js');
  const api = new Proxy({}, { get: () => async () => ({ id: 'out-msg-1' }) });
  const ob = new Outbound({ api, cfg: {}, isOnline: () => true });
  const onSent = [];
  const multi = [];
  const ledgerRows = [];
  ob.onSent = (x) => onSent.push(x);
  const off = ob.addSentListener((x) => multi.push(x));
  ob.ledger = { append: (row) => { ledgerRows.push(row); return { id: 1 }; } };

  await ob.send({ kind: 'group', target: 'g9', payload: { content: '插件回复内容', msgId: 'u-msg-1' }, plugin: 'demo', traceId: 'tr-1' });
  assert.equal(onSent.length, 1);
  assert.equal(multi.length, 1);
  assert.equal(ledgerRows.length, 1);
  assert.equal(multi[0].replyTo, 'u-msg-1');
  assert.equal(multi[0].traceId, 'tr-1');
  assert.equal(multi[0].plugin, 'demo');
  assert.equal(ledgerRows[0].content, '插件回复内容');

  off();
  await ob.send({ kind: 'group', target: 'g9', payload: { content: '第二条' }, plugin: 'demo' });
  assert.equal(multi.length, 1, '退订后多观察者不再收到');
  assert.equal(onSent.length, 2, '原 onSent 槽位继续正常收到');
});
