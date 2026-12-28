// 自 web/app.js 拆分（原行号 3555-3672, 3685-3707, 3716-3728, 3741-3769, 3781-3786, 3791-3823, 3828-3836, 3840-3840, 3858-3999, 4007-4019, 4024-4034, 4044-4111, 4118-4128, 4133-4134, 4142-4142, 4151-4212, 4223-4273, 4279-4418, 4422-4522, 4526-4526, 4536-4659, 4667-4699, 4707-4820, 4828-4899, 4907-5013, 5017-5069, 5074-5097, 5117-5140, 5149-5154, 5165-5176, 5185-5190, 5204-5222, 5229-5255, 5263-5375, 5381-5440, 5446-5449, 5455-5489, 5496-5717, 5726-5828, 5832-5876, 5882-5883, 5891-5903, 5909-5934, 5940-5955, 5963-6010, 6018-6084, 6090-6119, 6127-6134, 6143-6338, 6346-6431, 6442-6529）
// 插件注册的面板页面、统计、体检、插件、插件列表视图偏好、事件账本、事件订阅与接收、插件刷新与市场、下载源、插件设置面板
import { state } from './state.js';
import { $, $$, askDialog, confirmDialog, errText, toast } from './dom.js';
import { api } from './api.js';
import { resolveTheme } from './appearance.js';
import { fmtAgo, ledgerAvatar, shortId } from './fmt.js';
import { activateTab, safeLoad, setPluginSubtab, tabButton } from './nav.js';
import { SOURCE_LABEL, agoText, escapeHtml, loadOnebot, verifyTag } from './pages-people.js';
import { emptyAction } from './p1.js';
import { chatNames, chatRememberName } from './chat.js';
/* ---------------- 插件注册的面板页面 ---------------- */
/**
 * 把插件注册的页面挂到标签栏上。
 *
 * 每次插件列表刷新都重跑一遍：插件装了/卸了/重载了，页面也跟着变。
 * 已存在的标签不重建，避免正在看的页面被刷掉。
 */
export async function loadPluginPages() {
    let list = [];
    try {
        list = await api('/api/pages');
    }
    catch {
        return; // 拿不到就不显示，不影响其它页
    }
    const nav = $('#pluginPageItems');
    const main = $('main');
    if (!nav || !main)
        return;
    const wanted = new Set(list.map((p) => `page:${p.key}`));
    /**
     * 先记住当前停在哪一页，再去删失效的插件面板。
     *
     * 原实现是在函数末尾才读 $('.panel.active')，但那一页可能刚被下面的
     * .panel[data-plugin-page] 清理删掉了 —— 读到 null，「插件卸载后回退概览」
     * 就永远不成立；activateTab() 不跑，syncNav() 也不跑，面包屑还停在旧页名，
     * 内容区则整个空着。这是 HEAD 就有的 bug，不是 2026-11-06 重构引入的。
     */
    const activeId = $('.panel.active')?.id?.replace(/^tab-/, '') ?? '';
    // 去掉已经不存在的
    $$('.tab-item[data-plugin-page]').forEach((b) => {
        if (!wanted.has(b.dataset.tab))
            b.remove();
    });
    $$('.panel[data-plugin-page]').forEach((p) => {
        if (!wanted.has(p.dataset.tab))
            p.remove();
    });
    for (const p of list) {
        const tabName = `page:${p.key}`;
        if ($$('.tab-item').some((b) => b.dataset.tab === tabName))
            continue;
        const btn = document.createElement('button');
        btn.className = 'tab-item';
        btn.dataset.tab = tabName;
        btn.dataset.pluginPage = p.key;
        btn.textContent = p.label;
        btn.title = `来自插件 ${p.pluginId}`;
        nav.appendChild(btn);
        const sec = document.createElement('section');
        sec.className = 'panel';
        sec.id = `tab-${tabName}`;
        sec.dataset.pluginPage = p.key;
        sec.dataset.tab = tabName;
        const frame = document.createElement('iframe');
        frame.className = 'plugin-page';
        frame.title = p.label;
        /**
         * 只给脚本、表单和弹窗，**不给 allow-same-origin**。
         *
         * 以前这两个都开，注释自己都写着「等于没有隔离」——因为确实没有：
         * 同源意味着插件页能读 parent.document 和 localStorage，而 localStorage
         * 里存着面板访问密钥。于是「装一个插件」就等于「把面板密码交给插件作者」，
         * 而且一个纯 HTML 页面就够了，不需要执行任何后端代码。
         *
         * 现在去掉 allow-same-origin，插件页变成 opaque origin：读不到父页任何
         * 东西，调接口只能靠地址上那把只属于这个页面的令牌（?pt=）。代价是它
         * 不再自动带 Cookie，所以插件页必须用 pt 而不是 key（旧写法仍兼容）。
         *
         * `allow-popups` + `allow-popups-to-escape-sandbox` 是后加的，理由很具体：
         * 插件常要打开一个本机服务（锅巴面板在 2536 端口），而沙箱里没有
         * `allow-popups` 时 `window.open` 直接被拦、连报错都没有。
         *
         * 为什么必须带 `-to-escape-sandbox`：如果新窗口继承沙箱，它同样是 opaque
         * origin，那个服务若用 localStorage 存登录态（锅巴就是）会直接白屏。
         * 放开这一项不会泄露面板密钥 —— 新窗口是独立 origin，且我们用
         * `noopener` 打开，`window.opener` 是 null，回不到面板。
         *
         * 剩下的风险仅剩「插件能弹窗」，而插件本来就能在宿主进程里跑后端代码，
         * 这点权限不算新增攻击面。
         */
        frame.setAttribute('sandbox', 'allow-scripts allow-forms allow-popups allow-popups-to-escape-sandbox');
        /**
         * 地址在「点开的时候」才算，不在这里定死：
         * 页面数据是跟着当前机器人的，切了机器人必须重新拼地址才能拿到对的 bot。
         */
        frame.dataset.key = p.key;
        // 页面令牌：不是面板密钥，只对这一个插件自己的接口有效
        frame.dataset.token = p.token || '';
        /**
         * **不在建标签时设 src。**
         *
         * 上一版是「建好就开始加载，点过去就是现成的」，出发点是好的，但代价是：
         * 打开面板的瞬间把所有插件页一次性拉起来（斗罗后台那种 37KB HTML + 几百行
         * 内联脚本 + 自己再拉数据），几个插件一起抢主线程，第一次打开明显卡。
         *
         * 现在改成空闲预载：`requestIdleCallback` 里补上 src，用户点过去时多半已经好了；
         * 真没载完也不怕——`activateTab` 里本来就有「地址不一致就设上」的兜底。
         * 顺带一个好处：切机器人后未打开过的页面不会拿旧 bot 的地址预载两次。
         */
        idlePreloadPage(frame);
        sec.appendChild(frame);
        main.appendChild(sec);
    }
    // 一个插件页面都没有时，菜单里别留一条空的分隔线和「插件页面」标题
    const hasPages = nav.children.length > 0;
    const sep = $('#pluginPageSep');
    const label = $('#pluginPageLabel');
    if (sep)
        sep.hidden = !hasPages;
    if (label)
        label.hidden = !hasPages;
    /**
     * 分组标题上的项数：插件这一组是「插件管理 + N 个插件页面」，动态算。
     * 其余 4 组是静态 HTML 写死的数字，只有这一组会随插件安装变化。
     */
    const cnt = $('#navCountPlugin');
    if (cnt)
        cnt.textContent = String(1 + nav.children.length);
    // 正停在被删掉的那个插件页上（插件卸载了），退回概览，别让内容区空着
    if (activeId.startsWith('page:') && !tabButton(activeId))
        activateTab('overview');
}
/**
 * 插件页面 iframe 的地址：带**页面令牌**、当前机器人和完整外观状态。
 *
 * 这里刻意不带 accessKey —— iframe 是 opaque origin，插件页一行
 * `location.search` 就能读到地址上的所有参数，带 key 等于把面板密钥
 * 交给插件作者。令牌只对这一个插件的接口有效（服务端 pageTokenAllows 收口），
 * 泄露了也换不到面板权限。
 *
 * 外观参数也只含颜色与开关，不含背景图本体：blob 只在父页有效，
 * 玻璃效果由服务端下发的 CSS 变量 + 父页 iframe 的背景负责。
 */
export function pluginPageUrl(key, token) {
    const q = new URLSearchParams();
    if (token)
        q.set('pt', token);
    if (state.CURRENT_BOT)
        q.set('bot', state.CURRENT_BOT);
    /**
     * 服务端只认白名单，颜色一律按 hex 校验；这里发的是 APPEARANCE 里的
     * 收敛值（normalizeAppearance 已校验过 hex），两边口径一致。
     */
    q.set('theme', resolveTheme());
    if (state.APPEARANCE) {
        q.set('preset', state.APPEARANCE.preset);
        q.set('base', state.APPEARANCE.base);
        q.set('seed', state.APPEARANCE.seed);
        q.set('ink', state.APPEARANCE.ink);
        const glass = state.APPEARANCE.bg.on && Boolean(state.bgObjectUrl);
        if (glass) {
            q.set('glass', '1');
            q.set('alpha', String(state.APPEARANCE.bg.alpha));
        }
    }
    const s = q.toString();
    return `/api/pages/${encodeURIComponent(key)}/html${s ? `?${s}` : ''}`;
}
/**
 * 空闲时预载一个插件页。
 *
 * 为什么不是立刻设 src：打开面板那一瞬间所有插件页一起加载，会跟首屏的
 * 状态、插件列表抢主线程和连接，表现为「第一次打开卡一下」。
 * 放到空闲时段做，用户点过去时基本已经好了；`activateTab` 另有兜底。
 */
export function idlePreloadPage(frame) {
    const run = () => {
        // 已经加载过（点开过 / 别处设过）就别打断它
        if (!frame.isConnected || frame.getAttribute('src') || !frame.dataset.key)
            return;
        frame.src = pluginPageUrl(frame.dataset.key, frame.dataset.token);
    };
    if (typeof requestIdleCallback === 'function') {
        requestIdleCallback(run, { timeout: 4000 });
    }
    else {
        // Safari 到现在还不支持 requestIdleCallback，退化成「等首屏忙完」
        setTimeout(run, 1500);
    }
}
/**
 * 跟着进程重启自动换令牌。
 *
 * 页面令牌只存在服务端内存里，进程重启就全部重新生成。而面板页如果是在重启
 * **之前**打开的，iframe 里还挂着旧令牌，插件页的所有请求都会被判成跨站
 * （403），表现为「数据空白」或者直接 `Failed to fetch` —— 用户完全看不出
 * 是重启导致的，只会觉得面板坏了。
 *
 * 这里定期问一次页面列表：令牌变了就更新 iframe 的地址并重载它。
 * 只在令牌真的变化时才重载（也就是重启过），平时不会打断用户操作。
 */
export async function refreshPageTokens() {
    let list = null;
    try {
        list = await api('/api/pages');
    }
    catch {
        return 0;
    }
    if (!Array.isArray(list))
        return 0;
    let reloaded = 0;
    for (const p of list) {
        for (const f of $$('.plugin-page')) {
            if (f.dataset.key !== p.key)
                continue;
            if (f.dataset.token === (p.token || ''))
                continue;
            f.dataset.token = p.token || '';
            // 只重载已经打开过的（没加载过的不去碰，免得白跑一次请求）
            if (f.getAttribute('src')) {
                f.src = pluginPageUrl(f.dataset.key, f.dataset.token);
                reloaded += 1;
            }
        }
    }
    return reloaded;
}
// 15 秒足够快，又不会给面板添负担；令牌不变时这里什么都不做
setInterval(() => {
    refreshPageTokens();
}, 15000);
/**
 * 切回面板时立刻补一次。
 *
 * 两个真实场景：
 *   1. 浏览器会把后台标签页的定时器降频（Chrome 最长到 1 分钟一次），
 *      所以「去改个配置再切回来」最容易撞上旧令牌
 *   2. 保存配置会触发 config-watch 热加载，插件被卸载重载 → 页面令牌
 *      跟着重新生成 → 已打开的 iframe 立刻变无效
 * 回来这一下立刻修，比等定时器体感好得多。
 */
window.addEventListener('focus', () => {
    refreshPageTokens();
});
document.addEventListener('visibilitychange', () => {
    if (!document.hidden)
        refreshPageTokens();
});
/* ---------------- 统计 ---------------- */
/** 每天一根柱子，纯 CSS 不用图表库——多引一个库就破了零依赖 */
export function renderStatsChart(series) {
    if (!series?.length)
        return '<div class="empty">还没有数据</div>';
    const max = Math.max(1, ...series.map((s) => s.messages));
    return ('<div class="bars">' +
        series
            .map((s) => {
            const h = Math.max(2, Math.round((s.messages / max) * 100));
            const zero = s.messages === 0 ? ' zero' : '';
            return `<div class="bar-wrap" title="${escapeHtml(s.day)}：${s.messages} 条 / ${s.commands} 个命令">
          <div class="bar${zero}" style="height:${h}%"></div>
          <span class="bar-day">${escapeHtml(s.day.slice(5))}</span>
        </div>`;
        })
            .join('') +
        '</div>');
}
/** 排行条：名字 + 占比条 + 数值 */
export function renderStatList(items, label, value, unit = '') {
    if (!items?.length)
        return `<div class="empty">暂无数据${emptyAction('去检查配置', 'go-config')}</div>`;
    const max = Math.max(1, ...items.map(value));
    return items
        .map((it) => `<div class="stat-row">
        <span class="stat-name" title="${escapeHtml(label(it))}">${escapeHtml(label(it))}</span>
        <span class="stat-track"><i style="width:${Math.round((value(it) / max) * 100)}%"></i></span>
        <span class="stat-val">${value(it)}${unit}</span>
      </div>`)
        .join('');
}
/** 统计页只在打开时轮询，切走就停——和插件指标一个思路，不在后台白耗请求 */
export function startStatsPolling() {
    stopStatsPolling();
    state.statsTimer = setInterval(loadStats, 10000);
}
export function stopStatsPolling() {
    if (state.statsTimer)
        clearInterval(state.statsTimer);
    state.statsTimer = null;
}
/* ---------------- 体检 ---------------- */
export const DOCTOR_ICON = { ok: '✓', warn: '!', error: '✕' };
/**
 * 跑一遍体检并渲染。
 *
 * 自动跑一次：用户最常问的就是「我配好了为什么没反应」，与其等他去点，
 * 不如打开面板就告诉他。只有出现 error 时才自动展开，全绿就只留一行字。
 */
/**
 * 首次体检：等网关就绪再跑。
 *
 * 以前是打开面板立刻体检。刚启动时网关还在握手，state 是 starting，
 * 体检必定报「还没连上」——用户打开面板看到的第一个东西就是一条黄字，
 * 而他其实什么都没做错，几秒后自己就好了。
 *
 * 现在：状态还在 starting / idle 就等，连上（或明确失败、被下线）再跑。
 * 最多等 12 秒——12 秒还没连上，那是真有问题，这时候报出来才有意义。
 */
