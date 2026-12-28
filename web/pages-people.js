// 自 web/app.js 拆分（原行号 6535-6644, 6659-6684, 6692-6698, 6711-6838, 6849-6954, 6964-6970, 6978-7009, 7015-7155, 7163-7218, 7232-7314, 7323-7342, 7346-7347, 7356-7449, 7457-7482, 7490-7578, 7584-7652, 7663-7685, 7694-7756, 7773-8175, 8188-8235, 8243-8281, 8292-8384, 8390-8412, 8416-8440, 8444-8480, 8486-8533, 8547-8772, 8776-8778, 8782-8799, 8806-8858, 8867-8950, 8958-9015, 9021-9069）
// 主人与群组、可达性、消息查询、人物反查、投递账本、权限、外接页宿主协议、插件依赖、身份、日志、SSE
import { state } from './state.js';
import { $, $$, askDialog, confirmDialog, errText, toast } from './dom.js';
import { api } from './api.js';
import { fmtAgo, labelWithAvatar, labelWithId, ledgerAvatar, shortId } from './fmt.js';
import { safeLoad } from './nav.js';
import { HOST_STATE_TEXT, pollStatus, renderStatus } from './pages-overview.js';
import { fmtBytes, fmtWhen, isPhoneView, loadEvents, npmChoiceFromRegistry, syncNpmRegistry } from './pages-plugins.js';
import { chat, chatOnSseMessage } from './chat.js';
/* ---------------- 主人与群组 ---------------- */
export function renderOwners() {
    const wrap = $('#ownerChips');
    if (!wrap)
        return;
    if (!state.owners.length) {
        wrap.innerHTML = '<span class="hint">还没有主人。可以在这里手动添加，或去「权限」页绑定；机器人被拉进群不会自动产生主人。</span>';
        return;
    }
    /**
     * openid 是外部输入（手输 / 导入别人的配置），必须转义。
     * 以前直接拼进 innerHTML：填 `<img src=x onerror=...>` 就能在面板里执行，
     * 而面板能调所有 /api。
     */
    wrap.innerHTML = state.owners
        .map((o) => `<span class="chip" data-id="${escapeHtml(o)}">${escapeHtml(shortId(o))}<button class="chip-x" title="移除">×</button></span>`)
        .join('');
    wrap.querySelectorAll('.chip-x').forEach((btn) => {
        btn.addEventListener('click', () => removeOwner(btn.closest('.chip').dataset.id));
    });
}
export async function saveOwners() {
    await api('/api/config', { method: 'PUT', body: JSON.stringify({ owners: state.owners }) });
}
export async function addOwner() {
    const input = $('#ownerInput');
    const v = input.value.trim();
    if (!v)
        return;
    // openid 是十六进制串；挡掉明显的乱填和带尖括号的输入
    if (!/^[0-9A-Fa-f]{16,64}$/.test(v)) {
        alert('openid 应该是一串十六进制字符（16–64 位），可以在「权限 → 最近说过话的人」里点一下自动填入');
        return;
    }
    if (state.owners.includes(v)) {
        input.value = '';
        return;
    }
    state.owners.push(v);
    await saveOwners();
    input.value = '';
    renderOwners();
    pollStatus();
}
export async function removeOwner(id) {
    state.owners = state.owners.filter((x) => x !== id);
    await saveOwners();
    renderOwners();
    pollStatus();
}
$('#btnAddOwner')?.addEventListener('click', addOwner);
$('#ownerInput')?.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') {
        e.preventDefault();
        addOwner();
    }
});
export async function loadGroups() {
    const body = $('#groupBody');
    if (!body)
        return;
    try {
        renderGroups(await api('/api/groups'));
    }
    catch (e) {
        body.innerHTML = `<tr><td colspan="6" class="empty">加载失败: ${escapeHtml(e.message)}</td></tr>`;
    }
}
export function renderGroups(list) {
    const body = $('#groupBody');
    if (!list.length) {
        body.innerHTML = '<tr><td colspan="6" class="empty">还没有群。把机器人拉进群后这里会自动出现。</td></tr>';
        return;
    }
    body.innerHTML = list
        .map((g) => `
      <tr data-id="${escapeHtml(g.groupOpenid)}" data-name="${escapeHtml(g.groupName || '')}">
        <td title="${escapeHtml(g.groupOpenid)}">${labelWithId(g.groupName, g.groupOpenid)}${g.memberNum ? `<span class="sub"> · ${g.memberNum} 人</span>` : ''}</td>
        <td title="${escapeHtml(g.inviterOpenid || '')}">${g.inviterOpenid ? labelWithId(g.inviterName, g.inviterOpenid) : '-'}</td>
        <td title="${escapeHtml(g.ownerOpenid || '')}">${g.ownerOpenid ? labelWithId(g.ownerName, g.ownerOpenid) : '-'}</td>
        <td><span class="badge ${g.enabled ? 'on' : 'off'}">${g.enabled ? '在用' : '已移出'}</span></td>
        <td>${g.lastActiveAt ? fmtAgo(g.lastActiveAt) : '-'}</td>
        <td class="num">
          <button class="btn small" data-act="plugins" title="这个群能用哪些插件">插件</button>
          <button class="btn small danger" data-act="del">删除</button>
        </td>
      </tr>`)
        .join('');
    body.querySelectorAll('button[data-act]').forEach((btn) => {
        btn.addEventListener('click', async () => {
            const row = btn.closest('tr');
            const id = row.dataset.id;
            if (btn.dataset.act === 'plugins') {
                openGroupPlugins(id, row.dataset.name || '');
                return;
            }
            if (!confirm('确定删除这个群的档案？机器人不会退群，只是忘掉这条记录（权限不受影响）。')) {
                return;
            }
            btn.disabled = true;
            try {
                await api(`/api/groups/${encodeURIComponent(id)}`, { method: 'DELETE' });
                await loadGroups();
            }
            catch (e) {
                alert('操作失败: ' + e.message);
                btn.disabled = false;
            }
        });
    });
}
/* ---------------- 可达性 ---------------- */
/**
 * 能不能主动找到人。
 *
 * 这块数据的特殊之处：**三个值不是两个**。`1` 可以、`0` 不可以、`null` 未知。
 *
 * 面板上必须把「未知」和「不可以」显示得完全不一样。如果两者都是灰色、
 * 或者都写「否」，用户会以为这些人真的发不出去，然后跑去手动放开——
 * 而实际情况只是「机器人上线之前就加的好友，事件补不回来」。
 */
/** 依据的英文 key → 中文。事件里带参数（`friend_add:0`），所以按冒号前匹配 */
export const REACH_EVIDENCE = {
    friend_add: '加好友事件',
    friend_del: '删好友事件',
    c2c_msg_reject: '用户关了推送',
    c2c_msg_receive: '用户开了推送',
    observed_c2c: '收到过私聊',
    group_msg_reject: '群管理员关了推送',
    group_msg_receive: '群管理员开了推送',
    'send:no-friend': '发送失败·无好友',
    'send:rejected': '发送失败·被拒收',
    manual: '人工标注',
};
export function evidenceText(ev) {
    const raw = String(ev || '').trim();
    if (!raw)
        return '-';
    return REACH_EVIDENCE[raw.split(':')[0]] ?? raw;
}
/** 一句话结论。和后端 `reach.canC2C` 的判定顺序必须一致 */
export const REACH_VERDICT = {
    ok: { text: '能发', cls: 'on' },
    'not-friend': { text: '不能：没加好友', cls: 'off' },
    'push-off': { text: '不能：关了推送', cls: 'off' },
    unknown: { text: '未知，照常尝试', cls: '' },
};
/**
 * 行内三态下拉。
 *
 * 用下拉而不是「标为好友 / 标为陌生人」两个按钮：后者没法表达「撤销标注」，
 * 而且改错了只能改到另一个错的值上。`value=""` 就是回到未知。
 */
export function triSelect(field, v, yes = '是', no = '否') {
    const sel = (val, text) => `<option value="${val}"${String(v ?? '') === val ? ' selected' : ''}>${text}</option>`;
    return `<select class="mini-select" data-field="${field}" title="人工标注">${sel('', '未知') + sel('1', yes) + sel('0', no)}</select>`;
}
/* ---------------- 消息查询 ---------------- */
/**
 * 命中词高亮。
 *
 * 不能「先把整段转义、再替换词」：词里带 `<` `&` 时转义后就匹配不上了。
 * 正确做法是按原串切分，逐段转义，命中的那段包 `<mark>`。
 */
export function markTerms(text, terms) {
    const src = String(text ?? '');
    const list = (Array.isArray(terms) ? terms : []).filter(Boolean).sort((a, b) => b.length - a.length);
    if (!list.length)
        return escapeHtml(src);
    const re = new RegExp(`(${list.map((t) => String(t).replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|')})`, 'gi');
    return src
        .split(re)
        .map((part, i) => (i % 2 === 1 ? `<mark>${escapeHtml(part)}</mark>` : escapeHtml(part)))
        .join('');
}
export function srchCondOf() {
    return {
        q: String($('#srchQ')?.value ?? '').trim(),
        person: String($('#srchPerson')?.value ?? '').trim(),
        kind: String($('#srchKind')?.value ?? ''),
        days: String($('#srchDays')?.value ?? ''),
    };
}
export async function loadSearch(reset) {
    const body = $('#srchRows');
    if (!body)
        return;
    const cond = srchCondOf();
    if (!cond.q && !cond.person && !cond.kind && !cond.days) {
        body.innerHTML = '<tr><td colspan="4" class="empty">输入关键词或发言人再查</td></tr>';
        return;
    }
    if (reset) {
        state.srchView.cursor = 0;
        body.innerHTML = '<tr><td colspan="4" class="empty">查询中…</td></tr>';
    }
    const p = new URLSearchParams({ limit: isPhoneView() ? '20' : '50' });
    if (cond.q)
        p.set('q', cond.q);
    if (cond.person)
        p.set('person', cond.person);
    if (cond.kind)
        p.set('kind', cond.kind);
    if (cond.days)
        p.set('days', cond.days);
    if (!reset && state.srchView.cursor)
        p.set('beforeSeq', String(state.srchView.cursor));
    let d;
    try {
        d = await api(`/api/ledger/search?${p.toString()}`);
    }
    catch (e) {
        body.innerHTML = `<tr><td colspan="4" class="empty">查询失败: ${escapeHtml(e.message)}</td></tr>`;
        return;
    }
    const items = d?.items ?? [];
    state.srchView.terms = Array.isArray(d?.terms) ? d.terms : [];
    state.srchView.touched = true;
    if (reset)
        body.innerHTML = '';
    if (!items.length) {
        /** 后端会带 `note` 解释「为什么空」（比如关键词全是疑问词被剥光了） */
        const empty = String(d?.note ?? '').trim() || '没有匹配的记录';
        if (reset)
            body.innerHTML = `<tr><td colspan="4" class="empty">${escapeHtml(empty)}</td></tr>`;
        const more = $('#srchMore');
        if (more)
            more.disabled = true;
        const hint = $('#srchMoreHint');
        if (hint)
            hint.textContent = '';
        return;
    }
    body.insertAdjacentHTML('beforeend', items
        .map((x) => {
        const nick = String(x.nickname ?? '').trim();
        const card = String(x.card ?? '').trim();
        const pluginTag = x.plugin === 'mcp' ? 'MCP' : '';
        const name = String(x.userName ?? '').trim() || card || nick || String(x.userId ?? '') || pluginTag || '（机器人）';
        const sub = nick && nick !== name ? nick : '';
        const av = ledgerAvatar(x.avatar);
        const chatName = String(x.chatName ?? '').trim();
        const chatShort = String(x.chatId ?? '').slice(0, 10);
        return `<tr data-chat="${escapeHtml(String(x.chatId ?? ''))}" data-kind="${escapeHtml(String(x.kind ?? ''))}" data-seq="${escapeHtml(String(x.seq ?? ''))}" data-name="${escapeHtml(chatName)}" title="点开这条会话" data-openid="${escapeHtml(String(x.openid ?? ''))}" data-uin="${escapeHtml(String(x.uin ?? ''))}">
          <td class="lg-when">${escapeHtml(fmtWhen(x.at))}</td>
          <td class="lg-chat" title="${escapeHtml(String(x.chatId ?? ''))}">${escapeHtml(chatName || `${chatShort}…`)}</td>
          <td class="lg-who" title="${escapeHtml(name)}">${av
            ? `<img class="who-av lg-av" src="${escapeHtml(av)}" alt="" loading="lazy" referrerpolicy="no-referrer">`
            : ''}<span class="lg-name">${escapeHtml(name)}</span>${sub
            ? `<span class="sub lg-sub">${escapeHtml(sub)}</span>`
            : ''}</td>
          <td class="lg-content">${markTerms(String(x.content ?? '').slice(0, 300), state.srchView.terms)}</td>
        </tr>`;
    })
        .join(''));
    /** 结果按时间倒序，游标取最后一条（最老的）的 seq，下一页接着往更早翻 */
    state.srchView.cursor = Number(items[items.length - 1]?.seq) || 0;
    const more = $('#srchMore');
    if (more)
        more.disabled = !d?.hasMore;
    const hint = $('#srchMoreHint');
    if (hint) {
        const bits = [`本页 ${items.length} 条`];
        if (d?.relaxed)
            bits.push('多个关键词没有同时命中的记录，已放宽为任一');
        if (d?.hasMore)
            bits.push('还有更早的记录，点「下一页」');
        hint.textContent = bits.join(' · ');
    }
}
$('#btnSearch')?.addEventListener('click', () => safeLoad('search', () => loadSearch(true)));
$('#btnSearchReset')?.addEventListener('click', () => {
    for (const id of ['#srchQ', '#srchPerson', '#srchKind', '#srchDays']) {
        const el = $(id);
        if (el)
            el.value = '';
    }
    const body = $('#srchRows');
    if (body)
        body.innerHTML = '<tr><td colspan="4" class="empty">还没有查询</td></tr>';
    const more = $('#srchMore');
    if (more)
        more.disabled = true;
    const hint = $('#srchMoreHint');
    if (hint)
        hint.textContent = '';
    state.srchView = { cursor: 0, terms: [], touched: false };
});
for (const id of ['#srchQ', '#srchPerson']) {
    $(id)?.addEventListener('keydown', (e) => {
        if (e.key !== 'Enter')
            return;
        e.preventDefault();
        safeLoad('search', () => loadSearch(true));
    });
}
$('#srchMore')?.addEventListener('click', () => safeLoad('search', () => loadSearch(false)));
/* ---------------- 人物反查 ---------------- */
/**
 * 复制到剪贴板。
 *
 * 面板跑在 `127.0.0.1`，属于安全上下文，`navigator.clipboard` 通常可用；
 * 但它会因「文档没焦点」「权限被拒」偶发失败，所以留一条 `execCommand` 退路
 * （老浏览器 / 内嵌 webview 里这条反而是唯一能用的）。
 */
