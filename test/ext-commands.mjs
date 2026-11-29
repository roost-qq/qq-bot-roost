/**
 * 外接命令：权限判定与命令表
 * ==========================
 *
 * 这一版给「外接客户端 / 扩展在框架侧注册聊天命令」打底，盯三件事：
 *   1. 三档权限（ownerOnly / admin / globalAdmin）判定顺序与文案；
 *   2. 命令表能装下伪插件（`ext:dsh` / `ext:<id>`），卸载时整组清掉；
 *   3. 别名是隐藏命令——能直呼，但不在 `/help` 里占一行。
 *
 * 跑法：node --test test/ext-commands.mjs
 */

import test from 'node:test';
import assert from 'node:assert/strict';

import { LEVEL } from '../src/roles.js';
import { commandDenyReason, needsPermissionCheck } from '../src/command-perm.js';
import { Registry } from '../src/plugin/context.js';
import { Declarations } from '../src/plugin/manifest.js';
import { pluginAllowedIn } from '../src/bot.js';

// ---------------------------------------------------------------- 权限判定

test('普通命令不查权限', () => {
  assert.equal(needsPermissionCheck({}), false);
  assert.equal(needsPermissionCheck({ desc: 'x' }), false);
  assert.equal(commandDenyReason({}, { lv: 9999 }), '');
});

test('ownerOnly：主人放行，管理员也不行', () => {
  const e = { ownerOnly: true };
  assert.equal(commandDenyReason(e, { lv: LEVEL.owner }), '');
  assert.match(commandDenyReason(e, { lv: LEVEL.admin }), /只有机器人主人能用/);
  assert.match(commandDenyReason(e, { lv: LEVEL.manager }), /只有机器人主人能用/);
  assert.match(commandDenyReason(e, { lv: 9999 }), /只有机器人主人能用/);
});

test('admin：管理员与主人都放行，群管不行', () => {
  const e = { admin: true };
  assert.equal(commandDenyReason(e, { lv: LEVEL.owner }), '');
  assert.equal(commandDenyReason(e, { lv: LEVEL.admin }), '');
  assert.match(commandDenyReason(e, { lv: LEVEL.manager, prefix: '!' }), /需要管理员权限/);
  assert.match(commandDenyReason(e, { lv: LEVEL.manager, prefix: '!' }), /!admin me/);
});

test('ownerOnly 与 admin 同时声明时按更严的那档（不能放宽成管理员也行）', () => {
  const e = { ownerOnly: true, admin: true };
  assert.equal(commandDenyReason(e, { lv: LEVEL.owner }), '');
  assert.match(commandDenyReason(e, { lv: LEVEL.admin }), /只有机器人主人能用/);
});

test('globalAdmin：群管理员不够，全局管理员才放行', () => {
  const e = { globalAdmin: true, admin: true };
  assert.equal(commandDenyReason(e, { lv: LEVEL.admin, globalLv: LEVEL.admin }), '');
  assert.equal(commandDenyReason(e, { lv: LEVEL.admin, globalLv: LEVEL.owner }), '');
  assert.match(commandDenyReason(e, { lv: LEVEL.admin, globalLv: LEVEL.manager }), /全局管理员/);
});

test('globalAdmin 没查全局等级时（globalLv=null）不误伤', () => {
  assert.equal(commandDenyReason({ globalAdmin: true }, { lv: LEVEL.admin, globalLv: null }), '');
});

// ---------------------------------------------------------------- 命令表

test('伪插件命令能装进命令表，菜单按归属分组', () => {
  const r = new Registry();
  r.addCommand('ext:dsh', 'model', { desc: '换模型', pattern: 'model', section: '指令', plugin: 'dsh', admin: true }, () => {});
  r.addCommand('ext:bili', 'bili', { desc: '投稿', pattern: 'bili', section: '扩展', plugin: 'B 站' }, () => {});

  assert.equal(r.commands.get('model').pluginId, 'ext:dsh');
  assert.equal(r.menus.get('ext:dsh').title, 'dsh');
  assert.equal(r.menus.get('ext:dsh').sections[0].title, '指令');
  assert.equal(r.menus.get('ext:bili').sections[0].title, '扩展');
});

test('别名注册成隐藏命令：能直呼，但不在菜单里多一行', () => {
  const r = new Registry();
  r.addCommand('ext:dsh', 'model', { pattern: 'model', plugin: 'dsh' }, () => {});
  r.addCommand('ext:dsh', '模型', { pattern: '模型', plugin: 'dsh', hidden: true }, () => {});

  assert.ok(r.commands.has('模型'), '别名必须能命中');
  const texts = r.menus.get('ext:dsh').sections.flatMap((s) => s.items.map((i) => i.text));
  assert.deepEqual(texts, ['model']);
});

test('重名不覆盖：后注册的抛错，原来那条还在', () => {
  const r = new Registry();
  const first = () => 'first';
  r.addCommand('ext:dsh', 'model', { pattern: 'model' }, first);
  assert.throws(() => r.addCommand('ext:x', 'model', { pattern: 'model' }, () => 'x'), /已被插件/);
  assert.equal(r.commands.get('model').pluginId, 'ext:dsh');
  assert.equal(r.commands.get('model').handler, first);
});

