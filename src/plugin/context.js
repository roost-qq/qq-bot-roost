import fs from 'node:fs/promises';
import path from 'node:path';
import { createLogger } from '../logger.js';
import { scopeOf, LEVEL, NO_PERM, levelName } from '../roles.js';
import { md } from '../markdown.js';
import { normalizeDashboard } from './dashboard.js';
import { createToolCaller } from './tools.js';
import { createMailApi, sharedMail } from '../mail/service.js';
import { wrapApiForLedger } from './api-record.js';
import { pushRich } from './push-rich.js';
import { getDevPlatform } from '../host/dev.js';
import { resolveCommandName } from './manifest.js';
import { upsertPerson, filterPeople, sortPeople, isUinQuery, isOpenidQuery } from '../people-search.js';
/**
 * 给插件的账本视图：**只有读方法**。
 *
 * 为什么包一层而不是直接给 `ledger` 实例：`append()` 一暴露，插件就能往账本里
 * 塞一条「用户没说过的话」，而账本的价值恰恰在于「它是原始事实」。
 * 包一层之后插件想存自己的东西只能走 `ctx.storage`，边界清楚。
 *
 * 用 `Object.freeze` 而不是私有字段：这层是防误用，不是防恶意代码
 * （插件本来就在同进程里跑，真想绕过谁也拦不住）。所以选最轻的方式。
 */
function readOnlyLedger(ledger) {
    return Object.freeze({
        /**
         * 某会话最近 N 条（正序）。`beforeSeq` 游标翻页，`offset` 页码翻页。
         *
         * `withPeople: true` 会把发言人拆成 `author_nickname` / `author_card` /
         * `author_avatar` 三列（读的是报文里的 `payload.author`）。面板列表
         * 默认要这个——一串 openid 谁也认不出来。
         */
        recent: (opts) => ledger.recent(opts),
        /** 以某条为锚点取前后邻文，`unknown` 时间的锚点返回空 */
        timeline: (opts) => ledger.timeline(opts),
        /**
         * 按官方引用索引 `msg_idx` 查被引用的那条（带 `msgId`）。
         * 兼容层回放历史时用它把 `ref_msg_idx` 换成 msg_id —— 被引用的那条
         * 常常不在当前返回的那一批里。
         */
        byMsgIdx: (msgIdx) => ledger.byMsgIdx(msgIdx),
        /** 按事件 id 取一条完整记录（含原始 payload 之外的字段） */
        get: (id) => ledger.get(id),
        /** 总量、时间范围、未解析引用数、保留天数 */
        stats: () => ledger.stats(),
        /**
         * 检索。参数见 `src/ledger.js` 的 `search()`：
         * `{ terms, mode, openids, name, chatId, kind, since, beforeSeq, limit, withPeople }`。
         *
         * 插件拿它做「这个人说过什么」「这个群最近谁在聊」。**`withPeople` 默认 true**，
         * 所以要昵称/头像的调用方不用额外传。
         */
        search: (opts) => ledger.search(opts),
        /**
         * 某个人最近 N 条（不分会话）。
         *
         * 和 `search({openids:[id]})` 的区别：这个按 `at` 倒序取最新，不套 LIKE，
         * 而且**不返回作者三列**（本来就是他自己的记录，再拆一遍浪费）。
         * 做「信息卡」时和 `ctx.people()` 的档案配合用。
         */
        byUser: (opts) => ledger.byUser(opts),
        /** 某会话一共多少条（面板算总页数用） */
        countOf: (opts) => ledger.countOf(opts),
        /**
         * 某会话最近 N 条**带原始报文**的历史（`payload` 一起返回）。
         *
         * 和 `recent()` 的差别：`recent()` 只给 `content`，图片/语音/引用全丢；这里能把
         * `payload.attachments` 还原成消息段，用于「模拟历史消息接口」——OneBot 兼容层和
         * yunzai-compat（锅巴「消息记录」页）都靠它。
         *
         * `beforeSeq` 是账本自己的 `seq`（数字），拿上一条记录的 `seq` 当游标往后翻。
         * 返回按时间正序（旧 → 新）。
         */
        history: (opts) => ledger.history(opts),
    });
}
/**
 * 给插件的闸视图：只能动**会话级**，动不了全局和这只鸟。
 *
 * 为什么这样切：`setGlobal` 是「把整个进程停掉」，`setBot` 是「把这只鸟停掉」，
 * 两个都是运维动作，出了事要从面板确认（那儿有原因、有「谁改的」）。
 * 插件能停的只有自己正在处理的这个会话——那本来就是它职责范围内的事。
 *
 * `by` 记成 `plugin:<id>`，面板上一眼能看出是哪个插件停的。
 */
/**
 * 给插件的投递账本视图：**只能标记失败，不能标记成功**。
 *
 * 为什么只给 `fail`：`settle(requestId, 'sent')` 一暴露，插件就能把一条
 * 根本没发出去的消息标成「已发送」——而账本的全部价值就是「记录的事实」。
 * 插件唯一正当的需求是「这段我不发了」，所以只给这一个动作。
 */
function readOnlyDelivery(ledger) {
    return Object.freeze({
        /** 标记这条没发出去（截断、被跳过），允许以后重试 */
        fail: (requestId, code = 'plugin') => ledger.settle(String(requestId ?? ''), 'failed', { code }),
        /** 查一条（只读） */
        get: (requestId) => ledger.get(requestId),
    });
}
/**
 * 给插件的身份对照视图：**只读，而且默认就是「这只鸟」。**
 *
 * 为什么不给 `bind` / `unbind`：绑定是「管理员指认谁是谁」的动作，
 * 写错一次就是别人的记忆被读进这个会话。这种事只能从面板做，
 * 那里有记录、有「谁改的」。插件需要的只是**查**。
 *
 * `botId` 默认取 `paths.id`，插件不用自己传——它只会为这一只鸟服务。
 * 想查别的机器人的记录（做迁移类工具时）可以显式传第二个参数。
 *
 * 返回值里 `uin` 为空串 = 没绑定。要「没绑就提示管理员」用 `requireOpenid()`，
 * 它会抛 `IDENTITY_UNBOUND`，`err.message` 可以直接回给用户。
 */
