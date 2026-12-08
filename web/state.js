// 自 web/app.js 拆分（原行号 13-15101 的顶层可变声明）
// 共享可变状态：原文件的 54 个顶层 let/var 全部收敛到 state 对象。
// ESM 的 export let 在导入方只读，必须用对象属性承载才能跨模块赋值。
export const state = {
    // 当前正在看的机器人。所有 /api 请求都会带上 ?bot=<id>
    CURRENT_BOT: localStorage.getItem('qqbot_bot') || '',
    // 上下线请求进行中：按钮置灰，避免连点重复连网关
    CONN_BUSY: false,
    BOTS: [],
    /**
     * 官方有「绑定」接口，手机 QQ 扫一下就能拿到 AppID / AppSecret，
     * 不用去 q.qq.com 手动建机器人、再手动复制两个值。
     *
     * 二维码内容是官方给的一个 URL，我们本地画成二维码（web/vendor/qrcode.js）。
     * 密钥（bindKey）留在服务端，前端只拿到 taskId。
     *
     * 三个入口共用这套逻辑，区别只在「扫完之后把值填哪」：
     *   · `new`   —— 新建机器人弹窗：填进 #nbAppId / #nbSecret，等用户补个 ID 再创建；
     *   · `cfg`   —— 配置页的连接凭证：拿到新凭证即自动保存+上线（旧密钥已作废，
     *     不落盘就用旧票据连不上），见 QR_SLOTS.cfg.onDone；
     *   · `setup` —— 首次启动引导：拿到凭证即保存到当前机器人并上线，见 QR_SLOTS.setup.onDone。
     *
     * 同一时刻只允许一个扫码任务：换位置扫会先把上一个收掉，免得两个 interval
     * 抢同一个 taskId、或者把结果填到已经关掉的弹窗里。
     */
    qrTaskId: '',
    qrTimer: null,
    qrSlot: '',
    /** 当前外观（已收敛过的）。全站只有这一份，改外观一律走 applyAppearance() */
    APPEARANCE: null,
    /** 背景图的 objectURL：换图 / 清除时要 revoke，不 then 会一直占内存 */
    bgObjectUrl: '',
    /** 背景图区的提示。单独一个函数：这个框在页面中部，错误不能写到最底下的 #apMsg 去 */
    bgNote: '',
    /** 包一层：同步抛错和未处理的 Promise 都收敛到 showPageError */
    /**
     * 插件页的子页签（已安装 / 市场）。
     *
     * 放在 activateTab 定义之前，让「进插件页先回到已安装」的调用点在同一个函数里。
     * 这里只切显隐和按钮状态，不碰 MARKET——市场数据由 activateTab 之后单独安排
     * 后台预拉，两者职责分开。
     *
     * 属性用 data-plugin-subtab，不用 data-tab：后者会被全局 activateTab() 抢走。
     */
    activeSubtab: 'installed',
    /** 上一次看到的进程实例标识，用来判断服务是不是重启过 */
    lastInstanceId: '',
    pendingUpdate: null,
    /** 最近一次拿到的闸状态。按钮要靠它判断「现在点下去是开还是关」 */
    LAST_GATE: null,
    /** 最后一次「加载 / 应用」的 intents 值。用来判断有没有未应用的改动 */
    intentsApplied: null,
    autoSaveTimer: null,
    // 引导弹层显示期间锁住背景滚动，关掉时恢复原值
    setupBodyOverflow: null,
    setupBodyPadRight: null,
    statsTimer: null,
    pluginDashTimer: null,
    /** 事件委托：只在容器上绑一次，列表重建后按钮照样能用 */
    pluginListBound: false,
    /**
     * 当前展开的会话 + 分页状态。
     *
     * 页码从 1 起，**第 1 页 = 最新的 `limit` 条**，页码越大越早；页内按时间正序
     * （老的在上）。以前是 `cursor`（追加式加载），点「下一页」只是把列表再加长
     * 50 条，看不出在第几页、也回不去——所以改成整页翻。
     */
    ledgerView: { chatId: '', name: '', page: 1, pages: 1, total: 0, limit: 50 },
    MIRRORS: null,
    /**
     * 「外接」页依赖卡的安装源下拉补过值没有。
     *
     * `loadMirrorBar()` 只在「插件」页跑，所以那张卡的下拉第一次显示时可能
     * 还停在 HTML 默认值上。补一次就够，之后不能反复覆盖——用户可能正在选。
     */
    NPM_CARD_BACKFILLED: false,
    /** 本框架版本：status 里带的，进市场页时用来判断插件声明的框架要求是否满足 */
    SELF_VERSION: '',
    PP: null,
    owners: [],
    /** 上一次查询的条件与游标（「下一页」要用） */
    srchView: { cursor: 0, terms: [], touched: false },
    /**
     * 单个插件的检查 / 重装。
     *
     * 重装走的是与加载时同一条 `ensurePluginDeps`：同样的 store、同样的
     * `--ignore-scripts`。装完接口里会带回新的检查结论，直接重绘即可。
     */
    /**
     * 上一次依赖操作失败的原因。
     *
     * 以前失败信息直接写进 `#pluginDepsSummary`，紧接着 `finally` 里的
     * `loadPluginDeps()` 整块重绘 summary，把这行字冲掉了——用户只看到「转了一下，
     * 什么都没变」。现在存成状态，重绘时补回去，直到下一次操作才清。
     */
    depsLastError: '',
    logBuf: [],
    // 输入防抖：每敲一个字就重绘 600 条日志会卡
    logSearchTimer: null,
    stream: null,
    cfgDirty: false,
    credPeak: 0,
    memPeak: 0,
    DEV_CURRENT: '',
    /**
     * 本机这只鸟：`{ id, name, appid }`，由后端按 `?bot=` 算好递下来。
     *
     * 面板只改它。账号级票据 + 一个账号下好几只机器人，允许在页面里随便挑
     * 就等于「一点就把线上那只能改坏」，所以这里不是「默认选中」，是**唯一目标**。
     */
    DEV_BOUND: null,
    /** 当前是否已登录开放平台（勾选逻辑要据此决定「写不写盘」） */
    DEV_LOGGED_IN: false,
    /** 当前机器人的详情（`loadDevBot` 拿回来的那份），改配置时用来比对「有没有变」 */
    DEV_BOT: null,
    /** 体验白名单：测试用户 + 白名单群（每次切换机器人重读） */
    DEV_SCOPE: { users: [], groups: [], limits: {} },
    /** 选好但还没保存的头像（dataURL，已缩到 256px） */
    DEV_AVATAR_DATA: '',
    devScanTimer: null,
    /** 上次处理过的自动续期时间戳：轮询里靠它只重载一次列表 */
    DEV_AUTO_AT: 0,
    /**
     * 「能不能干活」的全部判断都交给后端 `/api/dev/session?verify=1`。
     *
     * 以前是「列表 + 本地选中」两段各判一半，出现过的坑是：账号里一只都没有，
     * 面板依旧显示「已登录」并让用户去改——点下去才 11001。现在六个状态由后端
     * 给（`ready` / `account-empty` / `bot-missing` / `no-appid` / `busy` /
     * `expired`），前端只负责照着渲染，不在两处各推一遍。
     */
    /**
     * 「等平台放开」时的一次性自动刷新。
     *
     * 只排一次，不做轮询：这时候平台本来就不接受请求，轮询除了加深限频没好处。
     * 真按后端给的 `retryAfterMs` 醒过来一次就够。
     */
    devWakeTimer: null,
    /** 自动唤醒已经试过几次：防止「一直没放开」时每 66 秒无限重来 */
    devWakeCount: 0,
    MEDIA_STATE: null,
    /**
     * 用 var 不用 let：启动阶段 activateTab('...') 会在脚本执行到这一行之前
     * 就调 stopSandboxPolling()，let 会撞 TDZ（Cannot access before initialization）。
     */
    sandboxTimer: null,
    sandboxLastId: '',
    /**
     * 底部悬浮 pill，两种语义按优先级：
     *   ① 刚进入且新消息够多 → `↑ N 条新消息`（跳到断点往下看）
     *   ② 翻历史时又来了新消息 → `↓ N 条新消息`（回最新）
     * 已经在底部就一律隐藏。
     *
     * 这个函数在 scroll 里每帧都会调用，所以状态没变就不碰 DOM——
     * 反复写 hidden/textContent 会让下一帧的布局读取强制重排（layout thrashing）。
     */
    chatTipState: '',
    /** 素材库死图清理：一次打开只扫一遍，删完重绘时不要再扫（会自激） */
    mediaSweepDone: false,
    qqFaceNames: null,
    /**
     * 已下载的表情图 id 集合（`/api/faces/status` 的 `ids`）；null = 还没查。
     *
     * 表情图**不随安装包分发**（4MB，多数人根本不看聊天记录），用户点一次
     * 「下载」才落到 `data/faces/`。所以前端必须先问一遍「哪些图真的有」，
     * 没有的不能渲染成 `<img>`——否则就是一块破图。
     */
    qqFaceAvail: null,
    /** 最近一次拿到的表情图状态，配置页和聊天页提示条共用 */
    facesStat: null,
    /** 状态拉取失败的重试计数；只在自动重试里加，用户点刷新会清零 */
    faceRetry: 0,
    /** 轮询下载进度；`running` 变 false 就停 */
    facesPollTimer: null,
};
