/**
 * 主动推送的富媒体能力（`ctx.push` 的实现体）
 * ==========================================
 *
 * `ctx.push(chatId, text)` 早就有，但只吃字符串 —— 主动发图没有入口：
 * 官方 `msg_type=7 + media.file_info` 那条路只在 `message.ts` 的 `replyMedia()`
 * 里，而它绑死在「回复当前消息」上（要 `msgId`、要 flush 攒着的回复）。
 *
 * 这里把同一套上传逻辑摘出来，改以 `chatId`（群 openid / 用户 openid）为目标：
 *
 *   · 文本段合并成**一条**文本消息（和以前一样是 `msg_type=0`）
 *   · 每个媒体段**各发一条** `msg_type=7`
 *   · `requestId` 派生后缀（`#t` / `#m0`）保证多段之间互不冲掉幂等键
 *
 * 兼容性承诺：**传字符串时行为逐字节不变** —— payload 仍然是 `{ content }`，
 * 不额外带 `msgType`、不拆分、不合并。数组是新增入口。
 *
 * 为什么频道不支持：官方 `file_info` 上传只有
 * `/v2/users/{openid}/files` 与 `/v2/groups/{openid}/files`，
 * 频道没有对应端点（频道的富媒体走 `image` / `file_image` 另一套）。所以这里
 * 明确报错，而不是像早期那样把频道 ID 当 `user_openid` 打到单聊端点。
 */
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { FILE_TYPE, MEDIA_SOFT_LIMIT, MEDIA_HARD_LIMIT, DIRECT_UPLOAD_LIMIT } from '../api.js';

/** 段类型 → 官方 `file_type` */
const FILE_TYPE_OF = {
  image: FILE_TYPE.IMAGE,
  video: FILE_TYPE.VIDEO,
  voice: FILE_TYPE.VOICE,
  record: FILE_TYPE.VOICE,
  file: FILE_TYPE.FILE,
};

/** 没有文件名时按类型给个后缀，免得客户端显示成无名文件 */
const DEFAULT_EXT = {
  [FILE_TYPE.IMAGE]: '.png',
  [FILE_TYPE.VIDEO]: '.mp4',
  [FILE_TYPE.VOICE]: '.mp3',
  [FILE_TYPE.FILE]: '.bin',
};

type TextSeg = { type: 'text'; text: string };
/**
 * Markdown 段。
 *
 * 存在的唯一理由是 **@ 人**：QQ 官方的纯文本（`msg_type=0`）没有 at 结构，
 * 只有 markdown（`msg_type=2`）里能用 `<qqbot-at-user id="openid" />`。
 * 所以想真 @ 就必须走 markdown，而 markdown 一条消息只能有一段，
 * 用独立段表达比把整条文本都塞进 markdown 更清楚。
 */
type MdSeg = { type: 'markdown'; text: string };
type MediaSeg = { type: 'image' | 'video' | 'voice' | 'record' | 'file'; file: string | Buffer; name?: string };
export type PushSeg = TextSeg | MdSeg | MediaSeg;

export interface PushDeps {
  /** 裸 QQApi（要 `uploadMedia` / `uploadLocalFile` / `uploadLocalFileSharded`） */
  api: any;
  /** 出站调度器（限速、额度、账本都在它里面） */
  outbound: any;
  /** 插件 id，写进账本「谁发的」 */
  pluginId?: string;
  log?: { info?: (m: string) => void; warn?: (m: string) => void; error?: (m: string, e?: any) => void };
}

/**
 * 把调用方给的 `content` 统一成段数组。
 *
 * 支持：字符串、Buffer、以及 `{ type, file|path|url, name? }`。
 * `file` 可以是 Buffer、本地路径、`data:`、`base64://` 或 http URL。
 */
export function segmentsOf(content: any): PushSeg[] {
  if (!Array.isArray(content)) return [{ type: 'text', text: String(content ?? '') }];

  const out: PushSeg[] = [];
  for (const raw of content) {
    if (raw == null) continue;
    if (typeof raw === 'string') {
      out.push({ type: 'text', text: raw });
      continue;
    }
    if (Buffer.isBuffer(raw)) {
      out.push({ type: 'image', file: raw });
      continue;
    }
    if (typeof raw !== 'object') throw new Error(`不支持的消息段：${String(raw)}`);

    const type = String((raw as any).type ?? '');
    if (type === 'text') {
      const text = String((raw as any).text ?? '');
      if (text) out.push({ type: 'text', text });
      continue;
    }
    if (type === 'markdown') {
      /** 也接受 `{ type:'markdown', data:{ content } }`（OneBot 风格） */
      const text = String((raw as any).text ?? (raw as any).data?.content ?? '');
      if (text) out.push({ type: 'markdown', text });
      continue;
    }
    if (!(type in FILE_TYPE_OF)) throw new Error(`不支持的消息段类型：${type}`);
    const file = (raw as any).file ?? (raw as any).path ?? (raw as any).url;
    if (!file) throw new Error(`消息段「${type}」缺少 file`);
    out.push({ type: type as MediaSeg['type'], file, name: (raw as any).name });
  }
  return out;
}

