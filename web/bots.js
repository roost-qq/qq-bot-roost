// 自 web/app.js 拆分（原行号 250-319, 327-381, 393-475, 499-637, 641-714）
// 机器人切换器、扫码（新建机器人 / 更新凭证）、新建机器人
import { state } from './state.js';
import { $, $$, confirmDialog, errText } from './dom.js';
import { api } from './api.js';
import { activateTab, tabButton } from './nav.js';
import { pollStatus } from './pages-overview.js';
import { loadConfig, markSetupDone, renderSetupHint, saveCfgForm, saveSetupCredentials, tryOnlineAfterQr } from './pages-config.js';
import { GROUP_NAMES, loadDoctor, loadEvents, loadLedger, loadPluginPages, loadPlugins, loadStats } from './pages-plugins.js';
import { connectStream, escapeHtml, loadDelivery, loadGroups, loadOnebot, loadPeople, loadReach, loadRoles, loadRoster, logView } from './pages-people.js';
import { loadMedia } from './chat.js';
/* ---------------- 机器人切换器 ---------------- */
export function botById(id) {
    return state.BOTS.find((b) => b.id === id) ?? null;
}
export function updateBotTrigger() {
    const cur = botById(state.CURRENT_BOT) ?? state.BOTS[0] ?? null;
    $('#botNameLabel').textContent = cur ? cur.name : '无机器人';
    /**
     * 顶栏不再画状态点（见 index.html 里的说明）：那里只回答「我在管哪只鸟」。
     * 在线状态照旧在「运行」页和下拉列表里看，数据一点没少，只是不再用颜色当唯一信号。
     */
    const trigger = $('#botTrigger');
    if (trigger) {
        trigger.title = cur ? `${cur.name}${cur.online ? ' · 在线' : ' · 离线'}` : '还没有机器人';
    }
}
export function renderBotMenu(keyword = '') {
    const kw = keyword.trim().toLowerCase();
    const items = state.BOTS.filter((b) => !kw || b.id.toLowerCase().includes(kw) || b.name.toLowerCase().includes(kw));
    $('#botList').innerHTML = items
        .map((b) => {
        const active = b.id === (state.CURRENT_BOT || state.BOTS[0]?.id);
        const stateText = b.online ? '在线' : b.state === 'error' ? '连接失败' : '离线';
        return `
        <div class="bot-item${active ? ' active' : ''}" data-id="${b.id}" role="option">
          <span class="bot-dot ${b.online ? 'on' : 'off'}"></span>
          <span class="bot-item-main">
            <b>${escapeHtml(b.name)}</b>
            <i>${b.id} · ${stateText} · ${b.plugins} 个插件</i>
          </span>
          <button class="bot-del" data-del="${b.id}" title="删除">
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round">
              <path d="M4 7h16M9 7V5h6v2M6 7l1 13h10l1-13"/>
            </svg>
          </button>
        </div>`;
    })
        .join('');
    /**
     * 空态文案分两种：搜出来的空和真的没有。以前一律「没有匹配的机器人」，
     * 第一次打开面板、一只鸟都没有时也这么说，等于让人去搜一个不存在的东西。
     */
    const emptyEl = $('#botEmpty');
    if (emptyEl) {
        emptyEl.hidden = items.length > 0;
        emptyEl.textContent = kw
            ? `没有匹配「${kw}」的机器人`
            : '还没有机器人。点下面「新建机器人」，填 AppID 就能开始。';
    }
    // 项目多时才显示搜索框，少的时候别占地方
    $('#botSearch').hidden = state.BOTS.length <= 3;
    $$('.bot-item').forEach((el) => {
        el.addEventListener('click', (e) => {
            if (e.target.closest('.bot-del'))
                return;
            selectBot(el.dataset.id);
        });
    });
    $$('.bot-del').forEach((el) => {
        el.addEventListener('click', (e) => {
            e.stopPropagation();
            deleteBot(el.dataset.del);
        });
    });
}
/**
 * 把单个机器人的最新状态同步到列表和「已打开」的下拉菜单。
 *
 * 不整体重渲染菜单——那会让搜索框丢焦点、正在点的人被闪一下。
 * 只改状态点和那一行文字。菜单没开就只更新数据，下次打开自然是新的。
 */
