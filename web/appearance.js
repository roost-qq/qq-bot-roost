// 自 web/app.js 拆分（原行号 727-729, 741-751, 762-778, 787-801, 809-815, 823-825, 834-910, 935-950, 959-1055, 1065-1109, 1117-1161, 1173-1253, 1259-1272, 1280-1535）
// 主题与外观、插件页 ↔ 面板桥、背景图、落地页、外观页
import { state } from './state.js';
import { $, $$ } from './dom.js';
import { activateTab } from './nav.js';
import { pluginPageUrl } from './pages-plugins.js';
import { escapeHtml } from './pages-people.js';
/* ---------------- 主题与外观 ---------------- */
/**
 * 三个 localStorage 键的分工（改这段之前先看一眼，顺序很容易搞反）：
 *
 *   qqbot_appearance  新结构，唯一真相：{ mode, preset, base, seed, ink, bg }
 *   qqbot_theme       老键，只存 light / dark —— 降级回旧版本时还认得明暗
 *   qqbot_palette     老键，只存 a/b/c/d —— 降级时至少认得四套底色
 *
 * 后两个**只写不读**；只有在没有新键时（从旧版本升上来的用户）才拿来迁移。
 */
export const THEME_KEY = 'qqbot_theme';
export const PALETTE_KEY = 'qqbot_palette';
export const APPEARANCE_KEY = 'qqbot_appearance';
/**
 * 五组底色。id 沿用 a/b/c/d/w：CSS 里本来就写着这五块。
 *
 * 现在**没有单独入口**了（「外观」页的底色那一行已撤）：底色由预设隐含，
 * 换底色 = 换预设。这张表留着是为了校验存下来的 base 是否合法，
 * 以及给自定义配色提供 ink 的候选色。
 *
 * **只在浅色下生效**——黑夜是固定黑白，不跟配色走（见 style.css 的
 * [data-theme="dark"]）。
 */
export const BASES = [
    { id: 'a', name: '暖褐', light: '#f8f5f1', dark: '#0a0a0a' },
    { id: 'b', name: '冷蓝', light: '#f2f5fb', dark: '#0a0a0a' },
    { id: 'c', name: '青绿', light: '#f2efea', dark: '#0a0a0a' },
    { id: 'd', name: '紫调', light: '#f5f2fb', dark: '#0a0a0a' },
    // 默认：纯白底 + 蓝主色，不染色（黑夜不用它，黑夜是固定黑白）
    { id: 'w', name: '默认', light: '#ffffff', dark: '#0a0a0a' },
];
/** 浅色下按钮深字的候选：取该底色暗侧的面板色，跟着底色走才不脏 */
export const BASE_INK = { a: '#1f1813', b: '#222a3b', c: '#182c2c', d: '#322e45', w: '#26262b' };
/**
 * 十套配色（**只在浅色下可用**）。
 *
 * 前四套 `native: true` 不参与派生：它们的 `--primary-*` 是 CSS 里手挑的，
 * 走原路径才能保证像素级零回归。后四套的 seed 会派生出 hover/fill/soft/border，
 * 取自主流暗色项目的原生强调色（Catppuccin red / Tokyo Night yellow /
 * One Dark green / Catppuccin pink），落在 8 个高星配色项目实测的
 * L 0.70–0.85 / C 0.08–0.14 区间内。
 */
export const PRESETS = [
    { id: 'a', name: '琥珀', base: 'a', seed: '#af5504', native: true },
    { id: 'rose', name: '玫红', base: 'a', seed: '#b02a48' },
    { id: 'b', name: '靛蓝', base: 'b', seed: '#3b55d9', native: true },
    /**
     * 浅蓝：满大街按钮的那个蓝（Element UI 主色 #409EFF）。
     * 它比靛蓝亮一档、色相偏青，走派生配色——底色也会跟着变成极浅的蓝。
     * 按钮文字由 inkFor 自动选：白字在这个亮度上只有 2.6:1，会落到深色字上。
     */
    { id: 'sky', name: '浅蓝', base: 'b', seed: '#409eff' },
    { id: 'gold', name: '姜黄', base: 'b', seed: '#8a6400' },
    { id: 'c', name: '青', base: 'c', seed: '#2e6e76', native: true },
    { id: 'green', name: '松绿', base: 'c', seed: '#3f7d20' },
    { id: 'd', name: '紫罗兰', base: 'd', seed: '#5a48cf', native: true },
    { id: 'pink', name: '品红', base: 'd', seed: '#a03a72' },
    { id: 'default', name: '默认', base: 'w', seed: '#2563eb', native: true },
];
/* --- 色彩小工具：只用来选黑/白，不做派生（派生交给 CSS） --- */
export function hexToRgb(hex) {
    const s = String(hex || '').replace('#', '');
    return [0, 2, 4].map((i) => parseInt(s.slice(i, i + 2), 16) / 255);
}
export function relLuminance(hex) {
    const [r, g, b] = hexToRgb(hex)
        .map((c) => (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4));
    return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}
