// 自 web/app.js 拆分（原行号 10194-10194, 10199-10211, 10219-10232, 10244-10269, 10277-10303, 10316-10346, 10367-10518, 10526-10627, 10646-10652, 10660-10825, 10833-10892, 10900-10935）
// 开放平台（开发者后台）
import { state } from './state.js';
import { $, errText } from './dom.js';
import { api } from './api.js';
import { escapeHtml } from './pages-people.js';
/* ---------------- 开放平台（开发者后台） ----------------
 *
 * 和「配置」页的区别要说在前面：那边改的是**本机运行时**（AppID / 密钥 / intents），
 * 这边改的是**开放平台后台里的机器人资料与回调**。两条链的凭据完全不同：
 * 本页用的是开发者票据（账号级），机器人 token 碰不到这些字段。
 */
/** 扫码进行中的三个状态：面板据此禁用按钮、开着轮询 */
export const DEV_SCAN_ACTIVE = ['starting', 'waiting', 'verifying'];
export function devSay(text, kind = '') {
    const el = $('#devLoginMsg');
    if (!el)
        return;
    el.textContent = String(text ?? '');
    el.style.color = kind === 'error' ? 'var(--err)' : kind === 'ok' ? 'var(--ok)' : '';
}
export function devScanSay(text, kind = '') {
    const el = $('#devScanMsg');
    if (!el)
        return;
    el.textContent = String(text ?? '');
    el.style.color = kind === 'error' ? 'var(--err)' : kind === 'ok' ? 'var(--ok)' : '';
}
/**
 * 配置区的提示位。
 *
 * 不能复用 `devLoginMsg`——它在「备选：手动粘贴」折叠区里，用户保存配置时
 * 那段多半是收起来的，消息写进去等于没提示。
 */
export function devEditSay(text, kind = '') {
    const el = $('#devEditMsg');
    if (!el)
        return;
    el.textContent = String(text ?? '');
    el.style.color = kind === 'error' ? 'var(--err)' : kind === 'ok' ? 'var(--ok)' : '';
}
/** 头像那一行的提示位（上传进度 / 失败原因都写这里，别混进 devEditMsg） */
export function devAvatarSay(text, kind = '') {
    const el = $('#devAvatarMsg');
    if (!el)
        return;
    el.textContent = String(text ?? '');
    el.style.color = kind === 'error' ? 'var(--err)' : kind === 'ok' ? 'var(--ok)' : '';
}
/**
 * 把选中的图片裁成正方形并缩到 `size`，输出 **PNG**。
 *
 * 为什么是正方形：官方「修改机器人资料」里选了图之后要裁剪成正方形，
 * 我们提前裁好，省得平台上被居中切掉半个脑袋。
 * 为什么是 PNG：官方原话「建议使用 png 格式图片，以保持最佳效果」；
 * 而且 PNG 有 alpha，不会像 JPEG 那样把透明底压成黑边。
 * 为什么是 512：弹窗建议 144×144、创建页要求 240×240 以上，取 512
 * 既够清晰又远小于 2 MB 的上限。
 */
export function devShrinkImage(dataUrl, size = 512) {
    return new Promise((resolve, reject) => {
        const im = new Image();
        im.onload = () => {
            try {
                const side = Math.min(im.width || 0, im.height || 0);
                if (!side)
                    throw new Error('读不到图片尺寸');
                // 居中裁一块正方形，再缩到目标尺寸
                const sx = Math.round((im.width - side) / 2);
                const sy = Math.round((im.height - side) / 2);
                const canvas = document.createElement('canvas');
                canvas.width = size;
                canvas.height = size;
                const ctx = canvas.getContext('2d');
                ctx.fillStyle = '#fff';
                ctx.fillRect(0, 0, size, size);
                ctx.drawImage(im, sx, sy, side, side, 0, 0, size, size);
                resolve(canvas.toDataURL('image/png'));
            }
            catch (e) {
                reject(e);
            }
        };
        im.onerror = () => reject(new Error('这张图浏览器解不开'));
        im.src = dataUrl;
    });
}
/**
 * 扫码进度渲染。
 *
 * 状态机在后端（`src/dev/browser.js`），前端只照着 `scan.state` 画，
 * 不自己推——否则两边的判断迟早对不上（比如后端超时了前端还在转圈）。
 */
