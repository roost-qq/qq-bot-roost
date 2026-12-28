# Roost 内建 MCP 接入参考（协议、配置与开发者说明）

本文面向写客户端、桥接器或二次开发的读者。给最终用户与 AI 的安装步骤见 `docs/MCP安装指南.md`。

## 1. 架构与端点

```
BotRuntime（每只机器人一个实例）
  └─ HostBridge（ts-src/host/index.ts）
       ├─ methods（createMethods，宿主协议方法表，统一走 methods.call 校验 scope/参数归一）
       ├─ 宿主协议 HTTP/WS 服务（host.enabled=true 时：POST /rpc、GET /events、GET /ws、GET /health）
       └─ McpEndpoint（host.mcp.enabled=true 时创建）
            ├─ 若宿主 HTTP 服务在跑：挂载到同一 http.Server 的 /mcp（mcpHandler 分流）
            └─ 若 host.enabled=false（或宿主监听未起来）：自己起一个只服务 /mcp 的 http.Server
```

- `/mcp` 挂载在宿主 `server.ts` 最前端分流，自带独立的 token 与 Origin 校验，因此 `mcp.token` 与 `host.token` 可以不同；`host.token` 为空时 `host.enabled=false` 不影响 `/mcp` 使用 `mcp.token`。
- `host.enabled=false` 只开 MCP 的监听模式下，除 `/mcp`、`/mcp/` 和 `/.well-known/oauth-*` 以外的所有路径（包括 `/rpc`、`/events`、`/ws`）一律返回 **HTTP 404**。
- 只要 `mcp.enabled=true` 且进程内 MCP 或宿主任一在跑，`HostBridge.onMessage` / `onEvent` 就会把入站消息与通知推进 `HostBridge.buffer` 环形缓冲并递增 `seq`——因此只开 MCP 不开 `/rpc` 时 `roost_events_wait` 照样能收到消息。
- `ws` 是可选依赖：MCP 全链路只用 `node:http` 与 `node:crypto` 等内置模块，没有安装 `ws` 也能完整工作。
- 实际端口发现：桥在启动成功后将 `{ url, port, host, scopes, hasOwnToken, pid }` 写入 `<ROOST_HOME>/data/mcp-endpoints.json`（默认 `<Roost根>/data/mcp-endpoints.json`）。**文件中绝不写明文 token**；停止或重启前会清理属于本 PID 的对应机器人条目。写入用临时文件 + `rename` 原子替换，同进程多机器人串行合并写。

## 2. 配置字段（`host.mcp`）

在 `config/bots/<botId>.json` 的 `host.mcp` 下，或面板「外接 → MCP 服务」编辑（走 `PUT /api/host` 的 `{ mcp: {...} }` 热生效）。`saveBotConfig` 的白名单规范化 `normalizeHostConfig` 已包含 `mcp`，面板保存其它配置不会把它抹掉。

| 字段 | 默认值 | 说明 |
|---|---|---|
| `enabled` | `false` | 开启 MCP 端点。与 `host.enabled`（`/rpc` 开关）独立 |
| `token` | `""` | MCP 专属 token（≥16 字符）。留空则继承外层 `host.token`；两者都为空时**拒绝监听**（绝不裸奔） |
| `scopes` | `["read", "message"]` | 申请的 scope 列表（`read` 始终有） |
| `allowManage` | `false` | `manage` 总闸。`allowManage=true` 且 `scopes` 含 `manage` 时才有 `manage` 权限 |
| `allowRemote` | `false` | 非回环监听（如 `0.0.0.0`）必须显式开 `allowRemote`（或外层 `host.allowRemote`） |
| `port` | `0` | MCP 独立监听（`host.enabled=false`）时的端口。`0` = 优先 `host.port`，否则按 botId 哈希分配（6800 起），被占顺延（`EADDRINUSE`/`EACCES` 自动换端口，含 Hyper-V 保留段处理） |
| `toolMode` | `"standard"` | `"standard"` 只平铺高频内置方法 + 8 个 `roost_*` 工具；`"all"` 平铺所有未被黑名单剔除且在 scope 内的方法 |
| `confirmMode` | `"auto"` | `"auto"` 启用高危确认（MRTR 弹窗或 `confirm` 预览）；`"off"` 关闭额外 MCP 确认层（底层方法自身的 `confirm:true` 硬校验仍生效） |
| `allowExcluded` | `false` | 逃生口：允许突破 14 个默认黑名单（**必须同时 `allowManage=true`** 才生效；默认关闭） |
| `legacyElicitation` | `false` | `true` 时允许对 2025 代且声明 `elicitation`、且已建立 `GET /mcp` SSE 流的会话发反向 `elicitation/create`（30s 超时按取消处理）。默认关 |
| `enabledTools` | `[]` | 非空时工具列表只保留其中列出的工具（可写工具名或方法原名）；支持防锁死保留名（见 §4） |
| `disabledTools` | `[]` | 从工具列表中隐藏指定工具（防锁死保留名不可隐藏） |
| `allowedOrigins` | `[]` | 额外允许的 `Origin` 字符串白名单（默认同源或 Origin 与 Host 一致即放行；非浏览器客户端不带 `Origin` 恒放行） |

