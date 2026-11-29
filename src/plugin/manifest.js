/**
 * 插件清单：能力声明与版本要求
 * ============================
 *
 * 为什么需要它：命名冲突现在只在**注册那一刻**才炸——命令重复要等用户敲到
 * 那条命令、工具重复要等 AI 真的去调。用户看到的是「这个插件好像没生效」，
 * 而不是「A 和 B 都声明了 dice」。更麻烦的是 `hooks`：多个插件都能监听消息，
 * 没有任何一处会告诉你「这两个插件在抢同一件事」。
 *
 * 这里把「我占哪些名字」提前成**声明**，加载前就能对表。
 *
 * 三个原则：
 *   1. **声明可选**。老插件不写 `provides` 照常加载，只是不参与预检（会 warn）。
 *   2. **命令冲突自动改名**。后加载的插件把命令改成 `<插件id>-<名>` 继续加载，
 *      不再整批拒绝；tools / hooks 仍 fail-closed（工具名撞了会让模型调错）。
 *   3. **声明与注册同一套改名规则**。`resolveCommandName()` 是唯一出口，
 *      decl 预检用它、registry 注册用它，面板「资源占用」看到的就是实际名。
 */
/** 三类可声明的名字。`hooks` 只是提示，多个插件监听同一条消息是合法的。 */
export const KINDS = ['commands', 'tools', 'hooks'];
/** 命令名上限（与命令表、外接命令改名同口径） */
const COMMAND_NAME_MAX = 16;
/**
 * 把任意字符串压成合法命令名片段：小写、非法字符转 `-`、去两端 `-`、限长。
 */
export function fitCommandName(s, max = COMMAND_NAME_MAX) {
    return String(s ?? '')
        .toLowerCase()
        .replace(/[^\p{L}\p{N}_-]+/gu, '-')
        .replace(/^-+|-+$/g, '')
        .slice(0, max);
}
/**
 * 命令撞名时的统一改名出口：`decl` 预检与 `registry` 注册共用，
 * 保证「面板看到的名字」==「命令表里真正注册的名字」。
 *
 * 规则：
 *   - 原名没被占 → 原样返回，`from` 为空；
 *   - 被占 → `<插件 id 的前 8 字>-<原名>`（去 `ext:` 前缀），仍限 16 字；
 *   - 改完还撞 → 追加 `-2` / `-3` …（先截短再拼接，保证总长不超）；
 *   - **内核不让路靠时序，不靠本函数判断**：内核命令在插件扫描之前注册
 *     （`bot.js:386` registerCore → `:432` plugins.scan），所以插件撞内核名时
 *     内核名已在 `isTaken` 里，自然只有插件改名；内核自己走 `addCommand()` 硬占位，
 *     不经过这里；
 *   - 试到 `-99` 仍撞就返回 null，由调用方 reject（不无限重试）。
 *
 * @param {string} pluginId 发起注册的插件 id
 * @param {string} name 原始命令名（已取第一个词）
 * @param {(n:string)=>boolean} isTaken 判断某名字是否已被占用的回调
 * @returns {{name:string, from:string}|null} 改名结果；from 是原名（没改名时为空串）
 */
export function resolveCommandName(pluginId, name, isTaken) {
    const key = String(name ?? '').toLowerCase();
    if (!key)
        return null;
    if (!isTaken(key))
        return { name: key, from: '' };
    const ns = fitCommandName(String(pluginId ?? '').replace(/^ext:/, ''), 8) || 'plugin';
    const taken = (n) => Boolean(isTaken(n));
    for (let i = 1; i <= 99; i++) {
        const suffix = i === 1 ? '' : `-${i}`;
        const root = fitCommandName(`${ns}-${key}`, COMMAND_NAME_MAX - suffix.length);
        const alt = `${root}${suffix}`;
        if (!alt || alt === key)
            continue;
        if (!taken(alt))
            return { name: alt, from: key };
    }
    return null;
}
/** 把任意输入压成 `{ commands: [], tools: [], hooks: [] }`，去掉空值与非字符串 */
export function normalizeProvides(raw) {
    const out = { commands: [], tools: [], hooks: [] };
    if (!raw || typeof raw !== 'object')
        return out;
    for (const k of KINDS) {
        const v = raw[k];
        if (!Array.isArray(v))
            continue;
        out[k] = [...new Set(v.map((x) => String(x ?? '').trim()).filter(Boolean))];
    }
    return out;
}
/**
 * 解析整个清单。`engines` 只保留认识的键，值统一成字符串。
 *
 * 兼容两种写法：顶层 `provides`，或 `requires.provides`（后者是给
 * `frameworkVersion` 那套 `requires.*` 习惯留的）。
 */
export function normalizeManifest(raw = {}) {
    const src = raw && typeof raw === 'object' ? raw : {};
    const req = src.requires && typeof src.requires === 'object' ? src.requires : {};
    const enginesRaw = src.engines && typeof src.engines === 'object' ? src.engines : {};
    const engines = {};
    for (const k of ['roost', 'node', 'dsh']) {
        const v = enginesRaw[k];
        if (v !== undefined && v !== null && String(v).trim())
            engines[k] = String(v).trim();
    }
    return {
        provides: normalizeProvides(src.provides ?? req.provides),
        consumes: normalizeProvides(src.consumes ?? req.consumes),
        engines,
    };
}
/**
 * 版本要求检查。
 *
 * `actual` 里缺的键**跳过**：比如 Roost 进程里根本不知道 DSH 版本，
 * 那就不能因为「查不到」判定不兼容——那会把所有声明了 dsh 的插件全拒掉。
 *
 * @param {Record<string,string>} engines
 * @param {{roost?:string, node?:string, dsh?:string}} actual
 * @param {(v:string, r:string)=>boolean} satisfies
 * @returns {{ok:boolean, why?:string}}
 */
