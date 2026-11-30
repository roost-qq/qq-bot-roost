/**
 * `ctx.push` 主动推送的富媒体回归（2026-11-30）
 * ===========================================
 *
 * 背景：`ctx.push` 早就有，但只吃字符串 —— 主动发图没有入口（`replyMedia` 绑死
 * 被动回复）。这一批给它加了段数组：文本合并一条、媒体各发一条 `msg_type=7`。
 *
 * 这里锁住五件事：
 *   1. **字符串入参一个字节都不变**（`payload` 只有 `content`），老调用方不受影响；
 *   2. 段数组里多段文本合并成一条，请求体是 `{ content }`；
 *   3. 媒体段走 `uploadMedia` / `uploadLocalFile` / `uploadLocalFileSharded`，
 *      发出去的是 `msgType: 7 + media.file_info`，**不带 content**；
 *   4. `requestId` 派生 `#t` / `#m0`，多段之间不互相顶掉幂等键；
 *   5. 频道（guild）拒绝富媒体；未知段类型明确报错。
 *
 * 跑法：node --test test/push-rich.mjs
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { pushRich, segmentsOf } from '../src/plugin/push-rich.js';

class FakeApi {
  constructor() {
    this.calls = [];
    this.fileInfo = 'FI-1';
  }

  async uploadMedia(scene, target, opts) {
    this.calls.push({ kind: 'uploadMedia', scene, target, opts });
    return { file_info: this.fileInfo };
  }

  async uploadLocalFile(scene, target, file, fileType) {
    this.calls.push({ kind: 'uploadLocalFile', scene, target, file, fileType });
    return { file_info: this.fileInfo };
  }

  async uploadLocalFileSharded(scene, target, file, fileType, opts) {
    this.calls.push({ kind: 'uploadLocalFileSharded', scene, target, file, fileType, opts });
    return { file_info: this.fileInfo };
  }
}

class FakeOutbound {
  constructor() {
    this.sent = [];
  }

  async send(opts) {
    this.sent.push(opts);
    return { id: `m-${this.sent.length}` };
  }
}

function deps() {
  const api = new FakeApi();
  const outbound = new FakeOutbound();
  return { api, outbound, pluginId: 'demo', log: {} };
}

test('字符串入参：payload 只有 content，requestId 与 plugin 照旧', async () => {
  const d = deps();
  await pushRich(d, 'G1', '今天的魂兽森林刷新了', { kind: 'group', requestId: 'req-1' });

  assert.equal(d.outbound.sent.length, 1);
  const o = d.outbound.sent[0];
  assert.deepEqual(o.payload, { content: '今天的魂兽森林刷新了' });
  assert.equal(o.kind, 'group');
  assert.equal(o.target, 'G1');
  assert.equal(o.chatKey, 'group:G1');
  assert.equal(o.requestId, 'req-1');
  assert.equal(o.plugin, 'demo');
  /** 没走上传 */
  assert.equal(d.api.calls.length, 0);
});

test('字符串入参：数字与 undefined 仍按老方式 String()', async () => {
  const d = deps();
  await pushRich(d, 'U1', 42, { kind: 'c2c' });
  assert.deepEqual(d.outbound.sent[0].payload, { content: '42' });

  await pushRich(d, 'U1', undefined, { kind: 'c2c' });
  assert.deepEqual(d.outbound.sent[1].payload, { content: '' });
});

test('单元素文本数组：仍走数组路径，返回数组并派生 #t', async () => {
  const d = deps();
  const r = await pushRich(d, 'G1', ['只有一段'], { kind: 'group', requestId: 'req-1' });
  assert.ok(Array.isArray(r), '数组入参必须返回数组，否则调用方按 [0] 取结果会拿到 undefined');
  assert.equal(r.length, 1);
  assert.equal(d.outbound.sent.length, 1);
  assert.deepEqual(d.outbound.sent[0].payload, { content: '只有一段' });
  assert.equal(d.outbound.sent[0].requestId, 'req-1#t');

  /** 没给 requestId 时同样返回数组，只是不派生幂等键 */
  const d2 = deps();
  const r2 = await pushRich(d2, 'G1', ['只有一段'], { kind: 'group' });
  assert.ok(Array.isArray(r2));
  assert.equal('requestId' in d2.outbound.sent[0], false);
});

