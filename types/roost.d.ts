/**
 * 栖 Roost 插件类型声明
 * ======================
 *
 * 不是构建依赖，纯粹给编辑器的：VS Code 打开插件目录就会有补全和参数提示，
 * 不用一遍遍翻文档。
 *
 * 用法——在 setup 上面写一行 JSDoc 标注参数类型即可：
 *
 *   在 setup(ctx) 的上方写：  @param {RoostCtx} ctx
 *
 * （照抄 docs/插件开发规范.md §2 的示例即可，那里是完整写法。）
 *
 * `jsconfig.json` 已经把 `plugins/**` 和本文件纳入范围，`checkJs` 是关的：
 * **只给补全，不报错**。零依赖、零构建，删掉这个目录也不影响运行。
 */

/** 权限等级：数字越小权限越高 */
declare type RoostLevel = number;

/**
 * `ctx.push` 里的一个消息段。
 *
 * 文本段用 `{ type: 'text', text }`，媒体段用 `{ type, file, name? }`：
 * `file` 可以是 Buffer、本地路径、`data:` / `base64://` 或 http(s) URL。
 * 直接给字符串等于一段文本。
 */
declare type RoostPushSegment =
  | string
  | { type: 'text'; text: string }
  /**
   * Markdown 段（`msg_type=2`）。**唯一能 @ 人的通道**：
   * 正文里写 `<qqbot-at-user id="openid" />`，纯文本（`msg_type=0`）没有 at 结构。
   * 一条消息只能有一种富文本，所以给了 markdown 时 text 段会被忽略。
   */
  | { type: 'markdown'; text: string; data?: { content?: string } }
  | {
    type: 'image' | 'video' | 'voice' | 'record' | 'file';
    file: string | Buffer;
    /** 文件名（客户端展示用；不给就按类型补扩展名） */
    name?: string;
  };

/** 插件私有的键值存储，落盘到 data/bots/<机器人id>/plugins/<插件id>.json */
declare interface RoostStorage {
  /** 读一个键，不存在时返回默认值 */
  get<T = any>(key: string, fallback?: T): Promise<T>;
  /** 写一个键（300ms 防抖落盘） */
  set(key: string, value: any): Promise<void>;
  /** 删一个键 */
  delete(key: string): Promise<boolean>;
  /** 是否有这个键 */
  has(key: string): Promise<boolean>;
  /** 全部键值 */
  all(): Promise<Record<string, any>>;
  /** 所有键 */
  keys(): Promise<string[]>;
  /** 清空 */
  clear(): Promise<void>;
}

/** 日志：自动带上「机器人 + 插件」前缀，按级别过滤 */
declare interface RoostLogger {
  debug(...args: any[]): void;
  info(...args: any[]): void;
  warn(...args: any[]): void;
  error(...args: any[]): void;
}

/** Markdown 与消息内交互标签的构造工具 */
declare interface RoostMd {
  /** 点了把指令插进输入框（群聊可用） */
  cmdInput(cmd: string, text: string): string;
  /** 点了直接发（群聊不支持，单聊/频道用） */
  cmdEnter(cmd: string): string;
  /** 转义用户输入，防止破坏排版 */
  esc(text: string): string;
  /** 构造按钮 keyboard 结构 */
  keyboard?(rows: any[][]): any;
}

/** 收到的消息。插件只跟它打交道，不用管官方报文长什么样 */
declare interface RoostMsg {
  /** 消息 id */
  id: string;
  /** 场景：group / c2c / guild / dm */
  kind: 'group' | 'c2c' | 'guild' | 'dm' | 'unknown';
  /** 原始事件名，如 GROUP_AT_MESSAGE_CREATE */
  event: string;
  /** 群 openid（群聊）或频道 id（频道） */
  groupId: string;
  /** 发送者 openid */
  userId: string;
  /** 发送者昵称，频道事件可能为空 */
  userName: string;
  /** 会话 id：有群就是群，没有就是人 */
  chatId: string;
  /** 去掉 @ 之后的正文字 */
  content: string;
  /** 命令名（不含前缀），非命令时为空 */
  command: string;
  /** 命令参数（按空白切分） */
  args: string[];
  /** 是否以命令前缀开头 */
  isCommand: boolean;
  /** 是否 @ 了机器人 */
  mentioned: boolean;
  /** 是否处在免@窗口内 */
  addressed: boolean;
  /** 收到时间戳（毫秒） */
  receivedAt: number;
  /** 内核是否已判定「有人处理过这条消息」 */
  replied: boolean;