export async function copyToClipboard(text) {
    const s = String(text ?? '');
    if (!s)
        return false;
    try {
        if (navigator.clipboard?.writeText) {
            await navigator.clipboard.writeText(s);
            return true;
        }
    }
    catch { /* 往下走备用方案 */ }
    try {
        const ta = document.createElement('textarea');
        ta.value = s;
        ta.setAttribute('readonly', '');
        ta.style.position = 'fixed';
        ta.style.top = '-1000px';
        document.body.appendChild(ta);
        ta.select();
        const ok = document.execCommand('copy');
        ta.remove();
        return ok;
    }
    catch {
        return false;
    }
}
/** 消息 / 人物两个模式互斥显示 */
export function srchShowMode(which) {
    const isWho = which === 'who';
    const msg = $('#srchMsgBox');
    const who = $('#srchWhoBox');
    if (msg)
        msg.hidden = isWho;
    if (who)
        who.hidden = !isWho;
    $('#srchModeMsg')?.classList.toggle('active', !isWho);
    $('#srchModeWho')?.classList.toggle('active', isWho);
}
export async function loadWho() {
    const body = $('#whoRows');
    if (!body)
        return;
    const q = String($('#whoQ')?.value ?? '').trim();
    if (!q) {
        body.innerHTML = '<tr><td colspan="5" class="empty">输入昵称 / QQ 号 / openid 再查</td></tr>';
        return;
    }
    body.innerHTML = '<tr><td colspan="5" class="empty">查询中…</td></tr>';
    let d;
    try {
        d = await api(`/api/people/search?q=${encodeURIComponent(q)}&limit=50`);
    }
    catch (e) {
        body.innerHTML = `<tr><td colspan="5" class="empty">查询失败: ${escapeHtml(e.message)}</td></tr>`;
        return;
    }
    const items = Array.isArray(d?.items) ? d.items : [];
    const hint = $('#whoHint');
    if (!items.length) {
        body.innerHTML = '<tr><td colspan="5" class="empty">没找到这个人</td></tr>';
        if (hint)
            hint.textContent = '试试只输昵称里的一两个字，或者直接粘 openid / QQ 号。';
        return;
    }
    body.innerHTML = items
        .map((p) => {
        const av = ledgerAvatar(p.avatar);
        const name = String(p.name || p.card || p.nickname || '').trim();
        /** 群名片 / QQ 昵称**和显示名不同**时才作为副行，否则整行都是重复字 */
        const sub = [p.card, p.nickname].filter(Boolean).filter((x) => x !== name);
        const uin = String(p.uin ?? '');
        const id = String(p.openid ?? '');
        return `<tr data-openid="${escapeHtml(id)}" data-uin="${escapeHtml(uin)}">
        <td>${av
            ? `<img class="who-av" src="${escapeHtml(av)}" alt="" loading="lazy" referrerpolicy="no-referrer">`
            : '<span class="who-av who-av-none"></span>'}</td>
        <td class="lg-who">${escapeHtml(name || '（未知）')}${p.bound ? '<span class="chip-tag">已绑定</span>' : ''}${sub.length
            ? `<span class="sub lg-sub">${escapeHtml(sub.join(' · '))}</span>`
            : ''}</td>
        <td class="mono">${uin ? escapeHtml(uin) : '<span class="muted">未绑定</span>'}</td>
        <td class="mono" title="${escapeHtml(id)}">${escapeHtml(id.slice(0, 12))}…</td>
        <td><button class="btn small" data-copy="${escapeHtml(id)}">复制 id</button></td>
      </tr>`;
    })
        .join('');
    if (hint)
        hint.textContent = `找到 ${items.length} 个人 · 点「复制 id」可一键复制 openid`;
}
$('#srchModeMsg')?.addEventListener('click', () => srchShowMode('msg'));
$('#srchModeWho')?.addEventListener('click', () => srchShowMode('who'));
$('#btnWho')?.addEventListener('click', () => safeLoad('search', loadWho));
$('#whoQ')?.addEventListener('keydown', (e) => {
    if (e.key !== 'Enter')
        return;
    e.preventDefault();
    safeLoad('search', loadWho);
});
/** 复制：事件委托，`data-copy` 里放要复制的原文 */
$('#whoRows')?.addEventListener('click', async (e) => {
    const btn = e.target.closest('[data-copy]');
    if (!btn)
        return;
    const ok = await copyToClipboard(btn.getAttribute('data-copy'));
    const old = btn.textContent;
    btn.textContent = ok ? '已复制' : '复制失败';
    setTimeout(() => {
        btn.textContent = old;
    }, 1200);
});
/* ---------------- 投递账本 ---------------- */
/**
 * 状态文案。
 *
 * `unknown` 是唯一需要人动手的状态——**它不会自动重发**，
 * 所以文案要把「去核对」写清楚，而不是只显示「未知」。
 */
export const DELIVERY_LABEL = {
    pending: { text: '发送中', tip: '正在发' },
    sent: { text: '已发送', tip: '确认送达' },
    audited: { text: '审核中', tip: '主动消息进了审核，既不是成功也不是失败' },
    failed: { text: '失败', tip: '确定没发出去，可以重试' },
    unknown: { text: '结果未知', tip: '超时或崩溃，不知道服务端收没收到。不会自动重发，需要人工核对' },
};
/**
 * 来源标签（账本 v4）：**只列「谁发起的」那几种**。
 *
 * `gateway` / `webhook` 是入站传输，不会出现在投递账本里；
 * 空串是早于本版的老记录，显示成 `-` 而不是猜一个。
 */
export const SOURCE_LABEL = {
    plugin: '插件',
    host: '宿主',
    onebot: 'OneBot',
    api: '直连',
    mock: '模拟',
    dev: '调试',
    import: '导入',
};
export async function loadDelivery() {
    const body = $('#deliveryBody');
    if (!body)
        return;
    try {
        // 50 条经常不够定位一次事故：翻到昨天的记录就断了
        renderDelivery(await api('/api/delivery?limit=200'));
    }
    catch (e) {
        body.innerHTML = `<tr><td colspan="8" class="empty">加载失败: ${escapeHtml(e.message)}</td></tr>`;
    }
}
/** 手动刷新：投递记录只增不减，页面开着时不会自己更新 */
$('#btnRefreshDelivery')?.addEventListener('click', (e) => {
    const btn = e.currentTarget;
    btn.disabled = true;
    loadDelivery().finally(() => { btn.disabled = false; });
});
$('#btnRefreshEvents')?.addEventListener('click', (e) => {
    const btn = e.currentTarget;
    btn.disabled = true;
    loadEvents().finally(() => { btn.disabled = false; });
});
/**
 * 投递表的行内操作：复制请求 ID、查看单条详情。
 * 用事件委托——表格每次刷新都是整块 innerHTML 重建，逐行绑定会漏。
 */
$('#deliveryBody')?.addEventListener('click', async (e) => {
    const copy = e.target.closest('button[data-rid]');
    if (copy) {
        const ok = await copyToClipboard(copy.dataset.rid);
        toast(ok ? '已复制，可在日志里搜这个 ID' : '复制失败，请手动选中', ok ? 'ok' : 'error');
        return;
    }
    const detail = e.target.closest('button[data-rid-detail]');
    if (!detail)
        return;
    const rid = detail.dataset.ridDetail;
    try {
        const d = await api(`/api/delivery?requestId=${encodeURIComponent(rid)}`);
        const it = d?.item ?? null;
        if (!it) {
            toast('没有这条记录', 'error');
            return;
        }
        const when = it.created_at
            ? new Date(Number(it.created_at)).toLocaleString('zh-CN', { hour12: false })
            : '-';
        await askDialog({
            title: '投递详情',
            message: [
                `请求 ID：${it.request_id}`,
                `状态：${DELIVERY_LABEL[it.state]?.text ?? it.state ?? '-'}`,
                `尝试：${it.attempts ?? 0} 次`,
                `原因码：${it.code || '-'}`,
                `会话：${it.chat_id || '-'}`,
                `来源：${SOURCE_LABEL[it.source] ?? it.source ?? '-'}`,
                `创建：${when}`,
                `摘要：${it.digest || '-'}`,
            ].join('\n'),
            actions: [{ label: '关闭', value: 'cancel' }],
        });
    }
    catch (err) {
        toast('读取失败：' + errText(err), 'error');
    }
});
export function renderDelivery(d) {
    const stats = d?.stats ?? {};
    const el = $('#deliveryStats');
    if (el) {
        const by = stats.by ?? {};
        el.innerHTML = Object.keys(DELIVERY_LABEL)
            .map((k) => {
            const v = by[k] ?? 0;
            // 有值才显眼：全 0 的时候整排彩色卡片只会让人以为出事了
            const hot = k === 'unknown' && v > 0;
            return `<div class="card"><div class="k">${DELIVERY_LABEL[k].text}</div>`
                + `<div class="v"${hot ? ' style="color:var(--warn-text)"' : ''}>${v}</div></div>`;
        })
            .join('');
    }
    const body = $('#deliveryBody');
    const items = d?.items ?? [];
    if (!items.length) {
        body.innerHTML = '<tr><td colspan="8" class="empty">还没有记录（只有带幂等键的发送才记账）</td></tr>';
        return;
    }
    body.innerHTML = items
        .map((x) => {
        const st = DELIVERY_LABEL[x.state] ?? { text: x.state, tip: '' };
        const when = x.created_at ? new Date(Number(x.created_at)).toLocaleString('zh-CN', { hour12: false }) : '-';
        const warn = x.state === 'unknown' || x.state === 'failed';
        /**
         * 摘要空的老记录（修 `digestTextOf` 之前发的）一律是 `…(0)#da39a3ee`，
         * 一列看下来完全分不清谁是谁。显示成一句人话，原文挂在 title 上备查。
         */
        const digest = String(x.digest ?? '');
        const digestText = /^…\(0\)#/.test(digest) ? '（无正文）' : digest.slice(0, 60);
        const rid = String(x.request_id ?? '');
        return `<tr>
        <td>${escapeHtml(when)}</td>
        <td>${escapeHtml(SOURCE_LABEL[x.source] ?? (x.source ? String(x.source) : '-'))}</td>
        <td class="mono">${escapeHtml(String(x.chat_id ?? '').slice(0, 12))}</td>
        <td${warn ? ' style="color:var(--warn-text)"' : ''} title="${escapeHtml(st.tip)}">${escapeHtml(st.text)}</td>
        <td title="${escapeHtml(digest)}">${escapeHtml(digestText)}</td>
        <td class="num">${Number(x.attempts ?? 0)}</td>
        <td class="mono">${escapeHtml(String(x.code ?? ''))}</td>
        <td class="mono">${rid
            ? `<span title="${escapeHtml(rid)}">${escapeHtml(rid.slice(0, 10))}…</span>`
                + `<button type="button" class="btn small" data-rid="${escapeHtml(rid)}" title="复制完整 ID">复制</button>`
                + `<button type="button" class="btn small" data-rid-detail="${escapeHtml(rid)}" title="查看这条投递的全部尝试">详情</button>`
            : '-'}</td>
      </tr>`;
    })
        .join('');
}
export async function loadReach() {
    const ub = $('#reachUserBody');
    const gb = $('#reachGroupBody');
    if (!ub || !gb)
        return;
    try {
        renderReach(await api('/api/reach'));
    }
    catch (e) {
        ub.innerHTML = `<tr><td colspan="6" class="empty">加载失败: ${escapeHtml(e.message)}</td></tr>`;
        gb.innerHTML = `<tr><td colspan="5" class="empty">加载失败: ${escapeHtml(e.message)}</td></tr>`;
    }
}
export function renderReach(d) {
    const ub = $('#reachUserBody');
    const gb = $('#reachGroupBody');
    if (!ub || !gb)
        return;
    const users = d?.users ?? [];
    const groups = d?.groups ?? [];
    ub.innerHTML = users.length
        ? users
            .map((u) => {
            const v = REACH_VERDICT[u.verdict] ?? REACH_VERDICT.unknown;
            const extra = u.lastFailCode ? ` · 失败码 ${u.lastFailCode}` : '';
            return `<tr data-openid="${escapeHtml(u.openid)}">
            <td title="${escapeHtml(u.openid)}">${labelWithAvatar(u.name, u.openid, u.avatar)}</td>
            <td>${triSelect('friend', u.friend)}</td>
            <td>${triSelect('c2cPush', u.c2cPush)}</td>
            <td><span class="badge ${v.cls}">${v.text}</span></td>
            <td title="${escapeHtml(u.evidence || '')}">${escapeHtml(evidenceText(u.evidence))}${escapeHtml(extra)}</td>
            <td>${u.updatedAt ? fmtAgo(u.updatedAt) : '-'}</td>
          </tr>`;
        })
            .join('')
        : '<tr><td colspan="6" class="empty">还没有记录。收到私聊消息、或被加好友之后才会出现。</td></tr>';
    gb.innerHTML = groups.length
        ? groups
            .map((g) => `<tr data-group="${escapeHtml(g.groupOpenid)}">
            <td title="${escapeHtml(g.groupOpenid)}">${labelWithId(g.name, g.groupOpenid)}${g.memberNum ? `<span class="sub"> · ${g.memberNum} 人</span>` : ''}</td>
            <td>${triSelect('push', g.push, '开', '关')}</td>
            <td title="${escapeHtml(g.by || '')}">${g.by ? labelWithId('', g.by) : '-'}</td>
            <td title="${escapeHtml(g.evidence || '')}">${escapeHtml(evidenceText(g.evidence))}</td>
            <td>${g.updatedAt ? fmtAgo(g.updatedAt) : '-'}</td>
          </tr>`)
            .join('')
        : '<tr><td colspan="5" class="empty">还没有记录。群管理员改过推送开关之后才会出现。</td></tr>';
}
/**
 * 行内标注：改下拉即提交。
 *
 * 委托绑在 tbody 上，因为 `renderReach` 每次都整个重建 innerHTML，
 * 逐行 `addEventListener` 会随着重绘丢掉。
 */