// ---------------------------------------------------------------- 本地插件自动改名

test('本地插件撞本地插件：自动改名注册，原命令不被覆盖', () => {
  const r = new Registry();
  r.addCommand('dice', 'reset', { pattern: 'reset <目标>', usage: '/reset <目标>', desc: '重置骰点' }, () => 'dice');
  const got = r.addCommandAuto('douluo', 'reset', {
    pattern: 'reset <目标>', usage: '/reset <目标>', desc: '重置角色',
  }, () => 'douluo');
  assert.deepEqual(got, { name: 'douluo-reset', from: 'reset' });
  assert.equal(r.commands.get('reset').pluginId, 'dice', '原命令不能被覆盖');
  assert.equal(r.commands.get('douluo-reset').pluginId, 'douluo');
  assert.equal(r.commands.get('douluo-reset').handler(), 'douluo');
  // usage / pattern / 菜单 desc 跟着实际名走
  assert.equal(r.commands.get('douluo-reset').usage, '/douluo-reset <目标>');
  assert.equal(r.commands.get('douluo-reset').pattern, 'douluo-reset <目标>');
  assert.match(r.commands.get('douluo-reset').desc, /原名 \/reset，与已有命令重名.*重置角色/);
  const texts = r.menus.get('douluo').sections.flatMap((s) => s.items.map((i) => i.text));
  assert.deepEqual(texts, ['douluo-reset <目标>']);
});

test('本地插件撞 ext 伪插件（本次报错场景）：dice 能加载，命令变 dice-reset', () => {
  const r = new Registry();
  r.addCommand('ext:dsh', 'reset', { pattern: 'reset', plugin: 'dsh', ownerOnly: true }, () => 'dsh');
  const got = r.addCommandAuto('dice', 'reset', { pattern: 'reset', plugin: '掷骰子' }, () => 'dice');
  assert.deepEqual(got, { name: 'dice-reset', from: 'reset' });
  assert.equal(r.commands.get('reset').pluginId, 'ext:dsh', '不能抢外接命令');
  assert.equal(r.commands.get('dice-reset').pluginId, 'dice');
});

test('本地插件撞内核 __core：内核不让路，插件改名', () => {
  const r = new Registry();
  r.addCommand('__core', 'help', { pattern: 'help', plugin: '框架' }, () => 'core');
  const got = r.addCommandAuto('dice', 'help', { pattern: 'help', plugin: '掷骰子' }, () => 'dice');
  assert.deepEqual(got, { name: 'dice-help', from: 'help' });
  assert.equal(r.commands.get('help').pluginId, '__core');
  assert.equal(r.commands.get('dice-help').pluginId, 'dice');
});

test('本地插件互相撞名，decl 改名与 registry 改名一致（同一函数同一判据）', () => {
  const r = new Registry();
  const d = new Declarations();
  d.claim('dice', { commands: ['roll', 'reset'] });
  d.claim('douluo', { commands: ['roll', 'reset'] });
  // 按 decl 认领的实际名注册
  for (const entry of d.map.values()) {
    if (entry.kind !== 'commands') continue;
    r.addCommandAuto(entry.pluginId, entry.name, { pattern: entry.name }, () => entry.pluginId);
  }
  // 没改名冲突：decl 里 roll→roll/douluo-roll，registry 里也必须是这两条
  assert.deepEqual([...r.commands.keys()].sort(), ['douluo-reset', 'douluo-roll', 'reset', 'roll']);
  const claimed = [...d.map.values()].filter((e) => e.kind === 'commands').map((e) => e.name).sort();
  assert.deepEqual(claimed, [...r.commands.keys()].sort());
});

test('clearPlugin 按伪插件整组摘命令（断线 / 扩展卸载）', () => {
  const r = new Registry();
  r.addCommand('ext:dsh', 'model', { pattern: 'model' }, () => {});
  r.addCommand('ext:bili', 'bili', { pattern: 'bili' }, () => {});
  r.clearPlugin('ext:bili');
  assert.equal(r.commands.has('bili'), false);
  assert.equal(r.commands.has('model'), true, '别的伪插件不能被连坐');
  assert.equal(r.menus.has('ext:bili'), false);
  r.clearPlugin('ext:dsh');
  assert.equal(r.commands.size, 0);
});

test('菜单项带 ownerOnly 标记，/help 才知道要藏', () => {
  const r = new Registry();
  r.addCommand('ext:dsh', 'reset', { pattern: 'reset', plugin: 'dsh', ownerOnly: true }, () => {});
  const item = r.menus.get('ext:dsh').sections[0].items[0];
  assert.equal(item.ownerOnly, true);
  assert.equal(item.admin, false);
});

// ---------------------------------------------------------------- 分群开关

test('伪插件命令不受分群「只启用列表里这些」影响', () => {
  const spec = { groups: { g1: { mode: 'include', list: ['ai-chat'] } } };
  assert.equal(pluginAllowedIn(spec, 'g1', 'ext:dsh'), true);
  assert.equal(pluginAllowedIn(spec, 'g1', 'ext:bili'), true);
  assert.equal(pluginAllowedIn(spec, 'g1', 'ai-chat'), true);
  assert.equal(pluginAllowedIn(spec, 'g1', 'other'), false, '普通插件仍按列表判');
});
