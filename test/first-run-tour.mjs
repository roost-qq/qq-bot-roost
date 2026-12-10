/**
 * 首次布局导览：只做静态守门。
 *
 * 导览本身是视觉的，单测测不出「卡片摆得正不正」；但两件会静默坏掉的事能测：
 *   1. 锚点被改版改掉（`#botTrigger` / `data-tab="plugins"` 没了 → 导览永远不出现）；
 *   2. 调用点被删（凭证配好了却不触发，等于没做）。
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { readWebApp } from './_web-app.mjs';

const read = (rel) => readFileSync(new URL(`../${rel}`, import.meta.url), 'utf8');

test('导览锚点在页面上真的存在', () => {
  const html = read('web/index.html');
  assert.match(html, /id="botTrigger"/, '机器人切换按钮的 id 变了，导览第一步会静默跳过');
  assert.match(html, /data-tab="plugins"/, '插件页签没了');
  assert.match(html, /data-tab="config"/, '配置页签没了');
});

test('导览定义完整，且用 localStorage 记住「看过就不弹」', () => {
  const js = readWebApp();
  assert.match(js, /const TOUR_STEPS = \[/, '步骤表被删了');
  assert.match(js, /function maybeStartTour\(\)/);
  assert.match(js, /roost_tour_done/, '没有记忆标记，每次打开面板都会弹');
  /** 锚点必须在步骤表里出现，否则第一步就是空的 */
  assert.match(js, /sel: '#botTrigger'/);
});

test('配好凭证之后会调起导览（调一次就够）', () => {
  const js = readWebApp();
  const hits = js.match(/maybeStartTour\(\)/g) || [];
  assert.ok(hits.length >= 2, '至少要有一处定义 + 一处调用');
  assert.match(js, /if \(ok\) maybeStartTour\(\)/, '凭证上线成功后才该导览，失败时别打扰');
});
