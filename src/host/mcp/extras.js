/**
 * MCP 附加能力：后台任务（替代协议级 Tasks）、自检、事件长轮询、批量与工具结果封装
 */
import crypto from 'node:crypto';
import { MCP_EXCLUDED_METHODS } from './policy.js';
/** 普通后台任务管理器：用 `async:true` + `roost_job` 替代客户端支持率极低的协议级 tasks/* */
export class JobManager {
    jobs = new Map();
    timer = null;
    constructor() {
        // timer-ok: 定时清理过期 job，句柄存于 this.timer 并在 stop() 中 clearInterval
        this.timer = setInterval(() => this.sweep(), 60_000);
        this.timer.unref?.();
    }
    stop() {
        if (this.timer)
            clearInterval(this.timer);
        this.timer = null;
        for (const j of this.jobs.values())
            this.#cancelJob(j, 'MCP 服务已停止');
        this.jobs.clear();
    }
    sweep() {
        const now = Date.now();
        for (const [id, j] of this.jobs) {
            if (j.status !== 'working' && now - j.finishedAt > 10 * 60_000)
                this.jobs.delete(id);
        }
        while (this.jobs.size > 64) {
            const oldestKey = this.jobs.keys().next().value;
            const j = this.jobs.get(oldestKey);
            if (j?.status === 'working')
                break;
            this.jobs.delete(oldestKey);
        }
    }
    #cancelJob(j, reason) {
        if (j.status !== 'working')
            return;
        j.cancelled = true;
        j.status = 'cancelled';
        j.error = reason;
        j.finishedAt = Date.now();
        for (const fn of j.cancelFns) {
            try {
                fn();
            }
            catch { /* 忽略 */ }
        }
        this.#wake(j);
    }
    #wake(j) {
        const list = j.waiters.splice(0);
        for (const r of list)
            r();
    }
    start(label, fn) {
        this.sweep();
        const job = {
            id: crypto.randomUUID(), label, status: 'working', startedAt: Date.now(), finishedAt: 0,
            result: null, error: null, cancelled: false, waiters: [], cancelFns: [],
        };
        this.jobs.set(job.id, job);
        Promise.resolve()
            .then(() => fn(job))
            .then((result) => {
            if (job.cancelled)
                return;
            job.status = 'complete';
            job.result = result ?? null;
            job.finishedAt = Date.now();
            this.#wake(job);
        })
            .catch((e) => {
            if (job.cancelled)
                return;
            job.status = 'failed';
            job.error = String(e?.message ?? e);
            job.finishedAt = Date.now();
            this.#wake(job);
        });
        return this.view(job);
    }
    view(job) {
        if (!job)
            return null;
        return {
            jobId: job.id,
            label: job.label,
            status: job.status,
            startedAt: job.startedAt,
            ...(job.finishedAt ? { finishedAt: job.finishedAt, durationMs: job.finishedAt - job.startedAt } : {}),
            ...(job.status === 'complete' ? { result: job.result } : {}),
            ...(job.error ? { error: job.error } : {}),
        };
    }
    async wait(id, waitMs = 0, cancel = false) {
        const job = this.jobs.get(String(id ?? ''));
        if (!job)
            return { ok: false, error: '没有这个后台任务（可能已完成超过 10 分钟被清理）' };
        if (cancel)
            this.#cancelJob(job, '用户通过 roost_job 取消');
        const ms = Math.max(0, Math.min(30_000, Number(waitMs) || 0));
        if (job.status === 'working' && ms > 0) {
            await new Promise((resolve) => {
                let timer = null;
                const done = () => {
                    if (timer)
                        clearTimeout(timer);
                    resolve();
                };
                job.waiters.push(done);
                timer = setTimeout(done, ms);
                timer.unref?.();
            });
        }
        return { ok: true, ...this.view(job) };
    }
}
/** 把方法层返回值包装成 MCP tools/call 结果（structuredContent 恒为对象，图片直出 image 块） */
export function toToolResult(data, extraMeta = null) {
    let structured;
    if (data && typeof data === 'object' && !Array.isArray(data))
        structured = { ...data };
    else if (Array.isArray(data))
        structured = { value: data };
    else
        structured = { value: data ?? null };
    const content = [];
    const b64 = typeof data?.dataBase64 === 'string' ? data.dataBase64 : '';
    const mime = String(data?.contentType || '');
    if (b64 && mime.startsWith('image/') && b64.length < 12 * 1024 * 1024) {
        content.push({ type: 'image', data: b64.replace(/\s+/g, ''), mimeType: mime });
        structured = { ok: true, mimeType: mime, size: data?.size ?? 0, note: '图片已通过 content 的 image 块返回' };
    }
    const textData = structured.note && b64 ? structured : data;
    let text = JSON.stringify(textData ?? null);
    if (text.length > 60_000) {
        text = `${text.slice(0, 56_000)}…\n（结果超过 5.6 万字符已截断，请用 limit/分页/过滤参数缩小范围）`;
        structured = { truncated: true, preview: text, note: '原始结果过长已截断，请缩小查询范围' };
    }
    content.unshift({ type: 'text', text });
    return {
        content,
        structuredContent: structured,
        isError: false,
        ...(extraMeta ? { _meta: extraMeta } : {}),
    };
}
export function toToolError(e, extra = null) {
    const payload = {
        ok: false,
        error: {
            code: String(e?.code || (e?.http ? `HTTP_${e.http}` : 'ERROR')),
            message: String(e?.message ?? e ?? '未知错误'),
            ...(Number(e?.qqCode) ? { qqCode: Number(e.qqCode) } : {}),
            ...(e?.http ? { http: Number(e.http) } : {}),
            ...(e?.structuredExtra && typeof e.structuredExtra === 'object' ? e.structuredExtra : {}),
        },
        ...(extra && typeof extra === 'object' ? extra : {}),
    };
    return {
        content: [{ type: 'text', text: JSON.stringify(payload) }],
        structuredContent: payload,
        isError: true,
    };
}
/** roost_verify：对标 CodeHealth verify_installation 的结构化自检清单 */
export async function runVerify(mcp) {
    const cfg = mcp.currentMcpCfg();
    const hostCfg = mcp.currentHostCfg();
    const scopes = [...mcp.effectiveScopes()];
    const rt = mcp.runtime ?? {};
    const checklist = [];
    const push = (id, ok, detail, fix) => checklist.push({ id, ok: ok === true ? true : ok === 'warn' ? 'warn' : false, detail, ...(fix ? { fix } : {}) });
    const token = mcp.resolveToken();
    push('token', Boolean(token), token ? 'MCP 密钥已配置（专属或继承 host.token）' : '未设置 MCP 密钥', '在面板「外接 → MCP」生成专属密钥，或设置 host.token');
    push('scopes', scopes.includes('manage') ? 'warn' : true, `当前 MCP 权限：${scopes.join(' + ')}${scopes.includes('manage') ? '（已开 manage，可改配置与插件）' : '（manage 关闭，更安全）'}`);
    const describeList = mcp.describeMethods();
    const missingSchema = describeList.filter((m) => !m.parameters || m.parameters.type !== 'object');
    push('method_schemas', missingSchema.length === 0, `方法总数 ${describeList.length}，带对象 Schema ${describeList.length - missingSchema.length} 个`);
    const index = mcp.getIndex();
    push('blacklist', true, `默认剔除名单 ${MCP_EXCLUDED_METHODS.size} 个全部拦截（内部回执 3 / 本机桌面登录 7 / 开放平台写 3 / SVG 1）${cfg.allowExcluded ? '；注意 allowExcluded 已开启' : ''}`);
    const listed = mcp.listTools();
    const guards = mcp.lastToolGuardInfo;
    push('tools', guards.unknownTools.length ? 'warn' : true, `当前下发 ${listed.length} 个工具（toolMode=${cfg.toolMode || 'standard'}）`, guards.unknownTools.length ? `enabledTools 含无法识别的名称：${guards.unknownTools.join('、')}（请检查拼写）` : undefined);
    const online = Boolean(rt.online);
    push('gateway', online ? true : 'warn', online ? `QQ 网关在线（state=${rt.state || 'online'}）` : `QQ 网关当前离线/未就绪（state=${rt.state || 'unknown'}）`, online ? undefined : '检查 AppID/AppSecret、intents 与网关连接状态；没填凭证时收发消息会失败');
    const forwardAll = hostCfg.forwardAll !== false;
    push('forward_all', true, forwardAll
        ? 'forwardAll=true：roost_events_wait 可收到全量群消息（仍需 QQ 平台群全量消息权限与对应 intents）'
        : 'forwardAll=false：只推 @机器人 / 私聊等指向它的消息；想收全部群消息可在面板「外接」打开「推送全量群消息」');
    push('host_rpc', hostCfg.enabled ? true : true, hostCfg.enabled ? '宿主协议 /rpc 与 /mcp 同端口运行' : '只开了 MCP（/rpc 未开放，互不影响）');
    const failCount = checklist.filter((c) => c.ok === false).length;
    return { ok: failCount === 0, failCount, checklist, scopes, listedTools: listed.length, toolMode: cfg.toolMode || 'standard' };
}
/** roost_events_wait：长轮询拉取消息/通知事件（事件驱动唤醒 + 超时兜底） */
export async function runEventsWait(mcp, args = {}) {
    const bridge = mcp.bridge;
    const timeoutMs = Math.max(0, Math.min(55_000, Number(args.timeoutMs ?? 25_000) || 0));
    const limit = Math.max(1, Math.min(100, Number(args.limit) || 20));
    const sinceGiven = Number(args.since);
    let cursor = Number.isFinite(sinceGiven) && sinceGiven >= 0 ? Math.floor(sinceGiven) : Number(bridge?.seq ?? mcp.localSeq ?? 0);
    const chatIds = Array.isArray(args.chatIds) ? args.chatIds.map(String) : [];
    const kinds = Array.isArray(args.kinds) ? args.kinds.map(String) : [];
    const eventsFilter = Array.isArray(args.events) ? args.events.map(String) : [];
    const includeOutbound = args.includeOutbound === true || eventsFilter.includes('outbound');
    const deadline = Date.now() + timeoutMs;
    const collect = () => {
        let frames = [];
        let gap = null;
        if (Array.isArray(bridge?.buffer)) {
            const oldest = bridge.buffer.length ? Number(bridge.buffer[0].seq) : Number(bridge.seq || 0) + 1;
            if (cursor > 0 && cursor < oldest - 1)
                gap = { since: cursor, oldest, message: '缓冲里已经没有更早的事件了，游标已推进到当前最新' };
            frames = bridge.buffer.filter((e) => Number(e.seq) > cursor).map((e) => ({ type: 'event', ...e }));
        }
        else if (typeof bridge?.replaySince === 'function') {
            frames = bridge.replaySince(Math.max(1, cursor));
        }
        const out = [];
        let maxSeq = cursor;
        for (const f of frames) {
            if (f?.type === 'gap') {
                gap = { since: f.since, oldest: f.oldest, message: f.message };
                continue;
            }
            const seq = Number(f?.seq) || 0;
            if (seq > maxSeq)
                maxSeq = seq;
            if (f?.event === 'outbound' && !includeOutbound)
                continue;
            const data = f?.data ?? {};
            const chatId = data?.chat?.chatId ?? data?.chatId ?? '';
            const kind = data?.chat?.kind ?? data?.kind ?? '';
            if (chatIds.length && !chatIds.includes(String(chatId)))
                continue;
            if (kinds.length && !kinds.includes(String(kind)))
                continue;
            if (eventsFilter.length && !eventsFilter.includes(String(f?.event)))
                continue;
            out.push(f);
        }
        if (gap)
            maxSeq = Math.max(maxSeq, Number(bridge?.seq) || maxSeq);
        return { events: out.slice(0, limit), maxSeq, gap, hasMore: out.length > limit };
    };
    for (;;) {
        const r = collect();
        if (r.events.length || r.gap || Date.now() >= deadline || mcp.stopped) {
            return {
                ok: true,
                nextCursor: r.maxSeq,
                count: r.events.length,
                events: r.events,
                timeout: r.events.length === 0 && !r.gap,
                hasMore: r.hasMore,
                ...(r.gap ? { gap: r.gap } : {}),
            };
        }
        const remain = Math.min(1000, Math.max(20, deadline - Date.now()));
        await mcp.waitForEvent(remain);
        cursor = r.maxSeq;
    }
}
/** 参数 key 规范化：支持按方法名或工具名解析目标 */
export function resolveMethodKey(mcp, nameOrTool) {
    const name = String(nameOrTool ?? '').trim();
    const idx = mcp.getIndex();
    if (idx.byMethod.has(name))
        return name;
    if (idx.byTool.has(name))
        return idx.byTool.get(name).method;
    return name;
}