**安全红线**：

- `config.set` 的白名单（`CONFIG_KEYS`）不含 `host`，所以模型不能通过 `config.set` 改 `host.mcp.*` 或 `host.token` 给自己提权或换钥匙。
- 修改 `host.mcp` 只能通过面板 API（管理员鉴权）或直接改配置文件重启。面板 `GET /api/host` 只返回 `mcp.tokenSet` / `mcp.useOwnToken`，**从不回显 token 明文**；`PUT /api/host` 传 `{ mcp: { token: "auto" } }` 只在当次响应里以 `issuedMcpToken` 返回一次新生成的 32 位 hex token，并已持久化到 `config/bots/<id>.json`。
- `token` 传 `null` 表示清空专属 token 恢复继承 `host.token`；若清空后两个 token 皆空且 `mcp.enabled=true`，接口返回 400 拒绝保存。

### 命令行启动参数（`src/main.js`）

| 参数 | 行为 |
|---|---|
| `--no-web` | 不启动网页可视化面板（也不弹浏览器），机器人照常连 QQ，宿主协议与 MCP 照常可用 |
| `--mcp` | 本次运行对所有启用机器人强制 `host.mcp.enabled=true`；若 `mcp.token` 与 `host.token` 皆空，自动生成 32 位 hex 并保存到该机器人 `config/bots/<id>.json` 的 `host.mcp.token` |
| `--mcp-only` | `--no-web` + `--mcp` 简写：只跑「QQ 机器人 + MCP」，不开网页可视化面板（机器人本身照常连 QQ 上线） |

### 面板接口变更（`ts-src/web/server.ts`）

- `GET /api/host`：新增 `cfg.mcp`（脱敏，含 `tokenSet`、`useOwnToken`）与顶层 `mcp`（`running`、`port`、`url` 等实时状态）。
- `PUT /api/host`：支持 `body.mcp` 部分合并更新（只改传入的字段）；支持 `token: "auto"`（服务端生成并一次性回传 `issuedMcpToken`）、`token: null`（恢复继承）；保存后调用 `rt.host.reconfigure` 立即热生效，无需重启进程、无需 `ws`。
- `POST /api/bots/qr/apply`：入参 `{ taskId, botId?, name? }`，用服务端保存的 `bindKey` 轮询解密后直接保存配置、查 AppID 冲突并上线（已有 bot 更新 `rt.cfg` + 重置 `tokens` + `goOnline()`；新 bot 调 `onBotAdd`）。**响应 JSON 中永不包含 `appSecret` 字段**。旧 `/api/bots/qr/poll` 保留不变。
- `POST /api/system/shutdown`：仅允许回环来源（校验 `req.socket.remoteAddress` 为 `127.*` / `::1` / `::ffff:127.*`）调用，触发与 `/api/shutdown` 相同的优雅停机 `onShutdown`（清理 SQLite、实例互斥与退出回调），供本地 CLI `--stop-roost` 使用。

---

## 3. MCP 传输与协议规范（`ts-src/host/mcp/server.ts`）

### 3.1 支持的协议修订版与协商规则

| 代际 | 版本号 | 入口与特征 |
|---|---|---|
| 现代无状态代 | `2026-07-28` | 客户端先 `server/discover`（或显式发 `Mcp-Protocol-Version: 2026-07-28` 的 POST）。无会话也可直接 POST；响应带 `resultType: "complete"`，列表响应带 `ttlMs: 0, cacheScope: "private"` |
| 握手会话代 | `2025-11-25`、`2025-06-18`、`2025-03-26`、`2024-11-05` | 走 `initialize` 握手。服务端**永远正常应答 `initialize`**，若客户端请求的协议版本在上述列表内则原样回显，否则回 `2025-11-25`（**绝不给握手客户端回 `2026-07-28`**） |

关键协商细节（为了兼容 DSH 内置 MCP SDK 2.x 与 Claude Code 2.1.292 实测探针）：

- **`server/discover` 零阻塞同步秒回**，响应 `result` 只包含 4 个字段：`protocolVersion`（`"2026-07-28"`）、`capabilities`、`serverInfo`（`{name:"roost",version}`）、`instructions`（前 512 字含 `roost_verify`、`msg_reply`、`roost_rpc` 核心指引）。不建会话。
- **`initialize` 响应头返回 `Mcp-Session-Id: <uuid>`**；后续请求客户端带 `Mcp-Session-Id` 与 `Mcp-Protocol-Version` 头。会话上限 64 个，超出按最早未活跃淘汰。
- 请求带了一个**不存在或已过期**的 `Mcp-Session-Id` → 返回 **HTTP 404**（MCP 规范约定的会话失效信号，主流客户端与我们的 stdio 桥收到 404 会自动重握手）。
- 纯通知（`notifications/initialized`、`notifications/cancelled` 等）或客户端反向请求的回执帧 → 处理内部状态后回 **HTTP 202** 空体。
- `DELETE /mcp`（带 `Mcp-Session-Id`）销毁会话，返回 200 `{ ok: true }`。
- 请求体上限 **16 MiB**，超限返回 413。JSON-RPC 方法错误（如 `-32601` Method not found、`-32602` 未知资源/Prompt）以 **HTTP 200 + JSON-RPC `error` 对象**返回；工具执行层错误用工具结果的 **`isError: true` + `structuredContent.error`** 返回，方便模型读取后自我修正。
- 响应 `Content-Type` 为 `application/json`（普通一问一答）；`GET /mcp` 提供 `text/event-stream` SSE 流用于服务端主动推送通知（`tools/list_changed`、资源订阅更新 `resources/updated`、日志 `notifications/message`、以及可选开启的 2025 代反向弹窗）。客户端不建 GET 流也完全可用（如 Zed）。

