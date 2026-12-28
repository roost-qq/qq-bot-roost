/**
 * 4.6 互动召回 is_wakeup：跨仓透传与额度隔离。
 *
 * 官方口径：用户主动对话后 30 天内，当天 / 1–3 天 / 3–7 天 / 7–30 天
 * 四个窗口各 1 条；用 is_wakeup 字段声明。它不是普通主动推送，
 * 不该被本地「每日主动条数」拦住（上游 dsh-roost 按窗口记账）。
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { buildSendPayload, QQApi, normalizeSuggestPrompt } from '../src/api.js';
import { Outbound } from '../src/outbound.js';

function rig(dailyActive = 0) {
  const sent = [];
  const api = {
    async sendGroup(target, body) { sent.push({ kind: 'group', target, body }); return { id: 'm1' }; },
    async sendC2C(target, body) { sent.push({ kind: 'c2c', target, body }); return { id: 'm2' }; },
  };
  const dir = mkdtempSync(path.join(tmpdir(), 'roost-wake-'));
  const ob = new Outbound({
    api,
    cfg: { outbound: { dryRun: false, perSec: 100, dailyActive, activePerMinute: 100 } },
    isOnline: () => true,
    quotaFile: path.join(dir, 'quota.json'),
  });
  return {
    ob, sent,
    done: () => rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 }),
  };
}

test('buildSendPayload：isWakeup 才写 is_wakeup，不带就不写', () => {
  const plain = buildSendPayload({ content: '你好' });
  assert.equal(plain.is_wakeup, undefined, '普通消息不能带这个声明');
  const wake = buildSendPayload({ content: '好久不见', isWakeup: true });
  assert.equal(wake.is_wakeup, true);
  assert.equal(wake.content, '好久不见');
  /** 和 msgId 一起给也不冲突（官方说带它就不校验 msg_id 有效期） */
  const both = buildSendPayload({ content: '嗯', msgId: 'm1', msgSeq: 1, isWakeup: true }, () => 1);
  assert.equal(both.is_wakeup, true);
  assert.equal(both.msg_id, 'm1');
});

test('出站：本地日额度用完时，普通主动被拦，互动召回仍能发', async (t) => {
  const r = rig(0);
  t.after(r.done);
  await assert.rejects(
    r.ob.send({ kind: 'c2c', target: 'u1', chatKey: 'c2c:u1', payload: { content: '普通主动' } }),
    /额度已用完/,
    '普通主动消息必须被日额度拦住',
  );
  const out = await r.ob.send({ kind: 'c2c', target: 'u1', chatKey: 'c2c:u1', payload: { content: '好久不见', isWakeup: true } });
  assert.ok(out.raw, '正常出站返回 raw，不是 dry 的 ok');
  assert.equal(r.sent.length, 1);
  assert.equal(r.sent[0].body.isWakeup, true, '字段要一路带到 api');
});

test('出站：互动召回不占本地主动额度，也不在失败时误退额度', async (t) => {
  const r = rig(2);
  t.after(r.done);
  const before = await r.ob.quota.used('c2c:u1');
  const out = await r.ob.send({ kind: 'c2c', target: 'u1', chatKey: 'c2c:u1', payload: { content: '召回一句', isWakeup: true } });
  assert.ok(out.raw);
  assert.equal(await r.ob.quota.used('c2c:u1'), before, '不该扣普通主动额度');
  /** 普通主动仍会扣，证明不是「额度整体坏了」 */
  await r.ob.send({ kind: 'c2c', target: 'u1', chatKey: 'c2c:u1', payload: { content: '普通一句' } });
  assert.equal(await r.ob.quota.used('c2c:u1'), before + 1);
});

/* ---------------- 061 · suggest_prompt / force_verify_image_resource ---------------- */

test('buildSendPayload：默认输出与旧版逐字节一致（不出现新字段）', () => {
  const plain = buildSendPayload({ content: '你好' });
  assert.equal(JSON.stringify(plain), '{"msg_type":0,"content":"你好"}');
  const md = buildSendPayload({ markdown: { content: '**hi**' } }, () => 1);
  assert.equal(JSON.stringify(md), '{"msg_type":2,"content":"","markdown":{"content":"**hi**"}}');
});

