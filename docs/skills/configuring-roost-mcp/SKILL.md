---
name: configuring-roost-mcp
description: Use after Roost MCP is installed to adjust its permissions/scopes (read, message, allowManage), token (dedicated vs inherited or rotation), toolMode (standard vs all), enabledTools/disabledTools trimming, confirmMode, forwardAll message reception, connection form (stdio bridge, shared /mcp port, standalone MCP-only listener, L3 HTTP bridge), and to diagnose runtime issues such as NO_SCOPE, EXCLUDED_METHOD, CONFIRM_REQUIRED, missing tools, port changes, or messages not arriving. Do not use for first-time installation, initial client registration, or installing the Roost framework itself (use installing-and-activating-roost-mcp instead).
---

# Configuring Roost MCP

## Overview

本 skill 负责 Roost 内建 MCP 的**运行期配置与排障**。Roost MCP 是框架内建能力：端点为各机器人的 `/mcp`，配置存放在该机器人的 `host.mcp` 配置段（落盘于 `config/bots/<botId>.json`），本地 stdio 桥入口为 `<ROOST_DIR>/src/mcp-stdio.js`。

核心安全边界（改配置前必须记住）：

1. `host.mcp.*` 与 `host.token` **不在 `config.set` 白名单里**——不能通过 MCP 工具改 MCP 自己的开关、token 或 `allowManage`（防模型自我提权与把自己锁死）。这些只能由管理员在面板「外接 → MCP 服务」修改、走面板 `PUT /api/host` 或命令行 `--enable-mcp`（经面板接口）修改。
2. `manage` 权限由 `allowManage` 一键总闸控制：面板勾「允许 manage」或 `--enable-mcp --allow-manage` 会自动把 `manage` 补进 `host.mcp.scopes`（`read` 恒在），高危操作仍需确认；`config.set` 不能自提权。仅 `scopes` 含 `manage` 而 `allowManage: false` 时仍无效；重复执行 `--enable-mcp` 不带 `--allow-manage` 会收回 `allowManage`。
3. 高危确认由 `confirmMode`（`auto` 默认 / `off`）和 MCP 协议能力共同决定；14 个黑名单方法默认双向拦截（工具列表与 `roost_rpc`）。

## Quick Reference

| 目的 | 方法 |
|---|---|
| 面板热改 `host.mcp`（不重启机器人） | 面板「外接 → MCP 服务」保存，或经本地面板 `PUT /api/host` 传 `{ mcp: {...} }`（`Content-Type: application/json`） |
| 命令行一键开 MCP（默认 `read+message`） | `node <ROOST_DIR>/src/mcp-stdio.js --enable-mcp --dir <ROOST_DIR>`（不带 `--allow-manage` 会把 `allowManage` 写回 false） |
| 一键开 `manage`（管理权限） | `node <ROOST_DIR>/src/mcp-stdio.js --enable-mcp --dir <ROOST_DIR> --allow-manage` 或在面板勾「允许 manage」（自动补齐 manage scope；高危操作仍需确认） |
| 只开 MCP 不开 `/rpc` | `host.mcp.enabled=true` 且 `host.enabled=false`（面板「开启宿主协议」关掉但保留 MCP；运行中通过面板或 `PUT /api/host` 热切换） |
| 连网页面板都不开 | 启动参数 `--mcp-only`（或 `--no-web --mcp`），或全局 `config/bot.json` 的 `webui.enabled: false` 后重启 |
| 检查当前实际配置与端口 | 面板查看，或 `node <ROOST_DIR>/src/mcp-stdio.js --discover --dir <ROOST_DIR>`（不含 token），以及让模型调 `roost_verify` |
| 自检与收消息排查 | `roost_verify`、`roost_events_wait`（`timeoutMs` ≤55000）、`runtime_status`、`runtime_logs` |

## Permission Model（权限层级）

