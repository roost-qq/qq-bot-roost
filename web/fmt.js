// 自 web/app.js 拆分（原行号 1545-1572, 1585-1589, 1598-1609, 1617-1621）
// 格式化工具：时长、相对时间、短 id、标签、账本头像
import { escapeHtml } from './pages-people.js';
/* ---------------- 工具 ---------------- */
/* ---------------- 工具 ---------------- */
/**
 * 时长格式化。
 * 用「时:分:秒」而不是「21分 33秒」——指标卡片很窄，
 * 中文单位加空格会折行，冒号版紧凑且一眼能读。
 */
export function fmtDuration(ms) {
    if (!ms || ms < 0)
        return '-';
    const s = Math.floor(ms / 1000);
    const d = Math.floor(s / 86400);
    const h = Math.floor((s % 86400) / 3600);
    const m = Math.floor((s % 3600) / 60);
    const sec = s % 60;
    const p2 = (n) => String(n).padStart(2, '0');
    if (d)
        return `${d}天 ${p2(h)}:${p2(m)}`;
    if (h)
        return `${h}:${p2(m)}:${p2(sec)}`;
    if (m)
        return `${m}:${p2(sec)}`;
    return `${sec}s`;
}
export function fmtAgo(ts) {
    if (!ts)
        return '-';
    const diff = Date.now() - ts;
    if (diff < 60000)
        return `${Math.max(1, Math.floor(diff / 1000))} 秒前`;
    if (diff < 3600000)
        return `${Math.floor(diff / 60000)} 分钟前`;
    if (diff < 86400000)
        return `${Math.floor(diff / 3600000)} 小时前`;
    return new Date(ts).toLocaleDateString('zh-CN');
}
export function shortId(id) {
    if (!id)
        return '-';
    return id.length > 18 ? id.slice(0, 8) + '…' + id.slice(-6) : id;
}
/**
 * 「昵称（id）」——可读性优先。
 *
 * 以前面板上只有截断的 openid（`577C4A90…90D08`），用户根本认不出
 * 是哪个群、是哪个人。现在有昵称就放前面，id 缩在括号里；
 * 没有昵称（没说过话、群名没拉到）就退回原来的截断 id。
 *
 * @param {string} name 昵称 / 群名，可为空
 * @param {string} id openid
 * @returns {string}
 */
export function labelWithId(name, id) {
    const s = shortId(id);
    const n = String(name ?? '').trim();
    return n ? `${escapeHtml(n)}（${escapeHtml(s)}）` : escapeHtml(s);
}
/**
 * 带头像的名字（权限页认人用）。
 *
 * 头像拿不到就只显示名字——**不塞默认头像**：一个通用小人像会让人以为
 * 「这就是他」，两三个人并排时反而更难认，比空着更糟。
 * `referrerpolicy` 是必须的：qlogo 的图对来源有校验，带 referer 会 403。
 */
export function labelWithAvatar(name, id, avatar) {
    const url = String(avatar ?? '').trim();
    /**
     * 只认 http(s)：头像来自平台事件，理论上不会有 `data:` / `javascript:`，
     * 但这是拼进 `src` 的字符串，走白名单比"应该不会"便宜。
     */
    const ok = /^https?:\/\//i.test(url);
    const head = ok
        ? `<img class="who-av" src="${escapeHtml(url)}" alt="" loading="lazy" referrerpolicy="no-referrer">`
        : '';
    return head + labelWithId(name, id);
}
/**
 * 账本列表的头像：只认 http(s)，并把 qlogo 的 `s=640` 换成 `s=100`。
 *
 * 缩略图不是为了省服务器（图是腾讯的），是为了面板本身：一页 50 条，
 * 640px 的图每张 ~70KB，滚动时能明显感觉到卡。
 */
export function ledgerAvatar(url) {
    const s = String(url ?? '').trim();
    if (!/^https?:\/\//i.test(s))
        return '';
    return s.replace(/([?&]s=)\d+/, '$1100');
}
