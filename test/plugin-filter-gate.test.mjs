/**
 * 插件过滤器 · 框架仓批 2 集成测试（U55）
 * =======================================
 * 覆盖：中间件门 / 命令门 / 监听器门 / 豁免 / 失效安全(fail-closed) / 每消息缓存 /
 * 热更新 / 配置落盘白名单 / API（GET·PUT·DELETE·check）/ 重置。
 *
 * 跑法：node --test test/plugin-filter-gate.test.mjs
 */
import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import net from 'node:net';

const HOME = fs.mkdtempSync(path.join(os.tmpdir(), 'roost-pf-'));
process.env.ROOST_HOME = HOME;

const { Pipeline } = await import('../src/pipeline.js');
const { BotRuntime, pluginGateOf } = await import('../src/bot.js');
const { SessionManager } = await import('../src/session.js');
const { BOT_DEFAULTS, saveBotConfig, loadBotConfig, createBotConfig } = await import('../src/config.js');
const { resetBotKeeping } = await import('../src/config-reset.js');
const { botPaths } = await import('../src/paths.js');
const { startWebServer } = await import('../src/web/server.js');
const { recentLogs } = await import('../src/logger.js');

after(() => {
  fs.rmSync(HOME, { recursive: true, force: true, maxRetries: 8, retryDelay: 60 });
});

function makeCfg(overrides = {}) {
  const cfg = structuredClone(BOT_DEFAULTS);
  cfg.id = 't1';
  cfg.name = '测试鸟';
  cfg.appId = 'appid-test';
  cfg.appSecret = 'secret-test';
  cfg.owners = [];
  Object.assign(cfg, overrides);
  return cfg;
}

/** 最小可跑 dispatch 的运行期：真实 BotRuntime 实例 + 可控依赖。 */
function makeRuntime(cfg) {
  const rt = new BotRuntime({ cfg, globalCfg: {} });
  rt.cfg = cfg;
  rt.onebot = null;
  rt.host = null;
  rt.api = {
    sendGroup: async () => ({ id: 'x' }),
    sendC2C: async () => ({ id: 'x' }),
    getGroupInfo: async () => ({ group_name: '测试群' }),
  };
  const sent = [];
  rt.outbound = {
    send: async (o) => {
      sent.push(o);
      return { id: `sent-${sent.length}` };
    },
    ledger: null,
    delivery: null,
  };
  rt.session = new SessionManager({ stickyMs: 0, waitTimeoutMs: 1000 });
  rt.pipeline = new Pipeline();
  rt.plugins = {
    loaded: new Map(),
    list: () => [],
    noteRuntimeError() {},
    scan: async () => {},
  };
  rt.groups = {
    touch: async () => {},
    setOwner: async () => {},
    upsert: async () => {},
    list: async () => [],
  };
  rt.stats = { record() {} };
  rt.ledger = null;
  rt.reach = { noteC2cObserved: async () => {} };
  rt.roles = { effective: async () => 9999, levelIn: async () => 9999, set: async () => {} };
  rt.groupInfoGapMs = 0;
  return { rt, sent };
}

let msgSeq = 0;
async function dispatchMessage(rt, content, { groupId = 'g1', userId = 'u1' } = {}) {
  msgSeq += 1;
  await rt.dispatch('GROUP_AT_MESSAGE_CREATE', {
    id: `pf-msg-${msgSeq}`,
    content,
    group_openid: groupId,
    author: { member_openid: userId },
    timestamp: '1700000000000',
  });
}

function registerListener(rt, pluginId, event, handler) {
  rt.registry.addListener(pluginId, event, handler);
}

function registerCommand(rt, pluginId, name, meta, handler) {
  rt.registry.addCommand(pluginId, name, { desc: '', usage: `/${name}`, pattern: name, plugin: pluginId, ...meta }, handler);
}

/* ---------------- 迷你 HTTP 测试服务器 ---------------- */

function freePort() {
  return new Promise((resolve, reject) => {
    const probe = net.createServer();
    probe.once('error', reject);
    probe.listen(0, '127.0.0.1', () => {
      const p = probe.address().port;
      probe.close((e) => (e ? reject(e) : resolve(p)));
    });
  });
}

async function startServer({ runtimes, saveBotConfig: save, accessKey = 'test-panel-secret-abc123' }) {
  const port = await freePort();
  const svc = await startWebServer({
    globalCfg: {
      webui: {
        host: '127.0.0.1',
        port,
        accessKey,
        loginPassword: '',
        portTries: 1,
        openBrowser: false,
        trustProxy: false,
        trustProxyHops: 1,
      },
    },
    runtimes,
    saveBotConfig: save || (async () => {}),
    saveGlobalConfig: async () => {},
    onBotAdd: async () => {},
    onBotRemove: async () => {},
    onShutdown: async () => {},
    mock: true,
  });
  return {
    svc,
    base: `http://127.0.0.1:${port}`,
    async stop() {
      if (!svc) return;
      const p = new Promise((resolve) => {
        if (!svc.server.listening) return resolve();
        svc.server.once('close', resolve);
      });
      svc.close();
      await p;
      // 等 server.close 回调把模块级 activeWebServer 清掉，避免下一个用例拿到已关闭的实例
      await new Promise((r) => setTimeout(r, 20));
    },
  };
}

