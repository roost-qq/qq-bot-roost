/**
 * 插件过滤器表达式（U55 批 1）单测
 * ================================
 * 覆盖：解析合法/边界/拒绝、求值字段/边界、describe、normalize、matches、
 * 缓存与 LRU、安全静态扫描、固定种子 fuzz 1000 例、性能。
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  validatePluginFilterExpression,
  compilePluginFilter,
  evalPluginFilter,
  matchesPluginFilter,
  normalizePluginFilters,
  describePluginFilter,
  getPluginFilterCacheStats,
} from '../src/plugin-filter-expr.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const SNAPSHOT = {
  kind: 'group',
  isDirect: false,
  chatId: 'g1',
  groupId: '123',
  guildId: '',
  channelId: '',
  userId: 'u1',
  botId: 'bot1',
  isCommand: false,
  command: '',
  level: 10,
  isOwner: false,
  mentioned: false,
};

function expectReject(expr, code) {
  const res = validatePluginFilterExpression(expr);
  assert.equal(res.ok, false, `应拒绝：${expr}`);
  assert.equal(typeof res.error, 'string');
  assert.equal(typeof res.message, 'string');
  assert.equal(typeof res.pos, 'number');
  assert.ok(res.pos >= 0);
  if (code) assert.equal(res.error, code, `错误码不符：${expr}`);
  assert.equal(res.expression, undefined);
  return res;
}

function expectOk(expr) {
  const res = validatePluginFilterExpression(expr);
  assert.equal(res.ok, true, `应通过：${expr} -> ${res.message || ''}`);
  assert.equal(typeof res.expression, 'string');
  return res;
}

// ---------------------------------------------------------------------------
// 解析-合法
// ---------------------------------------------------------------------------

test('validate：空串与仅空白视为清空', () => {
  for (const raw of ['', '   ', '\n\t  \r\n']) {
    const res = validatePluginFilterExpression(raw);
    assert.deepEqual(res, { ok: true, expression: '' });
  }
});

test('validate：八种比较运算符均可解析', () => {
  for (const op of ['===', '!==', '==', '!=', '>=', '<=', '>', '<']) {
    const res = expectOk(`session.level ${op} 1`);
    assert.equal(res.expression, `session.level ${op} 1`);
  }
});

test('validate：13 个枚举字段全部可解析', () => {
  const fields = [
    'kind', 'isDirect', 'chatId', 'groupId', 'guildId', 'channelId', 'userId',
    'botId', 'isCommand', 'command', 'level', 'isOwner', 'mentioned',
  ];
  for (const f of fields) {
    expectOk(`session.${f} === session.${f}`);
  }
});

test('validate：包装剥离（围栏 / if / return / 分号）', () => {
  const cases = [
    ['```\nsession.level <= 1\n```', 'session.level <= 1'],
    ['```js\nreturn session.level <= 1;\n```', 'session.level <= 1'],
    ['if (session.level <= 1)', 'session.level <= 1'],
    ['if (session.level <= 1) { return session.level <= 1; }', 'session.level <= 1'],
    ['return session.level <= 1;', 'session.level <= 1'],
    ['session.level <= 1;', 'session.level <= 1'],
    ['  session.level <= 1  ', 'session.level <= 1'],
    ['```ts\nif (session.isOwner) {\n  return session.groupId === \'1\';\n}\n```', 'session.groupId === \'1\''],
  ];
  for (const [raw, expected] of cases) {
    const res = expectOk(raw);
    assert.equal(res.expression, expected);
  }
});

test('validate：包装内字符串含括号不影响匹配', () => {
  const res = expectOk('if (session.groupId === \')\') { return session.userId === \'u\'; }');
  assert.equal(res.expression, 'session.userId === \'u\'');
  assert.equal(evalPluginFilter('session.groupId === \')\'', { groupId: ')' }), true);
});

test('解析：优先级 a || b && c 正确', () => {
  const expr = "session.isOwner || session.level <= 1 && session.isCommand";
  // 只有 b（第二个条件）为 true 时应为 false；b&&c 为真才为真
  assert.equal(evalPluginFilter(expr, { isOwner: false, level: 0, isCommand: false }), false);
  assert.equal(evalPluginFilter(expr, { isOwner: false, level: 0, isCommand: true }), true);
  assert.equal(evalPluginFilter(expr, { isOwner: true, level: 9999, isCommand: false }), true);
});

test('解析：括号覆盖优先级', () => {
  const expr = "(session.isOwner || session.level <= 1) && session.isCommand";
  assert.equal(evalPluginFilter(expr, { isOwner: true, level: 9999, isCommand: false }), false);
  assert.equal(evalPluginFilter(expr, { isOwner: true, level: 9999, isCommand: true }), true);
});

test('解析：! 优先级高于比较与 &&', () => {
  assert.equal(evalPluginFilter("!session.isOwner && session.isCommand", { isOwner: false, isCommand: true }), true);
  assert.equal(evalPluginFilter('!session.isOwner === true', { isOwner: false }), true);
  assert.equal(evalPluginFilter('!session.isOwner === true', { isOwner: true }), false);
  assert.equal(evalPluginFilter("!(session.groupId === '123')", { groupId: '123' }), false);
});

test('解析：数组字面量与 .includes', () => {
  assert.equal(evalPluginFilter("['1001','1002'].includes(session.groupId)", { groupId: '1002' }), true);
  assert.equal(evalPluginFilter("['1001','1002'].includes(session.groupId)", { groupId: '1003' }), false);
  assert.equal(evalPluginFilter("[ 1 , 2 , ].includes(session.level)", { level: 2 }), true);
});

test('解析：字符串三种方法', () => {
  assert.equal(evalPluginFilter("session.groupId.includes('23')", { groupId: '123' }), true);
  assert.equal(evalPluginFilter("session.userId.startsWith('u')", { userId: 'u1' }), true);
  assert.equal(evalPluginFilter("session.userId.endsWith('1')", { userId: 'u1' }), true);
  assert.equal(evalPluginFilter("session.userId.endsWith('2')", { userId: 'u1' }), false);
  assert.equal(evalPluginFilter("'hello'.includes('ell')", {}), true);
});

test('解析：字符串转义与引号', () => {
  const expr = "session.command === 'it\\'s\\n'";
  assert.equal(evalPluginFilter(expr, { command: "it's\n" }), true);
  const dbl = 'session.command === "a\\"b\\t\\\\c"';
  assert.equal(evalPluginFilter(dbl, { command: 'a"b\t\\c' }), true);
});

test('解析：小数数字与负数比较（快照值）', () => {
  assert.equal(evalPluginFilter('session.level > 1.5', { level: 2 }), true);
  assert.equal(evalPluginFilter('session.level > 1.5', { level: 1 }), false);
  assert.equal(evalPluginFilter("session.userId > '-1'", { userId: '0' }), true);
});

// ---------------------------------------------------------------------------
// 解析-边界
// ---------------------------------------------------------------------------

test('边界：表达式 2000 字符通过、2001 字符报 expression_too_long', () => {
  const base = "session.groupId === 'abc'";
  const okRaw = base + ' '.repeat(2000 - base.length);
  assert.equal(okRaw.length, 2000);
  const res = expectOk(okRaw);
  assert.equal(res.expression, base);
  const tooLong = base + ' '.repeat(2001 - base.length);
  assert.equal(tooLong.length, 2001);
  expectReject(tooLong, 'expression_too_long');
});

test('边界：AST 256 节点通过、257 节点报 expression_too_complex', () => {
  const okExpr = ['!false', ...Array(127).fill('true')].join(' && ');
  const res = expectOk(okExpr);
  assert.ok(res.expression.length > 0);
  assert.equal(evalPluginFilter(okExpr, {}), true);
  const badExpr = Array(129).fill('true').join(' && ');
  expectReject(badExpr, 'expression_too_complex');
});

test('边界：括号嵌套 32 层通过、33 层报 expression_too_complex', () => {
  const ok = '('.repeat(32) + 'true' + ')'.repeat(32);
  expectOk(ok);
  assert.equal(evalPluginFilter(ok, {}), true);
  expectReject('('.repeat(33) + 'true' + ')'.repeat(33), 'expression_too_complex');
});

test('边界：一元 ! 嵌套 32 层通过、33 层报 expression_too_complex', () => {
  const ok = '!'.repeat(32) + 'true';
  assert.equal(evalPluginFilter(ok, {}), true);
  expectOk(ok);
  expectReject('!'.repeat(33) + 'true', 'expression_too_complex');
});

test('边界：数组 32 项通过、33 项报 expression_too_complex', () => {
  const items32 = Array.from({ length: 32 }, (_, i) => String(i)).join(',');
  const ok = `[${items32}].includes(31)`;
  assert.equal(evalPluginFilter(ok, {}), true);
  expectOk(ok);
  const items33 = Array.from({ length: 33 }, (_, i) => String(i)).join(',');
  expectReject(`[${items33}].includes(1)`, 'expression_too_complex');
});

test('边界：字符串字面量 200 字符通过、201 字符报 expression_too_complex', () => {
  const ok = `session.groupId === '${'a'.repeat(200)}'`;
  expectOk(ok);
  const bad = `session.groupId === '${'a'.repeat(201)}'`;
  expectReject(bad, 'expression_too_complex');
});

test('边界：token 数超过 512 报 expression_too_complex', () => {
  const bad = Array(520).fill('1').join(' ');
  expectReject(bad, 'expression_too_complex');
});

test('边界：数组尾逗号合法、连续逗号非法', () => {
  assert.equal(evalPluginFilter('[1,2,].includes(2)', {}), true);
  expectReject('[1,,2]', 'syntax_error');
  expectReject('[,1]', 'syntax_error');
});

test('边界：非字符串输入返回 bad_request 不抛异常', () => {
  for (const raw of [null, undefined, 123, true, {}, []]) {
    const res = validatePluginFilterExpression(raw);
    assert.equal(res.ok, false);
    assert.equal(res.error, 'bad_request');
    assert.equal(typeof res.pos, 'number');
  }
});

// ---------------------------------------------------------------------------
// 解析-拒绝
// ---------------------------------------------------------------------------

test('拒绝：全局标识符与原型链注入', () => {
  const cases = [
    'process.exit(1)',
    'globalThis.process',
    'session.constructor.constructor("return process")()',
    'session.__proto__',
    'session.toString',
    'this.isOwner',
    'window.location',
    'require("fs")',
  ];
  for (const expr of cases) {
    expectReject(expr);
  }
});

test('拒绝：未知字段', () => {
  const cases = ['session.foo', 'session.raw', 'session.selfId', 'session.platform', 'session.authority'];
  for (const expr of cases) {
    expectReject(expr, 'unsupported_field');
  }
});

test('拒绝：未知标识符与方法', () => {
  for (const expr of ['foo', 'evaluate()', 'Function("return 1")()', 'new RegExp("a")', 'constructor']) {
    expectReject(expr, 'unsupported_identifier');
  }
  const m1 = expectReject("session.groupId.match('a')", 'unsupported_method');
  assert.equal(typeof m1.pos, 'number');
  expectReject("session.groupId.replace('a','b')", 'unsupported_method');
  expectReject("session.groupId.includes('a').startsWith('b')", 'unsupported_method');
});

test('拒绝：正则字面量、模板字符串、赋值与杂字符', () => {
  const cases = [
    '/a/.test(session.groupId)',
    '`${session.groupId}`',
    'session.isOwner = true',
    'session.level += 1',
    '{ a: 1 }',
    'session.groupId, session.userId',
    'session.command === "a" + "b"',
    'session.level ** 2',
    'session.groupId ? true : false',
  ];
  for (const expr of cases) {
    expectReject(expr);
  }
});

test('拒绝：比较链与链式方法', () => {
  expectReject('1 < 2 < 3', 'syntax_error');
  expectReject("session.level <= 1 === true", 'syntax_error');
  expectReject('session.groupId === session.userId === "x"', 'syntax_error');
  expectReject("session.groupId.startsWith('a').endsWith('b')", 'unsupported_method');
});

test('拒绝：方法调用形态不合法', () => {
  expectReject("session.groupId.includes()", 'syntax_error');
  expectReject("session.groupId.includes('a','b')", 'syntax_error');
  expectReject("session.groupId.includes('a'", 'syntax_error');
  expectReject('session.groupId.includes', 'syntax_error');
  expectReject("session.groupId.startsWith(('a')", 'syntax_error');
});

test('拒绝：数组只收字面量', () => {
  expectReject('[session.groupId]', 'syntax_error');
  expectReject('[[1],2]', 'syntax_error');
  expectReject("[{'a':1}]", 'syntax_error');
  expectReject('[1,2', 'syntax_error');
});

test('拒绝：表达式中残留字符或括号未闭合', () => {
  for (const expr of [
    '(session.isOwner',
    'session.isOwner)',
    'true false',
    "session.groupId === '1' garbage",
    'return true; garbage',
    'if (true) true',
    'if (true) { return true; } garbage',
  ]) {
    expectReject(expr, 'syntax_error');
  }
});

test('拒绝：session 形态错误（缺字段 / 裸 session / 括号调用）', () => {
  expectReject('session', 'syntax_error');
  expectReject('session.', 'syntax_error');
  expectReject('session.groupId()', 'syntax_error');
  expectReject('session.groupId.' + 'x', 'unsupported_method');
});

test('拒绝：未闭合字符串与不支持转义', () => {
  expectReject("session.command === 'abc", 'syntax_error');
  expectReject('session.command === "abc\\', 'syntax_error');
  expectReject("session.command === 'a\\xb'", 'syntax_error');
});

test('拒绝：代码围栏未闭合或语言标记非法', () => {
  expectReject('```\nsession.level <= 1', 'syntax_error');
  expectReject('```js extra\nsession.level <= 1\n```', 'syntax_error');
});

test('拒绝：if 包装后多余字符', () => {
  expectReject('if (session.isOwner) session.level <= 1', 'syntax_error');
  expectReject('if session.isOwner', 'syntax_error');
});

// ---------------------------------------------------------------------------
// 求值-字段
// ---------------------------------------------------------------------------

test('求值：四种会话 kind 与基础字段', () => {
  const base = { ...SNAPSHOT };
  assert.equal(evalPluginFilter("session.kind === 'group'", base), true);
  assert.equal(evalPluginFilter("session.kind === 'c2c'", { ...base, kind: 'c2c' }), true);
  assert.equal(evalPluginFilter("session.kind === 'guild'", { ...base, kind: 'guild' }), true);
  assert.equal(evalPluginFilter("session.kind === 'dm'", { ...base, kind: 'dm' }), true);
  assert.equal(evalPluginFilter("session.groupId === '123'", base), true);
  assert.equal(evalPluginFilter("session.chatId === 'g1'", base), true);
  assert.equal(evalPluginFilter("session.userId === 'u1'", base), true);
  assert.equal(evalPluginFilter("session.botId === 'bot1'", base), true);
  assert.equal(evalPluginFilter("session.guildId === ''", base), true);
  assert.equal(evalPluginFilter("session.channelId === ''", base), true);
});

test('求值：isDirect 与私聊 guildId 默认空串', () => {
  assert.equal(evalPluginFilter('session.isDirect', SNAPSHOT), false);
  assert.equal(evalPluginFilter('session.isDirect', { ...SNAPSHOT, kind: 'c2c', isDirect: true }), true);
  assert.equal(evalPluginFilter("session.isDirect && session.guildId === ''", { ...SNAPSHOT, kind: 'c2c', isDirect: true }), true);
});

test('求值：isCommand / command 小写敏感', () => {
  assert.equal(evalPluginFilter("session.isCommand && session.command === 'help'", { ...SNAPSHOT, isCommand: true, command: 'help' }), true);
  assert.equal(evalPluginFilter("session.command === 'Help'", { ...SNAPSHOT, isCommand: true, command: 'help' }), false);
  assert.equal(evalPluginFilter("session.command.startsWith('he')", { ...SNAPSHOT, isCommand: true, command: 'help' }), true);
});

test('求值：level 边界 0/1/2/3/10/9999', () => {
  for (const level of [0, 1, 2, 3, 10, 9999]) {
    assert.equal(evalPluginFilter('session.level === ' + level, { level }), true);
  }
  assert.equal(evalPluginFilter('session.level <= 1', { level: 0 }), true);
  assert.equal(evalPluginFilter('session.level <= 1', { level: 1 }), true);
  assert.equal(evalPluginFilter('session.level <= 1', { level: 2 }), false);
  assert.equal(evalPluginFilter('session.level >= 10', { level: 9999 }), true);
  assert.equal(evalPluginFilter('session.level === 9999', { level: 9999 }), true);
});

test('求值：isOwner 与 mentioned', () => {
  assert.equal(evalPluginFilter('session.isOwner', { isOwner: true }), true);
  assert.equal(evalPluginFilter('session.isOwner', { isOwner: false }), false);
  assert.equal(evalPluginFilter('session.mentioned', { mentioned: true }), true);
  assert.equal(evalPluginFilter('!session.mentioned', { mentioned: false }), true);
});

test('求值：缺字段使用确定性默认值', () => {
  const empty = {};
  assert.equal(evalPluginFilter("session.kind === ''", empty), true);
  assert.equal(evalPluginFilter('session.isDirect === false', empty), true);
  assert.equal(evalPluginFilter("session.chatId === ''", empty), true);
  assert.equal(evalPluginFilter("session.groupId === ''", empty), true);
  assert.equal(evalPluginFilter("session.guildId === ''", empty), true);
  assert.equal(evalPluginFilter("session.channelId === ''", empty), true);
  assert.equal(evalPluginFilter("session.userId === ''", empty), true);
  assert.equal(evalPluginFilter("session.botId === ''", empty), true);
  assert.equal(evalPluginFilter('session.isCommand === false', empty), true);
  assert.equal(evalPluginFilter("session.command === ''", empty), true);
  assert.equal(evalPluginFilter('session.level === 9999', empty), true);
  assert.equal(evalPluginFilter('session.isOwner === false', empty), true);
  assert.equal(evalPluginFilter('session.mentioned === false', empty), true);
  assert.equal(evalPluginFilter("session.groupId === ''", undefined), true);
  assert.equal(evalPluginFilter("session.groupId === ''", null), true);
});

test('求值：字段类型不符时回落默认值不抛错', () => {
  const weird = { kind: 123, isDirect: 'yes', level: '0', groupId: null, botId: {} };
  assert.equal(evalPluginFilter("session.kind === ''", weird), true);
  assert.equal(evalPluginFilter('session.isDirect === false', weird), true);
  assert.equal(evalPluginFilter('session.level === 9999', weird), true);
  assert.equal(evalPluginFilter("session.groupId === ''", weird), true);
  assert.equal(evalPluginFilter("session.botId === ''", weird), true);
});

// ---------------------------------------------------------------------------
// 求值-边界
// ---------------------------------------------------------------------------

test('求值：相等语义（布尔优先、双侧数字数值、其余字符串）', () => {
  assert.equal(evalPluginFilter('session.isOwner == 1', { isOwner: true }), true);
  assert.equal(evalPluginFilter('session.isOwner == 0', { isOwner: false }), true);
  assert.equal(evalPluginFilter('session.isOwner === true', { isOwner: true }), true);
  assert.equal(evalPluginFilter("session.level === '1'", { level: 1 }), true);
  assert.equal(evalPluginFilter("session.level == '10'", { level: 10 }), true);
  assert.equal(evalPluginFilter("session.level === '10'", { level: 10 }), true);
  assert.equal(evalPluginFilter("session.level !== '10'", { level: 10 }), false);
  assert.equal(evalPluginFilter("session.groupId === '123'", { groupId: '123' }), true);
  assert.equal(evalPluginFilter("'1' == 1", {}), true);
  assert.equal(evalPluginFilter("true == 1", {}), true);
  assert.equal(evalPluginFilter("false == 0", {}), true);
});

test('求值：有序比较数字串走数值', () => {
  assert.equal(evalPluginFilter("session.groupId > '9'", { groupId: '10' }), true);
  assert.equal(evalPluginFilter("session.groupId < '9'", { groupId: '10' }), false);
  assert.equal(evalPluginFilter("10 > '9'", {}), true);
  assert.equal(evalPluginFilter('session.level >= 10', { level: 10 }), true);
  assert.equal(evalPluginFilter("session.groupId > ' 9 '", { groupId: '10' }), true);
  assert.equal(evalPluginFilter("session.groupId <= '10'", { groupId: '10' }), true);
});

test('求值：有序比较非数字走 UTF-16 码点，不依赖 locale', () => {
  assert.equal(evalPluginFilter("session.userId < 'z'", { userId: 'a' }), true);
  assert.equal(evalPluginFilter("session.userId < 'z'", { userId: 'ä' }), false);
  assert.equal(evalPluginFilter("'Z' < 'a'", {}), true);
  assert.equal(evalPluginFilter("'10' < '1a'", {}), true);
  assert.equal(evalPluginFilter("'a' > 'A'", {}), true);
  assert.equal(evalPluginFilter("'abc' < 'abd'", {}), true);
  assert.equal(evalPluginFilter("'中文' > '中'", {}), true);
});

test('求值：字符串方法大小写敏感、中文/emoji 与参数 String()', () => {
  assert.equal(evalPluginFilter("session.groupId.startsWith('ab')", { groupId: 'Abc' }), false);
  assert.equal(evalPluginFilter("session.groupId.includes('中文')", { groupId: '你好中文👍' }), true);
  assert.equal(evalPluginFilter("session.groupId.endsWith('👍')", { groupId: '你好👍' }), true);
  assert.equal(evalPluginFilter("session.groupId.startsWith('你好')", { groupId: '你好👍' }), true);
  assert.equal(evalPluginFilter('session.groupId.includes(23)', { groupId: '123' }), true);
  assert.equal(evalPluginFilter('session.level.startsWith(1)', { level: 123 }), true);
});

test('求值：数组 .includes 用 equalValues 与空数组', () => {
  assert.equal(evalPluginFilter('[].includes(\'x\')', {}), false);
  assert.equal(evalPluginFilter("[1,'1'].includes(session.level)", { level: 1 }), true);
  assert.equal(evalPluginFilter("[1,'1'].includes(session.level)", { level: 2 }), false);
  assert.equal(evalPluginFilter('[true].includes(1)', {}), true);
  assert.equal(evalPluginFilter('[0].includes(false)', {}), true);
  assert.equal(evalPluginFilter("['a','b'].includes(session.command)", { command: 'b' }), true);
});

test('求值：数组上非 includes 方法返回 false', () => {
  assert.equal(evalPluginFilter("[1,2].startsWith('1')", {}), false);
  assert.equal(evalPluginFilter("[1,2].endsWith('2')", {}), false);
});

test('求值：toBool 按 JS truthy', () => {
  assert.equal(evalPluginFilter('session.level', { level: 0 }), false);
  assert.equal(evalPluginFilter('session.level', { level: 1 }), true);
  assert.equal(evalPluginFilter('session.level', { level: 9999 }), true);
  assert.equal(evalPluginFilter('session.groupId', { groupId: '' }), false);
  assert.equal(evalPluginFilter('session.groupId', { groupId: '0' }), true);
  assert.equal(evalPluginFilter('!session.isOwner', { isOwner: true }), false);
  assert.equal(evalPluginFilter('!session.isOwner', { isOwner: false }), true);
});

test('求值：&& 与 || 短路语义', () => {
  assert.equal(evalPluginFilter('false && true', {}), false);
  assert.equal(evalPluginFilter('true || false', {}), true);
  assert.equal(evalPluginFilter('true && false || true', {}), true);
  assert.equal(evalPluginFilter('false && (true || true)', {}), false);
  assert.equal(evalPluginFilter("session.isCommand && session.command === 'x'", { isCommand: false, command: 'x' }), false);
});

test('求值：非法表达式/未知 AST 返回 false（不抛）', () => {
  assert.equal(evalPluginFilter('process.exit(1)', {}), false);
  assert.equal(evalPluginFilter('session.foo', {}), false);
  assert.equal(evalPluginFilter('', {}), false);
  assert.equal(evalPluginFilter(123, {}), false);
  assert.equal(evalPluginFilter(null, {}), false);
  assert.equal(evalPluginFilter({ type: 'field', field: '__proto__' }, {}), false);
  assert.equal(evalPluginFilter({ type: 'weird' }, {}), false);
});

test('求值：snapshot getter 抛错被防御性捕获返回 false', () => {
  const evil = {};
  Object.defineProperty(evil, 'isOwner', {
    enumerable: true,
    get() {
      throw new Error('boom');
    },
  });
  assert.equal(evalPluginFilter('session.isOwner', evil), false);
});

// ---------------------------------------------------------------------------
// describe
// ---------------------------------------------------------------------------

test('describe：中文可读条件与示例格式', () => {
  const res = describePluginFilter('session.level <= 1');
  assert.equal(res.ok, true);
  assert.equal(res.description, '等级 ≤ 1');

  const res2 = describePluginFilter("session.level <= 1 || session.groupId === '123' && session.isCommand");
  assert.equal(res2.ok, true);
  assert.equal(res2.description, "等级 ≤ 1 或 (群号 等于 '123' 且 是否命令 为真)");
});

test('describe：布尔等值、否定、方法与数组', () => {
  assert.equal(describePluginFilter('session.isOwner === true').description, '是否主人 为真');
  assert.equal(describePluginFilter('session.isOwner === false').description, '是否主人 为假');
  assert.equal(describePluginFilter('session.isOwner !== true').description, '是否主人 为假');
  assert.equal(describePluginFilter('!session.mentioned').description, '非(是否被 @ 为真)');
  assert.equal(
    describePluginFilter("session.groupId.startsWith('a') && session.userId.endsWith('1')").ok,
    true
  );
  assert.match(describePluginFilter("session.groupId.startsWith('a')").description, /群号 以 'a' 开头/);
  assert.equal(describePluginFilter("['1','2'].includes(session.groupId)").description, "['1'、'2'] 包含 群号");
  assert.equal(describePluginFilter('session.level > 1').description, '等级 > 1');
  assert.equal(describePluginFilter('session.level >= 1').description, '等级 ≥ 1');
});

test('describe：接受已编译 AST 且与字符串一致', () => {
  const expr = "session.kind === 'group' && !session.isDirect";
  const fromStr = describePluginFilter(expr);
  const fromAst = describePluginFilter(compilePluginFilter(expr));
  assert.deepEqual(fromAst, fromStr);
  assert.match(fromStr.description, /会话类型 等于 'group'/);
  assert.match(fromStr.description, /且 非/);
});

test('describe：未知/非法输入返回空描述 + 错误', () => {
  for (const bad of ['session.foo', '', null, 123, { type: 'weird' }]) {
    const res = describePluginFilter(bad);
    assert.equal(res.ok, false);
    assert.equal(res.description, '');
    assert.equal(typeof res.error, 'string');
    assert.equal(typeof res.pos, 'number');
  }
});

test('describe：字符串转义与 emoji 输出稳定', () => {
  const res = describePluginFilter("session.command === 'it\\'s'");
  assert.equal(res.ok, true);
  assert.match(res.description, /命令名 等于 'it\\'s'/);
  const emoji = describePluginFilter("session.groupId.endsWith('👍')");
  assert.equal(emoji.ok, true);
  assert.match(emoji.description, /👍/);
});

// ---------------------------------------------------------------------------
// matchesPluginFilter
// ---------------------------------------------------------------------------

test('matches：空配置/空表达式恒放行', () => {
  for (const cfg of [undefined, null, {}, { expression: '' }, { expression: '   ' }, { expression: '```\n```' }]) {
    assert.equal(matchesPluginFilter(cfg, SNAPSHOT), true);
  }
});

test('matches：按表达式求值，非法表达式 fail-closed', () => {
  assert.equal(matchesPluginFilter({ expression: "session.groupId === '123'" }, { groupId: '123' }), true);
  assert.equal(matchesPluginFilter({ expression: "session.groupId === '999'" }, { groupId: '123' }), false);
  assert.equal(matchesPluginFilter({ expression: 'session.foo' }, SNAPSHOT), false);
  assert.equal(matchesPluginFilter({ expression: 123 }, SNAPSHOT), false);
  assert.equal(matchesPluginFilter({ expression: '```\nreturn session.level <= 1;\n```' }, { level: 0 }), true);
});

// ---------------------------------------------------------------------------
// normalizePluginFilters
// ---------------------------------------------------------------------------

test('normalize：合法项归一化、剥壳、prompt 截断 500', () => {
  const longPrompt = 'p'.repeat(600);
  const res = normalizePluginFilters({
    bili: { prompt: longPrompt, expression: '```js\nreturn session.groupId === \'1\';\n```' },
    douyin: { expression: ' session.isOwner ' },
  });
  assert.deepEqual(res.errors, []);
  assert.deepEqual(res.filters.bili, {
    prompt: 'p'.repeat(500),
    expression: "session.groupId === '1'",
  });
  assert.deepEqual(res.filters.douyin, { expression: 'session.isOwner' });
});

test('normalize：空/空白表达式视为清空，不报错不保留', () => {
  const res = normalizePluginFilters({
    a: { prompt: 'x', expression: '' },
    b: { expression: '   ' },
  });
  assert.deepEqual(res.filters, {});
  assert.deepEqual(res.errors, []);
});

test('normalize：非法项记录 pluginId/code/message/pos，不静默丢弃', () => {
  const res = normalizePluginFilters({
    good: { expression: 'session.level <= 1' },
    badField: { expression: 'session.foo' },
    badSyntax: { expression: "session.groupId === 'x" },
    tooLong: { expression: ' '.repeat(2001) },
    badPrompt: { prompt: 42, expression: 'true' },
    notObj: 'oops',
    missingExpr: { prompt: 'only' },
  });
  assert.deepEqual(res.filters, { good: { expression: 'session.level <= 1' } });
  const byId = Object.fromEntries(res.errors.map((e) => [e.pluginId, e]));
  assert.equal(byId.badField.code, 'unsupported_field');
  assert.equal(byId.badSyntax.code, 'syntax_error');
  assert.equal(byId.tooLong.code, 'expression_too_long');
  assert.equal(byId.badPrompt.code, 'bad_request');
  assert.equal(byId.notObj.code, 'bad_request');
  assert.equal(byId.missingExpr.code, 'bad_request');
  for (const e of res.errors) {
    assert.equal(typeof e.pluginId, 'string');
    assert.equal(typeof e.code, 'string');
    assert.equal(typeof e.message, 'string');
    assert.equal(typeof e.pos, 'number');
  }
});

test('normalize：非法 pluginId 拒绝', () => {
  const badIds = ['../evil', 'a/b', 'a\\b', '', 'a'.repeat(65), '-bad', '.hidden', 'a..b'];
  const raw = {};
  for (const id of badIds) raw[id] = { expression: 'true' };
  const res = normalizePluginFilters(raw);
  assert.deepEqual(res.filters, {});
  assert.equal(res.errors.length, badIds.length);
  for (const e of res.errors) {
    assert.equal(e.code, 'bad_request');
  }
});

test('normalize：非对象 raw 返回错误，null/undefined 为空', () => {
  for (const bad of [[], 'x', 123, true]) {
    const res = normalizePluginFilters(bad);
    assert.deepEqual(res.filters, {});
    assert.equal(res.errors.length, 1);
    assert.equal(res.errors[0].code, 'bad_request');
  }
  assert.deepEqual(normalizePluginFilters(null), { filters: {}, errors: [] });
  assert.deepEqual(normalizePluginFilters(undefined), { filters: {}, errors: [] });
});

test('normalize：原型污染键被拒绝且不污染原型', () => {
  const raw = JSON.parse('{"__proto__":{"expression":"true"},"ok":{"expression":"false"}}');
  const res = normalizePluginFilters(raw);
  assert.deepEqual(res.filters, { ok: { expression: 'false' } });
  assert.equal(res.errors.length, 1);
  assert.equal(({}).expression, undefined);
  assert.equal(Object.prototype.polluted, undefined);
});

// ---------------------------------------------------------------------------
// 缓存 / LRU
// ---------------------------------------------------------------------------

test('缓存：归一化后同表达式的 AST 复用，字符串结果不串味', () => {
  const wrapped = '```js\nreturn session.userId === \'cache-key-133\';\n```';
  const plain = " session.userId === 'cache-key-133' ";
  const a = compilePluginFilter(wrapped);
  const b = compilePluginFilter(plain);
  assert.strictEqual(a, b);

  const t = compilePluginFilter('true');
  const f = compilePluginFilter('false');
  assert.notStrictEqual(t, f);
  assert.equal(evalPluginFilter(t, {}), true);
  assert.equal(evalPluginFilter(f, {}), false);
  const field = compilePluginFilter('session.isOwner');
  assert.equal(evalPluginFilter(field, { isOwner: true }), true);
  assert.equal(evalPluginFilter(field, { isOwner: false }), false);
});

test('缓存：LRU 容量上限 200，超限淘汰最旧', () => {
  const statsBefore = getPluginFilterCacheStats();
  assert.equal(statsBefore.capacity, 200);
  for (let i = 0; i < 260; i++) {
    compilePluginFilter(`session.groupId === 'lru-${i}'`);
  }
  const stats = getPluginFilterCacheStats();
  assert.equal(stats.size, 200);
  assert.equal(stats.capacity, 200);
  // 仍可正常重新编译并求值
  const fresh = compilePluginFilter("session.groupId === 'lru-259'");
  assert.equal(evalPluginFilter(fresh, { groupId: 'lru-259' }), true);
  assert.equal(getPluginFilterCacheStats().size, 200);
});

// ---------------------------------------------------------------------------
// 安全
// ---------------------------------------------------------------------------

test('安全：源码静态扫描无动态代码求值 / 动态正则 / 运行时 import / localeCompare', () => {
  const files = [
    path.join(ROOT, 'ts-src', 'plugin-filter-expr.ts'),
    path.join(ROOT, 'src', 'plugin-filter-expr.js'),
  ];
  const forbidden = [
    'ev' + 'al(',
    'new ' + 'Func' + 'tion',
    'new ' + 'Reg' + 'Exp(',
    'local' + 'eCompare',
  ];
  for (const file of files) {
    const src = fs.readFileSync(file, 'utf8');
    for (const token of forbidden) {
      assert.equal(src.includes(token), false, `${path.basename(file)} 不应包含 ${token}`);
    }
    assert.equal(/^\s*import\s/m.test(src), false, `${path.basename(file)} 不应有运行时 import`);
    assert.equal(/\brequire\s*\(/.test(src), false, `${path.basename(file)} 不应有 require`);
  }
});

test('安全：注入串全部拒绝且带 code/pos', () => {
  const injections = [
    'process.exit(1)',
    'session.constructor.constructor("return process")()',
    'session.constructor["constructor"]',
    'session["group"]',
    'session.groupId["constructor"]',
    'globalThis["process"]',
    'this["constructor"]',
    "Function('return 1')()",
    'new RegExp(".*")',
    '/.*/',
    'session.groupId.match(/a/)',
    '`${process.exit(1)}`',
    'session.command = "x"',
    'if (true) { process.exit(1) }',
  ];
  for (const expr of injections) {
    const res = validatePluginFilterExpression(expr);
    assert.equal(res.ok, false, expr);
    assert.equal(typeof res.error, 'string');
    assert.equal(typeof res.message, 'string');
    assert.equal(typeof res.pos, 'number');
    assert.equal(evalPluginFilter(expr, SNAPSHOT), false);
  }
});

