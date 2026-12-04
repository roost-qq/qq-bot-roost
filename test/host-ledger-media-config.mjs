// 宿主协议：账本图片留档的「开关」。
//
// 背景：图片留档能力在 `media-store.js` 早就有（入站/出站都存），默认关闭。
// DSH 面板是用户主要操作的地方，要能开这个开关，所以 `config.set` 放行
// `ledger` 键（manage scope，宿主配对时默认已申请）。
//
// 这份测试盯三件事：
//   1. `ledger` 能通过白名单写进配置，且 **store 立刻热换**（不用重启）；
//   2. 单张上限的边界（64KB–50MB）挡住；
//   3. 关掉时 store 置空，不是留着旧 store 继续存。
//
// 必须先定 HOME 再 import：`config.js` 在模块求值时就把 HOME 定死了，
// 直接静态 import 会写到框架仓库自己的 `config/` 里。
//
// 跑法：node --test test/host-ledger-media-config.mjs

import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

const home = await fs.mkdtemp(path.join(os.tmpdir(), 'roost-ledger-media-cfg-'));
process.env.ROOST_HOME = home;

const { createMethods } = await import('../src/host/methods.js');

const MANAGE = new Set(['read', 'message', 'manage']);

function make({ saveImages = false } = {}) {
  const mediaDir = path.join(home, 'data', 'bots', 'b1', 'ledger-media');
  const ledger = {
    mediaDir,
    mediaStore: saveImages ? { dirOf: () => mediaDir } : null,
    search: () => [],
  };
  const m = createMethods({
    runtime: {
      id: 'b1',
      name: '测试鸟',
      state: 'online',
      cfg: { ledger: { saveImages, imageMaxKb: 2048 } },
      api: null,
      ledger,
      groupName: () => '',
      identity: { openidOf: () => '' },
    },
    getState: () => ({ version: '0.0.0-test', seq: 1, connections: 1, counters: { ok: 0, fail: 0 } }),
  });
  return { m, ledger, mediaDir };
}

test('config.set：能开账本图片留档，并立刻换上 mediaStore', async () => {
  const { m, ledger } = make();
  const r = await m.call('config.set', { ledger: { saveImages: true, imageMaxKb: 1024 } }, { scopes: MANAGE });

  assert.equal(r.ok, true);
  assert.deepEqual(r.keys, ['ledger']);
  assert.equal(r.config.ledger.saveImages, true);
  assert.equal(r.config.ledger.imageMaxKb, 1024);
  assert.ok(ledger.mediaStore, '开完必须立刻有 store，不能等重启');
  assert.equal(ledger.mediaStore.dirOf(), ledger.mediaDir, '目录不能换：根目录在构造时就定了');
});

test('config.set：关掉留档把 store 置空', async () => {
  const { m, ledger } = make({ saveImages: true });
  await m.call('config.set', { ledger: { saveImages: false } }, { scopes: MANAGE });
  assert.equal(ledger.mediaStore, null, '留着旧 store 等于「关了还在存」');
});

test('config.set：写盘后重新读取还在（重启不丢）', async () => {
  /**
   * 这条盯的是**写盘白名单**：`saveBotConfig` 只写它列出来的键，
   * 漏掉 `ledger` 的症状是「面板点了保存、重启全回到默认」——
   * 而单测里 store 已经热换好了，看不出这个问题。
   */
  const { m } = make();
  await m.call('config.set', { ledger: { saveImages: true, imageMaxKb: 1024 } }, { scopes: MANAGE });

  const { loadBotConfig } = await import('../src/config.js');
  const back = await loadBotConfig('b1');
  assert.equal(back.ledger.saveImages, true, '重启后必须还在，不然开关等于没做');
  assert.equal(back.ledger.imageMaxKb, 1024);
  assert.equal(back.ledger.retentionDays, 0, '没传的字段不能被这次写盘冲掉');
  assert.equal(back.ledger.enabled, true, 'enabled 也不能被冲成 undefined');
});

test('config.set：只改上限不能把开关带关（部分更新要按字段合并）', async () => {
  const { m, ledger } = make({ saveImages: true });
  await m.call('config.set', { ledger: { imageMaxKb: 4096 } }, { scopes: MANAGE });
  const after = await m.call('ledger.mediaPaths', {}, { scopes: new Set(['read']) });
  assert.equal(after.saveImages, true, '没传 saveImages 就该保持原值');
  assert.ok(ledger.mediaStore, 'store 不能被顺手清掉');
});

test('config.set：单张上限越界要拒，不能写进配置', async () => {
  const { m } = make();
  await assert.rejects(
    () => m.call('config.set', { ledger: { saveImages: true, imageMaxKb: 10 } }, { scopes: MANAGE }),
    /64–51200/,
  );
  await assert.rejects(
    () => m.call('config.set', { ledger: { saveImages: true, imageMaxKb: 99999 } }, { scopes: MANAGE }),
    /64–51200/,
  );
});

test('config.set：ledger 不是对象要拒', async () => {
  const { m } = make();
  await assert.rejects(
    () => m.call('config.set', { ledger: 'on' }, { scopes: MANAGE }),
    /要是对象/,
  );
});

test('config.set：没 manage 权限时拒（配对默认已申请，老的配对要重新点一次）', async () => {
  const { m } = make();
  await assert.rejects(
    () => m.call('config.set', { ledger: { saveImages: true } }, { scopes: new Set(['read', 'message']) }),
    /manage|NO_SCOPE|权限/,
  );
});