export async function doctorWhenReady({ maxWaitMs = 12000 } = {}) {
    const deadline = Date.now() + maxWaitMs;
    while (Date.now() < deadline) {
        const s = await api('/api/status').catch(() => null);
        const st = s?.state;
        // 已经就绪，或者明确失败 / 被下线：都别等了
        if (st === 'online' || st === 'offline' || st === 'stopped' || st === 'error' || s?.mock)
            break;
        await new Promise((r) => setTimeout(r, 800));
    }
    loadDoctor();
}
export async function loadDoctor({ expand } = {}) {
    const list = $('#doctorList');
    const summary = $('#doctorSummary');
    if (!list || !summary)
        return;
    summary.textContent = '检查中…';
    let d;
    try {
        d = await api('/api/doctor');
    }
    catch (e) {
        summary.textContent = `检查失败：${e.message}`;
        return;
    }
    const items = d.items ?? [];
    const bad = items.filter((x) => x.level === 'error');
    const warn = items.filter((x) => x.level === 'warn');
    summary.textContent = d.summary || '';
    summary.className = bad.length ? 'hint err-text' : 'hint';
    list.innerHTML = items
        .map((x) => `<div class="doctor-item ${x.level}">
        <span class="doctor-icon">${DOCTOR_ICON[x.level] ?? '·'}</span>
        <div class="doctor-body">
          <b>${escapeHtml(x.title)}</b>
          <div class="doctor-detail">${escapeHtml(x.detail)}</div>
          ${x.fix ? `<div class="doctor-fix">→ ${escapeHtml(x.fix)}</div>` : ''}
        </div>
      </div>`)
        .join('');
    // 全绿就不占地方，只留标题那一行
    list.hidden = expand === true ? false : !(bad.length || warn.length);
}
export async function loadStats() {
    const days = Number($('#statsDays')?.value) || 7;
    const tip = $('#statsUnavailable');
    const cards = $('#statsCards');
    const chart = $('#statsChart');
    const foot = $('#statsFoot');
    let d;
    try {
        d = await api(`/api/stats?days=${days}`);
        /** 群名只拉一次（按机器人缓存），拉不到就用短码兜底，别让排行等它 */
        if (!GROUP_NAMES.size)
            await loadGroupNames();
    }
    catch (e) {
        if (tip) {
            tip.hidden = false;
            tip.textContent = `统计读取失败：${e.message}`;
        }
        return;
    }
    if (!d?.available) {
        if (tip) {
            tip.hidden = false;
            tip.textContent =
                '统计不可用：当前 Node 不支持内置 SQLite（需要 22.5 以上）。其它功能不受影响。';
        }
        if (cards)
            cards.innerHTML = '';
        if (chart)
            chart.innerHTML = '';
        if (foot)
            foot.textContent = '';
        return;
    }
    if (tip)
        tip.hidden = true;
    if (cards) {
        cards.innerHTML = [
            ['今日消息', d.today.messages],
            ['今日活跃', d.today.users],
            ['今日命令', d.today.commands],
            ['累计消息', d.total],
            ['成员档案', d.members.total],
            ['7 日活跃成员', d.members.active],
        ]
            .map(([k, v]) => `<div class="card"><div class="k">${k}</div><div class="v">${v}</div></div>`)
            .join('');
    }
    if (chart)
        chart.innerHTML = renderStatsChart(d.series);
    if (foot) {
        // 措辞要和表结构对得上：确实存了会话/成员 id，别写成「只有数量」
        foot.textContent = `明细保留 ${d.retentionDays} 天；只记录数量、时间与会话/成员 id，不存消息正文。`;
    }
    const cmds = $('#statsTopCommands');
    if (cmds)
        cmds.innerHTML = renderStatList(d.topCommands, (x) => '/' + x.name, (x) => x.count, ' 次');
    const chats = $('#statsTopChats');
    if (chats) {
        /**
         * scope 存的是 msg.kind，取值只有 group / c2c / guild / dm
         * （见 src/events.js 的 message 字段）。别写成 'channel'——那个值不存在。
         */
        const scopeName = (s) => (s === 'group' ? '群' : s === 'guild' ? '频道' : '私聊');
        /**
         * 会话名：以前一律 `chatId.slice(0,10)…`，一列 openid 前缀根本认不出是哪个群。
         * 群名走 `/api/groups` 那份缓存（有就显示名字，没有才退回短码）。
         */
        chats.innerHTML = renderStatList(d.topChats, (x) => {
            const nm = x.scope === 'group' ? (GROUP_NAMES.get(String(x.chatId)) || '') : '';
            return nm ? `${nm}` : `${scopeName(x.scope)} ${shortId(String(x.chatId))}`;
        }, (x) => x.messages, ' 条');
        /**
         * 行可点：直接跳到消息记录页的那个会话。
         * 群聊/私聊才有对应的会话视图，频道和频道私信跳不过去，不给手型。
         */
        chats.querySelectorAll('.stat-row').forEach((row, i) => {
            const x = d.topChats?.[i];
            const kind = String(x?.scope ?? '') === 'group' ? 'group' : 'c2c';
            if (!x?.chatId || (x.scope !== 'group' && x.scope !== 'c2c'))
                return;
            row.dataset.chat = String(x.chatId);
            row.dataset.kind = kind;
            row.dataset.name = GROUP_NAMES.get(String(x.chatId)) || '';
            row.title = '点开这个会话';
            row.style.cursor = 'pointer';
        });
    }
}
/**
 * 群名缓存：openid → 群名。
 *
 * 统计页的会话排行、权限页的作用域下拉都要它。按机器人切换清空——
 * 不同机器人所在的群不一样，串了会显示成别人的群名。
 */
export const GROUP_NAMES = new Map();
export async function loadGroupNames() {
    try {
        const list = await api('/api/groups');
        GROUP_NAMES.clear();
        for (const g of list || []) {
            const id = String(g?.groupOpenid || '');
            const nm = String(g?.groupName || '').trim();
            if (id && nm)
                GROUP_NAMES.set(id, nm);
        }
    }
    catch { /* 拉不到就退回短码，不影响排行本身 */ }
}
/* ---------------- 插件 ---------------- */
/** 把插件上报的指标渲染成小 chip，最多 3 个 */
export function renderDashChips(metrics) {
    return (metrics ?? [])
        .slice(0, 3)
        .map((m) => `<span class="dash-chip">${escapeHtml(m.label)} <b>${escapeHtml(String(m.value))}${m.unit ? escapeHtml(m.unit) : ''}</b></span>`)
        .join('');
}
/**
 * 只刷新指标，**不重建卡片**。
 *
 * 整块重绘会让滚动位置丢失、正在点的按钮消失，用户会以为界面在抽风。
 * 所以这里只改 .plugin-metrics 的 innerHTML。
 */
export async function refreshPluginDashboards() {
    const wrap = $('#pluginList');
    if (!wrap || !wrap.querySelector('.plugin'))
        return;
    let dash;
    try {
        dash = await api('/api/plugins/dashboard');
    }
    catch {
        return; // 网络抖一下不打断轮询，下一轮继续
    }
    for (const [id, d] of Object.entries(dash || {})) {
        const card = wrap.querySelector(`.plugin[data-id="${CSS.escape(id)}"]`);
        if (!card)
            continue;
        const html = renderDashChips(d?.metrics);
        let box = card.querySelector('.plugin-metrics');
        if (box) {
            box.innerHTML = html;
            if (!html)
                box.remove(); // 指标清空了，容器也别留着占位
        }
        else if (html) {
            // 首次没指标、后来才有了：补一个容器
            const info = card.querySelector('.info');
            if (info) {
                box = document.createElement('div');
                box.className = 'plugin-metrics';
                box.innerHTML = html;
                info.appendChild(box);
            }
        }
    }
}
export function startPluginDashPolling() {
    stopPluginDashPolling();
    state.pluginDashTimer = setInterval(refreshPluginDashboards, 5000);
}
export function stopPluginDashPolling() {
    if (state.pluginDashTimer)
        clearInterval(state.pluginDashTimer);
    state.pluginDashTimer = null;
}
/** 插件卡片上的声明摘要：命令/工具/钩子数量 + 版本要求 */
export function renderDecl(p) {
    const pr = p.provides || {};
    const bits = [];
    if (pr.commands?.length)
        bits.push(`命令 ${pr.commands.length}`);
    if (pr.tools?.length)
        bits.push(`工具 ${pr.tools.length}`);
    if (pr.hooks?.length)
        bits.push(`钩子 ${pr.hooks.length}`);
    const eng = Object.entries(p.engines || {});
    if (!bits.length && !eng.length)
        return '';
    const detail = [
        pr.commands?.length ? `命令：${pr.commands.join('、')}` : '',
        pr.tools?.length ? `工具：${pr.tools.join('、')}` : '',
        pr.hooks?.length ? `钩子：${pr.hooks.join('、')}` : '',
    ].filter(Boolean).join('；');
    const engText = eng.map(([k, v]) => `${k} ${v}`).join(' / ');
    return [
        bits.length
            ? `<span class="hint" title="${escapeHtml(detail)}">声明 ${escapeHtml(bits.join(' · '))}</span>`
            : '',
        eng.length
            ? `<span class="hint" title="插件声明的版本要求">${p.enginesOk === false ? '⚠ ' : ''}需 ${escapeHtml(engText)}</span>`
            : '',
    ].join('');
}
/**
 * 顶部「N 个插件有新版本」提示。
 *
 * 单独抽出来：更新检查是**异步补进来**的，画列表的时候还不知道结果。
 */
export function renderUpdateTip(upd) {
    const tip = $('#pluginUpdateTip');
    if (!tip)
        return;
    const n = (upd.updates || []).length;
    tip.innerHTML = n
        ? `<b>${n} 个插件有新版本</b>，去「插件市场」一键更新。` +
            `<a href="javascript:void(0)" id="lnkUpdateAll">全部更新</a>`
        : '';
    const lnk = $('#lnkUpdateAll');
    if (lnk)
        lnk.addEventListener('click', () => updateAllFromMarket());
}
/* ---------------- 插件列表：视图偏好 / 筛选工具 ---------------- */
/** 视图偏好键：和侧栏紧凑模式同一套 localStorage 范式，隐私模式下静默失败 */
export const PLUGIN_VIEW_KEY = 'roost_plugin_view';
export const PLUGIN_VIEWS = ['list', 'grid', 'large'];
/** 已安装列表的视图状态；all/dash/updates 是缓存，筛选排序只重渲染不请求 */
/**
 * 手机端一次渲染多少张插件卡。插件卡片在手机上大约一屏一张，
 * 三十个插件就是三十屏，先给 10 个，剩下的点「显示更多」按需追加。
 * 桌面不限量，行为和以前一致。
 */
export const PLUGIN_PAGE = 10;
/**
 * 与 CSS 的 720px 断点保持一致；列表分页都按它判断。
 *
 * 必须定义在这里（而不是挪到表格卡片化那段）：`renderPluginRows` 与
 * `openLedgerChat` 都在它上面，虽然调用发生在 `await` 之后、运行时不会踩 TDZ，
 * 但同一个文件里跨 5000 行引用一个 `const` 太脆——挪一次代码顺序就炸。
 */
export const isPhoneView = () => window.matchMedia('(max-width: 720px)').matches;
export const PLUGINS = { all: [], dash: {}, updates: {}, q: '', status: '', sort: '', shown: PLUGIN_PAGE };
/** 输入防抖：搜索框用，避免每次按键都重画整个列表 */
export function debounce(fn, ms = 180) {
    let timer;
    return (...args) => {
        clearTimeout(timer);
        timer = setTimeout(() => fn(...args), ms);
    };
}
/** 版本比较：a>b 为 1，a<b 为 -1，相等 0。按 . 和 - 分段，纯数字段按数值比 */
export function compareVersion(a, b) {
    const pa = String(a || '0').split(/[.-]/);
    const pb = String(b || '0').split(/[.-]/);
    for (let i = 0; i < Math.max(pa.length, pb.length); i++) {
        const x = pa[i] ?? '0';
        const y = pb[i] ?? '0';
        const nx = Number(x);
        const ny = Number(y);
        if (Number.isFinite(nx) && Number.isFinite(ny)) {
            if (nx !== ny)
                return nx > ny ? 1 : -1;
        }
        else if (x !== y) {
            return x > y ? 1 : -1;
        }
    }
    return 0;
}
/** 状态归一：筛选、排序、徽章共用一份口径 */
export function pluginState(p) {
    if (p.error || (p.runtimeErrors && p.runtimeErrors.length))
        return 'error';
    if (!p.enabled)
        return 'disabled';
    if (p.loaded)
        return 'running';
    return 'idle';
}
export const PLUGIN_STATE_ORDER = ['running', 'idle', 'disabled', 'error'];
export const PLUGIN_STATE_TEXT = {
    running: '运行中', idle: '未加载', disabled: '已禁用', error: '出错',
};
/** 切换视图：只改容器 class，不重建卡片、不重新请求，滚动位置原样保留 */
export function applyPluginView() {
    let view = 'grid';
    try {
        const saved = localStorage.getItem(PLUGIN_VIEW_KEY);
        if (PLUGIN_VIEWS.includes(saved))
            view = saved;
    }
    catch { }
    ['pluginList', 'marketList'].forEach((id) => {
        const el = document.getElementById(id);
        if (!el)
            return;
        el.classList.remove('view-list', 'view-grid', 'view-large');
        el.classList.add(`view-${view}`);
    });
    document.querySelectorAll('.view-btn').forEach((btn) => {
        const on = btn.dataset.view === view;
        btn.classList.toggle('on', on);
        btn.setAttribute('aria-pressed', String(on));
    });
}
/**
 * 把「可更新」标记补到**已经画好的**卡片上——不重建卡片。
 *
 * 整块重绘会丢滚动位置、把用户正在点的按钮弄没（`refreshPluginDashboards` 同一个教训）。
 * 而更新检查要走市场索引（秒级），列表是毫秒级的，所以两件事必须分开。
 *
 * 反方向也要处理：结果里**没有**的插件说明它已经是最新，旧标记和「更新」按钮要摘掉，
 * 否则更新完还一直挂着「可更新 4.4.6」，看着像没成功。
 */
export function applyUpdateMarks(upd) {
    // 结果存进缓存：筛选/排序重渲染时，「可更新」标记和按钮不能丢
    PLUGINS.updates = Object.fromEntries((upd.updates || []).map((u) => [u.id, u]));
    // 先刷顶部提示：列表可能是空的（插件全卸载了），提示也得跟着清掉
    renderUpdateTip(upd);
    const wrap = $('#pluginList');
    if (!wrap || !wrap.querySelector('.plugin'))
        return;
    const map = new Map((upd.updates || []).map((u) => [u.id, u]));
    for (const card of wrap.querySelectorAll('.plugin')) {
        const id = card.dataset.id;
        const u = map.get(id);
        const oldBtn = card.querySelector('[data-update-one]');
        if (!u) {
            card.querySelector('.upd-tag')?.remove();
            oldBtn?.remove();
            continue;
        }
        if (oldBtn) {
            // 已经有按钮了：只同步版本号，别重建（按钮上可能正显示「更新中…」）
            oldBtn.dataset.from = u.current;
            oldBtn.dataset.to = u.latest;
            if (u.name)
                oldBtn.dataset.name = u.name;
            continue;
        }
        const title = card.querySelector('.plugin-title');
        if (title && !title.querySelector('.upd-tag')) {
            const tag = document.createElement('span');
            tag.className = 'upd-tag';
            tag.textContent = `可更新 ${u.latest}`;
            title.appendChild(tag);
        }
        const actions = card.querySelector('.plugin-actions');
        if (!actions)
            continue;
        const btn = document.createElement('button');
        btn.className = 'btn small primary';
        btn.dataset.updateOne = id;
        btn.dataset.from = u.current;
        btn.dataset.to = u.latest;
        btn.dataset.name = u.name || id;
        btn.textContent = '更新';
        // 点击统一走 #pluginList 上的事件委托（见 bindPluginListActions），列表重建也不会重复绑
        actions.prepend(btn);
    }
}
/**
 * 按当前筛选/排序重渲染已安装插件。
 * 只从 PLUGINS 缓存取数，不请求后端——搜索/切状态/排序都是纯前端操作。
 */
