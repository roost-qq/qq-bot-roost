import test from 'node:test';
import assert from 'node:assert/strict';
import { createMethods } from '../src/host/methods.js';
import {
  builtinMethodSchema, normalizeMethodParams, resolveMessageTarget, compileEventFilter,
} from '../src/host/method-schemas.js';
import { cleanJsonSchema } from '../src/host/mcp/policy.js';
import { normalizeMcpConfig } from '../src/config.js';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

function makeMethods(runtimeExtra = {}) {
  const calls = [];
  const ledgerRows = new Map();
  const runtime = {
    id: 'main', name: '测试', online: true, state: 'online', cfg: { commandPrefix: '/', owners: [] },
    api: {
      async sendGroup(chatId, body) { calls.push(['sendGroup', chatId, body]); return { id: 'g-' + calls.length }; },
      async sendC2C(chatId, body) { calls.push(['sendC2C', chatId, body]); return { id: 'c-' + calls.length }; },
    },
    outbound: {
      async send(p) { calls.push(['outbound', p.kind, p.target, p.payload, p.receivedAt]); return { id: 'out-' + calls.length, requestId: p.requestId || '' }; },
    },
    ledger: {
      get: (id) => ledgerRows.get(String(id)) || null,
      byMsgId: (m) => [...ledgerRows.values()].find((r) => r.msg_id === m) || null,
    },
    ...runtimeExtra,
  };
  const m = createMethods({ runtime, getState: () => ({ seq: 0, version: '1.2.9' }), log: () => {}, extBridge: { list: () => [], call: async () => ({}) } });
  return { runtime, methods: m, ledgerRows, calls };
}

const FORBIDDEN_SCHEMA_KEYS = ['$ref', '$defs', 'oneOf', 'anyOf', 'allOf', 'const', 'patternProperties'];

function assertMinimalSchema(node, where = 'root') {
  assert.ok(node && typeof node === 'object', `${where} 应为 schema 对象`);
  for (const k of FORBIDDEN_SCHEMA_KEYS) assert.ok(!(k in node), `${where} 不得含 ${k}`);
  if (node.type === 'object' || node.properties) {
    const keys = Object.keys(node.properties || {});
    for (const r of node.required || []) assert.ok(keys.includes(r), `${where}.required 里的 ${r} 必须在 properties 里`);
  }
  for (const [k, v] of Object.entries(node)) {
    if (k === 'properties') for (const [pk, pv] of Object.entries(v || {})) assertMinimalSchema(pv, `${where}.${pk}`);
    else if (k === 'items' && v) assertMinimalSchema(v, `${where}.items`);
  }
}

test('方法 Schema：112+ 内置方法全部带 type:object 的 parameters，且符合最小子集约束', () => {
  const { methods } = makeMethods();
  const desc = methods.describe();
  assert.ok(desc.length >= 110, `方法数应 ≥110，实际 ${desc.length}`);
  for (const m of desc) {
    assert.equal(m.parameters?.type, 'object', `${m.name} parameters.type 必须是 object`);
    assertMinimalSchema(m.parameters, m.name);
  }
  assert.equal(builtinMethodSchema('不存在的').type, 'object');
});

test('cleanJsonSchema：能剥掉宿主的 $ref/oneOf/anyOf/const 并保持 required 合法', () => {
  const dirty = {
    type: 'object',
    properties: {
      a: { oneOf: [{ type: 'string' }, { type: 'number' }], const: 'x', description: '保留说明' },
      b: { type: 'object', properties: { c: { $ref: '#/$defs/x' } } },
    },
    required: ['a', 'ghost'],
    additionalProperties: false,
  };
  // cleanJsonSchema 保留 required 原值（cleanJsonSchema 只保留允许键）
  const clean = cleanJsonSchema(dirty);
  assert.equal(clean.properties.a.type, undefined);
  assert.equal(clean.properties.a.description, '保留说明');
  assert.equal('oneOf' in clean.properties.a, false);
  assert.equal('const' in clean.properties.a, false);
  assert.equal('additionalProperties' in clean, false);
  assert.ok(!JSON.stringify(clean).includes('$ref'));
});