export function devPaintScan(scan) {
    const btn = $('#devScanBtn');
    const cancelBtn = $('#devScanCancelBtn');
    if (!btn)
        return;
    const active = DEV_SCAN_ACTIVE.includes(scan?.state);
    btn.disabled = active;
    if (cancelBtn)
        cancelBtn.hidden = !active;
    if (scan?.state === 'starting') {
        btn.textContent = '正在打开浏览器…';
        devScanSay(scan.message || '正在启动浏览器…');
        return;
    }
    if (active) {
        btn.textContent = '等待扫码…';
        devScanSay(scan.message || '等待扫码…');
        return;
    }
    btn.textContent = scan?.state === 'ok' && scan?.alive ? '重新扫码' : '扫码登录';
    if (scan?.state === 'ok')
        devScanSay(scan.message || '登录成功', 'ok');
    else if (scan?.state === 'expired')
        devScanSay(scan.message || '等待超时，请重新发起扫码', 'error');
    else if (scan?.state === 'error')
        devScanSay(scan.message || '扫码启动失败', 'error');
    else if (scan?.state === 'canceled')
        devScanSay(scan.message || '已取消', 'error');
    // idle：保留 HTML 里的默认说明，不要用空字符串盖掉
}
/**
 * 「记住登录」两个勾（扫码区、备选区）永远同进退。
 *
 * 勾选状态以**用户的选择**为准（存在 localStorage），不再拿「本机有没有
 * dev-session.json」当唯一真相——那会把两件事混成一件：磁盘上有没有票，和
 * 用户想不想记住。踩过的坑：取消勾选后票据文件被删掉，前端一看 `loggedIn`
 * 是 false 就按「未登录默认勾上」把它画回勾选，用户刚取消的选择当场被覆盖，
 * 提示却还写着「已取消」。
 *
 * `remembered` 只在**没有存过偏好**时用来做初值（比如换了个浏览器）。
 */
export const DEV_REMEMBER_KEY = 'roost.devRemember';
export function devRememberPref() {
    try {
        const v = localStorage.getItem(DEV_REMEMBER_KEY);
        return v === null ? null : v === '1';
    }
    catch {
        return null; // 隐私模式下 localStorage 会抛，按「没存过」处理
    }
}
export function devSetRememberPref(on) {
    try {
        localStorage.setItem(DEV_REMEMBER_KEY, on ? '1' : '0');
    }
    catch { /* 存不了就只在这次页面里有效，不影响功能 */ }
}
export function devPaintRemember(on) {
    for (const sel of ['#devScanRemember', '#devRemember']) {
        const box = $(sel);
        if (box)
            box.checked = Boolean(on);
    }
}
/** 「记住登录」那一行的提示位 */
export function devRememberSay(text, kind = '') {
    const el = $('#devRememberMsg');
    if (!el)
        return;
    el.textContent = String(text ?? '');
    el.style.color = kind === 'error' ? 'var(--err)' : kind === 'ok' ? 'var(--ok)' : '';
}
/**
 * 自动续期的状态行。
 *
 * 这条存在的唯一理由：续期会**真的弹一个浏览器窗口**。不说清楚，
 * 用户看到窗口自己冒出来只会以为出问题了。
 *
 * `loggedIn` 一起传进来：**没登录过就不谈换票**。续期的前提是「本机留着
 * 长期登录态」，前提不成立时它本来就不该跑，面板也不该在上面写换票的事。
 *
 * `updatedAt` 是当前票据的到手时间：**比失败还新的票 = 那条失败已经翻篇了**。
 * 后端在你登录成功时也会清掉这条记录，这里再兜一刀是为了老版本后端 / 老页面
 * 混跑时不把一句过期的结论一直挂在「已登录」下面。
 */
/**
 * 自动换票的浏览器模式回显。
 *
 * 后端给的是生效模式（环境变量可能覆盖面板设置），这里如实显示：
 * 被覆盖时把下拉框锁住并说明，免得用户改了半天发现「没生效」还以为坏了。
 */
