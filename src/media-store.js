/**
 * 账本图片的落盘存储。
 *
 * ## 为什么要下载
 *
 * QQ 入站附件的 `url` 是**带时效的下载地址**（`multimedia.nt.qq.com.cn/download?…&rkey=…`），
 * 过期之后谁也拿不回来。账本要长期留档，就只能在收到消息那一刻存一份。
 *
 * ## 为什么默认关
 *
 * 存图吃磁盘、吃网络、还可能存到别人的隐私照片——这三件事都不该由框架
 * 默认替用户决定。`ledger.saveImages` 默认 false，用户自己开。
 *
 * ## 为什么不做真缩略图
 *
 * 框架零依赖，没有 JPEG/WebP 缩放能力。面板用 CSS 限尺寸 + `loading="lazy"`，
 * 视觉上就是缩略图，CPU 和磁盘都省。真要压，用户自己换图床。
 *
 * ## 目录布局
 *
 *   `<data>/bots/<botId>/ledger-media/<yyyymmdd>/<sha1_16>.<ext>`
 *
 * 按日期分目录有两个用处：单目录文件数不会失控（一个群一年几万张图，
 * 平铺会拖慢 `readdir`）；清理时按目录判断比逐文件 `stat` 快。
 * 文件名用内容哈希：同一张图被转发多次只存一份。
 */
import fs from 'node:fs/promises';
import path from 'node:path';
import crypto from 'node:crypto';
import { dimsOf } from './md-image.js';
/** 允许下载的协议。只认 http/https，`file:` / `data:` 一律拒绝 */
const OK_PROTOCOL = /^https?:$/i;
/** 从字节头判扩展名。比 `content-type` 可信——后者常缺，也可能是 `application/octet-stream` */
function extOf(buf) {
    if (!buf || buf.length < 12)
        return '';
    if (buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4e && buf[3] === 0x47)
        return 'png';
    if (buf[0] === 0xff && buf[1] === 0xd8)
        return 'jpg';
    if (buf[0] === 0x47 && buf[1] === 0x49 && buf[2] === 0x46)
        return 'gif';
    if (buf[0] === 0x52 && buf[1] === 0x49 && buf[2] === 0x46 && buf[3] === 0x46
        && buf[8] === 0x57 && buf[9] === 0x45 && buf[10] === 0x42 && buf[11] === 0x50)
        return 'webp';
    return '';
}
/** content-type → 扩展名（字节头认不出时的兜底） */
function extOfType(ct) {
    const t = String(ct ?? '').toLowerCase();
    if (t.includes('jpeg') || t.includes('jpg'))
        return 'jpg';
    if (t.includes('png'))
        return 'png';
    if (t.includes('gif'))
        return 'gif';
    if (t.includes('webp'))
        return 'webp';
    return '';
}
/** 本地日期目录（YYYYMMDD）。用本地时区：用户按「今天存的」去找图 */
function dayDir(at = Date.now()) {
    const d = new Date(at);
    const p = (n) => String(n).padStart(2, '0');
    return `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}`;
}
/**
 * @param {object} p
 * @param {string} p.dir 根目录（`data/bots/<botId>/ledger-media`）
 * @param {number} [p.maxBytes] 单张上限，超过直接放弃
 * @param {typeof fetch} [p.fetchImpl] 测试注入
 */