export function renderPluginRows() {
    const wrap = $('#pluginList');
    if (!wrap)
        return;
    const q = PLUGINS.q.trim().toLowerCase();
    let rows = PLUGINS.all.filter((p) => {
        if (q) {
            const hay = [p.id, p.name, p.shortDesc, p.description, ...(p.tags || [])]
                .filter(Boolean).join(' ').toLowerCase();
            if (!hay.includes(q))
                return false;
        }
        if (PLUGINS.status === 'update')
            return !!PLUGINS.updates[p.id];
        if (PLUGINS.status)
            return pluginState(p) === PLUGINS.status;
        return true;
    });
    if (PLUGINS.sort === 'name') {
        rows.sort((a, b) => String(a.name || a.id).localeCompare(String(b.name || b.id), 'zh-CN'));
    }
    else if (PLUGINS.sort === 'status') {
        rows.sort((a, b) => PLUGIN_STATE_ORDER.indexOf(pluginState(a)) - PLUGIN_STATE_ORDER.indexOf(pluginState(b)) ||
            String(a.name || a.id).localeCompare(String(b.name || b.id), 'zh-CN'));
    }
    else if (PLUGINS.sort === 'version') {
        rows.sort((a, b) => compareVersion(b.version, a.version));
    }
    const count = $('#pluginCount');
    if (count) {
        count.textContent = isPhoneView() && rows.length > PLUGINS.shown
            ? `已显示 ${Math.min(PLUGINS.shown, rows.length)} / ${rows.length}（共 ${PLUGINS.all.length}）`
            : `显示 ${rows.length} / ${PLUGINS.all.length}`;
    }
    if (!PLUGINS.all.length) {
        wrap.innerHTML = '<div class="empty">还没有插件，把文件夹放进 plugins/ 即可</div>';
        return;
    }
    if (!rows.length) {
        wrap.innerHTML = `<div class="empty">没有匹配的插件，换个关键词或状态试试 ${emptyAction('清除筛选', 'clear-plugins')}</div>`;
        return;
    }
    /**
     * 手机上按 PLUGIN_PAGE 分页：插件卡一屏一张，三十个就是三十屏。
     * 桌面保持不限量——网格密度够，多一次点击反而是负担。
     */
    const phone = isPhoneView();
    const visible = phone ? rows.slice(0, PLUGINS.shown) : rows;
    wrap.innerHTML = visible.map((p) => {
        // 插件自己上报的指标，卡片上最多露 3 个，详情在「设置 → 运行数据」
        const d = PLUGINS.dash[p.id];
        const chips = renderDashChips(d?.metrics);
        const u = PLUGINS.updates[p.id];
        const state = pluginState(p);
        const badgeCls = state === 'running' ? 'on' : state === 'disabled' ? 'off' : '';
        return `
      <div class="plugin" data-id="${escapeHtml(p.id)}" data-name="${escapeHtml(p.name || p.id)}" data-state="${state}">
        <div class="plugin-body">
          <div class="plugin-head">
            <div class="plugin-title">
              ${p.icon
            ? `<img class="plugin-icon" src="${escapeHtml(p.icon)}" alt="" loading="lazy">`
            : ''}<span class="name">${escapeHtml(p.name || p.id)}</span>
              <span class="hint plugin-ver">v${escapeHtml(p.version || '0.0.0')}</span>
              ${u ? `<span class="upd-tag">可更新 ${escapeHtml(u.latest)}</span>` : ''}
            </div>
            <button type="button" class="plugin-toggle${p.enabled ? ' on' : ''}" role="switch"
              aria-checked="${p.enabled ? 'true' : 'false'}" data-act="${p.enabled ? 'disable' : 'enable'}"
              title="${p.enabled ? '点击禁用' : '点击启用'} ${escapeHtml(p.name || p.id)}"
              aria-label="${p.enabled ? '禁用' : '启用'}插件 ${escapeHtml(p.name || p.id)}">
              <span class="plugin-toggle-knob"></span>
            </button>
          </div>
          ${(p.shortDesc || p.description)
            ? `<div class="plugin-desc">${escapeHtml(p.shortDesc || p.description)}</div>`
            : ''}
          <div class="plugin-meta">
            <span class="badge ${badgeCls} plugin-status" title="运行状态">${PLUGIN_STATE_TEXT[state]}</span>
            <span class="plugin-id">${escapeHtml(p.id)}</span>
            <span class="kind-tag ${p.kind === 'external' ? 'ext' : 'int'}">
              ${p.kind === 'external' ? '外部 · ' + escapeHtml(p.runtime) : '内建 · node'}
            </span>
            ${p.pid ? `<span class="hint">pid ${p.pid}</span>` : ''}
            ${p.frameworkVersion
            ? `<span class="hint" title="插件声明的框架版本要求">需框架 ${escapeHtml(p.frameworkVersion)}</span>`
            : ''}
            ${renderDecl(p)}
          </div>
          ${chips ? `<div class="plugin-metrics">${chips}</div>` : ''}
          ${p.error
            ? `<div class="err">加载失败: ${escapeHtml(p.error)}${p.errorStack
                ? `<details class="err-stack"><summary>查看堆栈</summary><pre>${escapeHtml(p.errorStack)}</pre></details>`
                : ''}</div>`
            : ''}
          ${(p.runtimeErrors && p.runtimeErrors.length)
            ? `<div class="err"><div>运行期错误（最近 ${p.runtimeErrors.length} 条，插件加载成功但每轮抛错）：</div>
                  ${p.runtimeErrors.slice().reverse().map((e) => `<details class="err-stack"><summary>${escapeHtml(new Date(e.at).toLocaleString('zh-CN'))} · ${escapeHtml(e.message)}</summary><pre>${escapeHtml(e.stack || '')}</pre></details>`).join('')}</div>`
            : ''}
          ${p.menuMissing ? '<div class="err">未提供指令菜单，用户看不到它能做什么</div>' : ''}
        </div>
        <div class="plugin-actions">
          ${u
            ? `<button class="btn small primary" data-update-one="${escapeHtml(p.id)}" data-from="${escapeHtml(u.current)}" data-to="${escapeHtml(u.latest)}" data-name="${escapeHtml(u.name || p.id)}">更新</button>`
            : ''}
          <button class="btn small" data-act="reload">重载</button>
          <button class="btn small" data-act="panel">设置</button>
          <button class="btn small danger" data-act="remove" title="删除插件代码，数据保留">卸载</button>
        </div>
      </div>`;
    }).join('')
        + (phone && rows.length > visible.length
            ? `<div class="plugin-more"><button type="button" class="btn" data-plugin-more>显示更多（还有 ${rows.length - visible.length} 个）</button></div>`
            : '');
    bindPluginListActions(wrap);
    // 缓存里已有更新数据时，同步标记到新画的卡片（第二趟尚未回来也可能发生）
    if (Object.keys(PLUGINS.updates).length)
        applyUpdateMarks({ updates: Object.values(PLUGINS.updates) });
}
export function bindPluginListActions(wrap) {
    if (state.pluginListBound)
        return;
    state.pluginListBound = true;
    wrap.addEventListener('click', async (e) => {
        const upd = e.target.closest('[data-update-one]');
        if (upd) {
            updateFromMarket(upd.dataset.updateOne, upd);
            return;
        }
        const btn = e.target.closest('button[data-act]');
        if (!btn)
            return;
        const card = btn.closest('.plugin');
        if (!card)
            return;
        const id = card.dataset.id;
        // 「设置」不是启停操作，走独立弹窗
        if (btn.dataset.act === 'panel') {
            openPluginPanel(id);
            return;
        }
        /**
         * 卸载是不可逆的（代码目录直接删），必须先问清楚。
         * 数据目录不删——用户重装后还想接着用存档。
         */
        if (btn.dataset.act === 'remove') {
            const name = card.dataset.name || id;
            const ok = await confirmDialog({
                title: `卸载插件「${name}」`,
                message: `会删除 <code>plugins/${escapeHtml(id)}</code> 整个目录，插件代码就没了。\n\n` +
                    '它的<b>数据会保留</b>（群档案、插件存档都在 data/ 里），重装之后还能接着用。\n\n' +
                    '确定卸载？',
                okText: '卸载',
                danger: true,
            });
            if (!ok)
                return;
        }
        btn.disabled = true;
        try {
            await api(`/api/plugins/${encodeURIComponent(id)}/${btn.dataset.act}`, { method: 'POST' });
            await loadPlugins();
        }
        catch (e) {
            alert('操作失败: ' + e.message);
            btn.disabled = false;
        }
    });
}
export async function loadPlugins() {
    // 插件装了/卸了，它注册的面板页面也会变，顺带刷一下标签栏
    loadPluginPages();
    try {
        /**
         * 只等「列表 + 运行数据」——都是毫秒级。
         *
         * 「有没有新版」以前也塞在同一个 `Promise.all` 里，于是整页要陪它等一次市场索引
         * （国内直连 GitHub 常要 8~11 秒才失败切镜像），表现就是进插件页后整块空白。
         * 现在拆成两趟：这里先把卡片画出来，更新标记由 `applyUpdateMarks` 异步补。
         */
        const [list, dash] = await Promise.all([
            api('/api/plugins'),
            api('/api/plugins/dashboard').catch(() => ({})),
        ]);
        PLUGINS.all = list || [];
        PLUGINS.dash = dash || {};
        renderPluginRows();
        // 没有插件就不可能有更新，顺手把上次留下的「N 个有新版本」清掉
        if (!PLUGINS.all.length)
            renderUpdateTip({ updates: [] });
    }
    catch (e) {
        const wrap = $('#pluginList');
        if (wrap)
            wrap.innerHTML = `<div class="empty">加载失败: ${escapeHtml(e.message)}</div>`;
        return;
    }
    /**
     * 第二趟：更新检查（可能要走市场索引，秒级）。
     *
     * 刻意不 await —— 列表已经画出来了，没必要让调用方（比如更新完成后的刷新）干等。
     * 失败就**保持现状**：不能因为一次网络抖动，把已经显示的「可更新」标记全摘掉。
     *
     * 那句「正在检查」是有必要的：冷启动第一次要真连一次市场索引，国内线路
     * 会先直连 GitHub、十几秒失败后才切镜像。这段时间里卡片上没有任何标记，
     * 看着和「全部是最新版」一模一样——那是**错的结论**，得让用户知道还在查。
     * 延迟 800ms 才显示，是因为命中缓存时只要几毫秒，闪一下反而更吵。
     */
    const PENDING_TIP = '正在检查插件更新…';
    const pendingTip = setTimeout(() => {
        const tip = $('#pluginUpdateTip');
        if (tip && !tip.textContent.trim())
            tip.innerHTML = `<span class="hint">${PENDING_TIP}</span>`;
    }, 800);
    api('/api/plugins/updates')
        .then((upd) => applyUpdateMarks(upd))
        .catch(() => {
        // 查不到就把「正在检查」收掉，别让它永远挂着
        const tip = $('#pluginUpdateTip');
        if (tip && tip.textContent.trim() === PENDING_TIP)
            tip.innerHTML = '';
    })
        .finally(() => clearTimeout(pendingTip));
}
/* ---------------- 事件账本 ---------------- */
export const LEDGER_KIND = { group: '群', c2c: '私聊', guild: '频道', dm: '私信' };
export function fmtBytes(n) {
    const v = Number(n) || 0;
    if (v < 1024)
        return `${v} B`;
    if (v < 1024 * 1024)
        return `${(v / 1024).toFixed(1)} KB`;
    if (v < 1024 * 1024 * 1024)
        return `${(v / 1024 / 1024).toFixed(1)} MB`;
    // 依赖 store 可能到 GB 级，只到 MB 会显示成「3120.0 MB」
    return `${(v / 1024 / 1024 / 1024).toFixed(2)} GB`;
}
export function fmtWhen(ts) {
    if (!ts)
        return '-';
    return new Date(Number(ts)).toLocaleString('zh-CN', { hour12: false });
}
/** 列表里用的短格式：年份对「刚才/上周」没意义，省下来的宽度给正文 */
export function fmtShort(ts) {
    if (!ts)
        return '-';
    const d = new Date(Number(ts));
    const p = (n) => String(n).padStart(2, '0');
    return `${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`;
}
export async function loadLedger() {
    const body = $('#ledgerChats');
    if (!body)
        return;
    try {
        /** fast=1 跳过最多 2.5 秒群名等待——群名后台补，别让账本页卡「加载中」 */
        const st = await api('/api/ledger/stats?fast=1');
        renderLedgerStats(st);
        renderLedgerChats(st);
        syncLedgerRetention(st?.retentionDays);
        syncLedgerImages(st);
        /** fast=1 首屏用短码；群名在后台补好后 3 秒静默刷新一次，不阻塞首屏 */
        if ((st?.byChat || []).some((c) => !c?.name || c.name === c.chatId)) {
            setTimeout(async () => {
                try {
                    const again = await api('/api/ledger/stats?fast=1');
                    renderLedgerStats(again);
                    renderLedgerChats(again);
                }
                catch { /* 静默刷新失败就保持短码 */ }
            }, 3000);
        }
    }
    catch (e) {
        body.innerHTML = `<tr><td colspan="5" class="empty">加载失败: ${escapeHtml(e.message)}</td></tr>`;
    }
}
export function renderLedgerStats(st) {
    const el = $('#ledgerStats');
    if (!el)
        return;
    const days = Number(st?.retentionDays);
    const cards = [
        ['记录条数', Number(st?.total ?? 0)],
        ['占用', fmtBytes(st?.bytes)],
        ['保留', days === 0 ? '永久' : `${days} 天`],
    ];
    /**
     * 时间范围用**短格式**：`2026/11/1 01:23:57 → 2026/11/4 21:13:33` 比卡片宽一倍，
     * 会直接溢出到框外（截图实测）。年份在「最近」这个语境里没有信息量，
     * 省下来的宽度正好放进一张卡。
     */
    const range = st?.oldestAt
        ? `${fmtShort(st.oldestAt)}<br>→ ${fmtShort(st.newestAt)}`
        : '还没有记录';
    /**
     * 有图才出这张卡：留档关着时 `mediaRows` 恒为 0，
     * 每台机器都挂一张「图片留档 0 条」的卡只是噪音。
     */
    const mediaRows = Number(st?.mediaRows ?? 0);
    if (mediaRows)
        cards.push(['图片留档', `${mediaRows} 条`]);
    el.innerHTML = cards
        .map(([k, v]) => `<div class="card"><div class="k">${k}</div><div class="v">${escapeHtml(String(v))}</div></div>`)
        .join('') + `<div class="card"><div class="k">时间范围</div><div class="v lg-range-v">${range}</div></div>`;
}
export function renderLedgerChats(st) {
    const body = $('#ledgerChats');
    if (!body)
        return;
    const list = st?.byChat ?? [];
    if (!list.length) {
        body.innerHTML = '<tr><td colspan="5" class="empty">账本里还没有记录（或者账本关着）</td></tr>';
        return;
    }
    body.innerHTML = list
        .map((c) => {
        const id = String(c.chatId ?? '');
        const short = id.length > 14 ? `${id.slice(0, 14)}…` : id;
        /**
         * 群会话优先显示群名（后端 `/api/ledger/stats` 补过一次，没补到就是空串）。
         * 没有再退回 openid 短码——短码虽然难认，但至少能区分是哪一行。
         * 群名不加 `mono`：那是给人读的，等宽字反而更难扫。
         */
        /** 后端没补到群名时用前端本地缓存（跨刷新记住），仍是短码就显示短码 */
        const name = String(c.name ?? '').trim() || String(chatNames()[id] ?? '').trim();
        if (name)
            chatRememberName(id, name);
        return `<tr>
        <td class="lg-chat${name ? '' : ' mono'}" title="${escapeHtml(name ? `${name} · ${id}` : id)}">${escapeHtml(name || short)}</td>
        <td class="lg-kind">${escapeHtml(LEDGER_KIND[c.kind] ?? c.kind ?? '')}</td>
        <td class="num lg-num">${Number(c.rows ?? 0)}</td>
        <td class="lg-range">${escapeHtml(fmtShort(c.oldestAt))} → ${escapeHtml(fmtShort(c.newestAt))}</td>
        <td class="lg-ops">
          <button class="btn small" data-ledger-open="${escapeHtml(id)}" data-ledger-name="${escapeHtml(name)}">查看</button>
          <button class="btn small danger" data-ledger-del="${escapeHtml(id)}">删除</button>
        </td>
      </tr>`;
    })
        .join('');
}
export function syncLedgerRetention(days) {
    const sel = $('#ledgerRetention');
    const input = $('#ledgerRetentionDays');
    if (!sel || !input)
        return;
    const d = Number(days);
    const known = ['0', '7', '30'];
    if (known.includes(String(d))) {
        sel.value = String(d);
        input.style.display = 'none';
    }
    else {
        sel.value = 'custom';
        input.style.display = '';
        input.value = String(d);
    }
}
/**
 * 图片留档开关的回填。
 *
 * 关着的时候给一句「已过去的消息不补」——用户点开开关时最容易的误解
 * 就是「打开之后以前的图也会出现」，而实际只从下一条消息开始。
 */