export function devPaintBrowserMode(a) {
    const sel = $('#devBrowserMode');
    const msg = $('#devBrowserModeMsg');
    if (!sel || !a)
        return;
    const mode = ['headless', 'window', 'off'].includes(a.mode) ? a.mode : 'headless';
    sel.value = mode;
    if (a.envOverride) {
        sel.disabled = true;
        if (msg) {
            msg.textContent = `环境变量已指定为「${mode === 'off' ? '完全关闭' : mode === 'window' ? '有头窗口' : '后台无窗'}」，面板设置暂不生效（去掉环境变量后自动恢复）。`;
            msg.style.color = 'var(--warn, #b58900)';
        }
    }
    else {
        sel.disabled = false;
        if (msg) {
            msg.textContent = mode === 'off'
                ? '已关闭：票据过期时不会启动浏览器，面板会如实提示要手动重登。手动扫码不受影响。'
                : mode === 'window'
                    ? '有头模式：换票时会弹出可见窗口，适合排障（正常用建议后台无窗）。'
                    : '后台模式：票据过期时无窗换票，拿到就关，不打扰桌面。';
            msg.style.color = '';
        }
    }
}
export function devPaintAuto(a, loggedIn = true, updatedAt = 0) {
    const el = $('#devAutoMsg');
    if (!el)
        return;
    /** 「什么事都没发生」时的那句话，下面好几个分支要回到它；按浏览器模式换文案 */
    const idleText = a?.mode === 'window'
        ? '票据过期时会弹出可见浏览器窗口换新票（有头模式，排障用），拿到就关。'
        : '票据过期时会在后台自动换新票（无头浏览器，不弹窗），拿到后自动关闭。';
    el.style.color = '';
    if (a?.enabled === false) {
        el.textContent = '自动换票已关闭：票据过期后不会启动浏览器，需要手动扫码或粘 Cookie。';
        return;
    }
    const last = a?.last;
    if (!loggedIn) {
        el.textContent = '还没登录：登录成功之后才会自动续期，现在不用管换票。';
        return;
    }
    if (last?.reason === 'running') {
        el.textContent = '票据过期了，正在后台换新票（不弹窗，拿到就关）…';
        return;
    }
    /**
     * 「让路」不是「失败」：人正在扫码，续期这一轮本来就不该插手（两边抢同一个
     * profile，窗口会互相关掉）。以前这里按失败画成红字 + 「5 分钟内不会再尝试」，
     * 于是刚点完扫码就看到「自动换票没成功」——纯粹自己吓自己。
     *
     * 扫码收尾后这条就过期了（人已经登上了），直接回到默认说明，不留旧结论。
     * `no-login`（本机没有 profile，换不了票）要留着说，那是需要人动手的。
     */
    if (last?.skipped) {
        if (last.reason === 'scan-busy' && a?.scanBusy === false) {
            el.textContent = idleText;
            return;
        }
        const t0 = new Date(last.at).toLocaleTimeString('zh-CN');
        el.textContent = `${t0} ${last.message || '正在扫码登录，自动换票先让路（扫完就有新票）'}。`;
        return;
    }
    /**
     * 换票成功但平台还没放开——这条必须写清楚「不用重新扫码」。
     * 否则用户看到「平台还在忙」还是会去点扫码，一扫又把窗口和限频拖回来。
     */
    if (a?.warmupPending) {
        el.textContent = '票据已换新（不用重新扫码），等平台放开后自动补一次，大约 65 秒。';
        return;
    }
    if (a?.warmup?.ok === true && a?.warmup?.at) {
        const t2 = new Date(a.warmup.at).toLocaleTimeString('zh-CN');
        el.textContent = `${t2} 平台已放开，补拉成功${a.warmup.botCount == null ? '' : `（${a.warmup.botCount} 只机器人）`}。`;
        return;
    }
    if (!last?.at) {
        el.textContent = idleText;
        return;
    }
    /**
     * 失败结论过期了：**手里这张票比那次失败还新**。
     *
     * 典型场面：扫码过程中自动换票被钩起来、跑满 25 秒只拿到半份票，留一条红字；
     * 几秒后人真的扫上了，票也换了一份，面板上却还挂着「自动换票没成功……3 分钟内
     * 不会再尝试」。人看到的是「已登录」和「登录失败」同时存在，只能反复点扫码。
     * 票已经换了，这条结论就不成立了，回到默认说明。
     */
    if (!last.ok && updatedAt && Number(last.at) < Number(updatedAt)) {
        el.textContent = idleText;
        return;
    }
    const t = new Date(last.at).toLocaleTimeString('zh-CN');
    if (last.ok) {
        el.textContent = `${t} 票据过期，已自动换新${last.message ? `（${last.message}）` : ''}。`;
    }
    else {
        el.style.color = 'var(--err)';
        const cool = Number(a?.retryInMs) > 0 ? `（${Math.ceil(a.retryInMs / 60_000)} 分钟内不会再自动尝试）` : '';
        el.textContent = `${t} 自动换票没成功：${last.message || last.reason}。点「扫码登录」手动补一次${cool}。`;
    }
}
export function devPaintStatus(st) {
    const el = $('#devLoginState');
    if (!el)
        return;
    devPaintScan(st?.scan);
    devPaintBrowserMode(st?.autoRelogin);
    devPaintAuto(st?.autoRelogin, Boolean(st?.loggedIn), Number(st?.updatedAt) || 0);
    /**
     * 勾选状态：**用户选过就按用户的**（localStorage），没选过才看磁盘。
     *
     * 这里绝不能按登录态去覆盖：取消勾选后 `loggedIn` 可能同时变 false（比如
     * 用户先退出登录再取消），覆盖回去就会「点了取消还是勾着」。
     */
    state.DEV_LOGGED_IN = Boolean(st?.loggedIn);
    const pref = devRememberPref();
    if (pref !== null) {
        devPaintRemember(pref);
    }
    else if (st?.loggedIn && typeof st?.remembered === 'boolean') {
        devPaintRemember(st.remembered);
    }
    else {
        // 第一次来、又没登录：默认勾上（这是「默认记住登录」的落点）
        devPaintRemember(true);
    }
    if (!st?.loggedIn) {
        el.textContent = '未登录：点「扫码登录」，或展开下面的备选区手动粘贴。';
        $('#devBotsBox').hidden = true;
        $('#devEditBox').hidden = true;
        return;
    }
    const when = st.updatedAt ? new Date(st.updatedAt).toLocaleString('zh-CN') : '未知';
    /**
     * 通道状态露出来是为了排查：默认请求走框架自己发，只有显式开了
     * `ROOST_DEV_PAGE_TRANSPORT=1` 才借扫码窗口的页面上下文。
     */
    const channel = st.scan?.alive ? ' · 扫码窗口已开（可直接看机器人页）' : ' · 扫码窗口已关，接口不受影响';
    /**
     * 限频冷却得说出来。平台回 `10000` 之后我们主动停手 60 秒，
     * 面板上如果只写「已登录」，用户点任何按钮都失败却不知道为什么。
     */
    const cool = Number(st.cooldownMs) > 0 ? ` · 平台限频，约 ${Math.ceil(st.cooldownMs / 1000)} 秒后自动恢复` : '';
    el.textContent = `已登录 · 票据更新于 ${when}${st.remembered ? ' · 已记住' : ' · 仅本次进程'}${channel}${cool}`;
}
export function devStopScanWatch() {
    if (state.devScanTimer) {
        clearTimeout(state.devScanTimer);
        state.devScanTimer = null;
    }
}
/**
 * 轮询扫码状态。
 *
 * 用 setTimeout 串行而不是 setInterval：每次请求回来再排下一次，
 * 后端慢的时候不会堆一堆并发请求上去。
 */