  /** 被动回复。不立刻发，攒到本次处理结束合并成一条 */
  reply(text: string, opts?: any): Promise<any>;
  /** 绕过合并，立刻发一条 */
  replyNow(text: string, opts?: any): Promise<any>;
  /** 主动推送（不带 msg_id，受每日额度限制） */
  push(text: string, opts?: any): Promise<any>;
  /** 把攒下的回复发出去 */
  flushReplies(): Promise<any>;
  /** Markdown 消息，可带按钮 */
  replyMarkdown(markdown: { content: string }, keyboard?: any): Promise<any>;
  /** 带可点击指令的菜单 */
  replyMenu(
    title: string,
    groups: Array<{ title: string; items: Array<{ text: string; desc?: string; cmd?: string }> }>,
    opts?: { keyboard?: any },
  ): Promise<any>;
  /** 模板消息：正文 + 按钮 + ark 一次发出 */
  replyCard(card: { markdown?: any; keyboard?: any; ark?: any }): Promise<any>;
  /** 发图片（URL；传 { local: true } 则按本地路径） */
  replyImage(src: string, opts?: { local?: boolean }): Promise<any>;
  replyVideo(src: string, opts?: { local?: boolean }): Promise<any>;
  replyVoice(src: string, opts?: { local?: boolean }): Promise<any>;
  replyFile(src: string, opts?: { local?: boolean }): Promise<any>;
  /** 发内存里的图片（渲染类插件用） */
  replyImageBuffer(buf: Uint8Array | ArrayBuffer, opts?: any): Promise<any>;
  /** 流式回复，仅单聊 */
  replyStream(opts?: any): { push(text: string): Promise<any>; end(text?: string): Promise<any> };
}

/** 账本只读视图：记的是「发生过的事实」，插件不能写。默认保留 7 天 */
declare interface RoostLedgerView {
  /**
   * 某会话最近 N 条（正序）。
   *
   * `withPeople` 会把发言人拆成 `author_nickname` / `author_card` /
   * `author_avatar` 三列（读报文里的 `payload.author`）——做列表必开，
   * 否则拿到的只有一串 openid。
   */
  recent(opts?: {
    chatId?: string;
    limit?: number;
    beforeSeq?: number;
    offset?: number;
    withPeople?: boolean;
  }): Promise<any[]>;
  /** 以某条为锚点取前后邻文 */
  timeline(opts?: { anchor?: any; before?: number; after?: number }): Promise<any[]>;
  /** 按官方引用索引 `msg_idx` 查被引用的那条（带 `msgId`） */
  byMsgIdx(msgIdx: string): Promise<any>;
  /** 按事件 id 取一条完整记录 */
  get(id: string): Promise<any>;
  /** 总量、时间范围、未解析引用数、保留天数 */
  stats(): Promise<any>;
  /**
   * 检索。`terms` 是正文关键词（`mode: 'and'|'or'`），`name` 搜发言人，
   * `openids` 限定人，`chatId` / `kind` 限定会话。`withPeople` 默认开启。
   */
  search(opts?: {
    terms?: string[];
    mode?: 'and' | 'or';
    openids?: string[];
    name?: string;
    chatId?: string;
    kind?: string;
    since?: number;
    beforeSeq?: number;
    limit?: number;
    withPeople?: boolean;
  }): Promise<any[]>;
  /** 某个人最近 N 条（不分会话，按时间倒序） */
  byUser(opts?: { userId?: string; limit?: number }): Promise<any[]>;
  /** 某会话一共多少条（算总页数用） */
  countOf(opts?: { chatId?: string }): Promise<number>;
  /**
   * 某会话最近 N 条**带原始报文**的历史（旧 → 新），用于模拟历史消息接口。
   *
   * `payload.attachments` 能还原图片/语音/引用；只读 `content` 会全丢。
   */
  history(opts?: { chatId?: string; limit?: number; beforeSeq?: number }): Promise<any[]>;
}

/** 人物档案：三源合成的一个人（只读） */
declare interface RoostPerson {
  openid: string;
  /** QQ 号；空串表示这个机器人下没绑过 */
  uin: string;
  /** 显示名：绑定表的人工备注优先，其次群名片 */
  name: string;
  /** 群名片 */
  card: string;
  /** QQ 昵称 */
  nickname: string;
  /** 人工备注（只有绑定表能给） */
  note: string;
  /** 头像原图 URL */
  avatar: string;
  /** 是否在面板绑过号码 */
  bound: boolean;
  /** 这份档案由哪几个来源拼成：identity / recent / ledger */
  sources: string[];
}

/** 群档案（只读）：落 groups.json，重启不丢 */
declare interface RoostGroupProfile {
  groupOpenid: string;
  /** 群名；没查过群信息就是空串 */
  name?: string;
  /** 群人数（群里显示的那个数，不是可逐个点开的名册） */
  memberNum?: number;
  fingerMemo?: string;
  tags?: string[];
  ownerOpenid?: string;
  inviterOpenid?: string;
  lastActiveAt?: number;
  [key: string]: any;
}

