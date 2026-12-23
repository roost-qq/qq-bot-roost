// 自 web/app.js 拆分（原行号 1869-2051, 2056-2131, 2135-2158, 2165-2269, 2273-2312, 2325-2392）
// 概览、后台服务、框架版本与更新、关闭程序、暂停闸
import { state } from './state.js';
import { $, askDialog, confirmDialog, toast } from './dom.js';
import { api } from './api.js';
import { loadBots, syncBotListState } from './bots.js';
import { fmtAgo, fmtDuration, labelWithId, shortId } from './fmt.js';
import { activateTab } from './nav.js';
import { refreshPageTokens } from './pages-plugins.js';
import { escapeHtml } from './pages-people.js';
import { emptyAction, updateMeters, updateStatusStrip } from './p1.js';
/* ---------------- 概览 ---------------- */
/** 宿主协议状态：概览卡与「外接」页的实时行共用同一份 status 快照 */
export const HOST_STATE_TEXT = {
    running: '运行中',
    disabled: '未开启',
    stopped: '已停止',
    'missing-deps': '缺依赖',
    error: '启动失败',
};
export function hostStatusTone(state) {
    if (state === 'running')
        return 'var(--ok)';
    if (state === 'error' || state === 'missing-deps')
        return 'var(--err)';
    return 'var(--warn)';
}
export function hostDot(color) {
    return '<span style="display:inline-block;width:8px;height:8px;border-radius:50%;'
        + `background:${color};margin-right:6px;vertical-align:middle"></span>`;
}
export function renderHostOverview(host) {
    const el = $('#c-host');
    if (!el)
        return;
    const state = host?.state ?? 'disabled';
    const label = HOST_STATE_TEXT[state] ?? state;
    const detail = state === 'running'
        ? `${label} · ${Number(host?.connections ?? 0)} 连接`
        : label;
    el.innerHTML = hostDot(hostStatusTone(state)) + escapeHtml(detail);
    el.title = state === 'running'
        ? `实际监听 ${host?.host ?? '127.0.0.1'}:${host?.port ?? 0}` +
            ` · seq ${host?.seq ?? 0} · 点击查看`
        : escapeHtml(host?.error || '点击查看外接协议');
    el.onclick = () => { location.hash = 'onebot'; };
}
export function renderHostLive(host) {
    const el = $('#hostLiveStatus');
    if (!el || !host)
        return;
    const state = host.state ?? 'disabled';
    const label = HOST_STATE_TEXT[state] ?? state;
    const tr = host.transports ?? {};
    const channels = [tr.ws ? 'WS' : null, tr.sse ? 'SSE' : null, tr.http ? 'HTTP' : null]
        .filter(Boolean).join('/') || '—';
    const text = state === 'running'
        ? `${label} · ${host.host ?? '127.0.0.1'}:${host.port ?? 0}` +
            ` · ${Number(host.connections ?? 0)} 个连接 · ${channels} · seq ${host.seq ?? 0}`
        : label;
    el.innerHTML = hostDot(hostStatusTone(state)) + escapeHtml(text)
        + (host.error ? `<div style="color:var(--err);margin-top:4px">${escapeHtml(host.error)}</div>` : '');
    const hint = $('#hostStateHint');
    if (hint) {
        hint.textContent = state === 'running'
            ? `实时：${label} · ${host.port ?? 0} · ${Number(host.connections ?? 0)} 连接`
            : `实时：${label}`;
    }
}
export function renderStatus(s) {
    // 迟到的别的机器人的状态包，直接丢掉
    if (s && s.botId && state.CURRENT_BOT && s.botId !== state.CURRENT_BOT)
        return;
    /**
     * 沙盒接口只在 mock 下注册，真机下点进去只会「读取失败」。
     * 状态包从 SSE 和轮询两条路来，统一在这里按 mock 显隐入口。
     * 当前正停在沙盒页又切回真机时退回概览，别留一个空白页。
     */
    const isMock = Boolean(s?.mock);
    const sandboxBtn = $('.tab-item[data-tab="sandbox"]');
    if (sandboxBtn)
        sandboxBtn.hidden = !isMock;
    const mockNew = $('#chatMockNew');
    if (mockNew)
        mockNew.hidden = !isMock;
    if (!isMock && $('.panel.active')?.id === 'tab-sandbox')
        activateTab('overview');
    const pill = $('#connPill');
    // 以机器人实例状态为准：mock 模式下没有网关连接，但机器人是「在线」的
    const connState = s.state || (s.connected ? 'online' : 'offline');
    const online = connState === 'online';
    const starting = connState === 'starting';
    // 把最新状态同步回机器人列表，下拉菜单里才不会显示旧状态
    syncBotListState(s.botId, { online, state: connState });
    pill.classList.toggle('online', online);
    pill.classList.toggle('offline', !online && !starting);
    pill.classList.toggle('busy', starting);
    pill.disabled = starting || state.CONN_BUSY;
    // 失败原因存在 dataset 上，点击时用来弹详情；成功后清掉，免得残留旧错误
    const connErr = connState === 'error' ? String(s.error || '').trim() : '';
    if (connErr)
        pill.dataset.error = connErr;
    else
        delete pill.dataset.error;
    const connLabel = starting ? '连接中' : online ? '在线' : connState === 'error' ? '连接失败' : '离线';
    $('#connText').textContent = connLabel;
    // 手机顶栏只留圆点，色弱用户分不出三个状态；形状在 CSS 里区分，读屏靠这句
    pill.setAttribute('aria-label', `连接状态：${connLabel}${connErr ? `（${connErr}）` : ''}`);
    $('#connAction').textContent = state.CONN_BUSY ? (online ? '下线中…' : '上线中…') : online ? '下线' : '上线';
    pill.title = online
        ? '点击下线（只断开连接，插件与存档保留）'
        : connErr
            ? `连接失败：${connErr}（点击看详情）`
            : '点击上线';
    $('#connDot').style.background = '';
    $('#botName').textContent = online ? s.botName || '已连接' : '未连接';
    $('#c-conn').textContent = online ? '在线' : connState === 'error' ? '连接失败' : '离线';
    // 概览卡是排查的第一站，原因就挂在这儿，不用翻日志
    $('#c-conn').title = connErr || '';
    /** 外接协议状态跟着同一份 5 秒 status 走，概览卡和外接页实时行一起刷 */
    renderHostOverview(s.host);
    renderHostLive(s.host);
    $('#c-uptime').textContent = fmtDuration(s.uptimeMs);
    $('#c-cred').textContent = s.credentialExpiresIn
        ? `${Math.floor(s.credentialExpiresIn / 60)} 分`
        : '-';
    $('#c-mem').textContent = `${s.memoryMB} MB`;
    $('#c-recv').textContent = s.counters.recv;
    $('#c-sent').textContent = s.counters.sent;
    $('#c-cmd').textContent = s.counters.commands;
    const blocked = (s.counters.dedup ?? 0) +
        (s.counters.limited ?? 0) +
        (s.counters.rejected ?? 0) +
        (s.counters.gated ?? 0) +
        (s.counters.ignored ?? 0);
    $('#c-err').textContent = `${s.counters.errors} / ${blocked}`;
    /**
     * E3：dry 出站截获。开着时不真发、只记下本来会发什么，点一下切换。
     * 只影响本进程内建插件；外部子进程插件走 NDJSON，不经过 outbound。
     */
    const dryEl = $('#c-dry');
    if (dryEl) {
        const on = Boolean(s.dry?.on);
        dryEl.textContent = on ? `开 · ${s.dry?.recent?.length ?? 0} 条` : '关';
        dryEl.style.cursor = 'pointer';
        dryEl.onclick = async () => {
            try {
                const r = await api('/api/dry', { method: 'POST', body: JSON.stringify({ on: !on }) });
                if (r?.ok)
                    toast(r.on ? 'dry 模式已开：消息不会真发' : 'dry 模式已关');
                else
                    toast(r?.error || '切换失败');
            }
            catch {
                toast('切换失败：连不上面板接口');
            }
        };
    }
    $('#i-botid').textContent = s.botId || '-';
    $('#i-gw').textContent = s.gatewayUrl || '-';
    $('#i-session').textContent = shortId(s.sessionId);
    $('#i-intents').textContent = s.intents;
    $('#i-prefix').textContent = s.prefix;
    $('#i-reconn').textContent = s.reconnectCount;
    const evEl = $('#i-events');
    if (evEl) {
        if (!s.events || !s.events.length) {
            evEl.innerHTML = '<span style="color:var(--warn)">一条都没收到</span>';
        }
        else {
            evEl.textContent = s.events.map((e) => `${e.name}×${e.count}`).join('  ');
        }
    }
    $('#i-node').textContent = `${s.node} (${s.platform})`;
    // 框架版本：status 里直接带，不用等用户点「检查更新」
    if (s.version) {
        state.SELF_VERSION = String(s.version);
        $('#updCurrent').textContent = s.version;
    }
    /**
     * 闸状态跟着每 2 秒的 status 一起刷。
     *
     * 不单独开一个轮询接口：暂停是紧急操作，如果面板要等用户点进某一页
     * 才去查，「原来还暂停着」就会拖很久才被发现。
     */
    renderGate(s.gate);
    const body = $('#chatBody');
    if (!s.chats?.length) {
        body.innerHTML = `<tr><td colspan="4" class="empty">暂无活跃会话${emptyAction('去发消息', 'go-send')}</td></tr>`;
    }
    else {
        body.innerHTML = s.chats.map((c) => `
      <tr>
        <td title="${escapeHtml(c.id)}">${labelWithId(c.name, c.id)}</td>
        <td>${c.kind === 'group' ? '群聊' : c.kind === 'c2c' ? '私聊' : c.kind}</td>
        <td class="num">${c.count}</td>
        <td>${fmtAgo(c.last)}</td>
      </tr>`).join('');
    }
    updateStatusStrip(s);
    updateMeters(s);
}
export async function pollStatus() {
    try {
        const d = await api('/api/status');
        /**
         * 进程重启 ⇒ 页面令牌全部重新生成、会话也全失效。
         * 已打开的插件页 iframe 手里还是旧令牌，接下来每个请求都会被判成跨站（403），
         * 用户看到的就是「切过去先红一下，等一会儿才好」。
         *
         * 这里一发现实例换了就立刻刷新令牌并重载 iframe，不必等兜底轮询。
         */
        const iid = String(d?.instanceId || '');
        if (state.lastInstanceId && iid && iid !== state.lastInstanceId) {
            refreshPageTokens();
        }
        state.lastInstanceId = iid;
        renderStatus(d);
    }
    catch (e) {
        $('#connText').textContent = '面板断开';
        $('#connPill').className = 'status-pill offline';
    }
}
/* 上下线按钮：只断/连网关，不卸载插件、不清存档 */
$('#connPill').addEventListener('click', async () => {
    if (state.CONN_BUSY)
        return;
    const botId = state.CURRENT_BOT || state.BOTS[0]?.id;
    if (!botId)
        return;
    const pill = $('#connPill');
    const online = pill.classList.contains('online');
    /**
     * 连接失败时先给原因，别直接又去重试——用户点这一下想知道的是「为什么」。
     * 手机上顶栏只露一个圆点，这里是唯一能看到原因的地方。
     */
    if (!online && pill.dataset.error) {
        const choice = await askDialog({
            title: '连接失败',
            message: pill.dataset.error,
            actions: [
                { label: '关闭', value: 'cancel' },
                { label: '查看日志', value: 'logs' },
                { label: '重新上线', value: 'retry', kind: 'primary' },
            ],
        });
        if (choice === 'logs') {
            activateTab('logs');
            return;
        }
        if (choice !== 'retry')
            return;
    }
    const action = online ? 'offline' : 'online';
    state.CONN_BUSY = true;
    $('#connAction').textContent = online ? '下线中…' : '上线中…';
    $('#connPill').disabled = true;
    try {
        const r = await api(`/api/bots/${encodeURIComponent(botId)}/${action}`, {
            method: 'POST',
            body: '{}',
        });
        if (r?.state === 'error')
            throw new Error(r.error || '连接失败');
    }
    catch (e) {
        alert(`${online ? '下线' : '上线'}失败：${e.message}`);
    }
    finally {
        state.CONN_BUSY = false;
        $('#connPill').disabled = false;
        await pollStatus();
        await loadBots();
    }
});
$('#btnReconnect').addEventListener('click', async (e) => {
    e.target.disabled = true;
    try {
        await api('/api/gateway/reconnect', { method: 'POST' });
    }
    catch (err) {
        alert('重连失败: ' + err.message);
    }
    finally {
        setTimeout(() => { e.target.disabled = false; pollStatus(); }, 1200);
    }
});
/* ---------------- 后台服务 ---------------- */
export async function loadServices() {
    const wrap = $('#serviceList');
    if (!wrap)
        return;
    try {
        const d = await api('/api/services');
        const list = d.services || [];
        if (!list.length) {
            wrap.innerHTML = `<div class="empty">没有启用任何后台服务${emptyAction('刷新', 'refresh-services')}</div>`;
            return;
        }
        wrap.innerHTML = list
            .map((s) => `
      <div class="service-item">
        <span class="service-dot ${s.state === 'running' ? 'ok' : s.state === 'error' ? 'bad' : ''}"></span>
        <span class="service-name">${escapeHtml(s.label || s.name)}</span>
        <span class="service-detail">${escapeHtml(s.detail || '')}</span>
      </div>`)
            .join('');
    }
    catch (e) {
        wrap.innerHTML = `<div class="empty">加载失败: ${escapeHtml(e.message)}</div>`;
    }
}
/* ---------------- 框架版本与更新 ---------------- */
/** beta 订阅开关：即改即存（和发图兼容一样，纯配置、不影响连接） */
export async function loadUpdateChannel() {
    const box = $('#updChannelBeta');
    if (!box)
        return;
    try {
        const cfg = await api('/api/config');
        box.checked = cfg?.update?.channel === 'beta';
    }
    catch {
        // 读不到就按默认 stable 显示，不打断面板
    }
}
$('#updChannelBeta')?.addEventListener('change', async (e) => {
    const on = e.target.checked;
    try {
        await api('/api/config', {
            method: 'PUT',
            body: JSON.stringify({ update: { channel: on ? 'beta' : 'stable' } }),
        });
        // 切完渠道立刻重查一次，让用户马上看到差异
        checkFrameworkUpdate();
    }
    catch (err) {
        e.target.checked = !on;
        const msg = $('#updMsg');
        if (msg)
            msg.textContent = '渠道切换失败：' + err.message;
    }
});
export async function checkFrameworkUpdate() {
    const btn = $('#btnCheckUpdate');
    const msg = $('#updMsg');
    btn.disabled = true;
    msg.textContent = '正在检查…';
    try {
        const d = await api('/api/update/check');
        $('#updCurrent').textContent = d.current || '-';
        if (!d.ok) {
            msg.textContent = '检查失败：' + (d.error || '未知错误');
            // 上一次检查如果留下了「立即更新」按钮，这次失败必须收掉——
            // 否则用户会对着一个指向未知版本的按钮点下去
            $('#btnApplyUpdate').hidden = true;
            state.pendingUpdate = null;
            return;
        }
        if (!d.hasUpdate) {
            /**
             * 磁盘上已经是新版、但进程还在跑旧代码。
             *
             * 这时候说「已是最新」会让人以为更新没成功——明明行为还是旧的。
             * 该做的是重启，不是再点一次「检查更新」。
             */
            if (d.needsRestart) {
                msg.innerHTML =
                    `代码已更新到 <b>v${escapeHtml(d.current)}</b>，但程序还在跑更新前的版本。<br>` +
                        '<b>重启程序后新版本才会生效</b>（配置、存档、插件都不受影响）。';
            }
            else {
                msg.textContent = `已是最新版本 v${d.current}`;
            }
            $('#btnApplyUpdate').hidden = true;
            state.pendingUpdate = null;
            return;
        }
        state.pendingUpdate = d;
        msg.innerHTML =
            `发现新版本 <b>v${escapeHtml(d.latest)}</b>` +
                (d.channel === 'beta' ? ' <span class="beta-tag">Beta</span>' : '') +
                (d.publishedAt ? `（${escapeHtml(d.publishedAt.slice(0, 10))}）` : '') +
                '<br>更新只替换代码目录，配置 / 存档 / 日志 / 插件都不会动。';
        $('#btnApplyUpdate').hidden = false;
    }
    catch (e) {
        msg.textContent = '检查失败：' + e.message;
    }
    finally {
        btn.disabled = false;
    }
}
$('#btnCheckUpdate').addEventListener('click', checkFrameworkUpdate);
$('#btnApplyUpdate').addEventListener('click', async (e) => {
    if (!state.pendingUpdate)
        return;
    const ok = await confirmDialog({
        title: `更新到 v${state.pendingUpdate.latest}`,
        message: `当前版本 <b>v${state.pendingUpdate.current}</b>，将更新到 <b>v${state.pendingUpdate.latest}</b>。<br><br>` +
            '只替换 <code>src/ web/ test/ docs/</code> 等代码目录，' +
            '<b>配置、存档、日志、插件都不会动</b>，更新前还会自动备份到 <code>data/backups/</code>。<br><br>' +
            '更新完成后需要<b>手动重启程序</b>才会生效。',
        okText: '确认更新',
    });
    if (!ok)
        return;
    e.target.disabled = true;
    const msg = $('#updMsg');
    msg.textContent = '正在下载并替换…（可能需要几十秒）';
    try {
        const r = await api('/api/update/apply', { method: 'POST', body: '{}' });
        msg.innerHTML =
            `<b>已更新 v${escapeHtml(r.from)} → v${escapeHtml(r.to)}</b>，` +
                `备份在 <code>${escapeHtml(r.backup || '')}</code>。<br>` +
                '<b>请关闭程序后重新启动，新版本才会生效。</b>';
        $('#btnApplyUpdate').hidden = true;
    }
    catch (err) {
        msg.textContent = '更新失败：' + err.message + '（代码已自动还原）';
        e.target.disabled = false;
    }
});
/* ---------------- 关闭程序 ---------------- */
$('#btnShutdown')?.addEventListener('click', async () => {
    const ok = await confirmDialog({
        title: '关闭机器人程序',
        message: '确定要关闭吗？\n\n' +
            '机器人会从 QQ 下线，正在进行的对话会中断。\n' +
            '存档、权限、主动消息额度都会保存，不会丢数据。\n\n' +
            '<b>需要重新运行 node src/main.js 才能恢复。</b>',
        okText: '关闭程序',
        danger: true,
    });
    if (!ok)
        return;
    const btn = $('#btnShutdown');
    btn.disabled = true;
    btn.style.opacity = '.5';
    try {
        await api('/api/shutdown', { method: 'POST', body: '{}' });
    }
    catch {
        // 进程退出时连接会断，请求报错属于正常现象，不用提示
    }
    // 盖一个「已关闭」的提示，免得用户对着不动的界面猜
    $('#modalTitle').textContent = '程序已关闭';
    $('#modalBody').innerHTML =
        '机器人已经停止，这个页面可以关掉了。\n\n' +
            '要重新启动，在 <b>bot</b> 目录再运行一次 <b>node src/main.js</b>，' +
            '或用 <b>start.bat</b>。';
    $('#modalOk').hidden = true;
    $('#modalCancel').hidden = true;
    $('#modalMask').hidden = false;
});
$('#btnRefreshCred').addEventListener('click', async (e) => {
    e.target.disabled = true;
    try {
        await api('/api/credential/refresh', { method: 'POST' });
        alert('凭证已刷新');
    }
    catch (err) {
        alert('刷新失败: ' + err.message);
    }
    finally {
        e.target.disabled = false;
    }
});
/* ---------------- 暂停闸 ---------------- */
/**
 * 画闸状态。
 *
 * 按钮文案跟着状态走（「暂停」/「放开」），而不是固定文案 + 一个指示灯——
 * 指示灯那种设计，用户点之前得先抬头看灯，点错了还要再点一次。
 */
