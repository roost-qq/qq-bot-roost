// 自 web/app.js 拆分（原行号 11458-11463, 11472-11518, 11526-11822, 11828-11868, 11879-11970, 11979-12028, 12043-12043, 12053-12119, 12134-12145, 12152-12162, 12170-12273, 12279-12296, 12310-12513, 12526-12632, 12641-12721, 12735-12751, 12766-12781, 12792-12879, 12885-12900, 12914-12980, 12988-13284, 13292-13309, 13316-13316, 13323-13396, 13402-13435, 13441-13481, 13493-13725, 13735-13743, 13752-13906, 13927-14021, 14033-14050, 14060-14183, 14189-14229, 14242-14278, 14287-14300, 14323-14387, 14396-14403, 14412-14421, 14436-14711, 14721-14731, 14740-14755, 14760-14782, 14793-14829, 14849-14996, 15018-15039, 15043-15051, 15061-15067, 15072-15098, 15102-15140, 15149-15180, 15190-15198, 15204-15759）
// 聊天页：会话、富文本输入、发送、素材页、表情图
import { state } from './state.js';
import { $, $$, confirmDialog, errText, toast } from './dom.js';
import { api } from './api.js';
import { activateTab } from './nav.js';
import { copyToClipboard, escapeHtml } from './pages-people.js';
/* ---------------- 素材页（机器人级 Markdown 图床） ----------------
 * 三条接口都在后端做了鉴权 / CSRF / 归属校验，前端只负责选文件、base64 编码
 * 和展示。用 var 是刻意的：activateTab 可能在脚本执行到这里之前就被 hash 触发，
 * let/const 会撞 TDZ，safeLoad 把异常吞成「页面加载失败」很难查。
 */
export function mediaState() {
    if (!state.MEDIA_STATE) {
        state.MEDIA_STATE = { images: [], cursor: '', total: 0, quota: 100, loading: false, files: [], selected: new Set(), batchMode: false };
    }
    return state.MEDIA_STATE;
}
/**
 * 素材时间戳一律按**毫秒**进来（`api.js` 的 `toMillis` 已经把官方的秒归一了）。
 *
 * 这里仍按量级再兜一次：面板可能连着**没升级的框架**（旧版给秒），
 * 或者有插件直接把自己拼的列表塞进 `MEDIA_STATE`。乘错方向的后果是
 * 「50000 年」或「1970」，两种都看不出是单位错了。
 */
export function mediaMs(v) {
    const n = Number(v) || 0;
    if (!n)
        return 0;
    return n < 1e12 ? n * 1000 : n;
}
export function mediaTime(ms) {
    const n = mediaMs(ms);
    return n ? new Date(n).toLocaleString('zh-CN', { hour12: false }) : '—';
}
export function mediaLeft(ms) {
    const n = mediaMs(ms);
    if (!n)
        return '—';
    const days = Math.ceil((n - Date.now()) / 86400000);
    return days <= 0 ? '已过期' : `剩 ${days} 天`;
}
export async function loadMedia({ more = false } = {}) {
    const st = mediaState();
    if (st.loading)
        return;
    st.loading = true;
    const listEl = $('#mediaList');
    const moreBtn = $('#mediaMore');
    const msgEl = $('#mediaListMsg');
    if (msgEl)
        msgEl.textContent = '加载中…';
    if (moreBtn)
        moreBtn.disabled = true;
    try {
        const q = !more || !st.cursor ? '' : `?cursor=${encodeURIComponent(st.cursor)}`;
        const r = await api(`/api/media-images${q}`);
        st.images = more ? [...st.images, ...(r?.images || [])] : (r?.images || []);
        st.cursor = String(r?.nextCursor || '');
        st.total = Number(r?.total) || 0;
        st.quota = Number(r?.quota) || 100;
        renderMedia();
        if (msgEl)
            msgEl.textContent = '';
    }
    catch (e) {
        if (listEl)
            listEl.innerHTML = `<div class="empty">${escapeHtml(errText(e))}</div>`;
        if (msgEl)
            msgEl.textContent = '';
    }
    finally {
        st.loading = false;
        if (moreBtn) {
            moreBtn.disabled = false;
            moreBtn.hidden = !st.cursor;
        }
    }
}
/**
 * 删除成功后立即把卡片从本地摘掉，不等 list 接口重拉：
 *   · loadMedia() 有 loading 闸门，删除时若有别的加载在跑会被直接跳过；
 *   · 官方 list 有同步延迟，马上重拉可能把刚删的又带回来。
 * 只移除 deleted / missing，failed 的留在列表上让用户看到并重试。
 */
export function dropMediaCards(ids) {
    const st = mediaState();
    const gone = new Set(ids);
    if (!gone.size)
        return;
    st.images = st.images.filter((x) => !gone.has(x.imageId));
    st.total = Math.max(0, st.total - gone.size);
    for (const id of gone)
        st.selected.delete(id);
    renderMedia();
}
export function updateMediaSelection() {
    const st = mediaState();
    const n = st.selected.size;
    const batch = st.batchMode;
    const batchBtn = $('#mediaBatchBtn');
    const all = $('#mediaSelectAll');
    const del = $('#mediaDeleteSelected');
    const cnt = $('#mediaSelCount');
    const hint = $('#mediaListHint');
    if (batchBtn)
        batchBtn.textContent = batch ? '退出批量' : '批量管理';
    if (all) {
        all.hidden = !batch;
        all.textContent = (n && n === st.images.length) ? '取消全选' : '全选';
    }
    if (del) {
        del.hidden = !batch;
        del.disabled = !n;
        del.textContent = n ? `删除所选 (${n})` : '删除所选';
    }
    if (cnt) {
        cnt.hidden = !batch;
        cnt.textContent = `已选 ${n} 张`;
    }
    if (hint) {
        hint.textContent = batch
            ? '批量模式：直接点卡片选中或取消，再点「删除所选」；点「退出批量」返回普通模式。'
            : '缩略图是平台给的短时效预览链接，只在这里看一眼，不会存到本机。';
    }
}
export function renderMedia() {
    const list = $('#mediaList');
    if (!list)
        return;
    const st = mediaState();
    const quota = $('#mediaQuota');
    if (quota)
        quota.textContent = `已用 ${st.total} / ${st.quota} 张`;
    // 切机器人 / 刷新后清掉已不在列表里的选中项
    const ids = new Set(st.images.map((x) => x.imageId));
    for (const id of st.selected)
        if (!ids.has(id))
            st.selected.delete(id);
    list.classList.toggle('batch', st.batchMode);
    updateMediaSelection();
    if (!st.images.length) {
        list.innerHTML = '<div class="empty">还没有素材，先在上面传一张</div>';
        return;
    }
    list.innerHTML = st.images.map((it) => {
        const id = escapeHtml(it.imageId);
        const name = escapeHtml(it.fileName || '未命名');
        const url = escapeHtml(it.url);
        const md = escapeHtml(`![${it.fileName || '图片'}](${it.url || ''})`);
        const picked = st.selected.has(it.imageId) ? ' selected' : '';
        /** 素材的 url 是 qqbot-media:// 伪协议、previewUrl 是短时效签名，<img> 都用不了；
            走后端按 id 代拉新鲜预览的代理路由（对齐锅巴的 chatEmojiUrl） */
        const thumb = it.imageId
            ? `<img class="media-thumb" src="/api/media-images/${encodeURIComponent(it.imageId)}/file${state.CURRENT_BOT ? `?bot=${encodeURIComponent(state.CURRENT_BOT)}` : ''}" alt="" loading="lazy">`
            : '<div class="media-thumb"></div>';
        // 批量模式下不生成卡片按钮：点卡片任意位置都是选中，不会误触到复制 / 单张删除
        const actions = st.batchMode ? '' : `<div class="media-actions">
      <button type="button" class="btn small" data-media-copy="url" data-id="${id}">复制引用</button>
      <button type="button" class="btn small" data-media-copy="md" data-value="${md}">复制 Markdown</button>
      <button type="button" class="btn small danger" data-media-del="${id}">删除</button>
    </div>`;
        return `<div class="media-item${picked}" data-media-id="${id}">
      ${thumb}
      <span class="media-stale-badge">已失效</span>
      <div class="media-meta">
        <div class="media-name">${name}</div>
        <span class="hint">${mediaTime(it.createdAt)} · ${escapeHtml(mediaLeft(it.expiresAt))}</span>
        ${actions}
      </div>
    </div>`;
    }).join('');
    /**
     * 缩略图加载失败 = 官方已清掉 COS 文件（90 天未引用），给卡片打失效标记。
     * 不能用内联 onerror：CSP `script-src 'self'` 会拦掉内联事件处理器。
     */
    list.querySelectorAll('.media-thumb').forEach((img) => {
        const mark = () => img.closest('.media-item')?.classList.add('is-stale');
        if (img.complete && img.naturalWidth === 0)
            mark();
        else
            img.addEventListener('error', mark, { once: true });
    });
    // 预览链接是短时效的，过期就留空方块，不要一页碎图标
    list.querySelectorAll('.media-thumb').forEach((img) => {
        img.addEventListener('error', () => { img.style.visibility = 'hidden'; });
    });
}
export async function copyMediaText(text) {
    try {
        await navigator.clipboard.writeText(text);
        toast('已复制', 'ok');
    }
    catch {
        const ta = document.createElement('textarea');
        ta.value = text;
        ta.style.position = 'absolute';
        ta.style.left = '-9999px';
        document.body.appendChild(ta);
        ta.select();
        const ok = document.execCommand('copy');
        ta.remove();
        toast(ok ? '已复制' : '复制失败，请手动选择', ok ? 'ok' : 'error');
    }
}
export function pickMediaFiles(files) {
    const st = mediaState();
    const pick = $('#mediaPick');
    const btn = $('#mediaUploadBtn');
    const msg = $('#mediaMsg');
    st.files = [];
    if (btn)
        btn.disabled = true;
    if (msg)
        msg.textContent = '';
    if (!files || !files.length) {
        if (pick)
            pick.textContent = '还没选文件';
        return;
    }
    const skipped = [];
    for (const file of Array.from(files)) {
        if (!/^image\/(png|jpeg|gif|webp)$/.test(file.type)) {
            skipped.push(`${file.name}（格式不支持）`);
        }
        else if (file.size > 10 * 1024 * 1024) {
            skipped.push(`${file.name}（${(file.size / 1024 / 1024).toFixed(1)}MB 超限）`);
        }
        else {
            st.files.push(file);
        }
    }
    if (btn)
        btn.disabled = !st.files.length;
    if (!st.files.length) {
        if (pick)
            pick.textContent = skipped.join('、') || '没有可用图片';
        return;
    }
    const names = st.files.slice(0, 3).map((f) => f.name).join('、');
    const more = st.files.length > 3 ? ` 等 ${st.files.length} 张` : '';
    const skipTip = skipped.length ? `；跳过 ${skipped.length} 张：${skipped.slice(0, 2).join('、')}` : '';
    if (pick)
        pick.textContent = `已选 ${st.files.length} 张：${names}${more}${skipTip}`;
}
export async function uploadMediaFiles() {
    const st = mediaState();
    const files = st.files.slice();
    if (!files.length)
        return;
    const btn = $('#mediaUploadBtn');
    const msg = $('#mediaMsg');
    if (btn)
        btn.disabled = true;
    const done = [];
    const failed = [];
    try {
        for (let i = 0; i < files.length; i++) {
            const file = files[i];
            if (msg)
                msg.textContent = `正在上传 ${i + 1}/${files.length}：${file.name}（申请 → 直传 → 完成）…`;
            try {
                const dataUrl = await new Promise((resolve, reject) => {
                    const fr = new FileReader();
                    fr.onload = () => resolve(String(fr.result || ''));
                    fr.onerror = () => reject(new Error('读取图片失败'));
                    fr.readAsDataURL(file);
                });
                const data = dataUrl.slice(dataUrl.indexOf(',') + 1);
                await api('/api/media-images/upload', {
                    method: 'POST',
                    body: JSON.stringify({ name: file.name, data }),
                });
                done.push(file.name);
            }
            catch (e) {
                failed.push(`${file.name}：${errText(e)}`);
            }
        }
        st.files = [];
        const input = $('#mediaFile');
        if (input)
            input.value = '';
        if (msg)
            msg.textContent = failed.length ? failed.join('；') : '';
        if ($('#mediaPick')) {
            $('#mediaPick').textContent = failed.length
                ? `本次 ${done.length} 张成功、${failed.length} 张失败，可重新选择`
                : `已上传 ${done.length} 张，可以继续选图`;
        }
        if (failed.length) {
            toast(`成功 ${done.length} 张，失败 ${failed.length} 张`, 'error');
        }
        else {
            toast(`已上传 ${done.length} 张`, 'ok');
        }
        await loadMedia();
    }
    finally {
        if (btn)
            btn.disabled = !st.files.length;
    }
}
export async function deleteSelectedMedia() {
    const st = mediaState();
    const ids = [...st.selected];
    if (!ids.length)
        return;
    const ok = await confirmDialog({
        title: '批量删除素材',
        message: `确定删除选中的 <b>${ids.length}</b> 张吗？删除后 <b>qqbot-media://</b> 引用立即失效；已经发出去的消息不受影响。`,
        okText: `删除 ${ids.length} 张`,
        danger: true,
    });
    if (!ok)
        return;
    const btn = $('#mediaDeleteSelected');
    const msg = $('#mediaListMsg');
    if (btn)
        btn.disabled = true;
    try {
        if (msg)
            msg.textContent = `正在删除 ${ids.length} 张…`;
        const r = await api('/api/media-images/delete', {
            method: 'POST',
            body: JSON.stringify({ imageIds: ids, confirm: true }),
        });
        const gone = [
            ...(r?.deleted || []).map((x) => x.imageId),
            ...(r?.missing || []),
        ];
        st.selected.clear();
        dropMediaCards(gone); // 先本地摘卡片，立即见效，不等 list 重拉
        const d = r?.deleted?.length || 0;
        const m = r?.missing?.length || 0;
        const f = r?.failed?.length || 0;
        const tip = [d && `成功 ${d} 张`, m && `${m} 张已不存在`, f && `${f} 张失败`].filter(Boolean).join('，');
        if (msg)
            msg.textContent = r?.error || tip;
        toast(tip || '已删除', (f || m) ? 'error' : 'ok');
    }
    catch (e) {
        if (msg)
            msg.textContent = errText(e);
        toast(errText(e), 'error');
    }
    finally {
        updateMediaSelection();
    }
}
document.addEventListener('click', async (e) => {
    if (e.target?.closest?.('#mediaBatchBtn')) {
        const st = mediaState();
        st.batchMode = !st.batchMode;
        if (!st.batchMode)
            st.selected.clear();
        renderMedia();
        return;
    }
    if (e.target?.closest?.('#mediaSelectAll')) {
        const st = mediaState();
        if (st.selected.size === st.images.length)
            st.selected.clear();
        else
            st.images.forEach((x) => st.selected.add(x.imageId));
        renderMedia();
        return;
    }
    if (e.target?.closest?.('#mediaDeleteSelected'))
        return deleteSelectedMedia();
    if (mediaState().batchMode) {
        const item = e.target?.closest?.('.media-item');
        if (item) {
            const st = mediaState();
            const id = item.dataset.mediaId;
            if (st.selected.has(id))
                st.selected.delete(id);
            else
                st.selected.add(id);
            item.classList.toggle('selected', st.selected.has(id));
            updateMediaSelection();
            return;
        }
    }
    const copyBtn = e.target?.closest?.('[data-media-copy]');
    if (copyBtn) {
        const kind = copyBtn.dataset.mediaCopy;
        if (kind === 'md')
            return copyMediaText(copyBtn.dataset.value || '');
        const it = mediaState().images.find((x) => x.imageId === copyBtn.dataset.id);
        if (it?.url)
            await copyMediaText(it.url);
        return;
    }
    const delBtn = e.target?.closest?.('[data-media-del]');
    if (delBtn) {
        const id = delBtn.dataset.mediaDel;
        const ok = await confirmDialog({
            title: '删除素材',
            message: '删除后 <b>qqbot-media://</b> 引用立即失效；已经发出去的消息不受影响。',
            okText: '删除',
            danger: true,
        });
        if (!ok)
            return;
        try {
            await api('/api/media-images/delete', {
                method: 'POST',
                body: JSON.stringify({ imageId: id, confirm: true }),
            });
            dropMediaCards([id]);
            toast('已删除', 'ok');
        }
        catch (err) {
            toast(errText(err), 'error');
        }
        return;
    }
    if (e.target?.closest?.('#mediaUploadBtn'))
        return uploadMediaFiles();
    if (e.target?.closest?.('#mediaRefresh'))
        return loadMedia();
    if (e.target?.closest?.('#mediaMore'))
        return loadMedia({ more: true });
    if (e.target?.closest?.('#mediaCleanStale'))
        return cleanStaleMedia();
});
/**
 * 清理失效素材：官方 90 天未引用会清掉 COS 文件，但列表里还挂着。
 * 缩略图 onerror 时已给卡片打 is-stale，这里批量删掉。
 */
export async function cleanStaleMedia() {
    const stale = [...document.querySelectorAll('#mediaList .media-item.is-stale')]
        .map((el) => el.dataset.mediaId).filter(Boolean);
    if (!stale.length) {
        toast('没有检测到失效素材（先滚动让缩略图都加载一遍）', 'info');
        return;
    }
    if (!confirm(`将删除 ${stale.length} 张已失效的素材，确定吗？`))
        return;
    let ok = 0, fail = 0;
    for (const id of stale) {
        try {
            await api('/api/media-images/delete', { method: 'POST', body: JSON.stringify({ imageId: id }) });
            ok += 1;
        }
        catch {
            fail += 1;
        }
    }
    toast(`已清理 ${ok} 张${fail ? `，${fail} 张失败` : ''}`, fail ? 'error' : 'ok');
    await loadMedia();
}
export const mediaDrop = $('#mediaDrop');
if (mediaDrop) {
    mediaDrop.addEventListener('click', (e) => {
        // label 自己会触发 file input，别再点一次，否则弹两个选择框
        if (e.target?.closest?.('label') || e.target?.closest?.('input'))
            return;
        $('#mediaFile')?.click();
    });
    mediaDrop.addEventListener('dragover', (e) => {
        e.preventDefault();
        mediaDrop.classList.add('drag');
    });
    mediaDrop.addEventListener('dragleave', () => mediaDrop.classList.remove('drag'));
    mediaDrop.addEventListener('drop', (e) => {
        e.preventDefault();
        mediaDrop.classList.remove('drag');
        pickMediaFiles(e.dataTransfer?.files);
    });
}
$('#mediaFile')?.addEventListener('change', (e) => pickMediaFiles(e.target.files));
// hash 直达 #media 时，activateTab 可能在本块执行前就跑过了，补一次
if (location.hash.slice(1) === 'media')
    activateTab('media');
/* ---------------- 沙盒（仅 mock 模式） ---------------- */
export function startSandboxPolling() {
    stopSandboxPolling();
    refreshSandbox();
    state.sandboxTimer = setInterval(refreshSandbox, 2000);
}
export function stopSandboxPolling() {
    if (state.sandboxTimer)
        clearInterval(state.sandboxTimer);
    state.sandboxTimer = null;
}
export async function refreshSandbox() {
    const stateEl = $('#sandboxState');
    const log = $('#sandboxLog');
    if (!stateEl || !log)
        return;
    let r;
    try {
        r = await api('/api/sandbox/messages');
    }
    catch (e) {
        // 请求封装对非 2xx 抛异常且带 status，真机下沙盒接口 404 是正常现象
        if (e?.status === 404) {
            stateEl.textContent = '仅 mock 模式可用';
            log.innerHTML = '<div class="empty">真实机器人下没有沙盒（正常）</div>';
        }
        else {
            stateEl.textContent = '读取失败';
            log.innerHTML = `<div class="empty">${escapeHtml(errText(e))}</div>`;
        }
        return;
    }
    // 请求封装成功时直接返回解析后的 JSON（没有 status 字段），别再判 r.status
    const msgs = Array.isArray(r?.messages) ? r.messages : [];
    stateEl.textContent = `${msgs.length} 条 · 仅 mock 模式`;
    if (!msgs.length) {
        log.innerHTML = '<div class="empty">还没有假消息，在上方输入一条试试</div>';
        return;
    }
    log.innerHTML = msgs
        .slice()
        .reverse()
        .map((m) => {
        const t = new Date(Number(m.at) || Date.now()).toLocaleTimeString('zh-CN', { hour12: false });
        // 方向前缀：← 入站（人说的话）、→ 出站（机器人回的）。不做左右气泡——
        // 这一页的用途是「看清机器人到底回了什么」，气泡会把长文本挤成窄条。
        const out = m.direction === 'out';
        const who = (out ? '→ ' : '← ') + (m.userName || m.userId || '');
        return `<div class="log-line ${out ? 'sb-out' : 'sb-in'}"><span class="t">${escapeHtml(t)}</span><span class="tag">${escapeHtml(who)}</span><span class="m">${escapeHtml(m.content || '')}</span></div>`;
    })
        .join('');
    // 新消息来了就滚到底
    const last = msgs[msgs.length - 1];
    if (last && last.id !== state.sandboxLastId) {
        state.sandboxLastId = last.id;
        log.scrollTop = log.scrollHeight;
    }
}
$('#sandboxSend')?.addEventListener('click', async () => {
    const input = $('#sandboxText');
    const user = $('#sandboxUser');
    const text = String(input?.value || '').trim();
    if (!text) {
        toast('先输入一条消息', 'info');
        return;
    }
    const btn = $('#sandboxSend');
    if (btn)
        btn.disabled = true;
    try {
        const r = await api('/api/mock/message', {
            method: 'POST',
            body: JSON.stringify({ text, userId: String(user?.value || '').trim() || 'mock-user' }),
        });
        // 请求封装成功直接返回 JSON（{ ok: true }），非 2xx 由 catch 处理
        if (r?.ok) {
            if (input)
                input.value = '';
            toast('已注入管线', 'ok');
            await refreshSandbox();
        }
        else {
            toast(`注入失败：${escapeHtml(r?.error || '未知错误')}`, 'error');
        }
    }
    catch (e) {
        toast(`注入失败：${e?.status === 404 ? '只有 mock 模式能用' : errText(e)}`, 'error');
    }
    finally {
        if (btn)
            btn.disabled = false;
    }
});
$('#sandboxText')?.addEventListener('keydown', (e) => {
    if (e.key === 'Enter')
        $('#sandboxSend')?.click();
});
/* ============================================================
   消息记录（框架原生聊天式视图）
   ============================================================
   数据来自本机账本（官方没有历史消息接口），实时增量走 SSE 的
   `event: message`。按官方 msgId 去重——账本历史那份和 SSE 那份
   是同一条时只显示一次。所有字段都是后端白名单，不整包 payload。
   */
export const chat = {
    kind: 'group',
    sessions: [],
    current: null,
    msgs: [],
    hasMore: false,
    follow: true,
    mode: 'text',
    quote: null,
    atList: [],
    stream: null,
    unread: new Map(),
    emojiTab: 'recent',
    historySeq: 0, // 历史请求序号：快速切会话时旧响应不能覆盖新会话
    sessionsSeq: 0, // 会话列表请求序号：快速切群聊/私聊时旧响应不能覆盖
    liveSeq: 0, // SSE 消息伪序号（负数递减），不参与账本 beforeSeq
    vstart: null, // 虚拟滚动窗口起点（null=跟随最新）
    /**
     * 未读分界线（对齐 QQ 的「955 条新消息」）：
     * 记的是**上次退出时最新那条消息的 seq**，不是当时视口停在哪。
     * 重新进入先滚到最新，若这期间新消息够多就浮一个 pill，点它跳回断点往下看。
     */
    seen: new Map(), // 会话 key → 上次离开时最后一条消息的 seq
    newSince: 0, // 本次进入后，分界线之后有多少条新消息
    splitKey: null, // 分界线消息的 key（pill 跳转目标）
    splitOver: false, // 分界线已超出当前一页（显示「50+」）
    newCount: 0, // 不在底部时实时累计的新消息条数（pill 文案用）
    painting: false, // 重绘中：scroll 监听此时不要调整虚拟窗口，否则会自激抖动
    loadingHistory: false, // 翻页请求在途：滚到顶时 scroll 会连发，必须防重入
    /**
     * 输入框里「还没发出去」的图片字节：`local:<id>` → File。
     *
     * 插入图片时**不再立刻上传素材库**（那会把没发出去的图也堆进官方 100 张配额，
     * 发完也不会自己消失）。字节先留在这里，发送时按内容形态决定：
     *   · 单图 + 纯文本  → 直传富媒体（`msg_type=7`），一张素材都不占；
     *   · 多图 / 图在文字中间 → 才上传素材库换 `qqbot-media://` 引用，发完即删。
     */
    imgFiles: new Map(),
    imgUrls: new Set(), // 为预览建的 objectURL，清空输入框时统一释放
    /**
     * 已展开的合并转发卡片：`<消息 key>:<第几个转发>`。
     *
     * 重绘是整体换 `innerHTML`，`<details open>` 的状态活不过一次重绘——
     * 新消息一来（SSE 触发重绘）刚展开的转发就自己收回去，用户得反复点。
     * 这里记一份，重绘时按 key 补回 `open`。
     */
    forwardOpen: new Set(),
    renderStart: 0, // 本次渲染的窗口起点（只读）
    avgH: 0, // 气泡平均高度（估算 spacer 用）
};
/**
 * 把输入框里的 @昵称 显示文本换成官方 markdown 标签——
 * 输入框里只显示蓝色 @昵称（给人看），发送时才转 <qqbot-at-user>（给官方看）。
 */
/** @ 列表：蓝色 @昵称 chips（点 × 移除），输入框里只显示文本不显示 XML 标签 */
/**
 * 输入框高亮：@昵称直接显示为蓝色（用叠层，不给下方 chip）。
 * textarea 本身不能局部着色，所以文字透明 + 高亮层同步渲染。
 */
/**
 * 富文本输入框不再需要「叠层高亮」：@ 和图片都是真实 DOM 节点，
 * 浏览器自己就会渲染。保留这个空函数只为兼容旧调用点。
 */
export function chatPaintInputHl() { }
/* ---------------- 富文本输入框（contenteditable） ---------------- */
/**
 * 把编辑器内容序列化回 Markdown：文本照抄，图片/at 还原成语法。
 *
 * 真正的实现在 `chatRichNodes()` + `chatNodesToMarkdown()`（发送判定也要用同一份
 * 节点流，两套 walk 迟早分叉）。这里只是「纯序列化」的便捷入口。
 */