/** 身份对照只读视图：QQ 号 / 群号 ↔ openid。默认就是「这只鸟」 */
declare interface RoostIdentityView {
  /** 这个号码有没有有效绑定 */
  has(kind: string, uin: string): boolean;
  /** QQ 号 → openid（没绑返回空串） */
  openidOf(uin: string, forBot?: string): string;
  /** 群号 → group_openid */
  groupOpenidOf(groupUin: string, forBot?: string): string;
  /** 同 openidOf，但没绑就抛 IDENTITY_UNBOUND */
  requireOpenid(opts?: { uin?: string; kind?: string; botId?: string }): string;
  /** openid → QQ 号（不限机器人） */
  uinOf(openid: string): string;
  /** group_openid → 群号 */
  groupUinOf(groupOpenid: string): string;
  /** openid → `{ uin, identityId }`，没绑返回 null */
  resolveUser(openid: string, forBot?: string): any;
  resolveGroup(groupOpenid: string, forBot?: string): any;
  /** 读旧记忆的备用键：号码 + 这个号码名下所有 openid */
  aliasesOf(kind: string, uin: string, current?: string): string[];
}

/** 会话级暂停闸：插件只能停自己正在处理的会话，动不了全局和整只鸟 */
declare interface RoostGateView {
  /** 能不能对某个会话说话（含原因） */
  check(chatId: string): any;
  /** 这只鸟的闸状态（同步，不读盘） */
  peek(): any;
  /** 静默一段时间（毫秒）；`<= 0` 表示解除 */
  silence(chatId: string, ms: number): void;
  /** 暂停 / 恢复一个会话 */
  pauseChat(chatId: string, paused: boolean): void;
}

/** 投递账本视图：只能标记失败，不能标记成功 */
declare interface RoostDeliveryView {
  /** 标记这条没发出去（截断、被跳过），允许以后重试 */
  fail(requestId: string, code?: string): Promise<any>;
  /** 查一条（只读） */
  get(requestId: string): Promise<any>;
}

/** DSH 外接扩展桥：宿主没接 DSH 时 `available` 为 false */
declare interface RoostExtView {
  readonly available: boolean;
  /** 列出已装扩展（含 usage / 更新时间） */
  list(): Promise<{ extensions: any[]; updatedAt: number; pending: number }>;
  /** 调扩展的一个 action */
  call(extId: string, action: string, payload?: any, opts?: { chat?: string }): Promise<any>;
}

/** 命令注册选项 */
declare interface RoostCommandOpts {
  /** 命令说明，会出现在 /help 菜单里 */
  desc?: string;
  /** 别名 */
  alias?: string[];
  /** 冷却秒数 */
  cooldown?: number;
  /** 需要的权限等级 */
  level?: RoostLevel;
}

/** 菜单分组里的一条 */
declare interface RoostMenuItem {
  text: string;
  desc?: string;
  cmd?: string;
}

/** 插件默认导出 */
declare interface RoostPlugin {
  id: string;
  name?: string;
  version?: string;
  description?: string;
  shortDesc?: string;
  icon?: string;
  repo?: string;
  /** 需要的框架版本范围，如 '>=0.5.0' */
  frameworkVersion?: string;
  supportPlatforms?: string[];
  /** 默认配置，面板据此生成表单 */
  config?: Record<string, any>;
  /** 加载时调用一次 */
  setup(ctx: RoostCtx): void | Promise<void>;
  /** 卸载时调用 */
  teardown?(ctx: RoostCtx): void | Promise<void>;
  /** 面板「运行数据」：每次现算（也可以改用 ctx.setDashboard） */
  dashboard?(): any;
}