function api(base, key, pathname, { method = 'GET', body, headers = {} } = {}) {
  const h = { ...headers };
  if (key) h['X-Access-Key'] = key;
  if (body !== undefined || !['GET', 'HEAD'].includes(method)) h['Content-Type'] = 'application/json';
  return fetch(base + pathname, {
    method,
    headers: h,
    body: body === undefined ? undefined : JSON.stringify(body),
  });
}

const KEY = 'test-panel-secret-abc123';

/* ================================ 中间件门 ================================ */

test('门-中间件：过滤 false 跳过该插件中间件，后续插件与内置中间件照跑；不置 halted、不计 errors', async () => {
  const p = new Pipeline({ metrics: { bump: () => { throw new Error('不应记 metrics'); } } });
  const ran = [];
  p.use('p1-mw', async (ctx, next) => {
    ran.push('p1');
    await next();
  }, { pluginId: 'p1' });
  p.use('p2-mw', async (ctx, next) => {
    ran.push('p2');
    await next();
  }, { pluginId: 'p2' });
  p.use('builtin', async (ctx, next) => {
    ran.push('builtin');
    await next();
  });
  const gateCalls = [];
  const passed = await p.run({
    msg: { id: 'm1' },
    pluginGate: async (_msg, pid) => {
      gateCalls.push(pid);
      return pid !== 'p1';
    },
  });
  assert.equal(passed, true, '跳过插件中间件不等于拦截消息');
  assert.deepEqual(ran, ['p2', 'builtin'], '只跳过 p1，后续与内置照跑');
  assert.deepEqual(gateCalls, ['p1', 'p2'], '内置中间件没有 pluginId，永不检查');
});

test('门-中间件：true 时正常执行；内置中间件 pluginId=null 永不调用 gate', async () => {
  const p = new Pipeline();
  const ran = [];
  p.use('builtin-first', async (ctx, next) => {
    ran.push('builtin');
    await next();
  });
  p.use('p1-mw', async (ctx, next) => {
    ran.push('p1');
    await next();
  }, { pluginId: 'p1' });
  let calls = 0;
  const passed = await p.run({
    msg: { id: 'm2' },
    pluginGate: async () => {
      calls += 1;
      return true;
    },
  });
  assert.equal(passed, true);
  assert.deepEqual(ran, ['builtin', 'p1']);
  assert.equal(calls, 1, '只有 p1 被检查');
});

/* ================================ pluginGateOf ================================ */

test('插件门：空配置/空表达式立即放行，零求值零角色查询', async () => {
  let evalCount = 0;
  let rolesCalls = 0;
  const roles = { effective: async () => { rolesCalls += 1; return 9999; } };
  const msg = { kind: 'group', chatId: 'g1', groupId: 'g1', userId: 'u1', isCommand: false };
  for (const pluginFilters of [undefined, null, {}, { p1: {} }, { p1: { expression: '   ' } }]) {
    const cfg = { id: 'b', owners: [], pluginFilters };
    const gate = pluginGateOf(cfg, {
      cache: new Map(),
      roles,
      onEvaluate: () => { evalCount += 1; },
    });
    assert.equal(await gate(msg, 'p1'), true, `应放行：${JSON.stringify(pluginFilters)}`);
  }
  assert.equal(evalCount, 0, '无有效表达式不该求值');
  assert.equal(rolesCalls, 0, '无过滤不该查权限');
});

test('插件门：豁免空 pluginId / __core / ext:dsh / ext:* 永不被过滤', async () => {
  let evalCount = 0;
  const cfg = makeCfg({
    pluginFilters: {
      __core: { expression: "session.groupId === 'never'" },
      'ext:dsh': { expression: "session.groupId === 'never'" },
      'ext:some-ext': { expression: "session.groupId === 'never'" },
      '': { expression: "session.groupId === 'never'" },
      p1: { expression: "session.groupId === 'g1'" },
    },
  });
  const gate = pluginGateOf(cfg, { cache: new Map(), onEvaluate: () => { evalCount += 1; } });
  const msg = { kind: 'group', chatId: 'g1', groupId: 'g1', userId: 'u1' };
  assert.equal(await gate(msg, ''), true);
  assert.equal(await gate(msg, '__core'), true);
  assert.equal(await gate(msg, 'ext:dsh'), true);
  assert.equal(await gate(msg, 'ext:some-ext'), true);
  assert.equal(await gate(msg, 'p1'), true);
  assert.equal(evalCount, 1, '只有普通插件 p1 触发求值');
});