export function syncLedgerImages(st) {
    const on = $('#ledgerSaveImages');
    const kb = $('#ledgerImageMax');
    const hint = $('#ledgerMediaHint');
    if (on)
        on.checked = st?.saveImages === true;
    if (kb)
        kb.value = String(Number(st?.imageMaxKb ?? 2048));
    if (hint) {
        const n = Number(st?.mediaRows ?? 0);
        hint.textContent = n
            ? `已留档 ${n} 条消息的图片`
            : '开启后新收到的图片会下载留档；已过去的消息不补';
    }
}
export async function openLedgerChat(chatId, name = '') {
    /**
     * 群名存下来：结果行点「跳到聊天」时要靠它当会话标题，不然只能显示一串 openid。
     * 手机上一页 50 条等于往下滚十几屏，服务端本来就支持分页，直接把页大小压到 20。
     */
    state.ledgerView = { chatId, name: String(name ?? '').trim(), page: 1, pages: 1, total: 0, limit: isPhoneView() ? 20 : 50 };
    const box = $('#ledgerRowsBox');
    if (box)
        box.hidden = false;
    const t = $('#ledgerRowsTitle');
    /** 有群名就写群名（加短码备查），没有就只写短码 */
    if (t) {
        const short = String(chatId).slice(0, 14);
        const label = String(name ?? '').trim();
        t.textContent = label ? `记录 · ${label}（${short}…）` : `记录 · ${short}`;
    }
    const body = $('#ledgerRows');
    if (body)
        body.innerHTML = '<tr><td colspan="3" class="empty">加载中…</td></tr>';
    await loadLedgerRows();
}
/**
 * 分页条：页码、总页数、总条数、上一页 / 下一页可用性。
 *
 * 输入框正在打字时**不回写 value**——用户敲「12」敲到一半，这里把 value 改成
 * 「1」就把光标顶掉了。
 */
export function renderLedgerPager() {
    const prev = $('#ledgerPrev');
    const next = $('#ledgerNext');
    const input = $('#ledgerPageInput');
    const pages = $('#ledgerPages');
    const total = $('#ledgerTotal');
    if (input) {
        input.max = String(state.ledgerView.pages);
        if (document.activeElement !== input)
            input.value = String(state.ledgerView.page);
    }
    if (pages)
        pages.textContent = String(state.ledgerView.pages);
    if (total)
        total.textContent = state.ledgerView.total ? `共 ${state.ledgerView.total} 条` : '没有记录';
    if (prev)
        prev.disabled = state.ledgerView.page <= 1;
    if (next)
        next.disabled = state.ledgerView.page >= state.ledgerView.pages;
}
/** 跳到第 n 页（超出范围夹紧）。同页不重复请求，只把输入框还原成真实页码 */
export async function goLedgerPage(n) {
    const target = Math.min(Math.max(Number(n) || 1, 1), Math.max(state.ledgerView.pages, 1));
    if (target === state.ledgerView.page) {
        renderLedgerPager();
        return;
    }
    state.ledgerView.page = target;
    await loadLedgerRows();
}
export async function loadLedgerRows() {
    const body = $('#ledgerRows');
    const chatId = state.ledgerView.chatId;
    if (!body || !chatId)
        return;
    body.innerHTML = '<tr><td colspan="3" class="empty">加载中…</td></tr>';
    try {
        const q = new URLSearchParams({
            chatId,
            limit: String(state.ledgerView.limit),
            page: String(state.ledgerView.page),
        });
        const d = await api(`/api/ledger?${q.toString()}`);
        const items = d?.items ?? [];
        state.ledgerView.total = Number(d?.total ?? items.length);
        state.ledgerView.pages = Math.max(1, Number(d?.pages ?? 1));
        /** 后端会把越界页码夹到最后一页，前端跟着收敛，免得两边显示不一致 */
        state.ledgerView.page = Math.min(Math.max(Number(d?.page ?? state.ledgerView.page) || 1, 1), state.ledgerView.pages);
        if (!items.length) {
            body.innerHTML = '<tr><td colspan="3" class="empty">这个会话没有记录</td></tr>';
            renderLedgerPager();
            return;
        }
        body.innerHTML = items
            .map((x) => {
            /**
             * 「谁」列的兜底顺序：插件名 → 来源（OneBot / 宿主 / …）→ 机器人实例名。
             *
             * 加来源这一档是因为 OneBot 客户端发的消息 `plugin` 是空串，
             * 以前一律显示成 `main`——和「机器人自己内建的菜单」长得一样，
             * 排查时分不出这句话是谁让发的。入站（gateway/webhook）不进这一档：
             * 那些行有 userName，本来就不会走到兜底。
             */
            const srcTag = x.source && x.source !== 'gateway' && x.source !== 'webhook'
                ? (SOURCE_LABEL[x.source] ?? String(x.source))
                : '';
            /** 账本里 plugin 是内部标识（host / mcp / 插件 id），显示时换成给人看的名字 */
            const PLUGIN_LABEL = { mcp: 'MCP' };
            const pluginTag = x.plugin && x.plugin !== '__core'
                ? (PLUGIN_LABEL[x.plugin] ?? x.plugin)
                : '';
            const actor = pluginTag || srcTag || x.botId || 'main';
            const who = x.userName || x.userId || actor;
            /**
             * 发言人：群名片优先（`userName` 现在就是群内昵称），QQ 昵称放第二行。
             *
             * 两个名字一样就只留一行——不然每行都重复一遍，反而更难扫。
             * 头像用缩略图（`s=640` 换成 `s=100`），一页 50 条不然要拖几百 KB。
             * openid / QQ 号**不进界面文字**，只放 `data-*`：调试和复制要用，
             * 但账本列表是给人扫的，塞两串长 id 只会把内容挤没。
             */
            const nick = String(x.nickname ?? '').trim();
            const card = String(x.card ?? '').trim();
            const name = String(x.userName ?? '').trim() || card || nick || who;
            const sub = nick && nick !== name ? nick : '';
            const av = ledgerAvatar(x.avatar);
            /**
             * 图片（v6）。缩略图是**浏览器缩放**出来的，不是真缩略图文件——
             * 框架零依赖，没有图片缩放能力。`loading="lazy"` 保证滚动到才下载，
             * 一页 50 条不会一上来就拉几十张图。
             *
             * 文件名是内容哈希，同一张图被转发多次只存一份、也只下载一次。
             */
            const thumbs = (Array.isArray(x.media) ? x.media : [])
                .filter((m) => m && m.url)
                .map((m) => `<a class="lg-thumb-a" href="${escapeHtml(m.url)}" target="_blank" rel="noopener"><img class="lg-thumb" src="${escapeHtml(m.url)}" alt="图片" loading="lazy" referrerpolicy="no-referrer"></a>`)
                .join('');
            /**
             * 行上的 `data-chat` / `data-kind` / `data-seq` 是「点这行跳到聊天页那条消息」
             * 用的（见 openChatAt）。以前这行只是一段文本：看到一句可疑的话，
             * 想看前后文只能自己切到聊天页、翻会话、再凭时间往上翻。
             */
            return `<tr data-chat="${escapeHtml(String(x.chatId ?? ''))}" data-kind="${escapeHtml(String(x.kind ?? ''))}" data-seq="${escapeHtml(String(x.seq ?? ''))}" data-name="${escapeHtml(state.ledgerView.name)}" title="点开这条会话" data-openid="${escapeHtml(String(x.openid ?? x.userId ?? ''))}" data-uin="${escapeHtml(String(x.uin ?? ''))}">
          <td class="lg-when">${escapeHtml(fmtWhen(x.at))}</td>
          <td class="lg-who" title="${escapeHtml(name)}">${av
                ? `<img class="who-av lg-av" src="${escapeHtml(av)}" alt="" loading="lazy" referrerpolicy="no-referrer">`
                : ''}<span class="lg-name">${escapeHtml(name)}</span>${sub
                ? `<span class="sub lg-sub">${escapeHtml(sub)}</span>`
                : ''}</td>
          <td class="lg-content">${escapeHtml(String(x.content ?? '').slice(0, 200))}${thumbs
                ? `<div class="lg-thumbs">${thumbs}</div>`
                : ''}</td>
        </tr>`;
        })
            .join('');
        renderLedgerPager();
    }
    catch (e) {
        /** 带重试：服务重启时 20 秒超时，用户点一下就能恢复，不用整页刷新 */
        body.innerHTML = `<tr><td colspan="3" class="empty">加载失败: ${escapeHtml(errText(e))} `
            + '<button type="button" class="btn small" data-ledger-retry>重试</button></td></tr>';
        body.querySelector('[data-ledger-retry]')?.addEventListener('click', () => loadLedgerRows());
    }
}
/**
 * 删除：先 dryRun 数一遍，让用户**输入那个数字**再真删。
 *
 * 为什么用 `prompt` 而不是 `confirmDialog`：这里要的不是「确定/取消」，
 * 而是「把条数打出来」。只点两下的删除对不可逆操作太轻了。
 */
export async function ledgerDelete(cond) {
    try {
        const pre = await api('/api/ledger/delete', {
            method: 'POST',
            body: JSON.stringify({ ...cond, dryRun: true }),
        });
        const count = Number(pre?.count ?? 0);
        if (!count)
            return alert('这个条件下没有可删的记录');
        const typed = window.prompt(`将删除 ${count} 条记录，不可恢复。\n请输入 ${count} 确认：`, '');
        if (typed === null)
            return;
        if (Number(typed) !== count)
            return alert('数字对不上，已取消');
        const r = await api('/api/ledger/delete', {
            method: 'POST',
            body: JSON.stringify({ ...cond, confirm: count }),
        });
        alert(r?.message || `删了 ${r?.removed ?? 0} 条`);
        await loadLedger();
        if (state.ledgerView.chatId)
            await loadLedgerRows();
    }
    catch (e) {
        alert(`删除失败: ${e.message}`);
    }
}
$('#ledgerChats')?.addEventListener('click', (e) => {
    const open = e.target.closest('[data-ledger-open]');
    if (open) {
        return openLedgerChat(open.getAttribute('data-ledger-open'), open.getAttribute('data-ledger-name') || '');
    }
    const del = e.target.closest('[data-ledger-del]');
    if (del)
        return ledgerDelete({ chatId: del.getAttribute('data-ledger-del') });
});
$('#ledgerPrev')?.addEventListener('click', () => goLedgerPage(state.ledgerView.page - 1));
$('#ledgerNext')?.addEventListener('click', () => goLedgerPage(state.ledgerView.page + 1));
/** 输入页码：回车或失焦都跳；输错（0 / 超范围）夹到合法区间 */
$('#ledgerPageInput')?.addEventListener('change', (e) => goLedgerPage(e.target.value));
$('#ledgerPageInput')?.addEventListener('keydown', (e) => {
    if (e.key !== 'Enter')
        return;
    e.preventDefault();
    goLedgerPage(e.target.value);
    e.target.blur();
});
$('#ledgerDelChat')?.addEventListener('click', () => {
    if (!state.ledgerView.chatId)
        return;
    return ledgerDelete({ chatId: state.ledgerView.chatId });
});
$('#ledgerRetention')?.addEventListener('change', (e) => {
    const input = $('#ledgerRetentionDays');
    if (!input)
        return;
    const custom = e.target.value === 'custom';
    input.style.display = custom ? '' : 'none';
    if (custom)
        input.focus();
});
$('#ledgerRetentionSave')?.addEventListener('click', async () => {
    const sel = $('#ledgerRetention');
    const input = $('#ledgerRetentionDays');
    const raw = sel?.value === 'custom' ? Number(input?.value) : Number(sel?.value);
    if (!Number.isInteger(raw) || raw < 0 || raw > 36500)
        return alert('天数要在 0–36500 之间（0 = 永久）');
    try {
        await api('/api/ledger/retention', { method: 'PUT', body: JSON.stringify({ days: raw }) });
        alert(raw === 0 ? '已改成永久保留' : `已改成保留 ${raw} 天，超出部分会在下次清理时删掉`);
        await loadLedger();
    }
    catch (e) {
        alert(`保存失败: ${e.message}`);
    }
});
/**
 * 图片留档保存。
 *
 * 打开时提醒「只从下一条开始」：用户最容易误以为打开就能补回以前的图，
 * 而那些附件的 URL 早过期了，补也补不回来。
 */