export function chatRichGetMarkdown() {
    return chatNodesToMarkdown(chatRichNodes());
}
/** 纯文本（不含图片语法），用来判断要不要走 markdown */
export function chatRichGetText() {
    const root = $('#chatMd');
    if (!root)
        return '';
    let out = '';
    const walk = (node) => {
        if (node.nodeType === 3) {
            out += node.textContent;
            return;
        }
        if (node.nodeType !== 1)
            return;
        if (node.tagName === 'IMG')
            return;
        if (node.classList.contains('chat-at-inline')) {
            out += `@${node.dataset.name || ''}`;
            return;
        }
        if (node.tagName === 'BR') {
            out += '\n';
            return;
        }
        if (node.tagName === 'DIV' || node.tagName === 'P') {
            if (out && !out.endsWith('\n'))
                out += '\n';
            node.childNodes.forEach(walk);
            return;
        }
        node.childNodes.forEach(walk);
    };
    root.childNodes.forEach(walk);
    return out;
}
export function chatRichClear({ dispose = false, keep = [] } = {}) {
    const root = $('#chatMd');
    if (root)
        root.innerHTML = '';
    if (!dispose)
        return;
    /**
     * 发成功之后才释放：失败要把快照原样放回输入框，
     * 提前 revoke 会让还原出来的 `<img>` 全变成破图。
     *
     * `keep` 是「刚发出去、账本可能还没存上」的那几张：它们的 objectURL
     * 要留给 `chatPatchLocalMedia()` 当兜底预览用，现在不能释放。
     */
    const hold = new Set(Array.isArray(keep) ? keep : []);
    for (const u of [...chat.imgUrls]) {
        if (hold.has(u))
            continue;
        try {
            URL.revokeObjectURL(u);
        }
        catch { /* 已释放 */ }
        chat.imgUrls.delete(u);
    }
    chat.imgFiles.clear();
}
/** 在光标处插入节点；编辑器为空或没焦点时追加到末尾 */
export function chatRichInsert(node) {
    const root = $('#chatMd');
    if (!root)
        return;
    root.focus();
    const sel = window.getSelection();
    let range = null;
    if (sel && sel.rangeCount && root.contains(sel.anchorNode))
        range = sel.getRangeAt(0);
    if (!range) {
        range = document.createRange();
        range.selectNodeContents(root);
        range.collapse(false);
    }
    range.deleteContents();
    range.insertNode(node);
    const after = document.createRange();
    after.setStartAfter(node);
    after.collapse(true);
    sel.removeAllRanges();
    sel.addRange(after);
}
/**
 * 插入一张图片（原子节点，退格整张删）。
 *
 * `src` 是**发送时真正要用的地址**，只有两种形态：
 *   · `qqbot-media://…` —— 素材库里已经有的图，发 markdown 时原样引用，不用再传；
 *   · `local:<id>`      —— 刚粘贴 / 刚选的本地图，字节还在 `chat.imgFiles` 里，
 *                          发送时才决定「直传富媒体」还是「上传素材库换引用」。
 *
 * 以前是「插入即上传素材库」，后果是：随手插一张又删掉、或者只发一条图文，
 * 素材库里都会多一张永远不清理的图，攒满官方 100 张配额后所有上传都失败。
 *
 * @returns {HTMLImageElement|null}
 */
export function chatRichInsertImage(src, previewSrc) {
    const root = $('#chatMd');
    if (!root)
        return null;
    const img = document.createElement('img');
    img.className = 'chat-input-emoji';
    img.src = previewSrc || '';
    img.dataset.src = String(src || '');
    img.setAttribute('contenteditable', 'false');
    img.alt = '表情';
    chatRichInsert(img);
    return img;
}
/**
 * 把本地 File 挂进输入框：字节留在内存，预览用 objectURL。
 *
 * 不走上传——上传是发送时的事，见 `chatPlanSend()`。
 */
export function chatRichInsertLocalFile(file) {
    if (!file)
        return null;
    const id = `i${Date.now().toString(36)}${Math.random().toString(36).slice(2, 7)}`;
    chat.imgFiles.set(id, file);
    let preview = '';
    try {
        preview = URL.createObjectURL(file);
        chat.imgUrls.add(preview);
    }
    catch { /* 拿不到预览地址就只留个空框，不影响发送 */ }
    return chatRichInsertImage(`local:${id}`, preview);
}
/**
 * 输入框里图片的右键菜单：设宽高 / 删除。
 *
 * 尺寸记在 `data-w` / `data-h` 上，序列化时写成官方 `![#宽px #高px](url)`；
 * 留空表示交给后端按原图补。
 */
export function chatRichImageMenu(img, x, y) {
    document.querySelector('#imgSizeMenu')?.remove();
    const menu = document.createElement('div');
    menu.id = 'imgSizeMenu';
    menu.className = 'chat-menu img-size-menu';
    menu.style.left = `${Math.min(x, window.innerWidth - 260)}px`;
    menu.style.top = `${Math.min(y, window.innerHeight - 130)}px`;
    menu.innerHTML = `
    <div class="img-size-row">
      <label>宽 <input type="number" id="imgSizeW" min="1" max="2000" step="1" placeholder="自动"></label>
      <span class="img-size-x">×</span>
      <label>高 <input type="number" id="imgSizeH" min="1" max="2000" step="1" placeholder="自动"></label>
      <span class="img-size-unit">px</span>
    </div>
    <div class="img-size-row img-size-actions">
      <button type="button" class="btn small" data-img-ok>确定</button>
      <button type="button" class="btn small" data-img-del>删除图片</button>
    </div>`;
    document.body.appendChild(menu);
    const wEl = menu.querySelector('#imgSizeW');
    const hEl = menu.querySelector('#imgSizeH');
    if (img.dataset.w)
        wEl.value = img.dataset.w;
    if (img.dataset.h)
        hEl.value = img.dataset.h;
    const close = () => {
        menu.remove();
        document.removeEventListener('mousedown', onOutside, true);
    };
    const onOutside = (ev) => { if (!menu.contains(ev.target))
        close(); };
    setTimeout(() => document.addEventListener('mousedown', onOutside, true), 0);
    menu.querySelector('[data-img-ok]').addEventListener('click', () => {
        const w = Math.max(0, Math.floor(Number(wEl.value || 0)));
        const h = Math.max(0, Math.floor(Number(hEl.value || 0)));
        if (w)
            img.dataset.w = String(w);
        else
            delete img.dataset.w;
        if (h)
            img.dataset.h = String(h);
        else
            delete img.dataset.h;
        /** 视觉尺寸跟着走：只给宽就等比，只给高就定高 */
        if (w) {
            img.style.width = `${w}px`;
            img.style.height = 'auto';
        }
        else if (h) {
            img.style.width = 'auto';
            img.style.height = `${h}px`;
        }
        else {
            img.style.width = '';
            img.style.height = '';
        }
        close();
    });
    menu.querySelector('[data-img-del]').addEventListener('click', () => { img.remove(); close(); });
}
/** 插入一个 @昵称（原子节点） */
export function chatRichInsertAt(name) {
    const span = document.createElement('span');
    span.className = 'chat-at-inline';
    span.dataset.name = name;
    span.setAttribute('contenteditable', 'false');
    span.textContent = `@${name}`;
    chatRichInsert(span);
    const sp = document.createTextNode(' ');
    span.parentNode?.insertBefore(sp, span.nextSibling);
    const sel = window.getSelection();
    if (sel) {
        const r = document.createRange();
        r.setStartAfter(sp);
        r.collapse(true);
        sel.removeAllRanges();
        sel.addRange(r);
    }
}
export function chatApplyAtTags(text) {
    let out = String(text || '');
    const used = new Set();
    for (const x of chat.atList) {
        const label = `@${x.name || x.openid.slice(0, 8)}`;
        const tag = `<qqbot-at-user id="${x.openid}" />`;
        if (out.includes(label)) {
            out = out.replace(label, tag);
            used.add(x.openid);
        }
    }
    /** 输入框里被删掉的 @ 目标补在末尾，保证点过 @ 就一定生效 */
    for (const x of chat.atList) {
        if (!used.has(x.openid))
            out += `<qqbot-at-user id="${x.openid}" />`;
    }
    return out;
}
/** 撤回状态持久化：账本无该字段，用 localStorage 存 msgId（对齐锅巴的视觉回显） */
export const RECALL_KEY = 'qqbot_chat_recalled';
export function chatRecalledSet() { try {
    return new Set(JSON.parse(localStorage.getItem(RECALL_KEY) || '[]'));
}
catch {
    return new Set();
} }
export function chatIsRecalled(m) {
    return m?.recalled === true || (!!m?.msgId && chatRecalledSet().has(String(m.msgId)));
}
export function chatMarkRecalled(msgId) {
    if (!msgId)
        return;
    const set = chatRecalledSet();
    set.add(String(msgId));
    try {
        localStorage.setItem(RECALL_KEY, JSON.stringify([...set].slice(-500)));
    }
    catch { /* 存储满就算了 */ }
}
/** 会话元数据 + 未读：账本无这些字段，用 localStorage 持久化（对齐锅巴） */
export const CHAT_META_KEY = 'qqbot_chat_meta';
export function chatMeta() { try {
    return JSON.parse(localStorage.getItem(CHAT_META_KEY) || '{}');
}
catch {
    return {};
} }
export function chatSaveMeta(key, patch) {
    const all = chatMeta();
    all[key] = { ...(all[key] || {}), ...patch };
    try {
        localStorage.setItem(CHAT_META_KEY, JSON.stringify(all));
    }
    catch { /* 存储满就算了 */ }
}
/**
 * 群名本地缓存：后端 groupNames 是磁盘持久化 + 10 分钟 TTL，但新群/冷群
 * 第一次仍要等后台补拉（30 QPM 限流）。前端再记一份，拿到过名字直接用，
 * 首屏不等、不闪短码。
 */
export const CHAT_NAME_KEY = 'qqbot_chat_names';
export function chatNames() { try {
    return JSON.parse(localStorage.getItem(CHAT_NAME_KEY) || '{}');
}
catch {
    return {};
} }
export function chatRememberName(chatId, name) {
    if (!chatId || !name || String(name) === String(chatId))
        return;
    const all = chatNames();
    all[String(chatId)] = String(name);
    try {
        localStorage.setItem(CHAT_NAME_KEY, JSON.stringify(all));
    }
    catch { /* 存储满就算了 */ }
}
/** 会话时间：当天 HH:mm，跨天 M-DD（对齐锅巴） */
export function chatShortTime(at) {
    if (!at)
        return '';
    const d = new Date(Number(at));
    const now = new Date();
    const sameDay = d.getFullYear() === now.getFullYear() && d.getMonth() === now.getMonth() && d.getDate() === now.getDate();
    return sameDay
        ? d.toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit' })
        : `${d.getMonth() + 1}-${String(d.getDate()).padStart(2, '0')}`;
}
/**
 * 消息时间：**每条消息下面都显示**（不再靠分组藏起来）。
 *
 * 以前「同人 5 分钟内」的连续分组会把时间 `display:none` 掉，只有 hover
 * 才冒出来——一个人连发几条时，后面几条完全看不出是什么时候发的。
 *
 * 格式按「离现在多远」收敛，避免每行都挂一长串日期：
 *   · 当天        → `23:31:05`
 *   · 今年其它天   → `12-01 23:31:05`
 *   · 往年        → `2025-12-01 23:31:05`
 * 精确到秒是故意的：同一分钟连发几条时，只有秒能分出先后。
 */
export function chatMsgTimeText(at) {
    const t = Number(at) || 0;
    if (!t)
        return '';
    const d = new Date(t);
    const p = (n) => String(n).padStart(2, '0');
    const hms = `${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}`;
    const md = `${p(d.getMonth() + 1)}-${p(d.getDate())}`;
    const now = new Date();
    if (d.toDateString() === now.toDateString())
        return hms;
    if (d.getFullYear() === now.getFullYear())
        return `${md} ${hms}`;
    return `${d.getFullYear()}-${md} ${hms}`;
}
export function chatSessionKey(s) {
    return `${s?.kind || chat.kind}:${s?.chatId || ''}`;
}
export async function chatLoadSessions() {
    /**
     * 等 CURRENT_BOT 就绪：启动阶段 activateTab('chat') 会在 loadBots() 之前跑，
     * 那时不带 bot 参数打 stats → 后端选错 runtime → 空列表。
     * 最多等 2 秒（loadBots 正常几百 ms），超时就照旧发，别把面板卡死。
     */
    for (let i = 0; i < 20 && !state.CURRENT_BOT; i++)
        await new Promise((r) => setTimeout(r, 100));
    /** 序号保护：快速切群聊/私聊时，旧请求的结果不能覆盖新列表 */
    const mySeq = ++chat.sessionsSeq;
    const wantedKind = chat.kind;
    try {
        /** fast=1 跳过群名补名的最多 2.5 秒等待，聊天页先显示、后台慢慢补名字 */
        const st = await api('/api/ledger/stats?fast=1');
        /** 测试模式的测试会话（仅内存元数据，真机下接口 404 直接忽略） */
        let mockList = [];
        try {
            const ms = await api('/api/mock/sessions');
            mockList = Array.isArray(ms?.sessions) ? ms.sessions : [];
        }
        catch { /* 真机无此接口 */ }
        if (mySeq !== chat.sessionsSeq || wantedKind !== chat.kind)
            return;
        /** 后端 /api/ledger/stats 返回的是 byChat，字段是 rows / newestAt / name（后端补的群名） */
        const byKey = new Map();
        for (const s of (Array.isArray(st?.byChat) ? st.byChat : []))
            byKey.set(`${s?.kind || 'group'}:${s?.chatId}`, s);
        for (const s of mockList) {
            if (s?.kind !== chat.kind)
                continue;
            const k = `${s.kind}:${s.chatId}`;
            const old = byKey.get(k);
            byKey.set(k, {
                ...(old || { chatId: s.chatId, kind: s.kind, rows: 0, newestAt: 0, lastContent: '' }),
                /** 测试会话用注册时的自定义名，别被账本自动补名（「mock群」）盖掉 */
                name: s.name || old?.name, mock: true,
            });
        }
        const raw = [...byKey.values()];
        const kw = String($('#chatSearch')?.value || '').trim().toLowerCase();
        /** 关键词时补一次消息全文搜索（后端 /api/ledger/search 现成的） */
        let hitIds = null;
        if (kw) {
            try {
                const sr = await api(`/api/ledger/search?q=${encodeURIComponent(kw)}&limit=100`);
                hitIds = new Set((Array.isArray(sr?.items) ? sr.items : []).map((x) => String(x?.chatId || '')));
            }
            catch { /* 搜索失败就只按名字过滤 */ }
        }
        const meta = chatMeta();
        chat.sessions = raw
            .filter((s) => String(s?.kind || '') === chat.kind || (!s?.kind && chat.kind === 'group'))
            .filter((s) => !meta[chatSessionKey({ kind: chat.kind, chatId: s?.chatId })]?.blocked)
            .filter((s) => !kw || String(s?.name || s?.chatId || s?.lastContent || '').toLowerCase().includes(kw)
            || (hitIds && hitIds.has(String(s?.chatId))))
            .map((s) => {
            const key = chatSessionKey({ kind: chat.kind, chatId: s?.chatId });
            const m = meta[key] || {};
            return {
                kind: chat.kind,
                chatId: String(s?.chatId ?? ''),
                /** 名字优先级：手动备注 > 后端补名 > 本地缓存 > 短码 */
                name: String(m.note || s?.name || chatNames()[String(s?.chatId)] || s?.chatId || '').slice(0, 40),
                count: Number(s?.rows) || 0,
                last: String(s?.lastContent || `${Number(s?.rows) || 0} 条消息`),
                at: Number(s?.newestAt || 0),
                pinned: Boolean(m.pinned ?? s?.pinned),
                time: chatShortTime(s?.newestAt),
                mock: Boolean(s?.mock),
            };
        })
            .sort((a, b) => (Number(b.pinned) - Number(a.pinned)) || (b.at - a.at));
        /** 未读从 localStorage 恢复（刷新不丢） */
        chat.unread = new Map(Object.entries(meta).filter(([, v]) => Number(v?.unread) > 0)
            .map(([k, v]) => [k, Number(v.unread)]));
        /** 后端补到名字就记进本地缓存，下次首屏直接用 */
        for (const s of raw)
            if (s?.name && String(s.name) !== String(s.chatId))
                chatRememberName(s.chatId, s.name);
        chatPaintSessions();
    }
    catch (e) {
        const box = $('#chatSessions');
        if (box)
            box.innerHTML = `<div class="empty">加载失败：${escapeHtml(errText(e))}</div>`;
    }
    finally {
        /** 兜底：列表还停在「加载中」占位时用已有数据重绘，避免并发路径卡住 */
        const box = $('#chatSessions');
        if (box && box.textContent.trim() === '加载中…')
            chatPaintSessions();
    }
}
/** 会话右键菜单：置顶 / 改备注 / 查群信息 / 拉黑（对齐锅巴；元数据存 localStorage） */
export function chatSessionMenu(ev, s) {
    const key = chatSessionKey(s);
    const m = chatMeta()[key] || {};
    const items = [
        { label: m.pinned ? '取消置顶' : '置顶会话', act: 'pin' },
        { label: m.note ? '修改备注' : '设置备注', act: 'note' },
        { label: '查看会话信息', act: 'info' },
        { label: m.blocked ? '取消拉黑' : '拉黑会话', act: 'block', danger: true },
    ];
    const menu = $('#chatMenu');
    if (!menu)
        return;
    menu.innerHTML = items.map((x) => `<button type="button" data-act="${x.act}" data-key="${escapeHtml(key)}" class="${x.danger ? 'danger' : ''}">${x.label}</button>`).join('');
    menu.dataset.kind = 'session';
    menu.hidden = false;
    menu.style.left = '0px';
    menu.style.top = '0px';
    const mw = menu.offsetWidth || 180, mh = menu.offsetHeight || 160;
    menu.style.left = `${Math.max(0, Math.min(ev.clientX, innerWidth - mw - 4))}px`;
    menu.style.top = `${Math.max(0, Math.min(ev.clientY, innerHeight - mh - 4))}px`;
    menu.querySelectorAll('[data-act]').forEach((btn) => {
        btn.addEventListener('click', async () => {
            chatCloseMenu();
            await chatSessionMenuAction(btn.dataset.act, btn.dataset.key);
        });
    });
    setTimeout(() => document.addEventListener('click', chatCloseMenu, { once: true }), 0);
}
export async function chatSessionMenuAction(act, key) {
    const s = chat.sessions.find((x) => chatSessionKey(x) === key);
    if (!s)
        return;
    const m = chatMeta()[key] || {};
    if (act === 'pin') {
        chatSaveMeta(key, { pinned: !m.pinned });
        toast(m.pinned ? '已取消置顶' : '已置顶', 'ok');
    }
    else if (act === 'note') {
        const note = prompt('备注（留空清除）', m.note || s.name || '');
        if (note !== null) {
            chatSaveMeta(key, { note: note.trim() });
            toast('备注已保存', 'ok');
        }
    }
    else if (act === 'info') {
        toast(`${s.name} · ${s.count} 条消息 · ${new Date(s.at).toLocaleString('zh-CN')}`, 'ok');
    }
    else if (act === 'block') {
        chatSaveMeta(key, { blocked: !m.blocked });
        toast(m.blocked ? '已取消拉黑' : '已拉黑（仅在面板隐藏，重启可恢复）', 'ok');
    }
    await chatLoadSessions();
}
export function chatPaintSessions() {
    const box = $('#chatSessions');
    if (!box)
        return;
    if (!chat.sessions.length) {
        box.innerHTML = '<div class="empty">还没有会话记录</div>';
        return;
    }
    box.innerHTML = chat.sessions.map((s) => {
        const key = chatSessionKey(s);
        const unread = Number(chat.unread.get(key) || 0);
        const active = chat.current && chatSessionKey(chat.current) === key;
        const icon = chat.kind === 'group' ? '群' : '友';
        const time = s.at ? new Date(Number(s.at)).toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit' }) : '';
        return `<button type="button" class="chat-session${active ? ' active' : ''}" data-key="${escapeHtml(key)}">
      <span class="chat-session-avatar">${icon}${unread ? `<span class="chat-unread">${unread > 99 ? '99+' : unread}</span>` : ''}</span>
      <span class="chat-session-texts">
        <span class="chat-session-title">
          ${s.pinned ? '<span class="chat-session-pin">置顶</span>' : ''}
          ${s.mock ? '<span class="chat-session-pin">测试</span>' : ''}
          <span class="chat-session-name">${escapeHtml(s.name)}</span>
          <span class="chat-session-time">${escapeHtml(s.time || time)}</span>
        </span>
        <span class="chat-session-sum-row">
          <span class="chat-session-sum">${escapeHtml(s.last || '（无文字）')}</span>
        </span>
      </span>
    </button>`;
    }).join('');
    box.querySelectorAll('.chat-session').forEach((el) => {
        el.addEventListener('click', () => {
            const s = chat.sessions.find((x) => chatSessionKey(x) === el.dataset.key);
            if (s)
                chatOpenSession(s);
        });
        el.addEventListener('contextmenu', (e) => {
            e.preventDefault();
            const s = chat.sessions.find((x) => chatSessionKey(x) === el.dataset.key);
            if (s)
                chatSessionMenu(e, s);
        });
    });
}
export async function chatOpenSession(s, { keepScroll = false } = {}) {
    /**
     * 先把旧会话「当时的最新消息」记成分界线，再切走。
     * 同一个会话重新打开（刷新/重复点击）不能记——否则断点被冲成最新，
     * 「N 条新消息」永远出不来。
     */
    if (!chat.current || chatSessionKey(chat.current) !== chatSessionKey(s))
        chatMarkSeen();
    chat.historySeq += 1; // 让在途的旧请求失效，避免覆盖新会话
    chat.current = s;
    chat.msgs = [];
    chat.vstart = null; // 换会话重置：跟随最新
    chat.avgH = 0;
    chat.hasMore = false;
    chat.quote = null;
    /** 转发卡片的展开状态是上一个会话的，切走就清空（key 里带消息 key，不清也不会串） */
    chat.forwardOpen.clear();
    /** 分界线状态属于上一个会话，切走就清空 */
    chat.newSince = 0;
    chat.newCount = 0;
    chat.splitKey = null;
    chat.splitOver = false;
    chat.unread.set(chatSessionKey(s), 0);
    chatSaveMeta(chatSessionKey(s), { unread: 0 });
    $('#chatTitle') && ($('#chatTitle').textContent = s.name);
    $('#chatHead') && ($('#chatHead').hidden = false);
    $('#chatComposer') && ($('#chatComposer').hidden = false);
    $('#chatEmpty') && ($('#chatEmpty').hidden = true);
    $('#chatSide')?.closest('.chat-body')?.classList.add('chat-detail');
    $('#chatQuote') && ($('#chatQuote').hidden = true);
    chatPaintSessions();
    await chatLoadHistory({ reset: true, keepScroll });
    /**
     * 进入会话一律到最新（对齐 QQ）——以前会停在上次的位置，
     * 让人以为「没收到新消息」。断点靠下面的 pill 找回来。
     */
    if (!keepScroll)
        chatScrollToLatest();
    chatApplySeenSplit();
}
/**
 * 「查询」「账本」的结果行点一下就跳到聊天页那条消息。
 *
 * 以前搜到一条只能看到一行文本：想看上下文得自己切到聊天页、找到会话、
 * 再凭时间一路往上翻——搜到了等于没搜到。这里一次点到位：
 * 切页 → 切群聊/私聊 → 打开会话 → 翻到那条 → 高亮一下。
 *
 * 目标消息可能远早于「最近 50 条」，所以要按 `hasMore` 往前补页；
 * 但**必须设上限**：一年前的记录最多补 CHAT_JUMP_MAX_PAGES 页，
 * 补不到就老实说「这条太早」，不能把面板拖死。
 */
export const CHAT_JUMP_MAX_PAGES = 12;
export async function openChatAt({ kind = 'group', chatId = '', seq = 0, name = '' } = {}) {
    const id = String(chatId ?? '').trim();
    if (!id)
        return;
    const wantSeq = Number(seq) || 0;
    const wantKind = String(kind ?? '') === 'c2c' ? 'c2c' : 'group';
    activateTab('chat');
    /**
     * activateTab 里聊天的初始化走 `setTimeout(0)`（那时 chat 常量才存在），
     * 它结尾会 `chatScrollToLatest()` 把位置贴到底——必须等它跑完再跳，
     * 否则刚跳过去就被贴回底部。两个 tick 兜住 rAF 之前的时序。
     */
    await new Promise((r) => setTimeout(r, 0));
    await new Promise((r) => requestAnimationFrame(r));
    if (chat.kind !== wantKind) {
        /** 复用群聊/私聊切换的那套状态清理，避免把上一个会话的消息带过来 */
        const btn = $(`.chat-kind[data-kind="${wantKind}"]`);
        chat.kind = wantKind;
        $$('.chat-kind').forEach((x) => x.classList.toggle('active', x === btn));
        chat.current = null;
        chat.msgs = [];
        $('#chatTitle') && ($('#chatTitle').textContent = '');
        $('#chatComposer') && ($('#chatComposer').hidden = true);
        $('#chatHead') && ($('#chatHead').hidden = true);
        $('#chatEmpty') && ($('#chatEmpty').hidden = false);
        $('#tab-chat')?.querySelector('.chat-body')?.classList.remove('chat-detail');
    }
    await chatLoadSessions();
    /**
     * 会话列表只覆盖「有记录且没过期」的会话；搜到的很老会话可能不在里面，
     * 这时现造一个——`chatOpenSession` 只用到 kind / chatId / name 三个字段。
     */
    const sess = chat.sessions.find((x) => String(x?.chatId) === id)
        ?? { kind: wantKind, chatId: id, name: String(name || id).slice(0, 40), count: 0, last: '', at: 0, pinned: false, time: '' };
    await chatOpenSession(sess);
    if (!wantSeq)
        return;
    /** 目标不在最近这批里就往前补页；`chatLoadHistory` 会 prepend 并重绘 */
    const findIdx = () => chat.msgs.findIndex((m) => Number(m?.seq) === wantSeq);
    let idx = findIdx();
    let pages = 0;
    while (idx < 0 && chat.hasMore && pages < CHAT_JUMP_MAX_PAGES) {
        await chatLoadHistory();
        pages += 1;
        idx = findIdx();
    }
    if (idx < 0) {
        toast(`这条消息太早，只加载到 ${chat.msgs.length} 条，没能定位`, 'warn');
        return;
    }
    const box = $('#chatMsgs');
    if (!box)
        return;
    const key = chatMsgKey(chat.msgs[idx]);
    chat.follow = false;
    chat.newCount = 0;
    /**
     * 目标可能不在当前虚拟窗口里（大会话只渲染 80 条）：先把窗口挪过去再滚。
     * 落点放屏幕正中，别贴到最顶——`scrollTop < 40` 会触发「继续往前加载」，
     * 一进页面就自己翻历史，会让人以为跳错了地方。
     */
    const place = () => {
        const el = box.querySelector(`.chat-msg[data-key="${CSS.escape(key)}"]`);
        if (!el)
            return null;
        box.scrollTop += el.getBoundingClientRect().top - box.getBoundingClientRect().top
            - Math.round((box.clientHeight - el.offsetHeight) / 2);
        return el;
    };
    let el = place();
    if (!el) {
        chat.vstart = Math.max(0, Math.min(idx - Math.floor(CHAT_VWIN / 3), Math.max(0, chat.msgs.length - CHAT_VWIN)));
        chatPaintMsgs();
        await new Promise((r) => requestAnimationFrame(r));
        el = place();
    }
    chatPaintNewTip();
    if (!el)
        return;
    /** 高亮两秒：翻过来一眼能认出是哪条，不用再数时间。复用引用跳转那套 `chat-hit` */
    el.classList.add('chat-hit');
    setTimeout(() => el.classList.remove('chat-hit'), 2200);
}
/** 结果表整行可点：事件委托，翻页新插入的行不用重新绑 */
export function bindJumpRows(sel) {
    $(sel)?.addEventListener('click', (e) => {
        /** 表格行是 `tr[data-chat]`，统计页的排行是 `div.stat-row[data-chat]` */
        const tr = e.target?.closest?.('tr[data-chat], .stat-row[data-chat]');
        if (!tr || !tr.dataset.chat)
            return;
        /** 点「重试」这类行内按钮时不跳转，让按钮自己的 handler 干活 */
        if (e.target.closest('button, a'))
            return;
        /** 点了「可复制」单元格：复制优先，别顺手跳页（document 上的复制监听比这里晚，拦不住） */
        if (e.target.closest('td[data-copy]'))
            return;
        openChatAt({
            kind: tr.dataset.kind,
            chatId: tr.dataset.chat,
            seq: tr.dataset.seq,
            name: tr.dataset.name,
        }).catch((err) => toast(`跳转失败：${errText(err)}`, 'error'));
    });
}
bindJumpRows('#srchRows');
bindJumpRows('#ledgerRows');
bindJumpRows('#statsTopChats');
/**
 * 单元格点了就复制。
 *
 * 面板里到处是 openid、群号、请求 ID 这类长串：显示时截断成 `abc123…`，
 * 想拿去别处用只能手动选中——而这些格子往往还是表格里的，一拖就串行。
 * 约定：`<td data-copy="完整值">` 单击写剪贴板，`title` 里挂完整值备查。
 */