export async function saveReachPatch(sel, body) {
    sel.disabled = true;
    try {
        renderReach(await api('/api/reach', { method: 'POST', body: JSON.stringify(body) }));
    }
    catch (e) {
        alert('标注失败: ' + e.message);
        sel.disabled = false;
    }
}
$('#reachUserBody')?.addEventListener('change', (e) => {
    const sel = e.target.closest('select[data-field]');
    if (!sel)
        return;
    const openid = sel.closest('tr')?.dataset.openid;
    if (!openid)
        return;
    // 空字符串 = 撤销标注，要显式传 null，不能传 ''（后端会当成非法值）
    saveReachPatch(sel, { openid, [sel.dataset.field]: sel.value === '' ? null : Number(sel.value) });
});
$('#reachGroupBody')?.addEventListener('change', (e) => {
    const sel = e.target.closest('select[data-field]');
    if (!sel)
        return;
    const groupOpenid = sel.closest('tr')?.dataset.group;
    if (!groupOpenid)
        return;
    saveReachPatch(sel, {
        groupOpenid,
        push: sel.value === '' ? null : Number(sel.value),
    });
});
$('#btnReloadReach')?.addEventListener('click', loadReach);
/** 列表里没有的人（比如老好友、从没私聊过）手动登记一条 */
$('#btnReachSave')?.addEventListener('click', async () => {
    const openid = $('#reachOpenidInput')?.value.trim() ?? '';
    if (!openid)
        return alert('先填 openid');
    const friend = $('#reachFriendSel')?.value ?? '';
    const c2cPush = $('#reachPushSel')?.value ?? '';
    if (friend === '' && c2cPush === '')
        return alert('好友和推送至少选一个，不然登记了也是未知');
    const btn = $('#btnReachSave');
    btn.disabled = true;
    try {
        const body = { openid };
        if (friend !== '')
            body.friend = Number(friend);
        if (c2cPush !== '')
            body.c2cPush = Number(c2cPush);
        renderReach(await api('/api/reach', { method: 'POST', body: JSON.stringify(body) }));
        $('#reachOpenidInput').value = '';
        $('#reachFriendSel').value = '';
        $('#reachPushSel').value = '';
    }
    catch (e) {
        alert('登记失败: ' + e.message);
    }
    finally {
        btn.disabled = false;
    }
});
/**
 * 分群插件开关。
 *
 * 一个机器人常在好几个群里，有的群要骰子、有的群嫌吵。这里给每个群
 * 一份独立的启用名单，不配的群跟着全局走。
 *
 * 只改「分发时」的判断，不动加载——插件在进程里是全局加载的，
 * 按群卸载等于每个群一套运行时。
 *
 * @param {string} chatId 群 openid
 * @param {string} [name] 群名（有就显示在副标题里，没有退回短码）
 */
export async function openGroupPlugins(chatId, name = '') {
    const mask = $('#gplugMask');
    const list = $('#gplugList');
    const save = $('#gplugSave');
    const cancel = $('#gplugCancel');
    if (!mask || !list || !save || !cancel)
        return;
    let d;
    try {
        d = await api(`/api/groups/${encodeURIComponent(chatId)}/plugins`);
    }
    catch (e) {
        return alert('读取失败: ' + e.message);
    }
    const own = d.own;
    const g = d.global ?? { mode: 'all', list: [] };
    /**
     * 副标题写群名，短码只在没有名字时兜底。
     *
     * 这个弹窗是「只对这个群生效」的开关面板，标题写一串 openid 时用户根本
     * 无法确认自己改的是哪个群——改了错的群比不改更糟。
     */
    $('#gplugSub').textContent = name
        ? `群「${name}」：只影响这一个群（${shortId(chatId)}），其它群不受影响。`
        : `群 ${shortId(chatId)}：只影响这一个群，其它群不受影响。`;
    $('#gplugGlobalHint').textContent =
        g.mode === 'all'
            ? '（全局：全部启用）'
            : `（全局：${g.mode === 'exclude' ? '排除' : '仅启用'} ${(g.list ?? []).length} 个）`;
    for (const r of document.querySelectorAll('input[name="gplugMode"]')) {
        r.checked = r.value === (own ? 'custom' : 'global');
    }
    list.innerHTML = d.plugins?.length
        ? d.plugins
            .map((p) => `<label class="gplug-item">
            <input type="checkbox" value="${escapeHtml(p.id)}" ${p.enabled ? 'checked' : ''}>
            <span class="gp-name">${escapeHtml(p.name)}</span>
            <span class="gp-id">${escapeHtml(p.id)}</span>
            <span class="gp-ver">${escapeHtml(p.version || '')}</span>
          </label>`)
            .join('')
        : '<div class="gplug-empty">这个机器人还没加载任何插件</div>';
    const syncMode = () => {
        const custom = document.querySelector('input[name="gplugMode"]:checked')?.value === 'custom';
        list.hidden = !custom;
    };
    for (const r of document.querySelectorAll('input[name="gplugMode"]'))
        r.onchange = syncMode;
    syncMode();
    mask.hidden = false;
    cancel.onclick = () => {
        mask.hidden = true;
    };
    save.onclick = async () => {
        const custom = document.querySelector('input[name="gplugMode"]:checked')?.value === 'custom';
        save.disabled = true;
        try {
            const body = custom
                ? {
                    mode: 'include',
                    list: [...list.querySelectorAll('input[type=checkbox]:checked')].map((x) => x.value),
                }
                : { reset: true };
            await api(`/api/groups/${encodeURIComponent(chatId)}/plugins`, {
                method: 'PUT',
                body: JSON.stringify(body),
            });
            mask.hidden = true;
            await loadGroups();
        }
        catch (e) {
            alert('保存失败: ' + e.message);
        }
        finally {
            save.disabled = false;
        }
    };
}
$('#btnReloadGroups')?.addEventListener('click', loadGroups);
/**
 * 手动登记群：官方没有「列出所在群」的接口，只能靠事件被动发现。
 *
 * 全页只留这一个入口（带备注框的那套）。以前「群列表」卡片底下还有一个
 * 只填 openid 的框，两个入口行为还不一样：一个能写备注、一个把备注写死成
 * 「手动登记」。同一个动作两套实现，用户不知道该用哪个。
 */
$('#btnAddGroup')?.addEventListener('click', async () => {
    const gid = $('#groupOpenidInput')?.value.trim();
    const note = $('#groupNoteInput')?.value.trim();
    if (!gid)
        return toast('群 openid 不能为空', 'error');
    try {
        await api('/api/groups', { method: 'POST', body: JSON.stringify({ groupOpenid: gid, note }) });
        if ($('#groupOpenidInput'))
            $('#groupOpenidInput').value = '';
        if ($('#groupNoteInput'))
            $('#groupNoteInput').value = '';
        await loadGroups();
        toast('已登记', 'ok');
    }
    catch (e) {
        toast(`登记失败：${e.message}`, 'error');
    }
});
/** 排查段里的「去登记」：把焦点送回上面那个唯一的入口 */
$('#lnkGotoGroupAdd')?.addEventListener('click', () => {
    const input = $('#groupOpenidInput');
    input?.scrollIntoView({ block: 'center', behavior: 'smooth' });
    input?.focus();
});
/* ---------------- 权限 ---------------- */
export const LEVEL_TEXT = { 0: '主人', 1: '管理员', 2: '群管', 3: '助手' };
export const levelText = (n) => LEVEL_TEXT[n] ?? (n >= 9999 ? '普通成员' : `${n} 级管理`);
/**
 * 人员一览：按权限等级分组，昵称优先。
 *
 * 昵称/头像来自「最近说过话的人」内存索引（重启即空），而 owner 只存 openid，
 * 所以这里用 openid 把两份数据对起来：roles 行自带 name，owner 行靠 candidates 补。
 * 没说过话的人补不到，只能显示截断 openid——如实显示，不编一个名字出来。
 */
export async function loadRoster() {
    const box = $('#rosterList');
    if (!box)
        return;
    try {
        const [rolesData, people] = await Promise.all([
            api('/api/roles'),
            api('/api/roles/candidates').catch(() => []),
        ]);
        const byOpenid = new Map();
        for (const p of Array.isArray(people) ? people : []) {
            if (p?.openid)
                byOpenid.set(p.openid, p);
        }
        const rows = [
            ...(rolesData?.owners ?? []).map((openid) => ({ scope: 'global', openid, level: 0 })),
            ...(rolesData?.rows ?? []),
        ];
        if (!rows.length) {
            box.innerHTML = '<div class="empty">还没有配置权限</div>';
            return;
        }
        // 按等级分组，再按 openid 去重（同一人可能在多个群有不同等级，各归各组）
        const groups = new Map();
        for (const r of rows) {
            const lv = Number(r.level);
            const key = Number.isInteger(lv) ? lv : 9999;
            const person = byOpenid.get(r.openid) ?? {};
            // 频道事件常拿不到 name，退回 QQ 昵称 → 群名片；两者都为空才显示截断 openid
            const name = String(r.name || person.name || person.nickname || person.card || '').trim();
            const avatar = String(person.avatar || '').trim();
            if (!groups.has(key))
                groups.set(key, new Map());
            const bucket = groups.get(key);
            // 同一等级同一人，合并作用域（如同时管两个群）
            const prev = bucket.get(r.openid);
            const scopeNote = r.scope === 'global' ? '全局' : scopeText(r.scope);
            if (prev) {
                if (!prev.scopes.includes(scopeNote))
                    prev.scopes.push(scopeNote);
            }
            else {
                bucket.set(r.openid, { openid: r.openid, name, avatar, scopes: [scopeNote] });
            }
        }
        const order = [...groups.keys()].sort((a, b) => a - b);
        box.innerHTML = order
            .map((lv) => {
            const peopleIn = [...groups.get(lv).values()];
            return `<div class="roster-group">
          <div class="roster-group-hd">
            <span class="lv-num">${lv}</span>
            <span>${escapeHtml(levelText(lv))}</span>
            <span class="count">${peopleIn.length} 人</span>
          </div>
          <div class="roster-people">
            ${peopleIn
                .map((p) => `<span class="roster-person" title="${escapeHtml(p.openid)}">${labelWithAvatar(p.name, p.openid, p.avatar)}<span class="scope-note">${escapeHtml(p.scopes.join(' / '))}</span></span>`)
                .join('')}
          </div>
        </div>`;
        })
            .join('');
    }
    catch (e) {
        box.innerHTML = `<div class="empty">读取失败：${escapeHtml(e.message)}</div>`;
    }
}
$('#btnReloadRoster')?.addEventListener('click', loadRoster);
/** 多久以前说过话 */
export function agoText(ts) {
    const s = Math.max(0, Math.round((Date.now() - ts) / 1000));
    if (s < 60)
        return '刚刚';
    if (s < 3600)
        return `${Math.round(s / 60)} 分钟前`;
    if (s < 86400)
        return `${Math.round(s / 3600)} 小时前`;
    return `${Math.round(s / 86400)} 天前`;
}
/** msg.kind → 权限作用域前缀 */
export const SCOPE_OF_KIND = { group: 'group', guild: 'channel', dm: 'channel', c2c: 'user' };
export function scopeText(scope) {
    const [kind, ...rest] = String(scope).split(':');
    const id = rest.join(':');
    const label = kind === 'group' ? '群' : kind === 'channel' ? '频道' : kind === 'user' ? '私聊' : kind;
    return id ? `${label} ${shortId(id)}` : label;
}
/**
 * 「最近说过话的人」。
 *
 * openid 是每个机器人独立的长串，用户不可能手输。让人从刚说过话的名单里点一下，
 * 比去日志里翻要靠谱——这也是这一页最容易卡住的地方。
 */
export async function loadPeople() {
    const box = $('#peopleList');
    if (!box)
        return;
    try {
        const list = await api('/api/roles/candidates');
        if (!Array.isArray(list) || !list.length) {
            box.innerHTML =
                '<div class="empty">还没有收到消息。让要授权的人在群里说句话，这里就会出现。</div>';
            return;
        }
        box.innerHTML = list
            .map((p) => {
            const scope = `${SCOPE_OF_KIND[p.scope] ?? 'group'}:${p.chatId}`;
            return `<button class="person" data-openid="${escapeHtml(p.openid)}" data-scope="${escapeHtml(scope)}" title="${escapeHtml(p.openid)}">
          <b>${escapeHtml(p.name || '（无昵称）')}</b>
          <span class="mono">${escapeHtml(shortId(p.openid))}</span>
          <i>${escapeHtml(scopeText(scope))} · ${escapeHtml(agoText(p.at))}</i>
        </button>`;
        })
            .join('');
    }
    catch (e) {
        box.innerHTML = `<div class="empty">读取失败：${escapeHtml(e.message)}</div>`;
    }
}
/**
 * 最近用过的权限作用域（最多 8 条，新的在前）。
 *
 * 只存在本机 localStorage：这是「用起来顺手」的缓存，不是权限数据本身，
 * 丢了最多下次多打几个字，不该占配置项、也不该跟着机器人走。
 */
