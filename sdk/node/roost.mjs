#!/usr/bin/env node
/**
 * 栖 Roost 外部插件 SDK（Node.js，单文件，协议 v2）
 * =================================================
 *
 * 拷到插件目录直接用，不用装包：
 *
 *   plugins/my-plugin/
 *   ├── plugin.json          ← capabilities 里声明要用的能力
 *   ├── roost.mjs            ← 这个文件
 *   └── main.mjs
 *
 * main.mjs：
 *
 *   import { Plugin } from './roost.mjs';
 *   const p = new Plugin({ id: 'my-plugin' });
 *   p.command('hello [名字]', { desc: '打个招呼' }, async (m) => {
 *     m.reply(`你好，${m.args[0] || m.name}`);
 *     await m.ctx.storage.set(`hi:${m.user}`, Date.now());
 *   });
 *   p.run();
 *
 * 协议 v1 的 API 全部保留；v2 新增的 ctx 能力在 `p.ctx` / `m.ctx` 上，
 * 都是 Promise。能力按 plugin.json 的 `capabilities` 放行，默认只有 core。
 * 调试输出用 console.error——stdout 只能写协议 JSON。
 */
import process from 'node:process';
import readline from 'node:readline';

function send(obj) {
  process.stdout.write(`${JSON.stringify(obj)}\n`);
}

function nsCall(call, prefix) {
  return new Proxy({}, {
    get(_t, name) {
      if (typeof name !== 'string' || name.startsWith('_')) return undefined;
      return (...args) => call(`${prefix}${name}`, args);
    },
  });
}

/** 把 ctx 能力绑到某条消息（seq）上；p.ctx 用 seq=0 表示非消息上下文 */
function makeCtx(p, seq) {
  const call = (method, args = []) => p.call(method, args, seq);
  const proxyFor = (prefix) => nsCall(call, prefix);
  return {
    call,
    storage: {
      get: (k, fallback) => call('storage.get', [k, fallback]),
      set: (k, v) => call('storage.set', [k, v]),
      delete: (k) => call('storage.delete', [k]),
      keys: () => call('storage.keys'),
      all: () => call('storage.keys'),
      flush: () => call('storage.flush'),
      async update(k, fn, fallback) {
        const cur = await call('storage.get', [k, fallback]);
        const next = await fn(cur);
        if (next !== undefined && next !== null) await call('storage.set', [k, next]);
        return next ?? cur;
      },
    },
    state: {
      get: (k) => call('state.get', [k]),
      set: (k, v) => call('state.set', [k, v]),
      delete: (k) => call('state.delete', [k]),
    },
    config: {
      get: () => call('config.get'),
      set: (patch) => call('config.set', [patch]),
    },
    api: (name, ...args) => call('api', [name, ...args]),
    md: (name, ...args) => call('md', [name, ...args]),
    permission: {
      levelOf: () => call('permission.levelOf'),
      can: (need = 'admin') => call('permission.can', [need]),
      isOwner: (userId) => call('permission.isOwner', [userId]),
      isGroupAdmin: (groupOpenid, userId) => call('permission.isGroupAdmin', [groupOpenid, userId]),
      scopeOf: () => call('permission.scopeOf'),
      level: (offset = 0) => call('permission.level', [offset]),
      defineLevels: (map) => call('permission.defineLevels', [map]),
    },
    identity: proxyFor('identity.'),
    ledger: proxyFor('ledger.'),
    reach: proxyFor('reach.'),
    gate: proxyFor('gate.'),
    delivery: proxyFor('delivery.'),
    dev: proxyFor('dev.'),
    mail: proxyFor('mail.'),
    ext: proxyFor('ext.'),
    push: (chatId, text, opts) => call('push.send', [chatId, text, opts ?? {}]),
    send: (chatId, text, opts) => p.send(chatId, text, opts),
    quotaLeft: (chatId, kind = 'group') => call('quota.left', [chatId, kind]),
    isSticky: (chatId) => call('push.isSticky', [chatId]),
    prompt: (text, opts) => call('prompt.ask', [text, opts ?? {}]),
    wait: (opts) => call('prompt.wait', [opts ?? {}]),
    cancelWait: () => call('prompt.cancel'),
    setDashboard: (data) => call('dashboard.set', [data]),
    registerPage: (page) => call('page.register', [page]),
    registerRoute: (method, pattern, fn) => p.registerRoute(method, pattern, fn),
    registerTool: (spec) => p.registerTool(spec),
    tools: (opts) => call('tools.list', [opts ?? {}]),
    callTool: (name, args, opts) => call('tools.call', [name, args ?? {}, opts ?? {}]),
    on: (event, fn) => p.on(event, fn),
    schedule: (name, everyMs, fn) => p.schedule(name, everyMs, fn),
    use: (name, fn) => p.use(name, fn),
  };
}

