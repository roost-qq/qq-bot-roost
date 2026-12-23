/**
 * 宿主协议 `commands.list`：命令表只读快照
 * ========================================
 *
 * 盯住 U56b-1 契约（182 §1.3）：
 *   1. 方法以 read scope 注册，自动进 names()/describe()/system.capabilities；
 *   2. 快照字段白名单、`source` 派生、`handler` 不外泄；
 *   3. `includeHidden` 默认过滤隐藏/别名，`aliasOf` 由 `metaOf` 真实接线；
 *   4. 文本截断上限、布尔严格 `=== true`、按 name 升序、500 上限 + `truncated`；
 *   5. 缺 registry / commands → 503 NOT_READY；非对象参数按空对象处理；
 *   6. 权限沿用协议层，`ext.register` 整组重建不残留旧命令。
 *
 * 跑法：node --test test/host-commands-list.mjs
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import * as hostMethods from '../src/host/methods.js';
import { Registry } from '../src/plugin/context.js';
import { HostBridge } from '../src/host/index.js';

const { createMethods, HostError } = hostMethods;
const commandsSnapshot = hostMethods.commandsSnapshot;
const READ = new Set(['read']);

function makeRuntime(registry) {
  return {
    id: 'test-bot',
    name: '测试鸟',
    state: 'online',
    online: true,
    cfg: { name: '测试鸟', appId: '1024', commandPrefix: '/', owners: [] },
    registry,
  };
}

function makeMethods(registry) {
  const runtime = makeRuntime(registry);
  const methods = createMethods({
    runtime,
    getState: () => ({ version: '1.2.8-beta.1', seq: 7 }),
  });
  return { runtime, methods };
}

/** 不启监听，只用到 constructor 里的方法表与桥（与 host-ext-bridge 同夹具） */
function hostRig() {
  const registry = new Registry();
  const runtime = {
    id: 'b1', name: '测试鸟', online: true, cfg: { commandPrefix: '/' },
    registry, groupNames: new Map(),
  };
  const hb = new HostBridge({ runtime, cfg: {}, botId: 'b1' });
  return { hb, registry, runtime, scopes: new Set(['read', 'message', 'manage']) };
}

const ROW_KEYS = [
  'admin', 'aliasOf', 'desc', 'globalAdmin', 'hidden', 'name', 'ownerOnly',
  'pattern', 'plugin', 'pluginId', 'section', 'source', 'usage',
].sort();

// ---------------------------------------------------------------- 1. 能力发现

test('方法存在且 scope=read：names/describe/system.capabilities/hello 都含 commands.list', async () => {
  const { methods } = makeMethods(new Registry());
  assert.ok(methods.names().includes('commands.list'), 'names() 缺 commands.list');
  const d = methods.describe().find((m) => m.name === 'commands.list');
  assert.ok(d, 'describe() 缺 commands.list');
  assert.equal(d.scope, 'read');
  assert.match(d.desc, /命令表只读快照/);

  const caps = await methods.call('system.capabilities', {}, { scopes: READ });
  const cap = caps.find((m) => m.name === 'commands.list');
  assert.ok(cap, 'system.capabilities 缺 commands.list');
  assert.equal(cap.scope, 'read');

  const hello = await methods.call('system.hello', {}, { scopes: READ });
  assert.ok(hello.features.includes('commands.list'), 'system.hello.features 缺 commands.list');
});

// ---------------------------------------------------------------- 2. 基本快照