- `read`：查状态、日志、账本、配置（已脱敏，`secret/token/password/apikey` 等键恒返回 `"********"`）、插件清单、只读官方接口等。始终有。
- `message`（默认开）：发消息/回复/撤回、媒体上传发送、群禁言/踢人/入群审批/群黑名单、`gate.set`，以及插件启用/停用/重载（`plugin.enable`/`plugin.disable`/`plugin.reload`）等（`events.subscribe` 是 `read` 级，不需要 `message`）。
- `manage`（默认关，由 `allowManage` 一键总闸控制；开启时自动补进 `mcp.scopes`）：
  - `config.set`（白名单共 11 个键：`name`、`commandPrefix`、`owners`、`whitelist`、`rateLimit`、`dedupWindowSec`、`messageLog`、`groupManage`、`media`、`ledger`、`intents`；**凭证、`appId`、`appSecret`、`baseUrl`、`connection`、`host` 一律拒收**）。
  - 插件安装/更新/卸载/重扫/加载/卸载运行时/清除残留记录（`plugin.install`/`update`/`update.all`/`remove`/`rescan`/`load`/`unload`/`forget`）、插件配置写与重置（`plugin.config.set`/`plugin.config.reset`）、插件工具调用（`plugin.tool.call` 以宿主身份调插件工具）、插件源码写入（`plugin.dev.write`）、群级插件开关（`plugin.groups.set`）、`plugin.data.*` 写清、身份绑定/解绑（`identity.bind`/`unbind`）、`group.ban_all`。
  - `qq.call` 的 `write` 级与 `danger` 级官方接口（`danger` 还要求高危确认）。
  - 被 `dev.*` 提级后的开放平台写方法（虽然在原协议是 `manage`，但在 MCP 里多数仍属于 14 个默认黑名单，不直接开放）。

### 高危确认（`confirmMode`）

- `confirmMode: "auto"`（默认）下，高危操作集合：`config.set` 仅在改 `owners`/`whitelist` 等敏感键时需确认（改其他白名单键不需要）、`qq.call` 的 danger 级，以及 `plugin.install`、`plugin.remove`、`plugin.update`、`plugin.update.all`、`plugin.load`、`plugin.unload`、`plugin.forget`、`plugin.dev.write`、`plugin.config.set`、`plugin.config.reset`、`plugin.tool.call`、`identity.bind`/`unbind`、`group.ban_all`、`plugin.data.clear`、`media.image.delete`：
  - 当客户端使用 `2026-07-28` 版 MCP 协议并声明 `elicitation` 能力时 → 走带 HMAC 签名、参数哈希绑定、一次性 nonce 防重放的真人弹窗确认（MRTR）。
  - 其他客户端（含 DSH 默认、Codex 非交互 decline、Gemini、Zed 等）→ 首次返回 `CONFIRM_REQUIRED` + 脱敏 `preview`；征得用户明确同意后传 `confirm: true` 重试。普通 `msg.send`/`msg.reply` 不会弹确认。
- `confirmMode: "off"`：跳过 MCP 额外确认层（仅建议完全受信环境；底层方法自身的 `confirm: true` 硬要求仍然存在）。
- 用户明确 `decline`/`cancel` 或弹窗超时：服务端绝不执行、绝不自动降级。

## Changing Common Settings（常见配置修改步骤）

### 1. 调整工具清单大小（`toolMode` / `enabledTools` / `disabledTools`）

- 默认 `toolMode: "standard"`：平铺约几十个高频方法 + 8 个 `roost_*` 工具，省模型上下文。
- 用户抱怨「找不到某功能」：**先教模型用 `roost_tools_search` 搜名字、`roost_describe` 查参数后直接调用或 `roost_rpc`**——非黑名单方法即使没在 `tools/list` 铺出，也允许直接调用或经 `roost_rpc` 调用（只要 scope 满足）。需要全部铺出时再改 `toolMode: "all"`。
- 用 `enabledTools` / `disabledTools` 精细裁剪时：
  - 支持填工具名（`msg_send`）或原方法名（`msg.send`）。
  - `roost_verify`、`roost_tools_search`、`roost_describe`、`roost_rpc`、`roost_job`、`roost_events_wait` 有**防锁死保护**始终保留。
  - 改完在 MCP 客户端里若工具列表没刷新：服务端列表已带 `ttlMs: 0` 且推送 `notifications/tools/list_changed`；若客户端仍用旧缓存，重启会话或重连即可。用 `roost_verify` 查 `checklist` 里的 `tools` 项看 `enabledTools` 是否有拼错的未知名字（`warn`）。

### 2. 密钥与 token 轮换

- **专属 token vs 继承 `host.token`**：
  - 本地 stdio 桥无需改客户端配置：桥从 `config/bots/<botId>.json` 自动读 `mcp.token || host.token`，运行中的 L2 stdio 桥会在下次请求重读本机新 token，上游会话失效（404）时自动重握手；若客户端仍报 401/404，重启客户端会话即可。
  - HTTP 直连客户端：需要把新 token 同步到客户端 `headers.Authorization`（或环境变量引用）。
