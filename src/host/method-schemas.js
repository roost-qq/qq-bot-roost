/**
 * 宿主协议方法的集中 Schema、参数别名归一与消息会话定位
 * ====================================================
 *
 * 为什么集中在这里，而不是把 112 个 `def(...)` 逐个改签名：
 * 1. 原协议 `system.capabilities` / `describe()` 与 MCP 的 `tools/list.inputSchema`
 *    必须吃同一份 Schema，不能各写一份互相漂移；
 * 2. JSON Schema 只用最小公分母子集（type/properties/required/items/enum/description），
 *    禁 `$ref`/`oneOf`/`anyOf`/`allOf`/`const`，避免 Gemini 系模型注册工具失败；
 * 3. 参数别名与 `msg.send` 会话反查对 `/rpc` 和 `/mcp` 同时生效，行为一致。
 */
export class ParamError extends Error {
    constructor(code, message, http = 400) {
        super(message);
        this.name = 'ParamError';
        this.code = code;
        this.http = http;
    }
}
const str = (description = '') => (description ? { type: 'string', description } : { type: 'string' });
const num = (description = '') => (description ? { type: 'number', description } : { type: 'number' });
const bool = (description = '') => (description ? { type: 'boolean', description } : { type: 'boolean' });
const arr = (items, description = '') => ({
    type: 'array', items, ...(description ? { description } : {}),
});
const obj = (properties, required = []) => ({
    type: 'object',
    properties,
    ...(required.length ? { required } : {}),
});
const rawObj = (description = '') => ({ type: 'object', ...(description ? { description } : {}) });
const KIND = () => ({ type: 'string', enum: ['group', 'c2c', 'guild', 'dm'], description: '会话类型：group 群聊 / c2c 单聊 / guild 子频道 / dm 私信' });
const SCOPE = { type: 'string', enum: ['global', 'bot', 'chat', 'silence'] };
const PAGE = { limit: num('条数上限'), beforeSeq: num('只取比该 seq 早的记录'), offset: num('偏移量') };
const GROUP_T = { groupOpenid: str('群 openid') };
const GROUP_M = {
    ...GROUP_T,
    memberOpenids: arr(str('成员 openid'), '成员 openid 列表（也可传单数 memberOpenid）'),
    memberOpenid: str('单个成员 openid（memberOpenids 的别名）'),
};
const MEDIA_IN = {
    url: str('公网可访问的媒体 URL（最省上下文，优先推荐）'),
    path: str('框架所在机器上的本地文件绝对路径（同机部署优先推荐）'),
    dataBase64: str('文件二进制 base64（大文件建议改用 url 或 path）'),
    fileName: str('文件名（带扩展名，如 a.png）'),
    fileType: num('官方 file_type：1 图片 / 2 视频 / 3 语音 / 4 文件'),
    voice: bool('是否按语音处理'),
    scene: KIND(),
    target: str('会话 openid（group 传 groupOpenid，c2c 传 userOpenid）'),
};
/** 全部 112 个内置方法的输入 Schema（required 只填源码里明确强制的参数） */
export const METHOD_SCHEMAS = {
    'system.hello': obj({}),
    'system.ping': obj({}),
    'system.capabilities': obj({}),
    'runtime.status': obj({}),
    'runtime.logs': obj({ limit: num('日志行数（1–500，默认 200）'), level: str('最低日志级别') }),
    'gate.get': obj({}),
    'gate.set': obj({ scope: SCOPE, paused: bool('是否暂停'), chatId: str('会话 openid（scope=chat/silence 时用）'), ms: num('暂停毫秒数（silence）') }, ['scope']),
    'ledger.recent': obj({ chatId: str('会话 openid（不给则跨会话）'), kind: KIND(), ...PAGE, withPeople: bool() }),
    'ledger.around': obj({ seq: num('账本 seq（也可传 aroundId）'), aroundId: str('账本事件 id'), before: num('前几条'), after: num('后几条'), maxGapMs: num('最大时间间隔毫秒') }),
    'ledger.search': obj({ q: str('整句搜索词（自动拆词）'), terms: arr(str('关键词')), chatId: str('限定会话'), userId: str('限定发言人'), kind: KIND(), limit: num('条数上限'), offset: num('偏移') }),
    'ledger.mediaPaths': obj({ limit: num('条数上限'), chatId: str('限定会话') }),
    'qq.methods': obj({ risk: str('按风险过滤 read/write/danger'), query: str('名称过滤') }),
    'quota.get': obj({ chatId: str('会话 openid'), kind: KIND() }),
    'system.events': obj({}),
    'qq.call': obj({ method: str('QQApi 方法名（用 qq.methods 查）'), args: arr({ description: '位置参数' }, '参数数组（最多 12 项）'), confirm: bool('danger 级接口需显式 true') }, ['method']),
    'msg.typing': obj({ kind: KIND(), chatId: str('单聊对方 openid') }, ['chatId']),
    'msg.send': obj({
        kind: KIND(), chatId: str('目标会话 openid（只传 eventId/msgId 且账本可查时可省）'),
        content: str('文本正文（与 msgId/eventId/富媒体至少给一个）'), text: str('content 的别名'),
        msgId: str('被动回复引用的平台 msg_id'), eventId: str('事件 event_id'),
        msgSeq: num('被动回复序号'), receivedAt: num('原消息接收时间戳 ms（用于被动窗口判定）'),
        clientMsgId: str('5 分钟幂等键'), requestId: str('请求追踪 id'), isWakeup: bool('是否互动召回消息'),
        markdown: rawObj('markdown 载荷'), keyboard: rawObj('按钮键盘'), media: rawObj('富媒体载荷'),
        card: rawObj('图文卡片'), ark: rawObj('ARK 模板'), messageReference: rawObj('引用消息对象'),
        dry: bool('true = 只演练校验与目标定位，不真正发送（MCP 扩展参数，协议忽略）'),
    }),
    'msg.reply': obj({
        msgId: str('要回复的原消息 msgId（与 eventId 至少给一个）'), eventId: str('原消息 eventId'),
        content: str('回复正文'), text: str('content 的别名'),
        kind: KIND(), chatId: str('可选；显式给时必须与原消息会话一致，防串群'),
        clientMsgId: str('幂等键'), requestId: str('请求追踪 id'),
        markdown: rawObj(), keyboard: rawObj(), media: rawObj(), card: rawObj(), ark: rawObj(),
        dry: bool('true = 只返回定位结果不发送'),
    }),
    'msg.retract': obj({ chatId: str('会话 openid（必填）'), msgId: str('要撤回的平台 msg_id'), kind: KIND() }, ['chatId', 'msgId']),
    'msg.stream': obj({
        chatId: str('单聊对方 openid'), openid: str('同 chatId'), kind: KIND(),
        contentRaw: str('分片文本'), content: str('同 contentRaw'),
        index: num('分片序号（从 0 起）'), state: num('1 中间片 / 10 结束片'), mode: str('append 或 replace'),
        contentType: str('text 或 markdown'), streamId: str('串联同一条流式消息的 id（与 msgId/eventId 三选一）'),
        msgId: str(), eventId: str(), msgSeq: num('覆盖自动占用的 msg_seq'), streamMsgId: str('首片返回的 stream_msg_id'),
    }),
    'msg.get': obj({ msgId: str('消息 id'), eventId: str('事件 id') }),
    'people.list': obj({ query: str('搜索词'), limit: num('条数'), offset: num('偏移'), chatId: str('限定会话') }),
    'group.info': obj(GROUP_T, ['groupOpenid']),
    'group.mute': obj({ ...GROUP_M, seconds: num('禁言秒数（0 解除）') }, ['groupOpenid']),
    'group.kick': obj({ ...GROUP_M, refuseForever: bool('是否拒绝再次加群'), reason: str('理由') }, ['groupOpenid']),
    'group.join': obj({ ...GROUP_T, action: str('approve 同意 / reject 拒绝（或枚举值）'), joinRequestId: str('入群申请 id'), memberOpenid: str('成员 openid'), reason: str('理由') }, ['groupOpenid']),
    'group.mute_status': obj(GROUP_T, ['groupOpenid']),
    'group.ban_all': obj({ ...GROUP_T, mode: str('always 全员禁言 / none 关闭'), enable: bool('true 开 / false 关'), confirm: bool('二次确认') }, ['groupOpenid']),
    'group.members': obj({ ...GROUP_T, cursor: str('分页游标'), limit: num('条数') }, ['groupOpenid']),
    'group.member': obj({ ...GROUP_T, memberOpenid: str('成员 openid') }, ['groupOpenid', 'memberOpenid']),
    'group.blacklist': obj({ ...GROUP_T, action: str('add/remove/list'), memberOpenid: str('成员 openid'), memberOpenids: arr(str()) }, ['groupOpenid']),
    'group.strategy': obj({ ...GROUP_T, cursor: str('游标') }),
    'group.strategy_admin': obj({
        action: str('create / update / delete / execute / whitelist'), strategyId: str('策略 id'),
        groupOpenids: arr(str()), groupIds: arr(str('QQ 群号')), userIds: arr(str()),
        enabled: bool(), op: str('操作'), confirm: bool(),
    }, ['action']),
    'identity.resolve': obj({ uin: str('QQ 号或群号'), openid: str('openid'), kind: str('类型') }),
    'identity.list': obj({ kind: str('过滤类型') }),
    'identity.bind': obj({ uin: str('QQ 号 / 群号'), openid: str('对应 openid'), kind: str('类型'), nickname: str('备注名') }, ['uin', 'openid']),
    'identity.unbind': obj({ uin: str('QQ 号 / 群号'), openid: str('openid') }, ['uin']),
    'plugin.list': obj({}),
    'plugin.get': obj({ id: str('插件 id') }, ['id']),
    'plugin.enable': obj({ id: str('插件 id') }, ['id']),
    'plugin.disable': obj({ id: str('插件 id') }, ['id']),
    'plugin.reload': obj({ id: str('插件 id') }, ['id']),
    'plugin.config.get': obj({ id: str('插件 id') }, ['id']),
    'plugin.config.set': obj({ id: str('插件 id'), patch: rawObj('要合并的配置补丁') }, ['id', 'patch']),
    'plugin.tool.list': obj({}),
    'plugin.tool.call': obj({ name: str('插件工具名'), args: rawObj('工具参数'), msg: rawObj('附带的会话上下文') }, ['name']),
    'plugin.dev.read': obj({ id: str('插件 id（目录名）'), path: str('可选文件相对路径；不传则返回文件清单') }, ['id']),
    'plugin.dev.write': obj({
        id: str('插件 id（目录名，仅允许小写字母/数字/-/_）'),
        files: rawObj('要写入的文件映射，如 { "index.js": "export default ..." }（最多 30 个、总 1MiB 内）'),
        path: str('单文件写入时的相对路径（与 content 搭配，替代 files）'),
        content: str('单文件写入时的文本内容'),
        template: str('不传 files 时按模板生成骨架：tool（默认，纯 AI 工具）或 command（命令+工具共用逻辑）'),
        name: str('骨架模板用的显示名'),
        description: str('骨架模板用的功能描述'),
        toolName: str('骨架模板 registerTool 的工具名'),
        command: str('骨架模板斜杠命令名'),
        enable: bool('写完是否启用并热加载，默认 true'),
        backup: bool('覆盖前是否备份已有文件，默认 true'),
        checkSyntax: bool('写前是否做 JS/JSON 语法预检，默认 true'),
    }, ['id']),
    'events.subscribe': obj({
        kinds: arr({ type: 'string' }, '会话类型过滤'),
        events: arr({ type: 'string' }, '事件名过滤'),
        chatIds: arr({ type: 'string' }, '会话 id 过滤'),
        includeOutbound: bool('是否接收机器人出站消息事件 outbound（默认 false 不推）'),
        reset: bool('传 true 清除当前连接过滤恢复默认'),
    }),
    'plugin.panel': obj({ id: str('插件 id') }, ['id']),
    'plugin.dashboard': obj({}),
    'commands.list': obj({ includeHidden: bool('是否包含隐藏命令') }),
    'config.get': obj({}),
    'bot.nickname.sync': obj({}),
    'config.set': obj({
        name: str('机器人显示名'), commandPrefix: str('命令前缀'), owners: arr(str('主人 openid/QQ')),
        whitelist: arr(str('白名单')), rateLimit: rawObj('限流设置'), groupManage: rawObj('群管开关'),
        media: rawObj('媒体设置'), ledger: rawObj('账本设置'), intents: num('intents 位掩码'),
    }),
    'media.upload': obj({ ...MEDIA_IN, markdownImage: bool('上传为 Markdown 素材图'), retain: bool('素材图是否保留') }),
    'media.send': obj({ ...MEDIA_IN, chatId: str('目标会话 openid'), kind: KIND(), msgId: str('被动回复 msg_id'), eventId: str('事件 event_id'), alt: str('图片描述') }),
    'media.convert': obj({ ...MEDIA_IN }),
    'media.markdownImage': obj({ ...MEDIA_IN }),
    'media.image.list': obj({}),
    'media.image.delete': obj({ imageId: str('素材 id'), id: str('同 imageId'), confirm: bool('需 true') }, ['imageId']),
    'media.image.send': obj({ ...MEDIA_IN, chatId: str(), kind: KIND(), alt: str(), retain: bool() }),
    'media.voice': obj({ ...MEDIA_IN }),
    'media.fetch': obj({ url: str('远端图片/文件 URL'), save: bool('true 落盘到临时目录返回 path'), toFile: bool('同 save') }, ['url']),
    'media.upload.begin': obj({ scene: str('group 或 c2c'), target: str('群或用户 openid'), size: num('文件字节数'), fileName: str(), fileType: num(), chatId: str('target 别名'), kind: str('scene 别名') }, ['scene', 'target']),
    'media.upload.chunk': obj({ uploadId: str('begin 返回的上传 id'), index: num('分块序号（0 起）'), dataBase64: str('本块 base64') }, ['uploadId', 'index', 'dataBase64']),
    'media.upload.finish': obj({ uploadId: str('上传 id') }, ['uploadId']),
    'media.upload.abort': obj({ uploadId: str('上传 id') }, ['uploadId']),
    'ledger.context': obj({ aroundId: str('账本事件 id'), before: num(), after: num(), maxGapMs: num() }, ['aroundId']),
    'ledger.timeline': obj({ chatId: str('会话 openid'), anchorSeq: num('锚点 seq'), before: num(), after: num(), maxGapMs: num() }, ['chatId']),
    'ledger.stats': obj({}),
    'delivery.get': obj({ requestId: str('投递 requestId') }, ['requestId']),
    'delivery.recent': obj({ limit: num(), chatId: str() }),
    'qr.svg': obj({ text: str('要编码成二维码的短文本（≤300 字）') }, ['text']),
    'roles.resolve': obj({ userId: str('用户 openid'), chatId: str('会话 openid'), groupOpenid: str('群 openid') }, ['userId']),
    'reach.get': obj({ target: str('用户或群 openid'), kind: KIND() }, ['target']),
    'reach.note': obj({ target: str('用户或群 openid'), kind: KIND(), reachable: bool(), note: str('备注') }, ['target']),
    'gate.silence': obj({ chatId: str('会话 openid'), ms: num('安静毫秒数（正数）'), groupOpenid: str('群 openid（别名）') }, ['chatId', 'ms']),
    'plugin.data.get': obj({ id: str('插件 id'), key: str('键名（不给则读全部）') }, ['id']),
    'plugin.data.set': obj({ id: str('插件 id'), key: str('键名'), value: {} }, ['id', 'key']),
    'plugin.data.delete': obj({ id: str('插件 id'), key: str('键名') }, ['id', 'key']),
    'plugin.data.clear': obj({ id: str('插件 id'), confirm: bool('需 true') }, ['id']),
    'plugin.config.reset': obj({ id: str('插件 id'), confirm: bool('需 true') }, ['id']),
    'plugin.groups.get': obj({ id: str('插件 id') }, ['id']),
    'plugin.groups.set': obj({ id: str('插件 id'), chatId: str('会话 id'), enabled: bool() }, ['id', 'chatId']),
    'plugin.market': obj({ query: str('关键词'), source: str('源'), refresh: bool() }),
    'plugin.versions': obj({ id: str('插件 id') }, ['id']),
    'plugin.updates': obj({}),
    'plugin.install': obj({ id: str('插件 id（市场 id）'), version: str('版本'), confirm: bool() }),
    'plugin.remove': obj({ id: str('插件 id'), confirm: bool('需 true') }, ['id']),
    'plugin.update': obj({ id: str('插件 id'), version: str('目标版本'), confirm: bool() }, ['id']),
    'plugin.update.all': obj({ confirm: bool() }),
    'plugin.rescan': obj({}),
    'plugin.load': obj({ id: str('插件 id'), path: str('目录') }),
    'plugin.unload': obj({ id: str('插件 id') }, ['id']),
    'plugin.forget': obj({ id: str('插件 id'), confirm: bool() }, ['id']),
    'dev.status': obj({}),
    'dev.session.check': obj({ verify: bool('联网核验票据'), appid: str('指定机器人 AppID') }),
    'dev.bots': obj({}),
    'dev.bot.get': obj({ appid: str('机器人 AppID') }, ['appid']),
    'dev.bot.focus': obj({ appid: str('机器人 AppID') }, ['appid']),
    'dev.bot.set': obj({ appid: str('机器人 AppID'), ipWhitelist: arr(str('IP 白名单')), connection: rawObj('连接方式'), profile: rawObj('资料') }, ['appid']),
    'dev.scope.get': obj({ appid: str('AppID'), type: str('类型') }),
    'dev.scope.set': obj({ appid: str('AppID'), action: num('1 加 / 2 删'), kind: str('user / group'), ids: arr(str('QQ 号或群号')) }, ['appid']),
    'dev.bot.avatar': obj({ appid: str('AppID'), src: rawObj('图片 { dataBase64 / url / avatarId, fileName }') }, ['appid']),
    'dev.login.scan': obj({ appid: str('指定机器人 AppID') }),
    'dev.login.scan.cancel': obj({}),
    'dev.login.import': obj({ ticket: str('平台登录票据') }),
    'dev.login.logout': obj({}),
    'dev.session.remember': obj({ enable: bool() }),
    'dev.browser.set': obj({ browser: str('浏览器路径或名称') }),
    'ext.list': obj({}),
    'ext.call': obj({ id: str('扩展 id'), method: str('方法'), params: rawObj('参数') }),
    'ext.call.reply': obj({ requestId: str('请求 id'), ok: bool(), data: {}, error: rawObj() }),
    'ext.command.reply': obj({ requestId: str('请求 id'), reply: str() }),
    'ext.register': obj({ id: str('扩展 id'), name: str('名称'), tools: arr(rawObj()), commands: arr(rawObj()) }),
};
/** 内置方法的 Schema（动态 tool.* 自带 parameters 优先；其余兜底给空对象 Schema） */
export function builtinMethodSchema(name) {
    return METHOD_SCHEMAS[name] ?? { type: 'object', properties: {} };
}
const hasOwn = (o, k) => Object.prototype.hasOwnProperty.call(o, k);
/**
 * 参数别名归一（返回新对象，不改调用方原对象；主参数已存在时绝不覆盖）。
 * 只在 Schema 里确有目标字段时映射 `groupId → groupOpenid`，避免误塞给不认它的方法。
 */
