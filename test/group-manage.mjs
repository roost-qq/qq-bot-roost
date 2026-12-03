/**
 * 群管协议方法（group.info / group.mute / group.kick / group.join）
 * =================================================================
 *
 * 这组方法为什么单独存在、不放开 `qq.call`，见 `src/host/methods.js` 里的注释。
 * 这份测试盯四件事：
 *   1. 官方错误码 → 可判断的 reason（面板和模型都不该去猜中文）
 *   2. 本地硬限（超 30 天 / 超 20 人）**不花请求**
 *   3. 参数形态转换（调用方传秒，官方要的是到期时间）
 *   4. scope：写操作必须 manage，只读令牌调不动
 *
 * 跑法：node --test test/group-manage.mjs
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import { createMethods } from '../src/host/methods.js';

const ALL = new Set(['read', 'message', 'manage']);

function make(over = {}) {
  const calls = [];
  /** 群禁言状态的可变副本：`group.ban_all` 要靠「写完回读」判生效，得让它真的变 */
  const mute = { mode: over.muteMode ?? 'none', members: over.muteMembers ?? [] };
  const api = {
    groupInvited: over.invited ?? true,
    async getMuteStatus(gid) {
      calls.push(['getMuteStatus', gid]);
      if (over.muteStatusThrows) throw new Error(over.muteStatusThrows);
      if (over.noGlobalRule) return { members: [] };
      return {
        global_rule: { mode: mute.mode, schedule_rules: [{ start_time: 1, end_time: 2 }], recurring_rules: [] },
        members: mute.members,
      };
    },
    async setGroupMuteRule(gid, rule) {
      calls.push(['setGroupMuteRule', gid, rule]);
      if (over.ruleThrows) throw new Error(over.ruleThrows);
      // 默认「写得进去」；over.ruleIgnored 模拟官方忽略写入（回读仍是旧值）
      if (!over.ruleIgnored) mute.mode = rule.mode;
      return { ok: true };
    },
    async getGroupMembers(gid, opts) {
      calls.push(['getGroupMembers', gid, opts]);
      if (over.membersThrows) throw new Error(over.membersThrows);
      return { members: [{ member_openid: 'u1', username: '张三', union_openid: 'un1' }], next_index: 30 };
    },
    async getGroupMember(gid, uid) {
      calls.push(['getGroupMember', gid, uid]);
      if (over.memberThrows) throw new Error(over.memberThrows);
      return { member_openid: uid, username: '张三' };
    },
    async getGroupBlacklist(gid) {
      calls.push(['getGroupBlacklist', gid]);
      if (over.blacklistThrows) throw new Error(over.blacklistThrows);
      return { members: [{ member_openid: 'u9', username: '发广告的' }] };
    },
    async operateGroupBlacklist(gid, body) {
      calls.push(['operateGroupBlacklist', gid, body]);
      return { ok: true };
    },
    async listJoinStrategies(opts) {
      calls.push(['listJoinStrategies', opts]);
      if (over.strategyThrows) throw new Error(over.strategyThrows);
      return {
        strategies: [
          { strategy_id: 's1', is_enable: 'on', group_openids: ['g1'], group_ids: [], remark: '本群' },
          { strategy_id: 's2', is_enable: 'off', group_openids: ['g2'], group_ids: [], remark: '别的群' },
        ],
        next: '',
      };
    },
    async createJoinStrategy(p) {
      calls.push(['createJoinStrategy', p]);
      if (over.strategyWriteThrows) throw new Error(over.strategyWriteThrows);
      return { strategy_id: 's-new' };
    },
    async updateJoinStrategy(id, p) {
      calls.push(['updateJoinStrategy', id, p]);
      return { ok: true };
    },
    async deleteJoinStrategy(id) {
      calls.push(['deleteJoinStrategy', id]);
      return { ok: true };
    },
    async executeJoinStrategy(id) {
      calls.push(['executeJoinStrategy', id]);
      return { ok: true };
    },
    async updateStrategyWhitelist(id, p) {
      calls.push(['updateStrategyWhitelist', id, p]);
      return { ok: true };
    },
    async getGroupInfo(id) {
      calls.push(['getGroupInfo', id]);
      if (over.infoThrows) throw new Error(over.infoThrows);
      return { group_name: '斗罗内测', member_count: 9 };
    },
    async canManageGroup(id) {
      calls.push(['canManageGroup', id]);
      return over.manage ?? { ok: true, role: 'admin', reason: '机器人是群管理员' };
    },
    async muteMembers(gid, members) {
      calls.push(['muteMembers', gid, members]);
      if (over.muteThrows) throw new Error(over.muteThrows);
      return { ok: true };
    },
    async removeMembers(gid, list, opts) {
      calls.push(['removeMembers', gid, list, opts]);
      if (over.kickThrows) throw new Error(over.kickThrows);
      return { ok: true };
    },
    async getJoinRequests(gid, opts) {
      calls.push(['getJoinRequests', gid, opts]);
      if (over.listThrows) throw new Error(over.listThrows);
      return { requests: [{ member_openid: 'u1', join_request_id: 'r1' }], next: '' };
    },
    async approveJoinRequest(...a) {
      calls.push(['approveJoinRequest', ...a]);
      return { ok: true };
    },
    async declineJoinRequest(...a) {
      calls.push(['declineJoinRequest', ...a]);
      return { ok: true };
    },
  };
  const methods = createMethods({ runtime: { id: 'b', api }, getState: () => ({ version: 'test' }) });
  return { methods, calls };
}