- 生成 MCP 专属密钥有两条路径，**不要继承 `host.token`**（继承等于交出 `/rpc` 凭证）：
  - **面板路径**：点「生成专属密钥」→ 复制输入框明文 → 再点「保存并应用 MCP」才生效；旧 token 在保存后立即失效。
  - **API 路径**：`PUT /api/host` 传 `{"mcp":{"token":"auto"}}`，明文仅一次性在响应 `issuedMcpToken` 回传（之后 `GET /api/host` 只回 `tokenSet: true`），旧 token 立即失效。顶层 `{"token":"auto"}` 轮换的是宿主协议 `host.token`（响应字段 `token`），不要与 MCP 专属密钥混用；`--print` 只打印客户端配置片段，不生成密钥。
- 改完密钥用 `--check` 验证本地桥连通；旧 token 立刻失效。设置专属 `mcp.token` 时 `/mcp` 与 `/rpc` 凭证互不通用；留空继承 `host.token` 时二者相同。

### 3. 收消息设置（`forwardAll` 与长轮询用法）

- `host.forwardAll` 在 `host` 下（不在 `host.mcp` 下），只决定宿主/MCP 是否转发**已收到的**全量群消息，不能让机器人凭空开始收全量群消息：
  - 收全量群消息需要**两层权限**：① QQ 开放平台已为该机器人开通「群聊消息」能力与对应 intents；② 群主/管理员在手机 QQ 群设置里手动给该机器人开启「接收全量消息」。`forwardAll: true`（本框架默认）只管框架这一层，QQ 侧没开时平台本身就不下推。
  - 为 `false`：只推 @机器人、私聊等 `addressed` 的消息，适合灰度起步。
  - `forwardAll` **不在 `config.set` 白名单内**——管理员在面板「外接」勾选「推送全量群消息」或修改 `PUT /api/host` 顶层 `forwardAll`。`roost_verify` 的 `forward_all` 项会报告框架当前值（不会替你校验手机 QQ 群设置）。
- 模型收消息的标准循环：
  1. 首次 `roost_events_wait` 可传 `timeoutMs: 20000`（`since` 省略从当前最新往后等；想先看历史缓冲传 `since: 0`）。
  2. 保存返回的 **`nextCursor`**，下一次作为 `since` 传入。
  3. 若返回 `gap` 非空：说明游标落后于缓冲窗口，已自动推进到最新，告知模型有少量事件丢失。
  4. 客户端默认工具超时一般为 60s，因此 `timeoutMs` **不要超过 55000**。
- **向用户解释预期**：MCP 是「AI 客户端主动拉工具/资源」模型，不是 7×24 常驻在群里的 AI 会话进程。用户想要「消息一来 AI 自动搭话」时，走框架自带宿主协议（`/events` SSE 订阅 + `POST /rpc` 调 `msg.reply`）做常驻适配，或部署 dsh-roost 常驻宿主；完整开启步骤、事件/回复格式与零依赖示例见 `docs/MCP安装指南.md` 第 6 节（同时须遵守该节的灰度、防自循环、幂等与 `read + message` 最小权限清单）。

### 4. 远程访问与密钥处理要点

详见 `docs/MCP安装指南.md` 第 2.5 节，配置/排障时须守住：

- `/mcp` 是静态 Bearer 令牌（`mcp.token` 或继承 `host.token`），支持 `Authorization: Bearer`、`?access_token=`、`x-roost-token`；401 不带 `WWW-Authenticate` 防误触发 OAuth。**没有 OAuth、没有按客户端细粒度权限、没有多密钥/按客户端吊销**。
- 首选不暴露 `/mcp`：同机用 L2 本地 stdio 桥（客户端零密钥）；确需远程走 TLS 隧道/反向代理，由代理层做调用方鉴权（mTLS/OAuth/代理认证），MCP token 只在反代→后端这一跳。
- 远程 HTTP 直连必须生成 **MCP 专属密钥**，**不要继承 `host.token`**（会把 `/rpc` 宿主凭证一并交出）：
  - **面板路径**：点「生成专属密钥」→ 复制输入框明文 → 再点「保存并应用 MCP」才生效；旧 token 在保存后立即失效。
  - **API 路径**：`PUT /api/host` 传 `{"mcp":{"token":"auto"}}`，明文仅一次性在响应 `issuedMcpToken` 回传，旧 token 立即失效。