/** 单张上限 20MB：QQ 直链大图常见 5-10MB，2MB 会把它们全挡掉（502） */
export function createMediaStore({ dir, maxBytes = 20 * 1024 * 1024, fetchImpl = fetch } = {}) {
    const root = path.resolve(String(dir ?? ''));
    /**
     * 把相对路径解析成绝对路径，**并且保证没跑出根目录**。
     *
     * 这是面板图片接口的唯一入口，必须在这里挡穿越（`../..`、绝对路径、
     * 符号链接暂不管——目录是我们自己写的，外部改不了）。
     *
     * @returns {string|null} 越界或空返回 null
     */
    function resolve(rel) {
        const r = String(rel ?? '').replace(/\\/g, '/').trim();
        if (!r || r.includes('\0'))
            return null;
        const abs = path.resolve(root, r);
        const back = path.relative(root, abs);
        if (!back || back.startsWith('..') || path.isAbsolute(back))
            return null;
        return abs;
    }
    /** 落盘：先写 `.tmp` 再 rename，断电/进程被杀不会留下半张图 */
    async function write(sub, buf) {
        const abs = path.join(root, sub);
        await fs.mkdir(path.dirname(abs), { recursive: true });
        const tmp = `${abs}.${process.pid}.tmp`;
        await fs.writeFile(tmp, buf);
        await fs.rename(tmp, abs);
        return sub;
    }
    /**
     * 存一份字节。
     *
     * @param {Buffer} buf
     * @param {object} [meta] `{ct, w, h}` 外部已知的尺寸/类型
     * @returns {Promise<object|null>} `{t:'image', file, w, h, size}`；超限或不是图返回 null
     */
    /**
     * 全局哈希索引：hash → 相对路径。
     *
     * 文件按日期分目录，同一天内天然去重（同名同目录直接覆盖），
     * 但**同一张图隔天再发**会落到新目录、再存一份（实测 142 个文件里 13 个是重复）。
     * 这里懒加载扫一遍所有日期目录，写之前先查，命中就复用旧文件。
     *
     * 安全性：清理走 `_unreferencedFiles()` 按「还有没有行引用」判断，
     * 被复用的文件不会被误删。
     */
    let hashIndex = null;
    async function ensureIndex() {
        if (hashIndex)
            return hashIndex;
        const map = new Map();
        try {
            const days = await fs.readdir(dir);
            for (const day of days) {
                const full = path.join(dir, day);
                const st = await fs.stat(full).catch(() => null);
                if (!st?.isDirectory())
                    continue;
                const files = await fs.readdir(full).catch(() => []);
                for (const f of files) {
                    const m = /^([a-f0-9]{16})\.(png|jpe?g|gif|webp)$/i.exec(f);
                    if (m)
                        map.set(m[1].toLowerCase(), `${day}/${f}`);
                }
            }
        }
        catch { /* 目录还没建：空索引，首次写会创建 */ }
        hashIndex = map;
        return map;
    }
    async function saveBuffer(buf, meta = {}) {
        if (!Buffer.isBuffer(buf) || !buf.length)
            return null;
        if (buf.length > maxBytes)
            return null;
        const ext = extOf(buf) || extOfType(meta.ct);
        /** 认不出的格式不存：面板显示不了，存下来只是占地方 */
        if (!ext)
            return null;
        const name = crypto.createHash('sha1').update(buf).digest('hex').slice(0, 16);
        const idx = await ensureIndex();
        /** 已有同内容的图：直接复用，不再写第二份（跨天也复用） */
        const existing = idx.get(name);
        if (existing) {
            const st = await fs.stat(path.join(dir, existing)).catch(() => null);
            if (st?.isFile()) {
                const dims = (meta.w && meta.h) ? { w: Number(meta.w), h: Number(meta.h) } : dimsOf(buf);
                return { t: 'image', file: existing, w: Number(dims.w) || 0, h: Number(dims.h) || 0, size: st.size };
            }
            idx.delete(name); // 索引过期（文件被手动删了）
        }
        const sub = `${dayDir()}/${name}.${ext}`;
        await write(sub, buf);
        idx.set(name, sub);
        /** 尺寸优先用调用方给的（入站报文里就有），没有再读文件头 */
        const dims = (meta.w && meta.h) ? { w: Number(meta.w), h: Number(meta.h) } : dimsOf(buf);
        return { t: 'image', file: sub, w: Number(dims.w) || 0, h: Number(dims.h) || 0, size: buf.length };
    }
    /**
     * 从 URL 下载。
     *
     * 三个闸：协议只认 http/https；`content-length` 预判（省一次白下载）；
     * 读完之后再量一次真实长度（对方可以不报 length）。
     *
     * 失败一律返回 null，不抛——存图失败不能影响收消息。
     */
    async function saveFromUrl(url, { ct = '', w = 0, h = 0, timeoutMs = 15000, allowedHosts = null } = {}) {
        let u;
        try {
            u = new URL(String(url ?? ''));
        }
        catch {
            return null;
        }
        if (!OK_PROTOCOL.test(u.protocol))
            return null;
        /**
         * allowedHosts 给了就手动跟随重定向：每跳都校验域名，
         * 防「初始 URL 是 QQ 官方域、302 跳到内网」的 SSRF 绕过。
         * 没给就保持原来 follow 行为（入站附件下载不受影响）。
         */
        const hostOk = (x) => {
            if (!Array.isArray(allowedHosts))
                return true;
            const h = x.hostname.toLowerCase();
            return allowedHosts.some((a) => h === a || h.endsWith(`.${a}`));
        };
        if (!hostOk(u))
            return null;
        let target = u.href;
        try {
            let res = await fetchImpl(target, {
                signal: AbortSignal.timeout(timeoutMs),
                redirect: Array.isArray(allowedHosts) ? 'manual' : 'follow',
                headers: { 'user-agent': 'qq-bot-roost/ledger' },
            });
            for (let hop = 0; Array.isArray(allowedHosts) && hop < 5 && res.status >= 300 && res.status < 400 && res.headers.get('location'); hop++) {
                const next = new URL(res.headers.get('location'), target);
                if (!OK_PROTOCOL.test(next.protocol) || !hostOk(next))
                    return null;
                target = next.href;
                res = await fetchImpl(target, {
                    signal: AbortSignal.timeout(timeoutMs),
                    redirect: 'manual',
                    headers: { 'user-agent': 'qq-bot-roost/ledger' },
                });
            }
            if (!res.ok)
                return null;
            const len = Number(res.headers.get('content-length') ?? 0);
            if (len && len > maxBytes)
                return null;
            const buf = Buffer.from(await res.arrayBuffer());
            return await saveBuffer(buf, { ct: ct || res.headers.get('content-type') || '', w, h });
        }
        catch {
            return null;
        }
    }
    /** 从本地文件存（出站发图时源文件就在本地，不用走网络） */
    async function saveFromFile(file, { ct = '', w = 0, h = 0 } = {}) {
        try {
            const st = await fs.stat(file);
            if (!st.isFile() || !st.size || st.size > maxBytes)
                return null;
            return await saveBuffer(await fs.readFile(file), { ct, w, h });
        }
        catch {
            return null;
        }
    }
    /** 删一个（清理/用户删账本时用）。文件没了不算错 */
    async function remove(rel) {
        const abs = resolve(rel);
        if (!abs)
            return false;
        try {
            await fs.unlink(abs);
            return true;
        }
        catch {
            return false;
        }
    }
    /** 根目录（面板显示占用、诊断用） */
    function dirOf() {
        return root;
    }
    return { resolve, saveBuffer, saveFromUrl, saveFromFile, remove, dirOf, maxBytes };
}
