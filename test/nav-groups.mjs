#!/usr/bin/env node
/**
 * 侧栏分组结构的静态回归测试。
 *
 * 为什么要单独测：`web/index.html` 里那套 .tab-group / .tab-parent / .tab-menu
 * 是**三档布局共用**的一份 DOM（桌面侧栏 / 平板图标条 / 手机底栏+抽屉），
 * 靠 CSS 变形。加一个页签、改一个分组，视觉上可能只在某一档出问题，
 * 而 e2e 只跑接口不渲染，看不出来。这里把「结构契约」钉死：
 *
 *   1. 5 个分组、键名固定（键名同时是 localStorage 里折叠偏好的键，改名等于丢偏好）
 *   2. 置顶三项 = 概览 / 消息 / 日志，且只有它们带 data-primary
 *      （data-primary 是手机底栏「进得去」的唯一标记，多一个底栏就挤一格）
 *   3. 「关于」在 .nav-foot 里，不在任何分组内（不参与折叠）
 *   4. 每个分组标题上的 .nav-count 等于该组真实项数
 *   5. 折叠由 .group-collapsed 驱动，桌面不再有「常驻全展开」的 max-height:1600px
 *   6. applyNavPrefs 没有历史偏好时默认折叠；setGroupCollapsed 存全量快照
 *
 * 第 5、6 条是这次改动的核心，回归时会最先崩。
 */
import fs from 'node:fs';
import path from 'node:path';
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import { readWebApp } from './_web-app.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = (p) => fs.readFileSync(path.join(ROOT, p), 'utf8').replace(/\r\n/g, '\n');

const html = read('web/index.html');
const css = read('web/style.css');
const js = readWebApp();

const navStart = html.indexOf('<nav class="app-nav"');
const navEnd = html.indexOf('</nav>', navStart);
assert.ok(navStart > 0 && navEnd > navStart, '找不到 <nav class="app-nav">');
const nav = html.slice(navStart, navEnd);

const FOOT_AT = nav.indexOf('class="nav-foot"');
assert.ok(FOOT_AT > 0, '缺少吸底的 .nav-foot');

/* ---------- 1. 分组键名 ---------- */
const GROUP_KEYS = ['plugin', 'data', 'probe', 'setup', 'system'];
const found = [...nav.matchAll(/data-group="([^"]+)"/g)].map((m) => m[1]);
assert.deepEqual(found, GROUP_KEYS, `分组键名/顺序变了：${found.join(',')}`);

/* ---------- 2. 置顶三项 ---------- */
const pinnedStart = nav.indexOf('class="nav-pinned"');
const pinnedEnd = nav.indexOf('data-group="plugin"');
assert.ok(pinnedStart > 0 && pinnedEnd > pinnedStart, '缺少置顶区 .nav-pinned');
const pinned = nav.slice(pinnedStart, pinnedEnd);
const pinnedTabs = [...pinned.matchAll(/data-tab="([^"]+)"/g)].map((m) => m[1]);
assert.deepEqual(pinnedTabs, ['overview', 'chat', 'logs'], `置顶项变了：${pinnedTabs.join(',')}`);

const primaries = [...nav.matchAll(/data-tab="([^"]+)"[^>]*\bdata-primary\b/g)].map((m) => m[1]);
assert.deepEqual(
  primaries.sort(),
  ['chat', 'logs', 'overview'],
  `data-primary 只能有置顶三项（手机底栏按它取项）：${primaries.join(',')}`,
);

/* ---------- 3. 关于在吸底区，且不在任何分组里 ---------- */
const foot = nav.slice(FOOT_AT);
const footTabs = [...foot.matchAll(/data-tab="([^"]+)"/g)].map((m) => m[1]);
assert.deepEqual(footTabs, ['about'], `吸底区只放「关于」：${footTabs.join(',')}`);
assert.ok(
  !nav.slice(0, FOOT_AT).includes('data-tab="about"'),
  '「关于」不能同时出现在分组里，否则折叠时会重复',
);

/* ---------- 4. 项数徽章与真实项数一致 ---------- */
const groupStart = (key) => nav.indexOf(`data-group="${key}"`);
const groupEnd = (key) => {
  const i = GROUP_KEYS.indexOf(key);
  return i === GROUP_KEYS.length - 1 ? FOOT_AT : groupStart(GROUP_KEYS[i + 1]);
};
for (const key of GROUP_KEYS) {
  const block = nav.slice(groupStart(key), groupEnd(key));
  const real = (block.match(/data-tab="/g) || []).length;
  const badge = block.match(/class="nav-count"[^>]*>(\d+)</);
  assert.ok(badge, `分组 ${key} 缺少 .nav-count 徽章`);
  const shown = Number(badge[1]);
  // 插件组是「插件管理 + N 个插件页面」，N 由 loadPluginPages() 运行时写，
  // 静态 HTML 里那个数字只是首屏占位，不做相等断言，只要求 ≥1。
  if (key === 'plugin') {
    assert.ok(shown >= 1, `插件组项数至少 1，实际 ${shown}`);
  } else {
    assert.equal(shown, real, `分组 ${key} 徽章写 ${shown}，实际 ${real} 项`);
  }
}

/* ---------- 5. 折叠由 class 驱动，没有「常驻全展开」 ---------- */
assert.ok(
  /\.app-nav \.tab-group\.group-collapsed \.tab-menu/.test(css),
  'CSS 里缺少 .group-collapsed 的折叠规则',
);
const baseMenu = css.match(/\.app-nav \.tab-menu,\n\.app-nav \.tab-menu\[hidden\] \{[\s\S]*?\n\}/);
assert.ok(baseMenu, '找不到 .app-nav .tab-menu 的基础规则');
assert.ok(
  !/max-height:\s*1600px/.test(baseMenu[0]),
  '基础规则里不该再写 max-height:1600px —— 那是「常驻全展开」的老写法，会让折叠失效',
);
// 折叠态必须真的把高度收掉，否则只是淡出、仍占位
const collapseRule = css.match(
  /\.app-nav \.tab-group\.group-collapsed \.tab-menu,\n[^{]*\{([\s\S]*?)\}/,
);
assert.ok(collapseRule && /max-height:\s*0/.test(collapseRule[1]), '折叠态必须 max-height:0');

/* ---------- 6. 默认折叠 + 全量快照 ---------- */
assert.ok(
  /list \? list\.includes\(g\.dataset\.group\) : true/.test(js),
  'applyNavPrefs 在没有历史偏好时应默认折叠全部组',
);
assert.ok(
  /\.filter\(\(g\) => g\.classList\.contains\('group-collapsed'\)\)/.test(js),
  'setGroupCollapsed 应写入「当前哪些组收着」的全量快照（增量写法在默认全折叠下会写空数组）',
);

console.log('侧栏分组结构：6 组断言全部通过');
console.log(`  分组 ${GROUP_KEYS.length} 个 · 置顶 ${pinnedTabs.length} 项 · 吸底 ${footTabs.length} 项`);