document.addEventListener('click', async (e) => {
    const cell = e.target?.closest?.('td[data-copy]');
    if (!cell)
        return;
    const v = String(cell.dataset.copy || '');
    if (!v)
        return;
    const ok = await copyToClipboard(v);
    toast(ok ? '已复制' : '复制失败，请手动选中', ok ? 'ok' : 'error');
});
export async function chatLoadHistory({ reset = false, keepScroll = false } = {}) {
    if (!chat.current)
        return;
    /**
     * 翻页防重入：滚到顶部时 scroll 每帧都会触发一次，
     * 不拦的话一次滑动能并发好几个请求（响应还会被序号丢弃，纯浪费）。
     * reset（切会话/刷新）必须能打断，所以只拦非 reset。
     */
    if (!reset && chat.loadingHistory)
        return;
    if (!reset)
        chat.loadingHistory = true;
    /** 每次请求拿一个序号；响应回来时若会话已换/有更新的请求，直接丢弃旧结果 */
    const mySeq = ++chat.historySeq;
    const wantedChatId = String(chat.current.chatId);
    const box = $('#chatMsgs');
    const prevTop = box?.scrollTop || 0;
    const prevHeight = box?.scrollHeight || 0;
    try {
        /** 只用账本真 seq（正数），SSE 伪 seq 是负数，不能当翻页游标 */
        const realSeqs = !reset ? chat.msgs.map((m) => Number(m?.seq) || 0).filter((n) => n > 0) : [];
        const beforeSeq = realSeqs.length ? Math.min(...realSeqs) : 0;
        const d = await api(`/api/ledger/chat?chatId=${encodeURIComponent(wantedChatId)}&limit=50${beforeSeq ? `&beforeSeq=${beforeSeq}` : ''}`);
        if (mySeq !== chat.historySeq || String(chat.current?.chatId) !== wantedChatId)
            return;
        const incoming = Array.isArray(d?.items) ? d.items : [];
        chat.hasMore = Boolean(d?.hasMore);
        if (reset)
            chat.msgs = incoming;
        else {
            const seen = new Set(chat.msgs.map((m) => m.msgId || m.seq));
            chat.msgs = [...incoming.filter((m) => !seen.has(m.msgId || m.seq)), ...chat.msgs];
        }
        chatRefreshLastMsgId();
        chatPaintMsgs();
        await new Promise((r) => requestAnimationFrame(r));
        if (box) {
            if (reset)
                box.scrollTop = box.scrollHeight;
            else if (keepScroll)
                box.scrollTop = prevTop + (box.scrollHeight - prevHeight);
        }
        const notes = $('#chatNotes');
        if (notes)
            notes.innerHTML = d?.available === false
                ? '<p class="hint">账本未开启：到「账本」页打开「消息记录」后才有历史。</p>'
                : '';
    }
    catch (e) {
        toast(`读取历史失败：${errText(e)}`, 'error');
        /** 失败也要给可见提示，不能留一块空白让人以为没加载 */
        const bb = $('#chatMsgs');
        if (bb && !bb.textContent.trim()) {
            bb.innerHTML = `<div class="empty">历史加载失败：${escapeHtml(errText(e))} · <button type="button" class="btn small" id="chatRetry">重试</button></div>`;
            $('#chatRetry')?.addEventListener('click', () => chatLoadHistory({ reset: true }));
        }
    }
    finally {
        /** 提前 return 的路径（序号失效）也会走到这里，锁一定要释放 */
        if (!reset)
            chat.loadingHistory = false;
    }
}
export function chatMsgKey(m) {
    const id = String(m?.msgId || '').trim();
    if (id)
        return id;
    /** SSE 入站消息 seq 固定 0，不能拿 seq:0 当 key（多条会被折叠成一条丢消息） */
    const idx = String(m?.msgIdx || '').trim();
    if (idx)
        return `idx:${idx}`;
    const seq = Number(m?.seq) || 0;
    if (seq)
        return `seq:${seq}`;
    /** 最后兜底：时间 + 发送者 + 正文摘要，保证不同消息不同 key */
    return `m:${Number(m?.at) || 0}:${String(m?.userId || '')}:${String(m?.content || '').slice(0, 60)}`;
}
/** 取本会话最新一条官方 msgId（自动被动回复用它）；只认别人发的那条，自己发的回自己没意义 */
export function chatRefreshLastMsgId() {
    if (!chat.current)
        return;
    const inbound = chat.msgs.filter((m) => !m?.self && m?.msgId);
    const last = inbound.reduce((a, b) => (Number(b?.at) || 0) > (Number(a?.at) || 0) ? b : a, null);
    chat.current.lastMsgId = last ? String(last.msgId) : '';
}
/**
 * 被动回复用的 `msg_id`：**只能是别人发的消息**。
 *
 * 官方被动回复的 `msg_id` 是「用户发给机器人那条」的官方 id，拿机器人自己发出去
 * 的 id 去回复官方不认。所以：
 *   · 引用的是**别人的**消息 → 用被引用那条（回复关系最准，窗口也按那条算）
 *   · 引用的是**自己的**消息 → 引用关系照旧走 `message_reference`，
 *     被动标识退回本会话最新一条**用户**消息；一条都没有就不带（走主动）
 *
 * 不这么分的话，「引用机器人自己刚说的话」会拿自己的 id 当被动标识，
 * 官方要么报错要么当成主动消息——用户看到的是「引用自己消息发不出去」。
 */
export function chatPassiveMsgId() {
    const q = chat.quote;
    if (q?.msgId && !q.self)
        return String(q.msgId);
    return String(chat.current?.lastMsgId || '');
}
export function chatDedupe(list) {
    const seen = new Set();
    const out = [];
    for (const m of list) {
        const k = chatMsgKey(m);
        if (seen.has(k))
            continue;
        seen.add(k);
        out.push(m);
    }
    return out.sort((a, b) => (Number(a?.at) || 0) - (Number(b?.at) || 0));
}
/**
 * 给 `refMsgIdx` 补上 `refMsgId`。
 *
 * 引用条要跳转，靠的是被引用那条的**官方 msgId**（`data-ref`）。但两个来源里
 * 只有一个是全的：
 *   · `/api/ledger/chat` 会按 `ref_msg_idx` 反查好 `refMsgId`；
 *   · **SSE 实时推送只带 `refMsgIdx`**（消息序号），没有 `msgId`。
 *
 * 于是刚推过来的消息点引用条就是「被引用的消息不在已加载范围内」——因为
 * `data-ref` 是空串。这里用内存里的消息按 `msgIdx → msgId` 建一次索引补齐。
 *
 * 被引用那条不在内存（更早的页）就补不上，点击时的提示是对的。
 */
export function chatLinkRefIds(list) {
    const byIdx = new Map();
    for (const m of list) {
        const idx = String(m?.msgIdx || '').trim();
        const id = String(m?.msgId || '').trim();
        if (idx && id)
            byIdx.set(idx, id);
    }
    for (const m of list) {
        if (m?.refMsgId)
            continue;
        const idx = String(m?.refMsgIdx || '').trim();
        if (!idx)
            continue;
        const id = byIdx.get(idx);
        if (id)
            m.refMsgId = id;
    }
    return list;
}
/**
 * 合并转发的标题：`[群聊的聊天记录]`、`[张三的聊天记录]`、
 * `[光夜和九尾狐仙 许樱月的聊天记录]` 都是同一类东西。
 *
 * **不能只认「群聊的聊天记录」**：单聊转发过来的标题是「某人 / 某几个人的
 * 聊天记录」，以前那种只匹配群聊的写法会让整条转发退化成一坨纯文本
 * （`=== 消息 1 ===` 直接露在气泡里）。锚在正文开头，避免把普通聊天里
 * 提到「[聊天记录]」的消息也当成转发卡片。
 */
export const FORWARD_TITLE_RE = /^\s*\[\s*([^[\]]{0,40}?聊天记录)\s*\]/;
/** 这条消息是不是合并转发（靠标题判，和有没有子消息无关） */
export function chatIsForwardText(s) {
    return FORWARD_TITLE_RE.test(String(s || ''));
}
/** 合并转发：默认折叠成卡片，点开显示子消息；支持嵌套转发和图片 */
export function chatForwardHtml(el, rawText = '', openKey = '') {
    const children = Array.isArray(el?.children) ? el.children
        : Array.isArray(el?.elements) ? el.elements : [];
    let items = children;
    /** 退化路径：从原始文本切「=== 消息 N ===」，尽力还原可读摘要 */
    if (!items.length && rawText) {
        items = String(rawText).split(/===+\s*消息\s*\d+\s*===+/).slice(1).map((chunk) => {
            let text = String(chunk).trim();
            /**
             * 先把 `[附件N] ... URL:xxx` 整块摘出来（含图片 URL），单独存成附件。
             * 必须先做这步：否则后面的 `[发送者]` 清理会把附件一起吞掉。
             */
            const atts = [];
            const attRe = /\[附件\d+\][\s\S]{0,500}?URL:(https?:\/\/[^\s]+)/g;
            let mm;
            while ((mm = attRe.exec(text)) && atts.length < 6) {
                atts.push({ type: 'image', url: mm[1] });
            }
            text = text.replace(/\[附件\d+\][\s\S]{0,500}?URL:https?:\/\/[^\s]+/g, '').trim();
            /** 发言人在 chunk 末尾 `[发送者] xxx`，取到结尾（但不含换行） */
            const who = /\[发送者\]\s*([^\n]*)$/.exec(text)?.[1]?.trim() || '';
            text = text.replace(/\[发送者\][^\n]*$/g, '').trim();
            /** 去掉固定的 `[消息内容]` 标签，这不是正文 */
            text = text.replace(/^\[消息内容\]\s*/, '').trim();
            return { type: 'text', content: text.slice(0, 2000), author: who ? { name: who } : null, attachments: atts };
        });
        /**
         * **一条消息都没有分隔符**（有的客户端单条转发不带 `=== 消息 1 ===`）。
         * 这时不能摆一个「无可读内容」——把标题剥掉，剩下的整段当唯一一条。
         */
        if (!items.length) {
            const bodyText = String(rawText).replace(FORWARD_TITLE_RE, '').replace(/^\s*\[消息内容\]\s*/, '').trim();
            if (bodyText)
                items = [{ type: 'text', content: bodyText.slice(0, 4000), author: null, attachments: [] }];
        }
    }
    /**
     * 方案1：官方上报的合并转发常把同一条消息报两遍（正文+图片文件名完全相同，
     * 只有 rkey 签名不同）。按「正文 + 图片文件名」去重，避免展开后看到两条一样的。
     */
    const seenFwd = new Set();
    items = items.filter((c) => {
        const body = String(c?.content ?? '').trim().slice(0, 500);
        const files = (Array.isArray(c?.attachments) ? c.attachments : [])
            .map((a) => String(a?.filename || (a?.url || '').split('fileid=')[1]?.slice(0, 24) || a?.url || ''))
            .join('|');
        const key = `${body}\u0000${files}`;
        if (seenFwd.has(key))
            return false;
        seenFwd.add(key);
        return true;
    });
    /** 标题按原文取（单聊转发是「某人的聊天记录」），结构化报文没有就用通用名 */
    const title = String(el?.title || '').trim()
        || (String(rawText || '').match(FORWARD_TITLE_RE)?.[1] || '群聊的聊天记录');
    const summary = items.length
        ? String(items[0]?.content ?? items[0]?.author?.name ?? '').slice(0, 40)
        : String(el?.content ?? '').slice(0, 40);
    /** 每个子消息渲染成一行，图片直接显示 */
    const body = items.map((c, i) => {
        const who = c?.author?.card || c?.author?.name || c?.author?.nickname || '';
        const text = String(c?.content ?? '');
        const imgs = (Array.isArray(c?.attachments) ? c.attachments : [])
            .filter((a) => String(a?.type || a?.contentType || '').startsWith('image') && a?.url)
            .slice(0, 4);
        /** 嵌套转发：展开状态跟外层共用 key 前缀，序号在子层内各自从 0 起 */
        const nested = c?.type === 'chatRecord' ? chatForwardHtml(c, '', openKey ? `${openKey}.${i}` : '') : '';
        return `<div class="chat-forward-item">
      ${who ? `<div class="chat-forward-who">${escapeHtml(who)}</div>` : ''}
      ${text ? `<div class="chat-forward-text">${escapeHtml(text)}</div>` : ''}
      ${imgs.map((a) => `<img class="chat-forward-img" src="${escapeHtml(a.url)}" data-preview="${escapeHtml(a.url)}" data-qq-url="${escapeHtml(a.url)}" alt="图片" loading="lazy" title="点击查看大图">`).join('')}
      ${nested}
    </div>`;
    }).join('');
    return `<details class="chat-forward"${openKey ? ` data-fwd="${escapeHtml(openKey)}"` : ''}${openKey && chat.forwardOpen.has(openKey) ? ' open' : ''}>
    <summary><span class="chat-forward-title">${escapeHtml(title)}</span>
      <span class="chat-forward-sum">${escapeHtml(summary || '查看转发内容')}</span>
      <span class="chat-forward-count">${items.length} 条消息</span>
    </summary>
    <div class="chat-forward-body">${body || '<div class="empty">无可读内容</div>'}</div>
  </details>`;
}
/**
 * @高亮：只把**真实 at**（后端用 \u0001...\u0002 标记）染成蓝色。
 * 正文里手打的 @（#绑定uid、邮箱等）一律不动——以前用正则猜，非真实 @ 被误加粗。
 */
export function chatHighlightAt(text) {
    /** 先保护真实 at 标记，换成占位符，避免被后面的通用正则二次处理 */
    const real = [];
    let out = escapeHtml(String(text ?? '')).replace(/\u0001([\s\S]{1,40}?)\u0002/g, (_, who) => {
        real.push(`<span class="chat-at">@${who}</span>`);
        return `\u0000${real.length - 1}\u0000`;
    });
    /**
     * 别人的 at 消息账本没存原始标签（contentRaw 空），只能靠保守特征补染：
     * 行首/空格/标签后的 @ + 中文或字母数字，排除 a@b.com 邮箱和 URL 里的 @。
     */
    out = out.replace(/(^|[\s>])@([\u4e00-\u9fa5A-Za-z0-9_]{1,20})(?=[\s\u3000，。！？、）」]|$)/g, (_, pre, who) => `${pre}<span class="chat-at">@${who}</span>`);
    /** 还原真实 at 占位符 */
    return out.replace(/\u0000(\d+)\u0000/g, (_, i) => real[Number(i)] ?? '');
}
/**
 * Ark 卡片渲染。
 *
 * 两种形状都得认：
 *
 *   · **出站 / 官方元素**：`{ template_id, kv: [{key, value, obj}] }`；
 *   · **入站**（`parseArk()` → `safeArk()`）：扁平字段
 *     `{ type, name, prompt, title, desc, url, fields }`，**没有 kv**。
 *
 * 以前只认第一种，于是群里每张卡片（小黑盒 / B 站 / 小程序分享）都渲染成
 * 「Ark 卡片 · 模板 0」加一句「（无内容）」——2026-12-03 主人截图报的就是这个。
 */
export function chatArkHtml(ark) {
    if (!ark || typeof ark !== 'object')
        return '';
    const tpl = Number(ark.template_id) || 0;
    const kv = Array.isArray(ark.kv) ? ark.kv : [];
    /** 只放行 http(s)，挡 `javascript:` 等点击型 XSS */
    const safeUrl = (u) => {
        try {
            const x = new URL(String(u || ''));
            return x.protocol === 'https:' || x.protocol === 'http:' ? x.href : '';
        }
        catch {
            return '';
        }
    };
    /** 入站：扁平字段，按 QQ 那张分享卡片的样子排（标题 / 描述 / 缩略图 / 来源） */
    if (!kv.length) {
        const f = ark.fields && typeof ark.fields === 'object' ? ark.fields : {};
        const title = String(ark.title || f.title || '').trim();
        const desc = String(ark.desc || f.desc || '').trim();
        const tag = String(f.tag || '').trim();
        const url = safeUrl(ark.url || f.jump_url);
        /** 缩略图：官方 news 模板放在 `preview`，各家的叫法不统一，能认的都认 */
        const pic = safeUrl(f.preview || f.pic || f.pic_url || f.image || '');
        const PIC_KEYS = ['preview', 'pic', 'pic_url', 'image'];
        /** fields 里其它可读字段也排出来，别让信息白白丢掉 */
        const extra = Object.entries(f)
            .filter(([k, v]) => !['title', 'desc', 'tag', 'jump_url', ...PIC_KEYS].includes(k) && typeof v === 'string' && v.trim())
            .map(([k, v]) => `<div class="chat-ark-row"><span class="chat-ark-k">${escapeHtml(k)}</span><span class="chat-ark-v">${escapeHtml(v)}</span></div>`)
            .join('');
        const body = [
            title ? `<div class="chat-card-t">${escapeHtml(title)}</div>` : '',
            desc ? `<div class="chat-card-d">${escapeHtml(desc)}</div>` : '',
            extra,
            tag ? `<div class="chat-card-src">${escapeHtml(tag)}</div>` : '',
        ].join('');
        if (!body)
            return '';
        /**
         * 对齐 QQ：**整张卡片就是链接**（点哪儿都能跳），不再在下面挂一行裸 URL
         * ——那行长链接比卡片本身还抢眼，而且 QQ 那边从来不显示。
         * `name`（「图文H5」这类内部类型名）也不显示，只留 tag 当来源。
         */
        const thumb = pic
            ? `<img class="chat-card-pic" src="${escapeHtml(pic)}" alt="" loading="lazy" referrerpolicy="no-referrer">`
            : '';
        const cls = 'chat-ark-card chat-card';
        const inner = `<div class="chat-card-row">${thumb}<div class="chat-card-body">${body}</div></div>`;
        return url
            ? `<a class="${cls} chat-card-link" href="${escapeHtml(url)}" target="_blank" rel="noopener noreferrer" title="${escapeHtml(url)}">${inner}</a>`
            : `<div class="${cls}">${inner}</div>`;
    }
    const rows = kv.filter((k) => k?.value || k?.obj).map((k) => {
        let val = escapeHtml(String(k.value ?? ''));
        if (Array.isArray(k?.obj) && k.obj.length) {
            val = k.obj.map((o) => {
                const items = Array.isArray(o?.obj_kv) ? o.obj_kv : [];
                const desc = items.find((x) => x?.key === 'desc')?.value || '';
                const link = items.find((x) => x?.key === 'link')?.value || '';
                const href = safeUrl(link);
                const linkHtml = href
                    ? ` <a href="${escapeHtml(href)}" target="_blank" rel="noopener noreferrer">链接</a>`
                    : '';
                return `<div class="chat-ark-list-item">${escapeHtml(String(desc))}${linkHtml}</div>`;
            }).join('');
        }
        return `<div class="chat-ark-row"><span class="chat-ark-k">${escapeHtml(String(k.key || ''))}</span><span class="chat-ark-v">${val}</span></div>`;
    }).join('');
    return `<div class="chat-ark-card"><div class="chat-ark-title">Ark 卡片 · 模板 ${tpl}</div>${rows || '<div class="empty">（无内容）</div>'}</div>`;
}
/**
 * 图文卡片（`msg_type=8`）在气泡里的样子。
 *
 * 入站是 `elements[].card`，出站乐观气泡是 `m.tuwenCard`（**不是 `m.card`**——
 * 那个字段是账本里的群名片，拿来判断会把每条消息都画成一张空卡片）。
 */