function readOnlyIdentity(store, botId) {
    if (!store)
        return null;
    const bot = String(botId ?? '');
    return Object.freeze({
        /** 这个号码有没有有效绑定 */
        has: (kind, uin) => store.has(kind, uin),
        /** QQ号 → 这只鸟下的 openid（没绑返回空串） */
        openidOf: (uin, forBot = bot) => store.openidOf(forBot, uin),
        /** 群号 → 这只鸟下的 group_openid */
        groupOpenidOf: (groupUin, forBot = bot) => store.groupOpenidOf(forBot, groupUin),
        /** 同 `openidOf`，但没绑定就抛 `IDENTITY_UNBOUND` */
        requireOpenid: (opts = {}) => store.requireOpenid({ botId: bot, ...opts }),
        /** openid → QQ号（不限机器人，反查用） */
        uinOf: (openid) => store.uinOf(openid),
        /** group_openid → 群号 */
        groupUinOf: (groupOpenid) => store.groupUinOf(groupOpenid),
        /** openid → `{ uin, identityId }`，没绑返回 null */
        resolveUser: (openid, forBot = bot) => store.resolveUser(forBot, openid),
        resolveGroup: (groupOpenid, forBot = bot) => store.resolveGroup(forBot, groupOpenid),
        /**
         * 读旧记忆的备用键：号码 + 这个号码名下所有 openid。
         * `current` 传当前已经在读的键，会被排除掉。
         */
        aliasesOf: (kind, uin, current = '') => store.aliasesOf(kind, uin, current),
    });
}
function readOnlyGate(gate, pluginId) {
    const by = `plugin:${pluginId}`;
    return Object.freeze({
        /** 能不能对某个会话说话（含原因） */
        check: (chatId) => gate.check(chatId),
        /** 这只鸟的闸状态（同步，不读盘） */
        peek: () => gate.peek(),
        /** 静默一段时间（毫秒）；`<= 0` 表示解除 */
        silence: (chatId, ms) => gate.setSilence(chatId, ms, { by }),
        /** 暂停 / 恢复一个会话 */
        pauseChat: (chatId, paused) => gate.setChat(chatId, paused, { by }),
    });
}
/**
 * 全局注册表：所有插件注册的命令、事件监听、AI 工具都放这里。
 * 重载插件时按 pluginId 精确清除，互不影响。
 */
