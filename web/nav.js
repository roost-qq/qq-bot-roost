// 自 web/app.js 拆分（原行号 1626-1634, 1643-1668, 1681-1808, 1820-1828, 1849-1864, 9119-9171, 9179-9199, 9209-9265）
// Tab 框架、分组开合、响应式导航外壳
import { state } from './state.js';
import { $, $$ } from './dom.js';
import { renderAppearance } from './appearance.js';
import { loadConfig, loadNotify } from './pages-config.js';
import { loadEvents, loadLedger, loadMarket, loadPlugins, loadStats, pluginPageUrl, startPluginDashPolling, startStatsPolling, stopPluginDashPolling, stopStatsPolling } from './pages-plugins.js';
import { loadDelivery, loadGroups, loadIdentity, loadOnebot, loadPeople, loadReach, loadRoles, loadRoster, loadSearch } from './pages-people.js';
import { activeTabName, guardCfgDirty } from './p1.js';
import { loadDev } from './pages-dev.js';
import { chat, chatApplySeenSplit, chatBind, chatLoadSessions, chatMarkSeen, chatScrollToLatest, loadMedia, startSandboxPolling, stopSandboxPolling } from './chat.js';
/* ---------------- Tab ---------------- */
/** 找到某个页签的按钮：一级按钮，或分组菜单里的项 */
export function tabButton(name) {
    return ($$('[data-tab]').find((b) => b.dataset.tab === name &&
        (b.classList.contains('tab') || b.classList.contains('tab-item'))) ?? null);
}
/**
 * 页面级错误边界。
 *
 * 之前任意一个 loadXxx 抛错都是静默的：面板停在「加载中…」，只留一条控制台
 * unhandled rejection，用户看不出哪里坏了。现在失败就在该页顶部亮一条可重试
 * 的错误条——就地反馈，不弹窗、不打断在别的页面上的操作。
 */