export function contrastRatio(a, b) {
    const [x, y] = [relLuminance(a), relLuminance(b)].sort((m, n) => n - m);
    return (x + 0.05) / (y + 0.05);
}
/**
 * 浅色下主色按钮上的字用白还是用该底色的深色。
 *
 * 深色主题不用这套：那边按钮固定白底黑字（--primary-ink 写死在 CSS 里）。
 * 浅黄 seed 上白字只有 1.44:1，必须翻深色——所以比两个候选的对比度，谁高用谁。
 */
export function inkFor(seed, base) {
    const dark = BASE_INK[base] || BASE_INK.a;
    return contrastRatio(seed, '#ffffff') >= contrastRatio(seed, dark) ? '#ffffff' : dark;
}
export const HEX_RE = /^#[0-9a-f]{6}$/i;
export const isHex = (v) => HEX_RE.test(String(v || ''));
/**
 * 这个浏览器会不会算相对色（`oklch(from …)`）。
 *
 * 不会的话，CSS 里那块派生被 @supports 挡住了，**自定义主色不会生效**——
 * 页面必须说清楚，否则用户拖半天取色器以为坏了。内置四套不受影响。
 */
export const CAN_DERIVE = (() => {
    try {
        return CSS.supports('color', 'oklch(from red l c h)');
    }
    catch {
        return false;
    }
})();
/**
 * 把任意输入（localStorage / 导入的 JSON / 页面上的临时改动）收敛成合法结构。
 *
 * 兼容旧版存下来的 `seed: {light, dark}`：深色现在不参与渲染，取 light 就够。
 * seed 或 base 一旦和预设本身不一致，就把 preset 降级成 `custom`，免得
 * 用户改了主色、预设名却还写着「琥珀」。
 */