export function syncBotListState(botId, { online, state: connState }) {
    if (!botId)
        return;
    const b = state.BOTS.find((x) => x.id === botId);
    if (b) {
        b.online = online;
        b.state = connState;
    }
    const menu = $('#botMenu');
    if (!menu || menu.hidden)
        return;
    const el = menu.querySelector(`.bot-item[data-id="${CSS.escape(botId)}"]`);
    if (!el)
        return;
    const dot = el.querySelector('.bot-dot');
    if (dot)
        dot.className = `bot-dot ${online ? 'on' : 'off'}`;
    const sub = el.querySelector('i');
    if (sub && b) {
        const stateText = online ? '在线' : connState === 'error' ? '连接失败' : '离线';
        sub.textContent = `${b.id} · ${stateText} · ${b.plugins} 个插件`;
    }
}
export async function loadBots() {
    try {
        const d = await api('/api/bots');
        state.BOTS = d.bots ?? [];
        if (!state.CURRENT_BOT || !botById(state.CURRENT_BOT)) {
            state.CURRENT_BOT = d.current ?? state.BOTS[0]?.id ?? '';
            if (state.CURRENT_BOT)
                localStorage.setItem('qqbot_bot', state.CURRENT_BOT);
        }
        updateBotTrigger();
        renderBotMenu($('#botSearch')?.value ?? '');
        renderSetupHint(); // 配好凭证后把「未配置」提示条撤掉
    }
    catch (e) {
        // 不能只改顶栏那三个字：下拉里一片「-」用户根本不知道发生了什么
        $('#botNameLabel').textContent = '加载失败';
        const list = $('#botList');
        if (list) {
            list.textContent = '';
            const box = document.createElement('div');
            box.className = 'empty';
            const msg = document.createElement('div');
            msg.textContent = '读不到机器人列表：' + errText(e);
            const btn = document.createElement('button');
            btn.type = 'button';
            btn.className = 'btn small';
            btn.style.marginTop = '8px';
            btn.textContent = '重试';
            btn.addEventListener('click', () => loadBots());
            box.append(msg, btn);
            list.append(box);
        }
    }
}
/**
 * 打开机器人下拉。
 *
 * **每次打开都重新拉一次状态**：BOTS 是初始化时拉的快照，
 * 那时候机器人可能还没上线（启动要 1~2 秒）。不重拉的话，
 * 用户会看到「离线」，得手动点刷新才对——这就是之前那个 bug。
 *
 * 先用现有数据立刻渲染（菜单要马上出来，不能等网络），
 * 拉到新数据后 loadBots 内部会再渲染一次。
 */