$('#ledgerImagesSave')?.addEventListener('click', async () => {
    const on = $('#ledgerSaveImages')?.checked === true;
    const kb = Number($('#ledgerImageMax')?.value);
    if (!Number.isFinite(kb) || kb < 64 || kb > 51200)
        return alert('单张上限要在 64–51200 KB 之间');
    try {
        await api('/api/ledger/images', {
            method: 'PUT',
            body: JSON.stringify({ saveImages: on, imageMaxKb: kb }),
        });
        alert(on ? `已开启图片留档（单张 ≤ ${kb} KB），从下一条消息开始生效` : '已关闭图片留档（已存的图还在，随账本一起删）');
        await loadLedger();
        /** 正在看某个会话就把列表也刷一遍，缩略图立刻出来 */
        if (state.ledgerView.chatId)
            await loadLedgerRows();
    }
    catch (e) {
        alert(`保存失败: ${e.message}`);
    }
});
$('#ledgerVacuum')?.addEventListener('click', async () => {
    try {
        const r = await api('/api/ledger/vacuum', { method: 'POST', body: '{}' });
        alert(r?.message || '已排队');
    }
    catch (e) {
        alert(`压缩失败: ${e.message}`);
    }
});
/** 换 openid：先预览条数，再要用户输入那个数——改历史数据比删更难挽回 */
$('#ledgerRemapGo')?.addEventListener('click', async () => {
    const from = String($('#ledgerRemapFrom')?.value ?? '').trim();
    const to = String($('#ledgerRemapTo')?.value ?? '').trim();
    const scope = $('#ledgerRemapScope')?.value ?? 'both';
    if (!from || !to)
        return alert('旧 openid 和新 openid 都要填');
    if (from === to)
        return alert('新旧是同一个，不用改');
    try {
        const pre = await api('/api/ledger/remap', {
            method: 'POST',
            body: JSON.stringify({ from, to, scope, dryRun: true }),
        });
        const total = Number(pre?.total ?? 0);
        if (!total)
            return alert('这个 openid 下没有记录');
        const typed = window.prompt(`将改动 ${total} 条（会话 ${pre.chat} / 发送者 ${pre.user}），改完不可自动还原。\n请输入 ${total} 确认：`, '');
        if (typed === null)
            return;
        if (Number(typed) !== total)
            return alert('数字对不上，已取消');
        const r = await api('/api/ledger/remap', {
            method: 'POST',
            body: JSON.stringify({ from, to, scope, confirm: total }),
        });
        alert(r?.message || '已改完');
        await loadLedger();
    }
    catch (e) {
        alert(`改失败: ${e.message}`);
    }
});
$('#ledgerExport')?.addEventListener('click', () => {
    const q = state.ledgerView.chatId ? `?chatId=${encodeURIComponent(state.ledgerView.chatId)}` : '';
    window.location.href = `/api/ledger/export${q}`;
});
/** JSONL 才是「导回」用的格式：一行一条，正文里的换行不用转义 */
$('#ledgerExportJson')?.addEventListener('click', () => {
    const p = new URLSearchParams({ format: 'jsonl' });
    if (state.ledgerView.chatId)
        p.set('chatId', state.ledgerView.chatId);
    window.location.href = `/api/ledger/export?${p.toString()}`;
});
$('#ledgerImport')?.addEventListener('click', () => $('#ledgerImportFile')?.click());
$('#ledgerImportFile')?.addEventListener('change', async (e) => {
    const file = e.target.files?.[0];
    if (!file)
        return;
    try {
        const text = await file.text();
        const rows = text
            .split('\n')
            .map((l) => l.trim())
            .filter(Boolean)
            .map((l) => {
            try {
                return JSON.parse(l);
            }
            catch {
                return null;
            }
        })
            .filter(Boolean);
        if (!rows.length) {
            return alert('文件里没有可识别的记录。要的是「导出 JSON」那种一行一条的格式。');
        }
        if (!window.confirm(`将导入 ${rows.length} 行。重复的会自动跳过，继续？`))
            return;
        const r = await api('/api/ledger/import', {
            method: 'POST',
            body: JSON.stringify({ rows }),
        });
        alert(r?.message || '导入完成');
        await loadLedger();
        if (state.ledgerView.chatId)
            await loadLedgerRows();
    }
    catch (err) {
        alert(`导入失败: ${err.message}`);
    }
    finally {
        /** 清掉，否则同一个文件选第二次不会触发 change */
        e.target.value = '';
    }
});
/* ---------------- 事件订阅与接收 ---------------- */
export async function loadEvents() {
    const sum = $('#eventSummary');
    const wrap = $('#eventGroups');
    if (!sum || !wrap)
        return;
    let d;
    try {
        d = await api('/api/events');
    }
    catch (e) {
        sum.innerHTML = `<div class="empty">加载失败: ${escapeHtml(e.message)}</div>`;
        return;
    }
    sum.innerHTML = `
    <div class="ev-stat"><b>${d.total}</b><span>已登记事件</span></div>
    <div class="ev-stat"><b>${d.enabled.length}</b><span>已订阅 intent</span></div>
    <div class="ev-stat" title="内存计数，重启进程后归零"><b>${d.received}</b><span>本次启动收到过</span></div>
    <div class="ev-stat"><b>${d.intents}</b><span>intents 掩码</span></div>
  `;
    wrap.innerHTML = d.groups
        .map((g) => {
        const rows = g.items
            .map((it) => {
            const cls = !it.subscribed ? 'off' : it.count > 0 ? 'hit' : 'on';
            const meta = [
                it.intentName,
                it.message ? `→ Message(${it.message})` : '→ 原始 d',
                it.doc ? '' : '文档未列出',
            ]
                .filter(Boolean)
                .join(' · ');
            const right = it.count > 0
                ? `<span class="ev-count">${it.count} 次</span><span class="ev-ago">${fmtAgo(it.lastAt)}</span>`
                : `<span class="ev-never">${it.subscribed ? '等待中' : '未订阅'}</span>`;
            return `
            <div class="ev-row ${cls}">
              <b class="ev-dot ${cls}"></b>
              <code class="ev-name">${it.name}</code>
              <span class="ev-desc">${it.desc}<i class="ev-meta">${meta}</i></span>
              <span class="ev-right">${right}</span>
            </div>`;
        })
            .join('');
        return `
        <div class="ev-group">
          <div class="ev-group-hd">${g.group}<span>${g.items.length}</span></div>
          ${rows}
        </div>`;
    })
        .join('');
}
/* ---------------- 插件刷新与市场 ---------------- */
/** 重新扫描 plugins/ 目录，加载新放进去的、卸载已删除的 */
export async function rescanPlugins() {
    const btn = $('#btnRescanPlugins');
    const old = btn.textContent;
    btn.disabled = true;
    btn.textContent = '刷新中…';
    try {
        const r = await api('/api/plugins/rescan', { method: 'POST', body: '{}' });
        const parts = [];
        if (r.added?.length)
            parts.push(`新加载：${r.added.join('、')}`);
        if (r.removed?.length)
            parts.push(`已卸载：${r.removed.join('、')}`);
        // 加载失败要说出来，不然用户只会看到「没有新插件」，以为插件没放进去
        if (r.errors?.length) {
            parts.push('加载失败：' + r.errors.map((e) => `${e.id}（${e.error}）`).join('、'));
        }
        const msg = parts.join('\n') || '没有发现新插件';
        await loadPlugins();
        await confirmDialog({ title: '刷新完成', message: msg, okText: '知道了' });
    }
    catch (e) {
        await confirmDialog({ title: '刷新失败', message: e.message, okText: '知道了' });
    }
    finally {
        btn.disabled = false;
        btn.textContent = old;
    }
}
/* ---------------- 下载源 ---------------- */
/**
 * 下载源选择器。
 *
 * 国内直连 GitHub 经常超时，插件市场和框架更新都会失败。
 * 这里不猜哪个快——把源列出来，配一个测速按钮，用户按自己网络挑。
 */
export async function loadMirrorBar() {
    const sel = $('#mirrorSelect');
    if (!sel)
        return;
    try {
        const d = await api('/api/mirror');
        state.MIRRORS = d;
        sel.innerHTML = (d.presets || [])
            .map((p) => `<option value="${escapeHtml(p.id)}"${p.id === d.current?.id ? ' selected' : ''}>${escapeHtml(p.name)}</option>`)
            .join('');
        syncMirrorCustom();
        syncProxy();
        syncNpmRegistry();
        const preset = (d.presets || []).find((p) => p.id === d.current?.id);
        $('#mirrorTip').textContent = preset?.note ?? '';
    }
    catch {
        sel.innerHTML = '<option value="auto">自动</option>';
    }
}
/**
 * npm 源的几组控件。
 *
 * 同一个配置有两个入口：「插件」页的下载源那一行，和「外接」页的依赖卡片
 * ——后者才是用户装不上时待着的地方，不该逼他切页去找开关。
 * 两边显示同一个值、写同一份配置，所以统一在这里遍历，别各写一套。
 */
export function npmRegistryEls() {
    return [
        { sel: $('#npmRegistrySelect'), inp: $('#npmRegistryCustom') },
        { sel: $('#onebotNpmRegistry'), inp: $('#onebotNpmRegistryCustom') },
    ].filter((p) => p.sel);
}
/**
 * npm 源那一行。
 *
 * 和「下载源」分开：那个改的是 GitHub 地址，这个改的是 npm registry——
 * 装插件依赖 / 外接依赖走的是后者。留空表示「跟随系统」，
 * 也就是不覆盖用户自己 `npm config set` 过的值。
 *
 * @param {{id?: string, custom?: string}} [cur] 要显示的选择，默认取已加载的配置
 */
export function syncNpmRegistry(cur = state.MIRRORS?.npmRegistry ?? {}) {
    const id = String(cur.id ?? 'official');
    /** 官方源 = 跟随系统（留空），这样用户清掉选择后还能吃到自己的 .npmrc */
    const value = id === 'npmmirror' ? 'npmmirror' : id === 'custom' ? 'custom' : '';
    for (const { sel, inp } of npmRegistryEls()) {
        sel.value = value;
        if (!inp)
            continue;
        inp.hidden = value !== 'custom';
        if (value === 'custom')
            inp.value = cur.custom ?? '';
    }
}
/**
 * 从接口给的「实际生效的源」倒推下拉该选哪一项。
 *
 * `deps.registry` 是 `{url, source}`（真会走的地址 + 它是从哪来的），
 * 下拉要的是 `{id, custom}`。只有 `source === 'config'` 才说明用户真在面板里
 * 选过——环境变量 / `.npmrc` 生效时下拉就该显示「跟随系统」，那正是它的语义。
 */
export function npmChoiceFromRegistry(reg) {
    if (reg?.source !== 'config')
        return { id: 'official', custom: '' };
    const hit = (reg.presets ?? []).find((x) => x.url && x.url === reg.url);
    if (hit && hit.id !== 'custom')
        return { id: hit.id, custom: '' };
    return { id: 'custom', custom: reg.url ?? '' };
}
/**
 * 只存 npm 源这一个字段。
 *
 * 不借道 `saveMirror()`：那个会把下载源 / 自定义前缀 / Gitee 令牌整包发一遍，
 * 而「外接」页的依赖卡完全可能在「插件」页从没打开过的情况下被用——
 * 那时那几个下拉还是空的，整包发上去就是拿空值覆盖用户已有设置
 * （Gitee 令牌被清掉最要命，且不会报错）。
 * 服务端现在对「没传的字段」保留原值，所以只发这一个字段是安全的。
 *
 * @param {string} value `''` / `'official'` / `'npmmirror'` / 完整 URL
 * @param {HTMLElement} [fromEl] 触发的那组控件，用来决定把错误显示在哪儿
 */
export async function saveNpmRegistry(value, fromEl) {
    const inCard = String(fromEl?.id ?? '').startsWith('onebot');
    try {
        const r = await api('/api/mirror', {
            method: 'PUT',
            body: JSON.stringify({ npmRegistry: value }),
        });
        state.MIRRORS = { ...(state.MIRRORS ?? {}), npmRegistry: r.npmRegistry };
        syncNpmRegistry();
        /** 依赖卡里那一行「安装源：…」是渲染出来的，得重读一次才跟得上 */
        if (inCard)
            await loadOnebot();
    }
    catch (e) {
        const out = inCard ? $('#onebotDepsCheck') : $('#mirrorTip');
        if (out) {
            out.hidden = false;
            out.textContent = `切换安装源失败：${e.message}`;
        }
    }
}
/**
 * 接上一组 npm 源控件：改一边，另一边跟着变，然后统一走 `saveNpmRegistry()`。
 *
 * 镜像只是让两处显示一致，不参与保存——保存只看用户刚动的那一个。
 */
export function bindNpmRegistry(selId, inpId) {
    const sel = $(`#${selId}`);
    const inp = $(`#${inpId}`);
    if (!sel)
        return;
    const other = () => npmRegistryEls().find((p) => p.sel !== sel);
    sel.addEventListener('change', () => {
        if (inp)
            inp.hidden = sel.value !== 'custom';
        const o = other();
        if (o) {
            o.sel.value = sel.value;
            if (o.inp) {
                o.inp.hidden = sel.value !== 'custom';
                if (sel.value === 'custom' && inp?.value)
                    o.inp.value = inp.value;
            }
        }
        /** 选「自定义」时地址还空着，后端会（正确地）拒绝——等填完再保存 */
        if (sel.value !== 'custom')
            saveNpmRegistry(sel.value, sel);
    });
    inp?.addEventListener('change', () => {
        const o = other();
        if (o?.inp && o.sel.value === 'custom')
            o.inp.value = inp.value;
        saveNpmRegistry(inp.value.trim(), sel);
    });
}
/**
 * 代理栏：`auto` / `off` 是开关，其它值是具体地址。
 *
 * 选「手动填写」时才露输入框；**不要**在切到手动时立刻保存——那时地址还是空的，
 * 后端会（正确地）拒绝。等用户填完再提交。
 */
export function syncProxy() {
    const sel = $('#proxySelect');
    const inp = $('#proxyCustom');
    const tip = $('#proxyTip');
    if (!sel)
        return;
    const setting = String(state.MIRRORS?.proxy?.setting ?? 'auto');
    const isUrl = setting !== 'auto' && setting !== 'off';
    sel.value = isUrl ? 'custom' : setting;
    if (inp) {
        inp.hidden = !isUrl;
        if (isUrl)
            inp.value = setting;
    }
    if (tip) {
        const p = state.MIRRORS?.proxy;
        if (isUrl) {
            tip.textContent = `当前：${setting}（手动）`;
        }
        else if (p?.active) {
            const from = { system: '系统设置', env: '环境变量' }[p.source] ?? p.source;
            tip.textContent = `当前：${p.active}（${from}）`;
        }
        else {
            tip.textContent = '当前：直连';
        }
    }
}
/** 选了「自定义前缀」才显示前缀框，选了「Gitee」才显示令牌框 */
export function syncMirrorCustom() {
    const sel = $('#mirrorSelect');
    const inp = $('#mirrorCustom');
    const tok = $('#mirrorGiteeToken');
    if (!sel)
        return;
    if (inp) {
        inp.hidden = sel.value !== 'custom';
        if (!inp.hidden && !inp.value)
            inp.value = state.MIRRORS?.current?.custom ?? '';
    }
    if (tok) {
        tok.hidden = sel.value !== 'gitee';
        if (!tok.hidden && !tok.value)
            tok.value = state.MIRRORS?.current?.giteeToken ?? '';
    }
}
export async function saveMirror() {
    const sel = $('#mirrorSelect');
    const inp = $('#mirrorCustom');
    const tok = $('#mirrorGiteeToken');
    const psel = $('#proxySelect');
    const pinp = $('#proxyCustom');
    const tip = $('#mirrorTip');
    if (!sel)
        return;
    // 「手动填写」时取输入框，其余取下拉值（auto / off）
    const proxy = psel?.value === 'custom' ? (pinp?.value ?? '').trim() : (psel?.value ?? 'auto');
    /** npm 源：选「自定义」时取输入框，其余取下拉值（空 = 跟随系统） */
    const nsel = $('#npmRegistrySelect');
    const ninp = $('#npmRegistryCustom');
    const npmRegistry = nsel?.value === 'custom' ? (ninp?.value ?? '').trim() : (nsel?.value ?? '');
    try {
        const r = await api('/api/mirror', {
            method: 'PUT',
            body: JSON.stringify({
                mirror: sel.value,
                mirrorCustom: inp?.value ?? '',
                giteeToken: tok?.value ?? '',
                proxy,
                npmRegistry,
            }),
        });
        state.MIRRORS = { ...(state.MIRRORS ?? {}), current: r.current, proxy: r.proxy, npmRegistry: r.npmRegistry };
        syncProxy();
        syncNpmRegistry();
        const preset = (state.MIRRORS.presets || []).find((p) => p.id === sel.value);
        if (tip)
            tip.textContent = `已切换：${preset?.name ?? sel.value}（立即生效）`;
    }
    catch (e) {
        if (tip)
            tip.textContent = `切换失败：${e.message}`;
    }
}
export async function testMirrors() {
    const tip = $('#mirrorTip');
    const btn = $('#btnMirrorTest');
    if (!tip || !btn)
        return;
    btn.disabled = true;
    tip.textContent = '测速中（最多 6 秒）…';
    try {
        const d = await api('/api/mirror/test', {
            method: 'POST',
            body: JSON.stringify({ custom: $('#mirrorCustom')?.value ?? '' }),
        });
        const rows = (d.results || []).map((r) => r.ok ? `${r.name} ${r.ms}ms` : `${r.name} ✗`);
        const okCount = (d.results || []).filter((r) => r.ok).length;
        tip.textContent = `${okCount}/${(d.results || []).length} 可用：${rows.join(' · ')}`;
    }
    catch (e) {
        tip.textContent = `测速失败：${e.message}`;
    }
    finally {
        btn.disabled = false;
    }
}
/** 市场内容哈希开关的说明：关掉时必须把风险说清楚，别让用户以为照旧受保护 */
export function setMarketHashHint(on) {
    const el = $('#marketHashHint');
    if (!el)
        return;
    el.textContent = on
        ? '安装 / 更新会比对索引 sha256，内容不符就拒绝。'
        : '已关闭：不再校验下载内容完整性，仅建议兼容旧索引时临时使用。';
}
/**
 * 拉市场数据并渲染。reveal=false 用于进插件页时的后台预拉：只填数据，不切页签。
 * 在途请求复用（loading），成功过的用缓存（loaded），只有 force 才真重拉。
 */