export function chatCardHtml(card) {
    /** 账本里 `card` 可能是群名片字符串，类型不对就当没有 */
    if (!card || typeof card !== 'object')
        return '';
    const c = card?.content && typeof card.content === 'object' ? card.content : card;
    if (!c || typeof c !== 'object')
        return '';
    const title = String(c.title || '').trim();
    const desc = String(c.description || '').trim();
    const pic = String(c.pic_url || c.picUrl || '').trim();
    const url = String(c.url || '').trim();
    /** 只放行 http(s)：挡 `javascript:` / `data:` 这类点击型 XSS */
    const safeUrl = (u) => {
        try {
            const x = new URL(u);
            return x.protocol === 'https:' || x.protocol === 'http:' ? x.href : '';
        }
        catch {
            return '';
        }
    };
    const picSafe = safeUrl(pic);
    const urlSafe = safeUrl(url);
    const thumb = picSafe
        ? `<img class="chat-card-pic" src="${escapeHtml(picSafe)}" alt="" loading="lazy" referrerpolicy="no-referrer">`
        : '';
    const body = [
        title ? `<div class="chat-card-t">${escapeHtml(title)}</div>` : '',
        desc ? `<div class="chat-card-d">${escapeHtml(desc)}</div>` : '',
        urlSafe ? `<a class="chat-card-u" href="${escapeHtml(urlSafe)}" target="_blank" rel="noopener noreferrer">${escapeHtml(urlSafe)}</a>` : '',
    ].join('');
    return `<div class="chat-ark-card chat-card"><div class="chat-ark-title">图文卡片</div><div class="chat-card-row">${thumb}<div class="chat-card-body">${body || '<div class="empty">（无内容）</div>'}</div></div></div>`;
}
export function chatBubbleHtml(m) {
    const self = m?.self === true;
    /**
     * 群里显示**群昵称**（card / userName），下面小字补**QQ 全局昵称**（nickname）。
     * 两个一样就只留一行，不然每条消息都重复一遍。
     */
    const groupNick = String(m?.card || m?.userName || '').trim();
    const globalNick = String(m?.nickname || '').trim();
    const name = groupNick || globalNick || m?.userId || '?';
    const nick = globalNick && globalNick !== name ? globalNick : '';
    const recalled = chatIsRecalled(m);
    const parts = [];
    if (m?.refMsgId || m?.quoted) {
        parts.push(`<div class="chat-quote-ref" data-ref="${escapeHtml(String(m.refMsgId || ''))}" title="点击定位被引用的消息">↳ ${escapeHtml(String(m.quoted || m.refMsgId).slice(0, 80))}</div>`);
    }
    /** 撤回：压暗 + 删除线 + 标记（对齐锅巴），状态随账本持久化 */
    if (recalled)
        parts.push('<div class="chat-recalled-mark">已撤回</div>');
    /**
     * 乐观气泡（刚发出、历史还没拉回来）：卡片内容由 `chatSend` 直接塞在
     * `m.tuwenCard` 上。拉回历史后这个字段不存在，改走 `elements`。
     *
     * **不能用 `m.card`**：那是账本的群名片字段（`authorCard`），
     * 拿它判断会把每条带群名片的消息都渲染成一张空卡片。
     */
    /**
     * 卡片画出来之后，正文里官方给的 `[卡片消息] 图文H5\n摘要: …` 描述就是
     * 重复信息（同一份 title/desc 再来一遍）。`cardDrawn` 用来把它剥掉。
     */
    let cardDrawn = false;
    if (m?.tuwenCard) {
        const h = chatCardHtml(m.tuwenCard);
        if (h) {
            parts.push(h);
            cardDrawn = true;
        }
    }
    if (m?.ark) {
        const h = chatArkHtml(m.ark);
        if (h) {
            parts.push(h);
            cardDrawn = true;
        }
    }
    let text = String(m?.content || '');
    if (cardDrawn && /^\[卡片消息\]/.test(text))
        text = '';
    const raw = String(m?.contentRaw || '');
    const els0 = Array.isArray(m?.elements) ? m.elements : [];
    const hasStructuredForward = els0.some((e) => e?.type === 'chatRecord');
    /**
     * 没有结构化 elements 的转发只能靠标题认：`[群聊的聊天记录]` /
     * `[张三的聊天记录]` / `[A和B的聊天记录]` 都算。只认「群聊」会让单聊转发
     * 整条退化成一坨纯文本（`=== 消息 1 ===` 直接露在气泡里）。
     */
    const forwardText = hasStructuredForward
        ? ''
        : (chatIsForwardText(raw) ? raw : (chatIsForwardText(text) ? text : ''));
    /**
     * 账本把图片/表情也转成了占位文字（`[图片]`、`【表情: 惊讶】`），
     * 前端又渲染了 media 图片 → 同一张图显示两遍。剥掉占位符，剩下的正文才显示。
     */
    /**
     * 只有确实有 media 可渲染时才剥占位符——QQ 内置表情（如「【表情: 惊讶】」）
     * 没有 media，剥完就什么都不剩，会误显示成「（无文字内容）」。
     */
    let media = Array.isArray(m?.media) ? m.media : [];
    /**
     * 单张图片的 HTML（下面「按占位符位置插入」和「末尾兜底」两处共用）。
     */
    /**
     * 按账本宽高预留比例：图片加载前就先占好高度，加载完不会把下面的内容顶下去。
     * 「最底下滚动抽搐」很大一部分就是懒加载图高度突变造成的。
     *
     * 关键：输出的是**缩放后的显示尺寸**，不是原始尺寸。
     * 原始尺寸 + `max-height` 只会截高度、不缩宽度 → 竖图被压成方的。
     * 这三个上限要和 style.css 里 `.chat-bubble img` / `.is-long` 保持一致。
     */
    const CHAT_IMG_MAX_W = 340;
    const CHAT_IMG_MAX_H = 340;
    const CHAT_IMG_LONG_H = 440;
    const imgDimAttr = (w, h, maxH) => {
        if (!(w > 0 && h > 0))
            return '';
        const scale = Math.min(1, CHAT_IMG_MAX_W / w, (maxH || CHAT_IMG_MAX_H) / h);
        return ` width="${Math.round(w * scale)}" height="${Math.round(h * scale)}"`;
    };
    const imgHtmlOf = (a) => {
        const kind = String(a?.t || a?.type || a?.contentType || a?.mime || '').toLowerCase();
        const url = String(a?.url || '');
        if (!(kind.startsWith('image') || kind === 'image') || !url)
            return '';
        /**
         * 账本 media 的宽高字段是 w/h（不是 width/height），以前读错永远是 0，
         * 导致长图裁剪和表情包判断全部失效。
         * 表情包没有 subType 字段，用小尺寸（≤120 见方）兜底识别。
         */
        const w = Number(a?.w ?? a?.width) || 0, h = Number(a?.h ?? a?.height) || 0;
        const isSticker = Number(a?.subType ?? a?.sub_type) === 1 || (w > 0 && h > 0 && w <= 120 && h <= 120);
        /** 长图：高度超过宽度 2.6 倍就裁剪 + 点击查看完整提示 */
        const isLong = !isSticker && w > 0 && h > w * 2.6;
        return `<span class="chat-img-wrap is-loading${isLong ? ' is-long' : ''}${isSticker ? ' is-sticker' : ''}">` +
            `<img class="chat-media-img"${imgDimAttr(w, h, isLong ? CHAT_IMG_LONG_H : CHAT_IMG_MAX_H)} src="${escapeHtml(url)}" data-qq-url="${escapeHtml(url)}" data-preview="${escapeHtml(url)}" alt="图片" loading="lazy" title="点击查看大图">` +
            (isLong ? '<span class="chat-img-more">长图 · 点击查看完整</span>' : '') + '</span>';
    };
    /**
     * 按占位符原始位置排正文和图片（对齐 QQ）：
     *   `111【表情: 惊讶】222` → 111 / 图片 / 222，
     * 而不是把占位符剥掉合并成 `111222` 再把图片挪到末尾。
     *
     * 占位符本身就是渲染锚点，跟有没有 media 无关：有图就填图；没图
     * （当时没存档 / 直链过期）就回退成「未留存」块或内置小黄脸，
     * 别只留一个干巴巴的 `[图片]` 字样。
     */
    const PH = /\[图片(?::[^\]]*)?\]|【表情:[^】]*】/g;
    const placeholders = text.match(PH) || [];
    /**
     * 只有「图片类」media 才参与占位符填充——视频/语音/文件混在同条消息里时，
     * 不能被占位符吃掉（它们由下面的主循环按自己的类型渲染）。
     */
    const isImageMedia = (a) => {
        const k = String(a?.t || a?.type || a?.contentType || a?.mime || '').toLowerCase();
        return (k.startsWith('image') || k === 'image') && Boolean(String(a?.url || ''));
    };
    const imageItems = media.filter(isImageMedia);
    if (placeholders.length) {
        const imgs = imageItems.slice();
        /** 已经填进占位符的图片，主循环要跳过（但视频/语音/文件照常渲染） */
        const used = new Set();
        let cursor = 0;
        PH.lastIndex = 0;
        let m2;
        /**
         * 行内流：文字和表情回退必须落在**同一个** block 里。
         *
         * `.chat-bubble > .chat-text` 是 `display:block`。以前每个 `【表情: x】`
         * 各自包一层 chat-text，于是 `私发就好了【表情】【表情】` 被拆成三行，
         * 两个表情竖着排（QQ 里是横排）。现在攒进一个 flow，遇到图片才断开。
         */
        let flow = [];
        const flushFlow = () => {
            if (!flow.length)
                return;
            const html = flow.join('');
            flow = [];
            parts.push(`<span class="chat-text${recalled ? ' is-recalled' : ''}">${html}</span>`);
        };
        const pushFlow = (chunk) => {
            if (forwardText)
                return;
            const t = String(chunk || '').trim();
            if (t)
                flow.push(chatRenderInlineFaces(chatHighlightAt(t)));
        };
        while ((m2 = PH.exec(text)) !== null) {
            pushFlow(text.slice(cursor, m2.index));
            /** 图比占位符少时，后面的占位符不能凭空消失：
             *  `【表情: 名字】` 回退成内置小黄脸图，`[图片]` 回退成「未留存」占位块 */
            const a = imgs.shift();
            const html = a ? imgHtmlOf(a) : '';
            if (html) {
                flushFlow();
                parts.push(html);
                used.add(a);
            }
            else if (/^【表情/.test(m2[0])) {
                /** 名字在表里就染成小黄脸；不在表里时原样保留文字，不能吞掉 */
                flow.push(chatRenderInlineFaces(escapeHtml(m2[0])));
            }
            else if (/^\[图片/.test(m2[0])) {
                flushFlow();
                parts.push('<span class="chat-img-wrap is-lost" title="这张图发送时没有存档，原始链接也已过期"></span>');
            }
            cursor = m2.index + m2[0].length;
        }
        pushFlow(text.slice(cursor));
        flushFlow();
        /** 多出来的图片跟在文字后面 */
        for (const a of imgs) {
            const html = imgHtmlOf(a);
            if (html) {
                parts.push(html);
                used.add(a);
            }
        }
        /** 只跳过已渲染的图片；视频/语音/文件仍由主循环处理（不改原数组） */
        media = media.filter((a) => !used.has(a));
    }
    else if (!forwardText && text) {
        /** 没有占位符的纯文字：`【表情: 名字】` 之类由 chatRenderInlineFaces 兜底 */
        parts.push(`<span class="chat-text${recalled ? ' is-recalled' : ''}">${chatRenderInlineFaces(chatHighlightAt(text))}</span>`);
    }
    /** 各类消息段：图片放大 / 视频 / 语音 / 文件（按占位符渲染过的图片已从 media 移除） */
    for (const a of media) {
        const kind = String(a?.t || a?.type || a?.contentType || a?.mime || '').toLowerCase();
        const url = String(a?.url || '');
        const fname = String(a?.filename || a?.file || '');
        const size = Number(a?.size) || 0;
        const sizeText = size ? ` · ${size >= 1048576 ? `${(size / 1048576).toFixed(1)}MB` : `${Math.round(size / 1024)}KB`}` : '';
        if (kind.startsWith('image') || kind === 'image') {
            if (url) {
                /**
                 * 账本 media 的宽高字段是 w/h（不是 width/height），以前读错永远是 0，
                 * 导致长图裁剪和表情包判断全部失效。
                 * 表情包没有 subType 字段，用小尺寸（≤120 见方）兜底识别。
                 */
                const w = Number(a?.w ?? a?.width) || 0, h = Number(a?.h ?? a?.height) || 0;
                const isSticker = Number(a?.subType ?? a?.sub_type) === 1 || (w > 0 && h > 0 && w <= 120 && h <= 120);
                /** 长图：高度超过宽度 2.6 倍就裁剪 + 点击查看完整提示 */
                const isLong = !isSticker && w > 0 && h > w * 2.6;
                parts.push(`<span class="chat-img-wrap is-loading${isLong ? ' is-long' : ''}${isSticker ? ' is-sticker' : ''}">` +
                    `<img class="chat-media-img"${imgDimAttr(w, h, isLong ? CHAT_IMG_LONG_H : CHAT_IMG_MAX_H)} src="${escapeHtml(url)}" data-qq-url="${escapeHtml(url)}" data-preview="${escapeHtml(url)}" alt="图片" loading="lazy" title="点击查看大图">` +
                    (isLong ? '<span class="chat-img-more">长图 · 点击查看完整</span>' : '') + '</span>');
            }
        }
        else if (kind.startsWith('video') || kind === 'video') {
            parts.push(url ? `<video class="chat-video" src="${escapeHtml(url)}" controls preload="metadata"></video>` : `<span class="chat-file">[视频] ${escapeHtml(fname)}</span>`);
        }
        else if (kind.startsWith('audio') || kind === 'audio' || a?.wavUrl) {
            const src = String(a?.wavUrl || url || '');
            const asr = String(a?.asrText || '');
            parts.push(src ? `<div class="chat-audio"><audio controls preload="metadata" src="${escapeHtml(src)}"></audio>${asr ? `<div class="chat-asr">${escapeHtml(asr)}</div>` : ''}</div>` : `<span class="chat-file">[语音]</span>`);
        }
        else if (url || fname) {
            parts.push(`<div class="chat-file"><span class="chat-file-ico">文</span><a href="${escapeHtml(url || '#')}" target="_blank" rel="noopener" download>${escapeHtml(fname || '文件')}</a>${sizeText}</div>`);
        }
    }
    let hasForward = false;
    /**
     * 转发卡片的展开状态要跨重绘保留：key = `消息 key:第几个转发`。
     * 一条消息里可能有多个转发（正文夹着好几个 chatRecord），所以带序号。
     */
    const fwdKey = chatMsgKey(m);
    let fwdIdx = 0;
    for (const e of els0) {
        if (e?.type === 'chatRecord') {
            hasForward = true;
            parts.push(chatForwardHtml(e, '', `${fwdKey}:${fwdIdx++}`));
        }
        /** Ark 卡片：elements 里带 ark 字段 */
        if (e?.ark)
            parts.push(chatArkHtml(e.ark));
        /** 图文卡片（msg_type=8）：elements 里带 card 字段 */
        if (e?.card)
            parts.push(chatCardHtml(e.card));
    }
    if (forwardText)
        parts.push(chatForwardHtml(null, forwardText, `${fwdKey}:${fwdIdx++}`));
    if (!parts.length)
        parts.push('<span class="chat-text">（无文字内容）</span>');
    const initial = escapeHtml(String(name).slice(0, 1));
    const uid = escapeHtml(m?.userId || '');
    const avatar = m?.avatar
        ? `<img class="chat-avatar" src="${escapeHtml(m.avatar)}" alt="" data-user="${uid}" data-initial="${initial}">`
        : `<button type="button" class="chat-avatar" data-user="${uid}">${initial}</button>`;
    /** 跨天日期分隔（对齐锅巴 dateFlags）：和上一条不是同一天就插一条日期 */
    let dayMark = '';
    /**
     * 连续消息分组（对齐 Rocket.Chat isMessageSequential）：
     * 同一个人、5 分钟内、不跨天 → 后续消息隐藏头像和昵称，只留气泡，
     * 避免一个人连发几条时头像重复刷屏。
     */
    let seq = false;
    if (m?.at) {
        const idx = chat.msgs.indexOf(m);
        const prev = idx > 0 ? chat.msgs[idx - 1] : null;
        const d = new Date(Number(m.at));
        const sameDay = prev?.at && new Date(Number(prev.at)).toDateString() === d.toDateString();
        if (!sameDay)
            dayMark = `<div class="chat-day-mark">${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}</div>`;
        /** 撤回/系统消息不参与合并，避免把不同性质的消息拼成一组 */
        seq = Boolean(prev
            && sameDay
            && !recalled && !chatIsRecalled(prev)
            && Boolean(prev.self) === Boolean(self)
            && String(prev.userId || '') === String(m.userId || '')
            && Number(m.at) - Number(prev.at) < 5 * 60 * 1000);
    }
    return `${dayMark}<div class="chat-msg${self ? ' self' : ''}${recalled ? ' recalled' : ''}${seq ? ' seq' : ''}" data-key="${escapeHtml(chatMsgKey(m))}">
    ${avatar}
    <div class="chat-bubble-wrap">
      <div class="chat-sender">${escapeHtml(name)}${nick && nick !== name ? `<span class="chat-sender-nick">${escapeHtml(nick)}</span>` : ''}</div>
      <div class="chat-bubble${m?.pending ? ' is-pending' : ''}${m?.failed ? ' is-failed' : ''}" data-msg="${escapeHtml(chatMsgKey(m))}">${parts.join('')}</div>
      <div class="chat-msg-time">${chatMsgTimeText(m?.at)}${m?.pending ? ' · <span class="chat-send-state">发送中…</span>' : ''}${m?.failed ? ` · <span class="chat-send-state is-err">发送失败 <button type="button" class="btn small" data-retry="${escapeHtml(String(m.clientId || ''))}">重试</button></span>` : ''}</div>
    </div>
  </div>`;
}
/**
 * 转发消息里的图片是 QQ 直链（rkey 会过期 + 防盗链），浏览器直接加载会破图。
 * 按需把它们缓存到本地账本媒体目录，成功就换成代理 URL（长期有效）。
 * 只在聊天页看图时触发，不做无差别全量存。
 */
/** 已缓存的直链集合（内存级，DOM 重建也不丢）——避免每次重绘重复 POST */
export const chatCachedUrls = new Set();
export async function chatCacheForwardImages() {
    const imgs = [...document.querySelectorAll('#chatMsgs img[data-qq-url]')];
    for (const img of imgs) {
        const url = img.dataset.qqUrl || '';
        /** 只缓存 QQ 官方图片域；不用正则，避免转义地狱 */
        if (!url.startsWith('https://multimedia.nt.qq.com.cn/'))
            continue;
        if (chatCachedUrls.has(url))
            continue;
        chatCachedUrls.add(url);
        try {
            const r = await api('/api/ledger/media/cache', {
                method: 'POST',
                body: JSON.stringify({ url, bot: state.CURRENT_BOT }),
            });
            if (r?.ok && r?.url)
                img.src = r.url;
        }
        catch { /* 缓存失败就保留原直链 */ }
    }
}
/**
 * 虚拟滚动：DOM 只渲染最近 VWIN 条，更早的用顶部 spacer 撑高。
 * 滚到顶时把窗口往前推一屏（vstart -= VWIN），并补偿 scrollTop。
 * 消息不多时（<= VWIN*2）不启用，行为与以前一致。
 */
export const CHAT_VWIN = 80;
/**
 * 重绘前抓「视口顶部第一条消息」当锚点。
 * 全量重绘（innerHTML 换掉）后 scrollTop 失去参照，图片高度一变就整体上跳/下跳，
 * 表现就是「在最底下滚动时抽搐」。按锚点还原偏移才是稳的。
 */
export function chatCaptureAnchor(box) {
    if (!box)
        return null;
    const boxTop = box.getBoundingClientRect().top;
    for (const el of box.querySelectorAll('.chat-msg')) {
        const r = el.getBoundingClientRect();
        if (r.bottom > boxTop + 1)
            return { key: el.dataset.key || '', offset: r.top - boxTop };
    }
    return null;
}
/** 按锚点把滚动位置还原（元素已被移出窗口时不动，交给 follow 逻辑） */
export function chatRestoreAnchor(box, anchor) {
    if (!box || !anchor || !anchor.key)
        return;
    const el = box.querySelector(`.chat-msg[data-key="${CSS.escape(anchor.key)}"]`);
    if (!el)
        return;
    const delta = el.getBoundingClientRect().top - box.getBoundingClientRect().top - anchor.offset;
    if (Math.abs(delta) > 0.5)
        box.scrollTop += delta;
}
/** 滚到最新（进入会话 / 点「新消息」按钮）：关掉虚拟窗口，跟随最新 */
export function chatScrollToLatest() {
    const box = $('#chatMsgs');
    if (!box)
        return;
    chat.follow = true;
    chat.vstart = null;
    chat.newCount = 0;
    box.scrollTop = box.scrollHeight;
    /**
     * 图片是懒加载的，这一刻的 scrollHeight 还不是最终高度。
     * 补两帧再贴一次，避免「滚到底了但还差一截」。
     */
    const pin = () => { if (chat.follow && box.isConnected)
        box.scrollTop = box.scrollHeight; };
    requestAnimationFrame(pin);
    setTimeout(pin, 120);
    chatPaintNewTip();
}
/** 新消息达到这个条数才浮 pill——太少就别打扰，直接看最新 */
export const CHAT_NEW_MIN = 10;
export const CHAT_SEEN_KEY = 'chatSeen';
/** 本会话最后一条**真 seq**（SSE 伪序号是负数，不能当分界线） */
export function chatLastRealSeq() {
    for (let i = chat.msgs.length - 1; i >= 0; i -= 1) {
        const n = Number(chat.msgs[i]?.seq) || 0;
        if (n > 0)
            return n;
    }
    return 0;
}
export function chatSaveSeen() {
    try {
        const obj = {};
        let n = 0;
        for (const [k, v] of chat.seen) {
            if (n >= 200)
                break; // 会话太多就截断，分界线只是便利功能
            obj[k] = v;
            n += 1;
        }
        localStorage.setItem(CHAT_SEEN_KEY, JSON.stringify(obj));
    }
    catch { /* 存不下不影响主流程 */ }
}
export function chatLoadSeen() {
    try {
        const raw = localStorage.getItem(CHAT_SEEN_KEY);
        const obj = raw ? JSON.parse(raw) : null;
        if (!obj || typeof obj !== 'object')
            return;
        for (const [k, v] of Object.entries(obj)) {
            const n = Number(v) || 0;
            if (n > 0)
                chat.seen.set(k, n);
        }
    }
    catch { /* 脏数据忽略 */ }
}
/**
 * 记下「现在的最新消息」当分界线（离开会话 / 切页签 / 页面隐藏时调用）。
 * 注意记的是最后一条消息，不是视口位置——用户要的是 QQ 那种「从哪开始是新消息」。
 */
export function chatMarkSeen() {
    if (!chat.current)
        return;
    const seq = chatLastRealSeq();
    if (!seq)
        return;
    chat.seen.set(chatSessionKey(chat.current), seq);
    chatSaveSeen();
}
/** 在当前已加载的消息里找分界线（不在本页时返回 over=true） */
export function chatFindSplit() {
    if (!chat.current)
        return null;
    const seen = Number(chat.seen.get(chatSessionKey(chat.current))) || 0;
    if (!seen)
        return null;
    const idx = chat.msgs.findIndex((m) => Number(m?.seq) === seen);
    if (idx >= 0) {
        return { key: chatMsgKey(chat.msgs[idx]), count: chat.msgs.length - 1 - idx, over: false };
    }
    const oldest = chat.msgs.reduce((min, m) => {
        const n = Number(m?.seq) || 0;
        return n > 0 && (!min || n < min) ? n : min;
    }, 0);
    /** 分界线比本页最老的还老：说明这期间新消息超过一页 */
    if (oldest && seen < oldest)
        return { key: null, count: chat.msgs.length, over: true };
    return null;
}
/** 进入会话后算分界线，决定要不要浮 pill */
export function chatApplySeenSplit() {
    const f = chatFindSplit();
    chat.splitKey = f?.key || null;
    chat.splitOver = Boolean(f?.over);
    chat.newSince = f?.count || 0;
    chatPaintNewTip();
}
/**
 * 跳到分界线（QQ 那个「↑ N 条新消息」）。
 * 分界线超出一页时先往前翻，最多 3 页，避免一口气拉几千条。
 */
export async function chatJumpToSplit() {
    const box = $('#chatMsgs');
    if (!box)
        return;
    for (let i = 0; i < 3 && !chat.splitKey && chat.splitOver && chat.hasMore; i += 1) {
        const before = chat.msgs.length;
        await chatLoadHistory({ keepScroll: true });
        if (chat.msgs.length === before)
            break;
        const f = chatFindSplit();
        chat.splitKey = f?.key || null;
        chat.splitOver = Boolean(f?.over);
    }
    const key = chat.splitKey;
    if (!key) {
        toast('这期间新消息太多了，已停在最早加载的位置', 'warn');
        chat.newSince = 0;
        chatPaintNewTip();
        return;
    }
    const jump = () => {
        const el = box.querySelector(`.chat-msg[data-key="${CSS.escape(key)}"]`);
        if (!el)
            return false;
        chat.follow = false;
        box.scrollTop += el.getBoundingClientRect().top - box.getBoundingClientRect().top - 8;
        return true;
    };
    if (!jump()) {
        /** 不在当前虚拟窗口里：把窗口挪过去再跳 */
        const idx = chat.msgs.findIndex((m) => chatMsgKey(m) === key);
        if (idx < 0) {
            toast('这条分界线已经不在记录里了', 'warn');
            return;
        }
        chat.follow = false;
        chat.vstart = Math.max(0, Math.min(idx - 2, Math.max(0, chat.msgs.length - CHAT_VWIN)));
        chatPaintMsgs();
        await new Promise((r) => requestAnimationFrame(r));
        jump();
    }
    /** 跳过一次就消费掉分界线，别让 pill 一直挂着 */
    chat.newSince = 0;
    chat.splitKey = null;
    chat.splitOver = false;
    chatPaintNewTip();
}
export function chatPaintNewTip() {
    const tip = $('#chatNew');
    if (!tip)
        return;
    /**
     * 断点提示要**先判断**：进入会话本来就在底部，跳转方向是往上，
     * 不能被下面的「在底部就隐藏」吃掉——那正是它最该出现的时刻。
     * 这一支不需要读布局，滚动时最省。
     */
    const since = chat.newSince || 0;
    let act = '';
    let text = '';
    if (since >= CHAT_NEW_MIN && (chat.splitKey || chat.splitOver)) {
        act = 'split';
        text = `↑ ${since > 99 ? '99+' : since} 条新消息`;
    }
    else if (chat.newCount > 0) {
        const box = $('#chatMsgs');
        const atBottom = !box || box.scrollHeight - box.scrollTop - box.clientHeight < 60;
        if (!atBottom) {
            act = 'latest';
            text = `↓ ${chat.newCount > 99 ? '99+' : chat.newCount} 条新消息`;
        }
    }
    const fp = act ? `${act}|${text}` : '';
    if (fp === state.chatTipState)
        return; // 状态没变，什么都不做
    state.chatTipState = fp;
    if (!act) {
        tip.hidden = true;
        return;
    }
    tip.hidden = false;
    tip.dataset.act = act;
    tip.textContent = text;
}
export function chatPaintMsgs() {
    const box = $('#chatMsgs');
    if (!box)
        return;
    /**
     * 重绘会整体换掉 innerHTML，滚动位置必须靠锚点还原——
     * 否则图片一加载高度就变，视口跟着上下跳（用户看到的「抽搐」）。
     * painting 期间 scroll 监听不改虚拟窗口，避免自己触发自己。
     */
    const anchor = chat.follow ? null : chatCaptureAnchor(box);
    const wasAtBottom = chat.follow || box.scrollHeight - box.scrollTop - box.clientHeight < 60;
    chat.painting = true;
    chat.msgs = chatLinkRefIds(chatDedupe(chat.msgs));
    const total = chat.msgs.length;
    /** 小会话全渲染；大会话只渲染窗口 [start, end) */
    let start = 0, end = total;
    if (total > CHAT_VWIN * 2) {
        const maxStart = Math.max(0, total - CHAT_VWIN);
        /** vstart 为 null 表示跟随最新（默认停在一屏底部） */
        start = chat.vstart == null ? maxStart : Math.max(0, Math.min(chat.vstart, maxStart));
        end = Math.min(total, start + CHAT_VWIN);
    }
    /** 只记渲染结果，不覆盖 vstart 的 null 语义（null=跟随最新） */
    chat.renderStart = start;
    const visible = chat.msgs.slice(start, end);
    /** 上下占位高度按已测平均高度估算（无测量时 64px 兜底） */
    const avgH = Number(chat.avgH) || 64;
    const topH = start > 0 ? Math.round(start * avgH) : 0;
    const botH = end < total ? Math.round((total - end) * avgH) : 0;
    box.innerHTML =
        (chat.hasMore ? `<button type="button" class="btn small" id="chatMore" style="margin:0 auto 12px;display:block">↑ 加载更早的消息</button>` : '')
            + (topH ? `<div class="chat-vspacer" data-side="top" data-count="${start}" style="height:${topH}px"></div>` : '')
            + (visible.length ? visible.map(chatBubbleHtml).join('') : (total ? '' : '<div class="empty">这个会话还没有消息</div>'))
            + (botH ? `<div class="chat-vspacer" data-side="bottom" data-count="${total - end}" style="height:${botH}px"></div>` : '');
    /** 重绘完成：跟随最新就贴底，否则按锚点还原，最后解除 painting 锁 */
    if (wasAtBottom && chat.follow)
        box.scrollTop = box.scrollHeight;
    else
        chatRestoreAnchor(box, anchor);
    requestAnimationFrame(() => { chat.painting = false; });
    /** 后台标签页 rAF 会暂停：兜底解锁，否则 scroll 监听会被永久短路 */
    setTimeout(() => { chat.painting = false; }, 150);
    /** 记录平均高度供下次估算 spacer */
    requestAnimationFrame(() => {
        const els = box.querySelectorAll('.chat-msg');
        if (els.length) {
            let sum = 0;
            els.forEach((e) => { sum += e.getBoundingClientRect().height + 14; });
            chat.avgH = sum / els.length;
        }
    });
    /**
     * 图片的 load/error 状态统一由 #chatMsgs 上的捕获委托处理（见 chatBind），
     * 重绘不再逐张绑监听。这里只补一次「已经加载完但还没标状态」的——
     * 缓存命中时 load 可能早于委托生效。
     */
    box.querySelectorAll('.chat-img-wrap.is-loading').forEach((wrap) => {
        const img = wrap.querySelector('.chat-media-img');
        if (!img || !img.complete)
            return;
        wrap.classList.toggle('is-error', img.naturalWidth === 0);
        wrap.classList.remove('is-loading');
    });
    chatCacheForwardImages();
    /**
     * 右键 / 头像 / 重试按钮 / 「加载更早」的监听全部走 #chatMsgs 上的事件委托
     * （见 chatBind），重绘只换 innerHTML——以前每次重绘要绑几百个监听器，
     * 占掉一次重绘 11ms 里的 8ms。
     */
}
/** 发送失败的消息点「重试」：先摘掉失败那条，再按原 body 重发 */
export async function chatRetrySend(id) {
    const idx = chat.msgs.findIndex((x) => String(x.clientId || '') === id);
    if (idx < 0)
        return;
    const msg = chat.msgs[idx];
    const body = msg.retryBody;
    chat.msgs.splice(idx, 1);
    chatPaintMsgs();
    if (!body)
        return;
    try {
        const r = await api('/api/send', { method: 'POST', body: JSON.stringify(body) });
        if (r?.ok) {
            toast('已重发', 'ok');
            await chatLoadHistory({ reset: true });
        }
        else {
            msg.failed = true;
            msg.err = r?.error || '未知';
            chat.msgs.push(msg);
            chatPaintMsgs();
            toast(`重发失败：${msg.err}`, 'error');
        }
    }
    catch (e) {
        chat.msgs.push(msg);
        chatPaintMsgs();
        toast(`重发失败：${errText(e)}`, 'error');
    }
}
/** 右键菜单：面板内浮层（不用浏览器原生 prompt，那会被当成系统警告） */
export function chatCloseMenu() {
    const menu = $('#chatMenu');
    if (menu)
        menu.hidden = true;
}
export function chatContextMenu(ev, key) {
    const m = chat.msgs.find((x) => chatMsgKey(x) === key);
    if (!m)
        return;
    ev.preventDefault();
    const self = m?.self === true;
    /** 图片类选项只在真有图片时显示——以前无条件显示，纯文本也有「收藏图片」 */
    const hasImage = (Array.isArray(m?.media) ? m.media : []).some((x) => {
        const t = String(x?.t || x?.type || x?.contentType || x?.mime || '').toLowerCase();
        return t.startsWith('image') && !!x?.url;
    });
    const choices = [
        ['copy', '复制正文', ''],
        ...(hasImage ? [['copyImg', '复制图片', ''], ['fav', '收藏图片为表情', '']] : []),
        ['quote', '引用回复', ''],
        ['at', '@ TA', ''],
        ['repeat', '复读这条', ''],
        ['raw', '查看原始消息', ''],
    ];
    /**
     * 撤回：所有带官方 msgId 的消息都给入口——管理员可以撤他人的消息，
     * 权限交给后端判断，失败时后端会给「不是你发的/超过 2 分钟」等人话提示。
     */
    if (m?.msgId)
        choices.splice(2, 0, ['recall', '撤回', 'danger']);
    const menu = $('#chatMenu');
    if (!menu)
        return;
    menu.innerHTML = choices.map(([action, label, cls]) => `<button type="button" class="chat-menu-item ${cls}" data-action="${action}">${escapeHtml(label)}</button>`).join('');
    /**
     * 先显示再量真实尺寸定位——以前按 choices.length*38 估算，
     * 实际每项约 29px，菜单被往上顶，和鼠标点击位置有明显偏移。
     */
    menu.hidden = false;
    menu.style.left = '0px';
    menu.style.top = '0px';
    const mw = menu.offsetWidth || 170, mh = menu.offsetHeight || choices.length * 30;
    menu.style.left = `${Math.max(0, Math.min(ev.clientX, window.innerWidth - mw - 4))}px`;
    menu.style.top = `${Math.max(0, Math.min(ev.clientY, window.innerHeight - mh - 4))}px`;
    menu.querySelectorAll('.chat-menu-item').forEach((btn) => {
        btn.addEventListener('click', () => {
            chatCloseMenu();
            chatMenuAction(btn.dataset.action, m);
        });
    });
    setTimeout(() => document.addEventListener('click', chatCloseMenu, { once: true }), 0);
}
export async function chatMenuAction(action, m) {
    if (action === 'copy') {
        const text = String(m?.content || '');
        navigator.clipboard?.writeText(text).then(() => toast('已复制', 'ok'));
    }
    else if (action === 'quote') {
        /**
         * `self` 要记下来：引用自己的消息时，**引用关系照旧**（`message_reference`），
         * 但**不能拿它当被动回复的 `msg_id`**——官方被动回复要的是「用户发给机器人
         * 那条」的 id，机器人自己发出去的 id 传过去会被当成无效/走主动。
         * 具体取值见 `chatPassiveMsgId()`。
         */
        chat.quote = { msgId: m?.msgId || '', text: String(m?.content || '').slice(0, 60), self: m?.self === true };
        const q = $('#chatQuote');
        if (q) {
            q.hidden = false;
            q.innerHTML = `引用：${escapeHtml(chat.quote.text)} <button type="button" class="btn small" id="chatQuoteClear">取消</button>`;
            $('#chatQuoteClear')?.addEventListener('click', () => { chat.quote = null; q.hidden = true; });
        }
    }
    else if (action === 'raw') {
        const raw = {
            msgId: m?.msgId || '', msgIdx: m?.msgIdx || '', refMsgIdx: m?.refMsgIdx || '',
            refMsgId: m?.refMsgId || '', quoted: m?.quoted || '',
            content: m?.content || '', contentRaw: m?.contentRaw || '',
            elements: m?.elements || [], attachments: m?.attachments || [],
            source: m?.source || '', userId: m?.userId || '',
        };
        const dlg = $('#chatRawDlg');
        if (dlg) {
            $('#chatRawText').textContent = JSON.stringify(raw, null, 2);
            dlg.showModal?.();
        }
    }
    else if (action === 'recall') {
        chatRecall(m);
    }
    else if (action === 'fav') {
        chatFavoriteEmoji(m);
    }
    else if (action === 'at') {
        /**
         * 真 @：官方只有 markdown 支持 `<qqbot-at-user id="OPENID" />`（框架 markdown.at()）。
         * 我们账本里就是 openid（32 位），不用转 QQ 号——复用锅巴适配同一套结论。
         */
        const openid = String(m?.userId || '');
        if (!openid) {
            toast('这条消息没有可 @ 的用户 ID', 'error');
            return;
        }
        /**
         * 昵称兜底：本条 → 同一个人的其它消息 → openid 短码。
         * SSE 推来的消息 / 系统消息经常没带 card/nickname，
         * 以前直接掉到 openid，用户以为 @ 变成了一串 ID。
         */
        const label = String(m?.card || m?.nickname || m?.userName || chatNameOf(openid) || openid.slice(0, 8));
        if (!chat.atList.some((x) => x.openid === openid))
            chat.atList.push({ openid, name: label });
        /** 输入框里只放蓝色 @昵称，发送时 chatApplyAtTags() 才换官方标签 */
        const atLabel = `@${label}`;
        const root = $('#chatMd');
        /** 已经 @ 过同一个人就不重复插 */
        const already = root && [...root.querySelectorAll('.chat-at-inline')].some((x) => x.dataset.name === label);
        if (root && !already)
            chatRichInsertAt(label);
        chatSetMode('text');
        toast(`已 @ ${label}`, 'ok');
        root?.focus();
    }
    else if (action === 'repeat') {
        /**
         * 复读：直接把一样的内容发出去。
         * 原文带 at 标签时用 contentRaw（保留真实 @），否则用清洗后的正文。
         */
        const raw = String(m?.contentRaw || '');
        const text = raw.includes('qqbot-at-user') ? raw : String(m?.content || '');
        if (!text.trim()) {
            toast('这条消息没有可复读的正文', 'error');
            return;
        }
        await chatSendText(text);
    }
    else if (action === 'copyImg') {
        chatCopyImages(m);
    }
}
/**
 * 按文件头判真实图片格式，返回扩展名（不含点），判不出来返回空串。
 *
 * 剪贴板 / 拖拽拿到的 `File.type` 不可信：从网页复制一张 JPEG，浏览器
 * 常常照样报 `image/png`。照着它起文件名，后端按字节判出 image/jpeg 就会
 * 报「扩展名 .png 与实际格式 image/jpeg 不符」（官方 40035001），
 * 用户看到的是「粘贴图片失败」，其实只是名字写错了。扩展名一律按字节说话。
 */