export const ROLE_SCOPES_KEY = 'roost_role_scopes';
export function roleScopesRecent() {
    try {
        const raw = JSON.parse(localStorage.getItem(ROLE_SCOPES_KEY) || '[]');
        return Array.isArray(raw) ? raw.filter((x) => typeof x === 'string' && x) : [];
    }
    catch {
        return [];
    }
}
export function rememberRoleScope(scope) {
    const s = String(scope || '').trim();
    if (!s)
        return;
    try {
        const next = [s, ...roleScopesRecent().filter((x) => x !== s)].slice(0, 8);
        localStorage.setItem(ROLE_SCOPES_KEY, JSON.stringify(next));
    }
    catch { /* 隐私模式下静默失败，不影响主流程 */ }
}
export async function loadRoles() {
    const body = $('#roleBody');
    if (!body)
        return;
    try {
        const data = await api('/api/roles');
        // 主人存在 config.owners、不在 roles 表里；并进同一张表展示，0 级排在最前
        const rows = [
            ...(data.owners ?? []).map((openid) => ({ scope: 'global', openid, level: 0, isOwner: true })),
            ...(data.rows ?? []),
        ];
        // 作用域候选：global + 已知群
        const scopes = new Set(['global']);
        for (const r of rows)
            scopes.add(r.scope);
        /** 最近用过的排前面：权限页最常做的是「再给同一个群加个人」 */
        for (const s of roleScopesRecent())
            scopes.add(s);
        try {
            for (const g of await api('/api/groups'))
                scopes.add(`group:${g.groupOpenid}`);
        }
        catch { }
        $('#scopeList').innerHTML = [...scopes].map((x) => `<option value="${x}">`).join('');
        if (!rows.length) {
            body.innerHTML = '<tr><td colspan="4" class="empty">还没有配置权限</td></tr>';
            return;
        }
        body.innerHTML = rows
            .map((r) => `
        <tr>
          <td title="${escapeHtml(r.scope)}">${escapeHtml(r.groupName ? `${r.groupName}（${shortId(r.scope.split(':').slice(1).join(':'))}）` : scopeText(r.scope))}</td>
          <td title="${escapeHtml(r.openid)}">${labelWithId(r.name, r.openid)}</td>
          <td>${levelText(r.level)} <span class="hint">${r.level}</span></td>
          <td class="num"><button class="btn small danger" data-scope="${escapeHtml(r.scope)}" data-openid="${escapeHtml(r.openid)}" data-owner="${r.isOwner ? '1' : '0'}">移除</button></td>
        </tr>`)
            .join('');
        body.querySelectorAll('button[data-scope]').forEach((btn) => {
            btn.addEventListener('click', async () => {
                const isOwner = btn.dataset.owner === '1';
                const choice = await askDialog({
                    title: isOwner ? '移除主人' : '移除权限',
                    message: `${btn.dataset.openid}\n作用域：${btn.dataset.scope}\n\n移除后此人立刻失去该作用域的权限。`,
                    actions: [
                        { label: '取消', value: 'cancel' },
                        { label: '移除', value: 'ok', kind: 'danger' },
                    ],
                });
                if (choice !== 'ok')
                    return;
                btn.disabled = true;
                try {
                    await api(isOwner ? '/api/owners/remove' : '/api/roles/remove', {
                        method: 'POST',
                        body: JSON.stringify({ scope: btn.dataset.scope, openid: btn.dataset.openid }),
                    });
                    await Promise.all([loadRoles(), loadRoster()]);
                }
                catch (e) {
                    toast('移除失败: ' + e.message, 'error');
                    btn.disabled = false;
                }
            });
        });
    }
    catch (e) {
        body.innerHTML = `<tr><td colspan="4" class="empty">加载失败: ${escapeHtml(e.message)}</td></tr>`;
    }
}
$('#btnReloadRoles')?.addEventListener('click', loadRoles);
$('#btnReloadPeople')?.addEventListener('click', loadPeople);
/**
 * 点一个人 → 把 openid 和作用域填进表单，用户只要选等级再点保存。
 * 不直接写入权限：授予权限是不可逆的外部状态变更，得让人确认一次。
 */
$('#peopleList')?.addEventListener('click', (e) => {
    const btn = e.target.closest('.person');
    if (!btn)
        return;
    const openid = $('#roleOpenid');
    const scope = $('#roleScope');
    if (openid)
        openid.value = btn.dataset.openid;
    if (scope)
        scope.value = btn.dataset.scope;
    openid?.scrollIntoView({ block: 'center', behavior: 'smooth' });
    $('#roleLevel')?.focus();
});
$('#btnAddRole')?.addEventListener('click', async () => {
    const scope = $('#roleScope').value.trim();
    const openid = $('#roleOpenid').value.trim();
    const levelRaw = $('#roleLevel').value.trim();
    // 空框不能当 0 级主人：Number('') === 0，手一抖就绑了个主人代价太大
    if (!levelRaw)
        return toast('请填等级', 'error');
    const level = Number(levelRaw);
    if (!Number.isInteger(level) || level < 0 || level > 98)
        return toast('等级需是 0-98 的整数', 'error');
    if (!openid)
        return toast('openid 要填', 'error');
    try {
        if (level === 0) {
            // 主人是全局 0 级，存 config.owners，不走 roles 表；作用域在这里没有意义
            const ok = await askDialog({
                title: '设为主人',
                message: `${openid}\n\n0 级主人拥有全部权限，且不受作用域限制。设错了要在这里手动移除。`,
                actions: [
                    { label: '取消', value: 'cancel' },
                    { label: '设为主人', value: 'ok', kind: 'danger' },
                ],
            });
            if (ok !== 'ok')
                return;
            await api('/api/owners/add', { method: 'POST', body: JSON.stringify({ openid }) });
        }
        else {
            if (!scope)
                return toast('作用域要填', 'error');
            /**
             * 作用域格式先挡一道：`group:xxx` / `c2c:xxx` / `guild:xxx` / `dm:xxx` 或 `global`。
             *
             * 后端不校验这个字段，写错的字符串会被原样存下来——这条权限永远不会命中，
             * 而用户以为「给过了」。在这里拦下来，比事后排查「为什么他还是没权限」便宜得多。
             */
            if (scope !== 'global' && !/^(group|c2c|guild|dm):.+$/.test(scope)) {
                return toast('作用域要写成 group:群openid / c2c:用户openid / guild:频道id / dm:…，或者 global', 'error');
            }
            // 1 级管理员同样能改别人的权限，也要确认
            if (level <= 1) {
                const ok = await askDialog({
                    title: '授予管理员',
                    message: `${openid}\n作用域：${scope}\n等级：${level}（管理员，可管理该作用域内其他成员的权限）`,
                    actions: [
                        { label: '取消', value: 'cancel' },
                        { label: '授予', value: 'ok', kind: 'danger' },
                    ],
                });
                if (ok !== 'ok')
                    return;
            }
            await api('/api/roles/set', {
                method: 'POST',
                body: JSON.stringify({ scope, openid, level }),
            });
            /** 记下用过的 scope：下次打同一个群不用再翻群列表找 openid */
            rememberRoleScope(scope);
        }
        $('#roleOpenid').value = '';
        await Promise.all([loadRoles(), loadRoster()]);
    }
    catch (e) {
        toast('保存失败: ' + e.message, 'error');
    }
});
/* ---------------- 外接页：宿主协议（上）+ OneBot v11（下） ---------------- */
/**
 * 一次切页把两半都刷出来。
 *
 * **分开取数、各自兜错**：OneBot 那半边挂了（比如依赖目录读不到），
 * 不能连累宿主协议的状态也白屏；反过来也一样。依赖卡是两边共用的，
 * 随便哪半边成功都能把它渲染出来。
 */
export async function loadOnebot() {
    const body = $('#onebotDepsBody');
    try {
        renderOnebot(await api('/api/onebot'));
    }
    catch (e) {
        if (body) {
            body.innerHTML = `<tr><td colspan="5" class="empty">加载失败: ${escapeHtml(e.message)}</td></tr>`;
        }
    }
    try {
        renderHost(await api('/api/host'));
    }
    catch (e) {
        const st = $('#hostStateHint');
        if (st)
            st.textContent = '读取失败';
        const hint = $('#hostConnHint');
        if (hint)
            hint.innerHTML = `<b>${escapeHtml(e.message)}</b>`;
    }
    /**
     * 插件依赖单独取数、单独兜错：它挂了不该连累上面两张卡，
     * 反过来也一样（`loadPluginDeps` 内部自己 try）。
     */
    await loadPluginDeps();
}
/**
 * 插件依赖卡：数据来自 `/api/deps/plugins`（每个插件自己的 package.json）。
 *
 * 与上面「两条出口共用」那张卡是两回事：
 *   · 那张卡是框架自己的 ws / silk-wasm / ffmpeg，装到 `data/deps/ext`；
 *   · 这张卡是插件各自的依赖，走共用 store（同版本的包全机只存一份）。
 */