export async function loadMarket({ reveal = true, force = false } = {}) {
    const box = $('#marketBox');
    const list = $('#marketList');
    const meta = $('#marketMeta');
    if (reveal)
        box.hidden = false;
    if (MARKET.loading && !force)
        return MARKET.loading;
    if (MARKET.loaded && !force)
        return;
    meta.textContent = '获取中…';
    list.innerHTML = '<div class="empty">正在从 GitHub 获取插件列表…</div>';
    // 下载源选择器：第一次拉数据时就准备好，切到市场页签不用再等
    if (!state.MIRRORS)
        loadMirrorBar();
    const task = (async () => {
        let d;
        try {
            d = await api('/api/market');
        }
        catch (e) {
            meta.textContent = '获取失败';
            list.innerHTML = `<div class="empty">${escapeHtml(e.message)}</div>`;
            return; // 不置 loaded：切到市场页签时会再试一次
        }
        meta.textContent = `${d.repo} · 更新于 ${d.updated || '未知'}`;
        // 内容哈希开关：后端只回「开 / 关」，老配置没字段时按默认开处理
        const hashBox = $('#marketVerifyHash');
        if (hashBox) {
            hashBox.checked = d.verifyHash !== false;
            setMarketHashHint(hashBox.checked);
        }
        // 网络不通时后端会退回本地缓存，得让用户知道这是旧数据
        if (d.stale) {
            meta.innerHTML =
                `${escapeHtml(d.repo)} · <span class="stale-tip">离线缓存（${escapeHtml(d.staleAge || '未知')}）</span>`;
        }
        if (!d.plugins.length) {
            MARKET.all = [];
            list.innerHTML = '<div class="empty">市场里还没有插件</div>';
            MARKET.loaded = true;
            return;
        }
        const upd = {};
        for (const u of d.updates || [])
            upd[u.id] = u;
        MARKET.all = d.plugins;
        MARKET.upd = upd;
        MARKET.loaded = true;
        buildMarketCats();
        renderMarketRows();
    })();
    MARKET.loading = task;
    try {
        await task;
    }
    finally {
        MARKET.loading = null;
    }
}
/** 市场数据与筛选状态 */
export const MARKET = { all: [], upd: {}, q: '', tag: '', sort: '', loaded: false, loading: null };
/**
 * 插件声明的框架版本要求，可能是 `1.2.0` / `>=1.2.0` / `^1.2` 三种写法。
 * 只取第一段数字来比：面板不解析语义化范围，能挡住「装的框架太老」就够。
 */
export function minFrameworkOf(spec) {
    const m = String(spec || '').match(/(\d+(?:\.\d+)*)/);
    return m ? m[1] : '';
}
/** 搜索框和标签筛选都在前端做——索引就几十条，没必要每次都请求 */
export function matchMarket(p) {
    const tag = MARKET.tag;
    if (tag) {
        const tags = [...(p.tags || []), p.category].filter(Boolean);
        if (!tags.includes(tag))
            return false;
    }
    const q = MARKET.q.trim().toLowerCase();
    if (!q)
        return true;
    /**
     * 命令名也进搜索：用户往往记得「有个 /签到 的插件」，不记得插件叫什么。
     * 索引里 22/30 带 commands，不搜它等于把最有用的线索扔了。
     */
    return [p.id, p.name, p.description, p.author, ...(p.tags || []), ...(p.commands || [])]
        .filter(Boolean)
        .join(' ')
        .toLowerCase()
        .includes(q);
}
/** 用索引里出现过的标签填充筛选下拉 */
export function buildMarketCats() {
    const sel = $('#marketCat');
    if (!sel)
        return;
    const tags = new Set();
    for (const p of MARKET.all) {
        for (const t of p.tags || [])
            tags.add(t);
        if (p.category)
            tags.add(p.category);
    }
    const keep = MARKET.tag || '';
    sel.innerHTML =
        '<option value="">全部分类</option>' +
            [...tags].sort().map((t) => `<option value="${escapeHtml(t)}">${escapeHtml(t)}</option>`).join('');
    sel.value = keep;
    buildCatChips();
}
/**
 * 分类计数 chip。
 * 下拉换成 chip 是为了让「哪个分类有内容、有几个」一眼可见——几十条插件时
 * 下拉里翻一遍才知道有没有东西。下拉本身保留，键盘和窄屏仍用它。
 */
export function buildCatChips() {
    const sel = $('#marketCat');
    const filter = sel?.closest('.market-filter');
    if (!filter)
        return;
    let box = $('#catChips');
    if (!box) {
        box = document.createElement('div');
        box.id = 'catChips';
        box.className = 'cat-chips';
        filter.insertAdjacentElement('afterend', box);
    }
    const counts = new Map();
    for (const p of MARKET.all) {
        for (const t of new Set([...(p.tags || []), p.category].filter(Boolean))) {
            counts.set(t, (counts.get(t) || 0) + 1);
        }
    }
    // 条目多的排前面，同样多按名字排，避免每次刷新顺序乱跳
    const order = [...counts.keys()].sort((a, b) => counts.get(b) - counts.get(a) || a.localeCompare(b, 'zh'));
    const chips = [
        `<button type="button" class="cat-chip${MARKET.tag ? '' : ' on'}" data-cat="">全部 <b>${MARKET.all.length}</b></button>`,
        ...order.map((t) => `<button type="button" class="cat-chip${MARKET.tag === t ? ' on' : ''}" data-cat="${escapeHtml(t)}">${escapeHtml(t)} <b>${counts.get(t)}</b></button>`),
    ];
    box.innerHTML = chips.join('');
}
/** 只改高亮，不重建——重建会让横向滚动的 chip 条跳回开头 */
export function syncCatChips() {
    $$('#catChips .cat-chip').forEach((c) => {
        c.classList.toggle('on', (c.dataset.cat || '') === (MARKET.tag || ''));
    });
}
export function renderMarketRows() {
    const list = $('#marketList');
    const upd = MARKET.upd;
    const shown = MARKET.all.filter(matchMarket);
    syncCatChips();
    // 排序只动Shown数组，不改 MARKET.all（分类 chip 的计数依赖原始顺序）
    if (MARKET.sort === 'name') {
        shown.sort((a, b) => String(a.name || a.id).localeCompare(String(b.name || b.id), 'zh-CN'));
    }
    else if (MARKET.sort === 'version') {
        shown.sort((a, b) => compareVersion(b.version, a.version));
    }
    // 「最近收录」已移除：它依赖的 addedAt 在索引 schema 4 已退役，
    // 排序恒为 0 等于没有功能。热度/最新发布要等索引采集 publishedAt/downloads
    // 之后再上，别用假数据冒充。
    const count = $('#marketCount');
    if (count)
        count.textContent = `显示 ${shown.length} / ${MARKET.all.length}`;
    if (!shown.length) {
        list.innerHTML = `<div class="empty">没有匹配的插件${MARKET.q || MARKET.tag ? '，换个关键词或分类试试' : ''}${MARKET.q || MARKET.tag ? emptyAction('清除筛选', 'clear-market') : ''}</div>`;
        return;
    }
    list.innerHTML = shown
        .map((p) => {
        const u = upd[p.id];
        return `
      <div class="plugin">
        <div class="plugin-body">
          <div class="plugin-head">
            <div class="plugin-title">
              <span class="name">${escapeHtml(p.name || p.id)}</span>
              <span class="hint plugin-ver">v${escapeHtml(p.version || '0.0.0')}</span>
              ${u ? `<span class="upd-tag">可更新 ${escapeHtml(u.current)} → ${escapeHtml(u.latest)}</span>` : ''}
            </div>
            ${p.installed
            ? '<span class="badge on plugin-status">已安装</span>'
            : ''}
          </div>
          ${p.description ? `<div class="plugin-desc">${escapeHtml(p.description)}</div>` : ''}
          <div class="plugin-meta">
            <span class="plugin-id">${escapeHtml(p.id)}</span>
            <span class="kind-tag ${p.runtime === 'node' ? 'int' : 'ext'}">
              ${p.runtime === 'node' ? '内建 · node' : '外部 · ' + escapeHtml(p.runtime || '')}
            </span>
            ${verifyTag(p)}
            ${p.author ? `<span class="hint plugin-author" title="${escapeHtml('作者 ' + p.author)}">by ${escapeHtml(p.author)}</span>` : ''}
            ${u ? `<span class="hint">本地 v${escapeHtml(u.current)}</span>` : ''}
            ${(() => {
            /**
             * 命令名：用户找插件常常只记得命令（「有个 /签到 的」），
             * 记得插件名的反而是少数。索引里 22/30 带这个字段。
             */
            const cmds = (p.commands || []).filter(Boolean);
            if (!cmds.length)
                return '';
            const shownCmds = cmds.slice(0, 3).join(' ');
            const more = cmds.length > 3 ? ` 等 ${cmds.length} 个` : '';
            return `<span class="hint plugin-cmds" title="${escapeHtml(cmds.join('、'))}">${escapeHtml(shownCmds)}${escapeHtml(more)}</span>`;
        })()}
            ${(() => {
            /**
             * 框架版本要求：装错版本会在加载时报一堆看不懂的错，
             * 不如在卡片上直接标出来。本框架版本太老就标红。
             */
            const need = minFrameworkOf(p.frameworkVersion);
            if (!need)
                return '';
            const low = Boolean(state.SELF_VERSION) && compareVersion(state.SELF_VERSION, need) < 0;
            return low
                ? `<span class="hint plugin-fw is-warn" title="${escapeHtml(`这个插件要求框架 ${need} 以上，当前 ${state.SELF_VERSION}。装上去可能直接报错。`)}">需框架 ${escapeHtml(need)}+</span>`
                : `<span class="hint plugin-fw" title="插件声明的框架版本要求">需框架 ${escapeHtml(need)}+</span>`;
        })()}
          </div>
          ${(() => {
            /**
             * 更新说明：索引里目前 30 个插件一个都没填，所以只能显示占位。
             * 有值时取前三行——卡片上放全文没人看，想看全的点进详情。
             */
            const raw = Array.isArray(p.changelog) ? p.changelog.join('\n') : String(p.changelog || '');
            const lines = raw.split('\n').map((l) => l.trim()).filter(Boolean);
            if (!lines.length)
                return '<div class="plugin-changelog is-empty">更新说明：作者未提供</div>';
            const head = lines.slice(0, 3).map((l) => `<div>${escapeHtml(l)}</div>`).join('');
            const rest = lines.length > 3 ? `<div class="hint">还有 ${lines.length - 3} 条</div>` : '';
            return `<div class="plugin-changelog" title="${escapeHtml(raw)}">${head}${rest}</div>`;
        })()}
          ${p.credits
            ? `<div class="plugin-credits" title="${escapeHtml(p.credits)}">${escapeHtml(p.credits)}</div>`
            : ''}
          ${(p.tags || []).length ? `<div class="plugin-tags">${p.tags.map((t) => `<span class="tag">${escapeHtml(t)}</span>`).join('')}</div>` : ''}
        </div>
        <div class="plugin-actions">
          ${u
            ? `<button class="btn small primary" data-update="${escapeHtml(p.id)}" data-name="${escapeHtml(p.name || p.id)}" data-from="${escapeHtml(u.current)}" data-to="${escapeHtml(u.latest)}">更新到 ${escapeHtml(u.latest)}</button>`
            : p.installed
                ? ''
                : `<button class="btn small primary" data-install="${escapeHtml(p.id)}">安装</button>`}
        </div>
      </div>`;
    })
        .join('');
    $$('[data-install]').forEach((b) => {
        b.addEventListener('click', () => installFromMarket(b.dataset.install, b));
    });
    $$('[data-update]').forEach((b) => {
        b.addEventListener('click', () => updateFromMarket(b.dataset.update, b));
    });
}
/** 一键更新全部有新版 的插件 */
export async function updateAllFromMarket() {
    let count = 0;
    let names = '';
    try {
        /**
         * 不带 `force=1`：这份结果进页面时刚拉过一次，缓存里就是最新的。
         * 强制刷新意味着再走一趟市场索引（秒级），而我们只是要个列表文案。
         * 真要重查，后端在缓存过期时也会先返回旧值、后台刷新。
         */
        const d = await api('/api/plugins/updates');
        count = (d.updates || []).length;
        names = (d.updates || []).map((u) => `${u.name || u.id} ${u.current}→${u.latest}`).join('\n');
    }
    catch {
        /* 拿不到详情就用通用文案 */
    }
    if (!count) {
        alert('没有可更新的插件');
        return;
    }
    const ok = await confirmDialog({
        title: `更新 ${count} 个插件`,
        message: `以下插件会被覆盖更新：\n\n${escapeHtml(names)}\n\n` +
            '<b>插件目录会被整体覆盖</b>——手动改过的代码会丢失。' +
            '玩家存档在 <code>data/</code> 下，不受影响。\n\n' +
            '更新后会自动重载。',
        okText: '全部更新',
    });
    if (!ok)
        return;
    /**
     * 批量更新走一个接口：服务端只同步一次市场仓库，比前端循环 N 次快得多。
     * 代价是拿不到逐条进度，所以按钮进 loading 态——否则几秒里界面一动不动，
     * 用户会再点一次。结果也不再 `alert`（阻塞、还要多点一下），改成 toast：
     * 成功一条汇总，失败逐条说清是哪个插件、为什么。
     */
    const btn = $('#lnkUpdateAll');
    /** `<a>` 没有 disabled，用 aria-disabled + 样式表达「正在跑」，并挡住重复点 */
    if (btn) {
        if (btn.getAttribute('aria-disabled') === 'true')
            return;
        btn.setAttribute('aria-disabled', 'true');
        btn.classList.add('is-busy');
        btn.textContent = `更新中…（共 ${count} 个）`;
    }
    toast(`开始更新 ${count} 个插件…`, 'ok');
    try {
        const r = await api('/api/market/update-all', { method: 'POST', body: '{}' });
        const done = r.updated?.length ?? 0;
        toast(`更新完成：成功 ${done} 个${r.skipped?.length ? `，跳过 ${r.skipped.length} 个` : ''}`, done ? 'ok' : 'warn');
        for (const f of r.failed ?? [])
            toast(`${f.id} 更新失败：${f.error}`, 'error');
        await loadPlugins();
        // 市场页开着才刷，关着就别白等一次索引
        if (state.activeSubtab === 'market')
            await loadMarket({ force: true });
    }
    catch (e) {
        toast('批量更新失败: ' + errText(e), 'error');
    }
    finally {
        if (btn) {
            btn.removeAttribute('aria-disabled');
            btn.classList.remove('is-busy');
            btn.textContent = '全部更新';
        }
    }
}
/**
 * 更新插件。会覆盖本地目录，必须先跟用户说清楚。
 *
 * 版本号直接用按钮上带的（`applyUpdateMarks` 写的 `data-from` / `data-to`），
 * **不再为了弹窗去 `updates?force=1` 查一次**：那一下要么整轮拉市场索引（秒级），
 * 要么命中缓存白等。用户点完按钮几秒没反应，只会以为没点上。
 */