/* ------------------------------------------------------------------ */

test('group.info：公开信息 + 角色 + 能不能管', async () => {
  const { methods } = make();
  const r = await methods.call('group.info', { groupOpenid: 'g1' }, { scopes: ALL });
  assert.equal(r.name, '斗罗内测');
  assert.equal(r.memberCount, 9);
  assert.equal(r.role, 'admin');
  assert.equal(r.canManage, true);
  assert.equal(r.invited, true);
});

test('group.info：内邀没开不报错，只说明管不了', async () => {
  const { methods } = make({ invited: false, manage: { ok: false, role: null, reason: '群管内邀没开' } });
  const r = await methods.call('group.info', { groupOpenid: 'g1' }, { scopes: ALL });
  assert.equal(r.canManage, false);
  assert.equal(r.invited, false);
  assert.match(r.manageReason, /内邀/);
});

test('group.info：群信息拿不到也照样返回，不整条失败', async () => {
  const { methods } = make({ infoThrows: '429 太频繁' });
  const r = await methods.call('group.info', { groupOpenid: 'g1' }, { scopes: ALL });
  assert.equal(r.name, '');
  assert.match(r.infoError, /429/);
});

test('group.mute：调用方传秒，转成官方的到期时间 + op=add', async () => {
  const { methods, calls } = make();
  const before = Date.now();
  const r = await methods.call(
    'group.mute',
    { groupOpenid: 'g1', memberOpenids: ['u1', 'u2'], seconds: 600 },
    { scopes: ALL },
  );
  assert.equal(r.ok, true);
  const hit = calls.find((c) => c[0] === 'muteMembers');
  assert.equal(hit[1], 'g1');
  assert.equal(hit[2].length, 2);
  assert.equal(hit[2][0].op, 'add');
  assert.equal(hit[2][0].member_openid, 'u1');
  const exp = Date.parse(hit[2][0].mute_expire_at);
  assert.ok(exp >= before + 600_000 - 2000, '到期时间应该在 now+600s 附近');
  assert.ok(exp <= Date.now() + 600_000 + 2000);
});

test('group.mute：seconds=0 是解禁，op=del 且到期时间为空', async () => {
  const { methods, calls } = make();
  await methods.call('group.mute', { groupOpenid: 'g1', memberOpenids: ['u1'], seconds: 0 }, { scopes: ALL });
  const members = calls.find((c) => c[0] === 'muteMembers')[2];
  assert.equal(members[0].op, 'del');
  assert.equal(members[0].mute_expire_at, '');
});