test('插件门：按表达式判定 + level 懒算并按消息缓存一次', async () => {
  let evalCount = 0;
  let rolesCalls = 0;
  const roles = {
    effective: async (scope, uid) => {
      rolesCalls += 1;
      return uid === 'boss' ? 0 : 3;
    },
  };
  const cfg = makeCfg({ pluginFilters: { p1: { expression: 'session.level <= 1' } } });
  const gate = pluginGateOf(cfg, { cache: new Map(), roles, onEvaluate: () => { evalCount += 1; } });
  const msg = { kind: 'group', chatId: 'g1', groupId: 'g1', userId: 'boss' };
  assert.equal(await gate(msg, 'p1'), true);
  assert.equal(await gate(msg, 'p1'), true);
  assert.equal(evalCount, 1, '同一消息同一插件只求值一次');
  assert.equal(rolesCalls, 1, 'level 只查一次');

  let eval2 = 0;
  const gate2 = pluginGateOf(cfg, { cache: new Map(), roles, onEvaluate: () => { eval2 += 1; } });
  assert.equal(await gate2({ ...msg, userId: 'guest' }, 'p1'), false, '等级 3 不满足 <=1');
  assert.equal(eval2, 1);

  // 表达式不引用 level 时，不应有角色 IO
  rolesCalls = 0;
  const cfg2 = makeCfg({ pluginFilters: { p1: { expression: "session.groupId === 'g1'" } } });
  const gate3 = pluginGateOf(cfg2, { cache: new Map(), roles });
  assert.equal(await gate3(msg, 'p1'), true);
  assert.equal(rolesCalls, 0, '未引用 level 不查 roles.effective');
});

test('插件门：非法表达式/未知字段/非字符串 fail-closed 且告警，清空后立即恢复', async () => {
  const cfg = makeCfg({
    pluginFilters: {
      badfield: { expression: "session.noSuchField === 'x'" },
      badexpr: { expression: 'session.groupId ===' },
      badtype: { expression: 123 },
    },
  });
  const gate = pluginGateOf(cfg, { cache: new Map() });
  const msg = { kind: 'group', chatId: 'g1', groupId: 'g1', userId: 'u1' };
  assert.equal(await gate(msg, 'badfield'), false, '未知字段必须 fail-closed');
  assert.equal(await gate(msg, 'badexpr'), false, '语法错误必须 fail-closed');
  assert.equal(await gate(msg, 'badtype'), false, '非字符串表达式必须 fail-closed');

  const warns = recentLogs(400).filter((e) => e.tag === 'plugin-gate' && e.level === 'warn');
  assert.ok(warns.some((e) => e.msg.includes('badfield') && /拒绝|fail-closed/.test(e.msg)), '应有告警日志');
  assert.ok(warns.some((e) => e.msg.includes('badexpr')), '语法错误应有告警');

  cfg.pluginFilters = {};
  assert.equal(await gate(msg, 'badfield'), true, '清空后立即恢复放行');
});

/* ================================ dispatch 三入口 ================================ */

test('门-命令：过滤 false 静默不执行、不回复；其它插件命令照常', async () => {
  const cfg = makeCfg({ pluginFilters: { p1: { expression: "session.groupId === 'other'" } } });
  const { rt, sent } = makeRuntime(cfg);
  let p1Called = false;
  let p2Called = false;
  registerCommand(rt, 'p1', 'secret', {}, async (msg) => {
    p1Called = true;
    msg.reply('不该出现');
  });
  registerCommand(rt, 'p2', 'open', {}, async (msg) => {
    p2Called = true;
    msg.reply('pong');
  });

  await dispatchMessage(rt, '/secret');
  assert.equal(p1Called, false, '被过滤的命令 handler 不执行');
  assert.equal(sent.length, 0, '静默：不回复、不提示没有权限/没有这个命令');

  await dispatchMessage(rt, '/open');
  assert.equal(p2Called, true, '其它插件命令照常执行');
  assert.equal(sent.length, 1);
  assert.match(sent[0].payload.content, /pong/);
});

test('门-命令：gate 在权限检查之前，被过滤命令不泄露「无权限」提示', async () => {
  const cfg = makeCfg({ pluginFilters: { p1: { expression: "session.groupId === 'other'" } } });
  const { rt, sent } = makeRuntime(cfg);
  let roleCalls = 0;
  rt.roles.effective = async () => { roleCalls += 1; return 9999; };
  let called = false;
  registerCommand(rt, 'p1', 'adminonly', { admin: true }, async () => { called = true; });

  await dispatchMessage(rt, '/adminonly');
  assert.equal(called, false);
  assert.equal(sent.length, 0, '若 gate 晚于权限检查，这里会回复「需要管理员权限」');
  assert.equal(roleCalls, 0, 'gate 先拒绝，连权限检查都不该跑');
});