export class Registry {
    constructor() {
        this.commands = new Map(); // name -> { pluginId, desc, usage, admin, handler }
        this.listeners = new Map(); // eventName -> [{ pluginId, handler }]
        // pluginId -> { id, title, desc, sections: [{ title, items: [{ text, desc, isCommand }] }] }
        this.menus = new Map();
        /**
         * AI 可调用工具：name -> entry。
         *
         * 为什么按工具名而不是按插件索引：模型只认工具名，调用时也只给名字，
         * 按名直查是 O(1)；重名必须当场报错，否则模型会调到一个「不知道谁的」
         * 同名工具，出问题极难排查。
         */
        this.tools = new Map();
    }
    clearPlugin(id) {
        for (const [name, entry] of this.commands) {
            if (entry.pluginId === id)
                this.commands.delete(name);
        }
        for (const [event, list] of this.listeners) {
            const kept = list.filter((l) => l.pluginId !== id);
            if (kept.length)
                this.listeners.set(event, kept);
            else
                this.listeners.delete(event);
        }
        this.menus.delete(id);
        for (const [name, entry] of this.tools) {
            if (entry.pluginId === id)
                this.tools.delete(name);
        }
    }
    /** 取（或建）某插件的菜单 */
    ensureMenu(pluginId, meta = {}) {
        if (!this.menus.has(pluginId)) {
            this.menus.set(pluginId, {
                id: pluginId,
                title: meta.name ?? pluginId,
                desc: meta.description ?? '',
                version: meta.version ?? '',
                sections: [],
            });
        }
        const m = this.menus.get(pluginId);
        // 元信息可能后到，补一下
        if (meta.name)
            m.title = meta.name;
        if (meta.description)
            m.desc = meta.description;
        if (meta.version)
            m.version = meta.version;
        return m;
    }
    /** 往某插件的菜单里加一组条目 */
    addMenuSection(pluginId, meta, title, items) {
        const menu = this.ensureMenu(pluginId, meta);
        const name = title || '其它';
        let sec = menu.sections.find((x) => x.title === name);
        if (!sec) {
            sec = { title: name, items: [] };
            menu.sections.push(sec);
        }
        for (const it of items) {
            const text = typeof it === 'string' ? it : it.text ?? it.cmd ?? '';
            if (!text)
                continue;
            sec.items.push({
                text,
                desc: (typeof it === 'object' && it.desc) || '',
                isCommand: Boolean(typeof it === 'object' && it.cmd) || false,
                admin: Boolean(typeof it === 'object' && it.admin),
                globalAdmin: Boolean(typeof it === 'object' && it.globalAdmin),
                ownerOnly: Boolean(typeof it === 'object' && it.ownerOnly),
            });
        }
        return sec;
    }
    /** 该插件是否提供了菜单（有命令也算） */
    hasMenu(pluginId) {
        const m = this.menus.get(pluginId);
        return Boolean(m && m.sections.some((s) => s.items.length));
    }
    /**
     * 本地插件注册命令：撞名自动改名（与 decl 预检共用 resolveCommandName）。
     *
     * 严格路径 `addCommand()` 仍保留——内核命令、外接命令的定制注册都走它，
     * 它们要么必须硬占位（内核），要么自带更细的 namespace/desc 逻辑（ext）。
     * 只有插件的 `ctx.command()` 走这条自动避让路径。
     *
     * @returns {{name:string, from:string}} 实际注册名与原名（没改名时 from 为空）
     */
    addCommandAuto(pluginId, name, meta, handler) {
        const r = resolveCommandName(pluginId, name, (n) => this.commands.has(n));
        if (!r)
            throw new Error(`命令 "${name}" 与已有命令冲突，自动改名也失败（试到 -99 仍被占）`);
        /** usage / pattern / desc 跟着实际名走，否则菜单显示原名、用户照着发就撞回旧命令 */
        const m = { ...(meta ?? {}) };
        if (r.from) {
            /** usage 形如 `/reset [目标]`：保留头上的命令前缀（/ 或 !），参数部分原样接上 */
            const original = String(m.usage ?? '').trim();
            const prefix = original.match(/^[^/!\p{L}\p{N}]*[/!]?/u)?.[0] || '/';
            const rest = original.replace(/^[^/!\p{L}\p{N}]*\S+\s*/u, '');
            m.usage = `${prefix}${r.name}${rest ? ` ${rest}` : ''}`.slice(0, 120);
            /** pattern 形如 `reset <目标...>`：只换第一个词，保留参数提示 */
            const parts = String(m.pattern ?? r.name).trim().split(/\s+/);
            m.pattern = [r.name, ...parts.slice(1)].join(' ');
            const note = `原名 /${r.from}，与已有命令重名`;
            m.desc = (m.desc ? `${note} · ${m.desc}` : note).slice(0, 120);
        }
        this.addCommand(pluginId, r.name, m, handler);
        return r;
    }
    addCommand(pluginId, name, meta, handler) {
        const key = name.toLowerCase();
        if (this.commands.has(key)) {
            const owner = this.commands.get(key).pluginId;
            throw new Error(`命令 "${name}" 已被插件 ${owner} 注册`);
        }
        this.commands.set(key, { pluginId, name: key, ...meta, handler });
        /**
         * 命令自动进菜单。分组默认是「指令」，可以用 `meta.section` 指定。
         *
         * 内核的十几个命令全靠这个分到「基础 / 管理 / 其它」三组——
         * 不然 `/help` 主菜单会把它们全部平铺出来，二十多行，
         * 在手机上要滑两屏才看得完。
         *
         * `hidden` 是给别名用的：别名要能直呼，但不该在菜单里和主名并列出现。
         */
        if (meta.hidden === true)
            return;
        this.addMenuSection(pluginId, { name: meta.plugin }, meta.section ?? '指令', [
            {
                cmd: meta.pattern ?? key,
                desc: meta.desc ?? '',
                admin: meta.admin,
                globalAdmin: meta.globalAdmin,
                ownerOnly: meta.ownerOnly,
            },
        ]);
    }
    addListener(pluginId, event, handler) {
        if (!this.listeners.has(event))
            this.listeners.set(event, []);
        this.listeners.get(event).push({ pluginId, handler });
    }
    /**
     * 注册一个 AI 可调用的工具。
     *
     * @param {string} pluginId
     * @param {object} meta { name, description, parameters, ownerOnly, admin, timeoutMs, hidden }
     * @param {(args:object, callCtx:object)=>any} handler
     */
    addTool(pluginId, meta, handler) {
        const name = String(meta?.name ?? '').trim();
        if (!name)
            throw new Error('工具缺少 name');
        if (this.tools.has(name)) {
            const owner = this.tools.get(name).pluginId;
            throw new Error(owner === pluginId
                ? `工具 "${name}" 在本插件里重复注册`
                : `工具 "${name}" 已被插件 ${owner} 注册`);
        }
        this.tools.set(name, {
            pluginId,
            pluginName: meta?.pluginName ?? pluginId,
            name,
            description: String(meta?.description ?? '').trim(),
            parameters: meta?.parameters ?? { type: 'object', properties: {} },
            handler,
            ownerOnly: Boolean(meta?.ownerOnly),
            admin: Boolean(meta?.admin),
            timeoutMs: Number(meta?.timeoutMs) > 0 ? Number(meta.timeoutMs) : 0,
            hidden: Boolean(meta?.hidden),
        });
        return this.tools.get(name);
    }
    removeTool(pluginId, name) {
        const e = this.tools.get(name);
        if (e && e.pluginId === pluginId)
            this.tools.delete(name);
    }
    getTool(name) {
        return this.tools.get(String(name ?? '').trim()) ?? null;
    }
    /**
     * 可对外暴露的工具描述（**不含 handler**）。
     *
     * 为什么不返回 entry 本体：这些描述会原样交给模型服务商，
     * 带上函数引用既没法序列化，也等于把内部实现递出去。
     */
    listTools({ includeHidden = false } = {}) {
        const out = [];
        for (const e of this.tools.values()) {
            if (e.hidden && !includeHidden)
                continue;
            out.push({
                name: e.name,
                description: e.description,
                parameters: e.parameters,
                pluginId: e.pluginId,
                pluginName: e.pluginName,
                ownerOnly: e.ownerOnly,
                admin: e.admin,
            });
        }
        return out;
    }
}
/** 每个插件一个简单的 JSON 键值存储，游戏存档之类可以直接用 */
export class PluginStorage {
    /** @param {string} file 该插件在该机器人下的存档文件 */
    constructor(file) {
        this.file = file;
        this.data = null;
        this.dirty = false;
        this.timer = null;
        /** key -> 该 key 的更新队列尾，保证 update() 串行 */
        this.locks = new Map();
        this.loading = null;
    }
    async #load() {
        if (this.data)
            return this.data;
        // 并发保护：多个命令同时进来时，只读一次文件。
        // 不加这个的话，每个调用都会 await readFile 然后各自赋值 this.data，
        // 后赋值的覆盖前面的，写到不同对象上 → 丢数据。
        if (!this.loading) {
            this.loading = (async () => {
                try {
                    this.data = JSON.parse(await fs.readFile(this.file, 'utf8'));
                }
                catch {
                    this.data = {};
                }
            })();
        }
        await this.loading;
        return this.data;
    }
    async get(key, fallback = undefined) {
        const d = await this.#load();
        return key in d ? d[key] : fallback;
    }
    /**
     * 原子更新：对同一个 key 的「读-改-写」串行执行，避免并发覆盖。
     *
     * 为什么需要：直接 get → 改 → set 在并发下会丢更新。
     * 比如玩家连发 /签到 和 /喂食，两条命令都读到同一份旧数据，
     * 后写入的会把前一条的结果盖掉。用 update 就不会。
     *
     *   await ctx.storage.update('user:123', (p) => {
     *     p.points += 10;        // 直接改传入的对象，或返回新对象
     *     return p;              // 返回 undefined 表示不写入
     *   });
     *
     * @param {string} key
     * @param {(cur:any)=>any} fn 拿到当前值，返回新值；返回 undefined 则不写入
     * @param {any} [fallback] key 不存在时传给 fn 的初始值
     */
    async update(key, fn, fallback = undefined) {
        const prev = this.locks.get(key) ?? Promise.resolve();
        const task = prev.then(async () => {
            const d = await this.#load();
            const cur = key in d ? d[key] : fallback;
            const val = await fn(cur);
            // undefined / null 都表示「这次不写入」，保持原值
            if (val !== undefined && val !== null) {
                d[key] = val;
                this.#scheduleSave();
            }
            return d[key];
        });
        // 排队用的一条链：前一个失败也不能卡住后面的，所以吞掉错误
        const tail = task.catch(() => { });
        this.locks.set(key, tail);
        // 队列跑完就清掉，避免 key 多了内存堆积
        tail.then(() => {
            if (this.locks.get(key) === tail)
                this.locks.delete(key);
        });
        return task;
    }
    async set(key, value) {
        const d = await this.#load();
        d[key] = value;
        this.#scheduleSave();
    }
    async delete(key) {
        const d = await this.#load();
        delete d[key];
        this.#scheduleSave();
    }
    async all() {
        return { ...(await this.#load()) };
    }
    #scheduleSave() {
        this.dirty = true;
        if (this.timer)
            return;
        this.timer = setTimeout(async () => {
            this.timer = null;
            if (!this.dirty)
                return;
            this.dirty = false;
            await fs.mkdir(path.dirname(this.file), { recursive: true });
            await fs.writeFile(this.file, JSON.stringify(this.data, null, 2), 'utf8');
        }, 300);
    }
    async flush() {
        if (this.timer) {
            clearTimeout(this.timer);
            this.timer = null;
        }
        if (!this.dirty)
            return;
        this.dirty = false;
        await fs.mkdir(path.dirname(this.file), { recursive: true });
        await fs.writeFile(this.file, JSON.stringify(this.data, null, 2), 'utf8');
    }
}
/**
 * 插件上下文：插件能用的全部能力都在这里，不暴露内部实现。
 */