export async function devScanWatch() {
    devStopScanWatch();
    let st;
    try {
        st = await api('/api/dev/login/scan');
    }
    catch (e) {
        devScanSay('查询扫码状态失败：' + errText(e), 'error');
        return;
    }
    devPaintStatus(st);
    /**
     * 自动续期成功了就把列表重读一遍：换票意味着可能换了账号，
     * 不刷新的话面板还挂着上一个人的机器人。
     */
    const autoAt = Number(st?.autoRelogin?.last?.at) || 0;
    if (autoAt > state.DEV_AUTO_AT && st?.autoRelogin?.last?.ok) {
        state.DEV_AUTO_AT = autoAt;
        await loadDevBots();
        return;
    }
    if (DEV_SCAN_ACTIVE.includes(st?.scan?.state)) {
        state.devScanTimer = setTimeout(devScanWatch, 1200);
        return;
    }
    if (st?.scan?.state === 'ok')
        await loadDevBots();
}
export async function loadDev() {
    let st;
    try {
        st = await api('/api/dev/status');
    }
    catch (e) {
        devScanSay('读取登录状态失败：' + errText(e), 'error');
        return;
    }
    // 没登录也要先把「本机是哪只鸟」画出来：扫码前用户得先确认改的是谁
    if (st?.bound) {
        state.DEV_BOUND = st.bound;
        paintDevBound();
    }
    devPaintStatus(st);
    /**
     * 老状态自愈：**用户明确取消过「记住」，但机器上还留着票据 / 扫码 profile**。
     *
     * 以前取消只删票据文件，扫码用的浏览器 profile 还在，于是后台续期照样能自动
     * 登录——用户看到「我明明没让它记住，怎么每次打开还在登录」。后端已经改成
     * 取消时连 profile 一起清，但**修复之前**取消过的人不会自己变干净，所以这里
     * 按用户的选择补一刀（幂等，且只在偏好明确为 false 时做）。
     */
    if (devRememberPref() === false && (st?.remembered === true || st?.profile === true)) {
        try {
            const out = await api('/api/dev/remember', {
                method: 'POST',
                body: JSON.stringify({ remember: false }),
            });
            if (typeof out?.remembered === 'boolean')
                devPaintRemember(out.remembered);
            devPaintStatus(out);
            /**
             * 后端顺带作废了那张已过期的票（`droppedExpired`）时要把话说全：
             * 用户以为只是「不保存」，实际内存里那份也用不了了，得重新扫码。
             */
            devScanSay(out?.droppedExpired
                ? '已按你的选择清掉本机登录记录，那张已过期的票也一并作废（后台不会再自动登录）'
                : '已按你的选择清掉本机登录记录（后台不会再自动登录）', 'ok');
            /** 用清理后的真实状态继续往下走，否则后面还会拿着旧状态去拉机器人列表（bound 保留） */
            st = { ...st, ...out };
        }
        catch {
            /* 后台清理失败不影响当前会话 */
        }
    }
    // 回显手填的浏览器路径，用户不用记得自己上次填了什么
    const bp = $('#devBrowserPath');
    if (bp && document.activeElement !== bp)
        bp.value = String(st?.browserPath || '');
    if (DEV_SCAN_ACTIVE.includes(st?.scan?.state))
        devScanWatch();
    if (!st?.loggedIn)
        return;
    await loadDevBots();
}
/** 「当前机器人」这一块的提示位（登错号、账号里没这只，都写这里） */
export function devBoundSay(text, kind = '') {
    const el = $('#devBoundMsg');
    if (!el)
        return;
    el.textContent = String(text ?? '');
    el.style.color = kind === 'error' ? 'var(--err)' : kind === 'ok' ? 'var(--ok)' : '';
}
/** 把「本机这只鸟」画出来：扫码前就要能看到改的是谁，不能等登录完才显示 */
export function paintDevBound() {
    const name = state.DEV_BOUND?.name || '';
    const appid = state.DEV_BOUND?.appid || '';
    const inline = $('#devBoundInline');
    if (inline)
        inline.textContent = appid ? `${name}，AppID ${appid}` : `${name || '当前机器人'}（还没填 AppID）`;
    const n = $('#devBoundName');
    if (n)
        n.textContent = name || '没找到当前机器人';
    const a = $('#devBoundAppid');
    if (a)
        a.textContent = appid ? `AppID ${appid} · 这个页面只会改它` : '本机配置里没有 AppID';
}
export function scheduleDevWake(ms) {
    if (state.devWakeTimer)
        clearTimeout(state.devWakeTimer);
    state.devWakeTimer = setTimeout(() => {
        state.devWakeTimer = null;
        loadDevBots();
    }, Math.max(1000, Number(ms) || 66_000));
}
/**
 * 账号下多只机器人时，给一个「改哪一只」的下拉。
 *
 * 只有一只（或者平台没回清单）就整行隐藏——多一个只有单个选项的下拉，
 * 只会让人以为还有别的地方可选。
 */
