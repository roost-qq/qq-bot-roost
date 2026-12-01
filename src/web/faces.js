/**
 * 小黄脸表情图：**不随框架分发**，用户点了才下载。
 *
 * ## 为什么不再打进安装包
 *
 * 面板要在聊天记录里把 `【表情: 微笑】` 画成小黄脸，就需要 QQ 那套表情图。
 * 之前是 250 张 PNG 直接躺在 `web/faces/` 里跟着 tarball 走——4MB，
 * 而绝大多数用户根本不看聊天记录，等于白下载。
 *
 * 现在图放在 `data/faces/`（运行数据，自更新不会覆盖），框架只带
 * `web/faces/names.json`（名字→faceId，几十 KB）。用户在面板上点一次
 * 「下载」，从 Koishi 的 QFace 和 QQ 空间图源拉回来。
 *
 * ## 数据源
 *
 *   · **QFace**（koishijs/QFace，128×128）：索引 `_index.v2.json`，
 *     图在 `assets/qq_emoji/<id>/png/<id>.png`。`emojiId` 正好等于 QQ 的
 *     `faceId`，不用做映射。
 *   · **QQ 空间**（24×24）：超级表情在 QFace 里 `assets` 是空的（资源暂缺），
 *     但 v2 每条带 `qzoneCode`，能换到 `qzonestyle.gtimg.cn/qzone/em/e<code>.png`。
 *
 * 两个源都拿不到的（QQ 早就删掉的旧版表情：闪电、足球、饭…）就是没有，
 * 前端会把它们画成 `[名字]` 文字。
 *
 * ## 版权
 *
 * 图都来自腾讯官方，QFace 自己标注「仅供学习交流，请勿用于商业用途」。
 * 我们是**按需下载到用户自己的机器**，不随发行物分发——这也是这次改动的
 * 一个附带好处。
 */
import fs from 'node:fs/promises';
import fss from 'node:fs';
import path from 'node:path';
/** QFace 的表情索引（v2：带 qzoneCode 和历史版本） */
const QFACE_INDEX = 'https://koishi.js.org/QFace/assets/qq_emoji/_index.v2.json';
/** QFace 的图片根 */
const QFACE_BASE = 'https://koishi.js.org/QFace/';
/** QQ 空间的老表情图（24×24），超级表情唯一的公开来源 */
const QZONE_BASE = 'https://qzonestyle.gtimg.cn/qzone/em/';
/** 单张超时。手机网络下 128×128 的图也就几十 KB，15 秒足够 */
const ONE_TIMEOUT = 15000;
/** 并发。5 路在 250 张小图上大约 15–30 秒，再高容易被对端限速 */
const CONCURRENCY = 5;
/** 下载器自己的状态（面板轮询它显示进度） */
const state = {
    running: false,
    done: 0,
    ok: 0,
    failed: 0,
    total: 0,
    error: '',
    at: 0,
};
const PNG_MAGIC = Buffer.from([0x89, 0x50, 0x4e, 0x47]);
/** `data/faces/`：表情图的落盘目录（跟机器人无关，QQ 平台级） */
export function facesDirOf(dataDir) {
    return path.join(dataDir, 'faces');
}
/** 元信息：`{ at, total, ok, failed }`，`at` 非空即「下载过」 */
function metaFile(dir) {
    return path.join(dir, '_meta.json');
}
/** 清单：`["0","1",…]`，实际落盘成功的 id */
function listFile(dir) {
    return path.join(dir, 'available.json');
}
function readJsonSync(file, fallback = null) {
    try {
        return JSON.parse(fss.readFileSync(file, 'utf8'));
    }
    catch {
        return fallback;
    }
}
/** 框架自带的名字表：`{ "微笑": 14, … }`，我们的「需要哪些 id」就来自它 */
export function facesNamesFile(webRoot) {
    return path.join(webRoot, 'faces', 'names.json');
}
/** 需要下载的 id（去重、按数字排序） */
export function wantedFaceIds(namesFile) {
    const names = readJsonSync(namesFile, {}) || {};
    const ids = [...new Set(Object.values(names).map((v) => String(v)))];
    return ids.sort((a, b) => Number(a) - Number(b));
}
/**
 * 当前状态。
 *
 * `ids` 直接给前端：它要知道「哪些表情真有图」，才能决定画图还是画 `[名字]`。
 * 293 个短字符串 ≈ 1.5KB，比让前端再打一次请求划算。
 */