export async function loadPluginDeps() {
    const body = $('#pluginDepsBody');
    if (!body)
        return;
    try {
        const [list, ov] = await Promise.all([
            api('/api/deps/plugins'),
            api('/api/deps/overview').catch(() => null),
        ]);
        renderPluginDeps(list, ov);
    }
    catch (e) {
        body.innerHTML = `<tr><td colspan="5" class="empty">加载失败: ${escapeHtml(e.message)}</td></tr>`;
        const summary = $('#pluginDepsSummary');
        if (summary)
            summary.textContent = '';
    }
}
/** 带 `≥` 的大小：条目数超上限时后端只给下限，不假装精确 */
export function fmtBytesMaybe(n, truncated) {
    return `${truncated ? '≥' : ''}${fmtBytes(n)}`;
}
export function renderPluginDeps(d, ov) {
    const body = $('#pluginDepsBody');
    const summary = $('#pluginDepsSummary');
    if (!body)
        return;
    const rows = Array.isArray(d?.plugins) ? d.plugins : [];
    if (summary) {
        const sizes = ov?.sizes ?? {};
        const kind = ov?.installer?.label ?? '未找到 npm / pnpm';
        const mode = ov?.strict === false ? '兼容（hoisted，可蹭传递依赖）' : '严格（isolated）';
        const storeSize = sizes.store ? fmtBytesMaybe(sizes.store.bytes, sizes.store.truncated) : '—';
        const npmSize = sizes.npmCache ? fmtBytesMaybe(sizes.npmCache.bytes, sizes.npmCache.truncated) : '—';
        summary.innerHTML =
            `安装器：<code>${escapeHtml(kind)}</code>　依赖解析：${escapeHtml(mode)}` +
                `<br>共享存储 <code>${escapeHtml(ov?.dirs?.store ?? '')}</code> 占用 ${storeSize}` +
                `　npm 缓存 ${npmSize}（缓存可随时清，清了只影响下次下载速度）` +
                /** 上一次检查/重装的失败原因：重绘会冲掉它，所以每次都补回来 */
                (state.depsLastError ? `<br><b class="deps-err">上次操作失败：${escapeHtml(state.depsLastError)}</b>` : '');
    }
    body.innerHTML = rows.length
        ? rows.map((p) => {
            const badge = p.ok
                ? '<span class="badge on">正常</span>'
                : '<span class="badge off">有问题</span>';
            const what = p.hasVenv ? 'Python（.venv）' : `${p.checked} 个包`;
            const detail = Array.isArray(p.problems) && p.problems.length
                ? p.problems.map((x) => escapeHtml(x)).join('<br>')
                : (p.hasNodeModules ? '已装在插件目录' : '尚未安装（首次加载时会自动装）');
            const action = p.ok
                ? `<button class="btn small" data-dep-check="${escapeHtml(p.id)}">检查</button>`
                : `<button class="btn small primary" data-dep-repair="${escapeHtml(p.id)}">重装</button>`;
            return `<tr>
        <td class="mono">${escapeHtml(p.name || p.id)}<div class="hint">${escapeHtml(p.version || '')}</div></td>
        <td>${escapeHtml(what)}</td>
        <td>${badge}</td>
        <td class="hint">${detail}</td>
        <td>${action}</td>
      </tr>`;
        }).join('')
        : '<tr><td colspan="5" class="empty">没有插件声明依赖</td></tr>';
}
export async function pluginDepsAction(kind, id, btn) {
    const old = btn?.textContent;
    state.depsLastError = '';
    if (btn) {
        btn.disabled = true;
        btn.textContent = kind === 'repair' ? '重装中…' : '检查中…';
    }
    try {
        await api(kind === 'repair' ? '/api/deps/repair' : '/api/deps/check', {
            method: 'POST',
            body: JSON.stringify({ id }),
        });
    }
    catch (e) {
        state.depsLastError = `${id}：${e.message}`;
    }
    finally {
        if (btn) {
            btn.disabled = false;
            btn.textContent = old;
        }
        await loadPluginDeps();
    }
}
/** 宿主协议那半边：配置表单 + 运行状态 + 方法表 */
export function renderHost(d) {
    const cfg = d?.cfg ?? {};
    const st = d?.state ?? {};
    const cap = d?.capability ?? {};
    const set = (sel, fn) => {
        const el = $(sel);
        if (el)
            fn(el);
    };
    set('#hostEnabled', (el) => { el.checked = Boolean(cfg.enabled); });
    set('#hostListenHost', (el) => { el.value = cfg.host ?? '127.0.0.1'; });
    set('#hostPort', (el) => {
        const auto = !Number(cfg.port);
        el.value = auto ? '' : String(cfg.port);
        el.placeholder = auto ? `自动（当前 ${st.port || '未监听'}）` : '端口（留空=自动）';
    });
    set('#hostMaxConnections', (el) => { el.value = String(Number(cfg.maxConnections) || 4); });
    /** 后端不回显明文，输入框恒为空：「留空=不改」 */
    set('#hostToken', (el) => {
        el.value = '';
        el.type = 'password';
        el.placeholder = cfg.tokenSet
            ? 'access token（已设置，留空=不改）'
            : 'access token（至少 16 位）';
    });
    // 保存/切页签后重新渲染：明文没了，复制按钮必须跟着消失（程序赋值不触发 input 事件）
    syncTokenCopy('#hostToken', '#btnHostCopyToken');
    const scopes = Array.isArray(cfg.scopes) ? cfg.scopes : [];
    set('#hostScopeMessage', (el) => { el.checked = scopes.includes('message'); });
    set('#hostForwardAll', (el) => { el.checked = cfg.forwardAll !== false; });
    set('#hostAllowRemote', (el) => { el.checked = Boolean(cfg.allowRemote); });
    set('#hostAllowManage', (el) => { el.checked = Boolean(cfg.allowManage); });
    const mc = cfg.mcp ?? {};
    const ms = d?.mcp ?? {};
    set('#mcpEnabled', (el) => { el.checked = Boolean(mc.enabled); });
    set('#mcpToolMode', (el) => { el.value = mc.toolMode || 'standard'; });
    set('#mcpConfirmMode', (el) => { el.value = mc.confirmMode || 'auto'; });
    set('#mcpScopeMessage', (el) => { el.checked = Array.isArray(mc.scopes) ? mc.scopes.includes('message') : true; });
    set('#mcpAllowManage', (el) => { el.checked = Boolean(mc.allowManage); });
    set('#mcpInheritToken', (el) => { el.checked = !mc.useOwnToken; });
    syncTokenCopy('#mcpToken', '#btnMcpCopyToken');
    set('#mcpToken', (el) => {
        el.value = '';
        el.placeholder = mc.useOwnToken ? 'MCP 专属 token（已设置，留空=不改）' : 'MCP 专属 token（留空则继承宿主 token）';
    });
    set('#mcpUrlHint', (el) => { el.textContent = ms?.running && ms?.url ? `运行中：${ms.url}` : (mc.enabled ? '已启用但未监听（检查 token 或端口占用）' : '未开启'); });
    /**
     * 总闸关着时「申请管理权限」不可勾：勾了也不会生效，
     * 让它可点只会让人以为权限已经开了。两层关系要在控件上看得出来。
     */
    set('#hostScopeManage', (el) => {
        el.disabled = !cfg.allowManage;
        el.checked = Boolean(cfg.allowManage) && scopes.includes('manage');
    });
    const label = HOST_STATE_TEXT[st.state] ?? st.state ?? '未知';
    set('#hostStateHint', (el) => {
        el.textContent = st.state === 'running'
            ? `${label} · 端口 ${st.port} · ${st.connections ?? 0} 个连接 · seq ${st.seq ?? 0}`
            : label;
    });
    const hint = $('#hostConnHint');
    if (hint) {
        if (st.state === 'running') {
            const h = st.host ?? '127.0.0.1';
            const base = `http://${h}:${st.port}`;
            const row = (k, v) => `
        <div style="display:flex;gap:8px;align-items:center;flex-wrap:wrap;margin-top:6px">
          <span class="hint" style="min-width:74px">${k}</span>
          <code style="word-break:break-all">${escapeHtml(v)}</code>
          <button class="btn small" data-copy="${escapeHtml(v)}">复制</button>
        </div>`;
            const granted = (st.scopes ?? []).join(' + ') || '—';
            hint.innerHTML =
                row('WebSocket', `ws://${h}:${st.port}/`) +
                    row('HTTP RPC', `${base}/rpc`) +
                    row('事件流', `${base}/events`) +
                    (cfg.tokenSet
                        ? '<div class="hint" style="margin-top:6px">令牌<b>已设置、不回显</b>'
                            + '（避免本机任意进程一条 GET 就抄走）：要给新客户端配就点「生成」，'
                            + '生成时会出现「复制」按钮，保存后自动消失；旧的保存后立即失效。'
                            + '<b>不要拼进地址</b>，用 Authorization 头或 access_token 参数</div>'
                        : '<div class="hint" style="margin-top:6px"><b>还没设 token</b>：客户端会被拒。点「生成」</div>') +
                    `<div class="hint" style="margin-top:6px">生效权限：${escapeHtml(granted)}` +
                    `　缓冲 ${Number(st.buffered ?? 0)} 条` +
                    `　调用 成功 ${Number(st.actions?.ok ?? 0)} / 失败 ${Number(st.actions?.fail ?? 0)}</div>` +
                    (st.online === false
                        ? '<div class="hint" style="margin-top:6px;color:var(--err)"><b>机器人本体没上线</b>：' +
                            '客户端能连上，但发消息、调官方接口会失败——先到「运行」页让它上线</div>'
                        : '');
        }
        else if (st.state === 'missing-deps') {
            hint.innerHTML = `<b>${escapeHtml(st.error || '缺依赖')}</b>` +
                '。到下面「依赖」卡装，装完会自动重连。';
        }
        else if (st.state === 'error') {
            /** 端口被系统保留 / 被占都不是缺依赖，别再一律让用户去装依赖 */
            hint.innerHTML = `<b>${escapeHtml(st.error || '没起来')}</b>`;
        }
        else {
            hint.textContent = '开启后这里会显示连接串和运行状态。';
        }
    }
    const capBody = $('#hostCapBody');
    const methods = Array.isArray(cap.methods) ? cap.methods : [];
    if (capBody) {
        capBody.innerHTML = methods.length
            ? methods.map((m) => `<tr>
          <td class="mono">${escapeHtml(m.name ?? '')}</td>
          <td><span class="badge${m.scope === 'manage' ? ' off' : m.scope === 'message' ? '' : ' on'}">${escapeHtml(m.scope ?? '')}</span></td>
          <td class="hint">${escapeHtml(m.desc ?? '')}</td>
        </tr>`).join('')
            : '<tr><td colspan="3" class="empty">协议还没就绪，开启后可见</td></tr>';
    }
    set('#hostCapHint', (el) => {
        el.textContent = `共 ${methods.length} 个方法 · roost-host/${cap.protocol ?? 1}` +
            ` · 已授权限 ${(cap.scopes ?? []).join('+') || '—'}`;
    });
}
export function renderOnebot(d) {
    const body = $('#onebotDepsBody');
    const hint = $('#onebotDepsHint');
    if (!body)
        return;
    /* ---------- 配置表单 ---------- */
    const cfg = d?.cfg ?? {};
    const st = d?.state ?? {};
    if ($('#onebotEnabled'))
        $('#onebotEnabled').checked = Boolean(cfg.enabled);
    if ($('#onebotHost'))
        $('#onebotHost').value = cfg.host ?? '127.0.0.1';
    if ($('#onebotPort')) {
        /**
         * 0 表示「自动分配」，但输入框里显示一个 0 会让人以为配错了。
         * 留空 + 占位符显示实际端口，比让人去猜 0 的含义好。
         */
        const auto = !Number(cfg.port);
        $('#onebotPort').value = auto ? '' : String(cfg.port);
        $('#onebotPort').placeholder = auto
            ? `自动（当前 ${st.port || '未监听'}）`
            : '端口（留空=自动）';
    }
    const pinBtn = $('#btnOnebotPinPort');
    if (pinBtn) {
        pinBtn.hidden = !(st.state === 'running' && !Number(cfg.port) && Number(st.port) > 0);
        pinBtn.dataset.port = String(st.port ?? '');
    }
    if ($('#onebotSelfUin'))
        $('#onebotSelfUin').value = cfg.selfUin ?? '';
    if ($('#onebotMode'))
        $('#onebotMode').value = cfg.mode ?? 'exclusive';
    if ($('#onebotToken')) {
        /**
         * **不回显**：后端只给「设过没有」（`tokenSet`）。
         *
         * 以前本机请求会给明文（为了复制到客户端），但面板没设 `accessKey` 时
         * 本机任何进程一条 GET 都能抄走它——那等于把「管理权限」降维成一个
         * 可复制的凭证。要复制给客户端就点「生成」换一个新的，旧的立刻失效。
         */
        $('#onebotToken').value = '';
        $('#onebotToken').type = 'password';
        $('#onebotToken').placeholder = cfg.tokenSet
            ? 'access token（已设置，留空=不改）'
            : 'access token（至少 16 位）';
    }
    syncTokenCopy('#onebotToken', '#btnOnebotCopyToken');
    /* ---------- 状态 ---------- */
    const stateHint = $('#onebotStateHint');
    const connHint = $('#onebotConnHint');
    const STATE_TEXT = {
        running: '运行中',
        disabled: '未开启',
        stopped: '已停止',
        'missing-deps': '缺依赖',
        error: '启动失败',
    };
    if (stateHint) {
        const label = STATE_TEXT[st.state] ?? st.state ?? '未知';
        const extra = st.state === 'running'
            ? ` · 端口 ${st.port}${Number(cfg.port) ? '' : '（自动分配）'} · ${st.connections ?? 0} 个连接`
            : '';
        stateHint.textContent = label + extra;
    }
    if (connHint) {
        if (st.state === 'running') {
            const host = st.host ?? '127.0.0.1';
            /**
             * **地址里不带 token**。
             *
             * 客户端（aurobot / NoneBot）都有独立的「令牌」输入框，令牌塞进 URL 会
             * 被截屏、被复制到聊天里、被日志记下来，泄漏面反而更大。
             * 这里只给干净的地址；token 本身**不回显**（见下面），要用就点「生成」换一个。
             */
            const wsUrl = `ws://${host}:${st.port}/`;
            const httpUrl = `http://${host}:${st.port}`;
            const row = (label, value) => `
        <div style="display:flex;gap:8px;align-items:center;flex-wrap:wrap;margin-top:6px">
          <span class="hint" style="min-width:74px">${label}</span>
          <code style="word-break:break-all">${escapeHtml(value)}</code>
          <button class="btn small" data-copy="${escapeHtml(value)}">复制</button>
        </div>`;
            const ids = st.ids ?? {};
            connHint.innerHTML =
                row('WebSocket', wsUrl) +
                    row('HTTP', httpUrl) +
                    (cfg.tokenSet
                        ? '<div class="hint" style="margin-top:6px">令牌<b>已设置、不回显</b>（避免本机任意进程一条 GET 就抄走）：'
                            + '要给新客户端配就点「生成」，生成时会出现「复制」按钮，保存后自动消失——旧的保存后立即失效</div>'
                        : '<div class="hint" style="margin-top:6px"><b>还没设 token</b>：客户端会被拒。点「生成」</div>') +
                    `<div class="hint" style="margin-top:6px">合成号：${Number(ids.synthUsers ?? 0)} 人 / ${Number(ids.synthGroups ?? 0)} 群` +
                    `　动作：成功 ${Number(st.actions?.ok ?? 0)} / 失败 ${Number(st.actions?.fail ?? 0)}</div>` +
                    (st.online === false
                        ? `<div class="hint" style="margin-top:6px;color:var(--err)"><b>机器人本体没上线</b>` +
                            `${st.botError ? `（${escapeHtml(st.botError)}）` : ''}：客户端能连上，但发消息会失败——先到「运行」页让它上线</div>`
                        : '') +
                    (st.selfOpenidBound ? '' : '<div class="hint" style="margin-top:6px"><b>机器人自己的 openid 没绑</b>：已按「过滤所有机器人消息」处理，避免自激</div>') +
                    /**
                     * `forwardAll` 只承诺「收到的都推」。群主没给这个群开「接收所有消息」时，
                     * 非 @ 的群聊根本到不了框架——不写清楚的话，用户会以为是 OneBot 这边丢了。
                     *
                     * 判据只能用「见过非 @ 的群消息没有」（`upstream.groupAll`）：那个开关在
                     * 群主的手机 QQ 里，配置和接口都查不到，不能靠 intents 猜。
                     */
                    (st.upstream && st.upstream.groupAll === false && cfg.forwardAll !== false
                        ? '<div class="hint" style="margin-top:6px"><b>只收得到 @ 机器人的群消息</b>：'
                            + '群主还没给这个群开「接收全量消息」（最新版手机 QQ → 群成员列表点机器人）。'
                            + '这与 intents 无关——全量事件同样走「群聊与私聊」（1<<25），本机已订阅；'
                            + '群主开完之后普通群聊才会到达框架</div>'
                        : '');
        }
        else if (st.state === 'missing-deps' || st.state === 'error') {
            connHint.innerHTML = `<b>${escapeHtml(st.error || '没起来')}</b>`;
        }
        else {
            connHint.textContent = '开启后这里会显示连接串和运行状态。';
        }
    }
    /* ---------- 依赖 ---------- */
    const pkgs = d?.deps?.packages ?? {};
    const rows = Object.entries(pkgs).map(([name, p]) => {
        const ok = Boolean(p.resolvable);
        const badge = ok
            ? '<span class="badge on">已安装</span>'
            : p.required
                ? '<span class="badge off">未安装·必需</span>'
                : '<span class="badge">未安装·可选</span>';
        const action = ok
            ? `<button class="btn small" data-remove="${escapeHtml(name)}">卸载</button>`
            : `<button class="btn small primary" data-install="${escapeHtml(name)}">一键安装</button>`;
        /**
         * 系统 PATH 里那份 ffmpeg 单独提示：托管目录里没有时才提——有的话
         * 二进制路径已经显示出来了，再提一句只是噪音。提它是因为能省 62MB。
         */
        const sysHint = !ok && p.system
            ? `<div class="hint" style="color:var(--ok)">系统里已有：<code>${escapeHtml(p.system)}</code></div>`
            : '';
        return `<tr>
      <td class="mono">${escapeHtml(name)}</td>
      <td>${escapeHtml(p.desc ?? '')}<div class="hint">${escapeHtml(p.size ?? '')}</div>${sysHint}</td>
      <td>${badge}</td>
      <td class="mono">${escapeHtml(p.version || '—')}</td>
      <td>${action}</td>
    </tr>`;
    });
    body.innerHTML = rows.join('') || '<tr><td colspan="5" class="empty">没有依赖声明</td></tr>';
    if (!hint)
        return;
    /**
     * 「这次安装实际会走哪个源」。
     *
     * 下拉框只显示用户存的选择（跟随系统 / npmmirror / 官方 / 自定义）；
     * 选了「跟随系统」时真正生效的可能是环境变量或 `.npmrc`，用户看不到。
     * 装不上要换源的时候，得先知道自己现在在哪个源上。
     */
    const reg = d?.deps?.registry ?? {};
    const REG_FROM = {
        explicit: '本次请求指定',
        config: '面板设置',
        env: '环境变量 npm_config_registry',
        npmrc: '.npmrc',
        default: '默认',
    };
    const regName = (reg.presets ?? []).find((x) => x.url && x.url === reg.url)?.name ?? reg.url ?? '—';
    const regLine = `安装源：<code>${escapeHtml(regName)}</code>` +
        (reg.source && reg.source !== 'default' ? `（来自${REG_FROM[reg.source] ?? reg.source}）` : '');
    /**
     * 下拉框补一次值。
     *
     * `syncNpmRegistry()` 平时由「插件」页的 `loadMirrorBar()` 驱动；用户直接
     * 进「外接」页时它没跑过，下拉会停在默认的「跟随系统」，而实际可能早就
     * 选了 npmmirror。以接口返回的实际源为准补一次——**只补一次**，
     * 之后不再覆盖用户正在改的选择。
     */
    if (!state.NPM_CARD_BACKFILLED && reg.url) {
        state.NPM_CARD_BACKFILLED = true;
        syncNpmRegistry(npmChoiceFromRegistry(reg));
    }
    if (d?.deps?.ready) {
        hint.innerHTML =
            `依赖已就绪，装在 <code>${escapeHtml(d?.deps?.dir ?? '')}</code>` +
                '（宿主协议与 OneBot 共用这一份）' +
                `<br>${regLine}`;
    }
    else {
        const missing = (d?.deps?.missing ?? []).join('、') || '—';
        hint.innerHTML =
            `还缺：<b>${escapeHtml(missing)}</b>。装不上时可以手动执行：` +
                `<code>${escapeHtml(d?.manual ?? '')}</code>` +
                `<br>${regLine}　装不上先换个源再试` +
                /**
                 * 内置包这条路要说出来：用户遇到「npm 装不上」时，最想知道的是
                 * 「还有没有别的办法」，而不是再换一次源。
                 */
                '<br>npm 走不通时会自动改用<b>市场内置包</b>（ws / silk-wasm，直接解包，不需要 npm）';
    }
    /* ---------- 能力矩阵 ---------- */
    const capBody = $('#onebotCapBody');
    const capHint = $('#onebotCapHint');
    const cap = d?.capability;
    if (capBody && Array.isArray(cap?.list)) {
        const LEVEL = {
            support: ['badge on', '支持'],
            degrade: ['badge', '降级'],
            unsupported: ['badge off', '不支持'],
        };
        capBody.innerHTML = cap.list
            .map((c) => {
            const [cls, text] = LEVEL[c.level] ?? ['badge', c.level];
            const why = c.why || c.note || '';
            return `<tr>
          <td class="mono">${escapeHtml(c.name)}</td>
          <td><span class="${cls}">${text}</span></td>
          <td class="hint">${escapeHtml(why)}</td>
        </tr>`;
        })
            .join('');
    }
    if (capHint && cap?.summary) {
        capHint.textContent =
            `共 ${cap.list.length} 项：支持 ${cap.summary.support} · 降级 ${cap.summary.degrade}` +
                ` · 不支持 ${cap.summary.unsupported}`;
    }
}
export async function onebotDepsAction(kind, name, btn) {
    const label = btn?.textContent;
    if (btn) {
        btn.disabled = true;
        btn.textContent = kind === 'install' ? '安装中…' : '卸载中…';
    }
    /** 装/卸之后上一次的检查结论就不作数了，先撤掉，别让人对着旧结果判断 */
    const check = $('#onebotDepsCheck');
    if (check)
        check.hidden = true;
    try {
        const r = await api(`/api/ext/deps/${kind}`, {
            method: 'POST',
            body: JSON.stringify({ packages: [name] }),
        });
        /**
         * 后端把「安装没成功」包在 HTTP 200 + {ok:false, error} 里返回（为了不破坏
         * 老客户端的状态码契约），api() 只在非 2xx 才抛。所以这里必须主动看 ok，
         * 否则装不上时面板一声不吭——正是那次「ws 装不上且无报错」的根因之一。
         */
        if (r && r.ok === false) {
            const hint = $('#onebotDepsHint');
            if (hint)
                hint.innerHTML = `失败：${escapeHtml(r.error || '未知原因')}`;
        }
        else if (Array.isArray(r?.fromMirror) && r.fromMirror.length) {
            /**
             * 走的是市场内置包：必须说出来。
             *
             * npm 那条路已经失败过一次（否则不会回退），用户下次再点「安装」还会
             * 遇到同样的问题；不写明来源，他只会以为「刚才那一下碰巧成了」。
             */
            const hint = $('#onebotDepsHint');
            const list = r.fromMirror.map((x) => `${x.name}@${x.version}`).join('、');
            if (hint) {
                hint.innerHTML = `npm 没装上，已改用<b>市场内置包</b>：<code>${escapeHtml(list)}</code>`
                    + '（装入后功能一致，只是不走 npm）';
            }
        }
    }
    catch (e) {
        const hint = $('#onebotDepsHint');
        if (hint)
            hint.innerHTML = `失败：${escapeHtml(e.message)}`;
    }
    finally {
        if (btn) {
            btn.disabled = false;
            btn.textContent = label;
        }
        await loadOnebot();
    }
}
/**
 * 手动检查：**只验不装**。
 *
 * 面板上那排「已安装」是文件系统层面的判断——`require.resolve` 过了就算过。
 * 但文件被杀毒隔离、平台子包放错架构（x64 机器装了 ia32）、下到一半断电，
 * 这几种全都照样显示「已安装」，直到用户发第一条语音才炸。
 *
 * 后端这条路径会真 `require` 一次、真跑一次 `ffmpeg -version`，专门抓这种
 * 半坏状态。ffmpeg 是可选依赖，所以「没装」不算故障，只有「找到了但跑不起来」
 * 才算。
 */