test('基本快照：内核/宿主外接/扩展/普通插件四类来源与字段逐项正确，handler 不外泄', async () => {
  const registry = new Registry();
  registry.addCommand('__core', 'help', {
    desc: '全局菜单', pattern: 'help', section: '其它', plugin: '框架',
  }, () => 'core');
  registry.addCommand('ext:dsh', 'model', {
    desc: '查看或切换这个会话用的模型',
    usage: '/model [list|序号|provider/model|off]',
    pattern: 'model', section: '指令', plugin: 'dsh', admin: true,
  }, () => 'dsh');
  registry.addCommand('ext:bili', 'bili', {
    desc: '投稿', usage: '/bili [登录|投稿]', pattern: 'bili', section: '扩展', plugin: 'B 站',
  }, () => 'bili');
  registry.addCommand('dice', 'roll', {
    desc: '掷骰子', usage: '/roll 2d6', pattern: 'roll', section: '指令', plugin: '骰子',
  }, () => 'dice');

  const { methods } = makeMethods(registry);
  const out = await methods.call('commands.list', {}, { scopes: READ });
  assert.equal(out.ok, true);
  assert.equal(out.total, 4);
  assert.equal('truncated' in out, false, '未超上限不应带 truncated');
  assert.deepEqual(out.commands.map((c) => c.name), ['bili', 'help', 'model', 'roll']);

  const by = Object.fromEntries(out.commands.map((c) => [c.name, c]));
  assert.deepEqual(by.model, {
    name: 'model', pluginId: 'ext:dsh', plugin: 'dsh', source: 'ext',
    desc: '查看或切换这个会话用的模型',
    usage: '/model [list|序号|provider/model|off]',
    pattern: 'model', section: '指令',
    admin: true, globalAdmin: false, ownerOnly: false, hidden: false, aliasOf: null,
  });
  assert.equal(by.help.source, 'core');
  assert.equal(by.help.pluginId, '__core');
  assert.equal(by.help.plugin, '框架');
  assert.equal(by.help.section, '其它');
  assert.equal(by.help.usage, '', '缺省 usage 为空串');
  assert.equal(by.bili.source, 'ext');
  assert.equal(by.bili.plugin, 'B 站');
  assert.equal(by.roll.source, 'plugin');
  assert.equal(by.roll.pluginId, 'dice');
  assert.equal(by.roll.section, '指令');

  for (const row of out.commands) {
    assert.deepEqual(Object.keys(row).sort(), ROW_KEYS, '只允许契约字段');
    assert.equal('handler' in row, false, 'handler 绝不能外泄');
  }
});

// ---------------------------------------------------------------- 3. includeHidden

test('includeHidden 默认过滤隐藏/别名；true 时返回且 aliasOf 指向主名，total 为过滤后总数', () => {
  const registry = new Registry();
  registry.addCommand('ext:dsh', 'model', {
    desc: '换模型', pattern: 'model', section: '指令', plugin: 'dsh',
  }, () => {});
  registry.addCommand('ext:dsh', '模型', {
    hidden: true, aliasOf: 'model', pattern: '模型', section: '指令', plugin: 'dsh',
  }, () => {});
  registry.addCommand('dice', 'secret', {
    hidden: true, pattern: 'secret', section: '指令', plugin: '骰子',
  }, () => {});
  const runtime = makeRuntime(registry);

  const def = commandsSnapshot(runtime);
  assert.equal(def.total, 1);
  assert.deepEqual(def.commands.map((c) => c.name), ['model']);
  assert.equal(def.commands[0].aliasOf, null);
  assert.equal(def.commands[0].hidden, false);

  const explicitOff = commandsSnapshot(runtime, { includeHidden: false });
  assert.deepEqual(explicitOff, def);
  const notStrictTrue = commandsSnapshot(runtime, { includeHidden: 'true' });
  assert.deepEqual(notStrictTrue, def, '只有严格 true 才包含隐藏命令');

  const on = commandsSnapshot(runtime, { includeHidden: true });
  assert.equal(on.total, 3, 'total 是过滤后的总数（含隐藏）');
  assert.deepEqual(on.commands.map((c) => c.name), ['model', 'secret', '模型']);
  const alias = on.commands.find((c) => c.name === '模型');
  assert.equal(alias.hidden, true);
  assert.equal(alias.aliasOf, 'model');
  const secret = on.commands.find((c) => c.name === 'secret');
  assert.equal(secret.hidden, true);
  assert.equal(secret.aliasOf, null);
});

// ---------------------------------------------------------------- 4. metaOf 真接线