test('段数组：多段文本合并成一条，媒体各发一条 msgType=7', async () => {
  const d = deps();
  await pushRich(d, 'G2', [
    '素材来了：',
    { type: 'image', file: Buffer.from('fake-png') },
    '看图',
  ], { kind: 'group', requestId: 'req-2' });

  assert.equal(d.outbound.sent.length, 2);

  const [text, media] = d.outbound.sent;
  assert.deepEqual(text.payload, { content: '素材来了：看图' });
  assert.equal(text.requestId, 'req-2#t');

  assert.equal(media.payload.msgType, 7);
  assert.deepEqual(media.payload.media, { file_info: 'FI-1' });
  assert.equal(media.payload.fileType, 1);
  /** 官方对 msg_type=7 的正文没有语义要求，带上非空 content 会被排成图文混排 */
  assert.equal('content' in media.payload, false);
  assert.equal(media.requestId, 'req-2#m0');

  /** 小 Buffer 走 base64 直传 */
  const up = d.api.calls[0];
  assert.equal(up.kind, 'uploadMedia');
  assert.equal(up.scene, 'group');
  assert.equal(up.target, 'G2');
  assert.equal(up.opts.fileType, 1);
  assert.equal(Buffer.from(up.opts.fileData, 'base64').toString(), 'fake-png');
});

test('没有 requestId 时不派生任何幂等键', async () => {
  const d = deps();
  await pushRich(d, 'G3', [{ type: 'image', file: Buffer.from('x') }], { kind: 'group' });
  assert.equal(d.outbound.sent.length, 1);
  assert.equal('requestId' in d.outbound.sent[0], false);
});

test('data:/base64:// 都能当图片源', async () => {
  const d = deps();
  const png = Buffer.from('PNGDATA');
  await pushRich(d, 'G4', [
    { type: 'image', file: `data:image/png;base64,${png.toString('base64')}` },
    { type: 'image', file: `base64://${png.toString('base64')}` },
  ], { kind: 'group' });

  assert.equal(d.outbound.sent.length, 2);
  assert.equal(d.api.calls.length, 2);
  for (const c of d.api.calls) {
    assert.equal(c.kind, 'uploadMedia');
    assert.equal(Buffer.from(c.opts.fileData, 'base64').toString(), 'PNGDATA');
  }
  /** 文件名应带 .png（来自 data URL 的 mime） */
  assert.match(d.api.calls[0].opts.fileName, /\.png$/);
});

test('http(s) URL 走 uploadMedia({ url })，不读本地文件', async () => {
  const d = deps();
  await pushRich(d, 'G5', [{ type: 'image', file: 'https://example.com/a.png' }], { kind: 'group' });
  const up = d.api.calls[0];
  assert.equal(up.kind, 'uploadMedia');
  assert.equal(up.opts.url, 'https://example.com/a.png');
  assert.equal(up.opts.fileData, undefined);
});

test('本地小文件走 uploadLocalFile，路径在调用前就拍成绝对路径', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'push-rich-'));
  const file = path.join(dir, 'a.png');
  fs.writeFileSync(file, 'small');

  const d = deps();
  await pushRich(d, 'G6', [{ type: 'image', file }], { kind: 'group' });

  const up = d.api.calls[0];
  assert.equal(up.kind, 'uploadLocalFile');
  assert.equal(up.file, path.resolve(file));
  assert.equal(up.fileType, 1);

  fs.rmSync(dir, { recursive: true, force: true });
});

test('超过 5MB 的 Buffer 落临时文件走分片，且用完删掉', async () => {
  const big = Buffer.alloc(5 * 1024 * 1024 + 1024, 1);
  const d = deps();
  await pushRich(d, 'G7', [{ type: 'video', file: big, name: 'v.mp4' }], { kind: 'group' });

  const up = d.api.calls[0];
  assert.equal(up.kind, 'uploadLocalFileSharded');
  assert.equal(up.fileType, 2);
  assert.equal(path.basename(up.file) === 'v.mp4', false); // 临时文件名带随机段
  assert.match(path.extname(up.file), /\.mp4$/);
  assert.equal(fs.existsSync(up.file), false);
  assert.equal(d.outbound.sent[0].payload.fileType, 2);
});