export function sniffImageExt(bytes) {
    const b = bytes || [];
    if (b.length >= 8 && b[0] === 0x89 && b[1] === 0x50 && b[2] === 0x4e && b[3] === 0x47)
        return 'png';
    if (b.length >= 3 && b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff)
        return 'jpg';
    if (b.length >= 4 && b[0] === 0x47 && b[1] === 0x49 && b[2] === 0x46 && b[3] === 0x38)
        return 'gif';
    if (b.length >= 12 && b[0] === 0x52 && b[1] === 0x49 && b[2] === 0x46 && b[3] === 0x46
        && b[8] === 0x57 && b[9] === 0x45 && b[10] === 0x42 && b[11] === 0x50)
        return 'webp';
    return '';
}
/**
 * 把任意图片字节重编码成 PNG。
 *
 * 剪贴板只认 PNG。`new ClipboardItem({ 'image/gif': blob })` 会直接抛
 * "Type image/gif not supported on write"，webp / jpeg 在各浏览器上支持面也不齐。
 * 所以复制前一律解码再编码成 PNG —— 代价是动图只剩首帧，这一点在提示里说明。
 */
export async function blobToPng(blob) {
    const url = URL.createObjectURL(blob);
    try {
        const img = new Image();
        await new Promise((resolve, reject) => {
            img.onload = resolve;
            img.onerror = () => reject(new Error('图片解码失败'));
            img.src = url;
        });
        const w = img.naturalWidth || img.width;
        const h = img.naturalHeight || img.height;
        if (!w || !h)
            throw new Error('图片尺寸未知');
        const canvas = document.createElement('canvas');
        canvas.width = w;
        canvas.height = h;
        const ctx = canvas.getContext('2d');
        if (!ctx)
            throw new Error('画布不可用');
        // 透明底的 PNG / webp 直接画就行，不需要铺白底：剪贴板里的 PNG 支持 alpha
        ctx.drawImage(img, 0, 0);
        const out = await new Promise((res) => canvas.toBlob(res, 'image/png'));
        if (!out)
            throw new Error('PNG 编码失败');
        return out;
    }
    finally {
        URL.revokeObjectURL(url);
    }
}
/** 复制图片：优先走本地代理字节转 PNG 进剪贴板（对齐锅巴） */
export async function chatCopyImages(m) {
    const imgs = (Array.isArray(m?.media) ? m.media : [])
        .filter((x) => x?.url && String(x?.t || x?.type || '').startsWith('image')).slice(0, 9);
    if (!imgs.length) {
        toast('这条消息没有图片', 'error');
        return;
    }
    /**
     * 先判能力再抓图。原来是把 `new ClipboardItem(...)` 放在 try 里逐张试，
     * http 环境下 ClipboardItem 根本不存在，于是每张图都先下载一遍再被丢掉，
     * 最后才走「复制链接」的兜底——白下载一轮。
     */
    if (!(globalThis.ClipboardItem && navigator.clipboard?.write)) {
        try {
            await navigator.clipboard?.writeText(imgs.map((x) => x.url).join('\n'));
            toast('已复制图片链接（当前环境不支持复制图片字节）', 'ok');
        }
        catch (e) {
            toast(`复制失败：${errText(e)}`, 'error');
        }
        return;
    }
    try {
        let gifDown = false;
        let picked = null;
        /**
         * 剪贴板一次只放得下一张图。
         *
         * 原实现是 `clipboard.write([item1, item2, ...])`，Chromium 直接抛
         * "Support for multiple ClipboardItems is not implemented"——一条消息里
         * 有两张图就整条复制失败。改成按顺序试到第一张能解码的就停：既不炸，
         * 也不用把整条消息的图都下下来。
         */
        for (const x of imgs) {
            try {
                const blob = await fetch(x.url).then((r) => r.blob());
                const isGif = blob.type === 'image/gif';
                // PNG 原样用，其它格式（gif/webp/jpeg/未知类型）一律转 PNG
                const png = blob.type === 'image/png' ? blob : await blobToPng(blob);
                picked = new ClipboardItem({ 'image/png': png });
                gifDown = isGif;
                break;
            }
            catch { /* 这张坏了，试下一张 */ }
        }
        if (!picked) {
            toast('复制失败：图片解码不了', 'error');
            return;
        }
        await navigator.clipboard.write([picked]);
        const notes = [];
        if (imgs.length > 1)
            notes.push(`共 ${imgs.length} 张，剪贴板一次只能放一张`);
        if (gifDown)
            notes.push('GIF 只复制首帧');
        const head = imgs.length > 1 ? '已复制第 1 张' : '已复制图片';
        toast(notes.length ? `${head}（${notes.join('；')}）` : head, 'ok');
    }
    catch (e) {
        toast(`复制失败：${errText(e)}`, 'error');
    }
}
export async function chatRecall(m) {
    try {
        const r = await api('/api/ledger/recall', {
            method: 'POST',
            body: JSON.stringify({
                scene: chat.kind,
                target: chat.current?.chatId,
                messageId: m?.msgId,
            }),
        });
        if (r?.ok) {
            m.recalled = true;
            chatMarkRecalled(m.msgId);
            chatPaintMsgs();
            toast('已撤回', 'ok');
        }
        else {
            toast(`撤回失败：${r?.error || '未知原因'}`, 'error');
        }
    }
    catch (e) {
        toast(`撤回失败：${errText(e)}`, 'error');
    }
}
export async function chatFavoriteEmoji(m) {
    /** 账本 media 的字段是 `t`（不是 type），以前只认 type 导致永远「没有可收藏的图片」 */
    const first = (Array.isArray(m?.media) ? m.media : []).find((x) => x?.url && String(x?.t || x?.type || '').includes('image'));
    if (!first) {
        toast('这条消息没有可收藏的图片', 'error');
        return;
    }
    /**
     * 优先把 url 交给后端代拉（浏览器直连 QQ 直链会被 CORS/防盗链挡）；
     * 后端也拉不到（比如本地文件）再退回浏览器读成 dataURL。
     */
    const url = String(first.url || '');
    const post = (payload) => api('/api/ledger/emoji/favorite', {
        method: 'POST', body: JSON.stringify({ ...payload, fromMsgId: m?.msgId || '' }),
    });
    try {
        let r = null;
        /** 先让后端代拉 url（api() 非 2xx 会 throw，所以要单独接住） */
        try {
            r = await post({ url });
        }
        catch {
            r = null;
        }
        /** 后端拉不到再退回浏览器读 dataURL（本地代理图通常能成功） */
        if (!r?.ok) {
            const blob = await fetch(url).then((x) => { if (!x.ok)
                throw new Error(String(x.status)); return x.blob(); });
            const dataUrl = await new Promise((resolve) => {
                const fr = new FileReader();
                fr.onload = () => resolve(fr.result);
                fr.readAsDataURL(blob);
            });
            r = await post({ dataUrl });
        }
        if (r?.ok)
            toast('已收藏到表情面板', 'ok');
        else
            toast(`收藏失败：${r?.error || '未知原因'}`, 'error');
    }
    catch (e) {
        toast(`收藏失败：${errText(e)}`, 'error');
    }
}
export async function chatShowPerson(userId) {
    if (!userId)
        return;
    try {
        const d = await api(`/api/people/search?q=${encodeURIComponent(userId)}&limit=5`);
        const p = Array.isArray(d?.items) ? d.items[0] : null;
        if (!p) {
            toast('没找到这个人的档案', 'error');
            return;
        }
        const rows = [
            ['名称', p.name || p.nickname || p.card || '(未绑)'],
            ['QQ号', p.uin || '(未绑)'],
            ['群名片', p.card || '-'],
            ['QQ昵称', p.nickname || '-'],
            ['状态', p.bound ? '已绑定' : '未绑定'],
            ['来源', Array.isArray(p.sources) ? p.sources.join(' / ') : '-'],
        ];
        const body = $('#chatPersonBody');
        const dlg = $('#chatPersonDlg');
        if (body)
            body.innerHTML = `<dl>${rows.map(([k, v]) => `<dt>${escapeHtml(k)}</dt><dd>${escapeHtml(String(v))}</dd>`).join('')}</dl>`;
        dlg?.showModal?.();
    }
    catch (e) {
        toast(`查档案失败：${errText(e)}`, 'error');
    }
}
/**
 * Ark 模板：和锅巴同一套（官方模板占位符），空字段不发——
 * 官方对空 value 会直接报参数错误。模板 23 的 #LIST# 是 obj_kv 数组。
 *
 * 第 4 项 `'image'` 标记**图片类字段**。官方文档里 `#IMG#`（模板 24）的类型是
 * `string`，描述是「图片链接」——QQ 客户端会拿这个字符串自己去拉图，所以只能填
 * **公网可访问的 URL**。`qqbot-media://` 是服务端内部协议，客户端不认。
 *
 * ## 模板 37（大图卡片）为什么下线了
 *
 * 官方文档里它长这样：`app: com.tencent.imagetextbot`，`#METACOVER#` 是
 * 「大图，尺寸 975×540」。字段名我们都对得上、接口也返回成功，但**发出去
 * 对方客户端根本收不到**（自己这边看着像发出去了，对端什么都没有）。
 * 同一个机器人的 23 / 24 都正常，所以不是鉴权或报文格式的问题，
 * 最可能是这个 `app` 的渲染支持/准入还没铺开。
 *
 * 留在这里当记录：哪天官方修好了，把定义和 `#chatArkTpl` 的 option 一起加回来
 * 就行，图片字段的选图/粘贴链路（`chat.arkPick`）是通用的，不用改。
 */
export const ARK_TEMPLATES = {
    23: { name: '列表卡片', fields: [['#DESC#', '描述', '描述文本'], ['#PROMPT#', '提示', '提示文本']], list: true },
    24: { name: '图文卡片', fields: [
            ['#DESC#', '描述', '描述文本'], ['#PROMPT#', '提示', '提示文本'],
            ['#TITLE#', '标题', '标题'], ['#METADESC#', '详情', '详情描述'],
            ['#IMG#', '图片', 'https://图片链接（缩略图位，建议方形）', 'image'], ['#LINK#', '链接', 'https://跳转链接'],
            ['#SUBTITLE#', '来源', '来源 / 子标题'],
        ] },
    /**
     * 图文卡片（`msg_type=8`）——**不是 Ark 模板**，但和它们放同一个下拉里。
     *
     * 用户要发的都是「一张卡片」，分两个入口反而要记哪个在哪；而且它和 Ark
     * 是互斥的（`msg_type` 单值），同一个下拉天然保证不会同时发两种。
     *
     * 好处是**不需要 Ark 权限**（Ark 要「向平台运营申请」），群聊/单聊都支持。
     * 字段是官方那四个：`{title, description, url, pic_url}`。
     */
    tuwen: { name: '图文卡片', kind: 'card', fields: [
            ['title', '标题', '标题'],
            ['description', '描述', '描述文本'],
            ['url', '链接', 'https://跳转链接'],
            ['pic_url', '图片', 'https://图片链接', 'image'],
        ] },
};
chat.arkValues = {};
chat.mediaFiles = [];
/** 正在给哪个 Ark 字段选图（空 = 普通插正文模式）；表情面板据此分流 */
chat.arkPick = '';
/** 为 Ark 字段上传过的素材 id：发完就删，别占官方那 100 张配额 */
chat.arkUploaded = [];
/** 切模板时重绘字段（沿用已填的值） */
export function chatRenderArkFields() {
    /** 下拉的值可能是数字模板 id，也可能是 `tuwen`（图文卡片），统一按字符串取 */
    const raw = String($('#chatArkTpl')?.value || '23');
    const tpl = ARK_TEMPLATES[raw] || ARK_TEMPLATES[23];
    const box = $('#chatArkFields');
    if (!box)
        return;
    box.innerHTML = tpl.fields.map(([key, label, ph, kind]) => {
        const val = chat.arkValues[key] || '';
        /**
         * 图片字段：输入框 + 「选图」+ 缩略图。
         *
         * 仍然允许直接手填 URL（自己的图床 / 公网图），选图只是省掉「先上传到
         * 图床再复制链接」这一步：点选图 → 从收藏表情/素材库里挑，或者直接
         * Ctrl+V 粘贴，面板会传上素材库换一个公网地址回来。
         */
        if (kind === 'image') {
            return `<div class="chat-ark-field is-img" data-ark-row="${key}">
        <span class="chat-ark-key" title="${key}">${key}</span>
        <input data-ark-key="${key}" data-ark-image="1" placeholder="${escapeHtml(ph)}" value="${escapeHtml(val)}">
        <button type="button" class="btn small" data-ark-pick="${key}" title="从收藏表情 / 素材库选，或先点一下再 Ctrl+V 粘贴">选图</button>
        <img class="chat-ark-thumb" ${val ? `src="${escapeHtml(val)}"` : 'hidden'} alt="" loading="lazy">
      </div>`;
        }
        return `<div class="chat-ark-field"><span class="chat-ark-key" title="${key}">${key}</span><input data-ark-key="${key}" placeholder="${escapeHtml(ph)}" value="${escapeHtml(val)}"></div>`;
    }).join('') + (tpl.list
        ? `<div class="chat-ark-field is-block"><span class="chat-ark-key">#LIST#</span><textarea id="chatArkList" rows="2" placeholder="一行一条：描述|链接（链接可省），例如：官网|https://example.com">${escapeHtml(chat.arkValues['#LIST#'] || '')}</textarea></div>`
        : '');
    const paintThumb = (el) => {
        const row = el.closest('.chat-ark-field');
        const thumb = row?.querySelector('.chat-ark-thumb');
        if (!thumb)
            return;
        const v = String(el.value || '').trim();
        if (v) {
            thumb.src = v;
            thumb.hidden = false;
        }
        else {
            thumb.removeAttribute('src');
            thumb.hidden = true;
        }
    };
    box.querySelectorAll('[data-ark-key]').forEach((el) => {
        el.addEventListener('input', () => {
            chat.arkValues[el.dataset.arkKey] = el.value;
            paintThumb(el);
        });
        /** 粘贴图片：官方要公网地址，本地剪贴板里的图得先传上去换一个 */
        if (el.dataset.arkImage) {
            el.addEventListener('paste', (e) => {
                const item = [...(e.clipboardData?.items || [])].find((i) => String(i.type || '').startsWith('image/'));
                if (!item)
                    return;
                const file = item.getAsFile();
                if (!file)
                    return;
                e.preventDefault();
                chatArkUploadFile(el.dataset.arkKey, file);
            });
        }
    });
    box.querySelectorAll('[data-ark-pick]').forEach((el) => el.addEventListener('click', () => {
        chat.arkPick = el.dataset.arkPick;
        const panel = $('#chatEmojiPanel');
        if (!panel)
            return;
        /** 默认落到「收藏表情」：右键消息图就能收藏，是最好找的入口 */
        chat.emojiTab = 'saved';
        $$('.chat-emoji-tabs [data-emoji-tab]').forEach((b) => b.classList.toggle('active', b.dataset.emojiTab === 'saved'));
        chatPaintEmoji();
        panel.hidden = false;
    }));
    $('#chatArkList')?.addEventListener('input', (e) => { chat.arkValues['#LIST#'] = e.target.value; });
}
/**
 * 把一张本地/面板里的图传成**公网可访问**的地址，回填到 Ark 字段。
 *
 * 为什么必须转一道：官方把 `#IMG#` 定义成「图片链接」字符串，QQ 客户端
 * 拿到后自己去拉。收藏表情存在本地账本（`/api/ledger/emoji/…`）、剪贴板图
 * 根本没地址，两者客户端都访问不到。
 *
 * 走素材库上传换 `previewUrl`（QQ CDN 的预签名 https 地址）。它是**短时效**的，
 * 卡片发出去后客户端会立刻拉走并缓存，够用；要长期有效还是得填自己的图床。
 */
export async function chatArkFillImage(key, url, name = '') {
    try {
        const blob = await chatNodeBlob({ preview: url, src: url });
        const data = await blobToBase64(blob);
        const r = await api('/api/media-images/upload', {
            method: 'POST',
            body: JSON.stringify({ name: name || 'ark.png', data }),
        });
        const img = r?.image || {};
        if (!img.previewUrl)
            throw new Error('上传成功但没拿到可访问地址');
        chat.arkValues[key] = String(img.previewUrl);
        if (img.imageId)
            chat.arkUploaded.push(String(img.imageId));
        chatRenderArkFields();
        if (!chatArkSizeWarn(key, img))
            toast('已填入图片地址（QQ 素材库临时链接，约 7 天有效）', 'ok');
    }
    catch (e) {
        toast(`选图失败：${errText(e)}`, 'error');
    }
}
/**
 * 图片尺寸提示。
 *
 * 官方没规定模板 24 的 `#IMG#` 尺寸，但那个位置在客户端里是**缩略图**
 * （模板 app 名就叫 `smallpic`），太扁的图会被裁成一个小方块。
 *
 * @returns {boolean} 是否已经用尺寸警告顶掉了「成功」提示
 */
export function chatArkSizeWarn(key, img) {
    const w = Number(img?.width) || 0;
    const h = Number(img?.height) || 0;
    if (!w || !h)
        return false;
    if (key === '#IMG#') {
        /** 缩略图位是方的：比例差太多时客户端裁切，图上的人和字会被切掉 */
        if (Math.abs(w / h - 1) <= 0.35)
            return false;
        toast(`已填入，但这张是 ${w}×${h}；缩略图位是方的，太扁会被裁切`, 'error');
        return true;
    }
    return false;
}
/** 粘贴进来的 File 直接上传回填（不走 URL） */
export async function chatArkUploadFile(key, file) {
    try {
        const data = await new Promise((resolve, reject) => {
            const fr = new FileReader();
            fr.onload = () => resolve(String(fr.result).split(',')[1] || '');
            fr.onerror = () => reject(new Error('读取剪贴板图片失败'));
            fr.readAsDataURL(file);
        });
        if (!data)
            throw new Error('剪贴板里没有可用的图片');
        const r = await api('/api/media-images/upload', {
            method: 'POST',
            body: JSON.stringify({ name: file.name || 'paste.png', data }),
        });
        const img = r?.image || {};
        if (!img.previewUrl)
            throw new Error('上传成功但没拿到可访问地址');
        chat.arkValues[key] = String(img.previewUrl);
        if (img.imageId)
            chat.arkUploaded.push(String(img.imageId));
        chatRenderArkFields();
        if (!chatArkSizeWarn(key, img))
            toast('已粘贴并填入图片地址', 'ok');
    }
    catch (e) {
        toast(`粘贴失败：${errText(e)}`, 'error');
    }
}
/** 构造卡片 payload：Ark 模板只发非空字段（模板 23 的 #LIST# 用官方 obj_kv），图文卡片给扁平四字段 */
export function chatBuildArk() {
    /**
     * `template_id` 必须和**实际用的字段表**一致。
     *
     * 以前是 `tplId` 直接取下拉的值、`tpl` 另做 fallback：浏览器缓存了旧 HTML
     * （下拉里还有已下线的 37）时会发出 `template_id: 37` 配模板 23 的字段，
     * 官方按 37 解析一堆对不上的 kv，卡片直接不出来。
     */
    const raw = String($('#chatArkTpl')?.value || '23');
    const key = ARK_TEMPLATES[raw] ? raw : '23';
    const tpl = ARK_TEMPLATES[key];
    /**
     * 图文卡片（msg_type=8）：官方要的是
     * `{type:'tuwen', content:{title, description, url, pic_url}}`。
     * 这里给扁平四字段，`buildSendPayload()` 会包成嵌套结构（两种写法都认）。
     */
    if (tpl.kind === 'card') {
        const content = {};
        for (const [k] of tpl.fields)
            content[k] = String(chat.arkValues[k] || '').trim();
        return { card: { type: 'tuwen', content } };
    }
    const tplId = Number(key);
    const kv = [];
    for (const [key] of tpl.fields) {
        const v = String(chat.arkValues[key] || '').trim();
        if (v)
            kv.push({ key, value: v });
    }
    if (tpl.list) {
        const items = String(chat.arkValues['#LIST#'] || '').split('\n').map((x) => x.trim()).filter(Boolean)
            .map((line) => {
            const [desc = '', link = ''] = line.split('|').map((s) => String(s || '').trim());
            const obj = [{ key: 'desc', value: desc }];
            if (link)
                obj.push({ key: 'link', value: link });
            return { obj_kv: obj };
        }).filter((o) => o.obj_kv[0].value);
        if (items.length)
            kv.push({ key: '#LIST#', obj: items });
    }
    return { template_id: tplId, kv };
}
/** 富媒体：按 MIME / 扩展名自动判定类型图标（对齐锅巴） */
export function chatMediaIcon(file) {
    const type = String(file?.type || '');
    const ext = String(file?.name || '').split('.').pop()?.toLowerCase() || '';
    if (type.startsWith('image/') || ['jpg', 'jpeg', 'png', 'gif', 'bmp', 'webp'].includes(ext))
        return '图';
    if (type.startsWith('video/') || ['mp4', 'mov', 'mkv', 'avi', 'webm'].includes(ext))
        return '视';
    if (type.startsWith('audio/') || ['mp3', 'wav', 'flac', 'aac', 'ogg', 'm4a'].includes(ext))
        return '音';
    return '文';
}
export function chatFileType(file) {
    const icon = chatMediaIcon(file);
    return icon === '图' ? 1 : icon === '视' ? 2 : icon === '音' ? 3 : 4;
}
export function chatRenderMediaList() {
    const box = $('#chatMediaList');
    if (!box)
        return;
    box.innerHTML = chat.mediaFiles.map((f, i) => {
        /** 图片文件给缩略图（本地 blob，选完立刻能看到内容）；其它类型还是文字图标 */
        const isImg = String(f?.type || '').startsWith('image/')
            || ['jpg', 'jpeg', 'png', 'gif', 'bmp', 'webp'].includes(String(f?.name || '').split('.').pop()?.toLowerCase() || '');
        let ico = `<span class="chat-media-ico">${chatMediaIcon(f)}</span>`;
        if (isImg) {
            try {
                const objUrl = URL.createObjectURL(f);
                chat.mediaThumbUrls = chat.mediaThumbUrls || new Map();
                const oldUrl = chat.mediaThumbUrls.get(f);
                if (oldUrl)
                    URL.revokeObjectURL(oldUrl);
                chat.mediaThumbUrls.set(f, objUrl);
                ico = `<img class="chat-media-ico-img" src="${objUrl}" alt="">`;
            }
            catch { /* 生成失败就用文字图标 */ }
        }
        return `<div class="chat-media-chip">${ico}<span class="chat-media-name" title="${escapeHtml(f.name)}">${escapeHtml(f.name)}</span><button type="button" class="btn small" data-media-del="${i}" title="移除">×</button></div>`;
    }).join('');
    box.querySelectorAll('[data-media-del]').forEach((el) => el.addEventListener('click', () => {
        const i = Number(el.dataset.mediaDel);
        const removed = chat.mediaFiles[i];
        /** 释放缩略图的 blob URL，别一直占着内存 */
        const objUrl = removed && chat.mediaThumbUrls?.get(removed);
        if (objUrl) {
            try {
                URL.revokeObjectURL(objUrl);
            }
            catch { /* 忽略 */ }
            chat.mediaThumbUrls.delete(removed);
        }
        chat.mediaFiles.splice(i, 1);
        chatRenderMediaList();
    }));
}
/**
 * 直接发一段文本（复读用）：不走输入框，也不切档。
 * @param {string} text 正文；可含官方 `<qqbot-at-user id="…" />` 标签
 */