export function renderGate(gate) {
    state.LAST_GATE = gate ?? null;
    const el = $('#gateState');
    const bg = $('#btnGateGlobal');
    const bb = $('#btnGateBot');
    if (!el || !bg || !bb)
        return;
    const g = gate?.global ?? {};
    const b = gate?.bot ?? {};
    bg.textContent = g.paused ? '放开全局' : '全局暂停';
    bg.classList.toggle('primary', Boolean(g.paused));
    bb.textContent = b.paused ? '放开这只鸟' : '暂停这只鸟';
    bb.classList.toggle('primary', Boolean(b.paused));
    const why = [];
    if (g.paused)
        why.push(`全局已暂停${g.reason ? `（${g.reason}）` : ''}`);
    if (b.paused)
        why.push(`这只鸟已暂停${b.reason ? `（${b.reason}）` : ''}`);
    if (why.length) {
        el.innerHTML = `<b style="color:var(--warn-text)">${escapeHtml(why.join(' · '))}</b>`;
        el.title = '暂停期间消息照样进账本，恢复后能补看';
    }
    else {
        el.textContent = '运行中';
        el.title = '';
    }
}
export async function setGate(scope, paused) {
    try {
        await api('/api/gate', { method: 'POST', body: JSON.stringify({ scope, paused }) });
        /**
         * 本地先翻转，不等下一次 status 推送。
         * status 是 2 秒一轮，点完等两秒才变，用户会以为没点上、再点一次，
         * 结果又翻回去了——这种「点了没反应」最容易被当成 bug。
         */
        if (state.LAST_GATE) {
            const k = scope === 'global' ? 'global' : 'bot';
            renderGate({ ...state.LAST_GATE, [k]: { ...(state.LAST_GATE[k] ?? {}), paused } });
        }
    }
    catch (e) {
        alert(`操作失败: ${e.message}`);
    }
}
$('#btnGateGlobal')?.addEventListener('click', () => {
    setGate('global', !state.LAST_GATE?.global?.paused);
});
$('#btnGateBot')?.addEventListener('click', () => {
    setGate('bot', !state.LAST_GATE?.bot?.paused);
});
$('#btnSend').addEventListener('click', async (e) => {
    const scene = $('#sendScene').value;
    const target = $('#sendTarget').value.trim();
    const content = $('#sendContent').value.trim();
    const hint = $('#sendHint');
    if (!target || !content) {
        hint.textContent = '请填写目标和内容';
        return;
    }
    e.target.disabled = true;
    try {
        await api('/api/send', { method: 'POST', body: JSON.stringify({ scene, target, content }) });
        hint.textContent = '已发送';
        $('#sendContent').value = '';
    }
    catch (err) {
        hint.textContent = '发送失败: ' + err.message;
    }
    finally {
        e.target.disabled = false;
    }
});