export function normalizeMethodParams(name, params) {
    if (!params || typeof params !== 'object' || Array.isArray(params))
        return params;
    const out = { ...params };
    const props = METHOD_SCHEMAS[name]?.properties ?? {};
    if (!hasOwn(out, 'groupOpenid') && hasOwn(out, 'groupId') && props.groupOpenid) {
        out.groupOpenid = String(out.groupId ?? '');
    }
    if (props.memberOpenids) {
        if (!hasOwn(out, 'memberOpenids') && hasOwn(out, 'memberOpenid')) {
            out.memberOpenids = [String(out.memberOpenid ?? '')];
        }
        else if (typeof out.memberOpenids === 'string') {
            out.memberOpenids = [out.memberOpenids];
        }
    }
    if (props.content && !hasOwn(out, 'content') && hasOwn(out, 'text')) {
        out.content = String(out.text ?? '');
    }
    if ((name === 'msg.send' || name === 'media.send') && !out.kind && !out.chatId && out.groupOpenid) {
        out.kind = 'group';
        out.chatId = String(out.groupOpenid);
    }
    if (name === 'msg.get' && !out.msgId && out.eventId)
        out.msgId = String(out.eventId);
    if (name.startsWith('media.')) {
        if (!out.scene && out.kind && (out.kind === 'group' || out.kind === 'c2c'))
            out.scene = out.kind;
        if (!out.target) {
            const t = out.chatId || out.groupOpenid;
            if (t)
                out.target = String(t);
        }
        if (!out.fileType && out.fileTypeName) {
            const ft = { image: 1, 'image/png': 1, video: 2, voice: 3, audio: 3, file: 4 }[String(out.fileTypeName).toLowerCase()];
            if (ft)
                out.fileType = ft;
        }
    }
    if (name === 'media.image.delete' && !out.imageId && out.id)
        out.imageId = String(out.id);
    return out;
}
const isChatKindStr = (k) => k === 'group' || k === 'c2c' || k === 'guild' || k === 'dm';
function readRowTarget(row) {
    if (!row || typeof row !== 'object')
        return null;
    const kind = row.kind;
    const chatId = String(row.chatId ?? row.chat_id ?? '').trim();
    if (!isChatKindStr(kind) || !chatId)
        return null;
    return { kind, chatId, at: Number(row.at) || 0, msgId: String(row.msg_id ?? row.msgId ?? '').trim() };
}
function findLedgerRow(R, p) {
    const L = R?.ledger;
    if (!L)
        return null;
    const eventId = String(p?.eventId ?? '').trim();
    const msgId = String(p?.msgId ?? '').trim();
    const tries = [
        eventId ? () => L.get?.(eventId) : null,
        eventId ? () => L.byMsgId?.(eventId) : null,
        msgId ? () => L.byMsgId?.(msgId) : null,
        msgId ? () => L.get?.(msgId) : null,
    ].filter(Boolean);
    for (const fn of tries) {
        try {
            const r = fn();
            if (readRowTarget(r))
                return r;
        }
        catch {
            /* 继续试下一个查询口 */
        }
    }
    return null;
}
/**
 * 解析 `msg.send` / `msg.reply` 的会话与被动回复上下文。
 *
 * - 显式给了 `kind + chatId`：沿用原语义；若同时给了 `msgId/eventId` 且账本查到
 *   原消息属于**另一个会话**，抛 `TARGET_MISMATCH` 防串群。
 * - 只给 `eventId` / `msgId`：从账本反查 `kind / chatId / at`（被动回复窗口基准）。
 * - 两者都不够：抛 400，绝不静默回退成 `c2c` 发错对象。
 */