export async function chatSendText(text) {
    if (!chat.current) {
        toast('先选一个会话', 'error');
        return;
    }
    if (chat.current?.mock) {
        toast('测试会话不支持复读，请用输入框发送文本', 'error');
        return;
    }
    const body = {
        scene: chat.kind,
        target: chat.current.chatId,
        requestId: `chat-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
        markdown: { content: String(text || '') },
    };
    const replyId = chatPassiveMsgId();
    if (replyId)
        body.msgId = replyId;
    try {
        const r = await api('/api/send', { method: 'POST', body: JSON.stringify(body) });
        if (r?.ok) {
            toast('已复读', 'ok');
            await chatLoadHistory({ reset: true });
        }
        else
            toast(`复读失败：${r?.error || '未知原因'}`, 'error');
    }
    catch (e) {
        toast(`复读失败：${errText(e)}`, 'error');
    }
}
/** 直接发一个图片文件（表情点选用）：不切富媒体档，点一下就发出去 */
export async function chatSendOneMedia(file) {
    if (!chat.current) {
        toast('先选一个会话', 'error');
        return false;
    }
    if (chat.current?.mock) {
        toast('测试会话暂不支持图片直发，请用输入框发送文本', 'error');
        return false;
    }
    const dataUrl = await new Promise((resolve, reject) => {
        const fr = new FileReader();
        fr.onload = () => resolve(fr.result);
        fr.onerror = reject;
        fr.readAsDataURL(file);
    });
    const body = {
        scene: chat.kind,
        target: chat.current.chatId,
        requestId: `chat-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
        media: { fileType: chatFileType(file), fileData: String(dataUrl).split(',')[1], fileName: file.name },
    };
    const replyId = chat.current?.lastMsgId || '';
    if (replyId)
        body.msgId = replyId;
    try {
        const r = await api('/api/send', { method: 'POST', body: JSON.stringify(body) });
        if (r?.ok) {
            await chatLoadHistory({ reset: true });
            return true;
        }
        toast(`发送失败：${r?.error || '未知原因'}`, 'error');
        return false;
    }
    catch (e) {
        toast(`发送失败：${errText(e)}`, 'error');
        return false;
    }
}
/* ---------------- 发送：按内容形态自动选出口 ---------------- */
/**
 * 编辑器 → 有序节点流。
 *
 * 和框架 `ts-src/reply-auto.ts` 的 `parseReplyNodes()` 是同一套口径：
 * 图片是**节点**而不是正文里的语法，所以「图在开头 / 中间 / 末尾」这种位置
 * 关系能判出来——这正是选出口的唯一依据。
 *
 * @returns {Array<{type:'text',value:string}|{type:'image',src:string,preview:string,file:File|null,w:string,h:string}>}
 */
export function chatRichNodes() {
    const root = $('#chatMd');
    if (!root)
        return [];
    const nodes = [];
    let out = '';
    const flush = () => { if (out) {
        nodes.push({ type: 'text', value: out });
        out = '';
    } };
    const walk = (node) => {
        if (node.nodeType === 3) {
            out += node.textContent;
            return;
        }
        if (node.nodeType !== 1)
            return;
        const el = node;
        if (el.tagName === 'IMG') {
            flush();
            const src = String(el.dataset.src || el.dataset.media || '');
            const id = src.startsWith('local:') ? src.slice('local:'.length) : '';
            nodes.push({
                type: 'image',
                src,
                preview: String(el.getAttribute('src') || ''),
                file: id ? (chat.imgFiles.get(id) || null) : null,
                w: String(el.dataset.w || ''),
                h: String(el.dataset.h || ''),
            });
            return;
        }
        if (el.classList.contains('chat-at-inline')) {
            out += `@${el.dataset.name || el.textContent.replace(/^@/, '')}`;
            return;
        }
        if (el.tagName === 'BR') {
            out += '\n';
            return;
        }
        if (el.tagName === 'DIV' || el.tagName === 'P') {
            if (out && !out.endsWith('\n'))
                out += '\n';
            el.childNodes.forEach(walk);
            return;
        }
        el.childNodes.forEach(walk);
    };
    root.childNodes.forEach(walk);
    flush();
    return nodes;
}
/**
 * 这张图能不能读到字节。
 *
 * 本地 File 一定有；`qqbot-media://` 是个**伪协议**，浏览器 fetch 不了，
 * 只能靠节点上那个同源代理的预览地址（`/api/media-images/<id>/file`）。
 * 两个都没有 → 只能走 markdown（引用本来就有效），不能走富媒体。
 */
export function chatNodeHasBytes(n) {
    if (n?.file)
        return true;
    return /^(https?:)?\//i.test(String(n?.preview || ''));
}
/** 节点流 → markdown 正文；图片地址按 `repl` 替换，没替换的原样用 */
export function chatNodesToMarkdown(nodes, repl = new Map()) {
    return (Array.isArray(nodes) ? nodes : []).map((n) => {
        if (n.type === 'text')
            return n.value;
        const url = repl.get(n.src) || n.src;
        const suf = n.w && n.h ? `#${n.w}px #${n.h}px` : (n.w ? `#${n.w}px` : '');
        return `![${suf}](${url})`;
    }).join('');
}
/**
 * 判定这条内容该走哪个出口。
 *
 * 和框架 `msg.replyAuto()` 用的是**同一张判定表**（`reply-auto.ts` 的
 * `decideReplyMode()`）。面板以前没接上，所以「插了图就一律上传素材库 +
 * 发 markdown」——一条普通图文也要占掉官方 100 张素材配额里的一格，
 * 发完还不回收。
 *
 *   · 没图 + 没语法          → plain       纯文本（`msg_type=0`）
 *   · 没图 + 有语法 / 有 @    → markdown
 *   · 单图 + 纯文本，图在首/尾 → media-text  图直传富媒体 + 正文纯文本，**不碰素材库**
 *   · 多图 / 图夹在文字中间 / 有语法 / 有 @ / **指定了显示尺寸** → markdown
 *
 * 「图在中间」= 它前面和后面都还有文字。这是唯一必须图文混排的排列，
 * 也是唯一值得花一张素材配额的情况。
 *
 * **指定了显示尺寸也必须走 markdown**：`msg_type=7` 的报文只有
 * `media: { file_info }`，**没有任何尺寸字段**，图多大完全由客户端按原图决定。
 * 官方唯一能表达「显示成 120px」的语法是 markdown 里的
 * `![#120px #120px](qqbot-media://…)`。用户既然填了尺寸，就不能悄悄丢掉。
 */