- 网络层：全程 HTTPS；监听地址由顶层 `host.host` 决定（`/mcp` 与 `/rpc` 共用），通过 `PUT /api/host` 传 `{"host":"<具体网卡IP>","allowRemote":true}` 修改，只监听具体网卡、不裸开 `0.0.0.0` / `::`；`host.mcp.allowRemote` 只是允许非回环监听的安全开关，不改监听地址；`host.mcp.allowedOrigins` 仅约束带 `Origin` 的浏览器请求，不替代鉴权；`host.enabled=true` 时同地址的 `/rpc`、`/events`、`/ws` 一并按 `host.token` 暴露。权限保持 `read+message`、`allowManage:false`、`confirmMode:"auto"`、不开 `allowExcluded`。
- **L3 独立 HTTP 桥绝不能直接对局域网/公网开放**：桥自身无鉴权且请求缺 `Authorization` 时会自动代填本机 token；默认只监听 `127.0.0.1`，共享必须前置反代鉴权。
- 轮换：`PUT /api/host {"mcp":{"token":"auto"}}` 后旧 token 立即失效，对端 401 需同步更新客户端配置；密钥不进共享客户端配置、聊天上下文或 git；多客户端隔离只能靠反代层或不同机器人实例各自独立的 `mcp.token`。

## Troubleshooting Matrix

| 报错 / 现象 | 排查路径 | 正解 |
|---|---|---|
| `NO_SCOPE` 提示需要 `manage` | `roost_verify` 看 `scopes` 列表 | 管理员在面板勾「允许 manage」或 `--enable-mcp --allow-manage`（一键自动补齐 manage scope；高危操作仍需确认）；仅 `scopes` 含 `manage` 而 `allowManage: false` 仍无效；不能通过 `config.set` 自提权 |
| `EXCLUDED_METHOD` | 看方法是否在 14 个黑名单 | 内部回执（`ext.register` 等）、本机弹窗扫码、`dev.bot.set` 等刻意不开放；只读诊断 `dev.status`/`dev.bots`/`dev.bot.get` 是开放的 |
| `CONFIRM_REQUIRED` | `structuredContent.preview` 是否有预览 | 把预览转告用户，用户同意后带 `confirm:true` 重调；不是故障，是防注入自批设计 |
| `CONFIRM_REPLAYED` / `CONFIRM_PARAMS_CHANGED` | MRTR 重试是否换了参数或复用了旧 `requestState` | 重新发起一次工具调用拿新确认状态，让用户重新确认 |
| `TARGET_MISMATCH`（409） | `msg.send`/`msg.reply` 传的 `chatId` 和原消息所在群是否不一致 | 去掉错误的显式 `chatId` 只传 `msgId`/`eventId` 自动定位，或修正为目标群 |
| 工具列表改了 `toolMode` 没变 | 客户端缓存或未重启会话 | 工具列表 `ttlMs: 0` 且服务端已发 `list_changed`；让用户重启客户端会话 |
| 端口重启后变了，HTTP 直连断 | 端口被占自动顺延或 Hyper-V 6800–6899 `EACCES` | HTTP 直连要固定端口时：同时开了 `/rpc` 须设 `host.port`（`/mcp` 与其共用），只开 MCP 才设 `host.mcp.port`，均选非保留段固定端口（如 18931，避开 6501–7100）并经面板或 `PUT /api/host` 修改；或改用 L2 stdio 桥（见 `docs/MCP安装指南.md` 第 4 节）自动发现真实端口 |
| 本地 stdio 桥报「本机发现文件里没有找到…」 | 框架没运行、MCP 没开启，或 `--bot` 名字写错 | 确认框架在运行并先跑 `--enable-mcp`（本机已装 Roost），再 `--discover` 看有哪些 botId；桥在会话中途 404 会自动恢复 |
| 改了客户端 JSON 不生效 | JSONC 文件被自动写跳过或改错文件（CodeBuddy CLI 只读第一个存在的文件；OpenCode 键是 `mcp.servers`） | 看 `--install` 返回的 `code`（`JSONC_COMMENTS` 会原样保留文件并给 `snippet`）；按 `docs/MCP安装指南.md` 客户端表核对路径与键名 |
