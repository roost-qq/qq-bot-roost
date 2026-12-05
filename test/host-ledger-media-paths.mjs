// 宿主协议：账本图片「存在哪儿」。
//
// 背景：图片留档能力在 `media-store.js` 早就有了（入站/出站都存），
// 默认 `ledger.saveImages = false`。宿主（dsh-roost）是独立进程，猜不到框架
// 的数据目录，所以要由框架自己报一个准确路径——用户问「图存在哪」时，
// 面板得能直接打开那个文件夹。
//
// 开关现在也走这里：宿主配对默认带 `manage`（2026-12-04 起），`config.set` 放行
// `ledger` 键，改完热换 `mediaStore`。老配对只有 `read + message` 时会拿到 403，
// 宿主把这条翻译成「重新配对」——框架侧不替它兜底，仍按 scope 如实拒绝。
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

test('ledger.around：邻文里的图要补绝对路径', async () => {
  const mediaDir = path.join('/tmp', 'roost-home', 'data', 'bots', 'b1', 'ledger-media');
  const m = createMethods({
    runtime: {
      id: 'b1', name: '测试鸟', state: 'online', cfg: {}, api: null,
      ledger: {
        mediaDir,
        search: () => [],
        bySeq: () => ({ seq: 7, chatId: 'G1', kind: 'group', userId: 'U1', at: 1 }),
        timeline: () => [
          { seq: 6, chatId: 'G1', content: '前一句' },
          {
            seq: 7, chatId: 'G1', content: '[图片]', role: 'hit',
            media: [{ t: 'image', file: '20261205/aabb.png', w: 1, h: 1 }],
          },
          {
            seq: 8, chatId: 'G1', content: '[图片]',
            media: [{ t: 'image', file: '../../evil.png' }],
          },
        ],
      },
      groupName: () => '',
      identity: { openidOf: () => '' },
    },
    getState: () => ({ version: '0.0.0-test', seq: 1, connections: 1, counters: { ok: 0, fail: 0 } }),
  });

  const r = await m.call('ledger.around', { seq: 7 }, { scopes: READ });
  assert.equal(r.mediaDir, mediaDir);
  /** Windows 上 `path.join('/tmp', …)` 是 `\\tmp\\…`，resolve 之后才带盘符——按 resolve 比 */
  assert.equal(r.items[1].media[0].abs, path.resolve(mediaDir, '20261205', 'aabb.png'));
  assert.equal(r.items[1].media[0].file, '20261205/aabb.png', '相对路径要保留，面板还要按它读图');
  assert.equal(r.items[2].media[0].abs, undefined, '越界路径不给 abs');
  assert.equal('media' in r.items[0], false, '没图的行走原样');
});

test('ledger.context：按 eventId 取邻文时图也带绝对路径', async () => {
  const mediaDir = path.join('/tmp', 'roost-home', 'data', 'bots', 'b1', 'ledger-media');
  const m = createMethods({
    runtime: {
      id: 'b1', name: '测试鸟', state: 'online', cfg: {}, api: null,
      ledger: {
        mediaDir,
        search: () => [],
        get: () => ({ id: 'e1', seq: 3, chat_id: 'G1', at: 1 }),
        timeline: () => ([{
          seq: 3, chatId: 'G1', content: '[图片]', role: 'hit',
          media: [{ t: 'image', file: '20261205/ccdd.png' }],
        }]),
      },
      groupName: () => '',
      identity: { openidOf: () => '' },
    },
    getState: () => ({ version: '0.0.0-test', seq: 1, connections: 1, counters: { ok: 0, fail: 0 } }),
  });

  const r = await m.call('ledger.context', { aroundId: 'e1' }, { scopes: READ });
  assert.equal(r.ok, true);
  assert.equal(r.items[0].media[0].abs, path.resolve(mediaDir, '20261205', 'ccdd.png'));
});