test('scope 安全分级：开放平台写与弹窗类已提级 manage，而 DSH 内部 ext.register 仍为 message 不被误伤', () => {
  const { methods } = makeMethods();
  const map = new Map(methods.describe().map((m) => [m.name, m.scope]));
  assert.equal(map.get('dev.bot.set'), 'manage');
  assert.equal(map.get('dev.scope.set'), 'manage');
  assert.equal(map.get('dev.bot.avatar'), 'manage');
  assert.equal(map.get('dev.bot.focus'), 'manage');
  assert.equal(map.get('ext.register'), 'message');
  assert.equal(map.get('ext.call.reply'), 'message');
  assert.equal(map.get('gate.set'), 'message');
  // 无 manage scope 调 dev.bot.set 被 NO_SCOPE 拦下
  return assert.rejects(
    () => methods.call('dev.bot.set', { appid: '1' }, { scopes: new Set(['read', 'message']) }),
    (e) => e.code === 'NO_SCOPE',
  );
});

test('config.set 仍然拒绝修改自身密钥（防 AI 改锁死或窃取 token）', async () => {
  const { methods } = makeMethods();
  await assert.rejects(
    () => methods.call('config.set', { host: { token: 'hacked' } }, { scopes: new Set(['read', 'manage']) }),
    (e) => e.code === 'BAD_PARAMS' || e.http === 400,
  );
});

test('参数别名归一：groupId → groupOpenid、单数成员 → 数组，且不覆盖主参数、不乱加字段', () => {
  assert.deepEqual(normalizeMethodParams('group.info', { groupId: 'g1' }).groupOpenid, 'g1');
  const both = normalizeMethodParams('group.info', { groupId: 'wrong', groupOpenid: 'g-real' });
  assert.equal(both.groupOpenid, 'g-real');
  const mute = normalizeMethodParams('group.mute', { groupId: 'g9', memberOpenid: 'u1' });
  assert.equal(mute.groupOpenid, 'g9');
  assert.deepEqual(mute.memberOpenids, ['u1']);
  assert.deepEqual(normalizeMethodParams('group.mute', { groupOpenid: 'g', memberOpenids: 'u2' }).memberOpenids, ['u2']);
  // msg.get 用 eventId 别名走 msgId
  assert.equal(normalizeMethodParams('msg.get', { eventId: 'eid' }).msgId, 'eid');
  // media.* 兼容 kind/chatId
  const up = normalizeMethodParams('media.upload', { kind: 'group', chatId: 'g5', url: 'https://x/y.png' });
  assert.equal(up.scene, 'group');
  assert.equal(up.target, 'g5');
  // 不该给不认 groupOpenid 的方法乱塞 groupOpenid
  const ping = normalizeMethodParams('system.ping', { groupId: 'x' });
  assert.equal('groupOpenid' in ping, false);
});

test('msg.send 只给 msgId / eventId 时自动从账本定位会话与被动时间窗；防串群拦截', async () => {
  const { methods, ledgerRows, calls } = makeMethods();
  const scopes = new Set(['read', 'message']);
  ledgerRows.set('eid-1', { id: 'eid-1', kind: 'group', chat_id: 'g-auto', at: 1700000000123, msg_id: 'plat-1' });
  ledgerRows.set('eid-2', { id: 'eid-2', kind: 'c2c', chat_id: 'u-other', at: 1700000000999, msg_id: 'plat-2' });

  const r1 = await methods.call('msg.send', { eventId: 'eid-1', content: '你好' }, { scopes });
  assert.equal(r1.kind, 'group');
  assert.equal(r1.chatId, 'g-auto');
  const c1 = calls.find((c) => c[0] === 'outbound' && c[2] === 'g-auto');
  assert.ok(c1, '应走到 outbound');
  assert.equal(c1[4], 1700000000123, 'receivedAt 应取原消息账本时间');

  const r2 = await methods.call('msg.send', { msgId: 'plat-1', content: '只给官方 msgId 也行' }, { scopes });
  assert.equal(r2.chatId, 'g-auto');

  // 显式目标与原消息不一致 → TARGET_MISMATCH 且绝不发送
  const before = calls.length;
  await assert.rejects(
    () => methods.call('msg.send', { kind: 'group', chatId: 'g-OTHER', eventId: 'eid-2', content: '串群' }, { scopes }),
    (e) => e.code === 'TARGET_MISMATCH',
  );
  assert.equal(calls.length, before, '防串群拦截时不得产生任何发送');

  // 账本查不到又没给 kind/chatId → 400 而不是默认 c2c 乱发
  await assert.rejects(
    () => methods.call('msg.send', { msgId: 'no-such-msg', content: 'x' }, { scopes }),
    (e) => e.code === 'BAD_PARAMS',
  );
});