export function normalizeAppearance(input) {
    const src = input && typeof input === 'object' ? input : {};
    const byId = PRESETS.find((p) => p.id === src.preset) || null;
    const base = BASES.some((b) => b.id === src.base) ? src.base : (byId?.base || 'a');
    const fallback = byId || PRESETS[0];
    const rawSeed = typeof src.seed === 'string' ? src.seed : src.seed?.light;
    const seed = isHex(rawSeed) ? rawSeed : fallback.seed;
    let preset = byId ? byId.id : 'custom';
    if (byId && (byId.base !== base || byId.seed !== seed))
        preset = 'custom';
    /**
     * custom = **用户自己挑的那个色**，与 seed（当前生效色）分开存。
     *
     * 不分开的话，切一次预设就把用户的色覆盖掉了，再点「自定义」看到的
     * 是上一个预设的颜色——那就等于没记住（2026-11-19 主人反馈）。
     * 空串表示「还没自定义过」，UI 上显示成彩虹点。
     */
    const custom = isHex(src.custom) ? src.custom : (preset === 'custom' ? seed : '');
    const bg = src.bg && typeof src.bg === 'object' ? src.bg : {};
    const clamp = (v, lo, hi, dflt) => {
        const n = Number(v);
        return Number.isFinite(n) ? Math.min(hi, Math.max(lo, Math.round(n))) : dflt;
    };
    return {
        v: 1,
        mode: ['auto', 'light', 'dark'].includes(src.mode) ? src.mode : 'auto',
        preset,
        base,
        seed,
        custom,
        ink: inkFor(seed, base),
        bg: {
            on: Boolean(bg.on),
            blur: clamp(bg.blur, 0, 24, 10),
            bright: clamp(bg.bright, 40, 100, 88),
            alpha: clamp(bg.alpha, 60, 96, 78),
        },
    };
}
export function readAppearance() {
    try {
        const raw = localStorage.getItem(APPEARANCE_KEY);
        if (raw)
            return normalizeAppearance(JSON.parse(raw));
    }
    catch { /* 坏 JSON 当没有，往下走迁移 */ }
    /**
     * 迁移：旧版本只存「明暗 + 四选一」。
     * 映射成对应的内置预设，浅色画面和升级前一模一样。
     */
    let mode = 'auto';
    let base = 'a';
    try {
        const t = localStorage.getItem(THEME_KEY);
        if (t === 'light' || t === 'dark')
            mode = t;
        const p = localStorage.getItem(PALETTE_KEY);
        if (['a', 'b', 'c', 'd'].includes(p))
            base = p;
    }
    catch { }
    const preset = PRESETS.find((x) => x.id === base) || PRESETS[0];
    return normalizeAppearance({ v: 1, mode, preset: preset.id, base: preset.base, seed: preset.seed });
}
export function resolveTheme(mode = state.APPEARANCE?.mode || 'auto') {
    if (mode === 'light' || mode === 'dark')
        return mode;
    return window.matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light';
}
/** 插件页的变量由服务端按明暗注入，主题一变就得让 iframe 重新取一次 */
export function reloadPluginFrames() {
    $$('.plugin-page').forEach((f) => {
        if (!f.dataset.key || !f.getAttribute('src'))
            return;
        const url = pluginPageUrl(f.dataset.key, f.dataset.token);
        if (f.getAttribute('src') !== url)
            f.src = url;
    });
}
/* ---------------- 插件页 ↔ 面板桥 ---------------- */
/**
 * 插件页为什么需要这座桥
 * --------------------
 * 插件页跑在 `sandbox="allow-scripts allow-forms"` 的 iframe 里，有两个硬限制：
 *
 *   1. 没有 `allow-same-origin` → 它是 **opaque origin**：`localStorage` 抛
 *      SecurityError、`navigator.clipboard` 被权限策略拒绝；
 *   2. 沙箱里的 `window.open` 只有在开了 `allow-popups` 时才放行。
 *
 * 所以「复制一段文本」这件事插件页自己做不到，得让**顶层面板**代劳 ——
 * 面板有完整的 origin 和 clipboard 权限。
 *
 * 为什么只能用 `e.source` 校验
 * --------------------------
 * opaque origin 的 `e.origin` 恒为字符串 `"null"`，按 origin 判断等于没判断。
 * 唯一可靠的判据是 `e.source === 某个 iframe 的 contentWindow`：确认这条消息
 * 确实来自我们自己挂上去的插件页，而不是页面里别的 iframe 或外部窗口。
 *
 * 能力只开两个，参数都走白名单；不做「任意脚本执行」那种通用通道 ——
 * 那等于把面板的权限完全交给插件，跟去掉沙箱没区别。
 */
export const BRIDGE_WINDOW_MS = 1000;
export const BRIDGE_MAX_PER_WINDOW = 3;
/** WeakMap：iframe 被销毁后记录自然回收，不用手动清理 */
export const bridgeHits = new WeakMap();
export function bridgeAllowed(frame) {
    const now = Date.now();
    const rec = bridgeHits.get(frame) || { at: 0, n: 0 };
    if (now - rec.at > BRIDGE_WINDOW_MS) {
        rec.at = now;
        rec.n = 0;
    }
    rec.n += 1;
    bridgeHits.set(frame, rec);
    return rec.n <= BRIDGE_MAX_PER_WINDOW;
}
/**
 * 弹窗被拦时的兜底。
 *
 * `window.open` 需要「用户手势」，而 postMessage 的处理函数不算 —— 浏览器
 * 可能直接返回 null。这时不能只说一句「失败」，得给一个**可点击的真链接**：
 * 用户点它属于真实手势，一定打得开。
 */
