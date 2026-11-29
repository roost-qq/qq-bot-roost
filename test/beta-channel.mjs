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
const { checkBeta, sumsGroups } = await import('../src/updater.js');

/** 只按 URL 片段返回假响应，避免单测访问真实网络 */
function fakeFetch(map) {
  return async (url) => {
    const hit = Object.entries(map).find(([frag]) => String(url).includes(frag));
    if (!hit) return { ok: false, status: 404 };
    const body = hit[1];
    return {
      ok: true,
      status: 200,
      text: async () => body,
      json: async () => JSON.parse(body),
    };
  };
}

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

test('Gitee 源订阅 beta：读 beta 分支版本，下载按分支拉树', async () => {
  const fetchText = fakeFetch({
    'raw/beta/package.json': JSON.stringify({ version: '1.2.2-beta.2' }),
  });
  const r = await checkBeta('1.2.1', { mirrorId: 'gitee', fetchText });
  assert.equal(r.ok, true);
  assert.equal(r.latest, '1.2.2-beta.2');
  assert.equal(r.source, 'gitee-beta');
  assert.equal(r.channel, 'beta');
  assert.equal(r.giteeRef, 'beta');
  assert.equal(r.hasUpdate, true);
  assert.match(r.htmlUrl, /gitee\.com\/.*\/tree\/beta$/);
});

test('beta 分支版本号不是预发布时拒绝，不用正式版冒充 beta', async () => {
  const fetchText = fakeFetch({
    'raw/beta/package.json': JSON.stringify({ version: '1.2.1' }),
  });
  const r = await checkBeta('1.2.1', { mirrorId: 'gitee', fetchText });
  assert.equal(r.ok, false);
  assert.match(r.error, /beta 分支版本号异常/);
});

test('GitHub beta 分支结果带 giteeRef=beta，供下载回退用', async () => {
  const r = await checkBeta('1.2.1', {
    mirrorId: 'auto',
    fetchText: fakeFetch({
      'raw.githubusercontent.com/': JSON.stringify({ version: '1.2.2-beta.4' }),
    }),
  });
  assert.equal(r.ok, true);
  assert.equal(r.latest, '1.2.2-beta.4');
  assert.equal(r.source, 'github-beta');
  assert.equal(r.giteeRef, 'beta');
  assert.equal(r.hasUpdate, true);
});

test('GitHub beta 按分支 HEAD 的 SHA 锁定整包，不打不存在的 tag', async () => {
  const sha = '70e72c5027e3aafbcdea3d73bdc5b488fab8cb32';
  const r = await checkBeta('1.2.1', {
    mirrorId: 'auto',
    fetchText: fakeFetch({
      'raw.githubusercontent.com/': JSON.stringify({ version: '1.2.3-beta.2' }),
      'api.github.com/repos/': JSON.stringify({ sha }),
    }),
  });
  assert.equal(r.ok, true);
  assert.equal(r.latest, '1.2.3-beta.2');
  assert.equal(r.tarball, `https://github.com/roost-qq/qq-bot-roost/archive/${sha}.tar.gz`);
  assert.doesNotMatch(r.tarball, /refs\/tags/, 'beta 不建 tag，整包地址不能指向 tag');
});

test('GitHub beta 取不到 SHA 时退回分支地址，仍能更新', async () => {
  const r = await checkBeta('1.2.1', {
    mirrorId: 'auto',
    // api.github.com 未 stub → 404 → 降级；raw 正常
    fetchText: fakeFetch({
      'raw.githubusercontent.com/': JSON.stringify({ version: '1.2.3-beta.2' }),
    }),
  });
  assert.equal(r.ok, true);
  assert.equal(r.tarball, 'https://github.com/roost-qq/qq-bot-roost/archive/refs/heads/beta.tar.gz');
  assert.doesNotMatch(r.tarball, /refs\/tags/);
});

test('Gitee beta 不依赖 tarball（按分支拉树），整包地址保持 tag 形态无碍', async () => {
  const r = await checkBeta('1.2.1', {
    mirrorId: 'gitee',
    fetchText: fakeFetch({
      'raw/beta/package.json': JSON.stringify({ version: '1.2.3-beta.2' }),
    }),
  });
  assert.equal(r.ok, true);
  assert.equal(r.giteeRef, 'beta');
  assert.match(r.tarball, /refs\/tags\/v1\.2\.3-beta\.2\.tar\.gz$/);
});

test('自动模式连不上 GitHub 时回退 Gitee beta 分支', async () => {
  const r = await checkBeta('1.2.1', {
    mirrorId: 'auto',
    fetchText: fakeFetch({ 'raw/beta/package.json': JSON.stringify({ version: '1.2.2-beta.2' }) }),
  });
  assert.equal(r.ok, true);
  assert.equal(r.source, 'gitee-beta');
  assert.equal(r.giteeRef, 'beta');
});

test('预发布版指纹源包含 beta 分支，正式版不额外探测', () => {
  const betaLabels = sumsGroups('1.2.2-beta.2').map((g) => g.label);
  assert.ok(betaLabels.includes('GitHub beta'));
  assert.ok(betaLabels.includes('Gitee beta'));
  assert.ok(betaLabels.indexOf('Gitee beta') < betaLabels.indexOf('Gitee master'));

  const stableLabels = sumsGroups('1.2.1').map((g) => g.label);
  assert.equal(stableLabels.includes('Gitee beta'), false);
  assert.ok(stableLabels.includes('Gitee master'));
});