### 3.2 鉴权与 Origin（防 OAuth 误触发）

- Token 读取顺序：`Authorization: Bearer <token>` → `?access_token=` 查询参数 → `x-roost-token` 头。比较用 `crypto.timingSafeEqual`。
- **401 响应绝不带 `WWW-Authenticate` 头**；对 `/.well-known/oauth-protected-resource` 和 `/.well-known/oauth-authorization-server` 一律返回 **404**。因为 Roost 使用静态 Bearer 凭证，没有 OAuth 授权端点——若带 `WWW-Authenticate` 会诱导 Zed、OpenCode 等客户端去启动 OAuth 授权流（弹浏览器卡死）。
- Origin 校验：无 `Origin` 头（所有非浏览器 MCP 客户端）直接放行；有 `Origin` 时要求其 host 与请求 `Host` 一致或在 `allowedOrigins` 中，否则 HTTP 403。

---

## 4. 工具投影、裁剪与 `roost_*` 特殊工具

### 4.1 命名与 Schema 规则

- 内置/动态宿主方法 `name` 映射为 MCP 工具名：非字母数字下划线短横线字符替换为 `_`（如 `msg.send` → `msg_send`、`tool.xxx` → `tool_xxx`），长度 ≤40 字符（超长截断加 6 位 sha1 后缀保证唯一）。
- 调用时**两种名字都认**：传 `msg_send` 或传原方法名 `msg.send` 都能路由到同一方法。
- `inputSchema` 来自 `method-schemas.ts` 集中定义（并与 `describe()` / `system.capabilities` 共用同一数据源），再经 `cleanJsonSchema` 清洗为最小子集：`type` / `properties` / `required` / `items` / `enum` / `description` / `minimum` / `maximum` / `minLength` / `maxLength`——**不含 `$ref` / `$defs` / `oneOf` / `anyOf` / `allOf` / `const`**，兼容 Gemini 系最严格的 Schema 解析器。动态插件 `tool.*` 自带的 `parameters` 同样经清洗后输出。
- 每个工具都带全 4 个 `annotations`：`readOnlyHint`、`destructiveHint`、`idempotentHint`、`openWorldHint`（供 Codex `default_tools_approval_mode="writes"` 等原生审批策略识别；`qq.call` 因能写官方接口，`readOnlyHint` 恒为 `false`）。
- 工具名长度上限 40 + 常见前缀（如 Gemini `mcp_roost_` 前缀后约 ≤50 字符），低于 Gemini 63 字符截断线；Gemini 下服务器名请固定用 `roost`（不要带下划线 `_`，否则 Gemini 的 `mcp_<name>_<tool>` 切分解析器会误判）。

### 4.2 默认剔除名单（14 个，工具列表与 `roost_rpc` 双重拦截）

| 类别 | 方法 | 原因 |
|---|---|---|
| 内部协议回执/上报（3） | `ext.register`、`ext.call.reply`、`ext.command.reply` | 依赖 DSH 内部回执通道；AI 调 `ext.register` 会按「整组重建」清空宿主已注册的扩展命令（极易搞坏线上 DSH 扩展命令） |
| 本机桌面 GUI 与登录态（7） | `dev.login.scan`、`dev.login.scan.cancel`、`dev.login.import`、`dev.login.logout`、`dev.session.remember`、`dev.browser.set`、`dev.bot.focus` | 会在框架所在电脑弹/关浏览器窗口、写开发者票据或踢登录态，远程 AI 自己无法扫码；`dev.bot.focus` 还会切本机窗口 |
| 开放平台高危写（3） | `dev.bot.set`、`dev.scope.set`、`dev.bot.avatar` | 改 IP 白名单填错会直接弄断网关连接；改资料/头像走面板或专门流程更稳 |
| 面板 UI 专用渲染（1） | `qr.svg` | 返回 SVG 字符串给网页渲染用，模型读不了 SVG；需要二维码用扫码登录返回的图片文件 |

这 14 个方法在宿主协议里的 scope **保持原样**（`ext.register` / `ext.call.reply` / `ext.command.reply` 仍为 `message` scope），只有 MCP 策略层拦截——确保 DSH 通过原有宿主协议 `/rpc` 注册扩展的能力完全不受影响。

另外保留 4 个只读开发者诊断方法供 AI 排障：`dev.status`、`dev.session.check`、`dev.bots`、`dev.bot.get`（以及 `dev.scope.get`）。

### 4.3 `toolMode` 与裁剪保护