export function paintDevBotPick(st) {
    const row = $('#devBotPickRow');
    const sel = $('#devBotPick');
    const list = Array.isArray(st?.bots) ? st.bots.filter((b) => b?.appid) : [];
    if (!row || !sel)
        return;
    if (list.length < 2) {
        row.hidden = true;
        return;
    }
    row.hidden = false;
    sel.innerHTML = list
        .map((b) => `<option value="${escapeHtml(b.appid)}">${escapeHtml(b.name || '未命名')}（${escapeHtml(b.appid)}）</option>`)
        .join('');
    sel.value = state.DEV_CURRENT || list[0].appid;
}
$('#devBotPick')?.addEventListener('change', async (e) => {
    const appid = String(e.target.value || '');
    if (!appid || appid === state.DEV_CURRENT)
        return;
    /**
     * 只切「面板在看哪一只」，不动本机配置里绑的那只。
     * 后面所有操作（改配置、改沙箱名单）都读 `DEV_CURRENT`，所以切完直接重拉一遍即可。
     */
    state.DEV_CURRENT = appid;
    await loadDevBot(appid);
    await loadDevScope(appid);
});
export async function loadDevBots() {
    let st;
    try {
        st = await api('/api/dev/session?verify=1');
    }
    catch (e) {
        devEditSay('检查登录状态失败：' + errText(e), 'error');
        return;
    }
    state.DEV_BOUND = st?.bound || state.DEV_BOUND;
    paintDevBound();
    $('#devBotsBox').hidden = false;
    $('#devBotCount').textContent = st?.botCount == null ? '' : `账号下共 ${st.botCount} 只`;
    paintDevBotPick(st);
    if (st?.state === 'ready') {
        if (state.devWakeTimer) {
            clearTimeout(state.devWakeTimer);
            state.devWakeTimer = null;
        }
        state.devWakeCount = 0;
        devBoundSay(st.message || '可以改。', 'ok');
        state.DEV_CURRENT = String(st.bot?.appid || state.DEV_BOUND?.appid || '');
        await loadDevBot(state.DEV_CURRENT);
        return;
    }
    /**
     * 「票已经换好、平台还没放开」——**不是失败**，是等一会。
     *
     * 换票成功之后不再连打（连打只会把平台恢复时间往后推），后端已经排了一次
     * 65 秒后的补拉。这里只做两件事：把话说清楚（不用重新扫码），并照着同一个
     * 时间自己醒来刷新一次。
     */
    if (st?.state === 'renewed-wait') {
        $('#devEditBox').hidden = true;
        $('#devScopeBox').hidden = true;
        state.DEV_SCOPE = { users: [], groups: [], limits: {} };
        state.DEV_BOT = null;
        const wait = Math.ceil(Number(st?.retryAfterMs || 65_000) / 1000);
        /**
         * 自动刷新最多 3 次。平台真长时间不放开的（极少见）如果一直排下去，就变成
         * 每 66 秒打一次接口的循环，反而更难恢复。到次数就把动作交给用户。
         */
        if (state.devWakeCount >= 3) {
            devBoundSay('票据已换新，但平台一直没放开。过一会再来看，或点「扫码登录」重新登一次。', 'error');
            devEditSay('');
            return;
        }
        state.devWakeCount += 1;
        devBoundSay(`票据已换新（不用重新扫码），平台还没放开；约 ${wait} 秒后自动刷新（第 ${state.devWakeCount} 次）。`, '');
        devEditSay('');
        scheduleDevWake(wait * 1000 + 1500);
        return;
    }
    /**
     * 每种「不能改」都写清为什么 + 下一步。`hint` 是后端码表给的，
     * 前端不重复维护一份文案（改口径只改一处）。
     */
    $('#devEditBox').hidden = true;
    // 白名单同样收起来：账号里没这只鸟的时候，列出名单只会让人以为「能改」
    $('#devScopeBox').hidden = true;
    state.DEV_SCOPE = { users: [], groups: [], limits: {} };
    state.DEV_BOT = null;
    const tail = st?.hint ? ` ${st.hint}` : '';
    const text = `${st?.message || '现在不能改'}。${tail}`;
    devBoundSay(text, 'error');
    devEditSay('');
}
export async function loadDevBot(appid) {
    if (!appid)
        return;
    let bot;
    try {
        ({ bot } = await api('/api/dev/bot?appid=' + encodeURIComponent(appid)));
    }
    catch (e) {
        devEditSay('读机器人配置失败：' + errText(e), 'error');
        return;
    }
    state.DEV_BOT = bot;
    $('#devEditBox').hidden = false;
    $('#devEditHint').textContent = `appid ${bot.appid}`;
    /**
     * 顺手把扫码窗口切到这个机器人的设置页。
     *
     * 管理端是「列表 → 点进详情」两层，只停在列表上时用户还得自己找一遍；
     * 面板选了谁，窗口就跟到谁，两边不至于看串。失败无所谓——窗口不在
     * （例如走的是粘贴 Cookie）就只是个 `opened:false`。
     */
    api('/api/dev/focus', { method: 'POST', body: JSON.stringify({ appid: bot.appid }) }).catch(() => { });
    $('#devName').value = bot.base?.name ?? '';
    $('#devDesc').value = bot.base?.desc ?? '';
    $('#devWebhook').value = bot.connect?.webhookUrl ?? '';
    $('#devIps').value = (bot.ipWhitelist ?? []).join('\n');
    /**
     * 头像：预览当前那张，并把「待选的」清掉。
     *
     * 清 `DEV_AVATAR_DATA` 很重要——不清的话，用户换完头像再点一次「保存头像」，
     * 会拿上一张已经用过的图再传一次，白耗一次平台的修改次数。
     */
    state.DEV_AVATAR_DATA = '';
    const avSrc = $('#devAvatarSrc');
    if (avSrc)
        avSrc.value = '';
    const avImg = $('#devAvatarImg');
    const avSrcRaw = String(bot.base?.avatar || '').trim();
    /**
     * 只有真·图片地址才塞进 `src`。
     *
     * 平台回的 `bot_avatar` 绝大多数时候是图床 URL，但也见过只给一个
     * `avatar_id` 的情况——那种塞进 `src` 只会得到 `http://host/<id>` 这种
     * 必然 404 的地址，界面留一个裂图标，比明说「预览不了」更糟。
     */
    const viewable = /^(https?:|data:|blob:)/i.test(avSrcRaw);
    if (avImg) {
        if (viewable) {
            avImg.src = avSrcRaw;
            avImg.dataset.empty = '0';
            avImg.title = avSrcRaw;
        }
        else {
            avImg.removeAttribute('src');
            avImg.dataset.empty = '1';
            avImg.title = avSrcRaw ? `avatar_id ${avSrcRaw}` : '平台侧还没有头像';
        }
    }
    if (!avSrcRaw)
        devAvatarSay('平台侧还没有头像');
    else if (!viewable)
        devAvatarSay(`平台只回了 avatar_id（${avSrcRaw}），不是图片地址，这里预览不了；换过一张图就会显示`, '');
    else
        devAvatarSay('');
    $('#devBotMeta').textContent = [
        bot.developer?.adminName ? `管理员 ${bot.developer.adminName}` : '',
        bot.connect?.mode === 3 ? '当前 WebSocket' : bot.connect?.mode ? '当前 Webhook' : '',
        bot.base?.modifyRemain != null ? `资料可改 ${bot.base.modifyRemain} 次` : '',
    ].filter(Boolean).join(' · ');
    devEditSay('');
    // 白名单和资料是两个接口，串行拉：这一只的资料先画出来，名单晚一点不影响
    await loadDevScope(bot.appid);
}
export function devScopeSay(text, kind = '') {
    const el = $('#devScopeMsg');
    if (!el)
        return;
    el.textContent = String(text ?? '');
    el.style.color = kind === 'error' ? 'var(--err)' : kind === 'ok' ? 'var(--ok)' : '';
}
/**
 * 白名单两块的渲染。
 *
 * 「不在群内」单独标出来，是因为它不是失败：官方允许先把群号加进白名单，
 * 机器人再被拉进群。不标的话用户会以为加错了，反复删了再加。
 */