/** 插件拿到的上下文 */
declare interface RoostCtx {
  /** 插件 id（等于目录名） */
  id: string;
  /** 显示名 */
  name: string;
  /** 版本号 */
  version: string;
  /** 已与默认值合并的用户配置 */
  config: Record<string, any>;
  /** 命令前缀，默认 '/' */
  prefix: string;
  logger: RoostLogger;
  storage: RoostStorage;
  /**
   * 插件自己的内存状态，**跨热重载保留**（模块顶层变量会丢）。
   * 要跨重启请用 storage。
   */
  state: Record<string, any>;
  md: RoostMd;
  /** 官方 HTTP API（禁言、撤回、发消息…） */
  api: any;
  /** 邮件服务（零依赖 SMTP 客户端；宿主没配邮件时方法内部会报错） */
  mail: any;
  /** 开发环境平台门面（仅 dev 进程可用） */
  dev: any;
  /** 账本只读视图；宿主没启用时为 null */
  ledger: RoostLedgerView | null;
  /**
   * 人物档案（只读）：绑定表 + 最近说话的人 + 账本兜底合成一份。
   *
   * **不是好友全集**——官方没有好友列表接口，这里给的是「跟机器人互动过的
   * 人」；`recent` 那一路只留最近 200 人，重启即清空。
   */
  people(opts?: { q?: string; limit?: number }): Promise<{ items: RoostPerson[]; q: string; total: number }>;
  /** 群档案列表（只读）：机器人所在、且有过事件的群 */
  listGroups(): Promise<RoostGroupProfile[]>;
  /** 主人列表只读快照（通常是 openid）；要 QQ 号用 ctx.identity.uinOf() */
  readonly owners: readonly string[];
  /** 身份对照只读视图；宿主没启用时为 null */
  identity: RoostIdentityView | null;
  /** 会话级暂停闸；宿主没启用时为 null */
  gate: RoostGateView | null;
  /** 投递账本视图（只能标记失败）；宿主没启用时为 null */
  delivery: RoostDeliveryView | null;
  /** DSH 外接扩展桥 */
  ext: RoostExtView;
  /** 插件自己的文件目录：data/bots/<机器人>/plugins/<插件id>/ */
  dataDir: string;
  /**
   * 插件自己的共享目录：data/shared/<插件id>/，**跨机器人同一份**。
   *
   * `dataDir` 跟机器人走（openid / 群号 / 授权状态），`sharedDir` 跟实例走
   * （可重建的缓存、下载的运行时、模型文件）。写入要原子，且不能存唯一副本。
   */
  sharedDir: string;
  /** 权限等级的名字查询 */
  levelName(level: RoostLevel): string;

  /** 注册命令。模式里的 `[可选]` `<必填>` 只是提示，实际用 msg.args 取 */
  command(pattern: string, opts: RoostCommandOpts, handler: (msg: RoostMsg) => any): void;
  /** 监听事件：'message' / 'notice' / 官方事件名 */
  on(event: string, handler: (data: any, meta?: any) => any): void;
  /** 往 /help 菜单加一组 */
  menu(title: string, items: RoostMenuItem[]): void;

  /** 定时任务，插件卸载时自动清理 */
  schedule(name: string, everyMs: number, fn: () => any): void;
  /** 卸载时的额外清理 */
  onTeardown(fn: () => any): void;

  /** 问一句等回答 */
  prompt(msg: RoostMsg, text: string, opts?: { timeoutMs?: number }): Promise<string | null>;
  /** 等下一条消息（不主动发问） */
  wait(msg: RoostMsg, opts?: { timeoutMs?: number }): Promise<RoostMsg | null>;
  /** 取消等待 */
  cancelWait(msg: RoostMsg): void;

  /** 主动推送到某个会话 */
  push(chatId: string, content: string | RoostPushSegment[], opts?: { kind?: 'group' | 'c2c'; requestId?: string }): Promise<any>;
  /** 这个会话今天还剩多少主动消息额度 */
  quotaLeft(chatId: string, kind?: 'group' | 'c2c'): Promise<number>;
  /** 是否处在免@窗口内 */
  isSticky(chatId: string): boolean;

  /** 注册中间件 */
  use(name: string, fn: (payload: any, next: () => any) => any): void;

  /** 面板「运行数据」：推一份指标，面板轮询显示 */
  setDashboard(data: {
    metrics?: Array<{ label: string; value: any; unit?: string; hint?: string }>;
    note?: string;
  }): any;
  getDashboard(): any;

  /** 改自己的配置并立刻落盘 */
  setConfig(patch: Record<string, any>): Promise<Record<string, any>>;

  /** 注册一个面板页面 */
  registerPage(page: { key: string; label: string; html: string }): string | null;

  /* ---------------- 权限 ---------------- */

  /** 内核保留等级（只读） */
  CORE_LEVELS: Record<string, RoostLevel>;
  /** 本插件分到的号段起点 */
  levelBase: number;
  /** 本插件可用号段 */
  levelRange: { base: number; end: number };
  /** 号段内的偏移 → 绝对等级 */
  level(offset?: number): RoostLevel;
  /** 按名字定义本插件的等级，返回「名字 → 绝对等级」 */
  defineLevels(map: Record<string, number>): Record<string, RoostLevel>;
  /** 是否主人 */
  isOwner(userId: string): boolean;
  /** 某人在某作用域的等级 */
  levelOf(msg: RoostMsg, scope?: string): Promise<RoostLevel>;
  /** 够不够某个等级 */
  can(msg: RoostMsg, need?: RoostLevel | string): Promise<boolean>;
  /** 这条消息属于哪个作用域 */
  scopeOf(msg: RoostMsg): string;
  /** 是不是群管理员（会预检机器人权限，带缓存） */
  isGroupAdmin(groupOpenid: string, userId: string): Promise<boolean>;
  /** 群档案 */
  getGroup(groupOpenid: string): Promise<any>;
}
