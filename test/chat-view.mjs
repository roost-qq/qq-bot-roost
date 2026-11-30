/**
 * 原生消息记录页的契约测试
 * ========================
 *
 * 钉三件事：
 *   1. /api/ledger/chat 用 history()（只有它 SELECT msg_id/ref_msg_idx），
 *      且白名单字段里不含整包 payload；
 *   2. /api/ledger/recall 调官方撤回、把错误码原样回前端（含撤别人无权限）；
 *   3. 本地表情收藏走独立目录，文件名与 MIME 白名单校验。
 *
 * 不起 HTTP 服务：直接读源码做静态契约 + 用真 ledger 验证字段来源。
 *
 * 跑法：node --test test/chat-view.mjs
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { createLedger } from '../src/ledger.js';

const serverSrc = fs.readFileSync(path.resolve('src/web/server.js'), 'utf8');
const html = fs.readFileSync(path.resolve('web/index.html'), 'utf8');
const appJs = fs.readFileSync(path.resolve('web/app.js'), 'utf8');

test('聊天页 API 走 history()：只有它 SELECT msg_id/ref_msg_idx', () => {
  assert.match(serverSrc, /pathname === '\/api\/ledger\/chat'/);
  const block = serverSrc.slice(serverSrc.indexOf("pathname === '/api/ledger/chat'"));
  const cut = block.slice(0, 6000);
  assert.match(cut, /ledger\.history\(/, '必须用 history() 而非 recent()');
  assert.match(cut, /byMsgIdx/, '引用要靠 byMsgIdx 反查被引用那条');
});

test('聊天页 API 白名单：不整包返回 payload，附件与 elements 都过字段白名单', () => {
  const start = serverSrc.indexOf("pathname === '/api/ledger/chat'");
  const block = serverSrc.slice(start, start + 7000);
  assert.match(block, /cleanElements/, 'elements 要脱敏');
  assert.match(block, /cleanAttachments/, '附件要脱敏');
  assert.doesNotMatch(block, /payload:\s*p\b|payload,\s*$/m, '不能把整包 payload 塞给前端');
  assert.match(block, /self:/, '要有自己发的标记（账本出站行没有 user_id）');
});

test('撤回：调官方 retract 方法，撤别人无权限回官方错误码', () => {
  const block = serverSrc.slice(serverSrc.indexOf("pathname === '/api/ledger/recall'"));
  const cut = block.slice(0, 2500);
  assert.match(cut, /retractGroupMessage/);
  assert.match(cut, /retractC2CMessage/);
  assert.match(cut, /40062003/, '普通成员只能撤自己的，要给句人话');
  assert.match(cut, /40064004/, '超过 2 分钟要给句人话');
  assert.doesNotMatch(cut, /isOwner|permission.*check/i, '不做本地权限预检，直接把官方错误回出去');
});

test('本地表情：文件名白名单 + MIME 白名单 + 独立目录', () => {
  assert.match(serverSrc, /function ledgerEmojiDir/);
  const block = serverSrc.slice(serverSrc.indexOf("pathname === '/api/ledger/emoji/favorite'"));
  const cut = block.slice(0, 3000);
  assert.match(cut, /png\|jpe?g\|gif\|webp/i, '只收四种图片');
  assert.match(cut, /20 \* 1024 \* 1024/, '20MB 上限');
  assert.match(serverSrc, /\^\[a-f0-9\]\{16\}\\\.\(png\|jpg\|gif\|webp\)\$/, '读文件时文件名严格校验');
});

test('发消息五档：/api/send 接收 markdown / ark / media / msgId', () => {
  const start = serverSrc.indexOf("pathname === '/api/send'");
  const cut = serverSrc.slice(start, start + 4000);
  for (const key of ['markdown', 'ark', 'media', 'msgId', 'eventId']) {
    assert.match(cut, new RegExp(key), `要支持 ${key}`);
  }
  assert.match(cut, /20 \* 1024 \* 1024/, '富媒体要放宽 body 上限');
});

test('真账本：history() 给出 msgId/refMsgIdx/quoted，recent() 不给', (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'roost-chat-view-'));
  const ledger = createLedger({ file: path.join(dir, 'events.db'), botId: 'main', retentionDays: 0 });
  ledger.open();
  t.after(() => {
    try { ledger.close(); } catch { /* 已关 */ }
    fs.rmSync(dir, { recursive: true, force: true, maxRetries: 6, retryDelay: 60 });
  });
  ledger.append({
    id: 'e1', kind: 'group', chatId: 'G1', userId: 'U1', userName: '甲',
    content: '你好', id: 'MID-1',
    msgIdx: 'IDX-1', raw: { timestamp: 1000 },
  });
  ledger.append({
    id: 'e2', kind: 'group', chatId: 'G1', userId: 'U2', userName: '乙',
    content: '引用', id: 'MID-2',
    refMsgIdx: 'IDX-1', quoted: '你好', raw: { timestamp: 2000 },
  });
  const hist = ledger.history({ chatId: 'G1', limit: 10 });
  assert.equal(hist.length, 2);
  const second = hist.find((r) => r.msgId === 'MID-2');
  assert.equal(second.refMsgIdx, 'IDX-1');
  assert.equal(second.quoted, '你好');
  const recent = ledger.recent({ chatId: 'G1', limit: 10 });
  assert.ok(!('msgId' in recent[0]), 'recent() 不该有 msgId——聊天页必须走 history()');
});

test('页面接线：页签、消息容器、五档输入、右键所需弹窗都在', () => {
  assert.match(html, /data-tab="chat"/);
  assert.match(html, /id="tab-chat"/);
  for (const id of ['chatSessions', 'chatMsgs', 'chatText', 'chatMd', 'chatArkTpl', 'chatMediaFile', 'chatRawDlg']) {
    assert.ok(html.includes(`id="${id}"`), `缺 ${id}`);
  }
  assert.match(appJs, /api\/ledger\/chat/);
  assert.match(appJs, /api\/ledger\/recall/);
  assert.match(appJs, /api\/ledger\/emoji\/favorite/);
  assert.match(appJs, /EventSource/, 'SSE 实时增量');
});