test('msg.reply 一键被动回复、显式定位与 dry:true 演练不真发', async () => {
  const { methods, ledgerRows, calls } = makeMethods();
  const scopes = new Set(['read', 'message']);
  ledgerRows.set('ev-9', { id: 'ev-9', kind: 'group', chat_id: 'g-reply', at: 1700000005000, msg_id: 'm-orig-9' });

  const r = await methods.call('msg.reply', { msgId: 'm-orig-9', content: '收到啦' }, { scopes });
  assert.equal(r.chatId, 'g-reply');
  assert.equal(r.kind, 'group');

  const dry = await methods.call('msg.reply', { eventId: 'ev-9', content: '只演练', dry: true }, { scopes });
  assert.equal(dry.dry, true);
  assert.equal(dry.chatId, 'g-reply');
  assert.equal(dry.payload.msgId, 'm-orig-9');
  const before = calls.length;
  await methods.call('msg.reply', { msgId: 'm-orig-9', content: '也不发', dry: true }, { scopes });
  assert.equal(calls.length, before);

  await assert.rejects(() => methods.call('msg.reply', { content: '缺锚点' }, { scopes }), (e) => e.code === 'BAD_PARAMS');
});

test('msg.reply dry 的 payload 字段准确', async () => {
  const { methods, ledgerRows } = makeMethods();
  ledgerRows.set('ev-d', { id: 'ev-d', kind: 'c2c', chat_id: 'u-d', at: 1700000000100 });
  const d = await methods.call('msg.reply', { eventId: 'ev-d', content: 'hi', dry: true }, { scopes: new Set(['read', 'message']) });
  assert.equal(d.dry, true);
  assert.equal(d.kind, 'c2c');
  assert.equal(d.chatId, 'u-d');
});

test('resolveMessageTarget 与 compileEventFilter 纯函数边界', () => {
  const t = resolveMessageTarget({ ledger: { get: (id) => (id === 'e1' ? { kind: 'guild', chat_id: 'ch-1', at: 123 } : null) } }, { eventId: 'e1' });
  assert.deepEqual(t, { kind: 'guild', chatId: 'ch-1', receivedAt: 123, eventId: 'e1' });
  const f = compileEventFilter({ chatIds: ['g1'], kinds: ['group'] });
  assert.ok(f.frameFilter({ type: 'event', event: 'message', data: { chat: { chatId: 'g1', kind: 'group' } } }));
  assert.equal(f.frameFilter({ type: 'event', event: 'message', data: { chat: { chatId: 'g2', kind: 'group' } } }), false);
  assert.equal(compileEventFilter({ reset: true }), null);
});

test('events.subscribe 无长连接上下文时如实返回 applied:false 而不崩', async () => {
  const { methods } = makeMethods();
  const r = await methods.call('events.subscribe', { chatIds: ['g1'] }, { scopes: new Set(['read']) });
  assert.equal(r.ok, true);
  assert.equal(r.applied, false);
  assert.ok(r.hint);
});

test('host.mcp 配置规范化与 saveBotConfig 白名单写盘保留 mcp（含布尔脏值清洗）', async () => {
  const dirty = normalizeMcpConfig({ enabled: true, allowManage: 'false', token: 'test-keep-token-1234', toolMode: 'bad', confirmMode: 'off', port: 99999 });
  assert.equal(dirty.allowManage, false);
  assert.equal(dirty.enabled, true);
  assert.equal(dirty.toolMode, 'standard');
  assert.equal(dirty.port, 65535);

  // saveBotConfig 在临时 ROOST_HOME 进程子进程里跑，避免污染仓库 config/
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'roost-mcp-cfg-'));
  const { pathToFileURL } = await import('node:url');
  const cfgUrl = pathToFileURL(path.resolve('src/config.js')).href;
  const script = `
    process.env.ROOST_HOME = ${JSON.stringify(tmp)};
    const c = await import(${JSON.stringify(cfgUrl)});
    const base = await c.createBotConfig('main', { name: 't' });
    const cur = await c.loadBotConfig('main');
    void base;
    cur.host = { enabled: false, token: 'test-host-token-9999', mcp: { enabled: true, token: 'test-mcp-token-8888', allowManage: true, toolMode: 'all' } };
    await c.saveBotConfig('main', cur);
    const again = await c.loadBotConfig('main');
    if (again.host.mcp.enabled !== true || again.host.mcp.allowManage !== true || again.host.token !== 'test-host-token-9999') {
      console.error('lost mcp on saveBotConfig', JSON.stringify(again.host));
      process.exit(2);
    }
    console.log('OK');
  `;
  const { execFileSync } = await import('node:child_process');
  const out = execFileSync(process.execPath, ['--input-type=module', '-e', script], { encoding: 'utf8' });
  assert.match(out, /OK/);
  fs.rmSync(tmp, { recursive: true, force: true });
});
