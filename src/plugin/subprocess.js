import { spawn } from 'node:child_process';
import { realpathSync } from 'node:fs';
import fs from 'node:fs/promises';
import path from 'node:path';
import { createLogger } from '../logger.js';
import { PROTOCOL_VERSION, DEFAULTS, serializeMessage, parseLine } from './protocol.js';
import { ExternalBridge, normalizeCapabilities } from './bridge.js';
import { scopeOf, LEVEL, NO_PERM } from '../roles.js';
import { inheritedEnv } from './env.js';
/**
 * 本地图路径校验（v2 协议的 `imagePath`）。
 *
 * 规则：解析后的**真实**路径必须落在给定某个根之内。必须比 realpath ——
 * Windows 上插件目录里出现 junction 是常态（`repairModuleLinks()` 就是靠它
 * 修 `file:` 依赖），只比字面路径的话，插件建一个指向外部的链接就能读到任意文件。
 *
 * 目标文件不存在时按字面路径判断：它本来就发不出去，不必为「不存在」单独报越界。
 *
 * 抽成模块级函数是为了可测：`#imageFrame` 是私有方法，端到端测它要起子进程，
 * 而这里的分支（越界 / junction 逃逸 / 相对路径）用纯函数几行就能钉住。
 *
 * @param {string} imagePath 插件给的路径（相对路径按第一个根解析）
 * @param {string[]} roots 允许的根（调用方应已取过 realpath）
 * @returns {string|null} 合规返回 resolve 后的路径，越界返回 null
 */
export function checkLocalImagePath(imagePath, roots) {
    if (!Array.isArray(roots) || !roots.length)
        return null;
    const resolved = path.resolve(roots[0], String(imagePath));
    let real = resolved;
    try {
        real = realpathSync(resolved);
    }
    catch {
        // 不存在：按字面路径判，后面的读盘会自然失败
    }
    const inside = roots.some((r) => real === r || real.startsWith(r + path.sep));
    return inside ? resolved : null;
}
/**
 * 传给插件子进程的环境变量白名单，见 ./env.js —— 与依赖安装共用同一份，
 * 避免两处漂移。密钥、面板访问口令、webhook 配置一概不给。
 */
/**
 * 外部插件宿主：把一个任意语言写的子进程，包装成和内置插件一样的命令源。
 *
 * 并发模型
 *   - 不同会话（chatId）并行处理
 *   - 同一会话内串行，避免游戏状态被打乱
 *
 * 容错
 *   - 单条消息超时（默认 15s）视为无回应，不阻塞其他会话
 *   - 进程崩溃时结束所有挂起请求，并按次数上限自动重启
 */