export function showPageError(name, err) {
    const panel = document.getElementById(`tab-${name}`);
    const msg = (err && (err.message || err.reason?.message)) || String(err || '未知错误');
    console.error(`[webui] ${name} 加载失败`, err);
    if (!panel)
        return;
    let bar = panel.querySelector(':scope > .page-error');
    if (!bar) {
        bar = document.createElement('div');
        bar.className = 'page-error';
        bar.setAttribute('role', 'alert');
        bar.innerHTML =
            '<span class="pe-msg"></span>' +
                '<button type="button" class="btn small" data-pe-retry>重试</button>' +
                '<button type="button" class="icon-btn" data-pe-close aria-label="关闭提示">✕</button>';
        bar.addEventListener('click', (e) => {
            if (e.target.closest('[data-pe-retry]')) {
                bar.remove();
                activateTab(name);
            }
            else if (e.target.closest('[data-pe-close]')) {
                bar.remove();
            }
        });
        panel.prepend(bar);
    }
    bar.querySelector('.pe-msg').textContent = `这个页面没加载出来：${msg}`;
}
export function setPluginSubtab(which) {
    state.activeSubtab = which === 'market' ? 'market' : 'installed';
    const installed = $('#installedBox');
    const market = $('#marketBox');
    if (installed)
        installed.hidden = state.activeSubtab !== 'installed';
    if (market)
        market.hidden = state.activeSubtab !== 'market';
    $$('[data-plugin-subtab]').forEach((b) => {
        const on = b.dataset.pluginSubtab === state.activeSubtab;
        b.classList.toggle('active', on);
        b.setAttribute('aria-selected', on ? 'true' : 'false');
    });
}
export function safeLoad(name, fn) {
    try {
        const r = fn();
        if (r && typeof r.catch === 'function')
            r.catch((e) => showPageError(name, e));
    }
    catch (e) {
        showPageError(name, e);
    }
}
/* 兜底：没被 safeLoad 覆盖到的异常至少留个可查的痕迹，别让人对着白屏猜 */
window.addEventListener('error', (e) => {
    console.error('[webui] 未捕获异常', e.error || e.message);
});
window.addEventListener('unhandledrejection', (e) => {
    console.error('[webui] 未处理的 Promise 拒绝', e.reason);
});
export function activateTab(name) {
    const btn = tabButton(name);
    if (!btn)
        return;
    /** 切走消息页时记一下分界线（此刻 chat 常量可能还没初始化，放到回调里读） */
    const prevTab = document.querySelector('.panel.active')?.id || '';
    $$('.tab[data-tab], .tab-item[data-tab]').forEach((b) => b.classList.toggle('active', b === btn));
    /**
     * 选中的项在菜单里时，父级也要亮。
     * 否则用户看着「概览」亮着、内容却是日志，会以为自己点错了。
     */
    $$('.tab-group').forEach((g) => {
        const on = Boolean(g.querySelector('.tab-item.active'));
        g.classList.toggle('has-active', on);
        g.querySelector('.tab-parent')?.classList.toggle('active', on);
    });
    $$('.panel').forEach((p) => p.classList.toggle('active', p.id === `tab-${name}`));
    /** 消息记录页要全宽（像 QQ），给 main 打标；不用 :has，老浏览器也认 */
    document.querySelector('main')?.classList.toggle('wide-main', name === 'chat');
    // 插件指标只在插件页轮询，切走就停——别在后台白耗请求
    if (name === 'plugins') {
        // 每次进插件页先回到「已安装」；市场数据在后台预拉，不阻塞列表渲染
        setPluginSubtab('installed');
        safeLoad('plugins', loadPlugins);
        startPluginDashPolling();
        safeLoad('market', () => loadMarket({ reveal: false }));
    }
    else {
        stopPluginDashPolling();
    }
    if (name === 'events')
        safeLoad('events', loadEvents);
    if (name === 'ledger')
        safeLoad('ledger', loadLedger);
    /**
     * 消息记录页：第一次进入时绑事件+拉会话；刷新后 hash=#chat 也走这里，不会卡在「加载中」。
     * 必须延后到下一个 tick：activateTab 在启动阶段（syncNav）就会被调用，
     * 那时 chat 常量（本文件末尾定义）还没初始化，直接引用会 TDZ 报错。
     */
    if (name === 'chat') {
        setTimeout(() => {
            try {
                chatBind();
                chatLoadSessions();
                /**
                 * 从别的页签切回来也回到最新（对齐 QQ）：DOM 留着旧 scrollTop，
                 * 不主动贴底就会停在半截，看起来像「新消息没进来」。
                 */
                if (chat.current) {
                    chatScrollToLatest();
                    chatApplySeenSplit();
                }
            }
            catch (e) {
                console.error('[chat] 初始化失败', e);
            }
        }, 0);
    }
    else if (prevTab === 'tab-chat') {
        setTimeout(() => {
            try {
                chatMarkSeen();
            }
            catch (e) {
                console.error('[chat] 记录分界线失败', e);
            }
        }, 0);
    }
    if (name === 'sandbox')
        startSandboxPolling();
    else
        stopSandboxPolling();
    /** 查询页：只在查过之后重跑一次，没查过就保持空状态，别一进来就打一次全表扫 */
    if (name === 'search') {
        /**
         * `srchView` 声明在文件中部：`activateTab` 可能在脚本执行到那儿之前就被调用
         * （hash 直接是 #search 时），同步读它会撞 TDZ。放进回调里读，那时脚本已经跑完。
         */
        safeLoad('search', () => (state.srchView.touched ? loadSearch(true) : undefined));
    }
    // 统计页：进来先拉一次，之后 10 秒一轮（统计本身是 1 秒批量落盘的，不用更密）
    if (name === 'stats') {
        safeLoad('stats', loadStats);
        startStatsPolling();
    }
    else {
        stopStatsPolling();
    }
    // 插件自定义页面：第一次点开才真正去拉 html，不点不请求；切机器人后地址会变，重新加载
    if (name.startsWith('page:')) {
        const frame = $(`#tab-${CSS.escape(name)} .plugin-page`);
        if (frame?.dataset.key) {
            const url = pluginPageUrl(frame.dataset.key, frame.dataset.token);
            if (frame.getAttribute('src') !== url)
                frame.src = url;
        }
    }
    if (name === 'config')
        safeLoad('config', loadConfig);
    /**
     * 外观页没有网络请求，只有一次重画：页头切明暗、别处导入之后回到这一页，
     * 色块和取色器要跟当前状态对齐。
     */
    if (name === 'appearance')
        renderAppearance();
    if (name === 'dev')
        safeLoad('dev', loadDev);
    if (name === 'groups')
        safeLoad('groups', loadGroups);
    if (name === 'reach')
        safeLoad('reach', loadReach);
    if (name === 'delivery')
        safeLoad('delivery', loadDelivery);
    if (name === 'roles') {
        safeLoad('roles', loadRoles);
        safeLoad('roles', loadRoster);
        safeLoad('roles', loadPeople);
    }
    if (name === 'identity')
        safeLoad('identity', loadIdentity);
    if (name === 'media')
        safeLoad('media', loadMedia);
    if (name === 'notify')
        safeLoad('notify', loadNotify);
    if (name === 'onebot')
        safeLoad('onebot', loadOnebot);
    // 纯展示同步：侧栏 / 底栏高亮、面包屑、抽屉收起。不碰任何数据加载。
    syncNav(name);
}
/**
 * 一级按钮和下拉菜单项都走同一套激活逻辑。
 *
 * 用**事件委托**绑在 nav 上，不是逐个 addEventListener。
 * 插件页面（`loadPluginPages`）的按钮是运行时动态创建的吗——
 * 不，动态创建的就是它。页面同步的 `$$('.tab-item')` 那时候还不存在，
 * 逐个绑的方式永远漏掉它们，表现就是「点了骰子战绩没反应」。
 *
 * 委托在祖先元素上，后来加进来的子元素一样能响应。
 */