export function chatPlanSend() {
    const nodes = chatRichNodes();
    const images = nodes.filter((n) => n.type === 'image');
    const text = chatRichGetText();
    const needMd = chatNeedMarkdown(text);
    const base = { ok: true, nodes, images, text, needMd };
    if (!images.length) {
        return needMd
            ? { ...base, mode: 'markdown', markdown: chatApplyAtTags(chatNodesToMarkdown(nodes)) }
            : { ...base, mode: 'plain' };
    }
    const hasText = (list) => list.some((n) => n.type === 'text' && n.value.trim());
    const inMiddle = nodes.some((n, i) => n.type === 'image' && hasText(nodes.slice(0, i)) && hasText(nodes.slice(i + 1)));
    const canBytes = images.every(chatNodeHasBytes);
    /** 有图被指定了宽/高（插入时的「插入大小」或右键菜单设的） */
    const sized = images.some((n) => n.w || n.h);
    /** 预览地址拼一份 markdown，给「发送中」那条乐观气泡显示用 */
    const preview = new Map(images.map((n) => [n.src, n.preview || n.src]));
    if (images.length === 1 && !inMiddle && !needMd && canBytes && !sized) {
        const withText = Boolean(text.trim());
        return {
            ...base,
            mode: withText ? 'media-text' : 'media',
            previewMarkdown: chatNodesToMarkdown(nodes, preview),
        };
    }
    return {
        ...base,
        mode: 'markdown',
        markdown: chatApplyAtTags(chatNodesToMarkdown(nodes)),
        previewMarkdown: chatApplyAtTags(chatNodesToMarkdown(nodes, preview)),
    };
}
/** 取一张图的字节：本地 File 直接读，其余按预览地址拉（同源代理，带 cookie 鉴权） */
export async function chatNodeBlob(n) {
    if (n?.file)
        return n.file;
    const url = String(n?.preview || '');
    if (!/^(https?:)?\//i.test(url))
        throw new Error('这张图读不到字节');
    const r = await fetch(url);
    if (!r.ok)
        throw new Error(`图片读取失败（${r.status}）`);
    return await r.blob();
}
/** Blob → 裸 base64（不带 data: 前缀） */
export function blobToBase64(blob) {
    return new Promise((resolve, reject) => {
        const fr = new FileReader();
        fr.onload = () => resolve(String(fr.result).split(',')[1] || '');
        fr.onerror = () => reject(new Error('读取图片失败'));
        fr.readAsDataURL(blob);
    });
}
/** content-type → 扩展名。官方按扩展名白名单校验，没后缀会被 40035001 拒 */
export function chatExtOfType(ct) {
    const t = String(ct || '').toLowerCase();
    if (t.includes('gif'))
        return '.gif';
    if (t.includes('webp'))
        return '.webp';
    if (t.includes('jpeg') || t.includes('jpg'))
        return '.jpg';
    return '.png';
}
/**
 * Blob → 扩展名（含点）。
 *
 * **先按文件头判，判不出来才信 content-type**：剪贴板里的 JPEG 经常被
 * 报成 `image/png`，照抄就会撞上官方「扩展名与实际格式不符」（40035001）。
 * 后端 `withRealImageExt()` 还会再纠正一次，两边都拦着才稳。
 */
export async function chatExtOfBlob(blob) {
    try {
        const head = new Uint8Array(await blob.slice(0, 16).arrayBuffer());
        const ext = sniffImageExt(head);
        if (ext)
            return `.${ext}`;
    }
    catch { /* 读不出头就用 content-type */ }
    return chatExtOfType(blob?.type);
}
/**
 * 发完即删：只删这次自己上传的 image_id。
 *
 * 官方素材图床是**机器人级 100 张**的硬配额，攒满之后所有预上传都会失败。
 * 框架自己的 `replyAuto()` 一直是这个策略（自产自销），面板这条链以前没跟上，
 * 于是「发一条图文 = 素材库里多一张永远不走的图」。
 */
export async function chatDropMediaImages(ids) {
    const list = (Array.isArray(ids) ? ids : []).filter(Boolean);
    if (!list.length)
        return;
    try {
        await api('/api/media-images/delete', {
            method: 'POST',
            body: JSON.stringify({ imageIds: list, confirm: true, bot: state.CURRENT_BOT || undefined }),
        });
    }
    catch { /* 删不掉只影响配额，不影响这次发送 */ }
}
/**
 * 账本没存上图时，用本地预览兜一层。
 *
 * 出站图是靠 `/api/send` 把字节塞给账本、由 `saveMedia()` **异步**落盘的
 * （不 await，免得发一条消息等一次磁盘 IO）。那一步失败——图太大、格式认不出、
 * 账本没开图片留档——面板回显就是一条没有图的消息，而用户明明刚发出去、
 * 对方也收到了。浏览器手里还攥着 blob，先顶上。
 *
 * 刷新之后这张图会消失（账本里确实没有），但**当下看到的必须是对的**。
 *
 * @param {Array<object>} list 这次发的图（`{t:'image', url, w, h}`，url 是 blob）
 * @param {number} sentAt 发送时刻，用来认领「哪一条是我刚发的」
 */
export function chatPatchLocalMedia(list, sentAt) {
    const imgs = (Array.isArray(list) ? list : []).filter((x) => x?.url);
    if (!imgs.length)
        return;
    /** 用不上就把 blob 释放掉，别让每发一次图都多占几 MB */
    const release = () => {
        for (const x of imgs) {
            try {
                URL.revokeObjectURL(x.url);
            }
            catch { /* 已释放 */ }
            chat.imgUrls.delete(x.url);
        }
    };
    for (let i = chat.msgs.length - 1; i >= 0; i--) {
        const m = chat.msgs[i];
        if (!m?.self)
            continue;
        /** 时间对不上就不是这次发的那条，别再往前找 */
        if (Math.abs((Number(m.at) || 0) - sentAt) > 20000)
            break;
        /** 账本已经存上了就别动：账本那份刷新之后还在，比 blob 权威 */
        if ((Array.isArray(m.media) ? m.media : []).length) {
            release();
            return;
        }
        m.media = imgs;
        chatPaintMsgs();
        return;
    }
    release();
}
export async function chatSend() {
    if (!chat.current)
        return;
    const btn = $('#chatSend');
    if (btn)
        btn.disabled = true;
    /**
     * 测试会话：输入框发送 = 模拟真实 QQ 用户发言。
     * 注入入站事件走 rt.dispatch → 账本 / 插件 / dsh-roost 宿主完整链路，
     * 不调 /api/send（那是机器人主动发 QQ，方向相反）。
     */
    if (chat.current?.mock) {
        try {
            if (chat.mode !== 'text') {
                toast('测试会话仅支持文本消息', 'error');
                return;
            }
            const plan = chatPlanSend();
            if (plan.images?.length || !['plain', 'markdown'].includes(plan.mode)) {
                toast('测试会话仅支持纯文本 / Markdown 文字，暂不支持图片与卡片', 'error');
                return;
            }
            const text = String(plan.text || '').trim();
            if (!text) {
                toast('先输入内容', 'error');
                return;
            }
            const r = await api('/api/mock/message', {
                method: 'POST',
                body: JSON.stringify({
                    kind: chat.kind,
                    groupId: chat.kind === 'group' ? chat.current.chatId : '',
                    userId: chat.kind === 'group' ? 'test-user-1' : chat.current.chatId,
                    name: chat.current.name,
                    text,
                }),
            });
            if (!r?.ok)
                throw new Error(r?.error || '注入失败');
            if ($('#chatText'))
                $('#chatText').value = '';
            chatRichClear();
            chat.quote = null;
            chat.atList = [];
            if ($('#chatQuote'))
                $('#chatQuote').hidden = true;
            toast('已按测试用户发送，机器人回复将写入账本', 'ok');
            await chatLoadSessions();
            await chatLoadHistory({ reset: true });
        }
        catch (e) {
            toast(`测试发送失败：${errText(e)}`, 'error');
        }
        finally {
            if (btn)
                btn.disabled = false;
        }
        return;
    }
    /** 上传成功但发送失败的素材：失败时**不删**，重试还要用 */
    let uploaded = [];
    /** 「发送中」那条气泡用预览地址拼的正文（qqbot-media:// 浏览器加载不了） */
    let bubbleMarkdown = '';
    /** 这次发的图的本地预览：账本没存上时用它兜底回显 */
    let bubbleMedia = [];
    /** 输入框快照的还原函数：异常（网络断、上传失败）时也要把内容放回去 */
    let restoreInput = null;
    /** 乐观气泡：异常时得把它从「发送中」改成失败，否则一直转圈 */
    let pendingTemp = null;
    try {
        const body = {
            scene: chat.kind,
            target: chat.current.chatId,
            requestId: `chat-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
        };
        if (chat.mode === 'ark') {
            /**
             * 同一个下拉里既有 Ark 模板（`{template_id, kv}`），也有图文卡片
             * （`msg_type=8` 的 `{type:'tuwen', content}`）——两者互斥，
             * 由 `chatBuildArk()` 按选中的模板决定给哪个字段。
             */
            const built = chatBuildArk();
            if (built?.card) {
                /** 官方没标必填，但一张没有标题也没有图的卡片等于空白消息 */
                const c = built.card.content || {};
                if (!c.title && !c.pic_url) {
                    toast('图文卡片至少要填标题或图片', 'error');
                    return;
                }
                body.card = built.card;
            }
            else {
                body.ark = built;
            }
        }
        else if (chat.mode === 'media') {
            const files = chat.mediaFiles;
            if (!files.length) {
                toast('先选文件', 'error');
                return;
            }
            /** 富媒体一次一个文件：后端 payload.media 是单对象，多文件逐个发（对齐锅巴的多文件语义） */
            let okCount = 0;
            for (const file of files) {
                const dataUrl = await new Promise((resolve, reject) => {
                    const fr = new FileReader();
                    fr.onload = () => resolve(fr.result);
                    fr.onerror = reject;
                    fr.readAsDataURL(file);
                });
                const one = {
                    ...body,
                    requestId: `${body.requestId}-${okCount}`,
                    media: { fileType: chatFileType(file), fileData: String(dataUrl).split(',')[1], fileName: file.name },
                };
                delete one.content;
                delete one.markdown;
                delete one.ark;
                const r = await api('/api/send', { method: 'POST', body: JSON.stringify(one) });
                if (r?.ok)
                    okCount += 1;
                else
                    toast(`${file.name} 发送失败：${r?.error || '未知'}`, 'error');
            }
            if (okCount) {
                chat.mediaFiles = [];
                chatRenderMediaList();
                if ($('#chatMediaFile'))
                    $('#chatMediaFile').value = '';
                toast(`已发送 ${okCount} 个文件`, 'ok');
                await chatLoadHistory({ reset: true });
            }
            return;
        }
        else {
            /**
             * 自动选出口：纯文本 / markdown / 富媒体（含图文）。
             * 判定表见 `chatPlanSend()`，和框架 `msg.replyAuto()` 一致。
             */
            const plan = chatPlanSend();
            /** 记下每张图的本地预览，账本万一没存上还能顶一下 */
            bubbleMedia = plan.images
                .map((n) => ({ t: 'image', url: String(n.preview || ''), w: Number(n.w) || 0, h: Number(n.h) || 0 }))
                .filter((x) => x.url);
            if (plan.mode === 'plain') {
                if (!plan.text.trim()) {
                    toast('先输入内容', 'error');
                    return;
                }
                body.content = plan.text;
            }
            else if (plan.mode === 'markdown') {
                /**
                 * markdown 是**唯一能图文混排**的出口，代价是本地图必须先换成
                 * `qqbot-media://` 引用（要占一张素材配额，所以发完即删）。
                 */
                const repl = new Map();
                const mediaSrc = [];
                /** 留档字节的总预算：/api/send 的 body 上限 20MB，留一半给别的字段 */
                let mediaSrcBytes = 0;
                const keepSrc = (data, ct) => {
                    if (!data || data.length > 4 * 1024 * 1024)
                        return;
                    if (mediaSrc.length >= 6 || mediaSrcBytes + data.length > 10 * 1024 * 1024)
                        return;
                    mediaSrcBytes += data.length;
                    mediaSrc.push({ data, ct });
                };
                for (const n of plan.images) {
                    /** 素材库里本来就有的图：引用直接可用，不用再传一遍 */
                    if (/^qqbot-media:\/\//i.test(n.src))
                        continue;
                    const blob = await chatNodeBlob(n);
                    const data = await blobToBase64(blob);
                    const ct = String(blob.type || '');
                    const r = await api('/api/media-images/upload', {
                        method: 'POST',
                        body: JSON.stringify({ name: `panel-${Date.now()}${await chatExtOfBlob(blob)}`, data }),
                    });
                    const url = String(r?.image?.url || '');
                    if (!url)
                        throw new Error('上传后没拿到 qqbot-media 地址');
                    repl.set(n.src, url);
                    if (r?.image?.imageId)
                        uploaded.push(String(r.image.imageId));
                    keepSrc(data, ct);
                }
                /** 已在素材库的图也留一份字节：素材被清掉之后回显才不会变成「未留存」 */
                for (const n of plan.images) {
                    if (!/^qqbot-media:\/\//i.test(n.src) || !chatNodeHasBytes(n))
                        continue;
                    if (mediaSrc.length >= 6)
                        break;
                    try {
                        const blob = await chatNodeBlob(n);
                        keepSrc(await blobToBase64(blob), String(blob.type || ''));
                    }
                    catch { /* 拿不到就算了，回显退回「未留存」 */ }
                }
                body.markdown = { content: chatApplyAtTags(chatNodesToMarkdown(plan.nodes, repl)) };
                bubbleMarkdown = plan.previewMarkdown || '';
                if (mediaSrc.length)
                    body.mediaSrc = mediaSrc;
            }
            else {
                /** media / media-text：图**直传富媒体**，一张素材配额都不占 */
                const blob = await chatNodeBlob(plan.images[0]);
                const data = await blobToBase64(blob);
                body.media = {
                    fileType: 1,
                    fileData: data,
                    fileName: `panel-${Date.now()}${await chatExtOfBlob(blob)}`,
                };
                if (plan.mode === 'media-text')
                    body.content = plan.text;
            }
        }
        if (!body.content && !body.markdown && !body.ark && !body.card && !body.media) {
            toast('先输入内容', 'error');
            return;
        }
        /**
         * 自动被动回复（不用手动开关）：
         *   · 加了引用 → 用被引用那条官方 msgId 回（messageReference 也指它）
         *   · 没引用   → 用本会话最新一条官方 msgId 回
         * 后端 outbound 在超出被动窗口时会自动降级成主动消息，不用前端判断。
         */
        const replyId = chatPassiveMsgId();
        if (replyId)
            body.msgId = replyId;
        if (chat.quote?.msgId) {
            body.messageReference = { message_id: chat.quote.msgId };
            /**
             * 账本要的引用信息（`msgIdx` + 正文）。
             *
             * 官方报文里只有 `message_id`，解不出被引用那条的序号和内容，
             * 出站记账不写这两列的话，**自己发的引用回复在聊天记录里就没有引用条**
             * （别人发的是入站，从官方报文里能解出来，所以显示正常）。
             * 服务端会先拿 `msgId` 反查账本，查不到才用这里的正文兜底。
             */
            body.quote = { msgId: chat.quote.msgId, content: String(chat.quote.text || '').slice(0, 200) };
        }
        /**
         * 乐观发送：先插一条 pending 临时消息，用户立刻看到「发送中」，
         * 成功后被重拉的历史替换，失败则标红并可点重试。
         */
        const clientId = `tmp-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
        const temp = {
            clientId, pending: true, self: true, at: Date.now(),
            /**
             * 气泡用**预览地址**拼的正文：`qqbot-media://` 是伪协议，浏览器加载不了，
             * 拿它渲染会先闪一块「图片未留存」，正是用户报的那个现象。
             */
            content: body.markdown ? (bubbleMarkdown || body.markdown.content) : (body.content || ''),
            media: body.media ? [{ type: String(body.media.fileType || ''), filename: body.media.fileName }] : [],
            ark: body.ark || null,
            /**
             * 图文卡片（msg_type=8）：气泡要立刻显示出来，不能等拉历史。
             * **别叫 `card`**——那个名字在账本里是群名片，会被当成卡片渲染。
             */
            tuwenCard: body.card || null,
        };
        chat.msgs.push(temp);
        pendingTemp = temp;
        chatPaintMsgs();
        if (chat.follow) {
            const b = $('#chatMsgs');
            if (b)
                b.scrollTop = b.scrollHeight;
        }
        /**
         * **先把输入框清掉再发请求。**
         *
         * 以前是 `await api()` 之后才清，一次网络往返 200ms–2s，用户按了发送
         * 却看着自己刚打的字还在框里，只能再按一次——观感就是「发送有延迟」。
         * 内容已经在 `body` 里了，留着它没有任何意义。失败再原样放回去。
         */
        const editorSnapshot = $('#chatMd') ? $('#chatMd').innerHTML : '';
        const quoteSnapshot = chat.quote;
        const atSnapshot = chat.atList.slice();
        if ($('#chatText'))
            $('#chatText').value = '';
        chatRichClear();
        chat.quote = null;
        chat.atList = [];
        if ($('#chatQuote'))
            $('#chatQuote').hidden = true;
        /** 失败要把输入框还回去：错误气泡虽然能重试，但用户想改一改再发 */
        restoreInput = () => {
            const root = $('#chatMd');
            if (root && editorSnapshot && !root.innerHTML.trim())
                root.innerHTML = editorSnapshot;
            chat.quote = quoteSnapshot;
            chat.atList = atSnapshot;
            if ($('#chatQuote'))
                $('#chatQuote').hidden = !quoteSnapshot;
        };
        const r = await api('/api/send', { method: 'POST', body: JSON.stringify(body) });
        if (r?.ok) {
            const sentAt = Date.now();
            /** 发成功了才释放预览用的 objectURL / 内存里的字节（刚发的图先留着兜底） */
            chatRichClear({ dispose: true, keep: bubbleMedia.map((x) => x.url) });
            if ($('#chatMediaFile'))
                $('#chatMediaFile').value = '';
            chatPaintInputHl();
            /** 自产自销：这次为图文混排传上去的素材，发完就删，别占配额 */
            chatDropMediaImages(uploaded);
            /**
             * Ark 卡片的图传上去**只是为了换一个公网地址**给客户端拉，
             * 卡片发出去之后素材就没用了，同样要回收（官方只有 100 张配额）。
             */
            if (chat.arkUploaded.length) {
                chatDropMediaImages(chat.arkUploaded);
                chat.arkUploaded = [];
            }
            toast(r?.pending ? '已发出（审核中）' : '已发送', 'ok');
            await chatLoadHistory({ reset: true });
            /** 账本没存上图就用本地预览顶上，别让刚发的图凭空消失 */
            chatPatchLocalMedia(bubbleMedia, sentAt);
        }
        else {
            restoreInput();
            temp.pending = false;
            temp.failed = true;
            temp.err = String(r?.error || '未知原因');
            temp.retryBody = body;
            chatPaintMsgs();
            toast(`发送失败：${temp.err}`, 'error');
        }
    }
    catch (e) {
        /**
         * 抛错（网络断 / 上传失败 / 图片读不出）也要收尾：
         * 内容放回输入框、气泡从「发送中」改成失败，否则会一直转圈，
         * 而用户刚打的字已经没了。
         */
        try {
            restoreInput?.();
        }
        catch { /* 还原失败不影响提示 */ }
        if (pendingTemp) {
            pendingTemp.pending = false;
            pendingTemp.failed = true;
            pendingTemp.err = String(errText(e) || '未知原因');
            chatPaintMsgs();
        }
        toast(`发送失败：${errText(e)}`, 'error');
    }
    finally {
        if (btn)
            btn.disabled = false;
    }
}
/** 消息模式切换：只显示对应输入区 */
/**
 * 切换输入区形态。
 *
 * `text` 和 `md` 现在是同一个输入框（用 Markdown 那个，能力更强）——
 * 发送时由 `chatNeedMarkdown()` 自动决定走 `content` 还是 `markdown`，
 * 用户不用先选模式。Ark / 富媒体有专属表单，仍单独切换。
 */
export function chatSetMode(mode) {
    chat.mode = mode === 'md' ? 'text' : mode;
    const isText = chat.mode === 'text';
    $$('.chat-mode').forEach((b) => b.classList.toggle('active', b.dataset.mode === chat.mode));
    /** 普通档的输入框不再单独显示，统一用 Markdown 输入框 */
    $('#chatTextRow') && ($('#chatTextRow').hidden = true);
    $('#chatMdRow') && ($('#chatMdRow').hidden = !isText);
    $('#chatArkRow') && ($('#chatArkRow').hidden = chat.mode !== 'ark');
    if (chat.mode === 'ark')
        chatRenderArkFields();
    $('#chatMediaRow') && ($('#chatMediaRow').hidden = chat.mode !== 'media');
}
/**
 * 这段内容要不要走 Markdown 发送。
 *
 * 官方一条消息只能一种类型：`content` 是纯文本（不解析语法），
 * `markdown` 才认加粗/链接/图片/@。所以只有真用到这些特性时才发 md，
 * 其余保持纯文本——避免用户打个 `**` 就被当语法解析掉。
 */
export function chatNeedMarkdown(text) {
    const t = String(text || '');
    if (!t.trim())
        return false;
    /** 有 @ 目标：只有 markdown 能真 at */
    if ((chat.atList || []).length)
        return true;
    if (/!\[[^\]]*\]\([^)]+\)/.test(t))
        return true; // 图片
    if (/\[[^\]]+\]\([^)]+\)/.test(t))
        return true; // 链接
    if (/(\*\*|__)[^\n]+?\1/.test(t))
        return true; // 加粗
    if (/^#{1,6}\s/m.test(t))
        return true; // 标题
    if (/^\s*[-*+]\s/m.test(t))
        return true; // 无序列表
    if (/^\s*\d+\.\s/m.test(t))
        return true; // 有序列表
    if (/^\s*>\s/m.test(t))
        return true; // 引用
    if (/```/.test(t))
        return true; // 代码块
    if (/`[^`\n]+`/.test(t))
        return true; // 行内代码
    return false;
}
/** 表情面板：QQ 自带表情（face id）+ 本地收藏图 */
/** 表情面板：收藏表情（本地）+ 素材库（官方 /media-images），不内置 QQ 表情 */
/** 预设尺寸按钮：只填宽，高留空，插入时按原图比例算高（不强制正方形） */
export function chatBindEmojiSizePresets() {
    document.querySelectorAll('[data-size-preset]').forEach((btn) => {
        btn.addEventListener('click', () => {
            const w = String(btn.dataset.sizePreset || '');
            const wEl = $('#chatEmojiW');
            const hEl = $('#chatEmojiH');
            if (wEl)
                wEl.value = w;
            if (hEl)
                hEl.value = '';
            document.querySelectorAll('[data-size-preset]').forEach((b) => b.classList.toggle('active', b === btn));
        });
    });
}
export async function chatToggleEmoji() {
    const panel = $('#chatEmojiPanel');
    if (!panel)
        return;
    panel.hidden = !panel.hidden;
    /** 关面板就等于取消「给 Ark 字段选图」，否则下次点表情会莫名其妙回填 */
    if (panel.hidden) {
        chat.arkPick = '';
        return;
    }
    /** 每次打开面板允许重新扫一遍死图 */
    state.mediaSweepDone = false;
    await chatPaintEmoji();
}
/**
 * 把「插入大小」写到图片节点上，序列化时变成官方 `#宽px #高px`。
 *
 *   · 两个都填 → 原样用
 *   · 只填宽   → 只写宽，高交给后端按原图比例补
 *   · 只填高   → 前端按原图比例反算宽（官方语法只有「宽 高」顺序）
 *   · 都不填   → 不写，后端按真实尺寸补
 *
 * 只有 markdown 出口用得上；走富媒体直发时尺寸由客户端决定，写了也不生效。
 */
export function chatEmojiApplySize(img) {
    if (!img)
        return;
    const wantW = Math.max(0, Math.floor(Number($('#chatEmojiW')?.value || 0)));
    const wantH = Math.max(0, Math.floor(Number($('#chatEmojiH')?.value || 0)));
    if (!wantW && !wantH)
        return;
    const apply = (w, h) => {
        if (w)
            img.dataset.w = String(w);
        if (h)
            img.dataset.h = String(h);
        if (w) {
            img.style.width = `${w}px`;
            img.style.height = 'auto';
        }
        else if (h) {
            img.style.width = 'auto';
            img.style.height = `${h}px`;
        }
    };
    if (wantW && wantH) {
        apply(wantW, wantH);
        return;
    }
    /**
     * 只填了一边：**先把这一边同步记上**，另一边按原图比例反算。
     *
     * 同步记是为了让 `chatPlanSend()` 立刻知道「用户要控制尺寸」——
     * 否则图还没 load 完就点发送，判定会当成没填尺寸、走富媒体，尺寸白填。
     *
     * 反算是为了不依赖后端：官方语法只有「宽 高」顺序，缺一个就没法写，
     * 而 `#payload()` 的 `normalizeMarkdownImages()` 只在**这次上传**过
     * （有宽高表）时补得出来；素材库里本来就有的图它补不了。
     */
    const src = String(img.getAttribute('src') || '');
    if (wantW) {
        img.dataset.w = String(wantW);
        img.style.width = `${wantW}px`;
        img.style.height = 'auto';
    }
    else {
        img.dataset.h = String(wantH);
        img.style.width = 'auto';
        img.style.height = `${wantH}px`;
    }
    if (!src)
        return;
    const im = new Image();
    im.onload = () => {
        const nw = im.naturalWidth;
        const nh = im.naturalHeight;
        /** 读不到原始比例就只留用户填的那一边，交给后端（有宽高表时）补 */
        if (!nw || !nh)
            return;
        if (wantW)
            apply(wantW, Math.max(1, Math.round((nh * wantW) / nw)));
        else
            apply(Math.max(1, Math.round((nw * wantH) / nh)), wantH);
    };
    im.src = src;
}
/**
 * 素材库里「图已经没了、条目还占着配额」的清理。
 *
 * 官方素材的 `previewUrl` 是短时效预签名，文件本身也可能在服务端被回收
 * （COS 上只剩 NoSuchKey）。这类条目在面板里永远是一块破图，却照样占着
 * 机器人级 100 张的配额——攒满之后所有预上传都报 40035007，而用户
 * 从「素材」页根本看不出是哪几张在占地方。
 *
 * 判定口径保守：**只删「缩略图加载失败 + 复核仍取不到字节」的**。
 * `<img>` 的 onerror 也可能只是一次网络抖动，所以删之前再 fetch 一次
 * 同源代理地址；还失败才动手。网络异常（fetch 抛错）一律当「不知道」，不删。
 *
 * @param {Array<object>} items   `/api/media-images` 返回的列表
 * @param {(x:object)=>string} proxyOf 列表项 → 同源预览地址
 */
export function chatSweepDeadMedia(items, proxyOf) {
    const box = $('#chatEmojiList');
    if (state.mediaSweepDone || !box || !Array.isArray(items) || !items.length)
        return;
    state.mediaSweepDone = true;
    /** imageId → 预览地址：只收「缩略图确实没显示出来」的那些 */
    const suspect = new Map();
    box.querySelectorAll('.chat-emoji-item').forEach((btn) => {
        const id = String(btn.getAttribute('title') || '');
        const proxy = String(btn.dataset.show || '');
        const im = btn.querySelector('img');
        if (!id || !proxy || !im)
            return;
        const mark = () => { if (!suspect.has(id))
            suspect.set(id, proxy); };
        /** 已经加载完但宽度为 0 = 破图；还在加载就等 error 事件 */
        if (im.complete && im.naturalWidth === 0)
            mark();
        else
            im.addEventListener('error', mark, { once: true });
    });
    if (!suspect.size)
        return;
    /** 给慢图留点时间再复核：3 秒还没出来的，基本就是真没了 */
    setTimeout(async () => {
        const dead = [];
        for (const [id, proxy] of suspect) {
            try {
                const r = await fetch(proxy, { cache: 'no-store' });
                if (!r.ok)
                    dead.push(id);
            }
            catch { /* 网络异常 ≠ 死图，跳过 */ }
        }
        if (!dead.length)
            return;
        try {
            const r = await api('/api/media-images/delete', {
                method: 'POST',
                body: JSON.stringify({ imageIds: dead, confirm: true, bot: state.CURRENT_BOT || undefined }),
            });
            const n = Array.isArray(r?.deleted) ? r.deleted.length : 0;
            if (!n)
                return;
            toast(`已清理 ${n} 张失效素材`, 'ok');
            await chatPaintEmoji();
        }
        catch { /* 删不掉不影响用素材 */ }
    }, 3000);
}
export async function chatPaintEmoji() {
    const box = $('#chatEmojiList');
    if (!box)
        return;
    /**
     * 点一张表情：**直接插进正文，不上传素材库**。
     *
     * 以前是「插入即上传」，于是随手插一张又删掉、或者只发一条图文，
     * 素材库里都会多一张永远不清理的图——攒满官方 100 张配额之后所有上传都会失败。
     * 现在只在节点上记地址（`data-src`），发送时由 `chatPlanSend()` 决定：
     *   · 单图 + 纯文本 → 直传富媒体（`msg_type=7`），一张配额都不占；
     *   · 真要图文混排   → 那时才上传换 `qqbot-media://` 引用，而且发完即删。
     *
     * @param {string} url     发送用的地址（`qqbot-media://…` 或同源图片地址）
     * @param {string} name    显示名（只用于「最近使用」）
     * @param {string} showUrl `<img>` 用的预览地址——素材库的原地址要票据、还跨域，
     *                         一律走同源代理，不然输入框里是破图
     */
    const insertImage = (url, name = '', showUrl = '') => {
        const panel = $('#chatEmojiPanel');
        if (!url)
            return;
        /**
         * Ark 字段选图模式：点这张图不是插进正文，而是换成公网地址回填字段。
         * `showUrl` 是同源代理，能 fetch 到字节；`url` 可能是 `qqbot-media://`。
         */
        if (chat.arkPick) {
            const key = chat.arkPick;
            chat.arkPick = '';
            if (panel)
                panel.hidden = true;
            chatArkFillImage(key, showUrl || url, name);
            return;
        }
        try {
            const img = chatRichInsertImage(url, showUrl || url);
            chatEmojiApplySize(img);
            chatSetMode('text');
            /**
             * 填了「插入大小」就提前说清楚：富媒体出口（`msg_type=7`）没有尺寸字段，
             * 要按指定大小显示只能走图文排版（会占一张素材配额，发完即删）。
             * 不说的话用户会以为尺寸白填了。
             */
            const sized = Boolean(img?.dataset.w || img?.dataset.h);
            toast(sized ? '已插入正文（按指定大小显示，这条走图文排版）' : '已插入正文，可以接着输入文字', 'ok');
        }
        catch (e) {
            toast(`表情插入失败：${errText(e)}`, 'error');
        }
        if (panel)
            panel.hidden = true;
    };
    /** 最近使用：localStorage 跨会话（对齐锅巴），存 {url, name, showUrl} */
    const RECENT_KEY = 'qqbot_chat_recent_emoji';
    const loadRecent = () => { try {
        return JSON.parse(localStorage.getItem(RECENT_KEY) || '[]');
    }
    catch {
        return [];
    } };
    const saveRecent = (url, name, showUrl = '') => {
        if (!url)
            return;
        const list = loadRecent().filter((x) => x?.url !== url);
        list.unshift({ url, name: name || '', showUrl });
        try {
            localStorage.setItem(RECENT_KEY, JSON.stringify(list.slice(0, 24)));
        }
        catch { /* 存储满就算了 */ }
    };
    /** 点一张图：记入最近 + 插入正文（url 用于发送，showUrl 用于 <img> 显示） */
    const pick = (url, name, showUrl = '') => { saveRecent(url, name, showUrl); insertImage(url, name, showUrl); };
    try {
        if (chat.emojiTab === 'emoji') {
            /** Emoji：manifest 里的 emoji 表情组，点击插字符（机器人按文本发，不占图片额度） */
            const d = await fetch('/faces/manifest.json').then((r) => r.json()).catch(() => null);
            const grp = (d?.groups || []).find((g) => String(g?.name || '').toLowerCase().includes('emoji'));
            const items = (grp?.items || []).filter((x) => x?.text);
            box.innerHTML = items.length
                ? `<div class="hint">Emoji ${items.length} 个 · 点击插入（按文本发）</div>` +
                    items.map((x, i) => `<button type="button" class="chat-emoji-item chat-emoji-char" data-emoji-idx="${i}" title="${escapeHtml(String(x.name || ''))}">${escapeHtml(String(x.text))}</button>`).join('')
                : '<span class="hint">Emoji 列表加载失败</span>';
            box.querySelectorAll('[data-emoji-idx]').forEach((el) => el.addEventListener('click', () => {
                const x = items[Number(el.dataset.emojiIdx)];
                /** 直接插字符到富文本编辑器，跟着正文一起发 */
                const node = document.createTextNode(String(x?.text || ''));
                chatRichInsert(node);
            }));
        }
        else if (chat.emojiTab === 'recent') {
            const items = loadRecent();
            box.innerHTML = items.length
                ? `<div class="hint">最近使用 ${items.length} 张 · 点击插入</div>` +
                    items.map((x) => `<button type="button" class="chat-emoji-item" data-url="${escapeHtml(String(x.url || ''))}" data-show="${escapeHtml(String(x.showUrl || ''))}" title="${escapeHtml(String(x.name || ''))}"><img src="${escapeHtml(String(x.showUrl || x.url || ''))}" alt="表情"></button>`).join('')
                : '<span class="hint">还没有使用记录，点收藏或素材里的表情后会存到这里</span>';
            box.querySelectorAll('[data-url]').forEach((el) => el.addEventListener('click', () => pick(el.dataset.url, el.title, el.dataset.show)));
        }
        else if (chat.emojiTab === 'media') {
            /** 官方素材库：机器人级 100 张，跨会话复用 */
            const d = await api('/api/media-images');
            const items = Array.isArray(d?.images) ? d.images : [];
            const proxyOf = (x) => `/api/media-images/${encodeURIComponent(String(x.imageId || ''))}/file${state.CURRENT_BOT ? `?bot=${encodeURIComponent(state.CURRENT_BOT)}` : ''}`;
            box.innerHTML = items.length
                ? `<div class="hint">素材库 ${Number(d?.total) || items.length}/${Number(d?.quota) || 100} · 点击插入</div>` +
                    items.map((x) => {
                        const proxy = proxyOf(x);
                        return `<button type="button" class="chat-emoji-item" data-url="${escapeHtml(String(x.url || ''))}" data-show="${escapeHtml(proxy)}" title="${escapeHtml(String(x.imageId || ''))}"><img src="${escapeHtml(proxy)}" alt="素材"></button>`;
                    }).join('')
                : '<span class="hint">素材库还没有图片，到「素材」页上传</span>';
            box.querySelectorAll('[data-url]').forEach((el) => el.addEventListener('click', () => pick(el.dataset.url, el.title, el.dataset.show)));
            /** 打开这一页顺手清一次死图：预览地址已经取不到字节的，官方侧也不会再渲染 */
            chatSweepDeadMedia(items, proxyOf);
        }
        else {
            /** 本地收藏：右键消息图片收藏，永久保存，不占官方配额 */
            const d = await api('/api/ledger/emoji');
            const items = Array.isArray(d?.items) ? d.items : [];
            box.innerHTML = items.length
                ? `<div class="hint">收藏表情 ${items.length} 张 · 点击插入</div>` +
                    items.map((x) => `<button type="button" class="chat-emoji-item" data-url="${escapeHtml(String(x.url || ''))}" title="收藏表情"><img src="${escapeHtml(String(x.url || ''))}" alt="表情"></button>`).join('')
                : '<span class="hint">还没有收藏，右键消息里的图片收藏</span>';
            box.querySelectorAll('[data-url]').forEach((el) => el.addEventListener('click', () => pick(el.dataset.url, el.title)));
        }
    }
    catch (e) {
        box.innerHTML = `<span class="hint">加载失败：${escapeHtml(errText(e))}</span>`;
    }
}
/* ---------------- QQ 内置小黄脸：名字 → 协议 faceId ---------------- */
/** 名字→id，来自框架 FACE_TABLE（含别名），异步加载，失败就显示文字 */
/**
 * 名字表 + 表情图状态，一次并行加载。
 *
 * 两个必须一起到位：只加载名字的话，`chatFaceSrc()` 会给出一个不存在的
 * `/api/faces/<id>.png`，浏览器渲染出来就是一块破图。
 */
export function chatLoadFaceNames() {
    if (state.qqFaceNames && state.qqFaceAvail)
        return Promise.resolve(state.qqFaceNames);
    return Promise.all([
        fetch('/faces/names.json').then((r) => r.json()).catch(() => null),
        api('/api/faces/status').catch(() => null),
    ]).then(([m, st]) => {
        state.qqFaceNames = m || {};
        state.facesStat = st || null;
        /**
         * 状态没拿到时**不能缓存成空集合**：那样整个页面生命周期内所有表情都会
         * 退成文字，非得刷新才恢复。置 null 表示「还不知道」，下次调用会重试，
         * 期间 `chatFaceSrc()` 照常给地址，真 404 了还有 error 兜底。
         */
        state.qqFaceAvail = st ? new Set((Array.isArray(st.ids) ? st.ids : []).map(String)) : null;
        /** 状态到手后刷一次 UI；聊天区已渲染过的话再画一遍，把文字表情换成图 */
        try {
            chatPaintFacesStatus();
        }
        catch { /* 配置页可能还没渲染 */ }
        if (chat.msgs.length) {
            try {
                chatPaintMsgs();
            }
            catch { /* 没选会话 */ }
        }
        /** 没拿到状态：过几秒重试，别让一次抖动变成「整页表情都没图」 */
        if (!st)
            scheduleFaceRetry();
        return state.qqFaceNames;
    }).catch(() => null);
}
export function scheduleFaceRetry() {
    if (state.faceRetry >= 3)
        return;
    state.faceRetry += 1;
    setTimeout(() => {
        state.qqFaceNames = null;
        state.qqFaceAvail = null;
        chatLoadFaceNames();
    }, 4000 * state.faceRetry);
}
/**
 * 名字 → 图片地址；不认识 / 还没下载 / 状态未知都返回空串。
 *
 * 空串不是失败，是让调用方回退成文字：
 *   · QQ 有 60 多个表情（旧版闪电、足球…）任何公开资源库都拿不到图；
 *   · 状态还没到手时也不能硬给地址——那会一口气打出几十个必 404 的请求，
 *     重绘时才换成图，属于白折腾。
 */
export function chatFaceSrc(name) {
    const id = state.qqFaceNames?.[String(name || '').trim()];
    if (id === undefined || id === null)
        return '';
    if (!state.qqFaceAvail)
        return '';
    if (!state.qqFaceAvail.has(String(id)))
        return '';
    return `/api/faces/${id}.png`;
}
/* ---------------- 表情图下载（配置页 + 聊天页提示条） ---------------- */
/** 把 `facesStat` 刷到配置页和聊天页提示条上 */
export function chatPaintFacesStatus() {
    const st = state.facesStat;
    const msg = $('#facesStatusMsg');
    const prog = $('#facesProgress');
    const btn = $('#facesDownload');
    const bar = $('#chatFacesHint');
    if (!st) {
        if (msg)
            msg.textContent = '拿不到状态（面板接口异常）';
        if (bar)
            bar.hidden = true;
        return;
    }
    const mb = (Number(st.bytes) || 0) / 1048576;
    if (msg) {
        msg.textContent = st.running
            ? `正在下载… ${st.done}/${st.total}`
            : st.ready
                ? `已下载 ${st.downloaded} 张（${mb.toFixed(1)}MB）${st.at ? ` · ${new Date(st.at).toLocaleString('zh-CN')}` : ''}`
                : '还没下载：聊天记录里的表情会显示成 [微笑] 这样的文字';
    }
    if (prog)
        prog.textContent = st.running ? `${st.done}/${st.total}` : String(st.error || '');
    if (btn) {
        btn.disabled = Boolean(st.running);
        btn.textContent = st.running ? '下载中…' : (st.ready ? '重新下载' : '下载表情图');
    }
    /** 聊天页只在「还没下过」时提示，下过一次就不再打扰 */
    if (bar)
        bar.hidden = Boolean(st.ready);
}
export function chatPollFaces() {
    clearTimeout(state.facesPollTimer);
    /** 连续失败上限：后端一直 500 时不能每 2 秒重试到天荒地老 */
    let fails = 0;
    const tick = async () => {
        try {
            const st = await api('/api/faces/status');
            fails = 0;
            state.facesStat = st || null;
            if (Array.isArray(st?.ids))
                state.qqFaceAvail = new Set(st.ids.map(String));
            chatPaintFacesStatus();
            if (st?.running) {
                state.facesPollTimer = setTimeout(tick, 900);
                return;
            }
            if (st?.ready) {
                toast(`表情图已就绪：${st.downloaded} 张`, 'ok');
                /** 名字表已加载就重绘一次，让聊天记录里的文字表情变成图 */
                if (state.qqFaceNames && chat.msgs.length)
                    chatPaintMsgs();
            }
            else if (st?.error) {
                toast(`表情图下载失败：${st.error}`, 'error');
            }
        }
        catch {
            if (++fails > 10) {
                chatPaintFacesStatus();
                return;
            }
            state.facesPollTimer = setTimeout(tick, 2000);
        }
    };
    tick();
}
export async function chatDownloadFaces() {
    const btn = $('#facesDownload');
    if (btn)
        btn.disabled = true;
    try {
        await api('/api/faces/download', { method: 'POST', body: JSON.stringify({}) });
        toast('开始下载表情图', 'ok');
        chatPollFaces();
    }
    catch (e) {
        toast(`下载启动失败：${errText(e)}`, 'error');
        if (btn)
            btn.disabled = false;
    }
}
/**
 * 把正文里的 `【表情: 名字】` 染成小黄脸缩略图。
 * 只在**没有 media 填这个位置**时调用；有 media 的占位符由图片流程处理。
 *
 * 拿不到图的退成 `[名字]` 而不是原样留着 `【表情: 名字】`——后者是账本里的
 * 内部标记，不该露给用户看。
 */
export function chatRenderInlineFaces(escapedHtml) {
    /** 入参是**已 escape 过的** HTML（chatHighlightAt 的输出），这里不能再 escape，
     *  否则生成的 `<img>` 会被二次转义成 `&lt;img ...&gt;` 直接显示成文字。 */
    return String(escapedHtml || '').replace(/【表情[:：]\s*([^】]+)】/g, (full, name) => {
        const src = chatFaceSrc(String(name).trim());
        if (src)
            return `<img class="chat-inline-face" src="${src}" alt="${full}" title="${full}">`;
        /** `name` 已经是转义过的，直接包方括号是安全的 */
        return `<span class="chat-inline-face-text" title="${full}">[${name}]</span>`;
    });
}
/** 从已加载的消息里找这个人的头像（SSE 报文没带头像时兜底） */
export function chatAvatarOf(userId) {
    if (!userId)
        return '';
    for (let i = chat.msgs.length - 1; i >= 0; i -= 1) {
        const m = chat.msgs[i];
        if (String(m?.userId || '') === userId && m?.avatar)
            return String(m.avatar);
    }
    return '';
}
/** 从已加载消息里找这个人的昵称（本条没带昵称时兜底，别显示 openid） */
export function chatNameOf(userId) {
    if (!userId)
        return '';
    for (let i = chat.msgs.length - 1; i >= 0; i -= 1) {
        const m = chat.msgs[i];
        if (String(m?.userId || '') !== userId)
            continue;
        const n = String(m?.card || m?.nickname || m?.userName || '').trim();
        if (n)
            return n;
    }
    return '';
}
/**
 * SSE 实时增量：**复用全局 `/api/stream` 连接**，不再单独建一条。
 *
 * 以前这里和 `connectStream()` 各建一条 EventSource：浏览器 HTTP/1.1 同域
 * 只允许 6 个并发连接，两条 SSE 常驻 + 5 秒轮询就把连接池占满，
 * 其他请求排队 → 刷新页面一直转圈、SSE 互相挤断（用户反馈「一会在线一会断开」）。
 * 消息监听改由 `connectStream()` 统一挂到同一条连接上。
 */
export function chatConnectStream() {
    chat.sseShared = true;
    /**
     * **不在这里建连接**：启动时 `activateTab('chat')` 早于 `loadBots()`，
     * 那会儿 CURRENT_BOT 还是空，建出来就是一条 `/api/stream?` 的野连接，
     * 和启动流程随后建的 `?bot=main` 一起常驻，把浏览器并发吃满。
     * 连接统一由启动流程的 `connectStream()` 建，断了它自己会重连。
     */
}
/**
 * 处理 SSE 推来的入站消息（由全局连接统一回调）。
 * @param {MessageEvent} ev
 */
export function chatOnSseMessage(ev) {
    try {
        const m = JSON.parse(ev.data);
        if (!chat.current)
            return;
        const sameChat = String(m?.chatId || '') === chat.current.chatId && String(m?.kind || '') === chat.kind;
        if (!sameChat) {
            const key = `${m?.kind || chat.kind}:${m?.chatId}`;
            const n = (chat.unread.get(key) || 0) + 1;
            chat.unread.set(key, n);
            chatSaveMeta(key, { unread: n });
            chatPaintSessions();
            return;
        }
        /**
         * SSE 推的是入站事件（自己发的走发送后的历史重拉），self 保持 false。
         * 从会话缓存补 card/avatar（bus 源头没带），并透传 ark / mentioned 供渲染。
         */
        const sess = chat.sessions.find((x) => String(x?.chatId) === String(m?.chatId) && String(x?.kind || chat.kind) === String(m?.kind || chat.kind));
        const row = {
            /** SSE 消息没有账本 seq：用递减负数，避免 Math.min() 把它当最小 seq 污染翻页游标 */
            seq: -(++chat.liveSeq), self: false, msgId: String(m?.msgId || m?.id || ''), msgIdx: String(m?.msgIdx || ''),
            refMsgIdx: String(m?.refMsgIdx || ''), quoted: String(m?.quoted || ''),
            at: Number(m?.at) || Date.now(), content: String(m?.content || ''),
            userId: String(m?.userId || ''), userName: String(m?.userName || ''),
            /** 群昵称 / QQ 全局昵称分开存，气泡上「群名片 + 小字昵称」要用 */
            card: String(m?.card || m?.userName || ''),
            nickname: String(m?.nickname || ''),
            /**
             * 头像兜底顺序：本条报文 → 同一个人最近一条有头像的消息 → 会话头像。
             * SSE 以前拿不到 avatar，新消息全成了首字占位。
             */
            avatar: String(m?.avatar || chatAvatarOf(String(m?.userId || '')) || sess?.avatar || ''),
            mentioned: Boolean(m?.mentioned),
            attachments: Array.isArray(m?.attachments) ? m.attachments : [],
            elements: Array.isArray(m?.elements) ? m.elements : [],
            ark: m?.ark || null,
            /** SSE 也保留 subType/宽高/文件名——丢了这些表情包会被当大图、长图判断也失效 */
            media: (Array.isArray(m?.attachments) ? m.attachments : []).filter((a) => a?.url).map((a) => ({
                t: String(a?.type || ''), type: String(a?.type || ''), url: a.url,
                subType: a?.subType ?? a?.sub_type, w: a?.w ?? a?.width, h: a?.h ?? a?.height,
                filename: a?.filename || a?.file, size: a?.size,
            })),
        };
        chat.msgs = chatDedupe([...chat.msgs, row]);
        chatRefreshLastMsgId();
        chatPaintMsgs();
        const box = $('#chatMsgs');
        if (chat.follow && box)
            box.scrollTop = box.scrollHeight;
        else {
            chat.newCount += 1;
            chatPaintNewTip();
        }
    }
    catch { /* 忽略脏数据 */ }
}
/** 绑定一次性事件（页签是常驻 DOM，多次初始化会重复绑，用 dataset 标记幂等） */
export function chatBind() {
    const root = $('#tab-chat');
    if (!root || root.dataset.bound)
        return;
    root.dataset.bound = '1';
    /** 分界线（上次离开时最新消息的 seq）从本地恢复，刷新后也认这个断点 */
    chatLoadSeen();
    /**
     * 消息区事件委托：重绘只换 innerHTML，监听器挂在容器上绑一次长期有效。
     * 以前每渲染一屏要绑几百个监听器，占掉一次重绘 11ms 里的 8ms。
     * load/error 不冒泡，所以这两类用捕获阶段。
     */
    const chatMsgBox = $('#chatMsgs');
    if (chatMsgBox) {
        chatMsgBox.addEventListener('contextmenu', (e) => {
            const el = e.target?.closest?.('.chat-msg');
            const bubble = el?.querySelector('.chat-bubble');
            if (!bubble?.dataset.msg)
                return;
            e.preventDefault();
            chatContextMenu(e, bubble.dataset.msg);
        });
        chatMsgBox.addEventListener('click', (e) => {
            const moreBtn = e.target?.closest?.('#chatMore');
            if (moreBtn) {
                if (moreBtn.disabled)
                    return;
                moreBtn.disabled = true;
                moreBtn.textContent = '加载中…';
                chatLoadHistory({ keepScroll: true })
                    .finally(() => { moreBtn.disabled = false; moreBtn.textContent = '↑ 加载更早的消息'; });
                return;
            }
            const retryEl = e.target?.closest?.('[data-retry]');
            if (retryEl) {
                chatRetrySend(retryEl.dataset.retry);
                return;
            }
            const userEl = e.target?.closest?.('[data-user]');
            if (userEl)
                chatShowPerson(userEl.dataset.user);
        });
        chatMsgBox.addEventListener('load', (e) => {
            const img = e.target;
            if (img?.tagName !== 'IMG')
                return;
            img.closest('.chat-img-wrap')?.classList.remove('is-loading', 'is-error');
        }, true);
        chatMsgBox.addEventListener('error', (e) => {
            const img = e.target;
            if (img?.tagName !== 'IMG')
                return;
            /** 头像：官方头像 URL 签名会过期，换回首字按钮 */
            if (img.dataset.user && !img.classList.contains('chat-media-img')) {
                const btn = document.createElement('button');
                btn.type = 'button';
                btn.className = 'chat-avatar';
                btn.dataset.user = img.dataset.user || '';
                btn.textContent = img.dataset.initial || '?';
                img.replaceWith(btn);
                return;
            }
            const wrap = img.closest('.chat-img-wrap');
            if (wrap) {
                wrap.classList.remove('is-loading');
                wrap.classList.add('is-error');
            }
            /** 转发图直链过期：按需缓存到本地代理再重试（每张只试一次） */
            const url = img.dataset.qqUrl || '';
            if (url && img.dataset.retried !== '1') {
                img.dataset.retried = '1';
                api('/api/ledger/media/cache', { method: 'POST', body: JSON.stringify({ url, bot: state.CURRENT_BOT }) })
                    .then((r) => { if (r?.ok && r?.url)
                    img.src = r.url; })
                    .catch(() => { });
            }
        }, true);
    }
    /** 页面隐藏/关闭前记一次分界线，下次进来才知道从哪开始算新消息 */
    document.addEventListener('visibilitychange', () => {
        if (document.visibilityState !== 'hidden')
            return;
        try {
            chatMarkSeen();
        }
        catch { /* 页面在卸载，失败无所谓 */ }
    });
    $$('.chat-kind').forEach((b) => b.addEventListener('click', () => {
        chat.kind = b.dataset.kind;
        $$('.chat-kind').forEach((x) => x.classList.toggle('active', x === b));
        chat.current = null;
        chat.msgs = [];
        /** 清标题但**不要**写「加载中」占位：并发请求被序号保护丢弃时会永久卡住 */
        if ($('#chatTitle'))
            $('#chatTitle').textContent = '';
        $('#chatComposer') && ($('#chatComposer').hidden = true);
        $('#chatHead') && ($('#chatHead').hidden = true);
        $('#chatEmpty') && ($('#chatEmpty').hidden = false);
        root.querySelector('.chat-body')?.classList.remove('chat-detail');
        chatLoadSessions();
    }));
    $('#chatSearch')?.addEventListener('input', () => chatLoadSessions());
    /** 输入框 @ 高亮：输入/滚动时同步叠层 */
    for (const id of ['chatText']) {
        const ta = document.getElementById(id);
        if (!ta)
            continue;
        ta.addEventListener('input', chatPaintInputHl);
        ta.addEventListener('scroll', chatPaintInputHl);
        /**
         * 删除 @昵称 作为一个整体：光标紧跟在 @昵称 后面按退格、或紧跟在前面按删除，
         * 直接吞掉整段（不能只删一个字符留下一个孤立 @）。
         */
        ta.addEventListener('keydown', (e) => {
            if (e.key !== 'Backspace' && e.key !== 'Delete')
                return;
            const v = ta.value;
            const pos = ta.selectionStart;
            if (pos !== ta.selectionEnd)
                return;
            /** 光标后的 @昵称（Delete）：pos 正指向 @ */
            if (e.key === 'Delete') {
                const m = v.slice(pos).match(/^@[\u4e00-\u9fa5A-Za-z0-9_]{1,20}/);
                if (m) {
                    e.preventDefault();
                    ta.value = v.slice(0, pos) + v.slice(pos + m[0].length);
                    ta.selectionStart = ta.selectionEnd = pos;
                    chatPaintInputHl();
                }
                return;
            }
            /** 光标前的 @昵称（Backspace）：pos 正好在昵称末尾 */
            const before = v.slice(0, pos);
            const m = before.match(/@[\u4e00-\u9fa5A-Za-z0-9_]{1,20}$/);
            if (m) {
                e.preventDefault();
                const start = pos - m[0].length;
                ta.value = before.slice(0, start) + v.slice(pos);
                ta.selectionStart = ta.selectionEnd = start;
                chatPaintInputHl();
            }
        });
    }
    chatPaintInputHl();
    $('#chatBack')?.addEventListener('click', () => {
        root.querySelector('.chat-body')?.classList.remove('chat-detail');
        chat.current = null;
        chatPaintSessions();
    });
    $('#chatReload')?.addEventListener('click', () => chatLoadHistory({ reset: true }));
    /**
     * 滚动跟随：用 grew 区分「内容长高」和「用户主动滚动」——
     * 图片 lazy 加载让 scrollHeight 变大时不能误把 follow 置 false。
     */
    let lastChatHeight = 0;
    $('#chatMsgs')?.addEventListener('scroll', () => {
        const box = $('#chatMsgs');
        if (!box)
            return;
        const grew = box.scrollHeight !== lastChatHeight;
        lastChatHeight = box.scrollHeight;
        /** 重绘自己触发的 scroll 事件：只更新高度基准，不要再调整窗口（否则自激抖动） */
        if (chat.painting)
            return;
        if (!grew) {
            chat.follow = box.scrollHeight - box.scrollTop - box.clientHeight < 60;
            if (chat.follow)
                chat.newCount = 0;
            chatPaintNewTip();
        }
        if (box.scrollTop < 40) {
            /** 靠近顶部：窗口往前推一屏（数据已在内存），推到 0 再向服务端要更早的 */
            if ((chat.renderStart || 0) > 0) {
                chat.vstart = Math.max(0, (chat.renderStart || 0) - CHAT_VWIN);
                /** chatPaintMsgs 内部已按锚点还原位置，这里不要再手动补偿（会补两次） */
                chatPaintMsgs();
            }
            else if (chat.hasMore) {
                chatLoadHistory({ keepScroll: true });
            }
        }
        else if (box.scrollTop + box.clientHeight > box.scrollHeight - 40) {
            /**
             * 靠近底部：直接切回「跟随最新」。
             * 以前是一屏一屏往后推窗口——每推一屏就整块重绘一次，滚到底时
             * 连续触发就成了「抽搐」。到底了只需一次 vstart=null。
             */
            if (chat.vstart != null) {
                chat.vstart = null;
                chatPaintMsgs();
            }
        }
    });
    /** 图片陆续加载/内容变高时，只要人还在底部就持续贴底（对齐锅巴 ResizeObserver） */
    const chatBoxEl = $('#chatMsgs');
    if (chatBoxEl && globalThis.ResizeObserver) {
        new ResizeObserver(() => {
            const box = $('#chatMsgs');
            if (!box)
                return;
            lastChatHeight = box.scrollHeight;
            if (chat.follow)
                box.scrollTop = box.scrollHeight;
        }).observe(chatBoxEl);
    }
    $('#chatNew')?.addEventListener('click', async () => {
        const act = $('#chatNew')?.dataset.act || 'latest';
        /** split = 跳到「上次离开时最新那条」的断点；latest = 直接回最新 */
        if (act === 'split') {
            await chatJumpToSplit();
            return;
        }
        chatScrollToLatest();
    });
    $$('.chat-mode').forEach((b) => b.addEventListener('click', () => chatSetMode(b.dataset.mode)));
    chatBindEmojiSizePresets();
    chatLoadFaceNames();
    /** 表情图下载：配置页两个按钮 + 聊天页提示条里的链接 */
    $('#facesDownload')?.addEventListener('click', chatDownloadFaces);
    $('#facesRefresh')?.addEventListener('click', async () => {
        /** 清缓存重拉：名字表 + 状态一起，否则 status 首次失败后要刷新页面才恢复 */
        state.qqFaceNames = null;
        state.qqFaceAvail = null;
        state.faceRetry = 0;
        try {
            await chatLoadFaceNames();
            const st = state.facesStat;
            if (st?.running)
                chatPollFaces();
            toast('状态已刷新', 'ok');
        }
        catch (e) {
            toast(`刷新失败：${errText(e)}`, 'error');
        }
    });
    $('#chatFacesDownload')?.addEventListener('click', (e) => { e.preventDefault(); chatDownloadFaces(); });
    /** 输入区默认形态：HTML 里 chatMdRow 带 hidden，不主动切一次输入框就是隐形的 */
    chatSetMode(chat.mode || 'text');
    $('#chatArkTpl')?.addEventListener('change', chatRenderArkFields);
    $('#chatMediaPick')?.addEventListener('click', () => $('#chatMediaFile')?.click());
    $('#chatMediaFile')?.addEventListener('change', (e) => {
        const picked = [...(e.target?.files || [])].slice(0, 9);
        chat.mediaFiles = picked;
        chatRenderMediaList();
        e.target.value = '';
    });
    $('#chatSend')?.addEventListener('click', chatSend);
    /** 测试会话（仅 mock 模式显示入口）：建模拟 QQ 会话并自动打开 */
    $('#chatMockNew')?.addEventListener('click', () => {
        const dlg = $('#chatMockDlg');
        if (!dlg)
            return;
        const sel = $('#chatMockKind');
        if (sel)
            sel.value = chat.kind;
        dlg.showModal?.();
    });
    $('#chatMockClose')?.addEventListener('click', () => $('#chatMockDlg')?.close?.());
    $('#chatMockCreate')?.addEventListener('click', async () => {
        const kind = $('#chatMockKind')?.value === 'c2c' ? 'c2c' : 'group';
        const name = String($('#chatMockName')?.value || '').trim();
        const chatId = String($('#chatMockId')?.value || '').trim();
        try {
            const r = await api('/api/mock/session', {
                method: 'POST',
                body: JSON.stringify({ kind, ...(name ? { name } : {}), ...(chatId ? { chatId } : {}) }),
            });
            if (!r?.ok || !r?.session)
                throw new Error(r?.error || '创建失败');
            $('#chatMockDlg')?.close?.();
            if ($('#chatMockName'))
                $('#chatMockName').value = '';
            if ($('#chatMockId'))
                $('#chatMockId').value = '';
            if (chat.kind !== kind) {
                const btn = $(`.chat-kind[data-kind="${kind}"]`);
                chat.kind = kind;
                $$('.chat-kind').forEach((x) => x.classList.toggle('active', x === btn));
                chat.current = null;
                chat.msgs = [];
            }
            await chatLoadSessions();
            const s = chat.sessions.find((x) => x.mock && x.kind === kind && x.chatId === r.session.chatId)
                || { ...r.session, kind, count: 0, last: '', at: 0, mock: true };
            await chatOpenSession(s);
            toast(`已创建测试会话：${s.name}`, 'ok');
        }
        catch (e) {
            toast(`创建测试会话失败：${errText(e)}`, 'error');
        }
    });
    $('#chatText')?.addEventListener('keydown', (e) => {
        if (e.key === 'Enter' && !e.shiftKey) {
            e.preventDefault();
            chatSend();
        }
    });
    /** 富文本输入框：Enter 发送，Shift+Enter 换行；中文输入法选词时的 Enter 不能当发送 */
    $('#chatMd')?.addEventListener('keydown', (e) => {
        if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) {
            e.preventDefault();
            chatSend();
        }
    });
    /**
     * 拖动输入框下边缘改高度。
     * 高度记在 localStorage，刷新后保持；范围 60–420px。
     */
    (() => {
        const handle = $('#chatResizeHandle');
        const box = $('#chatMd');
        if (!handle || !box)
            return;
        try {
            const saved = Number(localStorage.getItem('chatInputH') || 0);
            if (saved >= 60 && saved <= 420)
                box.style.height = `${saved}px`;
        }
        catch { /* 隐私模式忽略 */ }
        let dragging = false;
        let startY = 0;
        let startH = 0;
        const onMove = (e) => {
            if (!dragging)
                return;
            /** 手柄在上边缘：鼠标往上（clientY 变小）输入框变高 */
            const h = Math.min(420, Math.max(60, startH - (e.clientY - startY)));
            box.style.height = `${h}px`;
        };
        const onUp = () => {
            if (!dragging)
                return;
            dragging = false;
            document.body.style.userSelect = '';
            try {
                localStorage.setItem('chatInputH', String(Math.round(box.getBoundingClientRect().height)));
            }
            catch { /* 忽略 */ }
            window.removeEventListener('mousemove', onMove);
            window.removeEventListener('mouseup', onUp);
        };
        handle.addEventListener('mousedown', (e) => {
            dragging = true;
            startY = e.clientY;
            startH = box.getBoundingClientRect().height;
            document.body.style.userSelect = 'none';
            e.preventDefault();
            window.addEventListener('mousemove', onMove);
            window.addEventListener('mouseup', onUp);
        });
    })();
    /** 右键输入框里的图片：弹尺寸菜单（设宽高 / 删除） */
    $('#chatMd')?.addEventListener('contextmenu', (e) => {
        const img = e.target?.closest?.('img.chat-input-emoji');
        if (!img)
            return;
        e.preventDefault();
        chatRichImageMenu(img, e.clientX, e.clientY);
    });
    /**
     * 粘贴：图片插成真图片节点（字节留在内存，发送时才决定出口），
     * 其它一律当纯文本（避免把外部网页 HTML 连同样式一起带进编辑器）。
     */
    $('#chatMd')?.addEventListener('paste', async (e) => {
        const dt = e.clipboardData || window.clipboardData;
        /** 剪贴板里的图片项：截图 Ctrl+V、复制图片都走这里 */
        const imgs = [...(dt?.items || [])]
            .filter((it) => it.kind === 'file' && String(it.type || '').startsWith('image/'))
            .map((it) => it.getAsFile())
            .filter(Boolean);
        if (!imgs.length) {
            e.preventDefault();
            const txt = dt?.getData('text/plain') || '';
            document.execCommand('insertText', false, txt);
            return;
        }
        e.preventDefault();
        /**
         * 只把字节挂进输入框，**不上传**。
         *
         * 以前粘贴一张图就往素材库传一张，用户可能只是粘上来看一眼又删掉——
         * 图却永远留在官方 100 张配额里。现在发送时才按内容形态决定走哪条出口
         * （见 `chatPlanSend()`）。
         */
        for (const file of imgs) {
            try {
                chatRichInsertLocalFile(file);
                chatSetMode('text');
            }
            catch (err) {
                toast(`粘贴图片失败：${errText(err)}`, 'error');
            }
        }
    });
    $('#chatEmojiBtn')?.addEventListener('click', chatToggleEmoji);
    $$('[data-emoji-tab]').forEach((b) => b.addEventListener('click', () => {
        chat.emojiTab = b.dataset.emojiTab;
        $$('[data-emoji-tab]').forEach((x) => x.classList.toggle('active', x === b));
        /** 切到「素材库」时重新扫一遍死图 */
        if (chat.emojiTab === 'media')
            state.mediaSweepDone = false;
        chatPaintEmoji();
    }));
    $('#chatRawClose')?.addEventListener('click', () => $('#chatRawDlg')?.close?.());
    /** 图片点击放大：缩放 / 重置 / 下载（对齐锅巴的预览器） */
    let lbScale = 1;
    const lbImg = $('#chatLbImg');
    /** 用 width/height 缩放（配合 flex 居中），不用 transform——后者在可滚动容器里视觉中心会跑偏 */
    const lbStage = document.querySelector('.chat-lb-stage');
    const lbApply = () => {
        if (!lbImg)
            return;
        const w = Number(lbImg.dataset.w) || 0;
        const h = Number(lbImg.dataset.h) || 0;
        lbImg.style.width = w ? `${Math.round(w * lbScale)}px` : `${Math.round(lbScale * 100)}%`;
        lbImg.style.height = h ? `${Math.round(h * lbScale)}px` : 'auto';
        const pct = $('#chatLbZoomReset');
        if (pct)
            pct.textContent = `${Math.round(lbScale * 100)}%`;
    };
    /**
     * 打开时按「完整显示在页面内」定初始缩放（不放大超过 100%）。
     * 以前一打开就是原图尺寸，4K 截图直接超出屏幕只能看到一角。
     */
    const lbFit = () => {
        if (!lbImg || !lbStage)
            return;
        const w = Number(lbImg.dataset.w) || 0;
        const h = Number(lbImg.dataset.h) || 0;
        if (!w || !h)
            return;
        const sw = lbStage.clientWidth - 24;
        const sh = lbStage.clientHeight - 24;
        if (sw <= 0 || sh <= 0)
            return;
        lbScale = Math.min(1, sw / w, sh / h);
        lbApply();
    };
    /**
     * 滚轮平滑缩放：按指数因子连续变化（不是一档一档跳），
     * 缩放范围 10%–800%。同时禁掉页面滚动。
     */
    lbStage?.addEventListener('wheel', (e) => {
        /** 图片没 load 完（比如转发的过期 COS 链接）也能滚：lbApply 有百分比兜底 */
        if (!lbImg)
            return;
        e.preventDefault();
        /**
         * 滚轮步进：绝对 1% 每档（不是相对比例，也不是指数曲线）。
         * 不管当前是 100% 还是 400%，滚一下固定 ±1 个百分点。
         */
        lbScale = Math.min(8, Math.max(0.1, lbScale + (e.deltaY > 0 ? -0.01 : 0.01)));
        lbApply();
    }, { passive: false });
    /**
     * 拖拽平移：按住左键拖动代替滚动条。
     * 用 scrollLeft/scrollTop 而不是 transform —— 后者在可滚动容器里视觉中心会跑偏。
     */
    (() => {
        if (!lbStage)
            return;
        let drag = false;
        let sx = 0;
        let sy = 0;
        let sl = 0;
        let st = 0;
        lbStage.addEventListener('mousedown', (e) => {
            if (e.button !== 0 || !lbImg)
                return;
            /** 只有图比容器大（能滚）时才拖，否则保留点击关闭等行为 */
            if (lbStage.scrollWidth <= lbStage.clientWidth && lbStage.scrollHeight <= lbStage.clientHeight)
                return;
            drag = true;
            sx = e.clientX;
            sy = e.clientY;
            sl = lbStage.scrollLeft;
            st = lbStage.scrollTop;
            lbStage.style.cursor = 'grabbing';
            e.preventDefault();
        });
        window.addEventListener('mousemove', (e) => {
            if (!drag)
                return;
            lbStage.scrollLeft = sl - (e.clientX - sx);
            lbStage.scrollTop = st - (e.clientY - sy);
        });
        window.addEventListener('mouseup', () => {
            if (!drag)
                return;
            drag = false;
            lbStage.style.cursor = '';
        });
    })();
    $('#chatLbZoomIn')?.addEventListener('click', () => { lbScale = Math.min(4, lbScale + 0.25); lbApply(); });
    $('#chatLbZoomOut')?.addEventListener('click', () => { lbScale = Math.max(0.25, lbScale - 0.25); lbApply(); });
    /** 这个按钮改成「适应窗口」：先回到完整显示，再点才是 1:1 */
    $('#chatLbZoomReset')?.addEventListener('click', () => {
        const w = Number(lbImg?.dataset?.w) || 0;
        const h = Number(lbImg?.dataset?.h) || 0;
        const sw = (lbStage?.clientWidth || 0) - 24;
        const sh = (lbStage?.clientHeight || 0) - 24;
        const fit = (w && h && sw > 0 && sh > 0) ? Math.min(1, sw / w, sh / h) : 1;
        /** 已经在适应状态就切到 1:1，否则回到适应 */
        lbScale = Math.abs(lbScale - fit) < 0.02 ? 1 : fit;
        lbApply();
    });
    $('#chatLbClose')?.addEventListener('click', () => $('#chatLightbox')?.close?.());
    $('#chatLbDownload')?.addEventListener('click', () => {
        const url = lbImg?.dataset?.src;
        if (!url)
            return;
        /** 从 URL 取扩展名，别一律存成无后缀的 image */
        let ext = 'jpg';
        try {
            const p = new URL(url, location.href).pathname;
            const m = p.match(/\.(png|jpe?g|gif|webp|bmp|avif)$/i);
            if (m)
                ext = m[1].toLowerCase();
        }
        catch { /* 取不到就用 jpg */ }
        const a = document.createElement('a');
        a.href = url;
        a.download = `qq-image-${Date.now()}.${ext}`;
        a.target = '_blank';
        a.click();
    });
    /** 旋转：预览里转 90°，看竖图/横图更方便 */
    let lbRotate = 0;
    $('#chatLbRotate')?.addEventListener('click', () => {
        if (!lbImg)
            return;
        lbRotate = (lbRotate + 90) % 360;
        lbImg.style.transform = lbRotate ? `rotate(${lbRotate}deg)` : '';
    });
    /**
     * 合并转发的展开/收起状态。
     *
     * `toggle` 不冒泡，只能在捕获阶段接。记到 `chat.forwardOpen` 之后，
     * 重绘（新消息到达、翻页、发送成功）时 `chatForwardHtml()` 会按 key 补回
     * `open`——不然新消息一来，刚点开的转发就自己收回去。
     */
    $('#chatMsgs')?.addEventListener('toggle', (e) => {
        const d = e.target;
        if (!d || d.tagName !== 'DETAILS')
            return;
        const key = String(d.dataset?.fwd || '');
        if (!key)
            return;
        if (d.open)
            chat.forwardOpen.add(key);
        else
            chat.forwardOpen.delete(key);
    }, true);
    /**
     * 小黄脸图万一加载失败（文件被删 / 传输损坏 / 老缓存），退成 `[名字]`。
     *
     * `available.json` 只能保证「打包时这张图在」，管不了运行时。`error` 不冒泡，
     * 只能在捕获阶段接；换掉节点后不会再次触发，不会死循环。
     */
    $('#chatMsgs')?.addEventListener('error', (e) => {
        const img = e.target;
        if (!img || img.tagName !== 'IMG' || !img.classList.contains('chat-inline-face'))
            return;
        const alt = String(img.getAttribute('alt') || '');
        const name = (alt.match(/【表情[:：]\s*([^】]+)】/) || [])[1] || alt;
        const span = document.createElement('span');
        span.className = 'chat-inline-face-text';
        span.title = alt;
        span.textContent = `[${name}]`;
        img.replaceWith(span);
    }, true);
    $('#chatMsgs')?.addEventListener('click', (e) => {
        /** 引用条：滚到被引用消息并高亮 */
        const ref = e.target?.closest?.('.chat-quote-ref');
        if (ref) {
            const id = String(ref.dataset.ref || '');
            if (!id) {
                /** SSE 刚推来、还没来得及补 `refMsgId`（或者被引用那条根本不在账本里） */
                toast('这条引用没有可跳转的原文', 'ok');
                return;
            }
            /**
             * 先在**内存**里定位，再找 DOM。
             *
             * 以前直接遍历已渲染的 `.chat-msg`——但大会话只渲染虚拟窗口里的 80 条
             * （`CHAT_VWIN`），被引用的那条明明已经加载、只是不在窗口里，也会被
             * 报成「不在已加载范围内」。先按 msgId 找到下标，必要时把窗口挪过去重绘。
             */
            const idx = chat.msgs.findIndex((m) => String(m?.msgId || '') === id);
            if (idx < 0) {
                toast('被引用的消息不在已加载范围内', 'ok');
                return;
            }
            if (idx < chat.renderStart || idx >= chat.renderStart + CHAT_VWIN) {
                chat.follow = false;
                chat.vstart = Math.max(0, Math.min(idx - Math.floor(CHAT_VWIN / 3), Math.max(0, chat.msgs.length - CHAT_VWIN)));
                chatPaintMsgs();
            }
            const key = chatMsgKey(chat.msgs[idx]);
            const target = [...document.querySelectorAll('#chatMsgs .chat-msg')].find((el) => el.dataset.key === key);
            if (target) {
                target.scrollIntoView({ behavior: 'smooth', block: 'center' });
                target.classList.add('chat-hit');
                setTimeout(() => target.classList.remove('chat-hit'), 1800);
            }
            else
                toast('被引用的消息不在已加载范围内', 'ok');
            return;
        }
        const img = e.target?.closest?.('img[data-preview]');
        if (!img || !$('#chatLightbox'))
            return;
        const src = img.dataset.preview || img.src;
        if (lbImg) {
            /** 换图时重置旋转 */
            lbRotate = 0;
            lbImg.style.transform = '';
            lbImg.dataset.src = src;
            /** 记原图尺寸供缩放用；图片未 load 完时按 100% 容器宽度兜底 */
            lbImg.onload = () => {
                lbImg.dataset.w = String(lbImg.naturalWidth);
                lbImg.dataset.h = String(lbImg.naturalHeight);
                lbFit();
            };
            delete lbImg.dataset.w;
            delete lbImg.dataset.h;
            lbImg.src = src;
            lbScale = 1;
            lbApply();
        }
        $('#chatLightbox').showModal?.();
    });
    $('#chatPersonClose')?.addEventListener('click', () => $('#chatPersonDlg')?.close?.());
    chatConnectStream();
    chatLoadSessions();
}