export class SubprocessPlugin {
    constructor({ dir, manifest, pythonPath = null, goPath = null, botId = '-', dataDir = null, sharedDir = null, allocation, cfg, roles, isOwner, ctx = null }) {
        this.dir = dir;
        this.manifest = manifest;
        this.id = manifest.id;
        this.botId = botId;
        // 该插件专属的数据目录，插件想怎么存都行（JSON / SQLite / 自定义格式）
        this.dataDir = dataDir ?? null;
        // 跨机器人共享的数据目录（data/shared/<id>），可重建的缓存放这里
        this.sharedDir = sharedDir ?? null;
        // 依赖安装器解析出的解释器（可能是插件目录里的 .venv），没有就用系统默认
        this.pythonPath = pythonPath;
        this.goPath = goPath;
        this.allocation = allocation ?? { base: 10, end: 19 };
        this.cfg = cfg;
        this.roles = roles;
        this.isOwner = isOwner;
        // v2：内建插件同款 ctx，只有能力声明放行的部分才经桥暴露给子进程
        this.ctx = ctx;
        this.bridge = null;
        this.log = createLogger(`plugin:${this.botId}:${this.id}`);
        this.child = null;
        this.seq = 0;
        this.pending = new Map(); // seq -> { msg, resolve, timer, idle }
        this.queues = new Map(); // chatId -> Promise
        this.commands = [];
        this.menus = [];
        this.levels = [];
        this.listen = []; // 想接收哪些非命令消息，如 ['message']
        // 插件主动上报的面板运行数据（{"t":"dashboard","data":{...}}）
        this.dashboard = null;
        this.state = 'stopped'; // stopped | starting | running | crashed
        this.lastError = '';
        this.restarts = [];
        this.stopping = false;
        this.stdoutBuf = '';
        this.readyPromise = null;
        this.readyResolve = null;
    }
    get status() {
        return {
            kind: 'external',
            runtime: this.manifest.runtime ?? 'exec',
            state: this.state,
            pid: this.child?.pid ?? null,
            error: this.lastError,
        };
    }
    /* ---------------- 生命周期 ---------------- */
    async start() {
        this.stopping = false;
        this.state = 'starting';
        this.stdoutBuf = '';
        const { command, args } = this.#resolveCommand();
        this.log.info(`启动子进程: ${command} ${args.join(' ')}`);
        const child = spawn(command, args, {
            cwd: this.dir,
            stdio: ['pipe', 'pipe', 'pipe'],
            windowsHide: true,
            /**
             * 只传必需的环境变量。
             *
             * 以前是 `{...process.env}`：`QQ_BOT_SECRET`、`ROOST_WEBUI_KEY`、
             * `ROOST_WEBHOOK_*` 全部漏给插件，任何从市场装的第三方插件
             * 都能直接拿到 AppSecret——而文档还写着「彻底隔离」。
             */
            env: {
                ...inheritedEnv(),
                ...(this.manifest.env ?? {}),
                PYTHONUNBUFFERED: '1',
                PYTHONIOENCODING: 'utf-8',
            },
        });
        this.child = child;
        child.on('error', (e) => {
            this.lastError = `启动失败: ${e.message}`;
            this.log.error(this.lastError);
            this.#failAll(this.lastError);
        });
        child.stdout.setEncoding('utf8');
        child.stdout.on('data', (chunk) => this.#onStdout(chunk));
        child.stderr.setEncoding('utf8');
        child.stderr.on('data', (chunk) => {
            const text = String(chunk).trim();
            if (text)
                this.log.warn(`[stderr] ${text.slice(0, 500)}`);
        });
        child.on('exit', (code, signal) => this.#onExit(code, signal));
        // 等 ready
        this.readyPromise = new Promise((resolve, reject) => {
            this.readyResolve = { resolve, reject };
        });
        const readyTimer = setTimeout(() => {
            this.lastError = `插件 ${DEFAULTS.readyTimeout / 1000}s 内没有返回 ready`;
            this.log.error(this.lastError);
            /**
             * 超时只 reject 不 kill 的话，子进程会一直活着：
             * 它不在 loader 的 loaded 里，shutdown() 停不到它，
             * 但 #onExit 又会在 800ms 后自动把它拉起来——幽灵进程 + 幽灵重启。
             */
            this.#killChild('ready 超时');
            this.readyResolve?.reject(new Error(this.lastError));
        }, DEFAULTS.readyTimeout);
        readyTimer.unref?.();
        // 每次 start（含崩溃重启）都重建桥：回调登记、定时器、事件监听属于这一轮进程
        this.bridge = new ExternalBridge({
            id: this.id,
            caps: normalizeCapabilities(this.manifest.capabilities),
            ctx: this.ctx,
            dataDir: this.dataDir,
            send: (o) => this.#send(o),
            log: this.log,
            msgOf: (seq) => this.pending.get(Number(seq))?.msg ?? null,
            seqOf: (msg) => {
                for (const [seq, p] of this.pending)
                    if (p.msg === msg)
                        return seq;
                return 0;
            },
            subscribeMessage: (on) => {
                if (on && !this.listen.includes('message'))
                    this.listen.push('message');
            },
        });
        // 先把数据目录建好再 init，插件收到就能直接写
        for (const dir of [this.dataDir, this.sharedDir]) {
            if (!dir)
                continue;
            try {
                await fs.mkdir(dir, { recursive: true });
            }
            catch (e) {
                this.log.warn(`创建数据目录失败（${dir}）：${e.message}`);
            }
        }
        this.#send({
            t: 'init',
            protocol: PROTOCOL_VERSION,
            id: this.id,
            config: this.manifest.config ?? {},
            levels: this.allocation,
            coreLevels: LEVEL,
            prefix: this.cfg.commandPrefix || '/',
            // 外部插件没有 storage 协议，给它一个专属目录自己存
            dataDir: this.dataDir,
            // 跨机器人共享目录：可重建的缓存 / 下载的运行时放这里，不必每只鸟一份
            sharedDir: this.sharedDir,
            // v2：能力声明 + 通用 call/invoke 通道；v1 插件忽略这些字段即可
            capabilities: this.bridge?.caps ?? {},
            features: ['rpc', 'localImage', 'send', 'schedule', 'events', 'sharedData'],
        });
        try {
            await this.readyPromise;
            this.state = 'running';
            this.lastError = '';
            this.log.info(`外部插件就绪，注册 ${this.commands.length} 条命令`);
        }
        catch (e) {
            this.state = 'crashed';
            this.lastError = e.message;
            // 没起来的进程必须收掉，否则它既不在 loaded 里、又会自己重启
            this.#killChild('启动失败');
            throw e;
        }
        finally {
            clearTimeout(readyTimer);
        }
    }
    /**
     * 立刻杀掉子进程（不等优雅退出）。
     *
     * 用在「插件根本没起来」的失败路径上：ready 超时、注册失败、启动抛错。
     * 这类进程不在 loader 的 loaded 里，shutdown() 停不到它，
     * 但它自己的 #onExit 又会在 800ms 后重启自己——不杀就是幽灵进程。
     */
    #killChild(why = '') {
        const child = this.child;
        this.child = null;
        if (!child)
            return;
        this.stopping = true; // 别让 #onExit 再拉起来
        if (why)
            this.log.warn(`结束子进程（${why}）`);
        try {
            child.kill('SIGKILL');
        }
        catch {
            try {
                child.kill();
            }
            catch { }
        }
    }
    async stop() {
        this.stopping = true;
        this.#failAll('插件已停止');
        if (!this.child)
            return;
        try {
            this.#send({ t: 'shutdown' });
        }
        catch { }
        const child = this.child;
        this.child = null;
        await new Promise((resolve) => {
            const timer = setTimeout(() => {
                try {
                    child.kill('SIGKILL');
                }
                catch { }
                resolve();
            }, 1500);
            child.once('exit', () => {
                clearTimeout(timer);
                resolve();
            });
            try {
                child.kill();
            }
            catch { }
        });
        this.state = 'stopped';
    }
    #resolveCommand() {
        const m = this.manifest;
        if (Array.isArray(m.command) && m.command.length) {
            return { command: m.command[0], args: m.command.slice(1) };
        }
        const entry = m.entry ?? '';
        const runtime = (m.runtime ?? '').toLowerCase();
        const py = this.pythonPath || 'python';
        // Go 是编译型，直接用 `go run` 跑源码，省掉手动编译一步。
        // 想要更快可以用 runtime: "exec" + 预先 go build 好的二进制。
        const go = this.goPath || process.env.GO_BIN || 'go';
        const map = {
            python: [py, [entry]],
            python3: [this.pythonPath || 'python3', [entry]],
            node: [process.execPath, [entry]],
            nodejs: [process.execPath, [entry]],
            go: [go, ['run', entry]],
            golang: [go, ['run', entry]],
            exec: [path.join(this.dir, entry), []],
        };
        const picked = map[runtime];
        if (!picked) {
            throw new Error(`plugin.json 缺少 command 或 runtime（支持 python / node / go / exec）`);
        }
        return { command: picked[0], args: picked[1] };
    }
    /* ---------------- 收消息 ---------------- */
    #onStdout(chunk) {
        this.stdoutBuf += chunk;
        let idx;
        while ((idx = this.stdoutBuf.indexOf('\n')) >= 0) {
            const line = this.stdoutBuf.slice(0, idx);
            this.stdoutBuf = this.stdoutBuf.slice(idx + 1);
            const obj = parseLine(line);
            if (!obj) {
                if (line.trim())
                    this.log.warn(`[stdout 非协议内容] ${line.slice(0, 200)}`);
                continue;
            }
            try {
                this.#onMessage(obj);
            }
            catch (e) {
                this.log.error('处理插件输出出错:', e.message);
            }
        }
    }
    #onMessage(o) {
        switch (o.t) {
            case 'ready': {
                this.commands = Array.isArray(o.commands) ? o.commands : [];
                this.menus = Array.isArray(o.menus) ? o.menus : [];
                this.levels = Array.isArray(o.levels) ? o.levels : [];
                /**
                 * 外部插件还不能注册 AI 工具：工具的调用要走一次「核心 → 插件 → 核心」
                 * 的往返，协议里目前只有 msg 这一条请求/响应通道。与其默默忽略、
                 * 让作者以为自己注册成功了，不如当场说清楚。
                 */
                if (Array.isArray(o.tools) && o.tools.length) {
                    this.log.warn(`ready.tools 里的 ${o.tools.length} 项已忽略；协议 v2 请用 call("tools.register", ...) 注册`);
                }
                // listen 支持 true（= 全部消息）或字符串数组
                // v2 可能在 ready 之前就调用过 event.subscribe('message')，别被空 listen 冲掉
                const hadMessage = this.listen.includes('message');
                if (o.listen === true)
                    this.listen = ['message'];
                else if (Array.isArray(o.listen))
                    this.listen = o.listen.map(String);
                else
                    this.listen = [];
                if (hadMessage && !this.listen.includes('message'))
                    this.listen.push('message');
                this.readyResolve?.resolve();
                break;
            }
            case 'reply': {
                const p = this.pending.get(o.seq);
                /**
                 * v2 的回调上下文（AI 工具、路由、定时、中间件）没有在途 msg seq，
                 * 用 `target: inv:1` 指回当时的消息；桥负责找到那条真实 msg。
                 */
                if (!p && o.target) {
                    if (!this.bridge?.replyTo(o.target, this.#imageFrame(o))) {
                        this.#send({
                            t: 'res', seq: o.seq, ok: false, action: 'reply',
                            error: '回调上下文已结束，无法回复', code: 'expired',
                        });
                    }
                    break;
                }
                if (!p)
                    break;
                const job = this.#replyJob(p.msg, this.#imageFrame(o));
                /**
                 * 以前 `.catch(() => {})` 把发送失败整个吞掉：插件以为自己回过了，
                 * 实际消息没发出去（额度、离线、被动超窗、频道不支持…都一样静默）。
                 * 现在回一条 `res` 帧把原因带回去；老插件不认识这个 t 会直接忽略，
                 * 协议仍向后兼容。成功不回帧，避免给每条回复都加一次往返。
                 */
                if (job && typeof job.catch === 'function') {
                    job.catch((e) => this.#send({
                        t: 'res', seq: o.seq, ok: false, action: 'reply',
                        error: String(e?.message ?? e), code: String(e?.code ?? ''),
                    }));
                }
                this.#touchIdle(o.seq);
                break;
            }
            case 'push': {
                const p = this.pending.get(o.seq);
                if (p && o.text) {
                    const job = p.msg.push(o.text);
                    if (job && typeof job.catch === 'function') {
                        job.catch((e) => this.#send({
                            t: 'res', seq: o.seq, ok: false, action: 'push',
                            error: String(e?.message ?? e), code: String(e?.code ?? ''),
                        }));
                    }
                }
                this.#touchIdle(o.seq);
                break;
            }
            case 'send': {
                // v2：不挂在 in-flight 消息上的主动发送，供定时任务/路由使用
                if (!this.bridge?.caps?.push) {
                    this.#send({ t: 'res', seq: o.seq, ok: false, action: 'send', error: '插件未声明 capability "push"', code: 'CAP_DENIED' });
                    break;
                }
                const opts = { kind: o.kind || 'group', ...(o.requestId ? { requestId: String(o.requestId) } : {}) };
                const job = this.ctx?.push?.(String(o.chatId ?? ''), String(o.text ?? ''), opts);
                if (job && typeof job.catch === 'function') {
                    job.catch((e) => this.#send({
                        t: 'res', seq: o.seq, ok: false, action: 'send',
                        error: String(e?.message ?? e), code: String(e?.code ?? ''),
                    }));
                }
                break;
            }
            case 'call': {
                // v2：通用 ctx 能力调用，按 capabilities 白名单放行
                Promise.resolve(this.bridge?.call(o) ?? Promise.reject(new Error('插件能力桥未就绪')))
                    .then((value) => this.#send({ t: 'callRes', id: o.id, ok: true, value: value ?? null }))
                    .catch((e) => this.#send({
                    t: 'callRes', id: o.id, ok: false,
                    error: String(e?.message ?? e), code: String(e?.code ?? ''),
                }));
                break;
            }
            case 'invokeRes': {
                this.bridge?.handleInvokeRes(o);
                break;
            }
            case 'handled': {
                this.#finish(o.seq);
                break;
            }
            case 'log': {
                const lv = ['debug', 'info', 'warn', 'error'].includes(o.level) ? o.level : 'info';
                this.log[lv](String(o.msg ?? ''));
                break;
            }
            case 'dashboard': {
                // 插件上报面板运行数据，随时可以发，后到的覆盖先到的
                this.dashboard = o.data ?? null;
                break;
            }
            case 'error': {
                this.log.error(String(o.msg ?? '插件报错'));
                break;
            }
            default:
                this.log.debug(`未知消息类型 ${o.t}`);
        }
    }
    /**
     * 本地图允许的根：按机器人的 dataDir 与跨机器人的 sharedDir。
     *
     * 两个根都先取 realpath 再比较：Windows 上插件目录里出现 junction 是常态
     * （`repairModuleLinks()` 就是靠它修 `file:` 依赖），只比字面路径的话，
     * 插件建一个指向外部的链接就能读到任意文件。
     */
    #localImageRoots() {
        const roots = [];
        for (const dir of [this.dataDir, this.sharedDir]) {
            if (!dir)
                continue;
            let real = path.resolve(dir);
            try {
                real = realpathSync(real);
            }
            catch {
                // 目录还没建出来时按字面路径算，后面读盘自然会失败
            }
            roots.push(real);
        }
        return roots;
    }
    /**
     * 处理 v2 的本地图 / 内存图帧。
     * 本地路径必须落在插件的 dataDir 或 sharedDir 内，否则等于把任意文件读权限送给插件。
     */
    #imageFrame(o) {
        if (!o.imagePath && !o.imageBase64)
            return o;
        if (!this.bridge?.caps?.localImage) {
            this.#send({
                t: 'res', seq: o.seq, ok: false, action: 'reply',
                error: '插件未声明 capability "localImage"', code: 'CAP_DENIED',
            });
            return {};
        }
        if (o.imagePath) {
            const roots = this.#localImageRoots();
            if (!roots.length)
                return { text: '' };
            const resolved = checkLocalImagePath(o.imagePath, roots);
            if (!resolved) {
                this.#send({
                    t: 'res', seq: o.seq, ok: false, action: 'reply',
                    error: 'imagePath 超出插件 dataDir / sharedDir，已拒绝', code: 'PATH_DENIED',
                });
                return {};
            }
            return { ...o, imagePath: resolved };
        }
        return o;
    }
    #replyJob(msg, o) {
        if (o.imagePath)
            return msg.replyImage(o.imagePath, { local: true });
        if (o.imageBase64)
            return msg.replyImageBuffer(Buffer.from(String(o.imageBase64), 'base64'));
        if (o.image)
            return msg.replyImage(String(o.image));
        if (o.text)
            return msg.reply(String(o.text));
        return null;
    }
    #onExit(code, signal) {
        const wasRunning = this.state === 'running' || this.state === 'starting';
        this.child = null;
        this.#failAll(`插件进程退出 code=${code} signal=${signal ?? '-'}`);
        if (this.stopping) {
            this.state = 'stopped';
            return;
        }
        this.state = 'crashed';
        this.lastError = `进程退出 code=${code}`;
        this.log.error(this.lastError);
        if (this.manifest.autoRestart === false)
            return;
        const now = Date.now();
        this.restarts = this.restarts.filter((t) => now - t < 60_000);
        if (this.restarts.length >= DEFAULTS.restartLimit) {
            this.log.error(`一分钟内已重启 ${this.restarts.length} 次，不再自动重启`);
            return;
        }
        this.restarts.push(now);
        setTimeout(() => {
            if (this.stopping)
                return;
            this.log.info('尝试自动重启插件进程');
            this.start().catch((e) => this.log.error('重启失败:', e.message));
        }, 800);
    }
    #failAll(reason) {
        // 桥里可能还挂着工具/路由/定时回调，进程一停全部失效
        if (this.bridge) {
            this.bridge.dispose();
            this.bridge = null;
        }
        for (const [seq, p] of this.pending) {
            clearTimeout(p.timer);
            if (p.idle)
                clearTimeout(p.idle);
            p.resolve();
            this.pending.delete(seq);
            this.log.debug(`请求 ${seq} 结束: ${reason}`);
        }
    }
    /* ---------------- 请求/响应 ---------------- */
    #send(obj) {
        if (!this.child?.stdin?.writable)
            return false;
        try {
            this.child.stdin.write(JSON.stringify(obj) + '\n');
            return true;
        }
        catch (e) {
            this.log.warn('写入子进程失败:', e.message);
            return false;
        }
    }
    #touchIdle(seq) {
        const p = this.pending.get(seq);
        if (!p)
            return;
        if (p.idle)
            clearTimeout(p.idle);
        // 收到回复后短暂等待，看是否还有后续分段
        p.idle = setTimeout(() => this.#finish(seq), DEFAULTS.idleTimeout);
        p.idle.unref?.();
    }
    #finish(seq) {
        const p = this.pending.get(seq);
        if (!p)
            return;
        clearTimeout(p.timer);
        if (p.idle)
            clearTimeout(p.idle);
        this.pending.delete(seq);
        p.resolve();
    }
    /** 计算这条消息在本插件作用域下的等级 */
    async #levelOf(msg) {
        if (this.isOwner(msg.userId))
            return LEVEL.owner;
        const [chat, feature] = await Promise.all([
            this.roles.effective(scopeOf(msg), msg.userId, { owners: this.cfg.owners }),
            this.roles.effective(`feature:${this.id}`, msg.userId, { owners: this.cfg.owners }),
        ]);
        return Math.min(chat, feature);
    }
    /**
     * 把一条消息交给插件处理。
     * 同一会话串行，不同会话并行。
     */
    handle(msg) {
        const key = msg.chatId || 'global';
        const prev = this.queues.get(key) ?? Promise.resolve();
        const next = prev
            .then(() => this.#deliver(msg))
            .catch((e) => this.log.error('投递消息出错:', e.message))
            .finally(() => {
            if (this.queues.get(key) === next)
                this.queues.delete(key);
        });
        this.queues.set(key, next);
        return next;
    }
    async #deliver(msg) {
        if (this.state !== 'running' || !this.child) {
            this.log.debug('插件未运行，丢弃消息');
            return;
        }
        const seq = ++this.seq;
        const level = await this.#levelOf(msg);
        const payload = serializeMessage(msg, {
            level: level >= NO_PERM ? 9999 : level,
            scope: scopeOf(msg),
        });
        await new Promise((resolve) => {
            const timer = setTimeout(() => {
                this.log.warn(`消息 ${seq} 处理超时（${DEFAULTS.msgTimeout / 1000}s）`);
                this.#finish(seq);
            }, DEFAULTS.msgTimeout);
            timer.unref?.();
            this.pending.set(seq, { msg, resolve, timer, idle: null });
            const ok = this.#send({ t: 'msg', seq, msg: payload });
            if (!ok)
                this.#finish(seq);
        });
    }
}