test('metaOf 真接线：ext.register 的别名条目 hidden+aliasOf=主名，重名改名 alt 的 aliasOf=原名', async () => {
  const { hb, registry, scopes } = hostRig();
  const r = await hb.methods.call('ext.register', {
    host: {
      name: 'dsh',
      commands: [{ name: 'model', desc: '换模型', admin: true, aliases: ['模型', 'm'] }],
    },
  }, { scopes });
  assert.equal(r.ok, true);
  assert.deepEqual(r.rejected, []);

  const primary = registry.commands.get('model');
  assert.notEqual(primary.hidden, true, '主名不是隐藏命令');
  assert.equal(primary.aliasOf, undefined, '主名无别名指向');
  for (const aliasName of ['模型', 'm']) {
    const alias = registry.commands.get(aliasName);
    assert.ok(alias, `别名 ${aliasName} 应进注册表`);
    assert.equal(alias.hidden, true);
    assert.equal(alias.aliasOf, 'model', '别名条目 aliasOf 指向主名');
    assert.equal(alias.desc, '换模型', '别名不应被写成「重名改名」文案');
  }

  const on = await hb.methods.call('commands.list', { includeHidden: true }, { scopes });
  assert.equal(on.total, 3);
  const aliasRow = on.commands.find((c) => c.name === '模型');
  assert.equal(aliasRow.hidden, true);
  assert.equal(aliasRow.aliasOf, 'model');
  assert.equal(on.commands.find((c) => c.name === 'model').aliasOf, null);
  const off = await hb.methods.call('commands.list', {}, { scopes });
  assert.equal(off.total, 1, '默认只返回主名');

  /** 重名改名：内核已有 help，外接 help 改注册为 dsh-help，aliasOf 为原名 help */
  const rig2 = hostRig();
  rig2.registry.addCommand('__core', 'help', { pattern: 'help', section: '其它', plugin: '框架' }, () => {});
  const r2 = await rig2.hb.methods.call('ext.register', {
    host: { name: 'dsh', commands: [{ name: 'help' }] },
  }, { scopes: rig2.scopes });
  assert.deepEqual(r2.renamed, [{ from: 'help', to: 'dsh-help', plugin: 'dsh' }]);
  const alt = rig2.registry.commands.get('dsh-help');
  assert.equal(alt.aliasOf, 'help', '改名后的 alt 用原名作为 aliasOf');
  assert.notEqual(alt.hidden, true);
  const snap = await rig2.hb.methods.call('commands.list', { includeHidden: true }, { scopes: rig2.scopes });
  assert.equal(snap.commands.find((c) => c.name === 'dsh-help').aliasOf, 'help');
  assert.equal(snap.commands.find((c) => c.name === 'help').aliasOf, null);

  /** 别名本身撞名被改名：aliasOf 仍是该别名原名 */
  const rig3 = hostRig();
  rig3.registry.addCommand('__core', '模型', { pattern: '模型', section: '其它', plugin: '框架' }, () => {});
  const r3 = await rig3.hb.methods.call('ext.register', {
    host: { name: 'dsh', commands: [{ name: 'model', aliases: ['模型'] }] },
  }, { scopes: rig3.scopes });
  assert.equal(r3.renamed.length, 1);
  const altAlias = rig3.registry.commands.get(r3.renamed[0].to);
  assert.ok(altAlias, '改名的别名条目应存在');
  assert.equal(altAlias.hidden, true);
  assert.equal(altAlias.aliasOf, '模型', '改名的别名条目 aliasOf 用其原名');
});

// ---------------------------------------------------------------- 5. 截断与布尔