test('门-命令：__core 与 ext:dsh 命令豁免过滤，普通插件同配置被过滤', async () => {
  const cfg = makeCfg({
    pluginFilters: {
      __core: { expression: "session.groupId === 'never'" },
      'ext:dsh': { expression: "session.groupId === 'never'" },
      p1: { expression: "session.groupId === 'never'" },
    },
  });
  const { rt } = makeRuntime(cfg);
  const called = [];
  registerCommand(rt, '__core', 'help', {}, async (msg) => { called.push('core'); msg.reply('help'); });
  registerCommand(rt, 'ext:dsh', 'hostcmd', {}, async (msg) => { called.push('ext'); msg.reply('ext'); });
  registerCommand(rt, 'p1', 'plain', {}, async (msg) => { called.push('p1'); msg.reply('p1'); });
  await dispatchMessage(rt, '/help');
  await dispatchMessage(rt, '/hostcmd');
  await dispatchMessage(rt, '/plain');
  assert.deepEqual(called, ['core', 'ext'], '内核与外接命令豁免，普通插件被过滤');
});

test('门-监听器：message 与具体事件名两类监听均跳过；其它插件照常且 claimedBy 不被污染', async () => {
  const cfg = makeCfg({
    pluginFilters: {
      p1: { expression: "session.groupId === 'other'" },
    },
  });
  const { rt } = makeRuntime(cfg);
  rt.plugins.loaded.set('p3', { meta: { seeClaimed: true } });
  const events = [];
  let p3SeenClaimedBy = null;
  registerListener(rt, 'p1', 'message', async (msg) => { events.push('p1:message'); return true; });
  registerListener(rt, 'p1', 'GROUP_AT_MESSAGE_CREATE', async () => { events.push('p1:event'); });
  registerListener(rt, 'p2', 'message', async (msg) => { events.push('p2:message'); msg.claim(); return true; });
  registerListener(rt, 'p3', 'GROUP_AT_MESSAGE_CREATE', async (msg) => {
    events.push('p3:event');
    p3SeenClaimedBy = msg.claimedBy;
  });

  await dispatchMessage(rt, 'hello');
  assert.equal(events.includes('p1:message'), false, 'message 监听应被跳过');
  assert.equal(events.includes('p1:event'), false, '具体事件名监听应被跳过');
  assert.deepEqual(events, ['p2:message', 'p3:event']);
  assert.equal(p3SeenClaimedBy, 'p2', 'claimedBy 应是真正执行的 p2，不被过滤插件污染');
});

test('门-缓存：同一消息命中中间件+命令只求值一次；中间件+监听也只求值一次；无配置零 IO', async () => {
  // 1) 中间件 + 命令
  {
    const cfg = makeCfg({ pluginFilters: { p1: { expression: 'session.level <= 3' } } });
    const { rt, sent } = makeRuntime(cfg);
    let roleCalls = 0;
    rt.roles.effective = async () => { roleCalls += 1; return 2; };
    let mwRuns = 0;
    let cmdRuns = 0;
    let seenLevel = null;
    rt.pipeline.use('mw1', async (ctx, next) => { mwRuns += 1; await next(); }, { pluginId: 'p1' });
    registerCommand(rt, 'p1', 'go', {}, async (msg) => { cmdRuns += 1; msg.reply('done'); });
    await dispatchMessage(rt, '/go');
    assert.equal(mwRuns, 1);
    assert.equal(cmdRuns, 1);
    assert.equal(roleCalls, 1, '中间件与命令共用同一条消息缓存，level 只查一次');
    assert.equal(sent.length, 1);
    seenLevel = roleCalls;
    assert.equal(seenLevel, 1);
  }

  // 2) 中间件 + 监听
  {
    const cfg = makeCfg({ pluginFilters: { p1: { expression: 'session.level <= 3' } } });
    const { rt } = makeRuntime(cfg);
    let roleCalls = 0;
    rt.roles.effective = async () => { roleCalls += 1; return 2; };
    let mwRuns = 0;
    let listenerRuns = 0;
    rt.pipeline.use('mw1', async (ctx, next) => { mwRuns += 1; await next(); }, { pluginId: 'p1' });
    registerListener(rt, 'p1', 'message', async () => { listenerRuns += 1; });
    await dispatchMessage(rt, 'hi');
    assert.equal(mwRuns, 1);
    assert.equal(listenerRuns, 1);
    assert.equal(roleCalls, 1, '同一消息多入口只查一次/只求值一次');
  }

  // 3) 无 pluginFilters：零 IO、零求值
  {
    const cfg = makeCfg({ pluginFilters: {} });
    const { rt } = makeRuntime(cfg);
    let roleCalls = 0;
    rt.roles.effective = async () => { roleCalls += 1; return 9999; };
    let mwRuns = 0;
    let listenerRuns = 0;
    rt.pipeline.use('mw1', async (ctx, next) => { mwRuns += 1; await next(); }, { pluginId: 'p1' });
    registerListener(rt, 'p1', 'message', async () => { listenerRuns += 1; });
    await dispatchMessage(rt, 'hi');
    assert.equal(mwRuns, 1);
    assert.equal(listenerRuns, 1);
    assert.equal(roleCalls, 0, '无配置时不构造/不求值，零 IO');
  }
});