$('nav')?.addEventListener('click', async (e) => {
    const btn = e.target.closest('.tab[data-tab], .tab-item[data-tab]');
    if (!btn || !btn.isConnected)
        return;
    if (btn.dataset.tab === location.hash.slice(1))
        return; // 点当前页不问
    if (!(await guardCfgDirty()))
        return;
    activateTab(btn.dataset.tab);
    // 记进地址栏，刷新后还停在这一页，也方便直接分享 /#config
    history.replaceState(null, '', `#${btn.dataset.tab}`);
});
/* ---------------- 分组开合 ---------------- */
/**
 * 分组开合只有一条通路：`initNavChrome` 里给 .tab-parent 绑的手风琴。
 *
 * 这里原本还有一套「点标题弹浮层」的下拉逻辑（`.open` + `menu.hidden`），
 * 和手风琴叠在同一批元素上，靠 CSS 特异性压住其中一套——两边都会写
 * `hidden` 和 `aria-expanded`，改哪边都要先猜另一边，所以整套删掉了。
 * 现在 `.tab-menu` 上的 `hidden` 只是「这是个菜单」的语义标记，
 * 开合状态一律由 `.group-collapsed` 决定（见 style.css 的侧栏段）。
 */
/**
 * 概览页那张「外接协议」卡：补上它一直缺的点击。
 *
 * 卡片自带 `cursor:pointer` 和「点击查看外接协议状态」的 title，但从加进来
 * 就没绑过事件——点了什么都不发生。以前「外接」在侧栏是一级项，用户还能
 * 自己在导航里找到；现在它收进「排查」组，这张卡就是最该能点的入口。
 */