test('截断上限：name/pattern/usage/aliasOf≤120、desc≤160、plugin/pluginId/section≤60；布尔非 true 归一为 false', () => {
  const long = (ch, n) => ch.repeat(n);
  const commands = new Map();
  commands.set('long', {
    name: long('n', 200),
    pluginId: `ext:${long('p', 100)}`,
    plugin: long('g', 100),
    desc: long('d', 300),
    usage: long('u', 300),
    pattern: long('q', 300),
    section: long('s', 100),
    admin: 1,
    globalAdmin: 'true',
    ownerOnly: null,
    hidden: false,
    aliasOf: long('a', 300),
    handler: () => 'must-not-leak',
  });
  commands.set('bare', { name: 'bare' });

  const out = commandsSnapshot({ registry: { commands } }, {});
  assert.equal(out.total, 2);
  const row = out.commands.find((c) => c.name === long('n', 120));
  assert.ok(row, '超长 name 截到 120 后应能匹配');
  assert.equal(row.name.length, 120);
  assert.equal(row.pattern.length, 120);
  assert.equal(row.usage.length, 120);
  assert.equal(row.aliasOf.length, 120);
  assert.equal(row.desc.length, 160);
  assert.equal(row.plugin.length, 60);
  assert.equal(row.pluginId.length, 60);
  assert.ok(row.pluginId.startsWith('ext:'), '截断后仍保留 ext: 前缀');
  assert.equal(row.section.length, 60);
  assert.equal(row.source, 'ext');
  assert.equal(row.admin, false, '1 不是严格 true');
  assert.equal(row.globalAdmin, false, '"true" 不是严格 true');
  assert.equal(row.ownerOnly, false);
  assert.equal(row.hidden, false);
  assert.equal('handler' in row, false);
  assert.deepEqual(Object.keys(row).sort(), ROW_KEYS);

  const bare = out.commands.find((c) => c.name === 'bare');
  assert.equal(bare.source, 'plugin');
  assert.equal(bare.pluginId, '');
  assert.equal(bare.plugin, '');
  assert.equal(bare.desc, '');
  assert.equal(bare.usage, '');
  assert.equal(bare.pattern, '');
  assert.equal(bare.section, '');
  assert.equal(bare.aliasOf, null);
  assert.equal(bare.admin, false);
  assert.equal(bare.globalAdmin, false);
  assert.equal(bare.ownerOnly, false);
  assert.equal(bare.hidden, false);

  const edge = new Map([
    ['core', { name: 'core', pluginId: '__core' }],
    ['ext', { name: 'ext', pluginId: 'ext:x' }],
    ['plugin', { name: 'plugin', pluginId: 'dice' }],
    ['lookalike', { name: 'lookalike', pluginId: 'extension:x' }],
  ]);
  const src = commandsSnapshot({ registry: { commands: edge } }, {});
  const srcOf = Object.fromEntries(src.commands.map((c) => [c.name, c.source]));
  assert.deepEqual(srcOf, { core: 'core', ext: 'ext', plugin: 'plugin', lookalike: 'plugin' });
});

// ---------------------------------------------------------------- 6. 排序与上限

test('排序与 500 上限：>500 条截断标 truncated 且 total 为过滤后总数，按 name 升序', () => {
  const commands = new Map();
  for (let i = 509; i >= 0; i--) {
    const name = `cmd-${String(i).padStart(3, '0')}`;
    commands.set(name, { name, pluginId: 'dice', plugin: '骰子', section: '指令' });
  }
  for (let i = 0; i < 10; i++) {
    commands.set(`hid-${i}`, { name: `hid-${i}`, pluginId: 'dice', hidden: true });
  }
  const runtime = { registry: { commands } };

  const def = commandsSnapshot(runtime, {});
  assert.equal(def.total, 510, 'total 是过滤后的总数（不含隐藏）');
  assert.equal(def.commands.length, 500);
  assert.equal(def.truncated, true);
  assert.equal(def.commands[0].name, 'cmd-000');
  assert.equal(def.commands[499].name, 'cmd-499');
  for (let i = 1; i < def.commands.length; i++) {
    assert.ok(def.commands[i - 1].name <= def.commands[i].name, '必须按 name 升序');
  }

  const all = commandsSnapshot(runtime, { includeHidden: true });
  assert.equal(all.total, 520);
  assert.equal(all.commands.length, 500);
  assert.equal(all.truncated, true);
  assert.equal(all.commands.some((c) => c.name.startsWith('hid-')), false, 'hid-* 排在 500 之后被截断');

  const exact = new Map();
  for (let i = 0; i < 500; i++) exact.set(`x${i}`, { name: `x${String(i).padStart(3, '0')}` });
  const out = commandsSnapshot({ registry: { commands: exact } }, {});
  assert.equal(out.commands.length, 500);
  assert.equal('truncated' in out, false, '恰好 500 条不算截断');
});

// ---------------------------------------------------------------- 7. 缺表与参数