export function facesStatus(dataDir, namesFile) {
    const dir = facesDirOf(dataDir);
    const want = wantedFaceIds(namesFile);
    const meta = readJsonSync(metaFile(dir), null);
    const ids = readJsonSync(listFile(dir), null);
    let list = Array.isArray(ids) ? ids.map(String) : [];
    /**
     * 清单丢了/写坏了就按目录实况兜一次。
     *
     * 图是真相，清单只是缓存——`available.json` 被误删或写坏时不该表现为
     * 「一张都没下过」，那会让用户以为下载失效、反复重下。
     * 只在清单为空时扫目录，正常路径零开销。
     */
    if (!list.length) {
        try {
            list = fss.readdirSync(dir).filter((f) => /^\d+\.png$/.test(f)).map((f) => f.replace(/\.png$/, ''));
        }
        catch { /* 目录还没有，就是真的一张都没下 */ }
    }
    /**
     * 以**磁盘**为准再筛一遍：清单里可能有已经删掉的 id（手工清理、恢复备份），
     * 直接拿去给前端就会变成一堆必 404 的请求。
     */
    const alive = [];
    let bytes = 0;
    for (const id of list) {
        try {
            bytes += fss.statSync(path.join(dir, `${id}.png`)).size;
            alive.push(id);
        }
        catch { /* 清单里有、盘上没有：跳过 */ }
    }
    return {
        total: want.length,
        downloaded: alive.length,
        bytes,
        /**
         * 「有没有图」看的是**磁盘**，不是那个 meta 文件。
         * QQ 有 60 多个表情任何源都没有，永远下不全，所以不能用 total 比。
         */
        ready: alive.length > 0,
        running: state.running,
        done: state.done,
        ok: state.ok,
        failed: state.failed,
        error: state.error,
        at: Number(meta?.at) || 0,
        ids: alive,
    };
}
async function fetchJson(url) {
    const res = await fetch(url, { signal: AbortSignal.timeout(30000) });
    if (!res.ok)
        throw new Error(`索引下载失败（HTTP ${res.status}）`);
    return (await res.json());
}
/** 从 QFace 的 assets 里挑一张静态 png；没有就返回空 */
function pickQfacePath(assets, id) {
    const list = Array.isArray(assets) ? assets : [];
    const png = list.filter((a) => a?.type === 'png' || /\/png\//.test(String(a?.path || '')));
    const exact = png.find((a) => String(a.name) === `${id}.png`);
    if (exact)
        return String(exact.path);
    if (png.length)
        return String(png[0].path);
    return '';
}
async function grab(url, tries = 2) {
    for (let i = 0; i < tries; i++) {
        try {
            const res = await fetch(url, { signal: AbortSignal.timeout(ONE_TIMEOUT) });
            if (!res.ok)
                throw new Error(`HTTP ${res.status}`);
            const buf = Buffer.from(await res.arrayBuffer());
            /** 只收真 PNG：对端出错时会返回 HTML 错误页，存下来就是一块破图 */
            if (buf.length < 100 || !buf.subarray(0, 4).equals(PNG_MAGIC))
                throw new Error('不是 PNG');
            return buf;
        }
        catch (e) {
            if (i === tries - 1)
                throw e;
            await new Promise((r) => setTimeout(r, 600));
        }
    }
    return null;
}
/**
 * 老版本把图打包在 `web/faces/*.png`。升级后那些文件会被自更新覆盖掉，
 * 所以第一次启动时把还在的图搬到 `data/faces/`，别让用户白下过一次。
 *
 * @returns {number} 搬了多少张
 */
export async function migrateBundledFaces(webRoot, dataDir, log = null) {
    const from = path.join(webRoot, 'faces');
    const to = facesDirOf(dataDir);
    let names = [];
    try {
        names = (await fs.readdir(from)).filter((f) => /^\d+\.png$/.test(f));
    }
    catch {
        return 0;
    }
    if (!names.length)
        return 0;
    let moved = 0;
    try {
        await fs.mkdir(to, { recursive: true });
        for (const f of names) {
            const dst = path.join(to, f);
            if (fss.existsSync(dst))
                continue;
            try {
                await fs.copyFile(path.join(from, f), dst);
                moved += 1;
            }
            catch { /* 单张失败不影响其它 */ }
        }
        if (moved) {
            const ids = (await fs.readdir(to)).filter((f) => /^\d+\.png$/.test(f)).map((f) => f.replace(/\.png$/, ''));
            ids.sort((a, b) => Number(a) - Number(b));
            await fs.writeFile(listFile(to), JSON.stringify(ids), 'utf8');
            await fs.writeFile(metaFile(to), JSON.stringify({ at: Date.now(), total: ids.length, ok: ids.length, failed: 0, migrated: true }), 'utf8');
            log?.info?.(`表情图：从安装包迁移 ${moved} 张到 data/faces`);
        }
    }
    catch (e) {
        log?.warn?.(`表情图迁移失败（不影响其它功能）：${e?.message ?? e}`);
    }
    return moved;
}
/**
 * 下载表情图。
 *
 * 幂等：已经有文件的默认跳过（`force` 才重下），所以断网中断之后再点一次
 * 会接着把剩下的补齐，不会从头来过。
 *
 * @param {object} p
 * @param {string} p.dataDir
 * @param {string} p.namesFile
 * @param {boolean} [p.force] 连已有的也重下
 * @param {object} [p.log]
 * @returns {Promise<{ok:number, failed:number, skipped:number, total:number, error?:string}>}
 */
export async function downloadFaces({ dataDir, namesFile, force = false, log = null } = {}) {
    if (state.running)
        return { ...state, skipped: 0 };
    const dir = facesDirOf(dataDir);
    const ids = wantedFaceIds(namesFile);
    Object.assign(state, { running: true, done: 0, ok: 0, failed: 0, total: ids.length, error: '' });
    const t0 = Date.now();
    try {
        await fs.mkdir(dir, { recursive: true });
        /** 索引拉不下来就直接失败：没有 qzoneCode 就只能下普通表情，不值得半残 */
        const v2 = await fetchJson(QFACE_INDEX);
        const emojis = (v2 && v2.emojis) || {};
        const queue = ids.slice();
        let skipped = 0;
        const failedIds = [];
        const workers = Array.from({ length: CONCURRENCY }, async () => {
            while (queue.length) {
                const id = queue.shift();
                const dst = path.join(dir, `${id}.png`);
                if (!force && fss.existsSync(dst)) {
                    skipped += 1;
                    state.done += 1;
                    state.ok += 1;
                    continue;
                }
                const item = emojis[id] || {};
                /** 先 QFace（128×128），再 QQ 空间（24×24，超级表情只有这个） */
                const candidates = [];
                const qfacePath = pickQfacePath(item.assets, id);
                if (qfacePath)
                    candidates.push(QFACE_BASE + qfacePath);
                const code = String(item.qzoneCode || '').trim();
                if (code)
                    candidates.push(`${QZONE_BASE}e${code}.png`);
                let wrote = false;
                for (const url of candidates) {
                    try {
                        const buf = await grab(url);
                        /**
                         * **先写临时文件再 rename**：直接 `writeFile` 时如果进程被杀 / 断网，
                         * 会留下一个半截 PNG。那个文件下次会被 `existsSync` 当成「已下载」
                         * 永远跳过，于是这张表情**永久**是破图。rename 在同一分区是原子的。
                         */
                        const tmp = `${dst}.tmp-${process.pid}-${Date.now()}`;
                        await fs.writeFile(tmp, buf);
                        await fs.rename(tmp, dst);
                        wrote = true;
                        break;
                    }
                    catch { /* 换下一个源 */ }
                }
                state.done += 1;
                if (wrote)
                    state.ok += 1;
                else {
                    state.failed += 1;
                    failedIds.push(id);
                }
            }
        });
        await Promise.all(workers);
        /** 清单按**磁盘实况**重算：迁移来的、手工塞进去的，都算数 */
        const onDisk = (await fs.readdir(dir)).filter((f) => /^\d+\.png$/.test(f)).map((f) => f.replace(/\.png$/, ''));
        onDisk.sort((a, b) => Number(a) - Number(b));
        await fs.writeFile(listFile(dir), JSON.stringify(onDisk), 'utf8');
        await fs.writeFile(metaFile(dir), JSON.stringify({
            at: Date.now(),
            total: ids.length,
            ok: onDisk.length,
            failed: failedIds.length,
        }), 'utf8');
        state.at = Date.now();
        log?.info?.(`表情图下载完成：${onDisk.length}/${ids.length} 张，跳过 ${skipped}，失败 ${failedIds.length}，${Date.now() - t0}ms`);
        return { ok: onDisk.length, failed: failedIds.length, skipped, total: ids.length };
    }
    catch (e) {
        state.error = String(e?.message || e);
        log?.warn?.(`表情图下载失败：${state.error}`);
        return { ok: 0, failed: ids.length, skipped: 0, total: ids.length, error: state.error };
    }
    finally {
        state.running = false;
    }
}
/** 读一张表情图；不存在返回 null（面板会回退成文字） */
export async function readFaceImage(dataDir, id) {
    /**
     * `??` 不是 `||`：`id = 0`（惊讶就是 0 号）是合法值，`0 || ''` 会把它吃成空串。
     * 只有 `^\d{1,6}$` 通过才拼路径——`/api/faces/<id>.png` 是直接拼文件名的，
     * 松一格就是任意文件读取。
     */
    if (!/^\d{1,6}$/.test(String(id ?? '')))
        return null;
    const file = path.join(facesDirOf(dataDir), `${id}.png`);
    try {
        return await fs.readFile(file);
    }
    catch {
        return null;
    }
}