export function resolveMessageTarget(R, p = {}) {
    const explicitChat = String(p?.chatId ?? '').trim();
    const explicitKind = isChatKindStr(p?.kind) ? String(p.kind) : '';
    const hasAnchor = Boolean(String(p?.eventId ?? '').trim() || String(p?.msgId ?? '').trim());
    const row = hasAnchor ? findLedgerRow(R, p) : null;
    const fromRow = readRowTarget(row);
    const msgIdOf = (explicit) => (explicit ? String(explicit) : (fromRow?.msgId || ''));
    if (explicitChat && explicitKind) {
        if (fromRow && (fromRow.chatId !== explicitChat || fromRow.kind !== explicitKind)) {
            throw new ParamError('TARGET_MISMATCH', `目标会话 (${explicitKind}:${explicitChat}) 与原消息所在会话 (${fromRow.kind}:${fromRow.chatId}) 不一致，已拒绝以防串群`, 409);
        }
        const mid = msgIdOf(p?.msgId);
        return {
            kind: explicitKind,
            chatId: explicitChat,
            receivedAt: Number(p?.receivedAt) || fromRow?.at || 0,
            ...(mid ? { msgId: mid } : {}),
            ...(p?.eventId ? { eventId: String(p.eventId) } : {}),
        };
    }
    if (!fromRow) {
        throw new ParamError('BAD_PARAMS', '要给 kind 和 chatId；若只给 eventId / msgId 自动定位，账本里必须能查到这条原消息');
    }
    if (explicitChat && explicitChat !== fromRow.chatId) {
        throw new ParamError('TARGET_MISMATCH', '显式 chatId 与原消息所在会话不一致', 409);
    }
    const mid = msgIdOf(p?.msgId);
    return {
        kind: fromRow.kind,
        chatId: fromRow.chatId,
        receivedAt: Number(p?.receivedAt) || fromRow.at || 0,
        ...(mid ? { msgId: mid } : {}),
        ...(p?.eventId ? { eventId: String(p.eventId) } : {}),
    };
}
/**
 * 把 `events.subscribe` 参数编译成 `sink` 过滤器（返回 null 表示清空过滤）。
 * 默认不加任何过滤，行为与旧版完全一致。
 */
export function compileEventFilter(p) {
    if (!p || typeof p !== 'object')
        return null;
    if (p.reset === true || p.clear === true)
        return null;
    const toList = (v) => (Array.isArray(v) ? v.map((x) => String(x)).filter(Boolean) : (v ? [String(v)] : []));
    const kinds = toList(p.kinds ?? p.kind);
    const events = toList(p.events);
    const chatIds = toList(p.chatIds ?? p.chatId);
    const includeOutbound = p.includeOutbound === true;
    if (!kinds.length && !events.length && !chatIds.length && !includeOutbound)
        return null;
    const frameFilter = (frame) => {
        if (!frame || frame.type !== 'event')
            return true;
        if (frame.event === 'outbound' && !includeOutbound && !events.includes('outbound'))
            return false;
        if (events.length && !events.includes(String(frame.event)))
            return false;
        const data = frame.data ?? {};
        const chatId = data.chat?.chatId ?? data.chatId ?? '';
        const kind = data.chat?.kind ?? data.kind ?? '';
        if (kinds.length && !kinds.includes(String(kind)))
            return false;
        if (chatIds.length && !chatIds.includes(String(chatId)))
            return false;
        return true;
    };
    return { kinds, events, chatIds, includeOutbound, frameFilter };
}
