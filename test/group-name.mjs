// 群名缓存：成功 / 无权限 / 普通失败 / 并发去重 / 负缓存后重试。
//
// 这条链路以前**零测试**：`grep fetchGroupNames test/` 一条都没有。
// 于是「错误码读错字段」这种 bug 活了很久——11253 被当成普通失败，每 30 秒重试
// 一次，正好撞上接口频控，而测试全绿。

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import assert from 'node:assert/strict';

/**
 * 数据目录必须指到临时目录：构造函数会建 GroupStore / reach / gate 这些文件。
 * DIRS 在模块加载时就算好了，所以要先设环境变量再动态 import。
 */
const HOME = fs.mkdtempSync(path.join(os.tmpdir(), 'roost-gn-'));
process.env.ROOST_HOME = HOME;

const { BotRuntime } = await import('../src/bot.js');

function makeBot(getGroupInfo) {
  const rt = new BotRuntime({
    cfg: { id: `t${Math.random().toString(36).slice(2, 8)}`, name: 't', appId: 'a', appSecret: 's' },
    globalCfg: {},
  });
  rt.calls = 0;
  /**
   * 默认关掉时间闸（30 QPS 口径的 40ms 间隔）。
   *
   * 单测不该被真实节奏拖慢：这里要验的是「并发 8」「负缓存」「去重」这些逻辑，
   * 时间闸本身由专门的用例设小值（25ms / 5ms）或恢复默认值去验。不关的话，
   * 10 个群的用例要跑近 0.4 秒，还会撞上 `fetchGroupNames` 的 1.5 秒超时。
   */
  rt.groupInfoGapMs = 0;
  rt.api = {
    getGroupInfo: async (id) => {
      rt.calls++;
      return getGroupInfo(id, rt.calls);
    },
  };
  return rt;
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

test('群名：拉到就缓存，TTL 10 分钟，第二次不再打接口', async () => {
  const rt = makeBot(async () => ({ group_name: '摸鱼群' }));
  await rt.fetchGroupNames(['G1']);

  assert.equal(rt.groupName('G1'), '摸鱼群');
  assert.equal(rt.calls, 1);
  assert.equal(rt.groupNames.get('G1').ttl, 10 * 60_000);

  await rt.fetchGroupNames(['G1']);
  assert.equal(rt.calls, 1, '缓存还在，不该再打接口');
});

test('群名：11253（无权限）缓存一天，别每 30 秒重试', async () => {
  const rt = makeBot(async () => {
    const e = new Error('no permission');
    e.qqCode = 11253;
    throw e;
  });
  await rt.fetchGroupNames(['G2']);

  assert.equal(rt.groupName('G2'), undefined, '拿不到就是没有名字（groupName 空名返回 undefined）');
  assert.equal(rt.groupNames.get('G2').ttl, 24 * 3600_000, '11253 要缓存一天');

  await rt.fetchGroupNames(['G2']);
  assert.equal(rt.calls, 1, '一天内不该重试');
});

test('群名：普通失败只缓存 30 秒，过点会重试（先失败后恢复能自愈）', async () => {
  let fail = true;
  const rt = makeBot(async () => {
    if (fail) throw new Error('网络抖了一下');
    return { group_name: '恢复了' };
  });

  await rt.fetchGroupNames(['G3']);
  assert.equal(rt.groupName('G3'), undefined);
  assert.equal(rt.groupNames.get('G3').ttl, 30_000, '普通失败不能缓存一天');

  // 把时间拨到 31 秒前，模拟冷却结束
  rt.groupNames.set('G3', { ...rt.groupNames.get('G3'), at: Date.now() - 31_000 });
  fail = false;
  await rt.fetchGroupNames(['G3']);
  assert.equal(rt.groupName('G3'), '恢复了');
  assert.equal(rt.calls, 2, '冷却结束应该重试一次');
});

test('群名：同一个群并发补名只打一次接口', async () => {
  const rt = makeBot(async () => {
    await sleep(20);
    return { group_name: '慢群' };
  });

  // 消息链路和面板会同时来一次，缓存写入在 await 之后 → 没有 in-flight 就会打两次
  await Promise.all([rt.fetchGroupNames(['G4']), rt.fetchGroupNames(['G4'])]);
  assert.equal(rt.calls, 1, 'in-flight 去重没生效');
  assert.equal(rt.groupName('G4'), '慢群');
});

test('群名：拉不到也不抛异常（消息链路不能被显示用的名字搞挂）', async () => {
  const rt = makeBot(async () => {
    throw new Error('接口 500');
  });
  await assert.doesNotReject(() => rt.fetchGroupNames(['G5']));
});

test('群名：空 id / 重复 id 不会打接口', async () => {
  const rt = makeBot(async () => ({ group_name: 'x' }));
  await rt.fetchGroupNames([]);
  await rt.fetchGroupNames(['', null, undefined]);
  assert.equal(rt.calls, 0);
});

test.after(() => {
  try {
    fs.rmSync(HOME, { recursive: true, force: true });
  } catch {}
});

test('群名：批量补名有并发上限（官方接口 30 QPS，仍要限制瞬时并发）', async () => {
  let inflight = 0;
  let peak = 0;
  const rt = makeBot(async (id) => {
    inflight++;
    peak = Math.max(peak, inflight);
    await sleep(10);
    inflight--;
    return { group_name: `群${id}` };
  });

  const ids = Array.from({ length: 10 }, (_, i) => `G${i}`);
  await rt.fetchGroupNames(ids, { timeoutMs: 3000 });

  assert.ok(peak <= 8, `并发峰值 ${peak} 超过上限 8`);
  assert.equal(rt.calls, 10, '十个群都要拉到');
});

test('群名：concurrency 传 NaN 不会一个都不拉', async () => {
  const rt = makeBot(async (id) => ({ group_name: `群${id}` }));
  // Math.min(NaN, n) 是 NaN，Array.from({length:NaN}) 是空数组 → 一个都不拉
  await rt.fetchGroupNames(['N1', 'N2', 'N3'], { concurrency: NaN });
  assert.equal(rt.calls, 3, 'NaN 要退回默认并发，不能变成 0');
});

test('群名：并发上限是全局的（两次批量并行也不超过 8）', async () => {
  let inflight = 0;
  let peak = 0;
  const rt = makeBot(async () => {
    inflight++;
    peak = Math.max(peak, inflight);
    await sleep(15);
    inflight--;
    return { group_name: 'x' };
  });

  await Promise.all([
    rt.fetchGroupNames(['A1', 'A2', 'A3', 'A4', 'A5', 'A6'], { timeoutMs: 3000 }),
    rt.fetchGroupNames(['B1', 'B2', 'B3', 'B4', 'B5', 'B6'], { timeoutMs: 3000 }),
  ]);

  assert.ok(peak <= 8, `并发峰值 ${peak} 超过全局上限 8`);
  assert.equal(rt.calls, 12, '十二个群都要拉到');
});

test('群名：超时后不再派新的请求（尾巴不能一直延长）', async () => {
  const rt = makeBot(async () => {
    await sleep(30);
    return { group_name: 'x' };
  });

  const ids = Array.from({ length: 12 }, (_, i) => `T${i}`);
  await rt.fetchGroupNames(ids, { timeoutMs: 5, concurrency: 2 });
  const atReturn = rt.calls;

  await sleep(150);
  // 已经发出去的那两个收不回来，但不能再派新的
  assert.ok(
    rt.calls <= atReturn + 2,
    `超时后还在派活：返回时 ${atReturn} 次，150ms 后 ${rt.calls} 次`,
  );
});

/* ---------------- 30 QPS 节奏 ---------------- */

/**
 * `getGroupInfo` 是 **30 QPS（按 appid）**（官方 20261211 由 30 次/分放宽）。
 *
 * 并发上限 8 只防同一瞬间打太多，防不住持续打满 30 QPS；所以保留时间闸
 * （默认 40ms 一个，25 次/秒）。这里用 25ms 的间隔验「确实排了队」，不然要等 1.2 秒。
 */
test('群名：按 30 QPS 排队，不是只限并发', async () => {
  const rt = makeBot(async (id) => ({ group_name: `群${id}` }));
  rt.groupInfoGapMs = 25;

  const t0 = Date.now();
  await rt.fetchGroupNames(['P1', 'P2', 'P3']);
  const cost = Date.now() - t0;

  assert.equal(rt.calls, 3);
  assert.ok(cost >= 40, `三个群应该按间隔排队（至少 2×25ms），实际 ${cost}ms`);
});

test('群名：间隔设 0 时不限速（测试和调试用）', async () => {
  const rt = makeBot(async () => ({ group_name: '快' }));
  rt.groupInfoGapMs = 0;
  const t0 = Date.now();
  await rt.fetchGroupNames(['Q1', 'Q2', 'Q3']);
  assert.equal(rt.calls, 3);
  assert.ok(Date.now() - t0 < 40);
});

/**
 * 面板请求最多等 1.5 秒，而 30 QPS 下 30 个群约 1.2 秒——所以「补名」仍要能
 * 脱离请求生命周期：`prefetchGroupNames` 同步返回，后台自己排队拉完。
 */
test('群名：prefetch 立即返回，后台补完并写进缓存', async () => {
  const rt = makeBot(async (id) => ({ group_name: `群${id}` }));
  rt.groupInfoGapMs = 5;

  const t0 = Date.now();
  const n = rt.prefetchGroupNames(['K1', 'K2', 'K3']);
  const blocked = Date.now() - t0;

  assert.equal(n, 3, '三个都没缓存，应该都排进去');
  assert.ok(blocked < 20, `prefetch 不该阻塞面板，实际卡了 ${blocked}ms`);

  await sleep(150);
  assert.equal(rt.calls, 3);
  assert.equal(rt.groupName('K2'), '群K2');
});

test('群名：prefetch 不重复排已缓存或正在飞的群', async () => {
  const rt = makeBot(async () => ({ group_name: '已有' }));
  rt.groupInfoGapMs = 0;

  await rt.fetchGroupNames(['Z1']);
  assert.equal(rt.prefetchGroupNames(['Z1']), 0, '缓存还在，不该再排');
  assert.equal(rt.calls, 1);
});

/* ---------------- 群机器人状态事件 → reach 两列 + 角色缓存 ---------------- */

async function makeEventBot() {
  const rt = makeBot(async () => ({ group_name: 'g' }));
  rt.onebot = null;
  rt.host = null;
  rt.api = {
    roleCache: new Map(),
    clearRoleCache() {
      this.roleCache.clear();
    },
  };
  return rt;
}

test('事件：GROUP_BOT_PROACTIVE_MSG_CHANGE 更新 push 列', async () => {
  const rt = await makeEventBot();
  await rt.dispatch('GROUP_BOT_PROACTIVE_MSG_CHANGE', {
    group_openid: 'GE1',
    allow_proactive_msg: true,
    previous_allow_proactive_msg: false,
    op_member_openid: 'op1',
  });
  let g = (await rt.reach.snapshot()).groups.GE1;
  assert.equal(g.push, 1);
  assert.equal(g.recvScope, null);
  assert.equal(g.by, 'op1');
  assert.equal(g.evidence, 'group_bot_proactive_msg_change');
  assert.equal((await rt.reach.canGroupPush('GE1')).verdict, 'yes');

  // 宽松判定：1 / '1' 也算开，0 / false 算关
  await rt.dispatch('GROUP_BOT_PROACTIVE_MSG_CHANGE', { group_openid: 'GE1', allow_proactive_msg: 0 });
  assert.equal((await rt.reach.snapshot()).groups.GE1.push, 0);
  assert.equal((await rt.reach.canGroupPush('GE1')).verdict, 'no');
  await rt.dispatch('GROUP_BOT_PROACTIVE_MSG_CHANGE', { group_openid: 'GE1', allow_proactive_msg: '1' });
  assert.equal((await rt.reach.snapshot()).groups.GE1.push, 1);
  await rt.reach.flush();
});

test('事件：GROUP_BOT_RECV_SCOPE_CHANGE 更新 recvScope 列且不改 push', async () => {
  const rt = await makeEventBot();
  await rt.dispatch('GROUP_BOT_PROACTIVE_MSG_CHANGE', { group_openid: 'GR1', allow_proactive_msg: true });
  await rt.dispatch('GROUP_BOT_RECV_SCOPE_CHANGE', {
    group_openid: 'GR1',
    recv_msg_setting: 'only_mention',
    previous_recv_msg_setting: 'all',
  });
  const g = (await rt.reach.snapshot()).groups.GR1;
  assert.equal(g.recvScope, 'only_mention');
  assert.equal(g.push, 1);
  assert.equal(g.evidence, 'group_bot_recv_scope_change');
  assert.equal((await rt.reach.canGroupPush('GR1')).verdict, 'yes');
  await rt.reach.flush();
});

test('事件：canGroupPush 只按 push 判定（recvScope 不改变结果）', async () => {
  const rt = await makeEventBot();
  await rt.dispatch('GROUP_BOT_RECV_SCOPE_CHANGE', { group_openid: 'GS1', recv_msg_setting: 'only_mention' });
  assert.equal((await rt.reach.canGroupPush('GS1')).verdict, 'yes', 'push 未知沿用放行语义');
  await rt.dispatch('GROUP_BOT_PROACTIVE_MSG_CHANGE', { group_openid: 'GS1', allow_proactive_msg: false });
  await rt.dispatch('GROUP_BOT_RECV_SCOPE_CHANGE', { group_openid: 'GS1', recv_msg_setting: 'all' });
  assert.equal((await rt.reach.canGroupPush('GS1')).verdict, 'no', 'push=0 时 recvScope=all 也不能推');
  await rt.reach.flush();
});

test('事件：旧 GROUP_MSG_RECEIVE / GROUP_MSG_REJECT 不再处理', async () => {
  const rt = await makeEventBot();
  await rt.dispatch('GROUP_MSG_RECEIVE', { group_openid: 'GO1', op_member_openid: 'op' });
  await rt.dispatch('GROUP_MSG_REJECT', { group_openid: 'GO2', op_member_openid: 'op' });
  const snap = await rt.reach.snapshot();
  assert.equal(snap.groups.GO1, undefined);
  assert.equal(snap.groups.GO2, undefined);
  await rt.reach.flush();
});

test('事件：权限 / 成员角色变更即时失效 roleCache', async () => {
  const rt = await makeEventBot();
  rt.api.roleCache.set('GP1', { at: Date.now(), value: { ok: true } });
  await rt.dispatch('GROUP_BOT_PERMISSION_CHANGE', {
    group_openid: 'GP1',
    changes: [{ permission: 'remove_member', enabled: false }],
  });
  assert.equal(rt.api.roleCache.has('GP1'), false);

  rt.api.roleCache.set('GP2', { at: Date.now(), value: { ok: true } });
  await rt.dispatch('GROUP_MEMBER_ROLE_CHANGE', {
    group_openid: 'GP2',
    member_openid: 'u1',
    member_role: 'admin',
  });
  assert.equal(rt.api.roleCache.has('GP2'), false);
});

/**
 * 新口径：30 QPS 下默认节奏（40ms/次、8 并发）补 30 个群应在 1.5 秒内完成，
 * 且默认 `fetchGroupNames` 超时（1.5 秒）不会把尾巴截掉。
 */
test('群名：30 个群按默认 30 QPS 节奏在 1.5 秒内补完', async () => {
  const rt = makeBot(async (id) => ({ group_name: `群${id}` }));
  rt.groupInfoGapMs = 40;

  const ids = Array.from({ length: 30 }, (_, i) => `F${i}`);
  const t0 = Date.now();
  await rt.fetchGroupNames(ids);
  const cost = Date.now() - t0;

  assert.equal(rt.calls, 30, '30 个群都要派出去（不能被默认 1.5 秒超时截断）');
  assert.ok(cost < 1500, `30 个群应在 1.5 秒内补完，实际 ${cost}ms`);
});