test('超软限的本地文件降级为 FILE 类型', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'push-rich-'));
  const file = path.join(dir, 'big.png');
  /** 稀疏文件：写 21MB 的零，不进磁盘也不慢 */
  const fd = fs.openSync(file, 'w');
  fs.ftruncateSync(fd, 21 * 1024 * 1024);
  fs.closeSync(fd);

  const d = deps();
  await pushRich(d, 'G8', [{ type: 'image', file }], { kind: 'group' });

  const up = d.api.calls[0];
  assert.equal(up.fileType, 4);
  assert.equal(up.kind, 'uploadLocalFileSharded');
  assert.equal(d.outbound.sent[0].payload.fileType, 4);

  fs.rmSync(dir, { recursive: true, force: true });
});

test('频道（guild）拒绝富媒体，纯文本仍可发', async () => {
  const d = deps();
  await assert.rejects(
    () => pushRich(d, 'C1', [{ type: 'image', file: Buffer.from('x') }], { kind: 'guild' }),
    /不支持主动富媒体/,
  );
  /** 失败前不该已经发出文本 */
  assert.equal(d.outbound.sent.length, 0);

  await pushRich(d, 'C1', '只有文字', { kind: 'guild' });
  assert.deepEqual(d.outbound.sent[0].payload, { content: '只有文字' });
});

test('未知段类型与缺 file 都要报错', () => {
  assert.throws(() => segmentsOf([{ type: 'dice' }]), /不支持的消息段类型/);
  assert.throws(() => segmentsOf([{ type: 'image' }]), /缺少 file/);
});

test('一次推多个媒体：requestId 依次派生', async () => {
  const d = deps();
  await pushRich(d, 'G9', [
    { type: 'image', file: Buffer.from('a') },
    { type: 'file', file: Buffer.from('b'), name: 'x.txt' },
  ], { kind: 'group', requestId: 'req-9' });

  assert.equal(d.outbound.sent.length, 2);
  assert.equal(d.outbound.sent[0].requestId, 'req-9#m0');
  assert.equal(d.outbound.sent[1].requestId, 'req-9#m1');
  assert.equal(d.outbound.sent[1].payload.fileType, 4);
});

test('markdown 段：payload 只有 markdown，且文本与之互斥', async () => {
  const d = deps();
  await pushRich(d, 'G3', [
    { type: 'markdown', text: '请 <qqbot-at-user id="OPENID-1" /> 先绑定' },
  ], { kind: 'group', requestId: 'req-3' });

  assert.equal(d.outbound.sent.length, 1);
  const o = d.outbound.sent[0];
  /**
   * markdown 走 `msg_type=2`，而 `content` 必须为空（官方 40034008 / 304061）。
   * 这里不显式带 msgType —— `buildSendPayload` 见到 markdown 会设成 2。
   */
  assert.deepEqual(o.payload, { markdown: { content: '请 <qqbot-at-user id="OPENID-1" /> 先绑定' } });
  assert.equal(o.requestId, 'req-3#md');
});

test('markdown 与文本同时给：只发 markdown，不拆成两条', async () => {
  const d = deps();
  await pushRich(d, 'G4', [
    '这段会被忽略',
    { type: 'markdown', text: '正文' },
  ], { kind: 'group' });

  assert.equal(d.outbound.sent.length, 1);
  assert.deepEqual(d.outbound.sent[0].payload, { markdown: { content: '正文' } });
});

test('markdown + 媒体：先 markdown 后图片', async () => {
  const d = deps();
  await pushRich(d, 'G5', [
    { type: 'markdown', text: '报告' },
    { type: 'image', file: Buffer.from('fake-png') },
  ], { kind: 'group', requestId: 'req-5' });

  assert.equal(d.outbound.sent.length, 2);
  assert.deepEqual(d.outbound.sent[0].payload, { markdown: { content: '报告' } });
  assert.equal(d.outbound.sent[0].requestId, 'req-5#md');
  assert.equal(d.outbound.sent[1].payload.msgType, 7);
  assert.equal(d.outbound.sent[1].requestId, 'req-5#m0');
});

test('segmentsOf 接受 markdown 的两种写法', () => {
  const segs = segmentsOf([
    { type: 'markdown', text: 'a' },
    { type: 'markdown', data: { content: 'b' } },
  ]);
  assert.deepEqual(segs, [
    { type: 'markdown', text: 'a' },
    { type: 'markdown', text: 'b' },
  ]);
});
