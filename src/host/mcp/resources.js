/**
 * MCP Resources（含模板与订阅）、Prompts 与参数补全（completion/complete）
 *
 * 所有核心能力同时 100% 可由 Tools 到达；Resources 只做只读镜像，方便支持资源的
 * 工作台挂载上下文，不支持 Resources 的客户端（如 Zed）也不会少任何能力。
 */
export const STATIC_RESOURCES = [
    { uri: 'roost://status', name: 'roost-status', title: 'Roost 运行与网关状态', description: '机器人运行状态、网关在线、MCP 与宿主协议快照（JSON）', mimeType: 'application/json' },
    { uri: 'roost://config', name: 'roost-config', title: 'Roost 当前配置（脱敏）', description: '已脱敏的运行时配置（token/secret 等不回明文）', mimeType: 'application/json' },
    { uri: 'roost://messages/recent', name: 'roost-recent-messages', title: '最近收到的消息事件', description: '缓冲区内最近 20 条入站消息（只读）', mimeType: 'application/json' },
    { uri: 'roost://plugins', name: 'roost-plugins', title: '插件列表', description: '已安装插件及其启用状态', mimeType: 'application/json' },
    { uri: 'roost://capabilities', name: 'roost-capabilities', title: '方法与工具能力摘要', description: '可用宿主方法与特殊工具清单（精简）', mimeType: 'application/json' },
];
export const RESOURCE_TEMPLATES = [
    { uriTemplate: 'roost://messages/chat/{chatId}', name: 'roost-chat-messages', title: '指定会话最近消息', description: '按会话 chatId 读取最近 20 条缓冲消息', mimeType: 'application/json' },
    { uriTemplate: 'roost://plugin/{id}', name: 'roost-plugin-detail', title: '单个插件详情与配置', description: '按插件 id 查看插件信息与脱敏配置', mimeType: 'application/json' },
];
export const PROMPTS = [
    {
        name: 'roost_reply_context',
        description: '读取指定 QQ 会话的最近上下文并给出回复引导（自动用 msg_reply 回原文）',
        arguments: [
            { name: 'chatId', description: '会话 chatId（不给则取最近活跃会话）', required: false },
            { name: 'count', description: '读取最近多少条上下文（默认 15）', required: false },
        ],
    },
    {
        name: 'roost_diagnose',
        description: '只读排查 Roost 连不上、收不到消息、发不出去等问题（先 roost_verify 再按清单定位，不乱改配置）',
        arguments: [{ name: 'issue', description: '遇到的问题描述（可选）', required: false }],
    },
    {
        name: 'roost_setup',
        description: '检查并引导完成 Roost MCP 的配置核对（权限、收消息开关、自检）',
        arguments: [{ name: 'goal', description: '希望 AI 通过 MCP 完成的目标（可选）', required: false }],
    },
];
function jsonContents(uri, data) {
    return [{ uri, mimeType: 'application/json', text: JSON.stringify(data, null, 2) }];
}
export async function listResources(mcp, uri) {
    const rt = mcp.runtime || {};
    const bridge = mcp.bridge || {};
    switch (uri) {
        case 'roost://status':
            return jsonContents(uri, {
                bot: { id: rt.id, name: rt.name, online: Boolean(rt.online), state: rt.state },
                mcp: mcp.snapshot(),
                host: typeof bridge.snapshot === 'function' ? bridge.snapshot() : { state: bridge.state, seq: bridge.seq },
            });
        case 'roost://config':
            return jsonContents(uri, await mcp.invokeRaw('config.get', {}));
        case 'roost://messages/recent': {
            const msgs = (bridge.buffer || []).filter((e) => e?.event === 'message').slice(-20);
            return jsonContents(uri, { count: msgs.length, messages: msgs });
        }
        case 'roost://plugins':
            return jsonContents(uri, await mcp.invokeRaw('plugin.list', {}));
        case 'roost://capabilities':
            return jsonContents(uri, {
                methods: mcp.describeMethods().filter((m) => m.scope === 'read').map((m) => m.name),
                hint: '完整带参方法请调 tools/list 或用 roost_tools_search / roost_describe',
            });
        default: {
            let m = /^roost:\/\/messages\/chat\/(.+)$/.exec(uri);
            if (m) {
                const cid = decodeURIComponent(m[1]);
                const rows = (bridge.buffer || []).filter((e) => e?.event === 'message' && (e.data?.chat?.chatId === cid || e.data?.chatId === cid)).slice(-20);
                return jsonContents(uri, { chatId: cid, count: rows.length, messages: rows });
            }
            m = /^roost:\/\/plugin\/(.+)$/.exec(uri);
            if (m) {
                const id = decodeURIComponent(m[1]);
                return jsonContents(uri, await mcp.invokeRaw('plugin.get', { id }));
            }
            return null;
        }
    }
}
export function getPromptMessages(mcp, name, args = {}) {
    if (name === 'roost_reply_context') {
        const count = Math.max(1, Math.min(50, Number(args.count) || 15));
        const buffer = (mcp.bridge?.buffer || []).filter((e) => e?.event === 'message');
        const chatId = String(args.chatId || buffer[buffer.length - 1]?.data?.chat?.chatId || '');
        const rows = (chatId ? buffer.filter((e) => e.data?.chat?.chatId === chatId) : buffer).slice(-count);
        return {
            description: 'Roost 会话上下文回复引导',
            messages: [
                { role: 'user', content: { type: 'text', text: `以下是 Roost 机器人（MCP 实例）在会话 ${chatId || '(最近活跃会话)'} 最近 ${rows.length} 条消息事件（JSON）：\n${JSON.stringify(rows, null, 2)}\n\n请阅读上下文判断是否需要回复。需要回复时优先调用 msg_reply（传最后一条相关消息的 msgId）或在非回复窗口用 msg_send；普通发消息不需要 confirm。不要编造你没看到的历史消息。` } },
            ],
        };
    }
    if (name === 'roost_diagnose') {
        const issue = String(args.issue || '连接或收发异常');
        return {
            description: 'Roost 只读排障引导',
            messages: [
                { role: 'user', content: { type: 'text', text: `请帮我排查 Roost QQ 机器人问题：${issue}\n\n请严格按以下顺序只读排查（未经我同意不要改配置、不要发测试消息到群里）：\n1. 调 roost_verify 查看 token/scope/网关在线/forwardAll 与自检 checklist；\n2. 调 runtime_status 与 system_hello 确认网关状态与当前 seq；\n3. 用 roost_events_wait（timeoutMs: 8000）或 roost://messages/recent 资源确认是否有入站消息到达框架；\n4. 若一条消息都没有且 forwardAll=false，可能是只收 @消息 或平台群全量消息权限未开；若 seq 在涨但没事件，检查过滤条件；\n5. 调 runtime_logs（limit: 80）和 gate_get 检查日志报错或暂停闸是否拦住；\n6. 汇总根因（区分代码问题 vs QQ 平台沙箱/白名单/intents/群主权限限制）和最小修复建议给我确认。` } },
            ],
        };
    }
    if (name === 'roost_setup') {
        const goal = String(args.goal || '确认 Roost MCP 已正确配置并可用');
        return {
            description: 'Roost MCP 配置核对引导',
            messages: [
                { role: 'user', content: { type: 'text', text: `目标：${goal}\n\n请先调用 roost_verify 获取 checklist，逐项检查失败或 warn 的项：确认 scope（manage 默认关闭，改设置需要管理员在面板打开 allowManage，不能自己通过 config.set 改 host.mcp.*）；收消息场景确认 forwardAll 设置与平台 intents；然后用一次只读调用（如 system_ping 或 plugin_list）验证工具链路，并把结果汇报给我。` } },
            ],
        };
    }
    return null;
}
/** completion/complete：补全 Prompt/工具的群 chatId、插件 id 等参数候选 */
export async function completeValue(mcp, params) {
    const argName = String(params?.argument?.name ?? '');
    const argVal = String(params?.argument?.value ?? '').toLowerCase();
    let candidates = [];
    if (argName === 'chatId' || argName === 'groupOpenid' || argName === 'target') {
        const seen = new Set();
        for (const e of mcp.bridge?.buffer || []) {
            const cid = e?.data?.chat?.chatId || e?.data?.chatId;
            if (cid && e?.event === 'message')
                seen.add(String(cid));
        }
        candidates = [...seen];
    }
    else if (argName === 'id' || argName === 'pluginId') {
        try {
            const r = await mcp.invokeRaw('plugin.list', {});
            const arr = Array.isArray(r) ? r : (r?.plugins || []);
            candidates = arr.map((x) => String(x?.id || '')).filter(Boolean);
        }
        catch { /* 插件系统未就绪时忽略 */ }
    }
    else if (argName === 'method') {
        candidates = mcp.describeMethods().map((m) => m.name);
    }
    const filtered = candidates.filter((v) => !argVal || v.toLowerCase().includes(argVal)).slice(0, 20);
    return { completion: { values: filtered, total: candidates.filter((v) => !argVal || v.toLowerCase().includes(argVal)).length, hasMore: false } };
}
