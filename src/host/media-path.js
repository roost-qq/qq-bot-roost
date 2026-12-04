/**
 * 账本图片的绝对路径
 * ==================
 *
 * 账本里的 `media[].file` 是相对 `<data>/bots/<botId>/ledger-media/` 的路径，
 * 只有框架自己知道根目录。宿主（dsh-roost）是独立进程，拿到相对路径拼不出能用的
 * 东西——而模型要把旧图再发一次，需要一条 `<<image: 绝对路径>>` 直接可用的路径。
 *
 * 三处返回都要用它：`ledger.search`（命中行）、`ledger.around`（邻文）、
 * `ledger.context`（按 id 取原文与邻文）。所以抽成模块，别在各自文件里抄一份——
 * 抄第二份的时候，「越界不补」这条规则就会有人漏掉。
 */
import path from 'node:path';
/**
 * 给账本条目的图片补上 `media[].abs`。
 *
 * 越界（`../`、绝对路径、解析后跑出根目录）**一律不补**：这个字段是给「发出去」
 * 用的，宁可少一个字段，也不能把根目录之外的文件暴露成可发路径。
 *
 * @param {any[]} items 账本行
 * @param {any} root 图片根目录（`<data>/bots/<botId>/ledger-media`）
 * @returns {any[]} 新数组；没有图片的行原样返回（不复制）
 */
export function withMediaPaths(items, root) {
    const base = String(root ?? '');
    if (!base || !Array.isArray(items) || !items.length)
        return items;
    return items.map((it) => {
        if (!it || !Array.isArray(it.media) || !it.media.length)
            return it;
        return {
            ...it,
            media: it.media.map((m) => {
                const rel = String(m?.file ?? '').replace(/\\/g, '/');
                if (!rel)
                    return m;
                const abs = path.resolve(base, rel);
                const back = path.relative(base, abs);
                if (!back || back.startsWith('..') || path.isAbsolute(back))
                    return m;
                return { ...m, abs };
            }),
        };
    });
}