test('group.mute：超 30 天 / 超 20 人 本地拦住，一次请求都不发', async () => {
  const { methods, calls } = make();
  const long = await methods.call(
    'group.mute',
    { groupOpenid: 'g1', memberOpenids: ['u1'], seconds: 30 * 24 * 3600 + 1 },
    { scopes: ALL },
  );
  assert.equal(long.reason, 'too_long');
  const many = await methods.call(
    'group.mute',
    { groupOpenid: 'g1', memberOpenids: Array.from({ length: 21 }, (_, i) => `u${i}`), seconds: 60 },
    { scopes: ALL },
  );
  assert.equal(many.reason, 'too_many');
  assert.equal(calls.filter((c) => c[0] === 'muteMembers').length, 0);
});

test('group.mute：重复 openid 只发一次', async () => {
  const { methods, calls } = make();
  await methods.call(
    'group.mute',
    { groupOpenid: 'g1', memberOpenids: ['u1', 'u1', ' u2 ', ''], seconds: 60 },
    { scopes: ALL },
  );
  const members = calls.find((c) => c[0] === 'muteMembers')[2];
  assert.deepEqual(members.map((m) => m.member_openid), ['u1', 'u2']);
});

test('group.mute：官方 40062003 → not_admin', async () => {
  const { methods } = make({ muteThrows: '40062003 机器人不是管理员' });
  const r = await methods.call('group.mute', { groupOpenid: 'g1', memberOpenids: ['u1'], seconds: 60 }, { scopes: ALL });
  assert.equal(r.ok, false);
  assert.equal(r.reason, 'not_admin');
});

test('group.mute：动到群主/管理员 → protected', async () => {
  const { methods } = make({ muteThrows: '40054 不能操作群主' });
  const r = await methods.call('group.mute', { groupOpenid: 'g1', memberOpenids: ['u1'], seconds: 60 }, { scopes: ALL });
  assert.equal(r.reason, 'protected');
});

test('group.kick：内邀没开 → need_invite，并把目标带回来', async () => {
  const { methods } = make({ kickThrows: '群管内邀功能未开启（11253）' });
  const r = await methods.call('group.kick', { groupOpenid: 'g1', memberOpenids: ['u1'] }, { scopes: ALL });
  assert.equal(r.ok, false);
  assert.equal(r.reason, 'need_invite');
  assert.deepEqual(r.targets, ['u1']);
});

test('group.kick：正常路径带 addToBlacklist', async () => {
  const { methods, calls } = make();
  const r = await methods.call(
    'group.kick',
    { groupOpenid: 'g1', memberOpenids: ['u1'], addToBlacklist: true },
    { scopes: ALL },
  );
  assert.equal(r.ok, true);
  const hit = calls.find((c) => c[0] === 'removeMembers');
  assert.deepEqual(hit[2], ['u1']);
  assert.equal(hit[3].addToBlacklist, true);
});

test('group.join：list 透传游标，limit 夹到 100', async () => {
  const { methods, calls } = make();
  const r = await methods.call('group.join', { groupOpenid: 'g1', action: 'list', limit: 500 }, { scopes: ALL });
  assert.equal(r.ok, true);
  assert.equal(r.requests.length, 1);
  const hit = calls.find((c) => c[0] === 'getJoinRequests');
  assert.equal(hit[2].limit, 100);
});

test('group.join：approve 缺 joinRequestId 报参数错', async () => {
  const { methods } = make();
  await assert.rejects(
    () => methods.call('group.join', { groupOpenid: 'g1', action: 'approve', memberOpenid: 'u1' }, { scopes: ALL }),
    (e) => e.code === 'BAD_PARAMS',
  );
});

test('group.join：decline 带上拒绝原因与拉黑开关', async () => {
  const { methods, calls } = make();
  await methods.call(
    'group.join',
    { groupOpenid: 'g1', action: 'decline', memberOpenid: 'u1', joinRequestId: 'r1', reason: '广告', addToBlacklist: true },
    { scopes: ALL },
  );
  const hit = calls.find((c) => c[0] === 'declineJoinRequest');
  // 形参顺序：groupOpenid, memberOpenid, { joinRequestId, rejectReason, addToBlacklist }
  assert.equal(hit[1], 'g1');
  assert.equal(hit[2], 'u1');
  assert.equal(hit[3].joinRequestId, 'r1');
  assert.equal(hit[3].rejectReason, '广告');
  assert.equal(hit[3].addToBlacklist, true);
});