$('#hostStatusCard')?.addEventListener('click', () => {
    activateTab('onebot');
    history.replaceState(null, '', '#onebot');
});
// 支持直接打开 /#config 这类地址
window.addEventListener('hashchange', async () => {
    const name = location.hash.slice(1);
    if (!name)
        return;
    if (!(await guardCfgDirty())) {
        // 用户选择留下：把地址栏改回去，否则刷新会跑到目标页
        history.replaceState(null, '', `#${activeTabName()}`);
        return;
    }
    activateTab(name);
});
/* ============================================================
   响应式导航外观（2026-11-06 重构新增）
   ------------------------------------------------------------
   这一整段只做「壳」：高亮、面包屑、抽屉开合、表格标签、theme-color。
   不调用任何数据加载函数，不改任何 API、轮询或 iframe 逻辑。
   ============================================================ */
/**
 * 页签切换后同步各处导航状态。
 * 由 activateTab() 末尾调用；切机器人 / hashchange 走的也是 activateTab，
 * 所以不需要额外注册第二套监听。
 */
export function syncNav(name) {
    const nav = $('#mainNav');
    if (!nav)
        return;
    const btn = $$('[data-tab]').find((b) => b.dataset.tab === name && b.classList.contains('tab-item'));
    const crumb = $('#navCrumb');
    if (crumb) {
        crumb.textContent = btn ? btn.textContent.trim()
            : (name.startsWith('page:') ? '插件页面' : '概览');
    }
    // 停在非高频页时，底栏「更多」给个提示态，免得用户以为没有当前页
    const more = $('#navMore');
    if (more) {
        const inMore = Boolean(btn) && !btn.hasAttribute('data-primary');
        more.classList.toggle('has-active', inMore);
        // ::after 用 attr(data-page) 显示页名；false 时必须清空，否则会残留上一页
        more.dataset.page = inMore ? btn.textContent.trim().slice(0, 4) : '';
        more.setAttribute('aria-label', inMore ? `全部功能（当前：${btn.textContent.trim()}）` : '全部功能');
    }
    // 切到某个页签时把它所在的折叠组展开，否则用户看不到自己选中了哪一页
    const group = btn?.closest('.tab-group');
    if (group?.classList.contains('group-collapsed'))
        setGroupCollapsed(group, false);
    // 选完页就把抽屉 / 平板展开态收起来
    nav.classList.remove('drawer-open', 'expanded');
    const toggle = $('#navToggle');
    if (toggle)
        toggle.setAttribute('aria-expanded', 'false');
    if (more)
        more.setAttribute('aria-expanded', 'false');
}
/* 侧栏偏好：纯外观状态，存 localStorage，不参与任何业务数据 */
export const NAV_COMPACT_KEY = 'roost_nav_compact';
export const NAV_GROUPS_KEY = 'roost_nav_groups';
/** 折叠 / 展开一个分组，并记住选择 */
export function setGroupCollapsed(group, on) {
    if (!group)
        return;
    group.classList.toggle('group-collapsed', on);
    // aria-expanded 跟着走：视觉上收起来了，读屏也该说「已收起」
    group.querySelector('.tab-parent')?.setAttribute('aria-expanded', String(!on));
    /**
     * 存的是「当前哪些组收着」的全量快照，不是增量。
     *
     * 增量写法（往列表里加/删这一组的 key）在「默认全折叠」下会出事：
     * 首屏没有 localStorage，5 组都是靠默认值收起的；这时点开其中一组，
     * 增量写进去的是一个**空数组**——等于告诉下次「一组都没收」，
     * 刷新后 5 组全部摊开，用户会以为面板把自己的选择忘了。
     */
    const list = $$('.app-nav .tab-group')
        .filter((g) => g.classList.contains('group-collapsed'))
        .map((g) => g.dataset.group);
    try {
        localStorage.setItem(NAV_GROUPS_KEY, JSON.stringify(list));
    }
    catch { }
}
/**
 * 恢复上次的收起 / 折叠状态；当前页所在组强制展开。
 *
 * 没有历史偏好时**默认全折叠**。21 项平铺下来侧栏 816px 高，一屏塞不满还得滚，
 * 而绝大多数人日常只用置顶那三项 + 一两个分组——先给一张目录，比先给一堵墙好。
 */