export function checkEngines(engines, actual, satisfies) {
    for (const [k, range] of Object.entries(engines ?? {})) {
        const cur = actual?.[k];
        if (!cur)
            continue; // 不知道就不判
        let ok = false;
        try {
            ok = satisfies(cur, range);
        }
        catch {
            return { ok: false, why: `engines.${k} 不是合法的版本范围：${range}` };
        }
        if (!ok)
            return { ok: false, why: `要求 ${k} ${range}，当前是 ${cur}` };
    }
    return { ok: true };
}
/**
 * 声明占用表。
 *
 * 用法：加载前 `claim()`，卸载时 `release()`。
 * - `commands`：撞名自动改名认领；改名记录进 `lastRenames`，供面板/日志查看。
 *   loader 不必把映射传给 ctx——`registry.addCommandAuto()` 用同一个函数、
 *   同一个 pluginId 再算一遍，两边结果天然一致（见 resolveCommandName 注释）。
 * - `tools` / `hooks`：仍 fail-closed，冲突项由调用方拒绝加载。
 */
export class Declarations {
    constructor() {
        /** @type {Map<string, {kind:string, name:string, pluginId:string}>} */
        this.map = new Map();
        /** 最近一次 claim 的改名记录：{ pluginId, renames:[{from,to}] } */
        this.lastRenames = null;
    }
    static key(kind, name) {
        return `${kind}:${name}`;
    }
    /**
     * 认领一组名字。命令认领的是**改名后的实际名**。
     * 返回值仍是冲突数组（空=成功），与既有调用方/测试兼容。
     * @param {string} pluginId
     * @param {{commands?:string[], tools?:string[], hooks?:string[]}} provides
     * @param {{isTaken?:(n:string)=>boolean}} [opts] 外部占用判据（内核命令等）
     * @returns {Array<{kind:string, name:string, owner:string}>} 冲突项（空=全部拿到）
     */
    claim(pluginId, provides, opts = {}) {
        const p = normalizeProvides(provides);
        const conflicts = [];
        const renames = [];
        const mine = [];
        /** 外部占用（内核命令）+ 本表里别人已认领的，都算「被占」 */
        const taken = (kind, name) => {
            if (typeof opts.isTaken === 'function' && opts.isTaken(name))
                return true;
            const held = this.map.get(Declarations.key(kind, name));
            return Boolean(held && held.pluginId !== pluginId);
        };
        for (const name of p.commands) {
            const r = resolveCommandName(pluginId, name, (n) => taken('commands', n));
            if (!r) {
                conflicts.push({ kind: 'commands', name, owner: '无法自动改名' });
                continue;
            }
            if (r.from)
                renames.push({ from: r.from, to: r.name });
            mine.push([Declarations.key('commands', r.name), { kind: 'commands', name: r.name, pluginId }]);
        }
        for (const kind of ['tools', 'hooks']) {
            for (const name of p[kind]) {
                const k = Declarations.key(kind, name);
                const held = this.map.get(k);
                if (held && held.pluginId !== pluginId) {
                    conflicts.push({ kind, name, owner: held.pluginId });
                }
                else {
                    mine.push([k, { kind, name, pluginId }]);
                }
            }
        }
        // 整批规则保持：只要有冲突，本插件一条都不落，避免半套声明。
        if (conflicts.length) {
            this.lastRenames = { pluginId, renames: [] };
            return conflicts;
        }
        for (const [k, v] of mine)
            this.map.set(k, v);
        this.lastRenames = { pluginId, renames };
        return [];
    }
    /**
     * 按 registry 里**实际注册**的命令名回写该插件的命令声明。
     *
     * 为什么要回写：`claim()` 在 setup 之前算名字，而 setup 之前隔着若干 await
     * （日志文件、配置读取），这期间外接协议可能 register 进一条同名命令。
     * 于是预检算的是 `reset`、实际注册的是 `dice-reset`——面板「资源占用」
     * 会显示前者。setup 成功后用实际名回写，声明表最终以注册为准。
     *
     * 只动 commands；tools/hooks 是声明即约束，不能被运行时改名。
     * @param {string} pluginId
     * @param {string[]} actualNames registry 里该插件实际注册的命令名
     */
    resyncCommands(pluginId, actualNames) {
        for (const [k, v] of this.map) {
            if (v.pluginId === pluginId && v.kind === 'commands')
                this.map.delete(k);
        }
        for (const name of actualNames ?? []) {
            const k = Declarations.key('commands', String(name).toLowerCase());
            const held = this.map.get(k);
            /** 极端情况：回写时目标名被别人占了（另一个插件先认领），保留对方，不静默覆盖 */
            if (held && held.pluginId !== pluginId)
                continue;
            this.map.set(k, { kind: 'commands', name: String(name).toLowerCase(), pluginId });
        }
    }
    /** 卸载时释放这个插件的全部声明 */
    release(pluginId) {
        let n = 0;
        for (const [k, v] of this.map) {
            if (v.pluginId === pluginId) {
                this.map.delete(k);
                n += 1;
            }
        }
        return n;
    }
    /** 面板「资源占用」用：按插件分组 */
    byPlugin() {
        const out = new Map();
        for (const v of this.map.values()) {
            if (!out.has(v.pluginId))
                out.set(v.pluginId, { commands: [], tools: [], hooks: [] });
            out.get(v.pluginId)[v.kind].push(v.name);
        }
        return out;
    }
}