test('scope：群管归 message（装了就能用），只读令牌调不动', async () => {
  const { methods } = make();
  const list = methods.describe();
  // 群管是"对外部群动手"，不改框架状态 → 和 msg.send 一样归 message，
  // 不要求用户去开 host.allowManage 总闸。
  for (const n of ['group.mute', 'group.kick', 'group.join']) {
    assert.equal(list.find((m) => m.name === n).scope, 'message', `${n} 应该是 message`);
  }
  assert.equal(list.find((m) => m.name === 'group.info').scope, 'read');

  // 只有 read 的令牌仍然调不动写操作
  await assert.rejects(
    () => methods.call('group.mute', { groupOpenid: 'g1', memberOpenids: ['u1'], seconds: 60 }, { scopes: new Set(['read']) }),
    (e) => e.code === 'NO_SCOPE' && e.http === 403,
  );
});

test('scope：只有 message、没有 manage 也能管群（不需要开 allowManage）', async () => {
  const { methods, calls } = make();
  const r = await methods.call(
    'group.mute',
    { groupOpenid: 'g1', memberOpenids: ['u1'], seconds: 60 },
    { scopes: new Set(['read', 'message']) },
  );
  assert.equal(r.ok, true);
  assert.equal(calls.filter((c) => c[0] === 'muteMembers').length, 1);
});

test('scope：改框架设置仍然要 manage（这条别一起放松）', async () => {
  const { methods } = make();
  const list = methods.describe();
  // 能改权限、能以宿主身份执行代码的，只有这五条
  for (const n of ['config.set', 'identity.bind', 'identity.unbind', 'plugin.config.set', 'plugin.tool.call']) {
    const hit = list.find((m) => m.name === n);
    assert.ok(hit, `${n} 应该在方法表里`);
    assert.equal(hit.scope, 'manage', `${n} 必须仍然是 manage`);
  }
  // 只有 message 的令牌改不了框架设置
  await assert.rejects(
    () => methods.call('config.set', { logLevel: 'debug' }, { scopes: new Set(['read', 'message']) }),
    (e) => e.code === 'NO_SCOPE' && e.http === 403,
  );
  // qq.call 本身是 read 入口，内部按目标方法的风险档再校验（不在这次改动范围）
  assert.equal(list.find((m) => m.name === 'qq.call').scope, 'read');
});

test('scope：运维动作不需要 manage（暂停闸、插件启停与重载）', async () => {
  const { methods } = make();
  const list = methods.describe();
  for (const n of ['gate.set', 'plugin.enable', 'plugin.disable', 'plugin.reload']) {
    const hit = list.find((m) => m.name === n);
    assert.ok(hit, `${n} 应该在方法表里`);
    assert.equal(hit.scope, 'message', `${n} 是运维动作，应该是 message`);
  }
});

/* ------------------------------------------------------------------ */
/* 禁言状态与全员禁言                                                  */
/* ------------------------------------------------------------------ */

test('group.mute_status：归一化全员禁言规则与在禁名单', async () => {
  const { methods } = make({
    muteMode: 'always',
    muteMembers: [{ member_openid: 'u1', username: '张三', mute_expire_at: '2026-12-04T10:00:00+08:00' }],
  });
  const r = await methods.call('group.mute_status', { groupOpenid: 'g1' }, { scopes: ALL });
  assert.equal(r.ok, true);
  assert.equal(r.supported, true);
  assert.equal(r.globalRule.mode, 'always');
  assert.equal(r.globalRule.scheduleRules.length, 1);
  assert.equal(r.members[0].username, '张三');
  assert.equal(r.members[0].expireAt, '2026-12-04T10:00:00+08:00');
});

test('group.mute_status：没给 global_rule 时 supported=false，不谎报成「未开启」', async () => {
  const { methods } = make({ noGlobalRule: true });
  const r = await methods.call('group.mute_status', { groupOpenid: 'g1' }, { scopes: ALL });
  assert.equal(r.ok, true);
  assert.equal(r.supported, false);
  assert.equal(r.globalRule.mode, 'none');
});