- `standard`：平铺消息、账本、群管、插件管理（含远程插件开发 `plugin.dev.*`）、媒体、身份、配置查看/修改等高频方法 + 8 个 `roost_*` 工具，**并直接平铺插件通过 `ctx.registerTool` 注册的非隐藏动态工具 `tool.*`**（工具名 `tool_<原工具名>`，清洗规则同下；`ownerOnly`/`admin` 插件工具因 scope 为 `manage` 仅在开启 `allowManage` 时下发，普通插件工具 `message` scope 即可调用）。冷门内置能力一个不少，经 `roost_tools_search` 搜到后直接用原工具名调用或 `roost_rpc` 调用即可。
- `all`：平铺全部未被黑名单剔除、且当前 scope 允许的内置与动态方法。
- `enabledTools` / `disabledTools`：支持同时填工具名（如 `msg_send`）或宿主方法名（如 `msg.send`）。**防配置锁死保护**：`roost_verify`、`roost_tools_search`、`roost_describe`、`roost_rpc`、`roost_job`、`roost_events_wait` 六个入口始终保留，即使被写进 `disabledTools` 或被排除在 `enabledTools` 外也不会消失。`enabledTools` 中拼错、匹配不到任何已知工具的名字会记入 `roost_verify` 的 `tools` checklist `warn`（附 `fix` 列出未知名字）。

### 4.4 8 个特殊 `roost_*` 工具

| 工具 | scope | 说明 |
|---|---|---|
| `roost_verify` | `read` | 自检清单（`checklist` 数组：`token`、`scopes`、`method_schemas`、`blacklist`、`tools`、`gateway`、`forward_all`、`host_rpc`；各项 `ok` 为 `true` / `'warn'` / `false`，失败或告警附 `fix` 建议） |
| `roost_tools_search` | `read` | 按 `query` 关键词搜索方法（方法名命中权重最高、描述次之）与特殊工具，返回 `method`、`name`（工具名）、`scope`、`desc`、`callableWithCurrentScopes` |
| `roost_describe` | `read` | 传 `name` 或 `names`（≤20）查方法/工具的完整 `parameters` Schema、所需 `scope`、确认级别（`none`/`confirm`） |
| `roost_rpc` | `read`（方法内部另查真实 scope） | `{ method, params?, confirm?, async? }` 兜底直调任意宿主方法；同样过黑名单与确认检查；`async:true` 后台执行返回 `jobId` |
| `roost_batch` | `read`（逐项查真实 scope） | `{ calls: [{ name, params }], async? }` 最多 20 项**按顺序**执行；每项独立检查 scope/黑名单/确认，部分失败不影响其他项；返回 `{ ok, total, okCount, failCount, results }`。批量内仅接受宿主方法名（不嵌套 `roost_*` 特殊工具） |
| `roost_job` | `read` | `{ jobId, waitMs?, cancel? }` 查询或取消后台任务。`waitMs` 可阻塞等待最多 30 秒直到完成；完成任务保留 10 分钟、最多保留 64 个 |
| `roost_events_wait` | `read` | `{ since?, timeoutMs?, limit?, chatIds?, kinds?, events?, includeOutbound? }` 长轮询收消息/事件：`timeoutMs` 默认 25000、上限 55000；`since` 省略默认从当前 `seq` 往后等新事件，`since: 0` 拉当前缓冲。**默认只收用户发来的入站消息**；传 `includeOutbound: true`（或在 `events` 中含 `'outbound'`）可同时收到机器人与插件发出的出站回复（`event: 'outbound'`）。返回 `{ ok, nextCursor, count, events, timeout, hasMore, gap? }`；游标无论过滤与否都向前推进，缓冲过期返回 `gap` 并把 `nextCursor` 推进到最新 |
| `roost_media_upload` | `message` | 包装 `media.upload`：支持 `url` / `path` / `dataBase64`（自动剥 `data:...;base64,` 前缀，也认 `base64`/`data` 别名）、`kind`+`chatId` 或 `scene`+`target`；`fileType` 默认 1（图片）。大文件强烈建议传 URL 或本机路径避免 base64 撑爆模型上下文 |

**长任务模型**：刻意**不实现** MCP 协议级 `tasks/get` / `tasks/result` / `tasks/list` / `tasks/cancel`（这些请求返回 JSON-RPC `-32601`）。原因：`2026-07-28` 已重构 Tasks 为官方扩展，而 DSH 内置的 MCP SDK 2.x 对跨时代方法会在客户端本地直接拦截拒绝发送，主流 harness 支持率极低。统一改用 `async: true` 立即返回 `jobId` + 普通工具 `roost_job` 轮询，任何 harness 都通用，且不受客户端默认 60 秒工具超时杀掉。

---

## 5. 高危操作确认模型（MRTR 与 `confirm` 双轨）

### 5.1 哪些操作算高危（`confirmPolicyOf`）

- `config.set` 修改 `owners` 或 `whitelist`（改其他键如 `commandPrefix` 不弹窗，但仍受 `manage` scope 控制）。
- `qq.call` 目标接口在 `OFFICIAL_ENDPOINTS` 中风险档为 `danger` 时（可用 `methods.ts` 导出的 `qqApiRisk(name)` 查询）。
- 插件写操作：`plugin.install`、`plugin.remove`、`plugin.update`、`plugin.update.all`、`plugin.load`、`plugin.unload`、`plugin.forget`、`plugin.config.set`、`plugin.config.reset`、`plugin.tool.call`、`plugin.dev.write`（远程写入插件源码等于在主进程执行新代码，必须确认）。
- 身份与群管不可逆项：`identity.bind`、`identity.unbind`、`group.ban_all`、`plugin.data.clear`、`media.image.delete`。
- **普通 `msg.send`、`msg.reply`、撤回、普通群禁言等日常操作不触发此确认层**（只要求 `message` scope）。