export function openLinkFallback(url) {
    let host = $('#toastHost');
    if (!host) {
        host = document.createElement('div');
        host.id = 'toastHost';
        host.className = 'toast-host';
        host.setAttribute('aria-live', 'polite');
        document.body.appendChild(host);
    }
    const el = document.createElement('div');
    el.className = 'toast';
    const a = document.createElement('a');
    a.href = url;
    a.target = '_blank';
    a.rel = 'noopener noreferrer';
    a.textContent = '点这里打开';
    a.style.cssText = 'color:inherit;text-decoration:underline;margin-left:4px';
    el.append(document.createTextNode('浏览器拦截了新标签页，'), a);
    host.appendChild(el);
    setTimeout(() => el.remove(), 15000);
}
window.addEventListener('message', (e) => {
    const data = e.data;
    if (!data || data.__roost !== 1)
        return;
    // 只认自己挂的插件页；别的 iframe / 外部窗口发同样的消息一律丢弃
    const frame = $$('.plugin-page').find((f) => f.contentWindow === e.source);
    if (!frame)
        return;
    const reply = (ok, error = null) => {
        try {
            e.source.postMessage({ __roost: 1, id: data.id, type: 'ack', ok, ...(error ? { error } : {}) }, '*');
        }
        catch {
            // 对方已经导航走了，回执发不出去很正常
        }
    };
    if (data.type === 'open-external') {
        let url;
        try {
            url = new URL(String(data.url ?? ''));
        }
        catch {
            return reply(false, '地址不合法');
        }
        if (url.protocol !== 'http:' && url.protocol !== 'https:') {
            return reply(false, '只允许打开 http / https 地址');
        }
        if (!bridgeAllowed(frame))
            return reply(false, '操作太频繁，请稍后再试');
        // noopener：新页面拿不到 window.opener，断掉反向控制面板的可能
        let win = null;
        try {
            win = window.open(url.href, '_blank', 'noopener,noreferrer');
        }
        catch {
            win = null;
        }
        if (!win) {
            // 被弹窗拦截：给一个可点击的链接，由用户点击产生真实手势
            openLinkFallback(url.href);
            return reply(false, '弹窗被拦截，已在右下角给出可点击的链接');
        }
        return reply(true);
    }
    if (data.type === 'copy-text') {
        if (!bridgeAllowed(frame))
            return reply(false, '操作太频繁，请稍后再试');
        const text = String(data.text ?? '');
        if (!text)
            return reply(false, '没有要复制的内容');
        if (navigator.clipboard?.writeText) {
            navigator.clipboard.writeText(text).then(() => reply(true), () => reply(false, '复制失败'));
            return;
        }
        // 非安全上下文 / 老浏览器：textarea + execCommand
        try {
            const ta = document.createElement('textarea');
            ta.value = text;
            ta.style.cssText = 'position:fixed;top:-1000px;left:0;opacity:0';
            document.body.appendChild(ta);
            ta.select();
            const ok = document.execCommand('copy');
            ta.remove();
            return reply(ok, ok ? undefined : '复制失败');
        }
        catch {
            return reply(false, '复制失败');
        }
    }
    reply(false, `不支持的操作：${data.type}`);
});
/* ---------------- 背景图（IndexedDB 存原图，不进 localStorage） ---------------- */
/**
 * 为什么放 IndexedDB 而不是 localStorage：
 * 一张 1080p 的 JPEG 转成 base64 就是 2–4 MB，localStorage 上限 5 MB，
 * 而且它每次读都是同步的——`theme-boot.js` 在首屏前读一次会明显卡。
 * Blob 存 IndexedDB、渲染时 `URL.createObjectURL`，和 kun-galgame-forum 一样。
 */
export const BG_DB = 'roost-ui';
export const BG_STORE = 'kv';
export const BG_KEY = 'background';
export function bgDb() {
    return new Promise((resolve, reject) => {
        if (typeof indexedDB === 'undefined')
            return reject(new Error('这个浏览器不支持 IndexedDB'));
        const req = indexedDB.open(BG_DB, 1);
        req.onupgradeneeded = () => {
            if (!req.result.objectStoreNames.contains(BG_STORE))
                req.result.createObjectStore(BG_STORE);
        };
        req.onsuccess = () => resolve(req.result);
        req.onerror = () => reject(req.error || new Error('打不开本地图片库'));
    });
}
export async function bgGet() {
    const db = await bgDb();
    return new Promise((resolve, reject) => {
        const tx = db.transaction(BG_STORE, 'readonly');
        const req = tx.objectStore(BG_STORE).get(BG_KEY);
        req.onsuccess = () => resolve(req.result || null);
        req.onerror = () => reject(req.error);
    });
}
export async function bgPut(blob) {
    const db = await bgDb();
    return new Promise((resolve, reject) => {
        const tx = db.transaction(BG_STORE, 'readwrite');
        tx.objectStore(BG_STORE).put(blob, BG_KEY);
        tx.oncomplete = () => resolve(true);
        tx.onerror = () => reject(tx.error);
    });
}
export async function bgDel() {
    const db = await bgDb();
    return new Promise((resolve, reject) => {
        const tx = db.transaction(BG_STORE, 'readwrite');
        tx.objectStore(BG_STORE).delete(BG_KEY);
        tx.oncomplete = () => resolve(true);
        tx.onerror = () => reject(tx.error);
    });
}
/**
 * 把背景图落到 CSS 变量上。
 *
 * 亮度是真的去压整张图（`filter: brightness()`），不是盖一层黑——盖黑会把
 * 图片的对比也压平，看起来灰蒙蒙；压亮度还能保留层次。
 */