test('group.mute_status：没权限 → not_admin（不是抛错）', async () => {
  const { methods } = make({ muteStatusThrows: '40062003 机器人不是管理员' });
  const r = await methods.call('group.mute_status', { groupOpenid: 'g1' }, { scopes: ALL });
  assert.equal(r.ok, false);
  assert.equal(r.reason, 'not_admin');
});

test('group.ban_all：写完回读一致才算生效，带 before/after', async () => {
  const { methods, calls } = make({ muteMode: 'none' });
  const r = await methods.call('group.ban_all', { groupOpenid: 'g1', mode: 'always' }, { scopes: ALL });
  assert.equal(r.ok, true);
  assert.equal(r.verified, true);
  assert.equal(r.before, 'none');
  assert.equal(r.after, 'always');
  const hit = calls.find((c) => c[0] === 'setGroupMuteRule');
  assert.deepEqual(hit[2], { mode: 'always' });
});

test('group.ban_all：写入被忽略 → unsupported，并把原模式带回来', async () => {
  const { methods } = make({ muteMode: 'none', ruleIgnored: true });
  const r = await methods.call('group.ban_all', { groupOpenid: 'g1', mode: 'always' }, { scopes: ALL });
  assert.equal(r.ok, false);
  assert.equal(r.reason, 'unsupported');
  assert.equal(r.before, 'none');
  assert.equal(r.after, 'none');
  assert.match(r.msg, /群设置/);
});

test('group.ban_all：写接口抛错 → write_failed，不因「本来就等于目标」冒充成功', async () => {
  const { methods } = make({ muteMode: 'none', ruleThrows: '405 方法不允许' });
  const r = await methods.call('group.ban_all', { groupOpenid: 'g1', mode: 'none' }, { scopes: ALL });
  assert.equal(r.ok, false);
  assert.equal(r.reason, 'write_failed');
  assert.match(r.msg, /405/);
});

test('group.ban_all：mode 只认 always/none，定时不写', async () => {
  const { methods, calls } = make();
  await assert.rejects(
    () => methods.call('group.ban_all', { groupOpenid: 'g1', mode: 'schedule' }, { scopes: ALL }),
    (e) => e.code === 'BAD_PARAMS',
  );
  assert.equal(calls.filter((c) => c[0] === 'setGroupMuteRule').length, 0);
});

/* ------------------------------------------------------------------ */
/* 成员 / 黑名单 / 自动审批策略                                         */
/* ------------------------------------------------------------------ */

test('group.members：startIndex 透传、每页夹到 30、nextIndex 取自响应', async () => {
  const { methods, calls } = make();
  const r = await methods.call('group.members', { groupOpenid: 'g1', startIndex: 30, limit: 100 }, { scopes: ALL });
  assert.equal(r.ok, true);
  assert.equal(r.members[0].username, '张三');
  assert.equal(r.nextIndex, 30);
  const hit = calls.find((c) => c[0] === 'getGroupMembers');
  assert.equal(hit[2].startIndex, 30);
  assert.equal(hit[2].limit, 30, '官方上限 30，传 100 要夹住');
});

test('group.members：内邀没开 → need_invite', async () => {
  const { methods } = make({ membersThrows: '群管内邀功能未开启（11253）' });
  const r = await methods.call('group.members', { groupOpenid: 'g1' }, { scopes: ALL });
  assert.equal(r.ok, false);
  assert.equal(r.reason, 'need_invite');
});

test('group.member：单个成员走自己的接口', async () => {
  const { methods, calls } = make();
  const r = await methods.call('group.member', { groupOpenid: 'g1', memberOpenid: 'u1' }, { scopes: ALL });
  assert.equal(r.member.memberOpenid, 'u1');
  assert.equal(calls.find((c) => c[0] === 'getGroupMember')[2], 'u1');
});