### 5.2 三种执行路径（`confirmMode: "auto"` 时）

1. **现代代（`2026-07-28`）且客户端声明了 `capabilities.elicitation`** → 走 **MRTR**：
   - 首次调用返回 `resultType: "input_required"`，带 `inputRequests.confirm`（`method: "elicitation/create"`，`mode: "form"`，`requestedSchema` 含 `approved` 布尔字段但 **`required: []` 为空**——兼容 Claude Code 对布尔 `required` 的限制）以及签名的 `requestState`。
   - 客户端弹窗后携带原参数 + `requestState` + `inputResponses: { confirm: { action: "accept" } }` 重试。
   - `requestState` 为 HMAC-SHA256 签名（密钥为服务实例内存随机 256 位）的 token，内含目标方法名、去除 `confirm` 后的**规范化参数 sha256 哈希**、一次性 `nonce`、120 秒过期时间。
   - 校验严格把关：签名不符拒绝；过期拒绝；参数哈希不一致拒绝（防换参数重放）；**nonce 一次性消费，第二次重放同一 `requestState` 返回 `CONFIRM_REPLAYED` 拒绝执行**。只有全部校验通过后才消费 nonce（校验失败不烧 nonce，客户端可修正后重试）。
   - 只有用户 `accept` 且（未填 `content.approved` 或 `approved !== false`）时执行；`decline`、`cancel`、空结果一律返回 `isError: true`（`USER_DECLINED`），**绝不执行，也绝不降级去试别的确认方式**。
2. **不支持 MRTR 弹窗的客户端（绝大多数 2025 代会话、DSH 默认空 capabilities、Gemini、Zed、Claude Code `-p` 等）**：
   - 未传 `confirm: true` → 返回 `isError: true` + `structuredContent: { ok: false, error: { code: "CONFIRM_REQUIRED", ... }, confirmRequired: true, preview: { method, summary, params } }`（预览中的密钥类字段已打码）。
   - 含义是「请把预览告知用户并征得明确同意后，加 `confirm: true` 重试」。未确认**绝不会由服务端替用户自动确认**。
   - 传了 `confirm: true` → 服务端自动向底层宿主方法补 `confirm: true` 并执行（底层如 `plugin.remove`、`plugin.data.clear` 自身要求 `confirm:true` 的检查也会通过）。
3. **可选 `legacyElicitation: true`**：仅对 2025 代会话、声明了 `elicitation` 且已建立 `GET /mcp` SSE 流的客户端，服务端反向发 `elicitation/create`（30 秒超时按 `cancel` 拒绝，不执行也不降级）。

当 `confirmMode: "off"` 时跳过这层额外确认，但宿主底层方法自己的 `confirm: true` 硬校验仍然有效。

---

## 6. Resources、Prompts、Completions、Logging

所有能力的权威入口都是 **Tools**；Resources 只是只读镜像，不支持资源的客户端（Zed、Windsurf、Cherry 部分模式）不会损失任何功能。

- **Resources**（`application/json`）：
  - `roost://status`（运行与 MCP 快照）、`roost://config`（脱敏配置，来自 `config.get`）、`roost://messages/recent`（最近 20 条消息事件）、`roost://plugins`（插件列表）、`roost://capabilities`（只读方法名与发现提示）。
  - 模板（`resources/templates/list`）：`roost://messages/chat/{chatId}`、`roost://plugin/{id}`。
  - 订阅：`resources/subscribe` / `resources/unsubscribe`（每会话最多 32 个 URI）；有新事件入缓冲时通过 GET SSE 推送 `notifications/resources/updated`（每会话节流 1.5 秒一次）。
- **Prompts**（`prompts/list`、`prompts/get`）：`roost_reply_context`（附最近会话上下文并引导用 `msg_reply` 回复）、`roost_diagnose`（只读排障流程引导）、`roost_setup`（配置核对与自检引导）。
- **Completions**（`completion/complete`）：对参数名 `chatId` / `groupOpenid` / `target` 补全缓冲中出现的会话 ID；`id` / `pluginId` 补全已加载插件 id；`method` 补全方法名（最多返回 20 个候选）。
- **Logging**：`logging/setLevel` 接受标准级别；会话设为 `debug` / `info` / `notice` 后，工具调用完成时通过 GET SSE 推送 `notifications/message`（仅含 `{ method, ok, ms }` 元数据，**默认关闭且不推聊天正文**）。
- **动态刷新**：调用插件启停/装卸/重扫或 `config.set` 后向所有 GET SSE 流推送 `notifications/tools/list_changed`（200ms 防抖）。

---

## 7. 宿主协议补全（对 `/rpc` 与 `/mcp` 同时生效）