/** `data:` / `base64://` → Buffer；解析不出来就报错，别把字符串当路径用 */
function bufferOf(s: string): { buf: Buffer; mime: string } | null {
  const data = /^data:([^;,]*)(;base64)?,(.*)$/i.exec(s);
  if (data) {
    const mime = data[1] || '';
    const body = data[3] ?? '';
    return { buf: Buffer.from(body, data[2] ? 'base64' : 'utf8'), mime };
  }
  if (/^base64:\/\//i.test(s)) {
    return { buf: Buffer.from(s.slice('base64://'.length), 'base64'), mime: '' };
  }
  return null;
}

function extOfMime(mime: string): string {
  const m = String(mime).toLowerCase();
  if (m.includes('jpeg') || m.includes('jpg')) return '.jpg';
  if (m.includes('gif')) return '.gif';
  if (m.includes('webp')) return '.webp';
  if (m.includes('png')) return '.png';
  if (m.includes('mp4')) return '.mp4';
  if (m.includes('mpeg') || m.includes('mp3')) return '.mp3';
  return '';
}

/**
 * 上传一个媒体段，返回 `file_info` 与**实际生效**的 file_type。
 *
 * 降级规则与被动回复完全一致：超软限改 `FILE_TYPE.FILE`；
 * 超 5MB 直传上限走分片；超 200MB 硬限连分片也救不了，直接报错。
 */
async function uploadSegment(
  deps: PushDeps,
  seg: MediaSeg,
  scene: 'group' | 'c2c',
  target: string,
  tmpFiles: string[],
) {
  const { api } = deps;
  const baseType = FILE_TYPE_OF[seg.type];
  let effective = baseType;

  /** 远程 URL：平台自己去下载转存，不需要知道大小 */
  if (typeof seg.file === 'string' && /^https?:\/\//i.test(seg.file)) {
    const up = await api.uploadMedia(scene, target, { fileType: effective, url: seg.file });
    return { up, effective };
  }

  /** data: / base64:// → 内存 Buffer，和「本地小文件」同一条路 */
  let buf: Buffer | null = null;
  let mime = '';
  if (Buffer.isBuffer(seg.file)) {
    buf = seg.file;
  } else if (typeof seg.file === 'string') {
    const decoded = bufferOf(seg.file);
    if (decoded) {
      buf = decoded.buf;
      mime = decoded.mime;
    }
  }

  if (buf) {
    if (buf.length > MEDIA_HARD_LIMIT) {
      throw new Error(`媒体 ${(buf.length / 1024 / 1024).toFixed(1)}MB，超过官方 200MB 硬限制`);
    }
    const soft = MEDIA_SOFT_LIMIT[baseType];
    if (soft && buf.length > soft) {
      effective = FILE_TYPE.FILE;
      deps.log?.info?.(`富媒体 ${(buf.length / 1024 / 1024).toFixed(1)}MB 超过软限制，降级按文件发送`);
    }
    const name = seg.name || `push-${Date.now()}${extOfMime(mime) || DEFAULT_EXT[effective] || '.bin'}`;

    if (buf.length <= DIRECT_UPLOAD_LIMIT) {
      const up = await api.uploadMedia(scene, target, {
        fileType: effective,
        fileData: buf.toString('base64'),
        fileName: name,
        reuse: false,
      });
      return { up, effective };
    }

    /** 超 5MB：分片接口只收文件路径，先落一次临时文件，用完就删 */
    const tmp = path.join(os.tmpdir(), `roost-push-${Date.now()}-${Math.random().toString(36).slice(2, 8)}${path.extname(name) || '.bin'}`);
    await fs.writeFile(tmp, buf);
    tmpFiles.push(tmp);
    const up = await api.uploadLocalFileSharded(scene, target, tmp, effective, {
      log: (m: string) => deps.log?.info?.(m),
    });
    return { up, effective };
  }

  /** 本地路径 */
  const filePath = path.resolve(String(seg.file));
  const st = await fs.stat(filePath);
  if (st.size > MEDIA_HARD_LIMIT) {
    throw new Error(`${filePath} 有 ${(st.size / 1024 / 1024).toFixed(1)}MB，超过官方 200MB 硬限制`);
  }
  const soft = MEDIA_SOFT_LIMIT[baseType];
  if (soft && st.size > soft) {
    effective = FILE_TYPE.FILE;
    deps.log?.info?.(`富媒体 ${(st.size / 1024 / 1024).toFixed(1)}MB 超过软限制，降级按文件发送`);
  }
  const up = st.size > DIRECT_UPLOAD_LIMIT
    ? await api.uploadLocalFileSharded(scene, target, filePath, effective, {
      log: (m: string) => deps.log?.info?.(m),
    })
    : await api.uploadLocalFile(scene, target, filePath, effective);
  return { up, effective };
}