export async function openBotMenu() {
    $('#botMenu').hidden = false;
    $('#botTrigger').setAttribute('aria-expanded', 'true');
    renderBotMenu($('#botSearch')?.value ?? '');
    await loadBots();
    if (!$('#botSearch').hidden)
        $('#botSearch').focus();
}
export function closeBotMenu() {
    $('#botMenu').hidden = true;
    $('#botTrigger').setAttribute('aria-expanded', 'false');
}
export async function selectBot(id) {
    if (!id)
        return;
    state.CURRENT_BOT = id;
    localStorage.setItem('qqbot_bot', id);
    closeBotMenu();
    // 扫出来的是「当前这只鸟」的新凭证：换了机器人就不能再往新表单里灌
    if (state.qrSlot === 'cfg')
        resetQr();
    updateBotTrigger();
    // SSE 在连接建立时就绑死了机器人，切换后必须重建，否则状态还是旧的
    connectStream();
    /**
     * 日志缓冲跟着机器人走：不在这里清，切过去看到的是上一只鸟的记录，
     * 而且是混在一起的——排障时最容易把人带偏。initLogs 会重新拉当前这只的。
     */
    state.logBuf = [];
    if (logView)
        logView.innerHTML = '';
    /** 群名同理：不同机器人所在的群不一样，串了会显示成别人的群名 */
    GROUP_NAMES.clear();
    // 所有页签的数据都跟机器人走，重拉一遍
    await pollStatus();
    // 插件注册的页面也跟着机器人走：不同机器人启用的插件不一样
    await loadPluginPages();
    const tab = location.hash.slice(1) || 'overview';
    if (tab === 'config')
        loadConfig();
    if (tab === 'plugins')
        loadPlugins();
    if (tab === 'events')
        loadEvents();
    if (tab === 'ledger')
        loadLedger();
    if (tab === 'reach')
        loadReach();
    if (tab === 'onebot')
        loadOnebot();
    if (tab === 'delivery')
        loadDelivery();
    if (tab === 'groups')
        loadGroups();
    if (tab === 'roles') {
        loadRoles();
        loadRoster();
        loadPeople();
    }
    if (tab === 'media')
        loadMedia();
    if (tab === 'stats')
        loadStats();
    // 体检是按机器人做的，切了要重查
    loadDoctor();
    // 停在插件页面上切机器人：这一页在新机器人下可能不存在，退回到概览
    if (tab.startsWith('page:')) {
        activateTab(tabButton(tab) ? tab : 'overview');
    }
    await loadBots();
}
export async function deleteBot(id) {
    const b = botById(id);
    if (!b)
        return;
    closeBotMenu();
    const ok = await confirmDialog({
        title: `删除机器人「${b.name}」`,
        message: `将删除 <b>${id}</b> 的配置、权限、群档案、插件存档和日志。\n\n` +
            '<b>这个操作不可撤销。</b>插件代码不会被删，只删这个机器人的数据。',
        okText: '确认删除',
        danger: true,
    });
    if (!ok)
        return;
    try {
        await api('/api/bots/delete', { method: 'POST', body: JSON.stringify({ id, purge: true }) });
    }
    catch (e) {
        await confirmDialog({ title: '删除失败', message: e.message, okText: '知道了' });
        return;
    }
    if (state.CURRENT_BOT === id) {
        state.CURRENT_BOT = '';
        localStorage.removeItem('qqbot_bot');
    }
    await loadBots();
    if (state.CURRENT_BOT)
        await selectBot(state.CURRENT_BOT);
}
/* ---------------- 扫码（新建机器人 / 更新凭证） ---------------- */
export const QR_SLOTS = {
    new: {
        box: '#nbQr', code: '#nbQrCode', tip: '#nbQrTip', btn: '#nbQrStart',
        hint: '用手机 QQ 扫码，确认后会自动填好 AppID / AppSecret',
        onDone(r) {
            $('#nbAppId').value = r.appId || '';
            $('#nbSecret').value = r.appSecret || '';
            $('#nbQrTip').textContent = `✓ 已拿到 AppID ${r.appId}，填个 ID 就能创建`;
            $('#nbId').focus();
        },
    },
    cfg: {
        box: '#cfgQr', code: '#cfgQrCode', tip: '#cfgQrTip', btn: '#cfgQrStart',
        hint: '用手机 QQ 扫码，确认后自动保存新凭证并尝试上线',
        async onDone(r) {
            const f = $('#cfgForm');
            if (!f)
                return;
            f.appId.value = r.appId || '';
            // 扫码给的是完整的一对，直接覆盖输入框；留空会被后端当成「不修改」
            f.appSecret.value = r.appSecret || '';
            const code = $('#cfgQrCode');
            if (code)
                code.innerHTML = '';
            /**
             * 只有走到这里（/qr/poll 返回 done、拿到新凭证）旧密钥才真正作废：
             * 二维码还没扫、或还在 pending 时旧凭证依然有效，机器人照常在线，
             * 所以 startQr 里不做任何破坏性动作。拿到新凭证后必须立刻保存并上线，
             * 否则机器人会一直拿已失效的旧票据连不上。
             */
            $('#cfgQrTip').textContent = `✓ 已拿到 AppID ${r.appId}，正在保存并尝试上线…`;
            const saved = await saveCfgForm({ fromQr: true });
            if (saved)
                await tryOnlineAfterQr();
            else {
                const tip = $('#cfgQrTip');
                if (tip)
                    tip.textContent = '凭证没保存上，这张二维码已失效；请重新扫码或手动填写';
            }
        },
    },
    setup: {
        box: '#setupQr', code: '#setupQrCode', tip: '#setupQrTip', btn: '#setupQrStart',
        hint: '用手机 QQ 扫码，确认后自动配置并上线',
        async onDone(r) {
            const appId = $('#setupAppId');
            const secret = $('#setupSecret');
            if (appId)
                appId.value = r.appId || '';
            if (secret)
                secret.value = r.appSecret || '';
            const code = $('#setupQrCode');
            if (code)
                code.innerHTML = '';
            const tip = $('#setupQrTip');
            if (tip)
                tip.textContent = `✓ 已拿到 AppID ${r.appId}，正在配置并上线…`;
            const ok = await saveSetupCredentials(r.appId, r.appSecret, tip);
            if (ok)
                markSetupDone('凭证已保存，机器人已上线。可以进入面板了。');
        },
    },
};
export function qrEls(name) {
    const s = QR_SLOTS[name];
    if (!s)
        return null;
    return { s, box: $(s.box), code: $(s.code), tip: $(s.tip), btn: $(s.btn) };
}
export function stopQrPoll() {
    if (state.qrTimer) {
        clearInterval(state.qrTimer);
        state.qrTimer = null;
    }
}
/** 收掉两个位置的二维码，顺带清空任务——打开/关闭弹窗、重扫都走这里 */
export function resetQr() {
    stopQrPoll();
    state.qrTaskId = '';
    state.qrSlot = '';
    for (const name of Object.keys(QR_SLOTS)) {
        const els = qrEls(name);
        if (!els)
            continue;
        if (els.box)
            els.box.hidden = true;
        if (els.code)
            els.code.innerHTML = '';
        if (els.tip)
            els.tip.textContent = '';
    }
}
export function drawQr(url, code) {
    if (!code || typeof qrcode !== 'function')
        return false;
    const qr = qrcode(0, 'M'); // 0 = 自动选版本
    qr.addData(url);
    qr.make();
    code.innerHTML = qr.createSvgTag({ cellSize: 4, margin: 6 });
    return true;
}
export async function startQr(name = 'new') {
    const els = qrEls(name);
    if (!els)
        return;
    const { box, tip, btn } = els;
    if (!box || !tip || !btn)
        return;
    if (state.qrSlot && state.qrSlot !== name)
        resetQr();
    state.qrSlot = name;
    box.hidden = false;
    tip.textContent = '正在生成二维码…';
    btn.disabled = true;
    try {
        const r = await api('/api/bots/qr/start', { method: 'POST', body: '{}' });
        state.qrTaskId = r.taskId;
        if (!drawQr(r.qrUrl, els.code)) {
            tip.textContent = '二维码库没加载上，刷新页面再试一次';
            return;
        }
        tip.textContent = els.s.hint;
        stopQrPoll();
        state.qrTimer = setInterval(pollQr, 2000);
    }
    catch (e) {
        tip.textContent = e.message;
    }
    finally {
        btn.disabled = false;
    }
}
export async function pollQr() {
    if (!state.qrTaskId)
        return stopQrPoll();
    const els = qrEls(state.qrSlot);
    if (!els || !els.tip)
        return stopQrPoll();
    const { tip } = els;
    try {
        const r = await api('/api/bots/qr/poll', {
            method: 'POST',
            body: JSON.stringify({ taskId: state.qrTaskId }),
        });
        if (r.status === 'pending')
            return;
        stopQrPoll();
        state.qrTaskId = '';
        if (r.status === 'done')
            await els.s.onDone(r);
        else
            tip.textContent = r.message || '二维码失效了，重新生成一个';
    }
    catch (e) {
        stopQrPoll();
        if (tip)
            tip.textContent = e.message;
    }
}
/* ---------------- 新建机器人 ---------------- */
export function openNewBot() {
    closeBotMenu();
    $('#nbId').value = '';
    $('#nbName').value = '';
    $('#nbAppId').value = '';
    $('#nbSecret').value = '';
    $('#nbErr').hidden = true;
    resetQr();
    $('#newBotMask').hidden = false;
    $('#nbId').focus();
}
export function closeNewBot() {
    resetQr();
    $('#newBotMask').hidden = true;
}
export async function submitNewBot() {
    const id = $('#nbId').value.trim();
    const err = $('#nbErr');
    err.hidden = true;
    if (!/^[a-z0-9][a-z0-9_-]{0,31}$/.test(id)) {
        err.textContent = 'ID 只能用小写字母、数字、下划线、短横线，且不能以符号开头';
        err.hidden = false;
        return;
    }
    const btn = $('#nbOk');
    btn.disabled = true;
    btn.textContent = '创建中…';
    try {
        await api('/api/bots', {
            method: 'POST',
            body: JSON.stringify({
                id,
                name: $('#nbName').value.trim() || id,
                appId: $('#nbAppId').value.trim(),
                appSecret: $('#nbSecret').value.trim(),
            }),
        });
        closeNewBot();
        await loadBots();
        await selectBot(id);
    }
    catch (e) {
        err.textContent = e.message;
        err.hidden = false;
    }
    finally {
        btn.disabled = false;
        btn.textContent = '创建并连接';
    }
}
// 传箭头函数：直接把 startQr 挂上去会把 click 事件当成位置名传进去
$('#nbQrStart')?.addEventListener('click', () => startQr('new'));
$('#cfgQrStart')?.addEventListener('click', () => startQr('cfg'));
$('#botTrigger')?.addEventListener('click', () => {
    if ($('#botMenu').hidden)
        openBotMenu();
    else
        closeBotMenu();
});
$('#botSearch')?.addEventListener('input', (e) => renderBotMenu(e.target.value));
$('#botAddBtn')?.addEventListener('click', openNewBot);
$('#nbCancel')?.addEventListener('click', closeNewBot);
$('#nbOk')?.addEventListener('click', submitNewBot);
$('#newBotMask')?.addEventListener('click', (e) => {
    if (e.target === $('#newBotMask'))
        closeNewBot();
});
document.addEventListener('click', (e) => {
    if (!$('#botSwitch')?.contains(e.target))
        closeBotMenu();
});
document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && !$('#botMenu').hidden)
        closeBotMenu();
});