export async function updateFromMarket(id, btn) {
    const from = btn?.dataset?.from || '';
    const to = btn?.dataset?.to || '';
    const name = btn?.dataset?.name || id;
    const ok = await confirmDialog({
        title: `更新插件「${name}」`,
        message: `将把 <b>${escapeHtml(id)}</b> 从 ` +
            `<b>v${escapeHtml(from || '?')}</b> 更新到 <b>v${escapeHtml(to || '?')}</b>。<br><br>` +
            '<b>插件目录会被整体覆盖</b>——如果你手动改过这个插件的代码，改动会丢失。' +
            '玩家存档在 <code>data/</code> 下，不受影响。<br><br>' +
            '更新后会自动重载插件。',
        okText: '确认更新',
    });
    if (!ok)
        return;
    // 下载 + 解包要好几秒，点了就先给反馈，别让界面一动不动
    const label = btn?.textContent;
    if (btn) {
        btn.disabled = true;
        btn.textContent = '更新中…';
    }
    try {
        const r = await api('/api/market/update', {
            method: 'POST',
            body: JSON.stringify({ id }),
        });
        if (btn)
            btn.textContent = '已更新';
        await loadPlugins();
        // 市场页开着才刷：它=又一次索引拉取，关着就是白等
        if (state.activeSubtab === 'market')
            await loadMarket({ force: true });
        if (r.error)
            alert(r.error);
    }
    catch (e) {
        alert('更新失败: ' + e.message);
        if (btn) {
            btn.disabled = false;
            btn.textContent = label || '重试';
        }
    }
}
export async function installFromMarket(id, btn) {
    const ok = await confirmDialog({
        title: `安装插件「${id}」`,
        message: 
        // 这里走 innerHTML：加粗要用 <b>，写 `**…**` 只会显示成两个星号
        '插件代码会从 GitHub 拉下来，并<b>在当前进程里运行</b>。\n\n' +
            '只装你信得过的来源——它能读到机器人的全部数据。',
        okText: '确认安装',
    });
    if (!ok)
        return;
    btn.disabled = true;
    btn.textContent = '安装中…';
    try {
        const r = await api('/api/market/install', { method: 'POST', body: JSON.stringify({ id }) });
        await loadPlugins();
        // 装完要刷新市场数据（「已安装」标记会变），但别强行把用户切到市场页签
        await loadMarket({ reveal: false, force: true });
        await confirmDialog({
            title: '安装完成',
            message: r.added?.length
                ? `已加载：${r.added.join('、')}`
                : r.errors?.length
                    ? `插件已安装，但加载失败：\n${r.errors.map((e) => `${e.id}：${e.error}`).join('\n')}`
                    : '插件已安装，但没能自动加载，看日志找原因',
            okText: '知道了',
        });
    }
    catch (e) {
        await confirmDialog({ title: '安装失败', message: e.message, okText: '知道了' });
        btn.disabled = false;
        btn.textContent = '安装';
    }
}
$('#btnRescanPlugins')?.addEventListener('click', rescanPlugins);
// 统计：换时间范围、手动刷新
$('#btnRefreshStats')?.addEventListener('click', loadStats);
$('#btnDoctor')?.addEventListener('click', () => loadDoctor({ expand: true }));
// 导出：直接开下载，不用 fetch——会话在 Cookie 里，浏览器自己会带上
$('#btnExportStats')?.addEventListener('click', () => {
    const days = Number($('#statsDays')?.value) || 7;
    const q = new URLSearchParams({ days: String(days) });
    if (state.CURRENT_BOT)
        q.set('bot', state.CURRENT_BOT);
    window.location.href = `/api/stats/export?${q}`;
});
$('#statsDays')?.addEventListener('change', loadStats);
$('#btnRefreshMarket')?.addEventListener('click', () => loadMarket({ force: true }));
// 市场筛选：纯前端过滤，输入防抖，避免每次按键都重画整个网格
export const onMarketSearch = debounce((v) => { MARKET.q = v; renderMarketRows(); });
$('#marketSearch')?.addEventListener('input', (e) => onMarketSearch(e.target.value));
$('#marketCat')?.addEventListener('change', (e) => {
    MARKET.tag = e.target.value;
    renderMarketRows();
});
$('#marketSort')?.addEventListener('change', (e) => {
    MARKET.sort = e.target.value;
    renderMarketRows();
});
// 已安装列表筛选：都是从缓存重渲染，不碰后端
/** 筛选条件一变，手机端的分页要回到第一页，否则会停在上一次的「显示更多」位置 */
export const resetPluginPage = () => { PLUGINS.shown = PLUGIN_PAGE; };
export const onPluginSearch = debounce((v) => { PLUGINS.q = v; resetPluginPage(); renderPluginRows(); });
$('#pluginSearch')?.addEventListener('input', (e) => onPluginSearch(e.target.value));
$('#pluginStatus')?.addEventListener('change', (e) => {
    PLUGINS.status = e.target.value;
    resetPluginPage();
    renderPluginRows();
});
$('#pluginSort')?.addEventListener('change', (e) => {
    PLUGINS.sort = e.target.value;
    resetPluginPage();
    renderPluginRows();
});
/** 手机端「显示更多」：只把渲染窗口往前推一页，不重新请求后端 */
document.addEventListener('click', (e) => {
    if (!e.target?.closest?.('[data-plugin-more]'))
        return;
    PLUGINS.shown += PLUGIN_PAGE;
    renderPluginRows();
});
// 视图切换：两份控件共用一份偏好（已安装 / 市场同步切换）
document.addEventListener('click', (e) => {
    const btn = e.target.closest?.('.view-btn');
    if (!btn || !PLUGIN_VIEWS.includes(btn.dataset.view))
        return;
    try {
        localStorage.setItem(PLUGIN_VIEW_KEY, btn.dataset.view);
    }
    catch { }
    applyPluginView();
});
// 分类 chip 与下拉是同一份状态：点 chip 也把下拉同步过去，键盘用户不受影响
document.addEventListener('click', (e) => {
    const chip = e.target.closest?.('.cat-chip');
    if (!chip)
        return;
    MARKET.tag = chip.dataset.cat || '';
    const sel = $('#marketCat');
    if (sel)
        sel.value = MARKET.tag;
    renderMarketRows();
});
// 下载源：换源立即保存并生效，测速只是给个参考
$('#btnMirrorTest')?.addEventListener('click', testMirrors);
$('#mirrorSelect')?.addEventListener('change', () => {
    syncMirrorCustom();
    saveMirror();
});
$('#mirrorCustom')?.addEventListener('change', saveMirror);
$('#mirrorGiteeToken')?.addEventListener('change', saveMirror);
/**
 * npm 源：选「自定义」只露出输入框（此时地址还空着，后端会正确地拒绝），
 * 其余选项立即保存。两处入口（插件页 / 外接页依赖卡）都接上，互相镜像。
 */
bindNpmRegistry('npmRegistrySelect', 'npmRegistryCustom');
bindNpmRegistry('onebotNpmRegistry', 'onebotNpmRegistryCustom');
/**
 * 代理：选「自动 / 直连」立即保存；选「手动填写」只露出输入框，等填完再保存。
 *
 * **不能在这里调 syncProxy()**：它是「按已保存的设置回填下拉」，
 * 用户刚选的值还没保存，调一下就把选择弹回去（实测：选「自动」瞬间跳回「手动」）。
 */
$('#proxySelect')?.addEventListener('change', (e) => {
    const v = e.target.value;
    const inp = $('#proxyCustom');
    if (v === 'custom') {
        if (inp) {
            inp.hidden = false;
            inp.focus?.();
        }
        return;
    }
    saveMirror();
});
$('#proxyCustom')?.addEventListener('change', saveMirror);
/**
 * 市场内容哈希校验：改完立即落盘生效，不重启。
 * 失败时把勾选弹回去——安全开关最怕「面板显示开着、后端其实没保存」的假状态。
 */
$('#marketVerifyHash')?.addEventListener('change', async (e) => {
    const on = e.target.checked;
    try {
        const r = await api('/api/market/settings', {
            method: 'PUT',
            body: JSON.stringify({ verifyHash: on }),
        });
        const actual = r?.verifyHash !== false;
        if (actual !== on)
            e.target.checked = actual;
        setMarketHashHint(actual);
        toast(`内容哈希校验已${actual ? '开启' : '关闭'}`, actual ? 'ok' : 'info');
    }
    catch (err) {
        e.target.checked = !on;
        setMarketHashHint(!on);
        toast(`保存失败：${errText(err)}`, 'error');
    }
});
/* 子页签：切到市场时确保数据拉过；切回已安装只切显隐，不产生请求 */
$$('[data-plugin-subtab]').forEach((btn) => {
    btn.addEventListener('click', () => {
        const to = btn.dataset.pluginSubtab;
        setPluginSubtab(to);
        if (to === 'market')
            safeLoad('market', () => loadMarket({ reveal: true }));
    });
});
/* ---------------- 插件设置面板 ---------------- */
// 当前打开面板的插件数据
export async function openPluginPanel(id) {
    try {
        state.PP = await api(`/api/plugins/${encodeURIComponent(id)}/panel`);
    }
    catch (e) {
        await confirmDialog({ title: '打不开', message: e.message, okText: '知道了' });
        return;
    }
    $('#ppTitle').textContent = `${state.PP.name} · 设置`;
    renderPPConfig();
    renderPPData();
    renderPPDash();
    switchPPTab('config');
    // 拍一份「刚打开时」的表单快照，关闭时用它判断有没有改动
    state.PP.baseline = ppSnapshot();
    $('#pluginPanelMask').hidden = false;
}
/**
 * 把插件设置表单里所有字段的**当前值**拍成 { key: value }。
 *
 * 刻意读表单而不是用接口返回值：接口返回的是脱敏后的配置（secret 是 ***），
 * 拿它当基线会让「用户没动过的密钥字段」永远和基线不相等，一关就误报。
 */
export function ppSnapshot() {
    const out = {};
    $$('[data-cfg]').forEach((el) => {
        const k = el.dataset.cfg;
        const type = state.PP?.schema?.[k]?.type;
        if (type === 'boolean')
            out[k] = el.checked;
        else if (type === 'number')
            out[k] = Number(el.value);
        else
            out[k] = el.value;
    });
    return out;
}
/** 和快照比，返回改动过的字段名。json 类型按字符串比，避免格式空白差异。 */
export function ppChanged() {
    if (!state.PP?.baseline)
        return [];
    const now = ppSnapshot();
    return Object.keys(now).filter((k) => String(now[k]) !== String(state.PP.baseline[k]));
}
/** 关闭插件设置面板。有未保存改动时先问一句。 */
export async function closePluginPanel() {
    const changed = ppChanged();
    if (changed.length) {
        const choice = await askDialog({
            title: '设置还没保存',
            message: `「${state.PP.name}」有 ${changed.length} 项改动没保存：\n${changed.slice(0, 6).join('、')}${changed.length > 6 ? ' 等' : ''}`,
            actions: [
                { label: '留在此页', value: 'cancel' },
                { label: '不保存，关闭', value: 'discard' },
                { label: '保存并关闭', value: 'save', kind: 'primary' },
            ],
        });
        if (choice === 'cancel')
            return;
        if (choice === 'save' && !(await savePPConfig({ silent: true })))
            return; // 保存失败留在原地
    }
    $('#pluginPanelMask').hidden = true;
}
export function switchPPTab(name) {
    $$('.pp-tab').forEach((b) => b.classList.toggle('active', b.dataset.pp === name));
    $('#ppConfig').hidden = name !== 'config';
    $('#ppData').hidden = name !== 'data';
    $('#ppDash').hidden = name !== 'dash';
    $('#ppGroups').hidden = name !== 'groups';
    $('#ppSave').hidden = name !== 'config';
    $('#ppReset').hidden = name !== 'config';
    if (name === 'groups')
        renderPPGroups();
}
/**
 * 「分群开关」标签：这个插件在哪些群是关的。
 *
 * 和群页面那个「插件」弹窗读写同一份配置（cfg.plugins.groups），
 * 只是视角反过来——那边是「一个群能开哪些」，这边是「一个插件在哪些群关」。
 */
export async function renderPPGroups() {
    const box = $('#ppGroups');
    if (!box)
        return;
    box.innerHTML = '<div class="empty">读取中…</div>';
    let d;
    try {
        d = await api(`/api/plugins/${encodeURIComponent(state.PP.id)}/groups`);
    }
    catch (e) {
        box.innerHTML = `<div class="empty">读取失败: ${escapeHtml(e.message)}</div>`;
        return;
    }
    if (!d.groups?.length) {
        box.innerHTML = '<div class="empty">还没有群。把机器人拉进群后这里会自动出现。</div>';
        return;
    }
    const g = d.global ?? { mode: 'all', list: [] };
    const gText = g.mode === 'all'
        ? '全部启用'
        : `${g.mode === 'exclude' ? '排除' : '仅启用'} ${(g.list ?? []).length} 个`;
    box.innerHTML =
        `<div class="pp-hint">取消勾选 = 这个群不用这个插件；其它群照全局来（全局：${escapeHtml(gText)}）。改完立即生效。</div>` +
            d.groups
                .map((x) => {
                /**
                 * 群名优先，没有名字就用备注，再没有才退回 openid 前缀。
                 *
                 * 以前这里固定渲染「名字 + shortId」两行，而名字永远是空的，
                 * 于是每个群都是同一串 `577C4A90…` 出现两次——用户根本分不清
                 * 要在哪个群关掉插件。现在把第二行让给「最近活跃」，
                 * 认不出名字时至少能靠时间对上号。
                 */
                const title = x.name || x.note || '';
                const label = title ? escapeHtml(title) : escapeHtml(shortId(x.chatId));
                const meta = [
                    title ? escapeHtml(shortId(x.chatId)) : '',
                    x.lastActiveAt ? escapeHtml(agoText(x.lastActiveAt)) : '还没说过话',
                ]
                    .filter(Boolean)
                    .join(' · ');
                return `<label class="gplug-item">
          <input type="checkbox" data-gid="${escapeHtml(x.chatId)}" ${x.enabled ? 'checked' : ''}>
          <span class="gp-name">${label}</span>
          <span class="gp-id">${meta}</span>
        </label>`;
            })
                .join('');
    box.querySelectorAll('input[data-gid]').forEach((cb) => {
        cb.addEventListener('change', async () => {
            cb.disabled = true;
            try {
                await api(`/api/plugins/${encodeURIComponent(state.PP.id)}/groups`, {
                    method: 'PUT',
                    body: JSON.stringify({ chatId: cb.dataset.gid, enabled: cb.checked }),
                });
            }
            catch (e) {
                cb.checked = !cb.checked;
                await confirmDialog({ title: '改不了', message: e.message, okText: '知道了' });
            }
            finally {
                cb.disabled = false;
            }
        });
    });
}
/**
 * 「运行数据」标签：插件自己决定显示什么。
 * 数据来自插件导出的 dashboard() 或 ctx.setDashboard()，框架只负责排版。
 */
export function renderPPDash() {
    const box = $('#ppDash');
    const d = state.PP.dashboard;
    if (!d || (!d.metrics?.length && !d.note)) {
        box.innerHTML =
            '<div class="empty">这个插件没有提供运行数据。<br>' +
                '插件可以导出 <code>dashboard()</code> 或用 <code>ctx.setDashboard()</code> 上报。</div>';
        return;
    }
    const cards = (d.metrics ?? [])
        .map((m) => `
      <div class="dash-card">
        <div class="dash-k">${escapeHtml(m.label)}</div>
        <div class="dash-v">${escapeHtml(m.value)}${m.unit ? `<span class="dash-unit">${escapeHtml(m.unit)}</span>` : ''}</div>
        ${m.hint ? `<div class="dash-hint">${escapeHtml(m.hint)}</div>` : ''}
      </div>`)
        .join('');
    box.innerHTML =
        (cards ? `<div class="dash-grid">${cards}</div>` : '') +
            (d.note ? `<pre class="dash-note">${escapeHtml(d.note)}</pre>` : '') +
            `<div class="pp-hint" style="margin-top:10px">插件上报于 ${new Date(d.updatedAt || Date.now()).toLocaleTimeString()}</div>`;
}
/**
 * 把配置里的时间值转成 `<input type="datetime-local">` 认的 `YYYY-MM-DDTHH:mm`。
 *
 * 存的是 ISO 字符串（带 Z 或时区），输入框只吃本地时间；直接塞 ISO 进去
 * 浏览器会当成非法值、显示成空白，用户以为没存上。
 */
export function toLocalInput(v) {
    const s = String(v ?? '').trim();
    if (!s)
        return '';
    const d = new Date(s);
    if (Number.isNaN(d.getTime()))
        return '';
    const pad = (n) => String(n).padStart(2, '0');
    return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
}
/**
 * 多选控件：一组复选框。
 *
 * 用容器 `data-multi="键名"` 标记，**不给每个复选框挂 `data-cfg`**——
 * `savePPConfig` 是按 `[data-cfg]` 逐个取值的，同一键出现多次只会留下最后一个。
 * 容器由 `savePPConfig` 单独收集成一个数组。
 */