test('门-缓存跨消息隔离：不同消息按各自群号重新判定，不串味', async () => {
  const cfg = makeCfg({ pluginFilters: { p1: { expression: "session.groupId === 'g1'" } } });
  const { rt } = makeRuntime(cfg);
  const seen = [];
  registerListener(rt, 'p1', 'message', async () => { seen.push('hit'); });
  await dispatchMessage(rt, 'a', { groupId: 'g1' });
  await dispatchMessage(rt, 'b', { groupId: 'g2' });
  await dispatchMessage(rt, 'c', { groupId: 'g1' });
  assert.equal(seen.length, 2, 'g1 两次命中，g2 被过滤');
});

test('门-失效安全（集成）：运行期非法配置插件不触发/命令不执行，其它插件不受影响，清空恢复', async () => {
  const cfg = makeCfg({
    pluginFilters: {
      p1: { expression: 'session.badUnknownField === 1' },
      p2: { expression: "session.groupId === 'g1'" },
    },
  });
  const { rt, sent } = makeRuntime(cfg);
  let p1Listener = 0;
  let p1Cmd = 0;
  let p2Listener = 0;
  rt.plugins.loaded.set('p2', { meta: {} });
  registerListener(rt, 'p1', 'message', async () => { p1Listener += 1; });
  registerCommand(rt, 'p1', 'p1cmd', {}, async (msg) => { p1Cmd += 1; msg.reply('p1'); });
  registerListener(rt, 'p2', 'message', async () => { p2Listener += 1; });

  await dispatchMessage(rt, '/p1cmd');
  await dispatchMessage(rt, 'hello');
  assert.equal(p1Cmd, 0, '非法配置：命令不执行');
  assert.equal(p1Listener, 0, '非法配置：监听不触发');
  assert.equal(p2Listener, 1, '其它插件不受影响');
  assert.equal(sent.length, 0);
  assert.ok(
    recentLogs(400).some((e) => e.tag === 'plugin-gate' && e.level === 'warn' && e.msg.includes('p1')),
    '告警日志可观测',
  );

  cfg.pluginFilters = { p2: cfg.pluginFilters.p2 };
  await dispatchMessage(rt, 'hello again');
  await dispatchMessage(rt, '/p1cmd');
  assert.equal(p1Listener, 1, '清空 p1 过滤器后恢复');
  assert.equal(p1Cmd, 1, '清空后命令恢复');
  assert.equal(sent.length, 1);
});

/* ================================ 配置与重置 ================================ */

test('配置：BOT_DEFAULTS 含 pluginFilters {}；saveBotConfig 白名单保留过滤器，面板保存/重读不丢', async () => {
  assert.deepEqual(BOT_DEFAULTS.pluginFilters, {}, '默认值必须是空对象');

  const id = 'pf-persist1';
  await createBotConfig(id, { appId: 'a1', appSecret: 's1' });
  const raw0 = JSON.parse(fs.readFileSync(botPaths(id).config, 'utf8'));
  assert.deepEqual(raw0.pluginFilters, {}, '空对象也要写盘（D3 推荐 A）');

  const cfg = await loadBotConfig(id);
  cfg.pluginFilters = { p1: { prompt: '只服务主群', expression: "session.groupId === 'g1'" } };
  await saveBotConfig(id, cfg);
  // 模拟面板再次保存其它配置（走同一白名单）
  cfg.name = '改过名字';
  await saveBotConfig(id, cfg);

  const disk = JSON.parse(fs.readFileSync(botPaths(id).config, 'utf8'));
  assert.equal(disk.name, '改过名字');
  assert.deepEqual(disk.pluginFilters, { p1: { prompt: '只服务主群', expression: "session.groupId === 'g1'" } });

  const reloaded = await loadBotConfig(id);
  assert.equal(reloaded.pluginFilters.p1.prompt, '只服务主群');
  assert.equal(reloaded.pluginFilters.p1.expression, "session.groupId === 'g1'");
});

test('配置：loadBotConfig 归一化非法项到 _pluginFilterErrors 且不回写文件', async () => {
  const id = 'pf-load1';
  await createBotConfig(id, { appId: 'a2', appSecret: 's2' });
  const p = botPaths(id).config;
  const disk = JSON.parse(fs.readFileSync(p, 'utf8'));
  disk.pluginFilters = {
    good: { prompt: 'ok', expression: '```js\nreturn session.groupId === \'g1\';\n```' },
    bad: { expression: 'session.unknownField === 1' },
    badShape: 'not-an-object',
  };
  fs.writeFileSync(p, JSON.stringify(disk, null, 2));

  const cfg = await loadBotConfig(id);
  assert.ok(cfg.pluginFilters.good, '合法项保留');
  assert.equal(cfg.pluginFilters.good.expression, "session.groupId === 'g1'");
  assert.equal(cfg.pluginFilters.bad, undefined, '非法表达式不进入内存 filters');
  assert.equal(cfg.pluginFilters.badShape, undefined);
  assert.ok(Array.isArray(cfg._pluginFilterErrors));
  assert.ok(cfg._pluginFilterErrors.some((e) => e.pluginId === 'bad' && e.code));
  assert.ok(cfg._pluginFilterErrors.some((e) => e.pluginId === 'badShape'));

  const still = JSON.parse(fs.readFileSync(p, 'utf8'));
  assert.equal(still.pluginFilters.bad.expression, 'session.unknownField === 1', '加载不回写文件');
  assert.equal(still._pluginFilterErrors, undefined);
});

