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
  const block = serverSrc.slice(start, start + 12000);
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
  /** 收藏接口现在支持 url 代拉，代码变长，窗口放宽到 5000 */
  const cut = block.slice(0, 5000);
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

test('图片识别：账本 media 用 t 字段（不是 type），前端要认得', () => {
  const appSrc = fs.readFileSync(path.resolve('web/app.js'), 'utf8');
  const block = appSrc.slice(appSrc.indexOf('let media = Array.isArray(m?.media)'));
  const cut = block.slice(0, 900);
  assert.match(cut, /a\?\.t\s*\|\|\s*a\?\.type/, '要兼容账本的 t 字段和常见的 type 字段');
  assert.match(cut, /startsWith\('image'\)/, 'image/png 这类 contentType 也要认');
  /** 后端拼 URL 必须带 bot，否则多机器人场景下 <img> 会 404 */
  const serverBlock = fs.readFileSync(path.resolve('src/web/server.js'), 'utf8');
  const api = serverBlock.slice(serverBlock.indexOf("pathname === '/api/ledger/chat'"), serverBlock.indexOf("pathname === '/api/ledger'"));
  assert.match(api, /ledger\/media\?bot=/, '图片 URL 带 bot 参数');
});

test('刷新后 #chat 不卡加载中：初始化走 activateTab 而非 click', () => {
  const appSrc = fs.readFileSync(path.resolve('web/app.js'), 'utf8');
  assert.match(appSrc, /if \(name === 'chat'\) \{[\s\S]{0,300}chatBind\(\)/,
    'activateTab 里要初始化聊天页（刷新 hash=#chat 才不会停在「加载中」）');
  assert.doesNotMatch(appSrc, /document\.addEventListener\('click', \(e\) => \{[\s\S]{0,200}closest\?\('\[data-tab="chat"\]'\)/,
    '不能只靠 click 初始化（刷新不触发 click）');
  assert.match(appSrc, /setTimeout\(\(\) => \{[\s\S]{0,200}chatBind\(\); chatLoadSessions\(\);/,
    '要延后一个 tick，否则启动阶段会踩 chat 常量的 TDZ');
});

test('自动被动回复：无开关，引用优先否则用最新消息，超窗由后端降级', () => {
  const appSrc = fs.readFileSync(path.resolve('web/app.js'), 'utf8');
  const htmlSrc = fs.readFileSync(path.resolve('web/index.html'), 'utf8');
  assert.doesNotMatch(htmlSrc, /chatPassive/, 'msg_id 回复开关已去掉');
  assert.match(appSrc, /const replyId = chat\.quote\?\.msgId \|\| chat\.current\?\.lastMsgId/,
    '引用优先，没引用用最新消息');
  assert.match(appSrc, /function chatRefreshLastMsgId/, '要有取最新 msgId 的函数');
  /** 降级在后端 outbound：超被动窗口自动改主动，前端不做判断 */
  const outbound = fs.readFileSync(path.resolve('src/outbound.js'), 'utf8');
  assert.match(outbound, /downgradeToActive !== false/, '降级默认开启');
  assert.match(outbound, /delete body\.msgId[\s\S]{0,120}active = true/,
    '超窗时删掉 msgId 改发主动');
});

test('合并转发：后端保留 children/author/附件，前端默认折叠且支持嵌套', () => {
  const serverSrc = fs.readFileSync(path.resolve('src/web/server.js'), 'utf8');
  const clean = serverSrc.slice(serverSrc.indexOf('const cleanElements'), serverSrc.indexOf('const cleanElements') + 3500);
  assert.match(clean, /e\.children/, '白名单要保留合并转发的 children');
  assert.match(clean, /e\.author/, '子消息的发言人也要保留');
  assert.match(clean, /e\.attachments/, '子消息的图片附件要保留');
  const appSrc = fs.readFileSync(path.resolve('web/app.js'), 'utf8');
  assert.match(appSrc, /function chatForwardHtml/, '要有折叠卡片渲染函数');
  assert.match(appSrc, /<details class="chat-forward">/, '默认折叠（details 不加 open）');
  assert.match(appSrc, /chatForwardHtml\(c\)/, '支持嵌套转发');
  assert.match(appSrc, /chat-forward-img/, '展开后子消息图片要渲染');
  /** 老账本的纯文本转发也要折叠 */
  assert.match(appSrc, /群聊的聊天记录/, '纯文本转发也要识别');
});

test('TDZ：cleanAttachments 必须在 cleanElements 之前定义（否则 /api/ledger/chat 抛错）', () => {
  const serverSrc = fs.readFileSync(path.resolve('src/web/server.js'), 'utf8');
  const a = serverSrc.indexOf('const cleanAttachments =');
  const b = serverSrc.indexOf('const cleanElements =');
  assert.ok(a > 0 && b > 0, '两个函数都要存在');
  assert.ok(a < b, 'cleanElements 里调用了 cleanAttachments，定义必须在前，否则 TDZ 抛 ReferenceError');
});

test('合并转发去重：按正文+图片文件名，官方重复上报只显示一条', () => {
  const appSrc = fs.readFileSync(path.resolve('web/app.js'), 'utf8');
  assert.match(appSrc, /seenFwd/, '转发子消息要去重');
  assert.match(appSrc, /官方上报的合并转发常把同一条消息报两遍/, '要有去重原因注释');
  assert.match(appSrc, /body.*files|files.*body/, '去重键包含正文和图片文件名');
});

test('转发图片本地缓存：QQ 直链走后端落盘代理，域名白名单防 SSRF', () => {
  const serverSrc = fs.readFileSync(path.resolve('src/web/server.js'), 'utf8');
  assert.match(serverSrc, /pathname === '\/api\/ledger\/media\/cache'/, '要有缓存路由');
  assert.match(serverSrc, /multimedia\.nt\.qq\.com\.cn/, '域名白名单');
  assert.match(serverSrc, /store\.saveFromUrl/, '复用 media-store 落盘');
  const appSrc = fs.readFileSync(path.resolve('web/app.js'), 'utf8');
  assert.match(appSrc, /chatCacheForwardImages/, '前端按需缓存');
  assert.match(appSrc, /data-qq-url/, '转发图片要标记直链');
});

test('Ark 模板与锅巴一致：三模板、空字段不发、#LIST# 用 obj_kv', () => {
  const appSrc = fs.readFileSync(path.resolve('web/app.js'), 'utf8');
  assert.match(appSrc, /const ARK_TEMPLATES = \{/, '要有模板定义');
  for (const id of [23, 24, 37]) assert.match(appSrc, new RegExp(`\\b${id}: \\{ name:`), `缺模板 ${id}`);
  assert.match(appSrc, /if \(v\) kv\.push/, '空字段不发');
  assert.match(appSrc, /obj_kv/, '模板23 的 #LIST# 用官方 obj_kv 结构');
});

test('素材缩略图用 previewUrl（带票据），插入正文用 url（可引用）', () => {
  const appSrc = fs.readFileSync(path.resolve('web/app.js'), 'utf8');
  assert.match(appSrc, /\/api\/media-images\/\$\{encodeURIComponent\(String\(x\.imageId/, '缩略图走按 id 代理，不用会过期的 previewUrl');
  assert.match(appSrc, /data-url="\$\{escapeHtml\(String\(x\.url/, '插入正文仍用 url');
});

test('富媒体多文件自适应：多文件选择、类型图标、逐个发送', () => {
  const appSrc = fs.readFileSync(path.resolve('web/app.js'), 'utf8');
  const html = fs.readFileSync(path.resolve('web/index.html'), 'utf8');
  assert.match(html, /id="chatMediaFile" multiple/, '支持多文件');
  assert.match(appSrc, /function chatMediaIcon/, '按 MIME/扩展名判定类型');
  assert.match(appSrc, /for \(const file of files\)/, '多文件逐个发');
});

test('自己发的消息有昵称：出站行没 author 时补机器人名，前端不显示问号', () => {
  const serverSrc = fs.readFileSync(path.resolve('ts-src/web/server.ts'), 'utf8');
  assert.match(serverSrc, /nickname: authorNick \|\| \(String\(r\?\.userId/, '出站行补机器人昵称');
  assert.match(serverSrc, /rt\?\.name \?\? rt\?\.id/, '用机器人自己的名字');
});

test('被动窗口降级：/api/send 传 receivedAt，超窗自动转主动而不是报错', () => {
  const serverSrc = fs.readFileSync(path.resolve('ts-src/web/server.ts'), 'utf8');
  const send = serverSrc.slice(serverSrc.indexOf("pathname === '/api/send'"), serverSrc.indexOf("pathname === '/api/send'") + 5000);
  assert.match(send, /byMsgId\(String\(msgId\)\)/, '按 msgId 查接收时间');
  assert.match(send, /receivedAt,/, '把 receivedAt 传给 outbound');
  const out = fs.readFileSync(path.resolve('src/outbound.js'), 'utf8');
  assert.match(out, /if \(!this\.downgrade\)/, '降级开关存在');
  assert.match(out, /delete body\.msgId[\s\S]{0,150}active = true/, '超窗删 msgId 转主动');
});

test('素材图不裂：按 imageId 走代理，后端每次取新鲜 previewUrl', () => {
  const serverSrc = fs.readFileSync(path.resolve('ts-src/web/server.ts'), 'utf8');
  assert.match(serverSrc, /media-images\/.*\/file/, '要有按 id 取图的代理路由');
  assert.match(serverSrc, /listMediaImages/, '每次重新列素材拿新鲜预览地址');
  const appSrc = fs.readFileSync(path.resolve('web/app.js'), 'utf8');
  assert.match(appSrc, /\/api\/media-images\/\$\{encodeURIComponent/, '素材缩略图走代理');
});

test('表情面板最近使用：localStorage 跨会话，显示用 showUrl', () => {
  const appSrc = fs.readFileSync(path.resolve('web/app.js'), 'utf8');
  assert.match(appSrc, /qqbot_chat_recent_emoji/, '最近使用存 localStorage');
  assert.match(appSrc, /emojiTab === 'recent'/, '有最近使用 tab');
  assert.match(appSrc, /showUrl \|\| x\.url/, '显示和发送分开 URL');
});

// ============ 锅巴对标记全实现（全做批次） ============

test('图片放大预览：lightbox 支持缩放/下载，点图打开', () => {
  const html = fs.readFileSync(path.resolve('web/index.html'), 'utf8');
  const app = fs.readFileSync(path.resolve('web/app.js'), 'utf8');
  assert.match(html, /id="chatLightbox"/, '有 lightbox 弹窗');
  assert.match(html, /chatLbZoomIn|chatLbDownload/, '有缩放和下载按钮');
  assert.match(app, /data-preview/, '图片标记可预览');
  assert.match(app, /showModal/, '点击打开弹窗');
});

test('视频/语音/文件/Ark 接收侧渲染齐全', () => {
  const app = fs.readFileSync(path.resolve('web/app.js'), 'utf8');
  assert.match(app, /<video class="chat-video"/, '视频播放器');
  assert.match(app, /<audio controls/, '语音播放器');
  assert.match(app, /chat-asr/, '语音转写文本');
  assert.match(app, /function chatArkHtml/, 'Ark 卡片渲染');
  const svr = fs.readFileSync(path.resolve('ts-src/web/server.ts'), 'utf8');
  assert.match(svr, /item\.ark = \{/, '后端白名单保留 ark');
});

test('撤回回显：localStorage 持久化 + 压暗删除线标记', () => {
  const app = fs.readFileSync(path.resolve('web/app.js'), 'utf8');
  assert.match(app, /qqbot_chat_recalled/, '撤回状态持久化');
  assert.match(app, /chatIsRecalled/, '渲染时判断撤回');
  const css = fs.readFileSync(path.resolve('web/style.css'), 'utf8');
  assert.match(css, /chat-msg\.recalled.*opacity/, '撤回压暗');
  assert.match(css, /is-recalled.*line-through/, '撤回删除线');
});

test('SSE 消息补全字段 + 不误计未读', () => {
  const app = fs.readFileSync(path.resolve('web/app.js'), 'utf8');
  assert.match(app, /card: String\(m\?\.card \|\| m\?\.userName/, 'SSE 补 card');
  assert.match(app, /ark: m\?\.ark/, 'SSE 透传 ark');
  assert.match(app, /chatSaveMeta\(key, \{ unread: n \}\)/, '未读持久化');
});

test('会话管理：右键菜单/摘要/跨天日期/全文搜索/引用跳转', () => {
  const app = fs.readFileSync(path.resolve('web/app.js'), 'utf8');
  const svr = fs.readFileSync(path.resolve('ts-src/web/server.ts'), 'utf8');
  assert.match(app, /function chatSessionMenu/, '会话右键菜单');
  assert.match(app, /chatShortTime/, '跨天日期');
  assert.match(app, /api\/ledger\/search/, '全文搜索');
  assert.match(app, /chat-hit/, '引用跳转高亮');
  assert.match(svr, /lastContent/, '后端返回最后一条摘要');
});

test('右键菜单扩展 + 状态提示', () => {
  const app = fs.readFileSync(path.resolve('web/app.js'), 'utf8');
  const html = fs.readFileSync(path.resolve('web/index.html'), 'utf8');
  for (const act of ['@ TA', '复读这条', '复制图片']) assert.ok(app.includes(act), `缺菜单项 ${act}`);
  assert.match(app, /function chatCopyImages/, '复制图片实现');
  assert.match(html, /id="chatSseWarn"/, 'SSE 断线提示');
  assert.match(app, /加载中…/, '加载按钮状态');
});

test('复制图片：剪贴板只认 PNG，非 PNG 先转码（GIF 会抛 not supported）', () => {
  const app = fs.readFileSync(path.resolve('web/app.js'), 'utf8');
  assert.match(app, /function blobToPng/, '要有转码函数');
  // ClipboardItem 的键必须写死 image/png：照抄 blob.type 会在 image/gif 上抛
  // "Type image/gif not supported on write"
  assert.match(app, /new ClipboardItem\(\{ 'image\/png': png \}\)/, 'ClipboardItem 固定 image/png');
  assert.ok(
    !/new ClipboardItem\(\{ \[blob\.type/.test(app),
    '不能再用 blob.type 当 ClipboardItem 的键',
  );
  // Chromium 不支持一次写多个 item，多图必须只写一张
  assert.match(app, /navigator\.clipboard\.write\(\[picked\]\)/, '一次只写一张');
});

test('粘贴图片：扩展名按文件头定，不照抄 File.type', () => {
  const app = fs.readFileSync(path.resolve('web/app.js'), 'utf8');
  assert.match(app, /function sniffImageExt/, '要有文件头嗅探');
  assert.match(app, /name: `paste-\$\{Date\.now\(\)\}-\$\{idx\}\.\$\{ext\}`/, '粘贴文件名带嗅探出的扩展名');
  assert.ok(
    !/name: `paste-\$\{Date\.now\(\)\}\.png`/.test(app),
    '不能写死 .png：剪贴板里的 JPEG 常被报成 image/png，后端会报「扩展名与实际格式不符」',
  );
});

test('真 @：用官方 markdown 标签 qqbot-at-user，openid 直接用不需转 QQ 号', () => {
  const app = fs.readFileSync(path.resolve('web/app.js'), 'utf8');
  assert.match(app, /qqbot-at-user id=/, '用官方 at 标签');
  assert.match(app, /chat\.atList\.push\(\{ openid/, 'atList 存 openid');
  assert.match(app, /chatRichInsertAt/, '@ 插入原子节点');
  assert.match(app, /chat\.atList = \[\]/, '发送后清空 atList');
  /**
   * 参考对照：插件适配层早就有同一结论。
   * `plugins/` 整个目录在 .gitignore 里（不随框架分发），CI 上没有这份文件，
   * 所以这里只能「本地存在才校验」，不能当硬断言。
   */
  const compatPath = path.resolve('plugins/yunzai-compat/lib/at-openid.mjs');
  if (fs.existsSync(compatPath)) {
    assert.match(fs.readFileSync(compatPath, 'utf8'), /qqbot-at-user/, '锅巴适配同一方案');
  }
});

test('历史加载竞态：快速切会话时旧响应不能覆盖新会话 + 失败可见提示', () => {
  const app = fs.readFileSync(path.resolve('web/app.js'), 'utf8');
  assert.match(app, /historySeq: 0/, '有请求序号');
  assert.match(app, /mySeq !== chat\.historySeq/, '旧响应被丢弃');
  assert.match(app, /wantedChatId/, '锁定目标会话');
  assert.match(app, /chatRetry/, '失败有重试入口');
});

test('会话选中态明显：和 hover 区分（主色条+加粗）', () => {
  const css = fs.readFileSync(path.resolve('web/style.css'), 'utf8');
  assert.match(css, /\.chat-session\.active[\s\S]{0,300}box-shadow: inset 3px 0 0 var\(--primary\)/, '选中态有主色竖条');
  assert.match(css, /chat-session\.active \.chat-session-name[^}]*font-weight: 700/, '选中态名字加粗');
});

test('账本页用 fast=1 避免 2.5 秒群名等待卡加载中', () => {
  const app = fs.readFileSync(path.resolve('web/app.js'), 'utf8');
  const fn = app.slice(app.indexOf('async function loadLedger()'), app.indexOf('async function loadLedger()') + 600);
  assert.match(fn, /ledger\/stats\?fast=1/, '账本页用 fast');
  assert.match(fn, /setTimeout/, '群名后台补后静默刷新');
});

test('群名本地缓存：拿到过名字就存 localStorage，首屏不等后端补拉', () => {
  const app = fs.readFileSync(path.resolve('web/app.js'), 'utf8');
  assert.match(app, /qqbot_chat_names/, '有群名缓存键');
  assert.match(app, /function chatRememberName/, '记名函数');
  assert.match(app, /chatNames\(\)\[String\(s\?\.chatId\)\]/, '会话列表用缓存名');
  assert.match(app, /chatNames\(\)\[id\]/, '账本页也用缓存名');
});

test('账本按会话删除：countFor 数得出、remove 也必须删得掉（以前 removed=0）', async () => {
  const { createLedger } = await import('../src/ledger.js');
  const fs = await import('node:fs/promises');
  const os = await import('node:os');
  const path = await import('node:path');
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'roost-del-'));
  try {
    const L = createLedger({ file: path.join(dir, 'e.db'), botId: 't', enabled: true });
    L.open();
    L.append({ kind: 'group', chatId: 'G1', content: 'a', at: 1 });
    L.append({ kind: 'group', chatId: 'G1', content: 'b', at: 2 });
    L.append({ kind: 'group', chatId: 'G2', content: 'c', at: 3 });
    assert.equal(L.countFor({ chatId: 'G1' }), 2);
    const r = L.remove({ chatId: 'G1' });
    assert.equal(r.removed, 2, '按会话删除要真的删掉');
    assert.equal(L.countFor({ chatId: 'G1' }), 0);
    assert.equal(L.countFor({ chatId: 'G2' }), 1, '不能误删别的会话');
    L.close();
  } finally { await fs.rm(dir, { recursive: true, force: true }); }
});

test('群私聊切换竞态 + 标题残留 + 加载占位兜底', () => {
  const app = fs.readFileSync(path.resolve('web/app.js'), 'utf8');
  assert.match(app, /sessionsSeq: 0/, '会话列表请求序号');
  assert.match(app, /wantedKind !== chat\.kind/, '切类型时丢弃旧响应');
  assert.match(app, /加载中…'\).*chatPaintSessions/, '加载占位兜底重绘');
  const svr = fs.readFileSync(path.resolve('ts-src/web/server.ts'), 'utf8');
  assert.match(svr, /isShell.*no-store/, '静态资源禁缓存');
});

test('锅巴对比修复：SSE 去重不折叠、翻页游标不被伪 seq 污染', () => {
  const app = fs.readFileSync(path.resolve('web/app.js'), 'utf8');
  assert.match(app, /seq: -\(\+\+chat\.liveSeq\)/, 'SSE 用负数伪 seq');
  assert.match(app, /realSeqs.*filter\(\(n\) => n > 0\)/, 'beforeSeq 只取正数');
  assert.ok(app.includes('`idx:${idx}`'), 'msgIdx 兜底 key');
  assert.ok(app.includes('`m:${Number(m?.at)'), '内容 hash 兜底');
});

test('锅巴对比修复：ResizeObserver 跟随 + grew 判断 + 长图/表情包/日期分隔', () => {
  const app = fs.readFileSync(path.resolve('web/app.js'), 'utf8');
  const css = fs.readFileSync(path.resolve('web/style.css'), 'utf8');
  assert.match(app, /new ResizeObserver/, 'ResizeObserver 贴底');
  assert.match(app, /const grew = box\.scrollHeight !== lastChatHeight/, 'grew 判断');
  assert.match(app, /isSticker/, '表情包小图');
  assert.match(app, /chat-day-mark/, '跨天日期分隔');
  assert.match(css, /chat-img-more/, '长图提示样式');
});

test('图片缩放居中：width/height 缩放 + flex 居中，不用 transform', () => {
  const app = fs.readFileSync(path.resolve('web/app.js'), 'utf8');
  const css = fs.readFileSync(path.resolve('web/style.css'), 'utf8');
  assert.match(app, /lbImg\.style\.width/, '用 width 缩放');
  assert.match(css, /\.chat-lb-stage[\s\S]*display: flex[\s\S]*align-items: center[\s\S]*justify-content: center/, 'flex 居中');
  assert.doesNotMatch(css, /chat-lb-stage img[^}]*transform-origin/, '不再用 transform');
});

test('右键菜单：图片选项按有图显示，撤回对所有带 msgId 的消息开放', () => {
  const app = fs.readFileSync(path.resolve('web/app.js'), 'utf8');
  const fn = app.slice(app.indexOf('function chatContextMenu'), app.indexOf('function chatContextMenu') + 1200);
  assert.match(fn, /hasImage/, '按有图片判断');
  assert.ok(!/if \(m\?\.msgId\) choices\.push\(\['fav'/.test(fn), '收藏不再无条件');
  assert.match(fn, /if \(m\?\.msgId\) choices\.splice\(2, 0, \['recall'/, '撤回所有消息');
});

test('启动会话列表等 CURRENT_BOT 就绪，避免不带 bot 的空响应', () => {
  const app = fs.readFileSync(path.resolve('web/app.js'), 'utf8');
  const fn = app.slice(app.indexOf('async function chatLoadSessions()'), app.indexOf('async function chatLoadSessions()') + 500);
  assert.match(fn, /!CURRENT_BOT/, '检查 bot 就绪');
  assert.match(fn, /setTimeout\(r, 100\)/, '轮询等待');
});

test('右键菜单挂 body 下，避免 transform 祖先导致 fixed 偏移', () => {
  const html = fs.readFileSync(path.resolve('web/index.html'), 'utf8');
  const menuIdx = html.indexOf('id="chatMenu"');
  const bodyIdx = html.lastIndexOf('</body>');
  const tabIdx = html.indexOf('id="tab-chat"');
  assert.ok(menuIdx > tabIdx && menuIdx < bodyIdx, '菜单在 tab-chat 之后、body 之前（即挂 body 末尾）');
});

test('@ 输入：蓝色 inline 显示 + 整段删除 + 发送转官方标签', () => {
  const app = fs.readFileSync(path.resolve('web/app.js'), 'utf8');
  assert.match(app, /function chatPaintInputHl/, '输入框高亮渲染');
  assert.match(app, /chat-at-inline/, '蓝色 inline 类');
  assert.ok(/e\.key !== 'Backspace'/.test(app), '退格整段删');
  assert.match(app, /function chatApplyAtTags/, '发送时转换函数');
  assert.match(app, /chatApplyAtTags\(text\)/, '发送时转官方标签');
  assert.match(app, /function chatNeedMarkdown/, '自动判断要不要走 markdown');
});

test('消息里的 @ 标签反查成 @昵称，而不是被过滤成孤零零的 @', () => {
  const svr = fs.readFileSync(path.resolve('ts-src/web/server.ts'), 'utf8');
  assert.match(svr, /function resolveAtNames/, '反查函数');
  assert.match(svr, /recentPeople.*get/, '从 people 缓存查昵称');
  assert.match(svr, /ledgerTextOf\(withNames\)/, '从原文就地替换后重新清洗（严谨按位）');
  assert.match(svr, /id\.slice\(0, 8\)/, '查不到名字用短 openid 兜底，@ 不丢');
  assert.match(svr, /content: resolveAtNames/, '映射里使用');
  /** 账本层仍把标签剥成 @（纯函数无上下文），面板层补名字 */
  const led = fs.readFileSync(path.resolve('ts-src/ledger-text.ts'), 'utf8');
  assert.match(led, /qqbot-at-user.*'@'/, '账本层留 @ 占位');
});

test('@ 高亮：真实标记 + 保守特征，非真实@不加粗只蓝色', () => {
  const app = fs.readFileSync(path.resolve('web/app.js'), 'utf8');
  const css = fs.readFileSync(path.resolve('web/style.css'), 'utf8');
  assert.match(app, /u0001/, '真实 at 标记');
  assert.match(app, /u0000/, '占位保护');
  assert.ok(/A-Za-z0-9_\]{1,20\}/.test(app), '保守中文/字母匹配');
  assert.match(css, /\.chat-at \{ color: var\(--primary\); \}/, '只蓝色不加粗');
  assert.ok(!/\.chat-at \{ color: var\(--primary\); font-weight/.test(css), '没有加粗');
});

test('@ 直接显示在输入框里为蓝色（富文本原子节点，无透明字符）', () => {
  const html = fs.readFileSync(path.resolve('web/index.html'), 'utf8');
  const app = fs.readFileSync(path.resolve('web/app.js'), 'utf8');
  const css = fs.readFileSync(path.resolve('web/style.css'), 'utf8');
  assert.match(html, /id="chatMd" class="chat-rich" contenteditable="true"/, '富文本输入框');
  assert.ok(!/id="chatMdHl"/.test(html), '不再有透明叠层');
  assert.match(html, /id="chatTextHl"/, '普通档也有');
  assert.match(app, /function chatPaintInputHl/, '高亮渲染函数');
  assert.match(app, /chat-at-inline/, '蓝色 inline 类');
  assert.match(css, /\.chat-rich[^}]*caret-color/, '富文本光标');
  assert.match(css, /\.chat-rich \.chat-at-inline[^}]*color: var\(--primary\)/, 'inline @ 蓝色');
});

test('虚拟滚动：只渲染窗口内消息，上下 spacer 撑高', () => {
  const app = fs.readFileSync(path.resolve('web/app.js'), 'utf8');
  assert.match(app, /const CHAT_VWIN = \d+/, '窗口大小常量');
  assert.match(app, /chat-vspacer/, 'spacer 占位');
  assert.match(app, /chat\.renderStart/, '渲染起点记录');
  assert.match(app, /vstart: null/, 'null=跟随最新');
});

test('乐观发送：pending 临时消息 + 失败重试', () => {
  const app = fs.readFileSync(path.resolve('web/app.js'), 'utf8');
  const css = fs.readFileSync(path.resolve('web/style.css'), 'utf8');
  assert.match(app, /pending: true/, '临时消息 pending');
  assert.match(app, /is-failed/, '失败态');
  assert.match(app, /data-retry/, '重试按钮');
  assert.match(css, /chat-bubble\.is-pending/, 'pending 样式');
});

test('图文同条：文字块级在上、图片块级在下（不 baseline 对齐）', () => {
  const css = fs.readFileSync(path.resolve('web/style.css'), 'utf8');
  assert.match(css, /\.chat-bubble > \.chat-text \{ display: block; \}/, '文字块级');
  assert.match(css, /\.chat-bubble > \.chat-img-wrap \{ display: block; margin-top/, '图片块级');
});

test('图片/表情链路：缓存 20MB、SSE 补字段、下载带扩展名、旋转', () => {
  const ms = fs.readFileSync(path.resolve('ts-src/media-store.ts'), 'utf8');
  const app = fs.readFileSync(path.resolve('web/app.js'), 'utf8');
  const html = fs.readFileSync(path.resolve('web/index.html'), 'utf8');
  assert.match(ms, /20 \* 1024 \* 1024/, '缓存上限 20MB');
  assert.match(app, /subType: a\?\.subType/, 'SSE 保留 subType');
  assert.match(app, /qq-image-\$\{Date\.now\(\)\}/, '下载文件名带时间戳');
  assert.match(html, /id="chatLbRotate"/, '旋转按钮');
  assert.match(app, /function chatPaintInputHl/, '表情/at 高亮');
});

test('收藏图片：认 media 的 t 字段 + 后端 url 代拉 + 回退 dataURL', () => {
  const app = fs.readFileSync(path.resolve('web/app.js'), 'utf8');
  const svr = fs.readFileSync(path.resolve('ts-src/web/server.ts'), 'utf8');
  assert.ok(app.includes("x?.t || x?.type"), '认 t 字段');
  assert.match(app, /if \(!r\?\.ok\)/, '失败回退');
  assert.match(app, /dataUrl/, '回退 dataURL');
  assert.match(svr, /if \(b\?\.url\)/, '后端支持 url 代拉');
  assert.match(svr, /NoSuchKey|拉取图片失败/, 'url 拉取失败提示');
});

test('素材库：点选 fetch 同源代理，失效给明确提示', () => {
  const app = fs.readFileSync(path.resolve('web/app.js'), 'utf8');
  assert.ok(app.includes('insertImage(showUrl || url'), 'fetch 用同源代理');
  assert.match(app, /这张素材已失效/, '失效提示');
});

test('图片占位符去重 + media 宽高字段 w/h', () => {
  const app = fs.readFileSync(path.resolve('web/app.js'), 'utf8');
  assert.ok(app.includes('a?.w ?? a?.width'), '读 w/h 字段');
  assert.match(app, /const placeholders = text\.match\(PH\) \|\| \[\]/, '占位符当锚点');
  assert.ok(app.includes('[图片(?:'), '图片占位符正则');
  assert.ok(app.includes('【表情:'), '表情占位符正则');
  /** 占位符是否剥离只看正文有没有锚点，不再依赖 media 数量 */
  assert.ok(!app.includes('textNoPh'), '不再按 media 数量决定剥不剥');
  assert.ok(!app.includes('hasMediaToRender'), '不再依赖 hasMediaToRender 判断');
});

test('素材失效：JS 监听打标记 + 一键清理（CSP 禁内联 onerror）', () => {
  const app = fs.readFileSync(path.resolve('web/app.js'), 'utf8');
  const html = fs.readFileSync(path.resolve('web/index.html'), 'utf8');
  assert.match(app, /classList\.add\('is-stale'\)/, '打失效标记');
  assert.match(app, /function cleanStaleMedia/, '清理函数');
  assert.match(html, /id="mediaCleanStale"/, '清理按钮');
  assert.ok(!/onerror="/.test(app), '不再用内联 onerror');
});

test('启动 TDZ：sandboxTimer 用 var 避免 activateTab 提前访问', () => {
  const app = fs.readFileSync(path.resolve('web/app.js'), 'utf8');
  assert.match(app, /var sandboxTimer = null/, 'var 声明');
});

test('入站图片存档：认 content_type 字段（不是 type）', () => {
  const bot = fs.readFileSync(path.resolve('ts-src/bot.ts'), 'utf8');
  assert.ok(bot.includes('content_type'), '支持 content_type');
  assert.match(bot, /imgType\(a\)\.startsWith\('image'\)/, '按 image 前缀过滤');
});

test('Ark 输入区：类名不与消息渲染的 chat-ark-row 冲突，标签横排', () => {
  const html = fs.readFileSync(path.resolve('web/index.html'), 'utf8');
  const css = fs.readFileSync(path.resolve('web/style.css'), 'utf8');
  assert.match(html, /class="chat-ark-input" id="chatArkRow"/, '输入区用独立类名');
  assert.match(css, /\.chat-ark-input\[hidden\]/, 'hidden 规则对应新类名');
  assert.match(css, /\.chat-ark-head label \{[^}]*flex-direction: row/, 'label 显式横排（全局 label 是 column）');
});

test('请求超时保护 + 加载失败可重试', () => {
  const app = fs.readFileSync(path.resolve('web/app.js'), 'utf8');
  assert.match(app, /AbortController/, '用 AbortController 超时');
  assert.match(app, /请求超时（服务可能正在重启）/, '超时文案');
  assert.match(app, /data-ledger-retry/, '账本重试按钮');
});

test('图片上限默认 20MB（2MB 会挡掉 QQ 收藏表情）', () => {
  const cfg = fs.readFileSync(path.resolve('ts-src/config.ts'), 'utf8');
  const bot = fs.readFileSync(path.resolve('ts-src/bot.ts'), 'utf8');
  assert.match(cfg, /imageMaxKb: 20480/, 'config 默认 20480');
  assert.match(bot, /imageMaxKb \?\? 20480/, 'bot fallback 20480');
});

test('图片加载状态：加载中/失败给文字，不留空白占位', () => {
  const app = fs.readFileSync(path.resolve('web/app.js'), 'utf8');
  const css = fs.readFileSync(path.resolve('web/style.css'), 'utf8');
  assert.match(app, /chat-img-wrap is-loading/, '渲染时标 is-loading');
  assert.match(app, /classList\.add\('is-error'\)/, '失败标 is-error');
  assert.match(css, /content: '加载中…'/, '加载中文案');
  assert.match(css, /content: '图片加载失败'/, '失败文案');
});

test('模式合并：单一输入框 + 按内容自动判断 text/markdown', () => {
  const html = fs.readFileSync(path.resolve('web/index.html'), 'utf8');
  const app = fs.readFileSync(path.resolve('web/app.js'), 'utf8');
  assert.ok(!/data-mode="md"/.test(html), '不再有独立的 MD 按钮');
  assert.match(html, /data-mode="text"[^>]*title="消息"/, '合成一个「消息」按钮');
  /** 模式 + 表情改成简洁图标，放在同一行工具栏 */
  assert.match(html, /class="chat-ico chat-mode active" data-mode="text"/, '图标按钮');
  assert.ok((html.match(/class="chat-ico/g) || []).length >= 4, '四个图标（消息/Ark/富媒体/表情）');
  assert.match(app, /function chatNeedMarkdown/, '自动判断函数');
  assert.match(app, /图片.*链接.*加粗/s, '识别 md 语法特征');
});

test('表情：上传成 qqbot-media 插进正文，可和文字一起发', () => {
  const app = fs.readFileSync(path.resolve('web/app.js'), 'utf8');
  assert.match(app, /api\('\/api\/media-images\/upload'/, '上传拿 qqbot-media');
  assert.match(app, /emojiMediaCache/, '同图只上传一次');
  assert.match(app, /function chatRichInsertImage/, '插入真图片节点');
  /** 素材库的 name 是 imageId 没有后缀，上传前必须补扩展名，否则被白名单拒 */
  assert.match(app, /safeName/, '上传文件名补扩展名');
  /** 输入框里把 `![](qqbot-media://…)` 渲染成本地缩略图 */
  assert.match(app, /chat-input-emoji/, '输入框缩略图');
  assert.match(app, /URL\.createObjectURL\(blob\)/, '本地 blob 预览');
  /** 可选指定大小：官方语法 `![#宽px #高px](url)` */
  assert.match(app, /chatEmojiW/, '宽度输入');
  assert.match(app, /chatEmojiH/, '高度输入');
  assert.match(app, /#\$\{wantW\}px #\$\{wantH\}px/, '宽高都填原样用');
  /** 只填高时按原图比例反算宽，不能当正方形处理 */
  assert.match(app, /dim\.w \* wantH\) \/ dim\.h/, '只填高按比例算宽');
  assert.match(app, /data-size-preset/, '预设按钮');
  /** 其它图片也要缩略图：富媒体档的文件 + 输入框里任意 ![](url) */
  assert.match(app, /chat-media-ico-img/, '富媒体档文件缩略图');
  assert.match(app, /chatRichGetMarkdown/, '序列化回 markdown');
});

test('图片未留存：占位块而不是干巴巴的 [图片]', () => {
  const app = fs.readFileSync(path.resolve('web/app.js'), 'utf8');
  const css = fs.readFileSync(path.resolve('web/style.css'), 'utf8');
  assert.match(app, /chat-img-wrap is-lost/, '识别未留存');
  assert.match(css, /content: '图片未留存'/, '占位文案');
  /** 正文夹带占位符（`看这个[图片]`）也要回退，不能只认整条只有一个 [图片] */
  assert.ok(app.includes("else if (/^\\[图片/.test(m2[0]))"), '任意位置的 [图片] 都回退');
});

test('SSE 新消息带头像 + 前端同人兜底', () => {
  const bus = fs.readFileSync(path.resolve('ts-src/message-bus.ts'), 'utf8');
  const app = fs.readFileSync(path.resolve('web/app.js'), 'utf8');
  assert.match(bus, /avatar: msg\.avatar/, '序列化带 avatar');
  assert.match(app, /function chatAvatarOf/, '同人头像兜底函数');
  assert.match(app, /chatAvatarOf\(String\(m\?\.userId/, 'SSE 用它兜底');
});

test('连续消息分组：同人 5 分钟内隐藏头像昵称', () => {
  const app = fs.readFileSync(path.resolve('web/app.js'), 'utf8');
  const css = fs.readFileSync(path.resolve('web/style.css'), 'utf8');
  assert.match(app, /5 \* 60 \* 1000/, '5 分钟窗口');
  assert.match(app, /seq \? ' seq'/, '打 seq 标记');
  assert.match(css, /\.chat-msg\.seq > \.chat-avatar \{ visibility: hidden/, '隐藏头像');
  assert.match(css, /\.chat-msg\.seq \.chat-sender \{ display: none/, '隐藏昵称');
});

test('全站只用一条 SSE 连接（多连接会占满浏览器同域并发）', () => {
  const app = fs.readFileSync(path.resolve('web/app.js'), 'utf8');
  const n = (app.match(/new EventSource\(/g) || []).length;
  assert.equal(n, 1, `只应有 1 处 new EventSource，实际 ${n}`);
  assert.match(app, /stream\.__url === target/, '同 URL 复用连接');
  assert.match(app, /chat\.sseShared/, '聊天消息复用全局连接');
});

test('群昵称 + 小字全局昵称', () => {
  const app = fs.readFileSync(path.resolve('web/app.js'), 'utf8');
  const css = fs.readFileSync(path.resolve('web/style.css'), 'utf8');
  assert.match(app, /chat-sender-nick/, '小字昵称');
  assert.match(app, /const groupNick/, '群昵称变量');
  assert.match(css, /\.chat-sender-nick/, '样式');
});

test('输入框图片：高度上限 6.6em（原 2.2em 的 3 倍）+ 右键设尺寸', () => {
  const app = fs.readFileSync(path.resolve('web/app.js'), 'utf8');
  const css = fs.readFileSync(path.resolve('web/style.css'), 'utf8');
  assert.match(css, /height: 6\.6em/, '图片高度 3 倍');
  assert.match(app, /function chatRichImageMenu/, '右键尺寸菜单');
  assert.match(app, /data-img-ok/, '确定按钮');
  /** 尺寸要写进 markdown：官方语法 `![#宽px #高px](url)` */
  assert.match(app, /#\$\{w\}px #\$\{h\}px/, '序列化带尺寸');
});

test('输入框：图片宽高双限制 + 高度可拖 + 按钮浮右下', () => {
  const app = fs.readFileSync(path.resolve('web/app.js'), 'utf8');
  const css = fs.readFileSync(path.resolve('web/style.css'), 'utf8');
  const html = fs.readFileSync(path.resolve('web/index.html'), 'utf8');
  /** 宽高都有 max，谁先到用谁 */
  assert.match(css, /max-width: 100%; max-height: 6\.6em/, '宽高双限制');
  assert.match(html, /id="chatResizeHandle"/, '拖动手柄');
  assert.match(app, /chatInputH/, '高度持久化');
  assert.match(css, /\.chat-actions \{[^}]*position: absolute[^}]*right: 10px/, '按钮浮右下');
});

test('图片查看器：适应窗口 + 滚轮缩放 + 拖拽平移', () => {
  const app = fs.readFileSync(path.resolve('web/app.js'), 'utf8');
  const css = fs.readFileSync(path.resolve('web/style.css'), 'utf8');
  assert.match(app, /const lbFit = \(\)/, '打开时适应窗口');
  assert.match(app, /Math\.min\(1, sw \/ w, sh \/ h\)/, '不放大超过 100%');
  assert.match(app, /addEventListener\('wheel'/, '滚轮缩放');
  assert.match(app, /lbScale \+ \(e\.deltaY > 0 \? -0\.01 : 0\.01\)/, '绝对 1% 步进');
  assert.match(app, /lbStage\.scrollLeft = sl -/, '拖拽平移');
  assert.match(css, /cursor: grab/, '抓取光标');
});

test('输入框拖动手柄在上边缘（向上拖变高，压缩会话区）', () => {
  const app = fs.readFileSync(path.resolve('web/app.js'), 'utf8');
  const css = fs.readFileSync(path.resolve('web/style.css'), 'utf8');
  const html = fs.readFileSync(path.resolve('web/index.html'), 'utf8');
  assert.match(css, /\.chat-resize-handle \{[^}]*top: 0/, '手柄贴顶');
  /** 手柄挂在整个 composer 上，不是输入区 */
  assert.match(html, /id="chatComposer" hidden>[\s\S]{0,200}chatResizeHandle/, '手柄在整框顶部');
  assert.match(app, /startH - \(e\.clientY - startY\)/, '向上拖变高');
});

test('自己消息里的 @ 用气泡文字色（深色主题下白字白底看不清）', () => {
  const css = fs.readFileSync(path.resolve('web/style.css'), 'utf8');
  assert.match(css, /\.chat-msg\.self \.chat-at[^}]*primary-ink/, '用 primary-ink');
});

test('粘贴图片：上传拿 qqbot-media 并插真图片节点', () => {
  const app = fs.readFileSync(path.resolve('web/app.js'), 'utf8');
  assert.match(app, /addEventListener\('paste', async/, '粘贴处理');
  assert.ok(app.includes("it.kind === 'file'"), '识别剪贴板文件项');
  assert.ok(app.includes("startsWith('image/')"), '只认图片');
  assert.match(app, /name: `paste-\$\{Date\.now\(\)\}-\$\{idx\}\.\$\{ext\}`/, '上传文件名带（嗅探出来的）扩展名');
});

test('@ 昵称兜底：本条没有昵称时用同人的其它消息', () => {
  const app = fs.readFileSync(path.resolve('web/app.js'), 'utf8');
  assert.match(app, /function chatNameOf/, '昵称兜底函数');
  assert.match(app, /chatNameOf\(openid\)/, '@ 用它兜底');
});

test('转发图片可点开 + 滚轮绝对 1% 步进', () => {
  const app = fs.readFileSync(path.resolve('web/app.js'), 'utf8');
  /** 转发子消息的图片也要带 data-preview，点击才能进 lightbox */
  assert.ok(app.includes('class="chat-forward-img" src='), '转发图片');
  assert.ok(app.includes('data-preview="${escapeHtml(a.url)}"'), '转发图带预览标记');
  /** 绝对 1%，不是指数曲线 */
  assert.ok(app.includes('lbScale + (e.deltaY > 0 ? -0.01 : 0.01)'), '每档 1%');
});

test('正文占位符位置插图：111【表情】222 → 111 / 图 / 222（对齐 QQ）', () => {
  const app = fs.readFileSync(path.resolve('web/app.js'), 'utf8');
  assert.match(app, /const PH = \/\\\[图片\(\?:\[\^\\\]\]\\*\)\?\\\]\\|【表情:\[\^】\]\*】\/g/, '识别两类占位符');
  assert.match(app, /const a = imgs\.shift\(\)/, '占位符位置取图片');
  assert.match(app, /pushText\(text\.slice\(cursor\)\)/, '分段文字保留');
  /** 别改原始 media 数组，否则重绘图片丢失 */
  assert.ok(!app.includes('media.length = 0'), '不改原数组');
});

test('多图多段文字：按顺序交替，图少于占位符时空着不乱挪，视频不被吃掉', () => {
  const app = fs.readFileSync(path.resolve('web/app.js'), 'utf8');
  /** 只挑图片类 media 参与占位符填充 */
  assert.match(app, /const isImageMedia = \(a\) =>/, '区分图片与其它媒体');
  /** 图少了占位符也要有交代，不提前 return 退回老逻辑 */
  assert.match(app, /const a = imgs\.shift\(\);[\s\S]{0,120}if \(html\) \{/, '缺图时走回退分支');
  /** 没图的 `【表情: 名字】` 回退成内置小黄脸，`[图片]` 回退成「未留存」占位块 */
  assert.ok(app.includes("else if (/^【表情/.test(m2[0]))"), '表情占位符回退成小黄脸');
  assert.ok(app.includes("else if (/^\\[图片/.test(m2[0]))"), '图片占位符回退成未留存块');
  /** 已渲染的图从主循环跳过，但保留视频/语音/文件 */
  assert.match(app, /media = media\.filter\(\(a\) => !used\.has\(a\)\)/, '只跳过已渲染图片');
});

test('滚动不抽搐：重绘按锚点还原 + painting 锁 + 到底不再一屏屏推', () => {
  const app = fs.readFileSync(path.resolve('web/app.js'), 'utf8');
  assert.match(app, /function chatCaptureAnchor/, '抓视口顶部消息当锚点');
  assert.match(app, /function chatRestoreAnchor/, '重绘后按锚点还原');
  assert.ok(app.includes('chatRestoreAnchor(box, anchor)'), 'chatPaintMsgs 里真的用了');
  /** 重绘自己触发的 scroll 不能再调整窗口，否则自激 */
  assert.match(app, /if \(chat\.painting\) return;/, 'painting 期间短路');
  assert.match(app, /chat\.painting = true;/, '重绘开始上锁');
  assert.match(app, /chat\.painting = false;/, '下一帧解锁');
  /** 到底直接跟随最新，不再 renderStart+VWIN 一屏屏推 */
  assert.ok(!app.includes('(chat.renderStart || 0) + CHAT_VWIN'), '到底不推窗口');
  /** 顶部推窗口不再手动补偿（paint 内部已按锚点还原） */
  assert.ok(!app.includes('box.scrollHeight - prevH + box.scrollTop'), '不双重补偿');
});

test('图片按账本 w/h 预留比例，加载前后高度不跳', () => {
  const app = fs.readFileSync(path.resolve('web/app.js'), 'utf8');
  const css = fs.readFileSync(path.resolve('web/style.css'), 'utf8');
  assert.match(app, /const imgDimAttr = \(w, h, maxH\) =>/, '尺寸属性生成器');
  /** 输出的是缩放后的显示尺寸，不是原始尺寸（原始尺寸会被 max-height 截成变形） */
  assert.ok(app.includes('Math.min(1, CHAT_IMG_MAX_W / w'), '按上限等比缩放');
  assert.ok(app.includes('imgDimAttr(w, h, isLong ? CHAT_IMG_LONG_H : CHAT_IMG_MAX_H)'), '占位符路径带尺寸');
  /** 内联 aspect-ratio 会和 max-height 打架，把竖图压成方的 */
  assert.ok(!app.includes('style="aspect-ratio:'), '不写内联 aspect-ratio');
  assert.match(css, /img\.chat-media-img \{ height: auto; \}/, 'height:auto 保比例');
});

test('进入会话自动到最新（对齐 QQ）', () => {
  const app = fs.readFileSync(path.resolve('web/app.js'), 'utf8');
  assert.match(app, /function chatScrollToLatest/, '贴底函数');
  /** 打开会话加载完就贴底，不是停在上次位置 */
  assert.match(app, /await chatLoadHistory\(\{ reset: true, keepScroll \}\);\s*\n\s*\/\*\*[\s\S]{0,200}?if \(!keepScroll\) chatScrollToLatest\(\);/, '打开即到最新');
  /** 懒加载图会让 scrollHeight 继续长，补两帧再贴一次 */
  assert.ok(app.includes('setTimeout(pin, 120)'), '补一次贴底');
  /** 切回消息页也贴底 */
  assert.match(app, /if \(chat\.current\) \{ chatScrollToLatest\(\); chatApplySeenSplit\(\); \}/, '切页签回最新');
});

test('分界线：记的是上次离开时最新那条消息，不是视口位置', () => {
  const app = fs.readFileSync(path.resolve('web/app.js'), 'utf8');
  assert.match(app, /seen: new Map\(\)/, '按会话记 seq');
  assert.match(app, /function chatLastRealSeq/, '只认真 seq（SSE 伪序号是负数）');
  assert.match(app, /function chatMarkSeen/, '离开时记录');
  /** 记最后一条消息，不是 chatCaptureAnchor */
  assert.match(app, /const seq = chatLastRealSeq\(\);[\s\S]{0,120}chat\.seen\.set/, '记最后一条而非视口');
  assert.ok(!app.includes('chat.lastPos'), '没有「上次查看位置」那套旧语义');
  /** 阈值 10 条，太少不打扰 */
  assert.match(app, /const CHAT_NEW_MIN = 10;/, '阈值 10 条');
  assert.match(app, /function chatFindSplit/, '找分界线');
  assert.match(app, /function chatApplySeenSplit/, '进入后算新消息数');
});

test('分界线超出当前一页时显示 50+ 并限制翻页', () => {
  const app = fs.readFileSync(path.resolve('web/app.js'), 'utf8');
  assert.match(app, /over: true/, '标记超出本页');
  assert.match(app, /for \(let i = 0; i < 3 && !chat\.splitKey/, '最多翻 3 页');
  assert.match(app, /async function chatJumpToSplit/, '跳转函数是异步的');
});

test('pill 文案按语义分流：split 跳断点 / latest 回最新', () => {
  const app = fs.readFileSync(path.resolve('web/app.js'), 'utf8');
  assert.ok(app.includes("act = 'split'"), '断点按钮');
  assert.ok(app.includes("act = 'latest'"), '回最新按钮');
  assert.ok(app.includes('↑ ${since > 99'), '断点用 ↑（往上跳）');
  assert.ok(app.includes('↓ ${chat.newCount > 99'), '新消息用 ↓');
  /** 点击按 dataset.act 分流 */
  assert.match(app, /const act = \$\('#chatNew'\)\?\.dataset\.act \|\| 'latest';/, '读动作');
  assert.match(app, /if \(act === 'split'\) \{ await chatJumpToSplit\(\); return; \}/, 'split 走跳转');
  /** scroll 每帧都会调，状态没变就不碰 DOM（否则反复重排） */
  assert.match(app, /if \(fp === chatTipState\) return;/, '状态指纹缓存');
});

test('分界线持久化：刷新后仍认断点', () => {
  const app = fs.readFileSync(path.resolve('web/app.js'), 'utf8');
  assert.match(app, /const CHAT_SEEN_KEY = 'chatSeen';/, '本地键名');
  assert.match(app, /function chatSaveSeen/, '写入');
  assert.match(app, /function chatLoadSeen/, '读出');
  assert.match(app, /chatLoadSeen\(\);/, '绑定面板时恢复');
  assert.match(app, /visibilitychange/, '页面隐藏时记录');
});

test('新消息计数：不在底部时累加，回到底部清零', () => {
  const app = fs.readFileSync(path.resolve('web/app.js'), 'utf8');
  assert.match(app, /else \{ chat\.newCount \+= 1; chatPaintNewTip\(\); \}/, 'SSE 累加');
  assert.match(app, /if \(chat\.follow\) chat\.newCount = 0;/, '到底清零');
  assert.match(app, /chat\.newCount = 0;[\s\S]{0,80}box\.scrollTop = box\.scrollHeight;/, '回最新清零');
});