export function paintBackground() {
    const root = document.documentElement;
    const bg = state.APPEARANCE?.bg;
    if (!bg)
        return;
    root.style.setProperty('--bg-blur', `${bg.blur}px`);
    root.style.setProperty('--bg-bright', `${bg.bright}%`);
    root.style.setProperty('--surface-alpha', `${bg.alpha}%`);
    if (bg.on && state.bgObjectUrl) {
        root.style.setProperty('--bg-img', `url("${state.bgObjectUrl}")`);
        root.dataset.bg = 'image';
    }
    else {
        root.removeAttribute('data-bg');
        root.style.removeProperty('--bg-img');
    }
}
/** 启动时把图读回来（boot 只能先按 localStorage 的开关铺好半透明，这里补上图） */
export async function loadBackground() {
    if (!state.APPEARANCE?.bg?.on) {
        paintBackground();
        return;
    }
    try {
        const blob = await bgGet();
        if (!blob) {
            // 开关在、图没了（清过缓存 / 换过浏览器）：老实关掉，别让面板悬空
            state.APPEARANCE.bg.on = false;
            saveAppearance();
            paintBackground();
            reloadPluginFrames();
            return;
        }
        if (state.bgObjectUrl)
            URL.revokeObjectURL(state.bgObjectUrl);
        state.bgObjectUrl = URL.createObjectURL(blob);
    }
    catch (e) {
        appearanceSay(`背景图读取失败：${e?.message || e}`, 'error');
    }
    paintBackground();
    /**
     * 背景图是异步读回来的：此刻玻璃开关才真正确定，而 iframe 地址里的
     * glass 参数依赖 bgObjectUrl。补一次重载，否则首次打开面板时插件页
     * 停在「无玻璃」版本，直到用户下次动外观。
     */
    reloadPluginFrames();
}
/* ---------------- 落地 ---------------- */
/**
 * 落地一次外观。
 *
 * 全站只有这一个写入口：页头按钮、外观页、导入，最后都走到这里。
 *
 * 深色是固定黑白：**不加 data-appearance，也不写种子**——CSS 那边
 * 派生块被 `:not([data-theme="dark"])` 挡着，双保险。
 */