/** 一条出站消息的公共参数（文本与媒体共用，保证「谁发的」「幂等键」两处一致） */
function baseSend(deps: PushDeps, kind: string, chatId: string, requestId: string) {
  return {
    kind,
    target: chatId,
    chatKey: `${kind}:${chatId}`,
    ...(requestId ? { requestId: String(requestId) } : {}),
    ...(deps.pluginId ? { plugin: deps.pluginId } : {}),
  };
}

/**
 * 主动推送。`content` 可以是字符串（老行为）或段数组。
 *
 * @returns 字符串入参：单次 `outbound.send()` 的结果（与以前一致）；
 *          数组入参：每条消息的结果数组，顺序是先合并文本、后各媒体。
 */
export async function pushRich(
  deps: PushDeps,
  chatId: string,
  content: any,
  { kind = 'group', requestId = '' }: { kind?: string; requestId?: string } = {},
) {
  const segs = segmentsOf(content);

  /**
   * 纯文本（绝大多数调用）：完全走老路径，一个字段都不多。
   *
   * 注意 `!Array.isArray(content)` 这个条件：**数组入参必须走下面的数组路径**，
   * 哪怕只有一段文本。否则 `push(G, ['hi'], {requestId:'r'})` 会返回单个对象、
   * 幂等键也不派生 `#t`，与「数组进 → 数组出」的承诺不一致；调用方按下标取
   * 结果时会拿到 undefined。
   */
  if (!Array.isArray(content) && segs.length === 1 && segs[0].type === 'text') {
    return deps.outbound.send({
      ...baseSend(deps, kind, chatId, requestId),
      payload: { content: (segs[0] as TextSeg).text },
    });
  }

  const mediaSegs = segs.filter((s): s is MediaSeg => s.type !== 'text' && s.type !== 'markdown') as MediaSeg[];
  if (mediaSegs.length && kind !== 'group' && kind !== 'c2c') {
    throw new Error(`频道 / 频道私信不支持主动富媒体（kind=${kind}），只能发文本`);
  }

  const results: any[] = [];
  const text = segs.filter((s): s is TextSeg => s.type === 'text').map((s) => s.text).join('');
  const md = segs.find((s): s is MdSeg => s.type === 'markdown');

  /**
   * Markdown 与纯文本**互斥**：一条消息只能有一种富文本，而且官方要求
   * 填了 `markdown` 之后 `content` 必须为空（否则 40034008 / 304061）。
   *
   * 同时给了 text 和 markdown 时以 markdown 为准——把 markdown 当正文、
   * 另发一条 text 会变成两条消息，用户看到的就是「说了一半又重复一遍」。
   * 调用方（兼容层）本来就只在需要 @ 时才给 markdown 段，这里是兜底。
   */
  if (md) {
    if (text) deps.log?.warn?.('同时给了 text 与 markdown，按 markdown 发送，text 已忽略');
    results.push(await deps.outbound.send({
      ...baseSend(deps, kind, chatId, requestId ? `${requestId}#md` : ''),
      payload: { markdown: { content: md.text } },
    }));
  } else if (text) {
    /** 文本合并成一条：多段文本拆成多条消息在群里看着是「复读」 */
    results.push(await deps.outbound.send({
      ...baseSend(deps, kind, chatId, requestId ? `${requestId}#t` : ''),
      payload: { content: text },
    }));
  }

  const tmpFiles: string[] = [];
  try {
    for (let i = 0; i < mediaSegs.length; i++) {
      const seg = mediaSegs[i];
      const { up, effective } = await uploadSegment(deps, seg, kind as 'group' | 'c2c', chatId, tmpFiles);
      if (!up?.file_info) throw new Error('上传未返回 file_info');
      results.push(await deps.outbound.send({
        ...baseSend(deps, kind, chatId, requestId ? `${requestId}#m${i}` : ''),
        /**
         * `msg_type=7` **不带 content**：官方对 7 的正文没有语义要求，
         * 带上非空 content 客户端会按图文混排渲染（图被挤进卡片一侧）。
         */
        payload: { msgType: 7, media: { file_info: up.file_info }, fileType: effective },
      }));
    }
  } finally {
    for (const f of tmpFiles) await fs.rm(f, { force: true }).catch(() => {});
  }

  return results;
}

export default { pushRich, segmentsOf };
