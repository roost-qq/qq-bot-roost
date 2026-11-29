/**
 * 外部插件能力桥（协议 v2）
 * =========================
 *
 * v1 的 stdio 协议只有 msg/reply/push 三条路，外部插件拿不到内建插件
 * 手里的 ctx。这里把 ctx 的能力挂到一对通用帧上：
 *
 *   插件 → 核心：{"t":"call","id":"c1","method":"storage.get","args":["k"],"seq":3}
 *   核心 → 插件：{"t":"callRes","id":"c1","ok":true,"value":...}
 *
 * 需要「插件里的函数」反向被核心调用时（AI 工具、面板路由、定时任务、
 * 中间件），插件先登记一个回调引用 `cb:1`，核心用
 *   {"t":"invoke","id":"inv:1","ref":"cb:1","kind":"tool","args":...}
 * 调它，插件回 {"t":"invokeRes","id":"inv:1","ok":true,"value":...}。
 *
 * 所有能力都按 plugin.json 的 `capabilities` 开关放行，默认只开 core。
 * 这样市场里的第三方插件不会凭空拿到 ctx.api（任意 QQ 接口）和
 * dev（开发者后台票据）这类高危能力；我们自己的游戏插件显式声明即可。
 */
import { serializeMessage } from './protocol.js';
export const CAPABILITY_KEYS = [
    'api', 'storage', 'config', 'state', 'pages', 'tools', 'events',
    'schedule', 'push', 'prompt', 'identity', 'ledger', 'reach', 'gate',
    'delivery', 'dev', 'mail', 'ext', 'permissions', 'middleware',
    'localImage', 'all',
];
/** 把 plugin.json 的 capabilities 归一成布尔表；`all` / true 是全开快捷写法 */
export function normalizeCapabilities(raw) {
    const all = {};
    for (const k of CAPABILITY_KEYS)
        all[k] = true;
    if (raw === true || raw === 'all')
        return all;
    const out = {};
    if (Array.isArray(raw)) {
        if (raw.some((x) => String(x) === 'all'))
            return all;
        for (const k of raw) {
            const key = String(k ?? '');
            if (CAPABILITY_KEYS.includes(key))
                out[key] = true;
        }
        return out;
    }
    if (raw && typeof raw === 'object') {
        if (raw.all === true)
            return all;
        for (const [k, v] of Object.entries(raw)) {
            if (CAPABILITY_KEYS.includes(k) && v === true)
                out[k] = true;
        }
    }
    return out;
}
/** method 前缀 → 需要的 capability；core 前缀恒开 */
const CAP_PREFIXES = [
    ['storage.', 'storage'],
    ['file.', 'storage'],
    ['state.', 'state'],
    ['config.', 'config'],
    ['api', 'api'],
    ['identity.', 'identity'],
    ['ledger.', 'ledger'],
    ['reach.', 'reach'],
    ['gate.', 'gate'],
    ['delivery.', 'delivery'],
    ['dev.', 'dev'],
    ['mail.', 'mail'],
    ['ext.', 'ext'],
    ['quota.', 'push'],
    ['push.', 'push'],
    ['prompt.', 'prompt'],
    ['page.', 'pages'],
    ['route.', 'pages'],
    ['tools.', 'tools'],
    ['event.', 'events'],
    ['schedule.', 'schedule'],
    ['middleware.', 'middleware'],
];
function capOf(method) {
    for (const [prefix, cap] of CAP_PREFIXES) {
        if (method === prefix || method.startsWith(prefix))
            return cap;
    }
    return 'core';
}
const CB_REF = /^cb:[A-Za-z0-9_-]{1,64}$/;
const SAFE_NAME = /^[A-Za-z][A-Za-z0-9_]{0,63}$/;
/**
 * 通用能力代理。核心侧每个外部插件一份，生命周期与子进程一致。
 */
