/**
 * 自动换票浏览器模式：headless / window / off 的契约测试
 * =====================================================
 *
 * 全程不起浏览器、不联网：只验证模式解析与落盘。
 * 真正启动哪条命令行属于 dev-browser.mjs 的测试范围。
 *
 * 为什么要动态 import：DIRS 在 import 时就算好了，必须在 import 之前
 * 把 ROOST_HOME 指到临时目录，否则会把配置写进开发机真实 data 目录。
 *
 * 跑法：node --test test/dev-browser-mode.mjs
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

const HOME = await fs.mkdtemp(path.join(os.tmpdir(), 'roost-browser-mode-'));
process.env.ROOST_HOME = HOME;

const { browserModeFromEnv, DEV_BROWSER_MODES, createDevPlatform } = await import('../src/dev/platform.js');
const { DIRS } = await import('../src/paths.js');
const modeFile = path.join(DIRS.data, 'dev-browser-mode.json');

test('DEV_BROWSER_MODES 只有三个值', () => {
  assert.deepEqual([...DEV_BROWSER_MODES], ['headless', 'window', 'off']);
});

test('新环境变量优先于老变量', () => {
  assert.equal(browserModeFromEnv({ ROOST_DEV_BROWSER_MODE: 'window' }), 'window');
  assert.equal(browserModeFromEnv({ ROOST_DEV_BROWSER_MODE: 'off' }), 'off');
  assert.equal(
    browserModeFromEnv({ ROOST_DEV_BROWSER_MODE: 'headless', ROOST_DEV_AUTO_RELOGIN: '0' }),
    'headless',
    '新变量明确给了，就不该再被老变量盖掉',
  );
});

test('老环境变量兼容：AUTO_RELOGIN=0 → off，REFRESH_MODE=window → window', () => {
  assert.equal(browserModeFromEnv({ ROOST_DEV_AUTO_RELOGIN: '0' }), 'off');
  assert.equal(browserModeFromEnv({ ROOST_DEV_REFRESH_MODE: 'window' }), 'window');
  assert.equal(browserModeFromEnv({ ROOST_DEV_REFRESH_MODE: 'headless' }), '');
});

test('非法值与空值交给面板配置兜底', () => {
  assert.equal(browserModeFromEnv({}), '');
  assert.equal(browserModeFromEnv({ ROOST_DEV_BROWSER_MODE: 'bogus' }), '');
  assert.equal(browserModeFromEnv({ ROOST_DEV_BROWSER_MODE: 'HEADLESS' }), 'headless', '大小写不敏感');
});

test('setBrowserMode：非法模式报错、合法模式落盘并生效', async () => {
  const dev = createDevPlatform({ log: () => {} });
  await assert.rejects(() => dev.setBrowserMode('bogus'), /浏览器模式只能是/);
  for (const mode of ['window', 'off', 'headless']) {
    const out = await dev.setBrowserMode(mode);
    assert.equal(out.mode, mode);
    assert.equal(out.effective, mode);
  }
  const saved = JSON.parse(await fs.readFile(modeFile, 'utf8'));
  assert.equal(saved.mode, 'headless', '最后一次设置应该落盘');
});

test('status 回显三种模式与 enabled 状态', async () => {
  const dev = createDevPlatform({ log: () => {} });
  await dev.setBrowserMode('off');
  let st = await dev.status();
  assert.equal(st.autoRelogin.mode, 'off');
  assert.equal(st.autoRelogin.enabled, false, 'off 时面板要显示「自动换票已关闭」');

  await dev.setBrowserMode('window');
  st = await dev.status();
  assert.equal(st.autoRelogin.mode, 'window');
  assert.equal(st.autoRelogin.enabled, true);
});

test('最后清理临时目录', async () => {
  await fs.rm(HOME, { recursive: true, force: true });
});