export function applyNavPrefs() {
    let list = null;
    try {
        if (localStorage.getItem(NAV_COMPACT_KEY) === '1') {
            document.body.classList.add('nav-compact');
        }
        const raw = localStorage.getItem(NAV_GROUPS_KEY);
        if (raw) {
            const parsed = JSON.parse(raw);
            if (Array.isArray(parsed))
                list = parsed;
        }
    }
    catch { }
    $$('.app-nav .tab-group').forEach((g) => {
        // 没有历史偏好时全折叠；有偏好就照偏好来
        const collapsed = list ? list.includes(g.dataset.group) : true;
        g.classList.toggle('group-collapsed', collapsed);
        g.querySelector('.tab-parent')?.setAttribute('aria-expanded', String(!collapsed));
    });
    const active = $('.app-nav .tab-item.active')?.closest('.tab-group');
    if (active)
        setGroupCollapsed(active, false);
}
/**
 * 给表格单元格补 data-label，供窄屏卡片化的 td::before 使用。
 *
 * 12 张表的行几乎全是 JS 动态渲染的（app.js 里 80 多处 <td 模板），
 * 逐处改模板既伤业务代码又容易漏。这里用 MutationObserver 在 tbody
 * 内容变化时按 thead 的列序自动贴标签，纯展示、零业务侵入。
 * 空状态行（colspan）不贴，避免卡片上出现一个没有值的字段。
 */
export function initTableLabels() {
    const labelsFor = (table) => [...table.querySelectorAll('thead th')].map((th) => th.textContent.trim());
    const decorate = (tbody) => {
        const table = tbody.closest('table');
        if (!table)
            return;
        const labels = labelsFor(table);
        for (const tr of tbody.rows) {
            Array.from(tr.cells).forEach((td, i) => {
                if (td.hasAttribute('colspan') || !labels[i])
                    return;
                if (!td.dataset.label)
                    td.dataset.label = labels[i];
            });
        }
    };
    const bodies = $$('table tbody');
    bodies.forEach(decorate);
    if (typeof MutationObserver === 'undefined')
        return;
    const mo = new MutationObserver((records) => {
        for (const r of records) {
            const t = r.target;
            if (!t)
                continue;
            if (t.tagName === 'TBODY')
                decorate(t);
            else if (t.closest) {
                const tb = t.closest('tbody');
                if (tb)
                    decorate(tb);
            }
        }
    });
    // subtree: 业务若往已有 <tr> 里追加 <td>（不是整块 innerHTML 替换）也要补标签
    bodies.forEach((tb) => mo.observe(tb, { childList: true, subtree: true }));
}
/** 手机浏览器地址栏跟随当前页面底色，纯展示，不碰主题 */
export function initThemeColor() {
    const meta = document.querySelector('meta[name="theme-color"]');
    if (!meta)
        return;
    /**
     * 直接读算出来的 `--bg`，不再维护「配色 → 两个颜色」的表。
     *
     * 表的问题是新加一套配色就得记得补一行，忘一次手机地址栏就是旧颜色；
     * 读计算值则连自定义主色、换底色都自动正确。rAF 是为了等这一帧的
     * 样式重算结束——属性刚改完时取计算值，读到的可能还是上一帧。
     */
    const apply = () => {
        const bg = getComputedStyle(document.documentElement).getPropertyValue('--bg').trim();
        if (bg)
            meta.setAttribute('content', bg);
    };
    apply();
    if (typeof MutationObserver === 'undefined')
        return;
    new MutationObserver(() => requestAnimationFrame(apply)).observe(document.documentElement, {
        attributes: true,
        attributeFilter: ['data-theme', 'data-palette', 'data-appearance'],
    });
}
