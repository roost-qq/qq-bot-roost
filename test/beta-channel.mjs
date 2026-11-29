/**
 * beta 渠道：预发布号比较 + 全局配置的渠道字段
 * ============================================
 *
 *   node --test test/beta-channel.mjs
 *
 * 覆盖两个会让 beta 订阅用户卡住的点：
 *   1. `beta.10` 必须比 `beta.2` 新（字符串比较会判反）
 *   2. 预发布版低于同名正式版，避免 beta 用户被"升级"到更旧的正式版
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const { compareVersion, parseVersion } = await import('../src/semver.js');

test('预发布号按数值段比较，beta.10 比 beta.2 新', () => {
  assert.equal(compareVersion('1.2.2-beta.10', '1.2.2-beta.2'), 1);
  assert.equal(compareVersion('1.2.2-beta.2', '1.2.2-beta.10'), -1);
  assert.equal(compareVersion('1.2.2-beta.9', '1.2.2-beta.10'), -1);
  assert.equal(compareVersion('1.2.2-beta.10', '1.2.2-beta.10'), 0);
});

test('同主版本的正式版高于预发布版', () => {
  assert.equal(compareVersion('1.2.2', '1.2.2-beta.10'), 1);
  assert.equal(compareVersion('1.2.2-beta.10', '1.2.2'), -1);
  assert.equal(compareVersion('1.2.3-beta.1', '1.2.2'), 1);
});

test('parseVersion 仍能解析普通版本与非法输入', () => {
  assert.deepEqual(parseVersion('v1.2.3'), { nums: [1, 2, 3], pre: '' });
  assert.deepEqual(parseVersion('1.2.2-beta.10'), { nums: [1, 2, 2], pre: 'beta.10' });
  assert.equal(parseVersion('abc'), null);
});

test('全局配置默认渠道为 stable，可写入 beta', async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'roost-beta-'));
  try {
    const configPath = fileURLToPath(new URL('../src/config.js', import.meta.url));
    // 子进程里先设 ROOST_HOME 再 import：config.js 在模块加载时就固定了 HOME，
    // 主进程里改环境变量对已加载的模块无效（会写回仓库 config/bot.json）。
    const code = `
      const { loadGlobalConfig, saveGlobalConfig } = await import(${JSON.stringify('file://' + configPath.replace(/\\/g, '/'))});
      const cfg = await loadGlobalConfig();
      if (cfg.update.channel !== 'stable') throw new Error('default channel=' + cfg.update.channel);
      cfg.update.channel = 'beta';
      await saveGlobalConfig(cfg);
      const again = await loadGlobalConfig();
      if (again.update.channel !== 'beta') throw new Error('reread channel=' + again.update.channel);
      console.log('OK');
    `;
    const out = execFileSync(process.execPath, ['--input-type=module', '-e', code], {
      env: { ...process.env, ROOST_HOME: dir },
      encoding: 'utf8',
    });
    assert.match(out, /OK/);
  } finally {
    await fs.rm(dir, { recursive: true, force: true });
  }
});
