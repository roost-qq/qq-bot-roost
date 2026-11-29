/**
 * 插件清单（provides / engines）的单测
 * ====================================
 *
 *   node --test test/manifest.mjs
 *
 * 这一层的错法都很安静：冲突没查出来 = 后加载的插件「装上了但不生效」；
 * 版本范围判错 = 本来能用的插件被拦。两种都不会在别处冒出来，所以逐格钉住。
 */
import test from 'node:test';
import assert from 'node:assert/strict';

import {
  normalizeProvides,
  normalizeManifest,
  checkEngines,
  Declarations,
  resolveCommandName,
  fitCommandName,
} from '../src/plugin/manifest.js';

/** 极简 satisfies：只支持 >=x.y.z 与 *，够测逻辑分支 */
const satisfies = (v, r) => {
  if (r === '*') return true;
  const m = /^>=\s*(\d+)\.(\d+)\.(\d+)$/.exec(r);
  if (!m) throw new Error('bad range');
  const a = v.split('.').map(Number);
  const b = [Number(m[1]), Number(m[2]), Number(m[3])];
  for (let i = 0; i < 3; i++) {
    if (a[i] > b[i]) return true;
    if (a[i] < b[i]) return false;
  }
  return true;
};

test('normalizeProvides：去重、去空、忽略非数组', () => {
  assert.deepEqual(normalizeProvides({ commands: ['a', 'a', ' ', null], tools: 'x' }), {
    commands: ['a'],
    tools: [],
    hooks: [],
  });
  assert.deepEqual(normalizeProvides(null), { commands: [], tools: [], hooks: [] });
});

test('normalizeManifest：认 requires.provides 与 engines', () => {
  const m = normalizeManifest({
    requires: { provides: { tools: ['t1'] } },
    engines: { roost: '>=0.9.0', node: '>=22', dsh: '  ' },
  });
  assert.deepEqual(m.provides.tools, ['t1']);
  assert.deepEqual(m.engines, { roost: '>=0.9.0', node: '>=22' });
});

test('checkEngines：满足 / 不满足 / 查不到就跳过', () => {
  assert.equal(checkEngines({ roost: '>=0.9.0' }, { roost: '0.9.7' }, satisfies).ok, true);
  const bad = checkEngines({ roost: '>=0.10.0' }, { roost: '0.9.7' }, satisfies);
  assert.equal(bad.ok, false);
  assert.match(bad.why, /要求 roost/);
  assert.equal(checkEngines({ dsh: '>=0.2.0' }, { roost: '0.9.7' }, satisfies).ok, true, '不知道 dsh 版本就不能拒');
});

test('checkEngines：非法范围给出可读原因，而不是抛出去', () => {
  const r = checkEngines({ roost: 'abc' }, { roost: '0.9.7' }, satisfies);
  assert.equal(r.ok, false);
  assert.match(r.why, /不是合法的版本范围/);
});

test('声明：命令同名自动改名认领，面板看到的就是实际名', () => {
  const d = new Declarations();
  assert.deepEqual(d.claim('a', { commands: ['dice'], tools: ['t'] }), []);
  assert.deepEqual(d.claim('b', { commands: ['dice', 'roll'] }), []);
  // b 认领的是 b-dice，不是把 dice 抢走
  assert.deepEqual(d.byPlugin().get('a').commands, ['dice']);
  assert.deepEqual(d.byPlugin().get('b').commands, ['b-dice', 'roll']);
  assert.deepEqual(d.lastRenames, { pluginId: 'b', renames: [{ from: 'dice', to: 'b-dice' }] });
  // 改名后的名字也进占用表，第三个插件撞的是 b-dice
  assert.deepEqual(d.claim('c', { commands: ['dice', 'b-dice'] }), []);
  assert.deepEqual(d.byPlugin().get('c').commands, ['c-dice', 'c-b-dice']);
});

