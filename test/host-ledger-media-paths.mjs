// 宿主协议：账本图片「存在哪儿」。
//
// 背景：图片留档能力在 `media-store.js` 早就有了（入站/出站都存），
// 默认 `ledger.saveImages = false`。宿主（dsh-roost）是独立进程，猜不到框架
// 的数据目录，所以要由框架自己报一个准确路径——用户问「图存在哪」时，
// 面板得能直接打开那个文件夹。
//
// 为什么开关不在这里：宿主配对时只申请 `read + message`，没有 `manage`。
// 改配置（`config.set`）需要 manage，硬做只会得到 403；开关留在框架面板，
// 这里只负责如实显示「现在开没开」。
//
// 跑法：node --test test/host-ledger-media-paths.mjs

import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';

import { createMethods } from '../src/host/methods.js';

const READ = new Set(['read']);

function make({ saveImages = false } = {}) {
  const mediaDir = path.join('/tmp', 'roost-home', 'data', 'bots', 'b1', 'ledger-media');
  return createMethods({
    runtime: {
      id: 'b1',
      name: '测试鸟',
      state: 'online',
      cfg: { ledger: { saveImages } },
      api: null,
      ledger: {
        mediaDir,
        mediaStore: saveImages ? { dirOf: () => mediaDir } : null,
        search: () => [],
      },
      groupName: () => '',
      identity: { openidOf: () => '' },
    },
    getState: () => ({ version: '0.0.0-test', seq: 1, connections: 1, counters: { ok: 0, fail: 0 } }),
  });
}

test('ledger.mediaPaths：开关关着也报目录', async () => {
  const m = make();
  const r = await m.call('ledger.mediaPaths', {}, { scopes: READ });
  assert.equal(r.mediaDir, path.join('/tmp', 'roost-home', 'data', 'bots', 'b1', 'ledger-media'));
  assert.equal(r.saveImages, false, '如实说「现在没开」，别让用户以为图已经在存了');
});

test('ledger.mediaPaths：开着时 saveImages 为 true', async () => {
  const m = make({ saveImages: true });
  const r = await m.call('ledger.mediaPaths', {}, { scopes: READ });
  assert.equal(r.saveImages, true);
});

test('ledger.mediaPaths：只要 read scope', async () => {
  const m = make();
  await assert.rejects(
    () => m.call('ledger.mediaPaths', {}, { scopes: new Set(['message']) }),
    /read/,
  );
});