export class ExternalBridge {
    constructor({ id, caps, ctx, dataDir, send, log, msgOf, seqOf, subscribeMessage }) {
        this.id = id;
        this.caps = caps;
        this.ctx = ctx;
        this.dataDir = dataDir;
        this.send = send;
        this.log = log;
        this.msgOf = msgOf;
        this.seqOf = seqOf;
        this.subscribeMessage = subscribeMessage;
        this.callbacks = new Map(); // cb:1 -> kind
        this.invokes = new Map(); // inv:1 -> { resolve, reject, timer, msg, next }
        this.eventOffs = [];
        this.teardownOffs = [];
        this.invokeSeq = 0;
        this.closed = false;
    }
    #require(cap) {
        // core 是协议基础能力，不进 capabilities 白名单也恒开
        if (cap !== 'core' && !this.caps[cap]) {
            const e = new Error(`插件未声明 capability "${cap}"，无法调用该能力`);
            e.code = 'CAP_DENIED';
            throw e;
        }
    }
    #msg(env) {
        const msg = env?.seq ? this.msgOf(env.seq) : null;
        if (!msg) {
            const e = new Error('该能力需要一条在途消息上下文（msg seq）');
            e.code = 'NO_MSG_CONTEXT';
            throw e;
        }
        return msg;
    }
    #cb(args, index = 0) {
        const ref = String(args?.[index] ?? '');
        if (!CB_REF.test(ref))
            throw new Error(`回调引用非法：${ref || '(空)'}`);
        return ref;
    }
    #member(obj, name) {
        if (!obj || !SAFE_NAME.test(name))
            throw new Error(`成员名非法：${name}`);
        const v = obj[name];
        if (v === undefined || v === null)
            throw new Error(`能力不存在：${name}`);
        return v;
    }
    /** 处理一条 {"t":"call"} 帧，返回给插件的 value（可 JSON 序列化） */
    async call(frame) {
        if (this.closed)
            throw new Error('插件能力桥已关闭');
        const method = String(frame?.method ?? '');
        const args = Array.isArray(frame?.args) ? frame.args : [];
        const env = { seq: Number(frame?.seq) || 0, frame };
        this.#require(capOf(method));
        // ---- 内存状态（跨热重载保留，见 ctx.state） ----
        if (method === 'state.get')
            return this.ctx.state?.[String(args[0])];
        if (method === 'state.set') {
            this.ctx.state[String(args[0])] = args[1];
            return true;
        }
        if (method === 'state.delete') {
            const had = Object.prototype.hasOwnProperty.call(this.ctx.state ?? {}, String(args[0]));
            if (this.ctx.state)
                delete this.ctx.state[String(args[0])];
            return had;
        }
        // ---- 持久化 KV ----
        if (method === 'storage.get')
            return this.ctx.storage.get(String(args[0]), args[1]);
        if (method === 'storage.set') {
            await this.ctx.storage.set(String(args[0]), args[1]);
            return true;
        }
        if (method === 'storage.delete') {
            await this.ctx.storage.delete(String(args[0]));
            return true;
        }
        if (method === 'storage.keys')
            return Object.keys(await this.ctx.storage.all());
        if (method === 'storage.flush') {
            await this.ctx.storage.flush();
            return true;
        }
        // ---- 配置 ----
        if (method === 'config.get')
            return this.ctx.config;
        if (method === 'config.set')
            return this.ctx.setConfig(args[0] ?? {});
        // ---- 原始 QQ 接口 / Markdown 工具 ----
        if (method === 'api') {
            const fn = this.#member(this.ctx.api, String(args[0]));
            if (typeof fn !== 'function')
                throw new Error(`${args[0]} 不是可调用函数`);
            return fn.apply(this.ctx.api, args.slice(1));
        }
        if (method === 'md') {
            const fn = this.#member(this.ctx.md, String(args[0]));
            if (typeof fn !== 'function')
                throw new Error(`${args[0]} 不是可调用函数`);
            return fn.apply(this.ctx.md, args.slice(1));
        }
        // ---- 权限 ----
        if (method === 'permission.levelOf')
            return this.ctx.levelOf(this.#msg(env), args[0]);
        if (method === 'permission.can')
            return this.ctx.can(this.#msg(env), args[0] ?? 'admin');
        if (method === 'permission.isOwner')
            return this.ctx.isOwner(args[0]);
        if (method === 'permission.isGroupAdmin')
            return this.ctx.isGroupAdmin(args[0], args[1]);
        if (method === 'permission.scopeOf')
            return this.ctx.scopeOf(this.#msg(env));
        if (method === 'permission.level')
            return this.ctx.level(Number(args[0]) || 0);
        if (method === 'permission.defineLevels')
            return this.ctx.defineLevels(args[0] ?? {});
        // ---- 身份 / 账本 / 可达性 / 闸 / 投递 / 开发者后台 / 邮件 / DSH 扩展 ----
        if (method.startsWith('identity.')) {
            return this.#callFacade(this.ctx.identity, method.slice(9), args, env);
        }
        if (method.startsWith('ledger.')) {
            return this.#callFacade(this.ctx.ledger, method.slice(7), args, env);
        }
        if (method.startsWith('reach.')) {
            return this.#callFacade(this.ctx.reach, method.slice(6), args, env);
        }
        if (method.startsWith('gate.')) {
            return this.#callFacade(this.ctx.gate, method.slice(5), args, env);
        }
        if (method.startsWith('delivery.')) {
            return this.#callFacade(this.ctx.delivery, method.slice(9), args, env);
        }
        if (method.startsWith('dev.')) {
            return this.#callFacade(this.ctx.dev, method.slice(4), args, env);
        }
        if (method.startsWith('mail.')) {
            return this.#callFacade(this.ctx.mail, method.slice(5), args, env);
        }
        if (method.startsWith('ext.')) {
            return this.#callFacade(this.ctx.ext, method.slice(4), args, env);
        }
        // ---- 主动发送 / 额度 / 多轮 ----
        if (method === 'push.send') {
            return this.ctx.push(String(args[0]), String(args[1] ?? ''), args[2] ?? {});
        }
        if (method === 'push.isSticky')
            return this.ctx.isSticky(String(args[0]));
        if (method === 'quota.left')
            return this.ctx.quotaLeft(String(args[0]), args[1] ?? 'group');
        if (method === 'prompt.ask') {
            const answer = await this.ctx.prompt(this.#msg(env), args[0], args[1] ?? {});
            return answer ? serializeMessage(answer) : null;
        }
        if (method === 'prompt.wait') {
            const answer = await this.ctx.wait(this.#msg(env), args[0] ?? {});
            return answer ? serializeMessage(answer) : null;
        }
        if (method === 'prompt.cancel') {
            this.ctx.cancelWait(this.#msg(env));
            return true;
        }
        // ---- 面板 ----
        if (method === 'dashboard.set')
            return this.ctx.setDashboard(args[0] ?? {});
        if (method === 'page.register')
            return this.ctx.registerPage(args[0] ?? {});
        if (method === 'route.register') {
            const ref = this.#cb(args, 2);
            this.callbacks.set(ref, 'route');
            const handler = async (req) => {
                const payload = {
                    method: String(args[0]),
                    pattern: String(args[1]),
                    query: req?.query ?? {},
                    params: req?.params ?? {},
                    body: req?.body ?? null,
                    headers: req?.headers ?? {},
                };
                const r = await this.invoke(ref, { kind: 'route', ...payload });
                if (!r.ok)
                    throw new Error(r.error || '面板路由处理失败');
                const v = r.value;
                if (v && typeof v === 'object' && '__status' in v) {
                    return req?.json ? req.json(Number(v.__status), v.data ?? null) : v.data ?? null;
                }
                return v ?? null;
            };
            return this.ctx.registerRoute(String(args[0]), String(args[1]), handler);
        }
        // ---- AI 工具 ----
        if (method === 'tools.register') {
            const spec = { ...(args[0] ?? {}) };
            const ref = this.#cb([spec.execute], 0);
            delete spec.execute;
            this.callbacks.set(ref, 'tool');
            const tool = {
                ...spec,
                execute: async (toolArgs, call) => {
                    const r = await this.invoke(ref, {
                        kind: 'tool',
                        args: toolArgs ?? {},
                        call: {
                            chatId: call?.chatId ?? '',
                            userId: call?.userId ?? '',
                            userName: call?.userName ?? '',
                            kind: call?.kind ?? '',
                            scope: call?.scope ?? '',
                        },
                    });
                    if (!r.ok)
                        throw new Error(r.error || '工具执行失败');
                    return r.value;
                },
            };
            const off = this.ctx.registerTool(tool);
            this.teardownOffs.push(off);
            return true;
        }
        if (method === 'tools.list')
            return this.ctx.tools(args[0] ?? {});
        if (method === 'tools.call') {
            const opts = { ...(args[2] ?? {}) };
            if (env.seq)
                opts.msg = this.msgOf(env.seq);
            const out = await this.ctx.callTool(String(args[0]), args[1] ?? {}, opts);
            return out ?? null;
        }
        // ---- 事件 / 定时 / 中间件 ----
        if (method === 'event.subscribe') {
            const event = String(args[0]);
            if (event === 'message') {
                this.subscribeMessage?.(true);
                return true;
            }
            this.ctx.on(event, (msg) => {
                this.send({
                    t: 'event',
                    name: event,
                    seq: this.seqOf?.(msg) ?? 0,
                    msg: serializeMessage(msg),
                });
            });
            return true;
        }
        if (method === 'schedule.add') {
            const ref = this.#cb(args, 2);
            const name = String(args[0]);
            const everyMs = Number(args[1]) || 60_000;
            this.callbacks.set(ref, 'schedule');
            const off = this.ctx.schedule(name, everyMs, async () => {
                try {
                    await this.invoke(ref, { kind: 'schedule', name, at: Date.now() });
                }
                catch (e) {
                    this.log.warn(`定时任务 ${name} 回调失败: ${e.message}`);
                }
            });
            this.teardownOffs.push(off);
            return true;
        }
        if (method === 'middleware.use') {
            const ref = this.#cb(args, 1);
            const name = String(args[0]);
            this.callbacks.set(ref, 'middleware');
            this.ctx.use(name, async (c, next) => {
                const msg = c?.msg;
                try {
                    await this.invoke(ref, {
                        kind: 'middleware',
                        name,
                        msg: msg ? serializeMessage(msg) : {},
                        seq: this.seqOf?.(msg) ?? 0,
                    }, { msg, next });
                }
                catch (e) {
                    this.log.warn(`中间件 ${name} 回调失败，放行消息: ${e.message}`);
                    await next().catch(() => { });
                }
            });
            return true;
        }
        if (method === 'middleware.next') {
            const p = this.invokes.get(String(args[0]));
            if (!p)
                throw new Error(`未知的 invoke id：${args[0]}`);
            p.nextDone = true;
            if (typeof p.next === 'function')
                await p.next();
            return true;
        }
        const e = new Error(`未知的外部插件能力：${method}`);
        e.code = 'UNKNOWN_METHOD';
        throw e;
    }
    async #callFacade(facade, name, args, env) {
        if (!facade)
            throw new Error('当前环境不支持该能力');
        if (name === 'configured' || name === 'available')
            return Boolean(facade[name]);
        const fn = this.#member(facade, name);
        if (typeof fn !== 'function')
            throw new Error(`${name} 不是可调用函数`);
        return fn.apply(facade, args);
    }
    /**
     * 调插件里的回调，等 invokeRes。
     * `next` 只给中间件用：插件显式回 call(middleware.next) 才放行。
     */
    invoke(ref, payload, { msg = null, next = null, timeoutMs = 15000 } = {}) {
        if (!this.callbacks.has(ref)) {
            return Promise.resolve({ ok: false, error: `未登记的回调：${ref}` });
        }
        const id = `inv:${++this.invokeSeq}`;
        return new Promise((resolve, reject) => {
            const timer = setTimeout(() => {
                const p = this.invokes.get(id);
                this.invokes.delete(id);
                if (p?.next && !p.nextDone)
                    p.next().catch(() => { }); // 超时放行，别把整条消息链卡死
                reject(new Error(`插件回调 ${ref} 超时（${timeoutMs}ms）`));
            }, timeoutMs);
            timer.unref?.();
            this.invokes.set(id, { resolve, reject, timer, msg, next, nextDone: false });
            const ok = this.send({ t: 'invoke', id, ref, ...payload });
            if (!ok) {
                clearTimeout(timer);
                this.invokes.delete(id);
                reject(new Error('插件进程已退出'));
            }
        });
    }
    handleInvokeRes(o) {
        const p = this.invokes.get(String(o?.id ?? ''));
        if (!p)
            return;
        clearTimeout(p.timer);
        this.invokes.delete(String(o.id));
        if (o.ok === false)
            p.resolve({ ok: false, error: String(o.error ?? '插件回调失败') });
        else
            p.resolve({ ok: true, value: o.value ?? null });
    }
    /** invoke 上下文里发的 reply / push：找到当时那条消息，走内建 msg 的完整能力 */
    replyTo(invokeId, o) {
        const p = this.invokes.get(String(invokeId));
        if (!p || !p.msg)
            return false;
        if (o.imagePath)
            p.msg.replyImage(o.imagePath, { local: true });
        else if (o.imageBase64)
            p.msg.replyImageBuffer(Buffer.from(String(o.imageBase64), 'base64'));
        else if (o.image)
            p.msg.replyImage(String(o.image));
        else if (o.text)
            p.msg.reply(String(o.text));
        return true;
    }
    dispose() {
        this.closed = true;
        for (const p of this.invokes.values()) {
            clearTimeout(p.timer);
            p.reject(new Error('插件已卸载'));
        }
        this.invokes.clear();
        for (const fn of this.eventOffs.splice(0)) {
            try {
                fn?.();
            }
            catch { }
        }
        for (const fn of this.teardownOffs.splice(0)) {
            try {
                if (typeof fn === 'function')
                    fn();
            }
            catch { }
        }
        this.callbacks.clear();
    }
}