/** 收到的一条消息 */
export class Msg {
  constructor(seq, raw, extra = {}) {
    this.seq = seq;
    this.target = extra.target ?? ''; // v2 回调上下文的 invoke id
    this.kind = raw.kind ?? '';
    this.group = raw.group ?? '';
    /** 频道维度（群/单聊为空串）：guildId 频道 ID、channelId 子频道 ID */
    this.guildId = raw.guildId ?? '';
    this.channelId = raw.channelId ?? '';
    this.user = raw.user ?? '';
    this.name = raw.name ?? '';
    this.content = raw.content ?? '';
    this.command = raw.command ?? '';
    this.args = raw.args ?? [];
    this.isCommand = Boolean(raw.isCommand);
    this.mentioned = Boolean(raw.mentioned);
    this.level = raw.level ?? 9999;
    this.scope = raw.scope ?? '';
    this.uin = raw.uin ?? '';
    this.groupUin = raw.groupUin ?? '';
    this.at = raw.at ?? 0;
    this.raw = raw;
    this.plugin = null;
    this.ctx = null;
    this._nextDone = false;
  }

  #frame(extra) {
    return { t: 'reply', seq: this.seq, ...(this.target ? { target: this.target } : {}), ...extra };
  }

  /** 被动回复，可以连发多条 */
  reply(text) {
    send(this.#frame({ text: String(text) }));
  }

  replyImage(url) {
    send(this.#frame({ image: String(url) }));
  }

  /** v2：dataDir 内的本地图片（path 必须是相对路径） */
  replyImagePath(relPath) {
    send(this.#frame({ imagePath: String(relPath) }));
  }

  /** v2：内存图片（base64，不含 data: 前缀） */
  replyImageBase64(base64) {
    send(this.#frame({ imageBase64: String(base64) }));
  }

  /** 主动推送（不带 msg_id，受每日额度限制） */
  push(text) {
    if (this.target) send({ t: 'send', seq: this.seq, chatId: this.ctxChat ?? '', kind: 'group', text: String(text) });
    else send({ t: 'push', seq: this.seq, text: String(text) });
  }

  /** 中间件：放行到下一层 */
  next() {
    if (!this.target) return Promise.resolve(false);
    this._nextDone = true;
    return this.plugin?.call('middleware.next', [this.target]);
  }

  log(level, text) {
    send({ t: 'log', level, msg: String(text) });
  }
}

export class Plugin {
  constructor({ id, name, version = '0.0.0', config = {}, levels = [], capabilities = [] } = {}) {
    this.id = id;
    this.name = name ?? id;
    this.version = version;
    this.config = config;
    this.levels = levels;
    this.capabilities = capabilities;
    this.commands = new Map();
    this.menus = [];
    this.listeners = [];
    this.events = new Map();
    this.callbacks = new Map();
    this.calls = new Map();
    this.cbSeq = 0;
    this.callSeq = 0;
    this.ctx = makeCtx(this, 0);
  }

  /** 注册命令。模式里的 `[可选]` `<必填>` 只是提示，实际取 m.args */
  command(pattern, opts, fn) {
    const name = String(pattern).trim().split(/\s+/)[0];
    this.commands.set(name, { pattern, desc: opts?.desc ?? '', fn });
    for (const a of opts?.alias ?? []) this.commands.set(a, { pattern, desc: opts?.desc ?? '', fn });
    return this;
  }

  /** 被动监听：返回 true 表示「这条我处理了」 */
  onMessage(fn) {
    this.listeners.push(fn);
    return this;
  }

  /** v2：监听原始事件（需 capabilities.events） */
  on(event, fn) {
    if (!this.events.has(event)) this.events.set(event, []);
    this.events.get(event).push(fn);
    // 订阅统一在 ready 之后发，避免声明期的 call 跑到 ready 前面
    return this;
  }

  menu(title, items) {
    this.menus.push({ title, items });
    return this;
  }

  /* ---------------- v2 能力 ---------------- */

  call(method, args = [], seq = 0) {
    const id = `c:${++this.callSeq}`;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.calls.delete(id);
        reject(new Error(`调用 ${method} 超时`));
      }, 20_000);
      timer.unref?.();
      this.calls.set(id, { resolve, reject, timer });
      send({ t: 'call', id, method, args, seq });
    });
  }

  #cb(kind, fn) {
    const ref = `cb:${++this.cbSeq}`;
    this.callbacks.set(ref, { kind, fn });
    return ref;
  }

  send(chatId, text, opts = {}) {
    send({
      t: 'send', seq: 0, chatId: String(chatId),
      kind: opts.kind ?? 'group', text: String(text),
      ...(opts.requestId ? { requestId: String(opts.requestId) } : {}),
    });
  }

  schedule(name, everyMs, fn) {
    const ref = this.#cb('schedule', fn);
    return this.call('schedule.add', [name, Number(everyMs) || 60_000, ref]);
  }

  use(name, fn) {
    const ref = this.#cb('middleware', fn);
    return this.call('middleware.use', [name, ref]);
  }

  registerTool(spec) {
    const ref = this.#cb('tool', spec.execute);
    return this.call('tools.register', [{ ...spec, execute: ref }]);
  }

  registerRoute(method, pattern, fn) {
    const ref = this.#cb('route', fn);
    return this.call('route.register', [method, pattern, ref]);
  }

  #log(level, text) {
    send({ t: 'log', level, msg: String(text) });
  }

  /* ---------------- 主循环 ---------------- */

  run() {
    const rl = readline.createInterface({ input: process.stdin });
    rl.on('line', (line) => {
      const s = line.trim();
      if (!s) return;
      let obj;
      try {
        obj = JSON.parse(s);
      } catch {
        return;
      }

      if (obj.t === 'init') {
        if (obj.config && typeof obj.config === 'object') Object.assign(this.config, obj.config);
        this.#ready();
      } else if (obj.t === 'msg') {
        this.#handle(obj);
      } else if (obj.t === 'event') {
        this.#event(obj);
      } else if (obj.t === 'invoke') {
        this.#invoke(obj);
      } else if (obj.t === 'callRes') {
        const p = this.calls.get(obj.id);
        if (p) {
          clearTimeout(p.timer);
          this.calls.delete(obj.id);
          if (obj.ok === false) p.reject(Object.assign(new Error(String(obj.error ?? '调用失败')), { code: obj.code }));
          else p.resolve(obj.value ?? null);
        }
      } else if (obj.t === 'shutdown') {
        rl.close();
        process.exit(0);
      }
    });
  }

  #ready() {
    send({
      t: 'ready',
      id: this.id,
      name: this.name,
      version: this.version,
      protocol: 2,
      capabilities: this.capabilities,
      commands: [...this.commands.entries()].map(([name, c]) => ({
        name,
        desc: c.desc,
        pattern: c.pattern,
      })),
      menus: this.menus,
      levels: this.levels,
    });
    for (const event of this.events.keys()) {
      this.call('event.subscribe', [event]).catch((e) => this.#log('error', e.message));
    }
  }

  #newMsg(seq, raw, extra) {
    const m = new Msg(seq, raw, extra);
    m.plugin = this;
    m.ctx = makeCtx(this, seq);
    return m;
  }

  #event(obj) {
    const name = String(obj.name ?? '');
    for (const fn of this.events.get(name) ?? []) {
      try {
        const r = fn(this.#newMsg(Number(obj.seq) || 0, obj.msg ?? {}));
        if (r && typeof r.catch === 'function') r.catch((e) => this.#log('error', e?.stack || e.message));
      } catch (e) {
        this.#log('error', e?.stack || e.message);
      }
    }
  }

  async #invoke(obj) {
    const cb = this.callbacks.get(String(obj.ref ?? ''));
    const done = (ok, value, error) => send({
      t: 'invokeRes', id: obj.id, ok,
      ...(ok ? { value: value ?? null } : { error: String(error ?? '回调失败') }),
    });
    if (!cb) return done(false, null, `未登记的回调：${obj.ref}`);
    try {
      let value;
      if (cb.kind === 'tool') {
        value = await cb.fn(obj.args ?? {}, obj.call ?? {});
      } else if (cb.kind === 'route') {
        value = await cb.fn({
          method: obj.method, pattern: obj.pattern, query: obj.query ?? {},
          params: obj.params ?? {}, body: obj.body ?? null, headers: obj.headers ?? {},
        });
      } else if (cb.kind === 'middleware') {
        const m = this.#newMsg(Number(obj.seq) || 0, obj.msg ?? {}, { target: obj.id });
        m.ctxChat = obj.msg?.group || obj.msg?.user || '';
        value = await cb.fn(m);
      } else {
        value = await cb.fn(obj);
      }
      done(true, value ?? null);
    } catch (e) {
      done(false, null, e?.stack || e?.message || String(e));
    }
  }

  async #handle(obj) {
    const m = this.#newMsg(obj.seq ?? 0, obj.msg ?? {});
    try {
      let handled = false;
      const hit = m.isCommand ? this.commands.get(m.command) : null;
      if (hit) {
        await hit.fn(m);
        handled = true;
      } else {
        for (const fn of this.listeners) {
          if ((await fn(m)) === true) {
            handled = true;
            break;
          }
        }
      }
      if (handled) send({ t: 'handled', seq: m.seq });
    } catch (e) {
      // 异常必须回给核心，否则它只能干等超时
      send({ t: 'log', level: 'error', msg: e?.stack || e.message });
      send({ t: 'error', seq: m.seq, msg: '插件处理消息时出错，详见日志' });
    }
  }
}