test('group.blacklist：默认 list，add/del 走 operate 且参数名是 memberOpenids', async () => {
  const { methods, calls } = make();
  const list = await methods.call('group.blacklist', { groupOpenid: 'g1' }, { scopes: ALL });
  assert.equal(list.members[0].username, '发广告的');

  const add = await methods.call(
    'group.blacklist',
    { groupOpenid: 'g1', action: 'add', memberOpenids: ['u9', 'u9', ''] },
    { scopes: ALL },
  );
  assert.equal(add.ok, true);
  const hit = calls.find((c) => c[0] === 'operateGroupBlacklist');
  assert.equal(hit[2].op, 'add');
  assert.deepEqual(hit[2].memberOpenids, ['u9'], '去重去空');
});

test('group.blacklist：add 没给目标报参数错，不发请求', async () => {
  const { methods, calls } = make();
  await assert.rejects(
    () => methods.call('group.blacklist', { groupOpenid: 'g1', action: 'add' }, { scopes: ALL }),
    (e) => e.code === 'BAD_PARAMS',
  );
  assert.equal(calls.filter((c) => c[0] === 'operateGroupBlacklist').length, 0);
});

test('group.strategy：只回关联本群的策略（官方没有按群查的参数）', async () => {
  const { methods } = make();
  const r = await methods.call('group.strategy', { groupOpenid: 'g1' }, { scopes: ALL });
  assert.equal(r.ok, true);
  assert.equal(r.strategies.length, 1);
  assert.equal(r.strategies[0].strategyId, 's1');
  assert.equal(r.total, 2, '总数要给，方便看出被筛掉了多少');
});

test('group.strategy_admin：create 至少要给群，返回新策略 id', async () => {
  const { methods, calls } = make();
  const r = await methods.call(
    'group.strategy_admin',
    { action: 'create', groupOpenids: ['g1'], isEnable: 'on', remark: '内测群' },
    { scopes: ALL },
  );
  assert.equal(r.ok, true);
  assert.equal(r.strategyId, 's-new');
  const hit = calls.find((c) => c[0] === 'createJoinStrategy');
  assert.deepEqual(hit[1].groupOpenids, ['g1']);
  assert.equal(hit[1].remark, '内测群');

  await assert.rejects(
    () => methods.call('group.strategy_admin', { action: 'create' }, { scopes: ALL }),
    (e) => e.code === 'BAD_PARAMS',
  );
});

test('group.strategy_admin：execute 标异步，白名单按 QQ 号传', async () => {
  const { methods, calls } = make();
  const ex = await methods.call('group.strategy_admin', { action: 'execute', strategyId: 's1' }, { scopes: ALL });
  assert.equal(ex.async, true);

  const wl = await methods.call(
    'group.strategy_admin',
    { action: 'whitelist', strategyId: 's1', op: 'add', whitelistUsers: [123456, '234567'] },
    { scopes: ALL },
  );
  assert.equal(wl.count, 2);
  const hit = calls.find((c) => c[0] === 'updateStrategyWhitelist');
  assert.deepEqual(hit[2].whitelistUsers, ['123456', '234567'], '数字 QQ 号要转字符串');
});

test('group.strategy_admin：delete 缺 strategyId 本地拦住', async () => {
  const { methods, calls } = make();
  await assert.rejects(
    () => methods.call('group.strategy_admin', { action: 'delete' }, { scopes: ALL }),
    (e) => e.code === 'BAD_PARAMS',
  );
  assert.equal(calls.filter((c) => c[0] === 'deleteJoinStrategy').length, 0);
});

test('scope：全员禁言与策略写入归 manage，其余群管仍是 message', async () => {
  const { methods } = make();
  const list = methods.describe();
  assert.equal(list.find((m) => m.name === 'group.ban_all').scope, 'manage');
  assert.equal(list.find((m) => m.name === 'group.strategy_admin').scope, 'manage');
  for (const n of ['group.mute_status', 'group.members', 'group.member', 'group.strategy']) {
    assert.equal(list.find((m) => m.name === n).scope, 'read', `${n} 应该是 read`);
  }
  assert.equal(list.find((m) => m.name === 'group.blacklist').scope, 'message');

  // 有 message 没有 manage 时，全员禁言必须挡住
  await assert.rejects(
    () => methods.call('group.ban_all', { groupOpenid: 'g1', mode: 'always' }, { scopes: new Set(['read', 'message']) }),
    (e) => e.code === 'NO_SCOPE' && e.http === 403,
  );
});