test('suggest_prompt：只留字符串 text、最多 3 条、每条 20 字符截断、空数组不出字段', () => {
  assert.deepEqual(normalizeSuggestPrompt(null), []);
  assert.deepEqual(normalizeSuggestPrompt('x'), []);
  assert.equal(buildSendPayload({ content: 'hi', suggestPrompt: [] }).suggest_prompt, undefined);
  assert.equal(
    buildSendPayload({ content: 'hi', suggestPrompt: [{ text: '   ' }, { text: 123 }] }).suggest_prompt,
    undefined,
  );
  const long = '一二三四五六七八九十一二三四五六七八九十多出来的字';
  const p = buildSendPayload({
    content: 'hi',
    suggestPrompt: [{ text: long }, { text: '二' }, { text: '三' }, { text: '第四条应丢弃' }, { text: 5 }],
  });
  assert.equal(p.suggest_prompt.length, 3, '最多 3 条');
  assert.equal(p.suggest_prompt[0].text, '一二三四五六七八九十一二三四五六七八九十');
  assert.equal(Array.from(p.suggest_prompt[0].text).length, 20);
  assert.deepEqual(p.suggest_prompt[1], { text: '二' });
  assert.deepEqual(p.suggest_prompt[2], { text: '三' });
  assert.equal(Object.keys(p.suggest_prompt[0]).join(','), 'text', '只保留 text');
});

test('force_verify_image_resource：默认不出字段，显式 true/false 写入 markdown，不改入参对象', () => {
  const md = { content: '**md**' };
  const plain = buildSendPayload({ markdown: md });
  assert.equal('force_verify_image_resource' in plain.markdown, false);
  const on = buildSendPayload({ markdown: md, forceVerifyImageResource: true });
  assert.equal(on.markdown.force_verify_image_resource, true);
  assert.equal(on.markdown.content, '**md**');
  assert.equal('force_verify_image_resource' in md, false, '不能改调用方传入的对象');
  const off = buildSendPayload({ markdown: md, forceVerifyImageResource: false });
  assert.equal(off.markdown.force_verify_image_resource, false);
  // 字符串形态 markdown 无对象可挂，忽略
  const str = buildSendPayload({ markdown: '**md**', forceVerifyImageResource: true });
  assert.equal(str.markdown, '**md**');
  assert.equal(str.msg_type, 2);
  // 非布尔值不算显式传入，不写字段
  assert.equal('force_verify_image_resource' in buildSendPayload({ markdown: md, forceVerifyImageResource: 'false' }).markdown, false);
  // 非文本/Markdown 消息不追加 suggest_prompt（卡片 msg_type=8）
  const card = buildSendPayload({
    card: { type: 'tuwen', content: { title: 't', description: 'd', url: 'https://a/b', pic_url: 'https://a/c' } },
    suggestPrompt: [{ text: '不该出现' }],
  });
  assert.equal(card.msg_type, 8);
  assert.equal('suggest_prompt' in card, false);
});

test('QQApi：suggest_prompt 仅单聊透传，群聊剥离；流式仅 input_state=20 携带', async () => {
  const calls = [];
  const orig = globalThis.fetch;
  globalThis.fetch = async (url, init) => {
    calls.push({ url: String(url), body: init?.body ? JSON.parse(init.body) : null });
    return new Response(JSON.stringify({ id: 'ok' }), { status: 200, headers: { 'content-type': 'application/json' } });
  };
  try {
    const api = new QQApi({ tokenManager: { get: async () => 'tok', appId: 'app' }, baseUrl: 'https://api.bot.qq.com' });
    await api.sendC2C('U1', { content: 'hi', suggestPrompt: [{ text: '建议一' }, { text: '建议二' }] });
    assert.equal(calls[0].url, 'https://api.bot.qq.com/v2/users/U1/messages');
    assert.deepEqual(calls[0].body.suggest_prompt, [{ text: '建议一' }, { text: '建议二' }]);

    await api.sendGroup('G1', { content: 'hi', suggestPrompt: [{ text: '不该出现' }] });
    assert.equal(calls[1].url, 'https://api.bot.qq.com/v2/groups/G1/messages');
    assert.equal('suggest_prompt' in calls[1].body, false, '群聊不发 suggest_prompt');

    // 流式：input_state=10 传了也忽略
    await api.sendStreamMessage('U1', {
      contentRaw: '片1', index: 0, state: 10, msgId: 'm1', msgSeq: 1, suggestPrompt: [{ text: '忽略' }],
    });
    assert.equal(calls[2].body.input_state, 10);
    assert.equal('suggest_prompt' in calls[2].body, false);

    // 流式：input_state=20 结束片携带（state 与 inputState 两种写法都认）
    await api.sendStreamMessage('U1', {
      contentRaw: '完', index: 1, inputState: 20, msgId: 'm1', msgSeq: 1,
      suggestPrompt: [{ text: '问下一步' }, { text: '再问一次' }, { text: '第三条' }, { text: '第四条' }],
    });
    assert.equal(calls[3].body.input_state, 20);
    assert.equal(calls[3].body.suggest_prompt.length, 3);
    assert.deepEqual(calls[3].body.suggest_prompt[0], { text: '问下一步' });
  } finally {
    globalThis.fetch = orig;
  }
});