export function devPaintScope() {
    const box = $('#devScopeBox');
    if (!box)
        return;
    const users = Array.isArray(state.DEV_SCOPE.users) ? state.DEV_SCOPE.users : [];
    const groups = Array.isArray(state.DEV_SCOPE.groups) ? state.DEV_SCOPE.groups : [];
    const maxGroups = Number(state.DEV_SCOPE.limits?.groups) || 20;
    const uList = $('#devUserList');
    if (uList) {
        uList.innerHTML = users.length
            ? users.map((u) => `
        <div class="dev-scope-item">
          <div class="dev-scope-item-main">
            <span class="dev-scope-item-name">${escapeHtml(u.name || '（平台没给昵称）')}</span>
            <span class="dev-scope-item-id">${escapeHtml(u.uin)}</span>
          </div>
          <button type="button" class="btn small" data-scope-remove="users" data-id="${escapeHtml(u.uin)}">移除</button>
        </div>`).join('')
            : '<div class="dev-scope-empty">还没有测试用户。发布前只有名单里的人能私聊调试。</div>';
    }
    const gList = $('#devGroupList');
    if (gList) {
        gList.innerHTML = groups.length
            ? groups.map((g) => `
        <div class="dev-scope-item">
          <div class="dev-scope-item-main">
            <span class="dev-scope-item-name" title="${escapeHtml(g.name || g.groupId)}">${escapeHtml(g.name || '未知群名')}</span>
            <span class="dev-scope-item-id">${escapeHtml(g.groupId)}</span>
            ${g.inGroup === false ? '<span class="dev-scope-item-warn">机器人不在这个群</span>' : ''}
          </div>
          <button type="button" class="btn small" data-scope-remove="groups" data-id="${escapeHtml(g.groupId)}">移除</button>
        </div>`).join('')
            : '<div class="dev-scope-empty">还没有白名单群。</div>';
    }
    $('#devUserCount').textContent = `${users.length} 个`;
    $('#devGroupCount').textContent = `${groups.length} / ${maxGroups}`;
    $('#devScopeHint').textContent = `appid ${state.DEV_SCOPE.appid || state.DEV_CURRENT || ''}`;
}
export async function loadDevScope(appid) {
    const id = String(appid || '').trim();
    if (!id)
        return;
    const box = $('#devScopeBox');
    try {
        const out = await api('/api/dev/scope?appid=' + encodeURIComponent(id));
        state.DEV_SCOPE = { users: out.users || [], groups: out.groups || [], limits: out.limits || {}, appid: out.appid || id };
        if (box)
            box.hidden = false;
        devScopeSay('');
        devPaintScope();
    }
    catch (e) {
        // 读不到名单不影响改资料，所以不隐藏整页，只在这里说清楚
        state.DEV_SCOPE = { users: [], groups: [], limits: {}, appid: id };
        if (box)
            box.hidden = false;
        devPaintScope();
        devScopeSay('读白名单失败：' + errText(e), 'error');
    }
}
/**
 * 加 / 删一条。
 *
 * 不弹二次确认：删的是「名单里一个人/一个群」，不是删机器人。平台那边
 * 加回来也只是填一次号码，代价远小于每次都被 confirm 打断。
 */