export async function onebotDepsVerify(btn) {
    const out = $('#onebotDepsCheck');
    const label = btn?.textContent;
    if (btn) {
        btn.disabled = true;
        btn.textContent = '检查中…';
    }
    if (out) {
        out.hidden = false;
        out.textContent = '正在检查（会真加载模块、跑一次 ffmpeg -version）…';
    }
    try {
        const r = await api('/api/ext/deps/verify', { method: 'POST', body: JSON.stringify({}) });
        const ff = r.ffmpeg ?? {};
        const ffText = ff.ok
            ? `ffmpeg 可用（${ff.source === 'system' ? '系统 PATH' : '托管目录'}：`
                + `<code>${escapeHtml(ff.path)}</code>）`
            : ff.path
                ? `<b>ffmpeg 找到了但跑不起来</b>：${escapeHtml(ff.error || '')}`
                : 'ffmpeg 没装（可选，发 mp3/ogg 语音才需要）';
        const stat = [
            (r.checked ?? []).length ? `已验 ${(r.checked ?? []).length} 项` : '',
            (r.missing ?? []).length ? `未安装 ${(r.missing ?? []).length} 项` : '',
        ].filter(Boolean).join(' · ');
        /** 「找到了但跑不起来」是真故障；「没装」只是没装 */
        const broken = !r.ok || Boolean(ff.path && !ff.ok);
        if (out) {
            out.innerHTML = broken
                ? `<span class="badge off">有问题</span> ${escapeHtml((r.errors ?? []).join('；') || '见下')}`
                    + `<br>${ffText}`
                : `<span class="badge on">通过</span> ${escapeHtml(stat)}<br>${ffText}`;
        }
    }
    catch (e) {
        if (out)
            out.innerHTML = `检查失败：${escapeHtml(e.message)}`;
    }
    finally {
        if (btn) {
            btn.disabled = false;
            btn.textContent = label;
        }
    }
}
$('#btnOnebotCheckDeps')?.addEventListener('click', (e) => onebotDepsVerify(e.currentTarget));
$('#btnOnebotReloadDeps')?.addEventListener('click', loadOnebot);
$('#btnOnebotReload')?.addEventListener('click', loadOnebot);
/**
 * 能力表展开/收起。
 *
 * 之前用原生 `<details>` + `list-style:none`，箭头被隐藏后整块看着像纯文本，
 * 点了没反应——不是没实现，是**看不出来能点**。换成显式按钮，行为一眼可见。
 */
$('#btnOnebotCapToggle')?.addEventListener('click', () => {
    const wrap = $('#onebotCapWrap');
    const btn = $('#btnOnebotCapToggle');
    if (!wrap || !btn)
        return;
    wrap.hidden = !wrap.hidden;
    btn.textContent = wrap.hidden ? '展开' : '收起';
});
/** 连接串一键复制：外接页上下两半都有连接串，共用一份逻辑 */
export function bindCopyHint(selector) {
    $(selector)?.addEventListener('click', async (e) => {
        const btn = e.target.closest('[data-copy]');
        if (!btn)
            return;
        const text = btn.dataset.copy ?? '';
        const old = btn.textContent;
        try {
            await navigator.clipboard.writeText(text);
            btn.textContent = '已复制';
        }
        catch {
            // 剪贴板被拒：选中那段 code，让用户 Ctrl+C
            const code = btn.parentElement?.querySelector('code');
            if (code) {
                const range = document.createRange();
                range.selectNodeContents(code);
                const sel = window.getSelection();
                sel.removeAllRanges();
                sel.addRange(range);
            }
            btn.textContent = '按 Ctrl+C';
        }
        setTimeout(() => {
            btn.textContent = old;
        }, 1400);
    });
}
bindCopyHint('#onebotConnHint');
bindCopyHint('#hostConnHint');
export const onebotTokenInput = () => $('#onebotToken');
/**
 * 「复制」按钮只在**输入框里真的有明文**时存在。
 *
 * 后端不回显（面板没设 accessKey 时，本机任意进程一条 GET 就能抄走），
 * 所以输入框平时恒为空，常驻一个「复制」只会是永远点不动的死按钮。
 * 点「生成」是唯一拿到明文的时刻：那一刻按钮出现，用户复制、保存；
 * 保存后 `loadOnebot()` 重新渲染把输入框清空，按钮随之消失。
 * 显隐由输入框内容驱动，不另存状态，就不会出现「按钮还在但没东西可复制」。
 */
export function syncTokenCopy(inputId, btnId) {
    const input = $(inputId);
    const btn = $(btnId);
    if (input && btn)
        btn.hidden = !input.value;
}
/** 一组 token 输入框的复制按钮：点击复制，写不进剪贴板就退化成 Ctrl+C */
export function bindTokenCopy(inputId, btnId, hintId) {
    const input = $(inputId);
    const btn = $(btnId);
    if (!input || !btn)
        return;
    input.addEventListener('input', () => syncTokenCopy(inputId, btnId));
    btn.addEventListener('click', async () => {
        const val = input.value;
        if (!val)
            return;
        const hint = $(hintId);
        try {
            await navigator.clipboard.writeText(val);
            if (hint)
                hint.innerHTML = 'token 已复制到剪贴板，<b>填到客户端</b>后记得点「保存并应用」。';
        }
        catch {
            // 非安全上下文 / 权限被拒：明文已经在输入框里，选中让用户自己按 Ctrl+C
            input.type = 'text';
            input.select();
            if (hint)
                hint.innerHTML = '浏览器不允许写剪贴板，已选中，<b>按 Ctrl+C 复制</b>。';
        }
    });
    syncTokenCopy(inputId, btnId);
}
bindTokenCopy('#onebotToken', '#btnOnebotCopyToken', '#onebotConnHint');
bindTokenCopy('#hostToken', '#btnHostCopyToken', '#hostConnHint');
bindTokenCopy('#mcpToken', '#btnMcpCopyToken', '#mcpHint');
/** 生成 token：48 位十六进制，够长且没有 URL 特殊字符 */
$('#btnOnebotGenToken')?.addEventListener('click', () => {
    const bytes = new Uint8Array(24);
    crypto.getRandomValues(bytes);
    const token = [...bytes].map((b) => b.toString(16).padStart(2, '0')).join('');
    const input = onebotTokenInput();
    const hint = $('#onebotConnHint');
    if (input) {
        input.value = token;
        input.type = 'text'; // 刚生成的一定要看得见
        input.select(); // 剪贴板不可用时，供用户按 Ctrl+C
    }
    syncTokenCopy('#onebotToken', '#btnOnebotCopyToken');
    if (hint) {
        hint.innerHTML = '已生成，<b>点「复制」</b>填到客户端，再点「保存并应用」；旧 token 保存后立即失效。';
    }
});
/** 清除：等于把门拆了，必须同时关掉监听（后端也会这么做） */
$('#btnOnebotClearToken')?.addEventListener('click', async () => {
    const ok = await confirmDialog({
        title: '清除 access token',
        message: '清除后兼容模式会<b>自动关闭</b>，已连接的客户端会断开。要重新用就再生成一个。',
        okText: '清除',
        danger: true,
    });
    if (!ok)
        return;
    const hint = $('#onebotConnHint');
    try {
        await api('/api/onebot', { method: 'PUT', body: JSON.stringify({ token: null }) });
        await loadOnebot();
        if (hint)
            hint.innerHTML = 'token 已清除，兼容模式已关闭。';
    }
    catch (e) {
        if (hint)
            hint.innerHTML = `<b>${escapeHtml(e.message)}</b>`;
    }
});
$('#btnOnebotSave')?.addEventListener('click', async () => {
    const btn = $('#btnOnebotSave');
    const hint = $('#onebotConnHint');
    const body = {
        enabled: Boolean($('#onebotEnabled')?.checked),
        host: ($('#onebotHost')?.value ?? '').trim() || '127.0.0.1',
        port: Number($('#onebotPort')?.value) || 0,
        selfUin: ($('#onebotSelfUin')?.value ?? '').trim(),
        mode: $('#onebotMode')?.value ?? 'exclusive',
    };
    const token = ($('#onebotToken')?.value ?? '').trim();
    if (token)
        body.token = token;
    if (btn)
        btn.disabled = true;
    try {
        const r = await api('/api/onebot', { method: 'PUT', body: JSON.stringify(body) });
        await loadOnebot();
        if (r?.warning && hint)
            hint.innerHTML = `<b>${escapeHtml(r.warning)}</b>`;
    }
    catch (e) {
        if (hint)
            hint.innerHTML = `<b>${escapeHtml(e.message)}</b>`;
    }
    finally {
        if (btn)
            btn.disabled = false;
    }
});
/**
 * 「固定为当前端口」：自动分配是按 botId 哈希算的，本来就稳定，
 * 但有人就是想要一个写死的端口（反代、防火墙放行）。点一下写回配置即可。
 */
