// 自 web/app.js 拆分（原行号 9073-9105, 9267-9352, 9765-9770, 10105-10110, 10165-10167, 10937-11450）
// 启动链：6 个 init 函数 + init() 顺序调用
import { state } from './state.js';
import { $, $$, errText } from './dom.js';
import { api } from './api.js';
import { loadBots } from './bots.js';
import { initTheme } from './appearance.js';
import { NAV_COMPACT_KEY, activateTab, applyNavPrefs, initTableLabels, initThemeColor, setGroupCollapsed, syncNav } from './nav.js';
import { loadServices, loadUpdateChannel, pollStatus } from './pages-overview.js';
import { bindIntentsUI, loadConfig, setupNeeded, showSetup } from './pages-config.js';
import { applyPluginView, doctorWhenReady, loadPluginPages } from './pages-plugins.js';
import { connectStream, initLogs, loadGroups } from './pages-people.js';
import { initColumnToggle, initCommandPalette, initConfigNav, initDoctorMeter, initLoadingSkeleton, initPluginMore, initScrollBottom, initStatusStrip, initTableTools } from './p1.js';
import { DEV_SCAN_ACTIVE, devAvatarSay, devEditSay, devPaintAuto, devPaintBrowserMode, devPaintRemember, devPaintStatus, devRememberPref, devRememberSay, devSave, devSay, devScanSay, devScanWatch, devScopeChange, devScopeSay, devSetRememberPref, devShrinkImage, devStopScanWatch, loadDevBot, loadDevBots } from './pages-dev.js';
/* ---------------- 启动 ---------------- */
export async function init() {
    /**
     * 插件注册的页面标签 + 深链接先处理。
     *
     * 这两步放在最前面：/#page:xxx 这类地址要**立刻**切过去，
     * 不能等 loadBots / pollStatus / 日志这些网络请求跑完——
     * 用户看到的应该是自己点的那一页，而不是先闪一下概览。
     */
    await loadPluginPages();
    const initial = location.hash.slice(1);
    if (initial)
        activateTab(initial);
    await loadBots(); // 先确定当前机器人，后面的请求都会带上 ?bot=
    await pollStatus();
    // 首次启动：没有凭证就自动进入引导（扫码 / 手填 + 可选公网），
    // 用户跳过过则不再自动弹。放在 loadBots 之后才知道有没有 AppID。
    if (setupNeeded())
        showSetup();
    await initLogs();
    connectStream();
    initTheme();
    setInterval(pollStatus, 5000);
    bindIntentsUI();
    loadConfig();
    loadUpdateChannel();
    loadGroups();
    // 后台服务状态：detail 会变（内存、下次重启时间），30 秒刷一次够了
    loadServices();
    setInterval(loadServices, 30000);
    // 打开面板就体检一次：等网关就绪再跑，别在握手阶段就报「还没连上」
    doctorWhenReady();
    // 机器人确定后再刷一次：上面那次是抢时间，这次才是准数据
    if (initial)
        activateTab(initial);
}
export function initNavChrome() {
    const nav = $('#mainNav');
    if (!nav)
        return;
    const toggle = $('#navToggle');
    const more = $('#navMore');
    const close = $('#navClose');
    const setOpen = (on) => {
        // 只挂当前档位对应的 class：同时挂两个，用户拖动窗口跨断点时会残留另一个形态
        const isPhone = window.matchMedia('(max-width: 720px)').matches;
        nav.classList.toggle('drawer-open', on && isPhone);
        nav.classList.toggle('expanded', on && !isPhone);
        if (toggle)
            toggle.setAttribute('aria-expanded', String(on));
        if (more)
            more.setAttribute('aria-expanded', String(on));
    };
    toggle?.addEventListener('click', (e) => {
        e.stopPropagation();
        if (window.matchMedia('(max-width: 720px)').matches) {
            // 手机：打开全量抽屉
            setOpen(!nav.classList.contains('drawer-open'));
        }
        else if (window.matchMedia('(min-width: 721px) and (max-width: 1023px)').matches) {
            // 平板：展开 / 收回 60px 图标条
            setOpen(!nav.classList.contains('expanded'));
        }
        else {
            // 桌面：收起 / 展开侧栏，记住选择
            const compact = !document.body.classList.contains('nav-compact');
            document.body.classList.toggle('nav-compact', compact);
            try {
                localStorage.setItem(NAV_COMPACT_KEY, compact ? '1' : '0');
            }
            catch { }
            toggle.setAttribute('aria-expanded', String(!compact));
            toggle.title = compact ? '展开侧栏' : '收起侧栏';
        }
    });
    // 分组标题点击 = 折叠 / 展开下级菜单（手风琴）
    $$('.app-nav .tab-parent').forEach((p) => {
        p.addEventListener('click', (e) => {
            e.stopPropagation();
            const g = p.closest('.tab-group');
            if (!g)
                return;
            // 手机抽屉是全量清单，分组一律摊开，点标题不做开合（免得点了没反应）
            if (nav.classList.contains('drawer-open'))
                return;
            // 桌面收起态下点分组图标 = 「我想看这一组」，直接展开侧栏并展开该组
            if (document.body.classList.contains('nav-compact')
                && window.matchMedia('(min-width: 1024px)').matches) {
                document.body.classList.remove('nav-compact');
                try {
                    localStorage.setItem(NAV_COMPACT_KEY, '0');
                }
                catch { }
                setGroupCollapsed(g, false);
                return;
            }
            /**
             * 平板图标条（721–1023）不跑手风琴：那一档折叠时只露图标，
             * 点图标的本意就是「把这组列出来」，所以直接把 240px 浮层拉起来、
             * 该组保持展开。再让它去 toggle 折叠状态，用户会看到浮层里只有标题。
             */
            if (window.matchMedia('(min-width: 721px) and (max-width: 1023px)').matches) {
                setGroupCollapsed(g, false);
                setOpen(true);
                return;
            }
            setGroupCollapsed(g, !g.classList.contains('group-collapsed'));
        });
    });
    more?.addEventListener('click', (e) => {
        e.stopPropagation();
        setOpen(true);
    });
    close?.addEventListener('click', (e) => {
        e.stopPropagation();
        setOpen(false);
    });
    document.addEventListener('keydown', (e) => {
        if (e.key === 'Escape')
            setOpen(false);
    });
    // 初始化：先恢复偏好，再补一次外观同步（无 hash 时 activateTab 不会被调用）
    applyNavPrefs();
    applyPluginView();
    if (toggle) {
        toggle.title = document.body.classList.contains('nav-compact') ? '展开侧栏' : '收起侧栏';
    }
    syncNav(location.hash.slice(1) || 'overview');
    initTableLabels();
    initThemeColor();
}
export function initP1() {
    initStatusStrip();
    initConfigNav();
    initCommandPalette();
    initColumnToggle();
}
export function initP2() {
    initDoctorMeter();
    initLoadingSkeleton();
    initScrollBottom();
    initTableTools();
}
export function initP18() {
    initPluginMore();
}
export function initDev() {
    /* ---------------- 记住登录（勾/取消立刻生效） ----------------
     *
     * 以前这个勾只在「点扫码登录 / 点导入」那一刻被读一次，已经登录的情况下
     * 勾它什么都不会发生，刷新页面又空回去——用户看到的现象就是「少了个保存
     * 按钮」。现在它自己就是个开关：勾上 = 把内存里的票据写盘，取消 = 删盘
     * （登录态仍在，只是重启要重登），两边都不需要重新登录。
     */
    const devSetRemember = async (on) => {
        const want = Boolean(on);
        /**
         * 没登录时这里没有任何票可以写盘或删——以前照样发请求，必然回
         * `401 NOT_LOGGED_IN`，然后把勾弹回去，用户观感是「勾不动」。
         * 现在只记下意图：下次登录时按它决定要不要保存。
         */
        if (!state.DEV_LOGGED_IN) {
            devSetRememberPref(want);
            devPaintRemember(want);
            devRememberSay(want ? '已记住：下次登录会保存票据，重启不用重扫' : '已取消：下次登录不保存，重启要重新扫码', 'ok');
            return;
        }
        devRememberSay(want ? '正在写入本机…' : '正在删除本机票据…');
        try {
            const out = await api('/api/dev/remember', {
                method: 'POST',
                body: JSON.stringify({ remember: want }),
            });
            /**
             * 以**后端实际结果**为准记住这次选择：勾上但写盘失败时，不能显示成
             * 「已记住」。同时把偏好落下来，刷新/退出登录都不会把它冲掉。
             */
            const actual = typeof out?.remembered === 'boolean' ? out.remembered : want;
            devSetRememberPref(actual);
            devPaintRemember(actual);
            devPaintStatus(out);
            /**
             * `droppedExpired`：这张票本来就已被平台判过期，后端在取消「记住」时
             * 一并作废了。必须说出来——否则用户会以为「我只是取消保存」，
             * 下次要改机器人时才发现得重新扫码。
             */
            devRememberSay(out?.droppedExpired
                ? '已取消：本机票据已删，那张已被判过期的票也一并作废——需要时重新扫码登录'
                : out?.remembered
                    ? '已记住：重启框架不用重扫（票据存在 data/dev-session.json，权限 0600）'
                    : '已取消：票据只在这次进程里有效，重启要重新扫码', 'ok');
        }
        catch (e) {
            // 失败要把勾弹回去，不能让界面显示一个没生效的状态
            devSetRememberPref(!want);
            devPaintRemember(!want);
            devRememberSay('改不了：' + errText(e), 'error');
        }
    };
    $('#devScanRemember')?.addEventListener('change', (e) => devSetRemember(e.target.checked));
    /** 自动换票浏览器模式：只改后台换票，不影响手动扫码 */
    $('#devBrowserMode')?.addEventListener('change', async (e) => {
        const mode = e.target?.value;
        try {
            const out = await api('/api/dev/browser-mode', {
                method: 'POST',
                body: JSON.stringify({ mode }),
            });
            devPaintBrowserMode(out?.autoRelogin);
            devPaintAuto(out?.autoRelogin, state.DEV_LOGGED_IN, 0);
            devScanSay(mode === 'off'
                ? '已关闭自动换票：票据过期后不会再启动浏览器，需要手动重登'
                : mode === 'window'
                    ? '已改成有头模式：换票时会弹出可见窗口'
                    : '已改成后台模式：换票不弹窗', 'ok');
        }
        catch (err) {
            /** 失败把选择弹回去，别显示一个没生效的模式 */
            api('/api/dev/status').then((st) => devPaintBrowserMode(st?.autoRelogin)).catch(() => { });
            devScanSay('改不了浏览器模式：' + errText(err), 'error');
        }
    });
    $('#devRemember')?.addEventListener('change', (e) => devSetRemember(e.target.checked));
    /* ---------------- 扫码（主路径） ---------------- */
    $('#devScanBtn')?.addEventListener('click', async () => {
        const btn = $('#devScanBtn');
        devStopScanWatch();
        if (btn) {
            btn.disabled = true;
            btn.textContent = '正在打开浏览器…';
        }
        devScanSay('正在启动浏览器…');
        try {
            /**
             * 这个请求会**同步等到窗口就绪**才返回（通常 1–3 秒），
             * 所以按钮在期间保持禁用，避免用户连点开出多个窗口。
             */
            const st = await api('/api/dev/login/scan', {
                method: 'POST',
                body: JSON.stringify({ remember: Boolean($('#devScanRemember')?.checked) }),
            });
            devPaintStatus(st);
            if (DEV_SCAN_ACTIVE.includes(st?.scan?.state))
                devScanWatch();
        }
        catch (e) {
            if (btn) {
                btn.disabled = false;
                btn.textContent = '扫码登录';
            }
            devScanSay('启动扫码失败：' + errText(e), 'error');
        }
    });
    $('#devScanCancelBtn')?.addEventListener('click', async () => {
        devStopScanWatch();
        try {
            devPaintStatus(await api('/api/dev/login/scan/cancel', { method: 'POST' }));
        }
        catch (e) {
            devScanSay('取消失败：' + errText(e), 'error');
        }
    });
    /* ---------------- 手动检查登录状态（自动检测漏了时的兜底） ----------------
     *
     * 自动检测再稳也有漏的时候：轮询正在退避、页面登录慢半拍、票刚种上又被页面
     * 刷掉、或者用户扫完顺手把窗口关了。以前唯一的自救办法是「再扫一次码」，
     * 扫多了窗口和限频反而更难恢复。这个按钮只做一件小事：立刻核一次。
     */
    $('#devRecheckBtn')?.addEventListener('click', async () => {
        const btn = $('#devRecheckBtn');
        const label = btn?.textContent || '检查登录状态';
        if (btn) {
            btn.disabled = true;
            btn.textContent = '检查中…';
        }
        try {
            const out = await api('/api/dev/login/recheck', { method: 'POST' });
            devPaintStatus(out);
            const r = out?.recheck || {};
            if (r.ok) {
                devScanSay(r.message || '已确认登录', 'ok');
                await loadDevBots();
            }
            else {
                devScanSay(r.message || '没检测到登录态', 'error');
            }
        }
        catch (e) {
            devScanSay('检查失败：' + errText(e), 'error');
        }
        finally {
            if (btn) {
                btn.disabled = false;
                btn.textContent = label;
            }
        }
    });
    /* ---------------- 备选：手动粘贴 ---------------- */
    $('#devImportBtn')?.addEventListener('click', async () => {
        const input = $('#devCookieInput')?.value?.trim() || '';
        if (!input) {
            devSay('先粘贴 Cookie 或 cURL', 'error');
            return;
        }
        devSay('正在验证票据…');
        try {
            const out = await api('/api/dev/login/import', {
                method: 'POST',
                body: JSON.stringify({ input, remember: Boolean($('#devRemember')?.checked) }),
            });
            devSay(`登录成功，账号下读到 ${out.botCount} 个机器人`, 'ok');
            $('#devCookieInput').value = '';
            devPaintStatus(out);
            await loadDevBots();
        }
        catch (e) {
            devSay('导入失败：' + errText(e), 'error');
        }
    });
    $('#devLogoutBtn')?.addEventListener('click', async () => {
        if (!window.confirm('退出后本机保存的票据会被删除，确认？'))
            return;
        devStopScanWatch();
        await api('/api/dev/logout', { method: 'POST' }).catch(() => { });
        state.DEV_CURRENT = '';
        state.DEV_BOT = null;
        devSay('已退出', 'ok');
        devScanSay('已退出。需要重新登录时点「扫码登录」。', 'ok');
        // 票据文件已被删；勾保持用户之前的选择，别在这里替他改主意
        const keep = devRememberPref() !== false;
        devRememberSay(keep
            ? '已退出：本机保存的票据已删除，下次登录仍会记住'
            : '已退出：本机保存的票据已删除，下次登录也不保存', 'ok');
        devPaintStatus({ loggedIn: false });
    });
    $('#devOpenDashBtn')?.addEventListener('click', () => {
        window.open('https://q.qq.com/qqbot/dashboard/', '_blank', 'noopener');
    });
    /* ---------------- 手填浏览器路径 ---------------- */
    const devBrowserSay = (text, kind = '') => {
        const el = $('#devBrowserMsg');
        if (!el)
            return;
        el.textContent = String(text ?? '');
        el.style.color = kind === 'error' ? 'var(--err)' : kind === 'ok' ? 'var(--ok)' : '';
    };
    const devSaveBrowserPath = async (path) => {
        try {
            const out = await api('/api/dev/browser', {
                method: 'POST',
                body: JSON.stringify({ path }),
            });
            const saved = String(out?.browserPath || '');
            const input = $('#devBrowserPath');
            if (input)
                input.value = saved;
            devBrowserSay(saved ? `已保存：${saved}` : '已改回自动探测（Edge → Chrome → Chromium → Brave → Vivaldi）', 'ok');
        }
        catch (e) {
            devBrowserSay('保存失败：' + errText(e), 'error');
        }
    };
    $('#devBrowserSave')?.addEventListener('click', () => {
        const p = $('#devBrowserPath')?.value?.trim() || '';
        if (!p) {
            devBrowserSay('先填一个可执行文件路径', 'error');
            return;
        }
        devSaveBrowserPath(p);
    });
    $('#devBrowserClear')?.addEventListener('click', () => devSaveBrowserPath(''));
    /* ---------------- 配置：一框一存 ----------------
     *
     * 平台把「资料 / 连接 / 白名单」分开计次数，合并提交会出现「一半成功」，
     * 用户也说不清是哪条没生效。所以每个输入框配自己的按钮，只发自己那一项。
     */
    const devBotNow = () => state.DEV_BOT?.base || {};
    $('#devSaveName')?.addEventListener('click', () => {
        if (!state.DEV_CURRENT)
            return;
        const name = ($('#devName')?.value || '').trim();
        if (!name) {
            devEditSay('昵称不能是空的', 'error');
            return;
        }
        if (name === (devBotNow().name || '')) {
            devEditSay('昵称没变，不用保存', 'error');
            return;
        }
        devSave({ base: { name } }, '昵称');
    });
    $('#devSaveDesc')?.addEventListener('click', () => {
        if (!state.DEV_CURRENT)
            return;
        const desc = ($('#devDesc')?.value || '').trim();
        if (desc === (devBotNow().desc || '')) {
            devEditSay('简介没变，不用保存', 'error');
            return;
        }
        devSave({ base: { desc } }, '简介');
    });
    /* ---------------- 头像 ---------------- */
    /**
     * 头像拉不下来（图床 403、地址过期、被策略拦）时别留一个裂图标：
     * 退回灰圈占位，并说清是「预览失败」而不是「没有头像」——两者下一步完全不同。
     */
    $('#devAvatarImg')?.addEventListener('error', () => {
        const img = $('#devAvatarImg');
        if (!img || img.dataset.empty === '1')
            return;
        img.dataset.empty = '1';
        img.removeAttribute('src');
        devAvatarSay('这张头像预览不出来（图床拒绝或地址已过期），不影响换新图', 'error');
    });
    $('#devAvatarPick')?.addEventListener('click', () => $('#devAvatarFile')?.click());
    $('#devAvatarFile')?.addEventListener('change', async (e) => {
        const file = e.target.files?.[0];
        e.target.value = '';
        if (!file)
            return;
        // 源图只要求浏览器能解开；真正的格式/大小限制在裁完之后的 PNG 上
        if (!/^image\//i.test(file.type)) {
            devAvatarSay('要选图片文件', 'error');
            return;
        }
        if (file.size > 16 * 1024 * 1024) {
            devAvatarSay('这张图超过 16 MB，先自己压一下', 'error');
            return;
        }
        devAvatarSay('正在读图…');
        const raw = await new Promise((resolve) => {
            const reader = new FileReader();
            reader.onload = () => resolve(String(reader.result || ''));
            reader.onerror = () => resolve('');
            reader.readAsDataURL(file);
        });
        if (!raw) {
            devAvatarSay('读这个文件失败，换一张试试', 'error');
            return;
        }
        let small;
        try {
            small = await devShrinkImage(raw, 512);
        }
        catch (err) {
            devAvatarSay('处理这张图失败：' + err.message, 'error');
            return;
        }
        /**
         * 官方上限 2 MB。512 的 PNG 正常只有几百 KB，但极端图（大片噪点）
         * 也会顶上去——这里量的是 base64 解码后的字节数，不是字符串长度。
         */
        const bytes = Math.round((small.length - small.indexOf(',') - 1) * 0.75);
        if (bytes > 2 * 1024 * 1024) {
            devAvatarSay(`裁完还有 ${(bytes / 1024 / 1024).toFixed(1)} MB，超过官方的 2 MB 上限，换张简单的图`, 'error');
            return;
        }
        state.DEV_AVATAR_DATA = small;
        const img = $('#devAvatarImg');
        if (img) {
            img.src = small;
            img.dataset.empty = '0';
        }
        const src = $('#devAvatarSrc');
        if (src)
            src.value = '';
        devAvatarSay(`已选 ${file.name} → 正方形 ${Math.round(bytes / 1024)} KB PNG（上传前会再用这个尺寸），点「保存头像」`, 'ok');
    });
    $('#devSaveAvatar')?.addEventListener('click', async () => {
        if (!state.DEV_CURRENT)
            return;
        const raw = String($('#devAvatarSrc')?.value || '').trim();
        const body = { appid: state.DEV_CURRENT };
        if (raw) {
            // 填了 http(s) 就当图片来源；否则当成官方页面给的 avatar_id 直接用
            if (/^https?:\/\//i.test(raw))
                body.url = raw;
            else
                body.avatarId = raw;
        }
        else if (state.DEV_AVATAR_DATA) {
            body.dataUrl = state.DEV_AVATAR_DATA;
        }
        else {
            devAvatarSay('先选一张本地图片，或填图片地址 / avatar_id', 'error');
            return;
        }
        if (!window.confirm(`确认给 ${state.DEV_CURRENT} 换头像？平台侧会立即生效。`))
            return;
        devAvatarSay('正在上传…');
        try {
            const out = await api('/api/dev/avatar', { method: 'POST', body: JSON.stringify(body) });
            await loadDevBot(state.DEV_CURRENT);
            devEditSay(`头像已更新（${out.uploaded ? '上传并套用' : '按 avatar_id 套用'}）`, 'ok');
        }
        catch (e) {
            devAvatarSay('换头像失败：' + errText(e), 'error');
        }
    });
    /* ---------------- 连接 / 白名单 ---------------- */
    $('#devSaveWebhook')?.addEventListener('click', () => {
        if (!state.DEV_CURRENT)
            return;
        const url = ($('#devWebhook')?.value || '').trim();
        if (!/^https?:\/\//i.test(url)) {
            devEditSay('Webhook 要填 http(s) 地址', 'error');
            return;
        }
        devSave({ connect: { action: 1, webhookUrl: url } }, 'Webhook');
    });
    $('#devSaveConnect')?.addEventListener('click', () => {
        if (!state.DEV_CURRENT)
            return;
        const action = Number($('#devConnectAction')?.value) || 1;
        const patch = { connect: { action } };
        if (action === 1) {
            const url = ($('#devWebhook')?.value || '').trim();
            if (!/^https?:\/\//i.test(url)) {
                devEditSay('「保存 Webhook」需要先在上面填一个 http(s) 地址', 'error');
                return;
            }
            patch.connect.webhookUrl = url;
        }
        devSave(patch, action === 1 ? 'Webhook' : action === 2 ? 'Webhook 校验' : '连接方式');
    });
    $('#devSaveIps')?.addEventListener('click', () => {
        if (!state.DEV_CURRENT)
            return;
        const addresses = ($('#devIps')?.value || '').split('\n').map((s) => s.trim()).filter(Boolean);
        const bad = addresses.find((ip) => !/^[0-9a-fA-F:.]+$/.test(ip));
        if (bad) {
            devEditSay(`这行不像 IP：${bad}（只支持 IPv4 / IPv6，一行一个）`, 'error');
            return;
        }
        devSave({ ip: { mode: 'replace', addresses } }, 'IP 白名单');
    });
    /* ---------------- 白名单：测试用户 / 白名单群 ----------------
     *
     * 和上面那些「保存」按钮不同，这里是**加一条立刻发一次**。平台侧本来就是
     * 单条增删的接口，凑一批再提交没有任何好处，反而会出现「三条里错一条」
     * 却不知道是哪条。
     */
    const devAddScope = async (kind) => {
        if (!state.DEV_CURRENT)
            return;
        const isUser = kind === 'users';
        const input = isUser ? $('#devUserInput') : $('#devGroupInput');
        const raw = String(input?.value || '').trim();
        if (!raw) {
            devScopeSay(isUser ? '先填一个 QQ 号' : '先填一个群号', 'error');
            return;
        }
        // 本机先挡一次：官方校验是 QQ 号 5~11 位、群号 5~10 位纯数字
        const ok = isUser ? /^\d{5,11}$/.test(raw) : /^\d{5,10}$/.test(raw);
        if (!ok) {
            devScopeSay(isUser ? `QQ 号要 5~11 位纯数字，这个不对：${raw}` : `群号要 5~10 位纯数字，这个不对：${raw}`, 'error');
            return;
        }
        const list = isUser ? state.DEV_SCOPE.users : state.DEV_SCOPE.groups;
        const dup = isUser
            ? list.some((u) => u.uin === raw)
            : list.some((g) => g.groupId === raw);
        if (dup) {
            devScopeSay(`已经在白名单里了：${raw}`, 'error');
            return;
        }
        const done = await devScopeChange(kind, 1, [raw], isUser ? '测试用户' : '白名单群');
        // 成功才清空：失败时把号码留着，用户改一下就能重试
        if (done && input)
            input.value = '';
    };
    $('#devAddUser')?.addEventListener('click', () => devAddScope('users'));
    $('#devAddGroup')?.addEventListener('click', () => devAddScope('groups'));
    // 回车就加，省一次点按钮；不拦的话会触发页面里的其他默认行为
    for (const [sel, kind] of [['#devUserInput', 'users'], ['#devGroupInput', 'groups']]) {
        $(sel)?.addEventListener('keydown', (e) => {
            if (e.key !== 'Enter')
                return;
            e.preventDefault();
            devAddScope(kind);
        });
    }
    /**
     * 移除按钮用事件委托：列表是每次回读后重画的，逐个绑会越绑越多，
     * 而且新渲染出来的行压根绑不上（这是列表类 UI 最容易踩的坑）。
     */
    for (const sel of ['#devUserList', '#devGroupList']) {
        $(sel)?.addEventListener('click', (e) => {
            const btn = e.target.closest('[data-scope-remove]');
            if (!btn)
                return;
            const kind = btn.dataset.scopeRemove;
            const id = btn.dataset.id || '';
            if (!id)
                return;
            devScopeChange(kind, 2, [id], kind === 'users' ? '测试用户' : '白名单群');
        });
    }
    /* ---------------- 开发页的状态自检（每 4 秒） ----------------
     *
     * 为什么需要：自动续期、扫码成功都发生在**后端**，而页面原来只在
     * 「点了扫码」或「点了保存」时才去读状态。于是出现过「日志说票已到手、
     * 页面还停在『登录已过期』」——用户只能靠手动刷新页面才发现其实好了。
     *
     * 这条轮询只打本地 `/api/dev/status`（不联网、不碰平台），代价可以忽略。
     * 只在开发页可见时才跑，切到别的页签就完全停手。
     */
    let lastLoggedIn = null;
    let lastAutoAt = 0;
    /** 上一次处理过的「65 秒补拉」时间戳 */
    let lastWarmAt = 0;
    const devTabVisible = () => {
        const el = $('#tab-dev');
        return Boolean(el && !el.hidden && el.classList.contains('active'));
    };
    setInterval(async () => {
        if (document.hidden || !devTabVisible())
            return;
        let st;
        try {
            st = await api('/api/dev/status');
        }
        catch {
            return; // 本地接口偶发失败，下一轮再说，别在界面上刷错误
        }
        devPaintStatus(st);
        const logged = Boolean(st?.loggedIn);
        const autoAt = Number(st?.autoRelogin?.last?.at) || 0;
        const autoOk = Boolean(st?.autoRelogin?.last?.ok) && autoAt > lastAutoAt;
        /**
         * 只在「登录态变了」或「刚续期成功」时重读机器人详情：
         * 无条件重读会把用户正在编辑的昵称/简介覆盖掉。
         */
        /**
         * 补拉完成（`warmup.at` 变了）：说明平台已经放开，立刻把数据拉回来。
         * 这条是「65 秒后自己好」的落点——用户什么都不用点。
         */
        const warmAt = Number(st?.autoRelogin?.warmup?.at) || 0;
        const warmDone = warmAt > lastWarmAt;
        if (warmDone)
            lastWarmAt = warmAt;
        if ((lastLoggedIn === false && logged) || autoOk || warmDone) {
            lastLoggedIn = logged;
            if (autoOk)
                lastAutoAt = autoAt;
            await loadDevBots();
            return;
        }
        lastLoggedIn = logged;
    }, 4000)?.unref?.();
}
/**
 * 启动：按原文 6 个 IIFE 的出现顺序调用（原 9073 / 9267 / 9765 / 10105 / 10165 / 10937）。
 *
 * init() 的第一条语句就是 await，调用后立即让出，后面的同步 init 先跑完——
 * 与原文「init 先发起、其余 IIFE 接着执行」的相对顺序一致。
 */
export function boot() {
    init();
    initNavChrome();
    initP1();
    initP2();
    initP18();
    initDev();
}