export async function devScopeChange(kind, action, ids, label) {
    if (!state.DEV_CURRENT)
        return;
    const who = state.DEV_BOT?.base?.name || state.DEV_CURRENT;
    devScopeSay(action === 1 ? `正在添加${label}…` : `正在移除${label} ${ids.join('、')}…`);
    try {
        await api('/api/dev/scope', {
            method: 'POST',
            body: JSON.stringify({ appid: state.DEV_CURRENT, kind, action, ids }),
        });
        // 回读平台侧真实状态，不用本地数组「猜」成功
        await loadDevScope(state.DEV_CURRENT);
        devScopeSay(`${action === 1 ? '已添加' : '已移除'}：${ids.join('、')}（${who}）`, 'ok');
        return true;
    }
    catch (e) {
        devScopeSay(`${action === 1 ? '添加' : '移除'}失败：` + errText(e), 'error');
        return false;
    }
}
export async function devSave(patch, what) {
    if (!state.DEV_CURRENT)
        return;
    // 报「改哪只」时带上名字：账号下好几只时，只说 appid 用户对不上号
    const who = state.DEV_BOT?.base?.name || state.DEV_CURRENT;
    if (!window.confirm(`确认修改「${who}」（AppID ${state.DEV_CURRENT}）的${what}？`))
        return;
    try {
        const out = await api('/api/dev/bot', {
            method: 'POST',
            body: JSON.stringify({ appid: state.DEV_CURRENT, patch }),
        });
        // 先回读再报成功：loadDevBot 会清空提示位，顺序反了用户就看不到「已保存」
        await loadDevBot(state.DEV_CURRENT);
        devEditSay(`已保存：${(out.parts || []).join(' / ')}`, 'ok');
    }
    catch (e) {
        devEditSay('保存失败：' + errText(e), 'error');
    }
}