test('重置：resetBotKeeping 后 pluginFilters 回到空对象且不共享默认引用', () => {
  const cur = {
    id: 'r1',
    appId: 'a',
    appSecret: 's',
    owners: ['o1'],
    pluginFilters: { p1: { expression: 'session.isOwner' } },
  };
  const next = resetBotKeeping(cur, 'r1');
  assert.deepEqual(next.pluginFilters, {});
  assert.deepEqual(BOT_DEFAULTS.pluginFilters, {}, '默认值不能被污染');
  next.pluginFilters.p1 = { expression: 'session.isOwner' };
  assert.deepEqual(BOT_DEFAULTS.pluginFilters, {}, '重置结果不能共享 BOT_DEFAULTS.pluginFilters 引用');
});

/* ================================ API ================================ */

test('API 过滤器：GET/PUT/DELETE/热更新/白名单落盘/400/401/404/id 校验', async (t) => {
  const id = 'pf-api1';
  await createBotConfig(id, { appId: 'a3', appSecret: 's3' });
  const cfg = await loadBotConfig(id);
  const { rt } = makeRuntime(cfg);
  rt.id = id;
  rt.cfg = cfg;
  const saves = [];
  const save = async (botId, c) => {
    saves.push({ botId, pluginFilters: structuredClone(c.pluginFilters) });
    await saveBotConfig(botId, c);
  };
  const srv = await startServer({ runtimes: [rt], saveBotConfig: save });
  t.after(async () => {
    await srv.stop();
  });

  // 无配置 GET
  let r = await api(srv.base, KEY, `/api/plugins/p1/filter`);
  assert.equal(r.status, 200);
  let j = await r.json();
  assert.deepEqual(j, { ok: true, filter: { prompt: '', expression: '', valid: true } });

  // PUT 合法（带包装/围栏，归一化后存）
  r = await api(srv.base, KEY, `/api/plugins/p1/filter`, {
    method: 'PUT',
    body: { prompt: '只服务 g1', expression: '```js\nreturn session.groupId === \'g1\';\n```' },
  });
  assert.equal(r.status, 200);
  j = await r.json();
  assert.equal(j.ok, true);
  assert.equal(j.filter.prompt, '只服务 g1');
  assert.equal(j.filter.expression, "session.groupId === 'g1'");
  assert.equal(j.filter.valid, true);
  assert.ok(j.filter.description && typeof j.filter.description === 'string');
  assert.equal(saves.length, 1);
  assert.equal(saves[0].botId, id);
  assert.equal(rt.cfg.pluginFilters.p1.expression, "session.groupId === 'g1'", '内存同步热更新');

  // GET 回读
  r = await api(srv.base, KEY, `/api/plugins/p1/filter`);
  j = await r.json();
  assert.equal(j.filter.prompt, '只服务 g1');
  assert.equal(j.filter.expression, "session.groupId === 'g1'");
  assert.equal(j.filter.valid, true);
  assert.ok(j.filter.description);

  // 模拟面板保存其它配置后重读磁盘，过滤器仍在
  rt.cfg.name = '面板保存过';
  await saveBotConfig(id, rt.cfg);
  const reloaded = await loadBotConfig(id);
  assert.equal(reloaded.pluginFilters.p1.expression, "session.groupId === 'g1'");
  assert.equal(reloaded.pluginFilters.p1.prompt, '只服务 g1');

  // PUT 非法表达式 → 400，不写盘、不改内存
  const savesBefore = saves.length;
  r = await api(srv.base, KEY, `/api/plugins/p1/filter`, {
    method: 'PUT',
    body: { prompt: '坏', expression: 'session.groupId ===' },
  });
  assert.equal(r.status, 400);
  j = await r.json();
  assert.equal(j.ok, false);
  assert.equal(j.error, 'syntax_error');
  assert.equal(typeof j.message, 'string');
  assert.equal(typeof j.pos, 'number');
  assert.equal(saves.length, savesBefore, '失败不写盘');
  assert.equal(rt.cfg.pluginFilters.p1.expression, "session.groupId === 'g1'", '失败不改内存');

  // 类型错误 400
  r = await api(srv.base, KEY, `/api/plugins/p1/filter`, { method: 'PUT', body: { expression: 1 } });
  assert.equal(r.status, 400);
  j = await r.json();
  assert.equal(j.error, 'bad_request');

  // isSafeId 拒绝 ..
  r = await api(srv.base, KEY, `/api/plugins/a..b/filter`, { method: 'PUT', body: { expression: 'session.isOwner' } });
  assert.equal(r.status, 400);
  j = await r.json();
  assert.equal(j.error, 'bad_request');

  // 401：无密钥
  r = await api(srv.base, '', `/api/plugins/p1/filter`);
  assert.equal(r.status, 401);

  // 404：未知子路径
  r = await api(srv.base, KEY, `/api/plugins/p1/filter/extra`);
  assert.equal(r.status, 404, '未知子路径应 404');

  // PUT 空表达式等价删除
  r = await api(srv.base, KEY, `/api/plugins/p1/filter`, {
    method: 'PUT',
    body: { prompt: '随便', expression: '   ' },
  });
  assert.equal(r.status, 200);
  j = await r.json();
  assert.equal(j.ok, true);
  assert.equal(j.removed, true);
  assert.deepEqual(j.filter, { prompt: '', expression: '', valid: true });
  assert.equal(rt.cfg.pluginFilters.p1, undefined, '空表达式删除内存键');

  // DELETE：存在 → true，再删 → false
  r = await api(srv.base, KEY, `/api/plugins/p1/filter`, { method: 'PUT', body: { expression: 'session.isOwner' } });
  assert.equal(r.status, 200);
  r = await api(srv.base, KEY, `/api/plugins/p1/filter`, { method: 'DELETE' });
  assert.equal(r.status, 200);
  j = await r.json();
  assert.equal(j.ok, true);
  assert.equal(j.removed, true);
  assert.equal(rt.cfg.pluginFilters.p1, undefined);
  r = await api(srv.base, KEY, `/api/plugins/p1/filter`, { method: 'DELETE' });
  j = await r.json();
  assert.equal(j.ok, true);
  assert.equal(j.removed, false);

  // 热更新：PUT 后下一条消息立即按新规则
  const hits = [];
  registerListener(rt, 'p9', 'message', async () => { hits.push('hit'); });
  r = await api(srv.base, KEY, `/api/plugins/p9/filter`, { method: 'PUT', body: { expression: "session.groupId === 'nope'" } });
  assert.equal(r.status, 200);
  await dispatchMessage(rt, 'x', { groupId: 'g1' });
  assert.equal(hits.length, 0, '新规则立即生效（过滤掉）');
  r = await api(srv.base, KEY, `/api/plugins/p9/filter`, { method: 'PUT', body: { expression: "session.groupId === 'g1'" } });
  assert.equal(r.status, 200);
  await dispatchMessage(rt, 'x', { groupId: 'g1' });
  assert.equal(hits.length, 1, '改规则后立即放行');
  r = await api(srv.base, KEY, `/api/plugins/p9/filter`, { method: 'DELETE' });
  assert.equal(r.status, 200);
  await dispatchMessage(rt, 'x', { groupId: 'g2' });
  assert.equal(hits.length, 2, '删除后恢复无过滤');
});