$('#btnOnebotPinPort')?.addEventListener('click', async () => {
    const btn = $('#btnOnebotPinPort');
    const hint = $('#onebotConnHint');
    const port = Number(btn?.dataset.port) || 0;
    if (!port)
        return;
    if (btn)
        btn.disabled = true;
    try {
        await api('/api/onebot', { method: 'PUT', body: JSON.stringify({ port }) });
        await loadOnebot();
        if (hint)
            hint.innerHTML = `端口已固定为 <b>${port}</b>`;
    }
    catch (e) {
        if (hint)
            hint.innerHTML = `<b>${escapeHtml(e.message)}</b>`;
    }
    finally {
        if (btn)
            btn.disabled = false;
    }
});
$('#onebotDepsBody')?.addEventListener('click', (e) => {
    const ins = e.target.closest('[data-install]');
    const rem = e.target.closest('[data-remove]');
    if (ins)
        onebotDepsAction('install', ins.dataset.install, ins);
    else if (rem)
        onebotDepsAction('remove', rem.dataset.remove, rem);
});
/* ---------------- 插件依赖（共享存储） ---------------- */
$('#btnPluginDepsReload')?.addEventListener('click', () => loadPluginDeps());
$('#btnPluginDepsCheck')?.addEventListener('click', async (e) => {
    const btn = e.currentTarget;
    const old = btn.textContent;
    btn.disabled = true;
    btn.textContent = '检查中…';
    try {
        await api('/api/deps/check', { method: 'POST', body: JSON.stringify({}) });
    }
    catch (err) {
        const summary = $('#pluginDepsSummary');
        if (summary)
            summary.innerHTML = `<b>${escapeHtml(err.message)}</b>`;
    }
    finally {
        btn.disabled = false;
        btn.textContent = old;
        await loadPluginDeps();
    }
});
$('#pluginDepsBody')?.addEventListener('click', (e) => {
    const chk = e.target.closest('[data-dep-check]');
    const rep = e.target.closest('[data-dep-repair]');
    if (chk)
        pluginDepsAction('check', chk.dataset.depCheck, chk);
    else if (rep)
        pluginDepsAction('repair', rep.dataset.depRepair, rep);
});
/* ---------------- 宿主协议：表单与按钮 ---------------- */
export const hostTokenInput = () => $('#hostToken');
/** 同 OneBot：生成时明文显示 + 选中，复制按钮随之出现 */
$('#btnMcpGenToken')?.addEventListener('click', () => {
    const bytes = new Uint8Array(24);
    crypto.getRandomValues(bytes);
    const token = [...bytes].map((b) => b.toString(16).padStart(2, '0')).join('');
    const input = $('#mcpToken');
    const hint = $('#mcpHint');
    const inh = $('#mcpInheritToken');
    if (inh)
        inh.checked = false;
    if (input) {
        input.value = token;
        input.type = 'text';
        input.select();
    }
    syncTokenCopy('#mcpToken', '#btnMcpCopyToken');
    if (hint) {
        hint.innerHTML = '已生成，<b>点「复制」</b>填到客户端，再点「保存并应用 MCP」；旧 token 保存后立即失效。';
    }
});
$('#btnMcpSave')?.addEventListener('click', async () => {
    const hint = $('#mcpHint');
    const scopes = ['read'];
    if ($('#mcpScopeMessage')?.checked)
        scopes.push('message');
    const mcpBody = {
        enabled: Boolean($('#mcpEnabled')?.checked),
        toolMode: $('#mcpToolMode')?.value || 'standard',
        confirmMode: $('#mcpConfirmMode')?.value || 'auto',
        scopes,
        allowManage: Boolean($('#mcpAllowManage')?.checked),
    };
    const tok = String($('#mcpToken')?.value || '').trim();
    if (tok)
        mcpBody.token = tok;
    else if ($('#mcpInheritToken')?.checked)
        mcpBody.token = null;
    try {
        const r = await api('/api/host', { method: 'PUT', body: JSON.stringify({ mcp: mcpBody }) });
        await loadOnebot();
        if (hint)
            hint.textContent = `已生效${r?.mcp?.url ? '：' + r.mcp.url : ''}`;
    }
    catch (e) {
        if (hint)
            hint.textContent = `保存失败：${e.message}`;
    }
});
/* ---------------- 外接页子页签：宿主协议 / MCP 服务 / OneBot v11 / 依赖 ---------------- */
/**
 * 顶部切换外接方式：只切各 pane 的 hidden 与按钮状态，不重新请求后端
 * （进外接页时 loadOnebot 已一次把宿主协议、MCP、OneBot、依赖状态都拉回来）。
 * 属性用 data-ext-subtab / data-ext-pane，不用 data-tab —— 后者会被全局 activateTab 当成主导航。
 */
export function setExtSubtab(which) {
    const want = ['host', 'mcp', 'onebot', 'deps'].includes(which) ? which : 'host';
    $$('[data-ext-pane]').forEach((p) => {
        p.hidden = p.dataset.extPane !== want;
    });
    $$('[data-ext-subtab]').forEach((b) => {
        const on = b.dataset.extSubtab === want;
        b.classList.toggle('active', on);
        b.setAttribute('aria-selected', on ? 'true' : 'false');
    });
}
$$('[data-ext-subtab]').forEach((btn) => {
    btn.addEventListener('click', () => {
        setExtSubtab(btn.dataset.extSubtab || 'host');
        // 各外接方式内容高度不同：切页签后回到顶部，避免停在半截或浏览器把滚动位置夹到新页底
        window.scrollTo({ top: 0 });
    });
});
$('#btnHostGenToken')?.addEventListener('click', () => {
    const bytes = new Uint8Array(24);
    crypto.getRandomValues(bytes);
    const token = [...bytes].map((b) => b.toString(16).padStart(2, '0')).join('');
    const input = hostTokenInput();
    const hint = $('#hostConnHint');
    if (input) {
        input.value = token;
        input.type = 'text';
        input.select();
    }
    syncTokenCopy('#hostToken', '#btnHostCopyToken');
    if (hint) {
        hint.innerHTML = '已生成，<b>点「复制」</b>填到客户端，再点「保存并应用」；旧 token 保存后立即失效。';
    }
});
$('#btnHostClearToken')?.addEventListener('click', async () => {
    const ok = await confirmDialog({
        title: '清除宿主协议 token',
        message: '清除后宿主协议会<b>自动关闭</b>，已连接的客户端会断开。要重新用就再生成一个。',
        okText: '清除',
        danger: true,
    });
    if (!ok)
        return;
    const hint = $('#hostConnHint');
    try {
        await api('/api/host', { method: 'PUT', body: JSON.stringify({ token: null }) });
        await loadOnebot();
        if (hint)
            hint.innerHTML = 'token 已清除，宿主协议已关闭。';
    }
    catch (e) {
        if (hint)
            hint.innerHTML = `<b>${escapeHtml(e.message)}</b>`;
    }
});
/**
 * 总闸与 scope 联动：打开总闸就顺手勾上 manage scope，关掉就取消。
 * 让用户勾两次才能开一个权限，只会造成「明明开了却还是 403」的困惑。
 */
$('#hostAllowManage')?.addEventListener('change', () => {
    const on = Boolean($('#hostAllowManage')?.checked);
    const scope = $('#hostScopeManage');
    if (!scope)
        return;
    scope.disabled = !on;
    scope.checked = on;
});
$('#btnHostCapToggle')?.addEventListener('click', () => {
    const wrap = $('#hostCapWrap');
    const btn = $('#btnHostCapToggle');
    if (!wrap || !btn)
        return;
    wrap.hidden = !wrap.hidden;
    btn.textContent = wrap.hidden ? '展开' : '收起';
});
$('#btnHostReload')?.addEventListener('click', loadOnebot);
$('#btnHostSave')?.addEventListener('click', async () => {
    const btn = $('#btnHostSave');
    const hint = $('#hostConnHint');
    const scopes = ['read'];
    if ($('#hostScopeMessage')?.checked)
        scopes.push('message');
    if ($('#hostScopeManage')?.checked && $('#hostAllowManage')?.checked)
        scopes.push('manage');
    const body = {
        enabled: Boolean($('#hostEnabled')?.checked),
        host: ($('#hostListenHost')?.value ?? '').trim() || '127.0.0.1',
        port: Number($('#hostPort')?.value) || 0,
        scopes,
        allowManage: Boolean($('#hostAllowManage')?.checked),
        forwardAll: Boolean($('#hostForwardAll')?.checked),
        allowRemote: Boolean($('#hostAllowRemote')?.checked),
        maxConnections: Number($('#hostMaxConnections')?.value) || 4,
    };
    const token = (hostTokenInput()?.value ?? '').trim();
    if (token)
        body.token = token;
    if (btn)
        btn.disabled = true;
    try {
        const r = await api('/api/host', { method: 'PUT', body: JSON.stringify(body) });
        await loadOnebot();
        if (r?.warning && hint)
            hint.innerHTML = `<b>${escapeHtml(r.warning)}</b>`;
    }
    catch (e) {
        if (hint)
            hint.innerHTML = `<b>${escapeHtml(e.message)}</b>`;
    }
    finally {
        if (btn)
            btn.disabled = false;
    }
});
/* ---------------- 身份（QQ号 / 群号 ↔ openid） ---------------- */
/**
 * 为什么这一页存在：openid 是「每个 AppID 一套」的，换机器人就全变；
 * 号码不会变，但官方没有任何查询接口。只能人工指认一次。
 *
 * 页面数据来自三处，缺一样管理员就认不出「这是谁」：
 *   identity.json  已绑的号码（跨机器人共享）
 *   stats.db       这人活跃吗、说了多少条
 *   events 账本    最近说过什么（认人最快的一条线索）
 * 后两者关掉时对应列留空，页面照常能用——**不能白屏**。
 */
export async function loadIdentity() {
    const ub = $('#identUserBody');
    const gb = $('#identGroupBody');
    try {
        const d = await api('/api/identity');
        renderIdentity(d);
    }
    catch (e) {
        const msg = `<tr><td colspan="5" class="empty">加载失败: ${escapeHtml(e.message)}</td></tr>`;
        if (ub)
            ub.innerHTML = msg;
        if (gb)
            gb.innerHTML = '<tr><td colspan="3" class="empty">加载失败</td></tr>';
    }
}
/** 这只鸟下「当前生效」的那条 claim：按 lastSeenAt 取最新，相等时后追加的优先 */
export function currentClaim(rec, botId) {
    let best = null;
    for (const c of rec?.claims ?? []) {
        if (c.state !== 'active' || String(c.botId ?? '') !== String(botId ?? ''))
            continue;
        if (!best || (c.lastSeenAt || 0) >= (best.lastSeenAt || 0))
            best = c;
    }
    return best;
}
export function renderIdentity(d) {
    const botId = d?.bot ?? '';
    const users = d?.unresolved?.users ?? [];
    const groups = d?.unresolved?.groups ?? [];
    /* ---- 未识别的人 ---- */
    const ub = $('#identUserBody');
    if (ub) {
        ub.innerHTML = users.length
            ? users
                .map((u) => {
                const said = (u.recent ?? []).at(-1);
                const where = (u.chats ?? [])
                    .slice(0, 2)
                    .map((c) => escapeHtml(c.name || shortId(c.chatId)))
                    .join('、');
                const tail = [
                    where ? `<b>${where}</b>` : '',
                    said ? escapeHtml(String(said.content ?? '').slice(0, 40)) : '',
                ]
                    .filter(Boolean)
                    .join(' · ');
                return `<tr data-openid="${escapeHtml(u.userId)}">
              <td title="${escapeHtml(u.userId)}">${labelWithId(u.name, u.userId)}</td>
              <td>${u.lastSeen ? fmtAgo(u.lastSeen) : '-'}</td>
              <td>${u.messages || 0}</td>
              <td>${tail || '<span class="hint">还没有记录</span>'}</td>
              <td>
                <input class="ident-uin" placeholder="QQ号" inputmode="numeric" style="width:96px">
                <button class="btn small primary ident-bind">绑定</button>
                <div class="hint ident-err" hidden></div>
              </td>
            </tr>`;
            })
                .join('')
            : '<tr><td colspan="5" class="empty">都认出来了。新来的人说过话之后会出现在这里。</td></tr>';
    }
    /* ---- 未识别的群 ---- */
    const gb = $('#identGroupBody');
    if (gb) {
        gb.innerHTML = groups.length
            ? groups
                .map((g) => `<tr data-group="${escapeHtml(g.groupOpenid)}">
              <td title="${escapeHtml(g.groupOpenid)}">${labelWithId(g.name, g.groupOpenid)}</td>
              <td>${g.lastActiveAt ? fmtAgo(g.lastActiveAt) : '-'}</td>
              <td>
                <input class="ident-uin" placeholder="群号" inputmode="numeric" style="width:96px">
                <button class="btn small primary ident-bind">绑定</button>
                <div class="hint ident-err" hidden></div>
              </td>
            </tr>`)
                .join('')
            : '<tr><td colspan="3" class="empty">都认出来了。</td></tr>';
    }
    /* ---- 已绑定 ---- */
    const bb = $('#identBoundBody');
    if (bb) {
        const all = [...(d?.users ?? []), ...(d?.groups ?? [])];
        bb.innerHTML = all.length
            ? all
                .map((rec) => {
                const isGroup = rec.kind === 'group';
                const uin = isGroup ? rec.groupUin : rec.uin;
                const mine = currentClaim(rec, botId);
                const active = (rec.claims ?? []).filter((c) => c.state === 'active');
                const last = active.reduce((a, c) => Math.max(a, c.lastSeenAt || 0), 0);
                const off = rec.status === 'disabled' ? ' <span class="badge off">已停用</span>' : '';
                return `<tr data-kind="${rec.kind}" data-uin="${escapeHtml(uin)}">
              <td>${isGroup ? '群' : '人'}${off}</td>
              <td class="mono" data-copy="${escapeHtml(uin)}" title="点一下复制">${escapeHtml(uin)}</td>
              <td class="mono"${mine ? ` data-copy="${escapeHtml(mine.openid)}" title="点一下复制完整 openid"` : ` title="${escapeHtml(mine?.openid ?? '')}"`}>${mine ? escapeHtml(shortId(mine.openid)) : '<span class="badge off">这只鸟没绑</span>'}</td>
              <td>${active.length} 条</td>
              <td>${last ? fmtAgo(last) : '-'}</td>
              <td><button class="btn small danger ident-unbind">解绑</button></td>
            </tr>`;
            })
                .join('')
            : '<tr><td colspan="6" class="empty">还没有绑定。从上面两张表里认一个，填上号码就行。</td></tr>';
    }
    const hint = $('#identBoundHint');
    if (hint) {
        const n = (d?.users?.length ?? 0) + (d?.groups?.length ?? 0);
        hint.textContent = `跨机器人共享（${n} 条）。解绑只影响当前这只鸟，旧记录留痕不删。`;
    }
}
/** 绑定：409 时问一句要不要改绑（force） */
export async function identBind({ kind, uin, openid, btn }) {
    const errBox = btn.parentElement.querySelector('.ident-err');
    const showErr = (m) => {
        if (!errBox)
            return;
        errBox.hidden = false;
        errBox.textContent = m;
    };
    if (!/^\d{5,12}$/.test(uin)) {
        showErr('号码要 5–12 位数字');
        return;
    }
    btn.disabled = true;
    if (errBox)
        errBox.hidden = true;
    try {
        await api('/api/identity/bind', {
            method: 'POST',
            body: JSON.stringify({ kind, uin, openid }),
        });
        await loadIdentity();
        return;
    }
    catch (e) {
        const msg = String(e.message ?? '');
        /**
         * 409 = 这个 openid 已经绑到别的号码上了。
         * 这不是错误，是「管理员改主意了」——问一句，确认后带 force 重发，
         * 旧号码那条 claim 会被标成失效（留痕不删）。
         */
        if (msg.includes('已经绑到')) {
            const ok = await confirmDialog({
                title: '这个 openid 已经有主了',
                message: `${escapeHtml(msg)}<br><br>` +
                    `继续的话，旧号码上这条 openid 会被标成失效（<b>记录保留</b>），` +
                    `然后绑到 <b>${escapeHtml(uin)}</b>。`,
                okText: '改绑',
                danger: true,
            });
            if (ok) {
                try {
                    await api('/api/identity/bind', {
                        method: 'POST',
                        body: JSON.stringify({ kind, uin, openid, force: true }),
                    });
                    await loadIdentity();
                    return;
                }
                catch (e2) {
                    showErr(String(e2.message ?? '改绑失败'));
                }
            }
        }
        else {
            showErr(msg || '绑定失败');
        }
        btn.disabled = false;
    }
}
$('#btnIdentReload')?.addEventListener('click', loadIdentity);
/** 两张「未识别」表用同一套委托：表格每次整块重建，逐行绑事件会丢 */
for (const id of ['#identUserBody', '#identGroupBody']) {
    $(id)?.addEventListener('click', (e) => {
        const btn = e.target.closest('.ident-bind');
        if (!btn)
            return;
        const tr = btn.closest('tr');
        const input = tr.querySelector('.ident-uin');
        const isGroup = tr.hasAttribute('data-group');
        identBind({
            kind: isGroup ? 'group' : 'user',
            uin: String(input?.value ?? '').trim(),
            openid: isGroup ? tr.dataset.group : tr.dataset.openid,
            btn,
        });
    });
    // 回车即绑定：填个号码还要去点按钮太别扭
    $(id)?.addEventListener('keydown', (e) => {
        if (e.key !== 'Enter')
            return;
        const input = e.target.closest('.ident-uin');
        if (!input)
            return;
        input.closest('tr')?.querySelector('.ident-bind')?.click();
    });
}
$('#identBoundBody')?.addEventListener('click', async (e) => {
    const btn = e.target.closest('.ident-unbind');
    if (!btn)
        return;
    const tr = btn.closest('tr');
    const kind = tr.dataset.kind;
    const uin = tr.dataset.uin;
    const ok = await confirmDialog({
        title: '解绑',
        message: `把 <b>${escapeHtml(uin)}</b> 在当前这只鸟上的绑定解掉？<br><br>` +
            `只是这条不再生效，<b>记录和旧 openid 都留着</b>——别的时候换回来还能用。`,
        okText: '解绑',
        danger: true,
    });
    if (!ok)
        return;
    btn.disabled = true;
    try {
        await api('/api/identity/unbind', {
            method: 'POST',
            body: JSON.stringify({ kind, uin }),
        });
        await loadIdentity();
    }
    catch (err) {
        btn.disabled = false;
        btn.parentElement.innerHTML = `<span class="hint">${escapeHtml(err.message ?? '解绑失败')}</span>`;
    }
});
/* ---------------- 日志 ---------------- */
export const logView = $('#logView');
export const LEVEL_ORDER = { debug: 10, info: 20, warn: 30, error: 40 };
export const LEVEL_LABEL = { debug: 'DEBUG', info: 'INFO', warn: 'WARN', error: 'ERROR' };
/** 模块名 → 颜色类（plugin:dice 这类取前缀 plugin） */
export function tagClass(tag) {
    if (!tag)
        return '';
    const base = String(tag).split(':')[0];
    const known = ['gateway', 'api', 'core', 'webui', 'plugins', 'roles', 'groups', 'message', 'token', 'plugin'];
    return known.includes(base) ? `tag-${base}` : 'tag-other';
}
/** 按内容判断消息类型，决定正文颜色 */
export function msgClass(text) {
    const s = String(text ?? '');
    if (/失败|错误|出错|异常|超时|拒绝|无效|不正确|无法|error|failed/i.test(s))
        return 'msg-err';
    if (/^收到\s/.test(s))
        return 'msg-in';
    if (/已就绪|已连接|已恢复|成功|已加载|已启用|已禁用|已设为|已设置|已保存|已重载|已移除/.test(s)) {
        return 'msg-ok';
    }
    if (/(^|[\s：:])[\/][a-z]/i.test(s))
        return 'msg-cmd';
    return '';
}
/**
 * 视图层折叠：只把**连续相同**的 `[ext-bridge]` INFO 合成一行 ×N。
 * 思路照 pino-quiet（缓冲上一条，相同计数，不同才落新行），
 * 但只作用在展示层——logBuf 仍存每一条原始日志，搜索/过滤不受影响。
 */