export function applyAppearance(input, { persist = true } = {}) {
    const next = normalizeAppearance(input);
    const root = document.documentElement;
    const native = Boolean(PRESETS.find((p) => p.id === next.preset)?.native);
    state.APPEARANCE = next;
    const theme = resolveTheme(next.mode);
    root.dataset.theme = theme;
    /**
     * 黑夜不写 data-palette：CSS 里浅色块虽然已经用 :not([data-theme="dark"])
     * 挡住了，这里再摘掉属性是第二道保险——属性不在，选择器根本不匹配。
     */
    if (theme === 'light')
        root.dataset.palette = next.base;
    else
        root.removeAttribute('data-palette');
    /**
     * 写上 preset：CSS 用它区分「内置预设」和「派生配色」——派生配色要把背景
     * 也按主色色相重新生成，预设则保持各自设计好的底色。
     */
    root.dataset.preset = next.preset;
    /**
     * native  = 四套内置（手挑底色，CSS 里定死）
     * derived = 其余（含自定义）：底色按主色色相现场生成，见 style.css
     */
    root.dataset.colorway = native ? 'native' : 'derived';
    if (theme === 'light' && !native) {
        root.dataset.appearance = 'custom';
        root.style.setProperty('--seed-light', next.seed);
        root.style.setProperty('--ink-light', next.ink);
    }
    else {
        root.removeAttribute('data-appearance');
        root.style.removeProperty('--seed-light');
        root.style.removeProperty('--ink-light');
    }
    // 深色下这两个变量不再参与渲染，清掉免得残留
    root.style.removeProperty('--seed-dark');
    root.style.removeProperty('--ink-dark');
    updateThemeBtn(theme);
    updatePaletteBtn();
    paintBackground();
    if (persist)
        saveAppearance();
    /**
     * 插件页地址里带的是完整外观，不只明暗：换预设、调玻璃透明度都要让
     * iframe 重新取一次样式。reloadPluginFrames 内部会比对 URL，相同就不动，
     * 所以首次初始化、重复渲染都不会白白重载。
     */
    reloadPluginFrames();
}
export function saveAppearance() {
    if (!state.APPEARANCE)
        return;
    try {
        localStorage.setItem(APPEARANCE_KEY, JSON.stringify(state.APPEARANCE));
    }
    catch { }
    /**
     * 老键同时写一份：降级回旧版本时，明暗和四套底色还在。
     * 只有「明确选了明或暗」才写 THEME_KEY：跟随系统时留空，旧版本才会继续跟着系统走。
     */
    try {
        if (state.APPEARANCE.mode === 'auto')
            localStorage.removeItem(THEME_KEY);
        else
            localStorage.setItem(THEME_KEY, document.documentElement.dataset.theme || 'light');
        localStorage.setItem(PALETTE_KEY, state.APPEARANCE.base);
    }
    catch { }
}
export function updateThemeBtn(t) {
    const btn = $('#btnTheme');
    if (btn)
        btn.title = t === 'dark' ? '切换到白天模式' : '切换到黑夜模式';
}
/** 页头按钮只报「当前是哪套」，配色细节交给外观页 */
export function updatePaletteBtn() {
    const btn = $('#btnPalette');
    if (!btn || !state.APPEARANCE)
        return;
    const dark = document.documentElement.dataset.theme === 'dark';
    const name = dark
        ? '黑白（黑夜固定）'
        : (PRESETS.find((p) => p.id === state.APPEARANCE.preset)?.name || '自定义配色');
    btn.title = `当前配色：${name}（点击打开外观设置）`;
    btn.setAttribute('aria-label', `打开外观设置，当前配色是${name}`);
}
/* ---------------- 外观页 ---------------- */
export function bgSay(text, kind = '') {
    state.bgNote = String(text ?? '');
    const el = $('#apBgMsg');
    if (!el)
        return;
    el.textContent = state.bgNote;
    el.style.color = kind === 'error' ? 'var(--err)' : kind === 'ok' ? 'var(--ok)' : '';
}
export function appearanceSay(text, kind = '') {
    const el = $('#apMsg');
    if (!el)
        return;
    el.textContent = String(text ?? '');
    el.style.color = kind === 'error' ? 'var(--err)' : kind === 'ok' ? 'var(--ok)' : '';
}
/**
 * 重画外观页。
 *
 * 这一页本身就是预览：色块、边框、按钮都用当前变量渲染，改主色时整页跟着变。
 * 深色下配色区整块禁用——不是藏掉，是让人看见「深色固定黑白」这件事。
 */