test('缺 registry / 缺 commands → 503 NOT_READY；非对象参数按空对象处理不报错', async () => {
  const isNotReady = (e) => e instanceof HostError && e.code === 'NOT_READY' && e.http === 503
    && /命令注册表未就绪/.test(e.message);

  for (const registry of [undefined, null, {}, { commands: null }, { commands: {} }]) {
    const { methods } = makeMethods(registry);
    await assert.rejects(
      methods.call('commands.list', {}, { scopes: READ }),
      isNotReady,
      `registry=${JSON.stringify(registry)} 应 503 NOT_READY`,
    );
    assert.throws(() => commandsSnapshot({ registry }, {}), isNotReady);
  }

  const registry = new Registry();
  registry.addCommand('__core', 'help', { pattern: 'help', section: '其它', plugin: '框架' }, () => {});
  registry.addCommand('__core', 'ping', { pattern: 'ping', section: '基础', plugin: '框架' }, () => {});
  const runtime = makeRuntime(registry);
  const base = commandsSnapshot(runtime, {});
  assert.equal(base.total, 2);
  for (const bad of [null, undefined, 'includeHidden', ['x'], 42, true]) {
    assert.deepEqual(commandsSnapshot(runtime, bad), base, `非对象参数 ${JSON.stringify(bad)} 应按空对象处理`);
    const { methods } = makeMethods(registry);
    assert.deepEqual(
      await methods.call('commands.list', bad, { scopes: READ }),
      base,
      `RPC 非对象参数 ${JSON.stringify(bad)} 应按空对象处理不报错`,
    );
  }
});

// ---------------------------------------------------------------- 8. 权限与重建

test('权限沿用协议层（无 read 被拒）；ext.register 整组重建不残留旧命令，plugin.list 不受影响', async () => {
  const { hb, registry, scopes } = hostRig();
  await assert.rejects(
    hb.methods.call('commands.list', {}, { scopes: new Set(['message']) }),
    (e) => e instanceof HostError && e.code === 'NO_SCOPE' && e.http === 403,
  );
  await assert.rejects(
    hb.methods.call('commands.list', {}, { scopes: new Set() }),
    (e) => e instanceof HostError && e.code === 'NO_SCOPE' && e.http === 403,
  );

  registry.addCommand('__core', 'help', { pattern: 'help', section: '其它', plugin: '框架' }, () => {});
  await hb.methods.call('ext.register', {
    host: { name: 'dsh', commands: [{ name: 'a', aliases: ['甲'] }, { name: 'b' }] },
  }, { scopes });
  const first = await hb.methods.call('commands.list', { includeHidden: true }, { scopes });
  assert.equal(first.total, 4, 'help + a + 甲 + b');

  const rebuilt = await hb.methods.call('ext.register', {
    host: { name: 'dsh', commands: [{ name: 'a' }] },
  }, { scopes });
  assert.equal(rebuilt.ok, true);
  assert.equal(rebuilt.commands, 1);
  const second = await hb.methods.call('commands.list', { includeHidden: true }, { scopes });
  assert.deepEqual(second.commands.map((c) => c.name), ['a', 'help'], '旧命令 b/甲 不能残留');
  assert.equal(second.total, 2);
  assert.equal(registry.commands.has('b'), false);
  assert.equal(registry.commands.has('甲'), false);

  const pl = await hb.methods.call('plugin.list', {}, { scopes });
  assert.deepEqual(pl, { plugins: [] });
});

// ---------------------------------------------------------------- 9. 只读与稳定

test('只读快照：不修改注册表、不吞 handler，重复调用结果一致', async () => {
  const registry = new Registry();
  const handler = () => 'keep-me';
  registry.addCommand('dice', 'roll', {
    desc: '掷骰子', usage: '/roll', pattern: 'roll', section: '指令', plugin: '骰子', admin: true,
  }, handler);
  const beforeKeys = [...registry.commands.keys()];
  const beforeEntry = { ...registry.commands.get('roll') };

  const { methods } = makeMethods(registry);
  const a = await methods.call('commands.list', {}, { scopes: READ });
  const b = await methods.call('commands.list', {}, { scopes: READ });
  assert.deepEqual(a, b);
  assert.deepEqual([...registry.commands.keys()], beforeKeys);
  assert.equal(registry.commands.get('roll').handler, handler, 'handler 必须原样保留');
  assert.equal(registry.commands.get('roll').desc, beforeEntry.desc);
  assert.equal(registry.commands.get('roll').aliasOf, beforeEntry.aliasOf);
});