export function foldKeyOf(e) {
    if (e?.level !== 'info' || !String(e.msg ?? '').startsWith('[ext-bridge] '))
        return null;
    return `info|${e.tag ?? ''}|${e.msg}`;
}
export function bumpFold(el, e) {
    const n = Number(el.dataset.foldCount || 1) + 1;
    el.dataset.foldCount = String(n);
    const time = el.querySelector('.t');
    if (time)
        time.textContent = e.time;
    let badge = el.querySelector('.log-fold');
    if (!badge) {
        badge = document.createElement('span');
        badge.className = 'log-fold';
        el.appendChild(badge);
    }
    badge.textContent = `×${n}`;
    el.title = `连续 ${n} 条相同日志 · 首次 ${el.dataset.firstTime ?? e.time} · 最近 ${e.time}`;
}
/** 追加一行；跟上一行是同类折叠日志就只更新计数 */
export function pushFolded(e) {
    const key = foldKeyOf(e);
    const last = logView.lastElementChild;
    if (key && last?.dataset.foldKey === key) {
        bumpFold(last, e);
        return;
    }
    logView.appendChild(logLine(e, key));
}
export function logLine(e, foldKey = null) {
    const el = document.createElement('div');
    el.className = `log-line ${e.level}`;
    el.dataset.level = e.level;
    if (foldKey) {
        el.dataset.foldKey = foldKey;
        el.dataset.foldCount = '1';
        el.dataset.firstTime = e.time;
    }
    const lv = `<span class="lv">${LEVEL_LABEL[e.level] ?? e.level}</span>`;
    const tag = e.tag ? `<span class="tag ${tagClass(e.tag)}">${escapeHtml(e.tag)}</span>` : '';
    const cls = msgClass(e.msg);
    const body = `<span class="m${cls ? ' ' + cls : ''}">${escapeHtml(e.msg)}</span>`;
    el.innerHTML = `<span class="t">${e.time}</span>${lv}${tag}${body}`;
    return el;
}
export function escapeHtml(s) {
    return String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}
/**
 * 插件分级标签。
 *
 * 分级是**我们的判断**（写在插件仓的 verified.json 里），不是插件自述；
 * 签名是另一回事——它是「这份索引没被改过」的全体属性，所有签名插件
 * 都落同一个状态，所以不能做成档位。
 */
export function verifyTag(p) {
    const map = {
        official: ['官方维护', 'vt-official', '跟着框架一起发布，代码在同一个仓库里'],
        reviewed: ['已复核', 'vt-reviewed', '我们看过代码、试过能跑，但不由我们维护'],
        self: ['作者自证', 'vt-self', '作者声明的内容，我们没有核对'],
    };
    const [label, cls, tip] = map[p.verified] || ['未验证', 'vt-none', '没有分级信息'];
    return `<span class="verify-tag ${cls}" title="${escapeHtml(tip)}">${label}</span>`;
}
export function applyFilter() {
    renderLogs();
}
/* 日志来源分类：给「来源」下拉用 */
export function logSourceOf(e) {
    const tag = e.tag ?? '';
    if (tag.startsWith('plugin:') || tag === 'plugins')
        return 'plugin';
    if (tag === 'gateway' || tag === 'api' || tag === 'token')
        return 'net';
    return 'core';
}
export function logMatches(e) {
    const min = LEVEL_ORDER[$('#logLevelFilter').value] ?? 0;
    if ((LEVEL_ORDER[e.level] ?? 0) < min)
        return false;
    const src = $('#logSourceFilter').value;
    if (src !== 'all' && logSourceOf(e) !== src)
        return false;
    const kw = ($('#logSearch').value ?? '').trim().toLowerCase();
    if (kw) {
        const hay = `${e.msg ?? ''} ${e.tag ?? ''}`.toLowerCase();
        if (!hay.includes(kw))
            return false;
    }
    return true;
}
/** 按当前过滤条件整页重绘（切换筛选时用） */
export function renderLogs() {
    const atBottom = logView.scrollTop + logView.clientHeight >= logView.scrollHeight - 40;
    logView.innerHTML = '';
    for (const e of state.logBuf) {
        if (logMatches(e))
            pushFolded(e);
    }
    if ($('#autoScroll').checked && atBottom)
        logView.scrollTop = logView.scrollHeight;
}
export function appendLog(e) {
    state.logBuf.push(e);
    if (state.logBuf.length > 600) {
        state.logBuf.shift();
        // 缓冲区裁剪的同时要把 DOM 也裁掉，否则只 appendChild 不删，节点无限累积
        if (logView.firstElementChild && logView.children.length > 600)
            logView.firstElementChild.remove();
    }
    if (!logMatches(e))
        return;
    const atBottom = logView.scrollTop + logView.clientHeight >= logView.scrollHeight - 40;
    pushFolded(e);
    if ($('#autoScroll').checked && atBottom)
        logView.scrollTop = logView.scrollHeight;
}
$('#logLevelFilter').addEventListener('change', applyFilter);
$('#logSourceFilter').addEventListener('change', applyFilter);
$('#logSearch').addEventListener('input', () => {
    clearTimeout(state.logSearchTimer);
    state.logSearchTimer = setTimeout(applyFilter, 180);
});
$('#btnClearLog').addEventListener('click', async () => {
    /**
     * 清屏以前是直接清空：一屏排障信息点错就没了，也没有撤销。
     * 这里问一句——它不是「删除数据」，但确实是不可逆的丢失。
     */
    if (!state.logBuf.length)
        return;
    const ok = await confirmDialog({
        title: '清空日志',
        message: `将清空当前 ${state.logBuf.length} 条日志（只清这个页面上的，服务端日志文件不动）。`,
        okText: '清空',
        danger: true,
    });
    if (!ok)
        return;
    state.logBuf = [];
    logView.innerHTML = '';
});
/**
 * 日志导出用的纯文本。
 *
 * 按**当前筛选条件**导出：用户搜了「超时」再导出，拿到的应该是超时那些，
 * 而不是全量 600 条再让他自己挑。
 */
export function logTextAll() {
    return state.logBuf
        .filter(logMatches)
        .map((e) => `${e.time} [${(LEVEL_LABEL[e.level] ?? e.level)}]${e.tag ? ` ${e.tag}` : ''} ${e.msg}`)
        .join('\n');
}
$('#btnCopyLog')?.addEventListener('click', async () => {
    const text = logTextAll();
    if (!text)
        return toast('当前筛选下没有日志', 'warn');
    const ok = await copyToClipboard(text);
    toast(ok ? `已复制 ${text.split('\n').length} 行` : '复制失败，可改用「导出」', ok ? 'ok' : 'error');
});
$('#btnExportLog')?.addEventListener('click', () => {
    const text = logTextAll();
    if (!text)
        return toast('当前筛选下没有日志', 'warn');
    /**
     * 用 Blob + <a download> 导出：面板没有下载路由，也不必为一次导出加一个接口。
     * 文件名带时间戳，连着导几次不会互相覆盖。
     */
    const d = new Date();
    const p = (n) => String(n).padStart(2, '0');
    const stamp = `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}`;
    const blob = new Blob([text], { type: 'text/plain;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `roost-log-${stamp}.txt`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    /** 立刻 revoke 会让部分浏览器拿不到内容，延后一拍 */
    setTimeout(() => URL.revokeObjectURL(url), 1000);
    toast(`已导出 ${text.split('\n').length} 行`, 'ok');
});
export async function initLogs() {
    try {
        const list = await api('/api/logs?limit=300&level=debug');
        // 缓冲区也要清，否则切换机器人后日志会重复堆叠
        state.logBuf = [];
        logView.innerHTML = '';
        list.forEach(appendLog);
        logView.scrollTop = logView.scrollHeight;
    }
    catch (e) {
        /**
         * 以前这里是 `catch {}`：接口挂了就留一块空白，和「还没开始记录」长得一样。
         * 现在给失败态 + 重试——服务重启期间最容易撞上这个。
         */
        logView.innerHTML = '';
        const box = document.createElement('div');
        box.className = 'empty';
        box.innerHTML = `日志加载失败：${escapeHtml(errText(e))} · <button type="button" class="btn small" id="logRetry">重试</button>`;
        logView.appendChild(box);
        $('#logRetry')?.addEventListener('click', () => initLogs());
    }
}
/* ---------------- SSE ---------------- */
export function connectStream() {
    // 调试用：地址带 ?nosse 就不建 SSE。
    // 无头浏览器截图时 SSE 长连接会让页面一直处于加载态，截不到渲染结果。
    if (location.search.includes('nosse'))
        return;
    /**
     * 必须带 bot 参数。
     * 服务端在连接建立时用 pickRuntime() 绑定机器人，不带就是 runtimes[0]；
     * 切到机器人 B 后，5 秒一次的 pollStatus 显示 B，2 秒一次的 SSE 又用 A 覆盖回来。
     */
    // 不再拼 key：SSE 也是普通同源请求，Cookie 会自动带上。
    // 以前把密钥拼在 EventSource 的地址上，每次重连都往反代 access log 写一次。
    const sp = new URLSearchParams();
    if (state.CURRENT_BOT)
        sp.set('bot', state.CURRENT_BOT);
    const target = `/api/stream?${sp}`;
    /**
     * 去重：同 URL 且连接还活着就直接复用。
     *
     * 启动时 `activateTab('chat')` 在 `loadBots()` **之前**跑，那会儿 CURRENT_BOT
     * 还是空，会先建一条 `/api/stream?`；紧接着启动流程又建 `?bot=main`——
     * 两条长连接常驻，把浏览器同域并发（HTTP/1.1 上限 6）占掉两份，
     * 刷新就转圈、SSE 互相挤断。
     */
    if (state.stream && state.stream.__url === target && state.stream.readyState !== EventSource.CLOSED)
        return;
    state.stream?.close?.();
    const es = new EventSource(target);
    es.__url = target;
    state.stream = es;
    es.addEventListener('status', (ev) => {
        try {
            renderStatus(JSON.parse(ev.data));
        }
        catch { }
    });
    es.addEventListener('log', (ev) => {
        try {
            appendLog(JSON.parse(ev.data));
        }
        catch { }
    });
    /**
     * 聊天消息也走这条连接（以前另开一条 EventSource，两条长连接把浏览器
     * 同域并发占满，刷新会转圈、SSE 互相挤断）。
     */
    es.addEventListener('message', (ev) => { if (chat.sseShared)
        chatOnSseMessage(ev); });
    es.onerror = () => {
        es.close();
        const warn = $('#chatSseWarn');
        if (warn)
            warn.hidden = false;
        setTimeout(connectStream, 3000);
    };
    es.onopen = () => {
        const warn = $('#chatSseWarn');
        if (warn)
            warn.hidden = true;
    };
}