test('API 404/405：未知路径 404、过滤器路由不支持方法 405', async (t) => {
  const cfg = makeCfg();
  const { rt } = makeRuntime(cfg);
  const srv = await startServer({ runtimes: [rt] });
  t.after(async () => {
    await srv.stop();
  });
  let r = await api(srv.base, KEY, '/api/plugins/p1/filter/extra');
  assert.equal(r.status, 404);
  r = await api(srv.base, KEY, '/api/plugins/p1/filter', { method: 'POST', body: { expression: 'session.isOwner' } });
  assert.equal(r.status, 405);
  const j = await r.json();
  assert.equal(j.ok, false);
});

test('API check：合法/非法 200、类型错与超限 400、samples 求值、完全无副作用', async (t) => {
  const cfg = makeCfg({ pluginFilters: { p1: { prompt: '旧', expression: "session.groupId === 'g0'" } } });
  const { rt } = makeRuntime(cfg);
  const saveCalls = [];
  const srv = await startServer({ runtimes: [rt], saveBotConfig: async (...a) => { saveCalls.push(a); } });
  t.after(async () => {
    await srv.stop();
  });
  const beforeCfg = JSON.stringify(rt.cfg);

  // 合法 + samples
  let r = await api(srv.base, KEY, '/api/plugin-filters/check', {
    method: 'POST',
    body: {
      pluginId: 'p1',
      expression: "session.groupId === 'g1' && session.level <= 2",
      samples: [
        { kind: 'group', groupId: 'g1', level: 1 },
        { kind: 'group', groupId: 'g2', level: 1 },
        { kind: 'group', groupId: 'g1', level: 9999 },
      ],
    },
  });
  assert.equal(r.status, 200);
  let j = await r.json();
  assert.equal(j.ok, true);
  assert.equal(j.valid, true);
  assert.equal(j.normalized, "session.groupId === 'g1' && session.level <= 2");
  assert.equal(typeof j.description, 'string');
  assert.ok(j.description.length > 0);
  assert.deepEqual(j.results, [
    { index: 0, pass: true },
    { index: 1, pass: false },
    { index: 2, pass: false },
  ]);

  // 合法但非法表达式 → HTTP 200 valid:false
  r = await api(srv.base, KEY, '/api/plugin-filters/check', {
    method: 'POST',
    body: { expression: 'session.groupId ===' },
  });
  assert.equal(r.status, 200);
  j = await r.json();
  assert.equal(j.ok, true);
  assert.equal(j.valid, false);
  assert.equal(j.error, 'syntax_error');
  assert.equal(typeof j.message, 'string');
  assert.equal(typeof j.pos, 'number');

  // 未知字段同样 200 valid:false
  r = await api(srv.base, KEY, '/api/plugin-filters/check', {
    method: 'POST',
    body: { expression: 'session.unknownField === 1' },
  });
  assert.equal(r.status, 200);
  j = await r.json();
  assert.equal(j.valid, false);
  assert.equal(j.error, 'unsupported_field');

  // 空表达式合法
  r = await api(srv.base, KEY, '/api/plugin-filters/check', { method: 'POST', body: { expression: '  ' } });
  assert.equal(r.status, 200);
  j = await r.json();
  assert.equal(j.ok, true);
  assert.equal(j.valid, true);
  assert.equal(j.normalized, '');

  // 类型错误 400
  r = await api(srv.base, KEY, '/api/plugin-filters/check', { method: 'POST', body: { expression: 1 } });
  assert.equal(r.status, 400);
  j = await r.json();
  assert.equal(j.error, 'bad_request');

  // samples 非数组 / 超 50 / 元素类型错
  r = await api(srv.base, KEY, '/api/plugin-filters/check', { method: 'POST', body: { expression: 'session.isOwner', samples: 'x' } });
  assert.equal(r.status, 400);
  const tooMany = Array.from({ length: 51 }, () => ({ kind: 'group' }));
  r = await api(srv.base, KEY, '/api/plugin-filters/check', { method: 'POST', body: { expression: 'session.isOwner', samples: tooMany } });
  assert.equal(r.status, 400);
  r = await api(srv.base, KEY, '/api/plugin-filters/check', {
    method: 'POST',
    body: { expression: 'session.isOwner', samples: [{ kind: 'group', level: 'not-number' }] },
  });
  assert.equal(r.status, 400);

  // 未知键忽略
  r = await api(srv.base, KEY, '/api/plugin-filters/check', {
    method: 'POST',
    body: { expression: 'session.isOwner', samples: [{ kind: 'group', somethingUnknown: 'whatever' }] },
  });
  assert.equal(r.status, 200);

  // 401
  r = await api(srv.base, '', '/api/plugin-filters/check', { method: 'POST', body: { expression: 'session.isOwner' } });
  assert.equal(r.status, 401);

  // 完全无副作用：既不落盘也不改内存
  assert.equal(saveCalls.length, 0, 'check 不得调用 saveBotConfig');
  assert.equal(JSON.stringify(rt.cfg), beforeCfg, 'check 不得修改配置内存');
});