export function multiChecks(id, options, value) {
    const picked = new Set((Array.isArray(value) ? value : value === undefined || value === null || value === '' ? [] : [value])
        .map(String));
    const items = (options || [])
        .map((o) => (o && typeof o === 'object' ? { value: o.value, label: o.label ?? o.value } : { value: o, label: o }))
        .map(({ value: val, label }) => {
        const on = picked.has(String(val));
        return `<label class="pp-check"><input type="checkbox" value="${escapeHtml(String(val))}" ${on ? 'checked' : ''}> ${escapeHtml(String(label))}</label>`;
    })
        .join('');
    return `<span class="pp-multi" data-multi="${id}">${items || '<i>没有可选项（作者没写 options）</i>'}</span>`;
}
export function renderPPConfig() {
    const keys = Object.keys(state.PP.schema || {});
    const box = $('#ppConfig');
    if (!keys.length) {
        box.innerHTML =
            '<div class="empty">这个插件没有声明可配置项。<br>' +
                '在插件的 config 里写默认值，就会自动出现在这里。</div>';
        return;
    }
    /**
     * 「快速填入」预设。
     *
     * 一次填好几个字段（比如换了服务商，baseUrl 和 model 要一起改），
     * 所以按钮放在整个表单上面，不是挂在某一个字段旁边。
     * 只填表，不保存——用户还能改完再点保存，填错了也不会直接落盘。
     */
    const presets = Array.isArray(state.PP.presets) ? state.PP.presets : [];
    const presetBar = presets.length
        ? `<div class="pp-presets">
         <span class="pp-presets-label">快速填入</span>
         ${presets
            .map((p, i) => `<button type="button" class="btn small" data-preset="${i}" title="${escapeHtml(p.desc || '')}">${escapeHtml(p.name || '预设')}</button>`)
            .join('')}
       </div>
       <div class="pp-hint pp-presets-tip" hidden></div>`
        : '';
    /**
     * 两个面板分属两个进程：想调「接话策略」的人常常跑去 DSH 能力页，
     * 想调「记不记得」的人又跑来这里（调研报告 §16.4-1）。各留一行指路。
     * 认插件用 schema 里的 `decide`（ai-chat 独有）兜底，光比 id 在改名后会失效。
     */
    const isAiChat = state.PP.id === 'ai-chat' || Object.hasOwn(state.PP.schema || {}, 'decide');
    const crossHint = isAiChat
        ? '<div class="pp-hint">记忆、心情、主动搭话、扩展不在这里，在 DSH 侧栏「能力」页；'
            + '这一页只管什么时候接话、防吵、冷却和合并。</div>'
        : '';
    box.innerHTML = crossHint + presetBar + keys
        .map((k) => {
        const s = state.PP.schema[k];
        const v = state.PP.config?.[k] ?? s.default;
        const id = escapeHtml(k);
        let input;
        // 作者声明了 min/max/pattern/required 就带上，浏览器先拦一道；
        // 后端 setConfig 还会再校验一次（面板不是唯一入口）
        const attrs = [
            s.min !== undefined ? `min="${escapeHtml(String(s.min))}"` : '',
            s.max !== undefined ? `max="${escapeHtml(String(s.max))}"` : '',
            s.pattern ? `pattern="${escapeHtml(s.pattern)}"` : '',
            s.required ? 'required' : '',
            s.placeholder ? `placeholder="${escapeHtml(s.placeholder)}"` : '',
        ]
            .filter(Boolean)
            .join(' ');
        if (s.type === 'boolean') {
            /**
             * 内层**不能用 label**：外层已经是 `<label class="pp-field">`，
             * HTML 规范不允许 label 嵌套 label，浏览器会重新解析这段，
             * 结果就是复选框和文字竖着排、位置也歪。
             */
            input = `<span class="pp-switch"><input type="checkbox" data-cfg="${id}" ${v ? 'checked' : ''}> <span class="pp-switch-text">${v ? '开' : '关'}</span></span>`;
        }
        else if (s.type === 'number') {
            input = `<input type="number" data-cfg="${id}" value="${Number(v) || 0}" ${attrs}>`;
        }
        else if (s.type === 'select') {
            /**
             * 选项可以是纯字符串，也可以是 `{ value, label }`。
             *
             * 后者是为了「值给代码、文字给人」：比如 access 的值必须是
             * `allowlist`（代码里要判断），但下拉里写「只白名单」才好懂。
             * 值用 value 属性带上，显示用 label。
             */
            input = `<select data-cfg="${id}">${(s.options || [])
                .map((o) => {
                const val = o && typeof o === 'object' ? o.value : o;
                const text = o && typeof o === 'object' ? (o.label ?? o.value) : o;
                return `<option value="${escapeHtml(String(val))}" ${val === v ? 'selected' : ''}>${escapeHtml(String(text))}</option>`;
            })
                .join('')}</select>`;
        }
        else if (s.type === 'json') {
            input = `<textarea data-cfg="${id}" rows="4">${escapeHtml(JSON.stringify(v ?? null, null, 2))}</textarea>`;
        }
        else if (s.type === 'textarea') {
            // 人设、提示词这类长文本，单行 input 没法编辑
            input = `<textarea data-cfg="${id}" rows="4" ${s.placeholder ? `placeholder="${escapeHtml(s.placeholder)}"` : ''}>${escapeHtml(v ?? '')}</textarea>`;
        }
        else if (s.type === 'date') {
            /** 只取日期部分：存的值可能是 ISO 时间戳 */
            input = `<input type="date" data-cfg="${id}" value="${escapeHtml(String(v ?? '').slice(0, 10))}" ${attrs}>`;
        }
        else if (s.type === 'datetime') {
            input = `<input type="datetime-local" data-cfg="${id}" value="${escapeHtml(toLocalInput(v))}" ${attrs}>`;
        }
        else if (s.type === 'url') {
            /** `type="url"` 让浏览器先拦一道明显的错；后端 set() 仍会按 pattern 校验 */
            input = `<input type="url" data-cfg="${id}" value="${escapeHtml(v ?? '')}" ${attrs}>`;
        }
        else if (s.type === 'multiselect') {
            input = multiChecks(id, s.options, v);
        }
        else {
            input = `<input type="text" data-cfg="${id}" value="${escapeHtml(v ?? '')}" ${attrs}>`;
        }
        return `<label class="pp-field"><span>${escapeHtml(s.label || k)}${s.required ? '<i class="req">*</i>' : ''}</span>${input}${s.desc ? `<i>${escapeHtml(s.desc)}</i>` : ''}</label>`;
    })
        .join('');
    /**
     * 预设按钮：把值填进表单，**不自动保存**。
     *
     * 用户可能还要改模型名或者接着填 API Key，自动保存会把半成品写进配置。
     */
    box.querySelectorAll('button[data-preset]').forEach((btn) => {
        btn.addEventListener('click', () => {
            const p = presets[Number(btn.dataset.preset)];
            if (!p?.values)
                return;
            for (const [k, val] of Object.entries(p.values)) {
                const el = box.querySelector(`[data-cfg="${CSS.escape(k)}"]`);
                if (!el)
                    continue;
                if (el.type === 'checkbox')
                    el.checked = Boolean(val);
                else
                    el.value = String(val ?? '');
            }
            // 让用户知道「填好了但没保存」，否则以为已经生效
            const hint = box.querySelector('.pp-presets-tip');
            if (hint) {
                hint.textContent = `已填入「${p.name}」的参数，检查后点下面的保存才会生效`;
                hint.hidden = false;
            }
        });
    });
    // 开关旁边那个「开/关」要跟着勾选变，否则勾了还显示「关」，看着像没点上
    box.querySelectorAll('.pp-switch input[type="checkbox"]').forEach((el) => {
        el.addEventListener('change', () => {
            const t = el.parentElement?.querySelector('.pp-switch-text');
            if (t)
                t.textContent = el.checked ? '开' : '关';
        });
    });
}
export function renderPPData() {
    const keys = state.PP.dataKeys || [];
    const box = $('#ppData');
    if (!keys.length) {
        box.innerHTML = '<div class="empty">这个插件还没有存任何数据。</div>';
        return;
    }
    box.innerHTML =
        `<div class="pp-hint">共 ${keys.length} 条。改完点保存立即生效，插件不用重载。
      <button class="btn small danger" id="ppClearAll" style="margin-left:8px">清除全部数据</button>
    </div>` +
            keys
                .map((k) => `
      <div class="pp-data-row">
        <div class="pp-data-key">${escapeHtml(k)}</div>
        <textarea rows="3" data-val="${escapeHtml(k)}">${escapeHtml(JSON.stringify(state.PP.data[k], null, 2))}</textarea>
        <div class="pp-data-acts">
          <button class="btn small" data-save="${escapeHtml(k)}">保存</button>
          <button class="btn small danger" data-del="${escapeHtml(k)}">删除</button>
        </div>
      </div>`)
                .join('');
    $$('[data-save]').forEach((b) => b.addEventListener('click', () => savePPData(b.dataset.save, b)));
    $$('[data-del]').forEach((b) => b.addEventListener('click', () => deletePPData(b.dataset.del, b)));
    $('#ppClearAll')?.addEventListener('click', (e) => clearPPData(e.currentTarget));
}
/**
 * 清空这个插件的全部存档。
 *
 * 只删数据，不动配置、不动插件本身。删了没法恢复，
 * 所以弹窗里把「多少条」写清楚，还要手打确认。
 */
export async function clearPPData(btn) {
    const n = (state.PP.dataKeys ?? []).length;
    if (!n)
        return;
    const ok = await confirmDialog({
        title: '清除全部数据',
        message: `要把「${state.PP.name || state.PP.id}」的 ${n} 条存档全部删掉吗？\n\n` +
            '插件配置不受影响，但玩家数据、运行记录这些会一起没了，删了没法恢复。',
        okText: '全部删除',
        danger: true,
    });
    if (!ok)
        return;
    btn.disabled = true;
    try {
        const r = await api(`/api/plugins/${encodeURIComponent(state.PP.id)}/data`, {
            method: 'POST',
            body: JSON.stringify({ clear: true }),
        });
        state.PP.data = {};
        state.PP.dataKeys = [];
        renderPPData();
        await confirmDialog({
            title: '已清除',
            message: `删掉了 ${r.cleared ?? n} 条存档。`,
            okText: '知道了',
        });
    }
    catch (e) {
        await confirmDialog({ title: '清除失败', message: e.message, okText: '知道了' });
        btn.disabled = false;
    }
}
export async function savePPConfig({ silent = false } = {}) {
    const patch = {};
    let bad = null;
    $$('[data-cfg]').forEach((el) => {
        const k = el.dataset.cfg;
        const type = state.PP.schema[k]?.type;
        if (type === 'boolean')
            patch[k] = el.checked;
        else if (type === 'number')
            patch[k] = Number(el.value);
        else if (type === 'json') {
            try {
                patch[k] = JSON.parse(el.value || 'null');
            }
            catch {
                bad = k;
            }
        }
        else
            patch[k] = el.value;
    });
    /**
     * 多选：容器里勾中的值拼成数组。
     * 这些复选框**没有** `data-cfg`（同一键出现多次会被上面那圈覆盖成最后一个），
     * 所以在这里单独收一遍。
     */
    $$('[data-multi]').forEach((box) => {
        const k = box.dataset.multi;
        const boxes = Array.from(box.querySelectorAll('input[type="checkbox"]'));
        /**
         * 一个复选框都没有 = 作者写了 multiselect 却漏了 options。
         * 此时**不能提交空数组**：用户只是点了下保存，这个键的原值就没了。
         * 跳过它，键不出现在 patch 里，后端保持原值不动。
         */
        if (!boxes.length)
            return;
        patch[k] = boxes.filter((i) => i.checked).map((i) => i.value);
    });
    if (bad) {
        await confirmDialog({ title: '格式不对', message: `「${bad}」不是合法 JSON`, okText: '知道了' });
        return false;
    }
    try {
        const r = await api(`/api/plugins/${encodeURIComponent(state.PP.id)}/config`, {
            method: 'PUT',
            body: JSON.stringify(patch),
        });
        state.PP.config = r.config;
        state.PP.baseline = ppSnapshot(); // 保存成功后基线跟上，再关就不该弹了
        if (!silent)
            await confirmDialog({ title: '已保存', message: '配置已生效，插件立刻能读到新值。', okText: '知道了' });
        return true;
    }
    catch (e) {
        await confirmDialog({ title: '保存失败', message: e.message, okText: '知道了' });
        return false;
    }
}
/**
 * 恢复出厂配置。
 *
 * 走单独接口，而不是「把每个默认值提交一遍」：那个接口是合并语义，
 * 插件升级后遗留的旧键会一直留在文件里。后端是删了重建，才真的干净。
 *
 * **会连 API Key 一起清掉**，所以必须让用户明确确认——这不是「改一下」，
 * 是「清空重来」。
 */
export async function resetPPConfig() {
    const ok = await confirmDialog({
        title: `恢复「${state.PP.name}」的默认设置`,
        message: '所有配置项会恢复成插件声明的默认值。<br><br>' +
            '<b>填过的内容会一起清空</b>，包括 API 密钥这类需要重新申请或重新粘贴的值。' +
            '<br><br>确定要恢复吗？',
        okText: '恢复默认',
        danger: true,
    });
    if (!ok)
        return;
    const btn = $('#ppReset');
    btn.disabled = true;
    try {
        const r = await api(`/api/plugins/${encodeURIComponent(state.PP.id)}/resetconfig`, {
            method: 'POST',
            body: '{}',
        });
        state.PP.config = r.config ?? {};
        // 重新渲染，让表单显示新的（默认）值
        renderPPConfig();
        await confirmDialog({
            title: '已恢复默认',
            message: '配置已重置。需要重新填的项（比如 API 密钥）请补上再保存。',
            okText: '知道了',
        });
    }
    catch (e) {
        await confirmDialog({ title: '恢复失败', message: e.message, okText: '知道了' });
    }
    finally {
        btn.disabled = false;
    }
}
export async function savePPData(key, btn) {
    const ta = document.querySelector(`[data-val="${CSS.escape(key)}"]`);
    if (!ta)
        return;
    let value;
    try {
        value = JSON.parse(ta.value);
    }
    catch {
        await confirmDialog({ title: '格式不对', message: `「${key}」的内容不是合法 JSON`, okText: '知道了' });
        return;
    }
    btn.disabled = true;
    try {
        await api(`/api/plugins/${encodeURIComponent(state.PP.id)}/data`, {
            method: 'POST',
            body: JSON.stringify({ key, value }),
        });
        state.PP.data[key] = value;
    }
    catch (e) {
        await confirmDialog({ title: '保存失败', message: e.message, okText: '知道了' });
    }
    finally {
        btn.disabled = false;
    }
}
export async function deletePPData(key, btn) {
    const ok = await confirmDialog({
        title: `删除 ${key}`,
        message: '这条存档会被直接删掉，不可恢复。',
        okText: '删除',
        danger: true,
    });
    if (!ok)
        return;
    btn.disabled = true;
    try {
        await api(`/api/plugins/${encodeURIComponent(state.PP.id)}/data`, {
            method: 'POST',
            body: JSON.stringify({ key, remove: true }),
        });
        delete state.PP.data[key];
        state.PP.dataKeys = Object.keys(state.PP.data);
        renderPPData();
    }
    catch (e) {
        await confirmDialog({ title: '删除失败', message: e.message, okText: '知道了' });
        btn.disabled = false;
    }
}
$$('.pp-tab').forEach((b) => b.addEventListener('click', () => switchPPTab(b.dataset.pp)));
$('#ppClose')?.addEventListener('click', () => { closePluginPanel(); });
$('#ppSave')?.addEventListener('click', savePPConfig);
$('#ppReset')?.addEventListener('click', resetPPConfig);
$('#pluginPanelMask')?.addEventListener('click', (e) => {
    if (e.target === $('#pluginPanelMask'))
        closePluginPanel();
});