| 改动 | 说明 |
|---|---|
| 新增 `msg.reply` | scope `message`。入参 `msgId` 或 `eventId`（必填其一）+ `content`（或 `text` 别名）及富媒体字段；自动反查会话并携带原 `msgId` 被动回复与 `receivedAt` 窗口基准；支持 `dry: true` 只返回定位与 payload 不发送 |
| `msg.send` 会话自动定位与防串群 | 只传 `eventId` / `msgId` 时通过账本（`ledger.get` 按 eventId，`ledger.byMsgId` 按官方 `msg_id`）反查 `kind`、`chatId` 与 `at`；显式给了 `kind`+`chatId` 又给了 `eventId`/`msgId` 且查到原消息属于**别的会话**时抛 `TARGET_MISMATCH`（HTTP 409）拒绝发送；账本也查不到时返回 `BAD_PARAMS`，绝不默认成 `c2c` 乱发。支持 `dry: true` 演练 |
| 集中 `parameters` Schema | 新建 `ts-src/host/method-schemas.ts`，`methods.describe()` 对全部内置方法（及动态 `tool.*` 工具）统一附带 `parameters` JSON Schema，`system.capabilities` 与 MCP `tools/list` 同源 |
| 参数别名归一 | 在 `methods.call` 统一执行（不改原对象、主参数存在不覆盖）：schema 含 `groupOpenid` 时 `groupId` 可代填；`memberOpenids` 缺省或传字符串时自动从 `memberOpenid` / 字符串包成数组；`content` 缺省时收 `text`；`msg.get` 收 `eventId` 别名；`media.*` 收 `kind`/`chatId` 映射为 `scene`/`target`；`media.image.delete` 收 `id` 别名 |
| 新增 `events.subscribe` | scope `read`，入参 `{ kinds?, events?, chatIds?, includeOutbound?, reset? }`。对 WS 长连接在服务端 `broadcast` 时按过滤条件投递；HTTP 单次 POST 调用时如实返回 `applied: false` 并附说明。默认不过滤入站事件且**绝不推 `outbound`**，老客户端 100% 兼容 |
| scope 安全提级 | `dev.bot.focus`（`read`→`manage`）、`dev.bot.set` / `dev.scope.set` / `dev.bot.avatar`（`message`→`manage`）。文档旧账修正见 `docs/宿主协议v1.md` |
| 插件工具 `tool.*` 上下文剥离与 Schema 兜底 | 动态 `tool.<name>` 调用支持附带 `msg: { chatId?, userId?, kind?, userName? }` 作为工具上下文（传给插件 `execute` 的 `call.chatId`/`call.userId` 等），并自动从工具参数 `args` 中剥离 `msg` 再做顶层 schema 校验；插件未声明 `parameters` 时自动补 `{ type: 'object', properties: {} }` |
| 出站事件 `outbound`（默认关闭） | `Outbound` 新增多观察者 `addSentListener(fn)`（与面板使用的 `onSent` 单槽位并存互不干扰），`HostBridge` 在启动时挂载、停止时退订，将成功发出的回复推入事件缓冲（含 `chatId`、`content`、`plugin`、`source`、`traceId`、`replyTo`、`msgId`）并广播。**广播默认只发给显式订阅的连接**（SSE `/events?...&includeOutbound=1`，或连接内 `events.subscribe({ includeOutbound: true })`）；`roost_events_wait` 默认也过滤掉 `outbound`，除非显式传 `includeOutbound: true` |

---

## 7A. AI 远程写插件与调用插件能力的两条通道（`plugin.dev.*`）

### 两条通道的本质区别（务必分清）

| | `ctx.command`（斜杠命令） | `ctx.registerTool`（插件工具） |
|---|---|---|
| 面向 | QQ 群里的人类用户 | **AI 模型** |
| 结果去哪 | `msg.reply` 发到**当前 QQ 会话**（给人看） | `execute` 的返回值**原样作为 RPC/MCP 返回值回给模型**，**不自动往任何 QQ 会话发消息** |
| 上下文 `msg` / `call.chatId` | 消息来源会话 | **仅数据上下文参数**（按群/按人取数据、算权限），**不是回复投递地址** |

因此：**AI 使用插件功能、让插件辅助模型做事，应一律走 `tool.*` 工具通道**。插件开发者若同时想给人和 AI 用，应把核心逻辑抽成公共函数：`ctx.command` 里调完再 `msg.reply` 发群，`ctx.registerTool` 里调完直接 `return` 结果给模型。AI 拿到工具返回的结果后，自行决定是否调用 `msg_reply` / `msg_send` 以及发到哪个会话。

### `plugin.dev.read`（scope `read`）

参数 `{ id, path? }`：
- 不传 `path`：返回 `plugins/<id>/` 的文件清单（跳过 `node_modules`、`.git`、运行时产物目录）、`dir`、`exists`、`hasIndex`、`hasManifest`、`sharedAcrossBots: true`。
- 传 `path`（相对路径）：返回 `{ id, dir, path, content, size }`。只允许文本后缀（`.js/.mjs/.cjs/.json/.md/.txt/.py/.yml/.yaml`），单文件 ≤ 512KiB，严格拒绝绝对路径、`..` 和 `.` 路径段。

### `plugin.dev.write`（scope `manage` + 高危确认）