export function renderAppearance() {
    if (!state.APPEARANCE)
        return;
    const dark = document.documentElement.dataset.theme === 'dark';
    $$('#apMode [data-mode]').forEach((b) => {
        const on = b.dataset.mode === state.APPEARANCE.mode;
        b.classList.toggle('on', on);
        b.setAttribute('aria-pressed', String(on));
    });
    // 配色区在深色下整体禁用 + 说明
    const colorWrap = $('#apColors');
    if (colorWrap) {
        colorWrap.classList.toggle('ap-off', dark);
        colorWrap.querySelectorAll('button, input').forEach((el) => { el.disabled = dark; });
    }
    const darkNote = $('#apDarkNote');
    if (darkNote)
        darkNote.hidden = !dark;
    const presets = $('#apPresets');
    if (presets) {
        presets.innerHTML = PRESETS.map((p) => `
      <button type="button" class="ap-preset${p.id === state.APPEARANCE.preset ? ' on' : ''}"
              data-preset="${p.id}" aria-pressed="${p.id === state.APPEARANCE.preset}">
        <i style="background:${p.seed}"></i>${escapeHtml(p.name)}
      </button>`).join('');
        /**
         * 「自定义」常驻：不选中时显示彩虹点（= 自己挑），选中时显示当前主色。
         * 点它才弹取色器——取色器本身不再占一行，平时藏着。
         */
        const isCustom = state.APPEARANCE.preset === 'custom';
        const customDot = isHex(state.APPEARANCE.custom)
            ? ` style="background:${state.APPEARANCE.custom}"`
            : ' class="ap-rainbow"';
        presets.insertAdjacentHTML('beforeend', `
      <button type="button" class="ap-preset ap-custom${isCustom ? ' on' : ''}"
              data-preset="custom" aria-pressed="${isCustom}" title="用自己的主色">
        <i${customDot}></i>自定义
      </button>`);
    }
    const seedInput = $('#apSeed');
    if (seedInput)
        seedInput.value = state.APPEARANCE.seed;
    const hint = $('#apSeedHint');
    if (hint) {
        if (dark) {
            hint.textContent = '';
            hint.style.color = '';
        }
        else if (!CAN_DERIVE) {
            hint.textContent = '这个浏览器不支持相对色语法（Chrome / Edge 119+、Safari 16.4+），'
                + '自定义主色不会生效；内置预设不受影响。';
            hint.style.color = 'var(--warn-text)';
        }
        else {
            const ratio = contrastRatio(state.APPEARANCE.seed, state.APPEARANCE.ink);
            hint.textContent = `按钮文字对比度 ${ratio.toFixed(1)}:1`
                + (ratio >= 4.5 ? '' : '（偏低，把主色调深或调浅一点）');
            hint.style.color = ratio >= 4.5 ? '' : 'var(--warn-text)';
        }
    }
    // 背景图控件
    const sliders = [
        ['#apBgBlur', '#apBgBlurVal', state.APPEARANCE.bg.blur, 'px'],
        ['#apBgBright', '#apBgBrightVal', state.APPEARANCE.bg.bright, '%'],
        ['#apBgAlpha', '#apBgAlphaVal', state.APPEARANCE.bg.alpha, '%'],
    ];
    for (const [sel, labelSel, val, unit] of sliders) {
        const el = $(sel);
        if (el)
            el.value = String(val);
        const lb = $(labelSel);
        if (lb)
            lb.textContent = `${val}${unit}`;
    }
    const bgMsg = $('#apBgMsg');
    if (bgMsg) {
        bgMsg.textContent = state.bgNote || (state.APPEARANCE.bg.on ? '已启用（存在这台浏览器里）' : '未设置');
        if (!state.bgNote)
            bgMsg.style.color = '';
    }
    const clearBtn = $('#apBgClear');
    if (clearBtn)
        clearBtn.disabled = !state.APPEARANCE.bg.on;
}
export function initAppearance() {
    state.APPEARANCE = readAppearance();
    // 先落地再画：boot 已经写过一次属性，这里补齐行内变量并纠正坏数据
    applyAppearance(state.APPEARANCE, { persist: false });
    renderAppearance();
    loadBackground();
    $('#apMode')?.addEventListener('click', (e) => {
        const b = e.target.closest('[data-mode]');
        if (!b)
            return;
        applyAppearance({ ...state.APPEARANCE, mode: b.dataset.mode });
        renderAppearance();
    });
    $('#apPresets')?.addEventListener('click', (e) => {
        const b = e.target.closest('[data-preset]');
        if (!b)
            return;
        if (b.dataset.preset === 'custom') {
            applyAppearance({ ...state.APPEARANCE, preset: 'custom', seed: state.APPEARANCE.custom || state.APPEARANCE.seed });
            renderAppearance();
            // 必须在这次点击的调用栈里触发，否则浏览器不给开取色器
            $('#apSeed')?.click();
            return;
        }
        const p = PRESETS.find((x) => x.id === b.dataset.preset);
        if (!p)
            return;
        applyAppearance({ ...state.APPEARANCE, preset: p.id, base: p.base, seed: p.seed });
        renderAppearance();
        appearanceSay('');
    });
    $('#apSeed')?.addEventListener('input', (e) => {
        const v = e.target.value;
        if (!isHex(v))
            return;
        applyAppearance({ ...state.APPEARANCE, preset: 'custom', seed: v, custom: v });
        renderAppearance();
    });
    /* --- 背景图 --- */
    $('#apBgPick')?.addEventListener('click', () => {
        state.bgNote = ''; // 上一轮的报错别带进这次选择
        renderAppearance();
        $('#apBgFile')?.click();
    });
    $('#apBgFile')?.addEventListener('change', async (e) => {
        const file = e.target.files?.[0];
        e.target.value = ''; // 允许重复选同一张
        if (!file)
            return;
        if (!/^image\//.test(file.type)) {
            bgSay(`「${file.name}」不是图片文件`, 'error');
            renderAppearance();
            return;
        }
        if (file.size > 12 * 1024 * 1024) {
            const mb = (file.size / 1024 / 1024).toFixed(1);
            bgSay(`「${file.name}」有 ${mb} MB，超过 12 MB 上限——先压到 1080p 级别再试`, 'error');
            renderAppearance();
            return;
        }
        try {
            /**
             * 先让浏览器解一次：HEIC / 改过扩展名的假图片在这里就会失败。
             * 不校验的话，图存进去了却画不出来，表现得就和「没有反应」一样。
             */
            try {
                const bmp = await createImageBitmap(file);
                bmp.close?.();
            }
            catch {
                bgSay('这张图浏览器解不开，换 JPG / PNG / WebP 试试', 'error');
                renderAppearance();
                return;
            }
            await bgPut(file);
            if (state.bgObjectUrl)
                URL.revokeObjectURL(state.bgObjectUrl);
            state.bgObjectUrl = URL.createObjectURL(file);
            applyAppearance({ ...state.APPEARANCE, bg: { ...state.APPEARANCE.bg, on: true } });
            bgSay('已设为背景（存在这台浏览器里）', 'ok');
            renderAppearance();
        }
        catch (err) {
            bgSay(`存不进本地图片库：${err?.message || err}`, 'error');
            renderAppearance();
        }
    });
    $('#apBgClear')?.addEventListener('click', async () => {
        try {
            await bgDel();
        }
        catch { /* 已经没有了 */ }
        if (state.bgObjectUrl) {
            URL.revokeObjectURL(state.bgObjectUrl);
            state.bgObjectUrl = '';
        }
        applyAppearance({ ...state.APPEARANCE, bg: { ...state.APPEARANCE.bg, on: false } });
        bgSay('背景已清除', 'ok');
        renderAppearance();
    });
    $('#apBgBlur')?.addEventListener('input', (e) => {
        applyAppearance({ ...state.APPEARANCE, bg: { ...state.APPEARANCE.bg, blur: Number(e.target.value) } });
        renderAppearance();
    });
    $('#apBgBright')?.addEventListener('input', (e) => {
        applyAppearance({ ...state.APPEARANCE, bg: { ...state.APPEARANCE.bg, bright: Number(e.target.value) } });
        renderAppearance();
    });
    $('#apBgAlpha')?.addEventListener('input', (e) => {
        applyAppearance({ ...state.APPEARANCE, bg: { ...state.APPEARANCE.bg, alpha: Number(e.target.value) } });
        renderAppearance();
    });
    $('#apExport')?.addEventListener('click', () => {
        const el = $('#apJson');
        if (!el || !state.APPEARANCE)
            return;
        el.value = JSON.stringify(state.APPEARANCE, null, 2);
        appearanceSay('已导出到上面，可以复制走或存成文件（背景图不包含在内）', 'ok');
    });
    $('#apImport')?.addEventListener('click', () => {
        const raw = $('#apJson')?.value?.trim() || '';
        if (!raw) {
            appearanceSay('先把 JSON 粘到上面', 'error');
            return;
        }
        let cfg;
        try {
            cfg = JSON.parse(raw);
        }
        catch (e) {
            appearanceSay('不是合法 JSON：' + (e?.message || e), 'error');
            return;
        }
        if (!cfg || typeof cfg !== 'object' || (!cfg.seed && !cfg.preset)) {
            appearanceSay('这份 JSON 里没有 seed / preset，不像是外观配置', 'error');
            return;
        }
        // 导入不带背景图：图存在本地库里，导出的 JSON 里只有开关
        applyAppearance({ ...cfg, bg: { ...state.APPEARANCE.bg, on: state.APPEARANCE.bg.on } });
        renderAppearance();
        appearanceSay('已导入', 'ok');
    });
    $('#apReset')?.addEventListener('click', () => {
        applyAppearance({ v: 1, mode: 'auto', preset: 'a', base: 'a', seed: PRESETS[0].seed });
        renderAppearance();
        appearanceSay('已恢复默认：琥珀，跟随系统明暗；背景图未动（用「清除」单独删）', 'ok');
    });
    updatePaletteBtn();
}
export function initTheme() {
    initAppearance();
    const btn = $('#btnTheme');
    btn?.addEventListener('click', () => {
        const cur = document.documentElement.dataset.theme === 'dark' ? 'light' : 'dark';
        applyAppearance({ ...state.APPEARANCE, mode: cur });
        renderAppearance();
    });
    /** 页头「更换主题」跳外观页：轮换四套的行为在有了外观页之后只会让人错过想要的那套 */
    $('#btnPalette')?.addEventListener('click', () => {
        activateTab('appearance');
        history.replaceState(null, '', '#appearance');
    });
    // 跟随系统：只在 mode=auto 时生效；手动选过明暗就不该被系统改回去
    const mq = window.matchMedia('(prefers-color-scheme: dark)');
    mq.addEventListener?.('change', () => {
        if (state.APPEARANCE?.mode !== 'auto')
            return;
        applyAppearance({ ...state.APPEARANCE }, { persist: false });
        renderAppearance();
    });
}