test('安全：随机 fuzz 1000 例（固定种子）不抛错、返回结构稳定', () => {
  let seed = 0x1337;
  const rnd = () => {
    seed |= 0;
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  const pieces = [
    'session', '.', 'groupId', 'foo', 'includes', 'startsWith', 'endsWith',
    '===', '==', '!==', '!=', '<', '>', '<=', '>=', '&&', '||', '!',
    '(', ')', '[', ']', ',', 'true', 'false', '0', '1', '10', '1.5',
    "'a'", '"b"', "'", '\\', ';', 'return', 'if', '`', '/', ' ', '\n',
    '?', ':', '{', '}', '@', '#', '中', '👍', '``', '```',
  ];
  const snap = { kind: 'group', groupId: '123', level: 1, isCommand: true, command: 'help', userId: 'u', botId: 'b' };
  for (let i = 0; i < 1000; i++) {
    let expr = '';
    const count = Math.floor(rnd() * 24);
    for (let k = 0; k < count; k++) {
      expr += pieces[Math.floor(rnd() * pieces.length)];
    }
    const v = validatePluginFilterExpression(expr);
    assert.equal(typeof v.ok, 'boolean');
    if (v.ok) {
      assert.equal(typeof v.expression, 'string');
    } else {
      assert.equal(typeof v.error, 'string');
      assert.equal(typeof v.message, 'string');
      assert.equal(typeof v.pos, 'number');
      assert.ok(v.pos >= 0);
    }
    let evaluated;
    assert.doesNotThrow(() => {
      evaluated = evalPluginFilter(expr, snap);
    });
    assert.equal(typeof evaluated, 'boolean');
    assert.equal(typeof matchesPluginFilter({ expression: expr }, snap), 'boolean');
    const d = describePluginFilter(expr);
    assert.equal(typeof d.ok, 'boolean');
    if (d.ok) {
      assert.equal(typeof d.description, 'string');
      assert.ok(d.description.length > 0);
    } else {
      assert.equal(d.description, '');
      assert.equal(typeof d.error, 'string');
      assert.equal(typeof d.pos, 'number');
    }
    try {
      const ast = compilePluginFilter(expr);
      assert.equal(typeof ast, 'object');
    } catch (err) {
      assert.equal(typeof err.message, 'string');
    }
  }
});

// ---------------------------------------------------------------------------
// 性能
// ---------------------------------------------------------------------------

test('性能：256 节点求值 10 万次单次 < 0.1ms', () => {
  const expr = ['!false', ...Array(127).fill('true')].join(' && ');
  const ast = compilePluginFilter(expr);
  assert.equal(evalPluginFilter(ast, {}), true);
  const start = process.hrtime.bigint();
  let sum = 0;
  for (let i = 0; i < 100000; i++) {
    if (evalPluginFilter(ast, { isOwner: false })) sum++;
  }
  const elapsedMs = Number(process.hrtime.bigint() - start) / 1e6;
  assert.equal(sum, 100000);
  const perEval = elapsedMs / 100000;
  assert.ok(perEval < 0.1, `单次求值 ${perEval}ms 应 < 0.1ms`);
});

test('性能：解析 1 万次（缓存命中/未命中）不至于超时', () => {
  const hotExpr = "session.groupId === 'hot'";
  compilePluginFilter(hotExpr);
  const startHit = process.hrtime.bigint();
  for (let i = 0; i < 5000; i++) {
    compilePluginFilter(hotExpr);
  }
  const hitMs = Number(process.hrtime.bigint() - startHit) / 1e6;
  assert.ok(hitMs < 1000, `5000 次缓存命中耗时 ${hitMs}ms`);

  const startMiss = process.hrtime.bigint();
  for (let i = 0; i < 5000; i++) {
    compilePluginFilter(`session.groupId === 'miss-${i}'`);
  }
  const missMs = Number(process.hrtime.bigint() - startMiss) / 1e6;
  assert.ok(missMs < 5000, `5000 次缓存未命中解析耗时 ${missMs}ms`);
  assert.equal(getPluginFilterCacheStats().size, 200);
});