export function createContext({ meta, paths, registry, api, cfg, config, configStore, groups, roles, levels, outbound, session, pipeline, reach, ledger, gate, delivery, identity, isOwner, pages = null, routes = null, state = null, extBridge = null, peopleList = null }) {
    const id = meta.id;
    // 日志 tag 带机器人 id，多机器人下同名插件的日志不会串
    const logger = createLogger(`plugin:${paths?.id ?? '-'}:${id}`);
    const disposers = [];
    // 先占位，保证即使插件没注册任何命令，菜单里也有它的条目
    registry.ensureMenu(id, meta);
    // 面板「运行数据」：插件用 ctx.setDashboard() 推的最后一份
    let dashboardCache = null;
    /**
     * 人物档案：三个来源合成一份，**口径与宿主面板 `/api/people/search` 一致**。
     *
     * 为什么插件需要它：官方没有好友列表接口，`RoostMessage` 里也只有发言人的
     * 昵称。要做「联系人 / 群成员 / 信息卡」，必须自己从三处拼——
     *
     *   ① `identity`：面板绑过的号码与人工备注。名字最可信，但只有绑过的人有；
     *   ② `recent`（`peopleList`，bot 内存里最近 200 个说话的人）：
     *      带 `avatar` / `card`（群名片）/ `nickname`，是头像的唯一来源；
     *   ③ `ledger.search`：账本里的历史残影，只在前两处都给不出名字时兜底。
     *
     * 顺序不能换：`upsertPerson` 是「先到先得」，人工备注名必须压过报文昵称。
     *
     * 三个都是**只读**的：插件能查人，但改不了「谁是谁」。绑定只能从面板做。
     */
    const buildPeople = async ({ q = '', limit = 200 } = {}) => {
        const bot = String(paths?.id ?? '');
        const lim = Math.min(Math.max(Number(limit) || 200, 1), 500);
        const map = new Map();
        /* ① 绑定表 */
        try {
            for (const rec of (await identity?.list?.('user')) ?? []) {
                const claims = (Array.isArray(rec.claims) ? rec.claims : []).filter((c) => c.state === 'active');
                const mine = claims.find((c) => String(c.botId) === bot) ?? claims[0];
                if (!mine?.openid)
                    continue;
                const hit = upsertPerson(map, mine.openid, {
                    uin: String(rec.uin ?? ''),
                    name: String(rec.name ?? ''),
                    note: String(rec.note ?? ''),
                }, 'identity');
                if (hit)
                    hit.bound = true;
            }
        }
        catch { /* 身份表没载入就跳过，后两个来源还在 */ }
        /* ② 最近说过话的人 */
        for (const p of peopleList?.(200) ?? []) {
            upsertPerson(map, p.openid, {
                uin: String(p.uin ?? ''),
                card: String(p.card ?? ''),
                nickname: String(p.nickname ?? ''),
                avatar: String(p.avatar ?? ''),
                ...(p.name ? { name: String(p.name) } : {}),
            }, 'recent');
        }
        /* ③ 账本兜底：**按名字/号码在前两处都搜不到**时才翻账本 */
        try {
            /**
             * 条件是「搜了但没结果」，不是「表是空的」——
             * 表里有 5 个最近说话的人、要找的那个只在 7 天前的账本里，
             * 按「表空」判就永远兜不到底了。
             *
             * 三种查询词走三条路，**不能一律 `name`**：`name` 搜的是发言人名字，
             * 拿 QQ 号当名字去 LIKE 永远查不到。号码要先经绑定表换成 openid。
             *
             * `ledger.search` 是 async，**必须 await**：直接 `for (const r of promise)`
             * 会抛「not iterable」，被下面的 catch 吞掉，表现为「账本兜底静默失效」。
             */
            if (q && filterPeople([...map.values()], q).length === 0) {
                let rows = [];
                if (isUinQuery(q)) {
                    const opid = String(identity?.openidOf?.(bot, q) ?? '');
                    if (opid)
                        rows = (await ledger?.search?.({ openids: [opid], limit: 50 })) ?? [];
                }
                else if (isOpenidQuery(q)) {
                    rows = (await ledger?.search?.({ openids: [q], limit: 5 })) ?? [];
                }
                else {
                    rows = (await ledger?.search?.({ name: q, limit: 50 })) ?? [];
                }
                for (const r of rows) {
                    upsertPerson(map, r.userId, {
                        name: String(r.userName ?? ''),
                        card: String(r.card ?? ''),
                        nickname: String(r.nickname ?? ''),
                        avatar: String(r.avatar ?? ''),
                    }, 'ledger');
                }
            }
        }
        catch { /* 账本关着就只给前两个来源 */ }
        /**
         * `total` 是**过滤后、截断前**的数量：面板要显示「共 N 位」，
         * 先 slice 再取 length 会把它变成「这页有多少」。
         */
        const filtered = sortPeople(filterPeople([...map.values()], q));
        return { items: filtered.slice(0, lim), q, total: filtered.length };
    };
    /**
     * 工具调用器。`can` 依赖 ctx 自己（要按会话算权限等级），所以这里传的是
     * 延迟求值的闭包——箭头函数体在真正调用时才碰 ctx，那时它早就建好了。
     */
    const callTool = createToolCaller({
        registry,
        isOwner,
        can: (m, need) => ctx.can(m, need),
        scopeOf,
        log: (m) => logger.debug(m),
    });
    const ctx = {
        id,
        name: meta.name ?? id,
        version: meta.version ?? '0.0.0',
        // 已与默认值合并的用户配置，来自 config/bots/<机器人id>/plugins/<id>.json
        config: config ?? meta.config ?? {},
        /**
         * 这只鸟的主人列表（**只读快照**），来自 config/bots/<机器人id>.json 的 owners。
         *
         * 官方接口只给 openid，所以这里通常也是 openid；要换成 QQ 号用
         * `ctx.identity.uinOf(owner)`。只给读不给写：`ctx.isOwner()` 判的是宿主
         * 内存里的那份配置，改这个副本既不会生效，还会让人误以为改了权限。
         */
        owners: Object.freeze(Array.isArray(cfg?.owners) ? [...cfg.owners] : []),
        /**
         * 插件自己的内存状态，**跨热重载保留**。
         *
         * 模块顶层变量在重载时会重建（ESM 的行为，不是 bug），
         * 想留的东西挂到 ctx.state 上就行；要真正持久化还是用 ctx.storage。
         *
         *   ctx.state.cache ??= {};
         */
        state: state ?? {},
        /**
         * 原始接口。**发出去会补记一笔账**（见 `plugin/api-record.js`）——
         * 以前插件直连这里，出站账本里看不到这些消息，「谁」列也是空的。
         *
         * 只是包了一层，不改原对象：`seqMap` / 私有方法 / `instanceof` 都照旧。
         */
        api: wrapApiForLedger(api, { outbound, plugin: id, log: logger }),
        /**
         * 邮件通知（框架接口）：`await ctx.mail.send(收件人, 内容)`。
         * 收件人可以是完整邮箱地址（任意服务商），也可以是 QQ 号（自动补 @qq.com）；
         * 没配 SMTP 时 `ctx.mail.configured` 为 false，send() 会抛中文错误。
         * 详见 docs/插件开发规范.md。
         */
        mail: createMailApi(sharedMail),
        logger,
        /**
         * 可达性：`ctx.reach.canC2C(openid)` / `ctx.reach.canGroupPush(groupOpenid)`。
         *
         * 返回 `{ verdict: 'yes'|'no'|'unknown', reason? }`。
         * **`unknown` 不能当 `no` 用**——未知是「不知道」，不是「不行」。
         */
        reach,
        /**
         * 开放平台（开发者后台）：查机器人列表、改资料 / 回调 / IP 白名单。
         *
         *   await ctx.dev.bots();
         *   await ctx.dev.setBot('102030405', { base: { desc: '新的简介' } });
         *
         * **不给 `loginImport` / `logout`**：票据是该开发者全部机器人的管理权，
         * 只能由人从面板导入（`/api/dev/login/import`）。插件拿到的永远是
         * 「已登录的那个人」的会话，而且只在本进程内存里。
         *
         * 写操作会让 `dev.bot.set` 产生一条 `lastWrite`，面板能看到「谁在什么时候
         * 改过」；插件没有独立身份，所以审计只能记到「插件调用」这一级。
         */
        dev: getDevPlatform({ log: (m) => logger.info(String(m)) }).facade(),
        /**
         * 事件账本（**只读**）：`ctx.ledger.recent({chatId})` / `.timeline({chatId, anchorSeq})` / `.get(id)`。
         *
         * 官方没有历史消息接口，这是唯一能翻到「刚才群里说了什么」的地方。
         * 只给读，不给写：账本记的是「发生过的事实」，插件往里写就等于伪造历史。
         * 插件要存自己的东西用 `ctx.storage`。
         *
         * 注意保留期（默认 7 天），超出范围查不到是正常的，不是 bug。
         */
        ledger: ledger ? readOnlyLedger(ledger) : null,
        /**
         * 人物档案（**只读**）：把绑定表、最近说话的人、账本兜底合成一份。
         *
         *   const { items } = await ctx.people({ q: '倦飞', limit: 100 });
         *   // → [{ openid, uin, name, card, nickname, note, avatar, bound, sources }]
         *
         * 每条字段的含义：
         *   · `name`      显示名（绑定表的人工备注优先，其次群名片）
         *   · `card`      群名片，`nickname` QQ 昵称，`avatar` 头像原图 URL
         *   · `uin`       QQ 号，**空串表示这个机器人下没绑过**
         *   · `bound`     是否在面板绑过号码
         *   · `sources`   这份档案由哪几个来源拼成（identity / recent / ledger）
         *
         * 三种搜索口径互斥，顺序 openid → QQ号 → 昵称模糊，见 `src/people-search.js`。
         * **限制**：官方没有好友列表接口，这里给的是「跟机器人互动过的人」，
         * 不是这个号的好友全集；`recent` 那一路只保留最近 200 人，重启即清空
         * （想让某个人长期在表里，去面板绑一次号码）。
         */
        people: buildPeople,
        /**
         * 群档案（**只读**）：机器人所在、且有过事件的群。
         *
         *   const groups = await ctx.listGroups();
         *   // → [{ groupOpenid, name, memberNum, fingerMemo, tags, ownerOpenid, lastActiveAt, ... }]
         *
         * 数据落 `groups.json`，重启不丢。`name` / `memberNum` 来自群信息接口，
         * 没查过就是空——官方**没有查群成员列表的接口**，`memberNum` 是群里显示的
         * 人数，不是你能逐个点开的名册。
         */
        listGroups: async () => (groups?.list ? await groups.list() : []),
        /**
         * 身份对照（**只读**）：QQ号 / 群号 ↔ openid。
         *
         * 存在的理由：官方只给 openid，而 openid **换机器人就全变**；
         * 号码不会变。管理员在面板绑一次之后，插件就能用号码代替 openid：
         *
         *   const openid = ctx.identity.openidOf('10001');      // 没绑是空串
         *   ctx.identity.requireOpenid({ uin: '10001' });        // 没绑抛 IDENTITY_UNBOUND
         *   ctx.identity.aliasesOf('group', '763366431', chatId); // 读旧记忆的备用键
         *
         * 没有 `bind` / `unbind`：绑定只能从面板做，插件写错一次就是串场。
         * `identity` 为 null 表示宿主没启用（老版本），调用前判断一下。
         */
        identity: readOnlyIdentity(identity, paths?.id),
        /**
         * 暂停闸：`ctx.gate.silence(chatId, ms)` / `.pauseChat(chatId, true)` / `.check(chatId)`。
         *
         * **不给 `setGlobal` / `setBot`**：那是「把整个进程停掉」和「把这只鸟停掉」，
         * 属于运维动作，只能从面板做。插件能停的只有自己正在处理的这个会话。
         *
         * 静默是给「她自己决定安静一会儿」用的（`<<silence:2h>>`），
         * 所以一定要能带时长，`ms <= 0` 表示解除。
         */
        gate: gate ? readOnlyGate(gate, id) : null,
        /** 投递账本（阶段 5）：只能 `fail`，见 readOnlyDelivery */
        delivery: delivery ? readOnlyDelivery(delivery) : null,
        storage: new PluginStorage(paths.pluginData(id)),
        /**
         * 插件自己的文件目录：data/bots/<机器人>/plugins/<插件id>/
         *
         * 存档走 storage（一个 JSON），但图片缓存、生成的图片这类**文件**
         * 需要一个真实目录。以前插件只能自己猜 cwd，装到别的机器人下就串了。
         */
        dataDir: paths.pluginDataDirFor(id),
        /**
         * 插件自己的**共享**目录：data/shared/<插件id>/，跨机器人同一份。
         *
         * 与 `dataDir` 的分工（选错了会留下很难查的 bug）：
         *   - `dataDir`   按机器人隔离。跟 openid / 群号 / 这只鸟的授权状态绑定的
         *                 东西放这里——openid 换机器人就变，共用等于全部对不上。
         *   - `sharedDir` 跨机器人共用。可重建的渲染缓存、下载的运行时、
         *                 模型文件放这里，不必每只鸟存一份。
         *
         * 写入约定：同一插件的多只鸟可能并发跑，共享目录里的写入必须原子
         * （写临时文件后 rename），且**不得存唯一副本**——这一层被要求能整个删掉重建。
         */
        sharedDir: paths.sharedDataDirFor(id),
        /**
         * Markdown 与消息内交互标签的构造工具。
         *   ctx.md.cmdInput('/签到', '签到')  → 点了把 /签到 插进输入框（群聊可用）
         *   ctx.md.cmdEnter('/签到')         → 点了直接发（群聊不支持）
         *   ctx.md.esc(用户输入)              → 转义，防止破坏排版
         * 配合 msg.replyMarkdown({content}) 或 msg.replyMenu(title, groups) 使用。
         */
        md,
        prefix: cfg.commandPrefix || '/',
        /**
         * 往面板的「运行数据」推一份指标，面板每几秒拉一次就会更新。
         *   ctx.setDashboard({
         *     metrics: [
         *       { label: '已回复', value: counters.reply, unit: '条' },
         *       { label: '平均耗时', value: 320, unit: 'ms' },
         *     ],
         *     note: '模型：xxx',
         *   });
         * 想每次现算，也可以在插件导出里写 dashboard() 函数，二选一。
         */
        setDashboard(data) {
            dashboardCache = normalizeDashboard(data);
            return dashboardCache;
        },
        /** 框架内部用：取插件推的最后一份运行数据 */
        getDashboard() {
            return dashboardCache;
        },
        /**
         * 往面板注册一个自己的页面。
         *
         *   ctx.registerPage({
         *     key: 'board',            // 只在本插件内唯一
         *     label: '战绩榜',          // 面板标签上显示的名字
         *     html: '<h1>...</h1>',    // 一段完整或片段 HTML 都行
         *   });
         *
         * 页面在 iframe 里渲染：CSS 不会漏到面板上，也不会反过来影响面板。
         * 插件卸载或重载时页面自动消失，不用自己清理。
         *
         * @returns {string|null} 完整 key（`插件id:key`），环境不支持时返回 null
         */
        registerPage(page) {
            if (!pages) {
                logger.warn('当前环境不支持注册面板页面');
                return null;
            }
            return pages.register(id, page);
        },
        /**
         * 注册一个面板接口（REST），给自己注册的页面取数据用。
         *
         *   ctx.registerRoute('GET', '/players', async ({ query, json }) => {
         *     return json(200, await repo.list({ q: query.q }));
         *   });
         *   ctx.registerRoute('PATCH', '/players/:openid', async ({ params, body }) => {
         *     await repo.update(params.openid, body);
         *     return { ok: true };            // 直接返回对象 = 200 JSON
         *   });
         *
         * 实际地址是 `/api/plugins/<插件id>/r<你写的路径>`，
         * 鉴权、CSRF、同源校验全部复用面板那一套，插件拿不到裸 req/res。
         *
         * 处理函数拿到的是纯数据，返回三种东西：
         *   - 普通对象 → 200 + JSON
         *   - `json(code, data)` 的返回值 → 用你指定的状态码
         *   - undefined / null → 204 空响应
         *
         * 支持的方法：GET / POST / PUT / PATCH / DELETE，路径可含 `:param`。
         *
         * @returns {string|null} `METHOD /path`，环境不支持时返回 null
         */
        registerRoute(method, pattern, handler) {
            if (!routes) {
                logger.warn(`当前环境不支持插件路由，已忽略 ${method} ${pattern}`);
                return null;
            }
            return routes.add(id, method, pattern, handler);
        },
        /**
         * 改自己的配置并立刻落盘（只改传入的键，其余保留）。
         *   await ctx.setConfig({ welcome: '欢迎' });
         */
        async setConfig(patch) {
            if (!configStore)
                throw new Error('当前环境不支持写插件配置');
            const next = await configStore.set(patch);
            // 原地更新，插件里已经拿到的 ctx.config 引用也跟着变
            if (this.config && typeof this.config === 'object') {
                for (const k of Object.keys(this.config))
                    delete this.config[k];
                Object.assign(this.config, next);
                return this.config;
            }
            this.config = next;
            return next;
        },
        /* ---------------- 权限等级 ---------------- */
        /** 内核保留等级（只读，插件不能改语义） */
        CORE_LEVELS: LEVEL,
        /** 本插件分到的号段起点，例如 10 / 20 / 30 */
        levelBase: levels?.base ?? 10,
        /** 本插件可用号段 { base, end } */
        levelRange: levels ? { base: levels.base, end: levels.end } : { base: 10, end: 19 },
        /**
         * 取本插件号段内的等级值。
         *   ctx.level(0) → 号段最高权限（数字最小）
         *   ctx.level(3) → 号段内第 4 档
         */
        level(offset = 0) {
            const base = levels?.base ?? 10;
            const end = levels?.end ?? 19;
            return Math.min(base + Math.max(0, offset), end);
        },
        /**
         * 一次性定义本插件的等级，并自动写进菜单，方便用户知道怎么授权。
         *   const L = ctx.defineLevels({ 管理员: 0, 成员: 2 });
         *   → { 管理员: 10, 成员: 12 }
         */
        defineLevels(map) {
            const out = {};
            for (const [name, offset] of Object.entries(map ?? {})) {
                out[name] = this.level(offset);
            }
            registry.addMenuSection(id, meta, '权限等级', Object.entries(out).map(([name, lv]) => ({ text: `${lv}`, desc: name })));
            return out;
        },
        /**
         * 注册命令。命令名取第一个词，后面的是用法提示，仅用于帮助展示与必填校验。
         *   ctx.command('echo <内容...>', { desc: '回声' }, async (msg, { args }) => { ... })
         */
        command(name, meta2, handler) {
            if (typeof meta2 === 'function') {
                handler = meta2;
                meta2 = {};
            }
            return registry.addCommandAuto(id, String(name).trim().split(/\s+/)[0], {
                desc: meta2?.desc ?? '',
                usage: meta2?.usage ?? `${cfg.commandPrefix}${name}`,
                pattern: String(name).trim(),
                /**
                 * 三个权限标记都要原样透传：
                 *   admin        ≥ 管理员（主人也算）
                 *   globalAdmin  另需全局作用域权限
                 *   ownerOnly    只有主人
                 *
                 * 以前只传了 `admin`，导致插件命令设 `globalAdmin` / `ownerOnly`
                 * 静默失效——命令表收下了字段，但这里压根没送进去。
                 */
                admin: Boolean(meta2?.admin),
                globalAdmin: Boolean(meta2?.globalAdmin),
                ownerOnly: Boolean(meta2?.ownerOnly),
                hidden: Boolean(meta2?.hidden),
                // 只影响 /help 分组，不传就落「指令」组
                section: meta2?.section,
                plugin: meta.name ?? id,
                // 合并多插件回复时要靠 id 分组，name 只用来显示
                pluginId: id,
            }, handler);
        },
        /**
         * 追加菜单分组。命令会自动进「指令」组，这里用来补充非命令玩法，
         * 比如游戏里的「攻击」「背包」，或者关键词触发。
         *
         *   ctx.menu('玩法', [
         *     { text: '攻击', desc: '对当前目标发起攻击' },
         *     { text: '直接说「掷骰子」', desc: '不用加前缀也能触发' },
         *   ])
         */
        menu(title, items) {
            registry.addMenuSection(id, meta, title, items ?? []);
        },
        /** 监听原始事件（GROUP_AT_MESSAGE_CREATE 等），或 'message' 统一入口 */
        on(event, handler) {
            registry.addListener(id, event, handler);
        },
        /**
         * 注册一个 **AI 可调用**的工具（跨插件）。
         *
         * 命令是给人打的，工具是给模型调的：模型只看到名字、说明和参数 schema，
         * 自己决定什么时候调。别的插件（尤其 AI 插件）用 `ctx.tools()` 拿到清单、
         * `ctx.callTool()` 执行，于是「AI 能查斗罗玩家数据」这种事不用 AI 插件
         * 认识斗罗插件——两边只认这张表。
         *
         *   ctx.registerTool({
         *     name: 'douluo_status',
         *     description: '查一个斗罗玩家的等级、魂环、金币',
         *     parameters: {
         *       type: 'object',
         *       properties: { uin: { type: 'string', description: '玩家 QQ 号' } },
         *       required: ['uin'],
         *     },
         *     async execute({ uin }, call) {
         *       const p = await load(uin);
         *       return `${uin}：${p.level} 级，${p.gold} 金币`;
         *     },
         *   });
         *
         * `call` 里有 `{ msg, chatId, userId, userName, kind, scope, callTool }`，
         * 需要按人区分的工具从 `call.userId` 取，别自己去翻全局。
         *
         * 名字**全局唯一**（跨插件也不能重）：模型只认名字，重名会调到一个
         * 「不知道谁的」同名工具，出了问题极难查。
         *
         * @param {object} tool
         * @param {string} tool.name         全局唯一，建议带插件前缀
         * @param {string} [tool.description] 给模型看的说明，写「做什么」别写「怎么实现」
         * @param {object} [tool.parameters]  JSON Schema（OpenAI function calling 同款）
         * @param {boolean} [tool.ownerOnly]  只有机器人主人能调
         * @param {boolean} [tool.admin]      需要当前会话管理员
         * @param {number} [tool.timeoutMs]   超时，默认 15s
         * @param {boolean} [tool.hidden]     不出现在 ctx.tools() 里，只能显式调用
         * @param {(args:object, call:object)=>any} tool.execute
         * @returns {() => void} 注销函数（插件卸载时会自动调用，不用手动收）
         */
        registerTool(tool) {
            if (!tool || typeof tool.execute !== 'function') {
                throw new Error('registerTool 需要 { name, execute }');
            }
            registry.addTool(id, { ...tool, pluginName: meta.name ?? id }, 
            // 包一层：把 execute 抛出的同步异常也变成 rejection，
            // 否则 callTool 里的 try/finally 接不住同步 throw
            (args, call) => Promise.resolve().then(() => tool.execute(args, call)));
            const off = () => registry.removeTool(id, tool.name);
            disposers.push(off);
            return off;
        },
        /**
         * 列出所有插件暴露的 AI 工具（**不含执行函数**，可以直接序列化给模型）。
         *
         * 为什么不带 handler：这份清单会原样进请求体发给服务商，
         * 带上函数引用既没法 JSON 化，也等于把内部实现递出去。
         *
         * @param {{includeHidden?:boolean}} [opts]
         */
        tools(opts) {
            return registry.listTools(opts);
        },
        /**
         * 执行一个工具。权限、超时、重入在这里统一兜住，调用方只管处理结果。
         *
         *   const list = ctx.tools();
         *   const out = await ctx.callTool('douluo_status', { uin }, { msg });
         *
         * 失败一律 **throw**（不是返回空）：调用方多半是 AI 插件，它要把
         * 「工具报错了」这句话回填给模型，让模型自己圆回来。
         */
        callTool(name, args, opts) {
            return callTool(name, args, opts);
        },
        /**
         * 调 DSH 侧已装扩展的能力（直连协议反向联动）。
         *
         *   const list = await ctx.ext.list();          // 有哪些扩展 / 动作
         *   const r = await ctx.ext.call('bili', 'test_share', { bvid: 'BV…' });
         *
         * 没接外接协议时 `available` 为 false、`list()` 回空、`call()` 明确抛错，
         * 不静默变成「什么都没发生」。扩展自己按 `ui.actions` 白名单把着动作，
         * 框架插件不能凭空调一个没声明的函数。
         */
        ext: {
            get available() { return Boolean(extBridge); },
            async list() {
                if (!extBridge)
                    return { extensions: [], updatedAt: 0, pending: 0 };
                return extBridge.list();
            },
            async call(extId, action, payload = null, opts = {}) {
                if (!extBridge)
                    throw new Error('没接 DSH 外接协议，调不了扩展能力');
                return await extBridge.call({ extId, action, payload, chat: opts.chat ?? '' });
            },
        },
        /**
         * 定时任务。返回停止函数；插件卸载时会自动清理，不会残留。
         *   ctx.schedule('daily-reset', 60_000, () => { ... })
         */
        schedule(name, everyMs, fn) {
            if (typeof name === 'function') {
                fn = name;
                everyMs = 60_000;
                name = 'task';
            }
            // lifecycle-safe: 句柄进 disposers 且由返回的停止函数 clearInterval，插件 dispose() 统一执行
            const timer = setInterval(() => {
                Promise.resolve()
                    .then(fn)
                    .catch((e) => logger.error(`定时任务 ${name} 出错:`, e.message));
            }, Math.max(1000, everyMs));
            timer.unref?.();
            disposers.push(() => clearInterval(timer));
            return () => clearInterval(timer);
        },
        /** 注册卸载时要执行的回调（关连接、清定时器等） */
        onTeardown(fn) {
            if (typeof fn === 'function')
                disposers.push(fn);
        },
        /* ---------------- 多轮对话与主动发送 ---------------- */
        /**
         * 问一句、等回答。文字游戏的多轮交互全靠它。
         *
         *   const ans = await ctx.prompt(msg, '用哪个技能？\n1 蓝银缠绕 2 昊天锤');
         *   if (!ans) return;                 // 超时，prompt 已经提示过了
         *   if (ans.content === '1') { ... }
         *
         * @param {object} msg   触发本次交互的消息
         * @param {string} [text] 要发给用户的提示，省略则只等待
         * @param {object} [opts]
         * @param {'user'|'chat'} [opts.from] 只认这个人，还是这个会话里谁都算
         * @param {number} [opts.timeoutMs]
         * @param {string|false} [opts.onTimeout] 超时提示语，false 表示不提示
         * @returns {Promise<object|null>} 用户的下一条消息，超时为 null
         */
        async prompt(msg, text, opts = {}) {
            if (!session)
                throw new Error('当前环境不支持多轮对话');
            if (text)
                await msg.reply(text);
            // 提示语是攒着的，必须立刻发出去，否则用户看不到问题、只能等到超时
            await msg.flushReplies?.();
            const timeoutMs = opts.timeoutMs ?? Math.max(1000, (cfg.session?.promptTimeoutSec ?? 120) * 1000);
            const answer = await session.wait({
                chatId: msg.chatId,
                userId: msg.userId,
                from: opts.from ?? 'user',
                timeoutMs,
            });
            if (!answer && opts.onTimeout !== false) {
                const hint = typeof opts.onTimeout === 'string' ? opts.onTimeout : '等太久没收到回复，这次先取消了。';
                // 用户可能已经离开，发不出去也无所谓
                await msg.reply(hint).catch(() => { });
            }
            return answer;
        },
        /** 只等待，不主动发提示（用于「上一条已经问过了」的场景） */
        wait(msg, opts = {}) {
            if (!session)
                throw new Error('当前环境不支持多轮对话');
            return session.wait({
                chatId: msg.chatId,
                userId: msg.userId,
                from: opts.from ?? 'user',
                timeoutMs: opts.timeoutMs ?? Math.max(1000, (cfg.session?.promptTimeoutSec ?? 120) * 1000),
            });
        },
        /** 取消某人当前的等待 */
        cancelWait(msg) {
            session?.cancel(msg.chatId, msg.userId);
        },
        /**
         * 主动推送一条消息（不依赖用户触发）。
         * 注意：受每日额度限制，额度用完会抛错，定时任务请自行 catch。
         *
         *   await ctx.push(groupOpenid, '今天的魂兽森林刷新了')
         *   await ctx.push(groupOpenid, ['今日素材：', { type: 'image', file: './out/a.png' }])
         *
         * `content` 传字符串时与以前完全一致（`msg_type=0`，单个字段 `content`）；
         * 传段数组时：文本合并成一条、每个媒体各发一条 `msg_type=7`。
         * 富媒体只支持 `group` / `c2c`，频道会明确报错（官方没有频道侧的 files 端点）。
         */
        push(chatId, content, { kind = 'group', requestId = '' } = {}) {
            if (!outbound)
                throw new Error('当前环境不支持主动推送');
            return pushRich({ api, outbound, pluginId: id, log: logger }, String(chatId ?? ''), content, { kind, requestId });
        },
        /** 这个会话还剩多少条主动消息额度 */
        async quotaLeft(chatId, kind = 'group') {
            if (!outbound)
                return 0;
            const used = (await outbound.quotaSnapshot())[`${kind}:${chatId}`] ?? 0;
            return Math.max(0, outbound.dailyActive - used);
        },
        /** 该会话是否处在免@窗口内（用户刚 @ 过，接下来不用每句都 @） */
        isSticky(chatId) {
            return Boolean(session?.isSticky(chatId));
        },
        /**
         * 注册一个中间件。在命令/消息到达本插件之前执行，
         * 不调用 next() 就能把消息拦下来。
         *
         *   ctx.use('反垃圾', async (ctx, next) => {
         *     if (ctx.msg.content.includes('广告')) return;
         *     await next();
         *   });
         */
        use(name, fn) {
            if (!pipeline)
                throw new Error('当前环境不支持中间件');
            pipeline.use(`${id}:${name}`, fn, { pluginId: id });
        },
        /** 当前消息的发送者是否为机器人主人（全局） */
        isOwner(userId) {
            return isOwner(userId);
        },
        /**
         * 当前消息发送者的权限等级（数字，越小越高）。
         *
         * 取三者的最优（数字最小）：
         *   全局 global、当前会话（group:/channel:）、本插件 feature:<id>
         * 这样「群主」和「只被授予本插件权限的人」都能通过本插件的检查，
         * 而无关的人拿到的还是 NO_PERM。
         */
        async levelOf(msg, scope) {
            if (!roles)
                return isOwner(msg?.userId) ? LEVEL.owner : NO_PERM;
            if (scope)
                return roles.effective(scope, msg?.userId, { owners: cfg.owners });
            // 同一条消息里插件可能反复问权限，算一次就缓存到消息对象上
            const cacheKey = `__lvl_${id}`;
            if (msg && msg[cacheKey] !== undefined)
                return msg[cacheKey];
            const [chat, feature] = await Promise.all([
                roles.effective(scopeOf(msg), msg?.userId, { owners: cfg.owners }),
                roles.effective(`feature:${id}`, msg?.userId, { owners: cfg.owners }),
            ]);
            const v = Math.min(chat, feature);
            if (msg)
                msg[cacheKey] = v;
            return v;
        },
        /**
         * 当前消息发送者是否达到某等级，默认要求管理员（数字越小越高）。
         *   ctx.can(msg)                 → 需要 1 级管理员
         *   ctx.can(msg, 'manager')      → 需要 2 级群管
         *   ctx.can(msg, L.管理员)        → 需要本插件的某个等级
         */
        async can(msg, need = 'admin') {
            const want = typeof need === 'number' ? need : LEVEL[need] ?? LEVEL.admin;
            return (await this.levelOf(msg)) <= want;
        },
        /** 当前作用域（group:xxx / channel:xxx / user:xxx / global） */
        scopeOf(msg) {
            return scopeOf(msg);
        },
        /** 等级数字转名字 */
        levelName,
        /**
         * 某人是否是指定群的管理员及以上。
         * 统一看 roles 的 group 作用域（群档案里不再存权限）。
         */
        async isGroupAdmin(groupOpenid, userId) {
            if (!roles)
                return false;
            const lv = await roles.effective(`group:${groupOpenid}`, userId, { owners: cfg.owners });
            return lv <= LEVEL.admin;
        },
        /** 读取群档案（邀请者、群主、是否启用等，不含权限） */
        async getGroup(groupOpenid) {
            return groups ? groups.get(groupOpenid) : null;
        },
        /** 内部：卸载时统一清理 */
        dispose() {
            for (const fn of disposers.splice(0)) {
                try {
                    fn();
                }
                catch (e) {
                    logger.warn('清理资源出错:', e.message);
                }
            }
            this.storage.flush().catch(() => { });
        },
    };
    return ctx;
}