test('GET /api/plugins 每行追加 filter 状态（无配置 / 已启用 / 无效）', async (t) => {
  const cfg = makeCfg({
    pluginFilters: {
      p1: { prompt: '启用', expression: "session.groupId === 'g1'" },
      p2: { expression: 'session.badField === 1' },
    },
    _pluginFilterErrors: [{ pluginId: 'p3', code: 'unsupported_field', message: '未知字段' }],
  });
  const { rt } = makeRuntime(cfg);
  rt.plugins.list = () => [
    { id: 'p1', name: 'P1', enabled: true },
    { id: 'p2', name: 'P2', enabled: true },
    { id: 'p3', name: 'P3', enabled: true },
    { id: 'p4', name: 'P4', enabled: false },
  ];
  const srv = await startServer({ runtimes: [rt] });
  t.after(async () => {
    await srv.stop();
  });
  const r = await api(srv.base, KEY, '/api/plugins');
  assert.equal(r.status, 200);
  const list = await r.json();
  const byId = Object.fromEntries(list.map((p) => [p.id, p.filter]));
  assert.deepEqual(byId.p1, {
    enabled: true,
    valid: true,
    expression: "session.groupId === 'g1'",
    prompt: '启用',
  });
  assert.equal(byId.p2.enabled, true);
  assert.equal(byId.p2.valid, false);
  assert.equal(typeof byId.p2.error, 'string');
  assert.equal(byId.p3.enabled, true);
  assert.equal(byId.p3.valid, false);
  assert.match(byId.p3.error, /未知字段/);
  assert.deepEqual(byId.p4, { enabled: false, valid: true }, '无配置即 {enabled:false, valid:true}');
});