参数：
- `id`（必填）：插件目录名，`^[a-z0-9][a-z0-9_-]{0,63}$`（且内建插件 `index.js` 导出的 `id` 必须与目录名一致）。
- `files`（推荐）：`{ "index.js": "...", "lib/x.js": "..." }` 一次提交多文件；也可用单文件简写 `path` + `content`。
- `template`：不传 `files` 时按骨架模板生成 `index.js`——`'tool'`（默认，生成 `ctx.registerTool` + `ctx.menu` 骨架，`execute` 返回结构化结果不发群）或 `'command'`（生成核心函数 + `ctx.command` 发群 + `ctx.registerTool` 返回结果的双通道骨架）。可选 `name`（显示名）、`description`、`toolName`、`command` 定制骨架。
- 可选开关：`enable`（默认 `true`：加入启用名单、启用并热加载/重载；传 `false` 只写文件不动运行状态）、`backup`（默认 `true`）、`checkSyntax`（默认 `true`）。

执行保证：
1. **先全量预检，后落盘**：检查相对路径白名单（禁路径穿越、禁写 `node_modules` 等保留子目录）、仅允许 `.js/.mjs/.cjs/.json/.md/.txt/.py` 文本后缀、单文件 ≤ 256KiB、单次 ≤ 30 个文件且总大小 ≤ 1MiB；对 JSON 做 `JSON.parse`、对 ESM 跑 `node --input-type=module --check` 语法检查、校验 `index.js` 声明的 `id` 与目录一致。**任一文件不合格整批零落盘**并返回明确 `BAD_PARAMS` 错误（供 AI 修正后重发）。
2. **备份**：覆盖已存在且内容有变化的文件前，原文件先备份到 `data/plugin-dev-backups/<botId>/<id>/<时间戳>/`（不在插件目录内，避免干扰热重载签名），响应返回 `backupDir`。
3. **热加载闭环**：写盘期间挂起 `plugin-watch`（防止多文件写一半被轮询加载），写完后加入启用名单、启用并执行 `reload`/`load`/`rescan`；结束后恢复监视并让它以当前已加载状态重建基线（不会 2 秒后再重载一遍）。
4. **返回值**：`{ ok, id, dir, skeleton, written, bytes, backupDir, enable, loaded, loadError?, tools, sharedAcrossBots, hint }`——`tools` 是本插件刚注册的工具清单（含 `method: "tool.<name>"` 与所需 `scope`），AI 拿到后**下一轮即可直接调用验证**（普通插件工具 `read+message` scope 即可，`standard` 模式下已直接平铺在 `tools/list` 中）。若加载失败，文件保留在磁盘上且返回 `loaded: false` 与 `loadError` 供 AI 阅读错误继续修改。
5. **多机器人提示**：`plugins/` 目录在框架内全局共享；本方法写入后只自动热重载当前机器人的插件运行时，其他机器人实例如需同步可对其调用 `plugin.reload`（`manage` 实例下调用）。

---

## 8. 主流 Harness 兼容矩阵（实测与源码核查结论）

| Harness | 协议与鉴权实测/官方行为 | Elicitation（确认） | 适配要点（我们服务端已处理） |
|---|---|---|---|
| **DeepSeek Harness (DSH)** | `@deepseek-ai/dsh-mcp-client`：支持 `stdio` 与 `streamable-http`（`url` + `headers`），默认 `mode:"auto"` **先 `server/discover` 走 `2026-07-28`**，失败回退 `initialize`；工具超时默认 60s；支持 `on-demand` 工具目录（描述截断到 160 字） | **客户端写死 `capabilities: {}`（不支持弹窗）** | 自动落到 `confirm` 参数预览 + DSH 原生工具审批；我们 `server/discover` 秒回且只有 4 个干净顶层字段（SDK 2.x 会严格校验 codec），`ttlMs: 0` 防缓存；不接协议级 `tasks/*`（SDK 2.x 本地拦截跨代方法） |
| **Claude Code** | 先 `server/discover`（要求 1–2s 内应答），回退 `initialize` 2025-11-25；`headers` 支持 | 声明支持，但**仅交互式终端弹**；`-p` / 无人值守不弹 | 2025 会话默认走 `confirm` 预览 + Claude Code 权限框；2026 且声明弹窗时走 MRTR（布尔不进 `required`） |
| **Codex CLI / IDE** | Streamable HTTP `url` + `http_headers` 或 `bearer_token_env_var`；`tool_timeout_sec` 默认 60s；读取 `instructions` | 支持，但非交互 / `mcp_elicitations` 关闭时**自动 decline** | decline 严格不执行不降级；`annotations` 四标志完整支持 Codex `writes` 审批模式；`instructions` 前 512 字含核心指引 |
| **Cursor / VS Code** | stdio + Streamable HTTP `headers` | 官方文档支持 | VS Code 配置键是 `servers`；stdio 桥兼容 |
| **Gemini CLI / Qwen Code** | `httpUrl`（`url` 是旧 SSE）；`timeout` 毫秒；`versionNegotiation`（Qwen）`legacy`/`auto` 皆可 | 不保证 → 走 `confirm` | 严格最小 Schema 子集（无 `$ref`/`oneOf` 等）；工具 FQN 长度远低于 63 截断线 |
| **WorkBuddy** | stdio（自动把 `command:"node"` 映射到托管 Node）与 HTTP `url` | 按声明 | 改配置需手动「信任」；`--install --client workbuddy` 默认生成最干净的 `command:"node"` 桥 |
| **Zed / Cline / Roo 等** | stdio 最稳；部分客户端不发 GET SSE 流，只收 `POST` 的 JSON 响应；Zed 只用 `initialize`（2024-11-05/2025-06-18） | Zed 等不支持弹窗 → `confirm` | 所有核心能力 100% 走 Tools（Resources 纯只读镜像），不依赖 GET 流也能完成长轮询、确认与自检；静态 Bearer 401 不带 `WWW-Authenticate` 防误入 OAuth |