test('声明：tools 同名仍 fail-closed，且冲突项一条都不落表', () => {
  const d = new Declarations();
  assert.deepEqual(d.claim('a', { commands: ['dice'], tools: ['t'] }), []);
  const c = d.claim('b', { commands: ['dice'], tools: ['t'] });
  assert.equal(c.length, 1);
  assert.deepEqual(c[0], { kind: 'tools', name: 't', owner: 'a' });
  // 冲突时整批不落：连自动改名的命令也不该被 b 占住
  assert.deepEqual(d.claim('c', { commands: ['roll'] }), []);
  assert.deepEqual(d.byPlugin().get('c').commands, ['roll']);
});

test('声明：内核已占的名字，decl 与 registry 用同一判据自动改名', () => {
  const d = new Declarations();
  const core = new Set(['help', 'reset']);
  assert.deepEqual(d.claim('dice', { commands: ['roll', 'reset', 'help'] }, {
    isTaken: (n) => core.has(n),
  }), []);
  assert.deepEqual(d.byPlugin().get('dice').commands, ['roll', 'dice-reset', 'dice-help']);
  assert.deepEqual(d.lastRenames.renames, [
    { from: 'reset', to: 'dice-reset' },
    { from: 'help', to: 'dice-help' },
  ]);
});

test('resolveCommandName：原名空闲原样返回；撞名加插件前缀；再撞加序号；限长', () => {
  const used = new Set(['reset', 'dice-reset', 'dice-reset-2']);
  const taken = (n) => used.has(n);
  assert.deepEqual(resolveCommandName('dice', 'roll', taken), { name: 'roll', from: '' });
  assert.deepEqual(resolveCommandName('dice', 'reset', taken), { name: 'dice-reset-3', from: 'reset' });
  assert.deepEqual(resolveCommandName('ext:dsh', 'reset', (n) => n === 'reset'), {
    name: 'dsh-reset', from: 'reset',
  });
  // 16 字上限：前缀 + 长名字 + 序号都不超
  const long = 'a'.repeat(30);
  const r = resolveCommandName('someplugin', long, (n) => n === long || n === 'someplug-aaaaaaaaaaaaaaaa');
  assert.ok(r.name.length <= 16, `改名结果超长：${r.name}`);
  // 试到 -99 仍撞 → null（不无限重试）
  assert.equal(resolveCommandName('x', 'foo', () => true), null);
  // fitCommandName 清洗非法字符
  assert.equal(fitCommandName('A B!C'), 'a-b-c');
});

test('声明：resyncCommands 以 registry 实际名回写，消除 setup 期间的竞态漂移', () => {
  const d = new Declarations();
  // claim 时 registry 还没有 ext 命令 → 认领原名
  assert.deepEqual(d.claim('dice', { commands: ['reset'] }), []);
  assert.deepEqual(d.byPlugin().get('dice').commands, ['reset']);
  // setup 期间 ext:dsh 占了 reset，dice 实际注册成 dice-reset → 回写
  d.resyncCommands('dice', ['dice-reset']);
  assert.deepEqual(d.byPlugin().get('dice').commands, ['dice-reset']);
  assert.equal(d.map.has('commands:reset'), false);
  // 回写时目标名被别人认领则保留对方，不静默覆盖
  d.claim('other', { commands: ['taken'] });
  d.resyncCommands('dice', ['taken']);
  assert.equal(d.map.get('commands:taken').pluginId, 'other');
});

test('声明：同一个插件重复认领自己的名字不算冲突', () => {
  const d = new Declarations();
  d.claim('a', { commands: ['x'] });
  assert.deepEqual(d.claim('a', { commands: ['x'] }), []);
});

test('声明：释放后名字可以再被认领', () => {
  const d = new Declarations();
  d.claim('a', { commands: ['x'] });
  assert.equal(d.release('a'), 1);
  assert.deepEqual(d.claim('b', { commands: ['x'] }), []);
});

test('声明：byPlugin 按插件分组', () => {
  const d = new Declarations();
  d.claim('a', { commands: ['c1'], tools: ['t1'], hooks: ['message'] });
  const g = d.byPlugin().get('a');
  assert.deepEqual(g, { commands: ['c1'], tools: ['t1'], hooks: ['message'] });
});