---

## 9. 本地 CLI（`src/mcp-stdio.js`）与源码对应关系

源码在 `ts-src/mcp-stdio.ts`（入口与参数分发）和 `ts-src/mcp-stdio/*.ts`：

| 模块 | 职责 |
|---|---|
| `ts-src/mcp-stdio/args.ts` | 参数解析、取值旗标表与 `--help` 帮助文本 |
| `ts-src/mcp-stdio/local.ts` | 纯本地文件读取（`config/bots/*.json`、`config/bot.json`、`data/ports.json`、`data/mcp-endpoints.json`）、面板 HTTP 调用（`X-Access-Key` 优先，401/403 时 `loginPassword` 走 `/api/login` 换 `roost_sid` Cookie 重试）、`/healthz` 探测（兼容 503 + `dirHash` 校验）、`resolveBridgeTarget`（`--url` 显式远端时不偷读本机 token） |
| `ts-src/mcp-stdio/bridge.ts` | `StdioBridge`（L2 stdio↔HTTP，SSE 实时透传、404 重握手重试、`notifications/cancelled` 中止在途请求、stdout 只写协议帧）、`runHttpBridge`（L3 转发 HTTP 服务，支持 `port:0`）、`preflightCheck`（`--check`） |
| `ts-src/mcp-stdio/node-resolver.ts` | `resolveNodeBinary`（每个候选实跑 `-e process.versions.node` 验证 ≥22.13，防 Electron/Bun 的 `process.execPath` 伪装）、`ensurePortableNode`（下载官方 Node 22 LTS + `SHASUMS256.txt` sha256 校验 + `tar` 解压去套娃到 `<Roost>/node` 并写 `node-path.txt`） |
| `ts-src/mcp-stdio/clients.ts` | 20+ 客户端定义（配置路径、`mcpServers`/`servers`/`mcp.servers`/`context_servers`/TOML/YAML 片段模板）、JSONC 注释检测、备份 + 原子合并写入、卸载只删 `roost`、官方 CLI 优先回退 |
| `ts-src/mcp-stdio/bootstrap.ts` | `--probe`、`--enable-mcp`、`--start-roost`（detached + 日志文件 fd 重定向 + 写 `data/roost-launch.json`，绝不用 `stdio:'inherit'`）、`--stop-roost`（优先 `/api/system/shutdown` 优雅停机，兜底强杀校验 PID 属于本目录）、`--qr-start` / `--qr-poll`（深脱敏剥除 `appSecret`）、`--apply-credentials`（默认用完即删临时文件） |

内置测试文件（全部已接入 `npm test` 与 `test:all`）：

- `test/mcp-protocol-methods.mjs`（Schema 与最小子集、别名、scope 提级与 `ext.*` 不受影响、自动定位防串群、`msg.reply`、`events.subscribe`、白名单落盘保留 `host.mcp`）
- `test/mcp-core.mjs`（双代协议、`server/discover` 最小字段、`resultType`/`ttlMs`、鉴权/Origin/无 `WWW-Authenticate`、工具投影/裁剪/防锁死、14 黑名单双拦截、确认双轨与 MRTR HMAC 重放/篡改测试、Jobs、长轮询与 gap、Resources/Prompts/Completions/Logging/GET SSE、结果封装）
- `test/mcp-integration.mjs`（真实 `HostBridge` 只开 MCP 无 `/rpc` 无 `ws`、同端口共享与热关闭、发现文件零 token 与收消息缓冲、`handleQrApply` 零泄密、面板 `/api/host` token 一次性回传与 `/api/system/shutdown`）
- `test/mcp-stdio.mjs`（真实子进程 stdio 桥 stdout 纯度、会话透传、上游重启会话失效 404 自动重握手、stdin 关闭干净退出、2026 无状态桥、L3 HTTP 桥、`--check` 退出码）
- `test/mcp-install.mjs`（Node 解析器与校验、SHA256 拒绝、20+ 客户端模板、临时 HOME 安装/卸载/备份/JSONC/PRINT_ONLY/Codex TOML/CodeBuddy 优先级、模拟本地面板全流程扫码与凭证零泄密）
- `test/mcp-harness-compat.mjs`（模拟 DSH SDK 2.x、Claude Code 2.1.292 回退、Codex 自动 decline 与 annotations、Gemini Schema/FQN 限制、Zed 纯 POST 2024-11-05、远端 `--url` 不偷读本机 token）
