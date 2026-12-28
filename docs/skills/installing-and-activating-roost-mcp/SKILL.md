---
name: installing-and-activating-roost-mcp
description: Use when installing or registering the built-in Roost MCP server (栖 Roost QQ 机器人框架内建 MCP) into an AI assistant such as WorkBuddy, Claude Code, Claude Desktop, Cursor, VS Code, Codex, DeepSeek Harness (DSH), Gemini CLI, Qwen Code, OpenCode, Kimi, Roo Code, Cline, Trae, CodeBuddy, Cherry Studio, Goose, Zed or Windsurf — including both cases where Roost is already installed on this machine (Scenario A) and where Roost must first be downloaded, started, and logged into QQ via QR code or AppID/AppSecret (Scenario B), or when verifying and activating a freshly configured Roost MCP connection, or when the user asks to set up real-time auto-reply adaptation using the framework's built-in host protocol (/events SSE + /rpc). For post-install permission, token, toolMode, or troubleshooting changes on an already working setup, use the configuring-roost-mcp skill instead.
---

# Installing and Activating Roost MCP

## Overview

Roost（栖）在框架本体内建 MCP 服务（Streamable HTTP `/mcp`，零依赖、无需 `ws`），并随包提供零依赖独立启动与安装引导 CLI：`<ROOST_DIR>/src/mcp-stdio.js`。

你的工作分两大主线之一（先探测再选，不要一上来就问用户一堆问题）：

- **场景 A（本机已装 Roost）**：开启 MCP → 预检通过 → 注册到目标 AI 客户端 → 在客户端内验证激活（可选拷入使用纪律）。
- **场景 B（本机未装 Roost）**：准备 Node ≥22.13 并下载 Roost **`1.3.0-beta.1` 及以上**（版本基线；当前测试版在 GitHub `beta` 分支 <https://github.com/roost-qq/qq-bot-roost/tree/beta>，正式版发布后从 <https://github.com/roost-qq/qq-bot-roost/releases> 取）→ 后台拉起框架 → 手机 QQ 扫码或 AppID/AppSecret 手填完成登录上线 → 开启 MCP → 预检、注册、验证（引导认领主人）。

本地 stdio 桥相比其他 MCP 的三个优势：

1. **不需要 `npx` 联网下载 MCP 包**：桥就是框架目录里的 `src/mcp-stdio.js`。
2. **客户端配置里零明文 token**：桥自动读 `<ROOST_DIR>/data/mcp-endpoints.json` 拿真实端口（不怕端口顺延），再从本机 `config/bots/<botId>.json` 读 `mcp.token`（或继承的 `host.token`）。桥定位 `<ROOST_DIR>` 优先按 `--dir`，其次按脚本自身所在 Roost 目录与 cwd/`~/roost` 探测；写进客户端的配置建议显式带 `--dir <ROOST_DIR>`。
3. **不怕框架重启换会话**：上游会话失效（HTTP 404）时桥自动重握手重试；stdin 关闭自动退出，日志只写 stderr 不污染 stdout。

## When to Use / Do not use

**Use this skill for**：
- 第一次把 Roost 接入某个 AI 助手/IDE，或本机还没装 Roost 需要辅助从安装到登录上线再到 MCP。
- Roost 已装但没开 MCP，或已开 MCP 但还没注册到客户端、注册后连不上。
- 客户端只支持 stdio 需要桥接，或客户端只支持 HTTP 需要远程 URL 配置。

**Do not use this skill for**：
- 已经装好并正常工作的 MCP 上调整 `toolMode`、`allowManage`、密钥轮换、权限不足（`NO_SCOPE`）、收不到非 @ 消息等运行期问题——改用 `configuring-roost-mcp` skill。
- 本机**已经有正常在线的 Roost 机器人时**，为了装 MCP 去乱 kill / 重启正在运行的机器人进程（场景 A 用 `--enable-mcp` 热开启，不需要重启进程！除非用户明确要求）。

## Quick Reference

- CLI：`<ROOST_DIR>/src/mcp-stdio.js`（源码开发目录若还没有 `src/mcp-stdio.js` 但有 `ts-src/mcp-stdio.ts`，先在该目录跑 `npm run build:ts` 生成产物）。
- Node 要求 **≥22.13**（注意与 `start.bat` 的宽松检查不同，此处要求 ≥22.13）。
  - 优先用 `<ROOST_DIR>/node/node.exe`（Windows）或 `<ROOST_DIR>/node/bin/node`（macOS/Linux）便携 Node，或用 `node -p process.execPath` 验证过的系统 Node 绝对路径。
  - 缺 Node 时用 CLI 自带的 `--ensure-node` 自动下载 Node 22 LTS 并校验官网 sha256 装到 `<ROOST_DIR>/node`（详见下文 Node 规则）。
- 常用子命令（stdout 均为纯 JSON 或纯配置片段，不含明文 secret/token，除非显式 `--with-token`，或 `--enable-mcp --show-token` 时恰好新生成了专属 token）：
  - `--probe --dir <目录>`：只读探测 Roost 安装目录、运行面板端口与 `/healthz`（`dirHash` 匹配）。
  - `--ensure-node [--dir <目录>] [--source npmmirror]`：确保可用 Node ≥22.13（无则下载便携 Node）。
  - `--start-roost --dir <目录>`：后台拉起 Roost（`--no-open` 不弹浏览器，日志写 `logs/roost-launch.log`）。
  - `--stop-roost --dir <目录>`：优雅停止（仅操作本目录进程）。
  - `--qr-start --dir <目录>` → 生成二维码 SVG 文件与 `taskId`。
  - `--qr-poll --task <taskId> --bot main --wait 20 --dir <目录>` → 分段轮询并在服务端直接落盘上线（永不输出 `appSecret`）。
  - `--apply-credentials --file <凭证json> --bot main --dir <目录>` → 读临时凭证文件（默认读完即删）保存并上线。
  - `--enable-mcp [--dir <目录>] [--bot main] [--allow-manage]`：经面板热开启 MCP；带 `--allow-manage` 一键补齐 manage scope（高危操作仍需确认），不带则写回 `allowManage: false`。
  - `--check [--dir <目录>] [--bot main] [--json]`：预检桥到 `/mcp` 链路，退出码 0 才算通过。
  - `--print --client <名字>` / `--install --client <名字>` / `--uninstall --client <名字>`：打印或安全合并/卸载客户端配置。

## Safety Rules（必须遵守）

1. **凭证不进聊天上下文、不进共享仓库**：AppSecret 绝不要让用户贴在对话里——让用户在面板自己填，或写进本地临时 JSON 文件后用 `--apply-credentials` 应用（默认用完即删）。扫码流程用 `--qr-start`/`--qr-poll`（内部走 `/api/bots/qr/apply`，服务端直接保存 secret）。
2. **不把明文 token 写进项目级共享配置**（如会提交进 git 的 `.mcp.json`、`.cursor/mcp.json`）：本地场景一律优先 stdio 桥（token 由桥本地读取），`--print --transport http` 默认带 `<MCP_TOKEN>` 占位符而非明文。
3. **修改任何客户端配置前先备份、只合并 `roost` 键**：优先用 CLI `--install`（自带 `.bak-roost-<时间戳>` 备份与深合并），遇到 JSONC 注释文件或只打印客户端（`dsh`、`goose`、`cherrystudio`、默认 `windsurf`/`zed`）绝不硬改原文件。
4. **绝不把 stdio 的 `command` 写成 `npx qq-bot-roost` 或 `node src/main.js`**：那会拉起第二个 QQ 机器人主程序撞实例锁、互踢网关。要 npx 桥也必须明确指向 `src/mcp-stdio.js`（或已安装包暴露的 `roost-mcp` bin）。
5. **不要用 `config.set` 尝试改 `host.mcp.*`、`host.token`**：本来就被白名单拒绝，防 AI 自我提权。开 `manage` 权限只能由管理员在面板勾「允许 manage」或 `--enable-mcp --allow-manage`（一键自动补齐 manage scope；高危操作仍需确认）；重复执行 `--enable-mcp` 不带 `--allow-manage` 会收回 `allowManage`。
6. **不裸开远程与 L3 桥**：`/mcp` 是静态 Bearer 令牌、无 OAuth 与按客户端吊销；同机优先 L2 stdio 桥，远程走 TLS 隧道/反代鉴权并使用 MCP 专属密钥（不继承 `host.token`）。L3 独立 HTTP 桥无鉴权且请求缺 `Authorization` 时会自动代填本机 token，**绝不可直接对局域网/公网开放**，详见 `docs/MCP安装指南.md` 第 2.5 节。
7. 关闭面板纯无头运行、开机自启、重启线上机器人、向真实群发测试消息——**先征得用户同意再做**。

## Implementation

### 0. 先用 `--probe` 分流场景（只读）

1. 在终端跑 `node -v` 看当前系统 `node` 版本，并尝试找到本地 Roost 目录线索（用户给的路径、当前工作目录下的 `package.json` 含 `"name":"qq-bot-roost"`、同级 `bot/`、`<用户主目录>/roost` 等）。
2. 仅当本机已有 Roost 目录与 `<ROOST_DIR>/src/mcp-stdio.js` 时，用已验证的 Node 绝对路径运行 `"<NODE>" "<ROOST_DIR>/src/mcp-stdio.js" --probe --dir "<ROOST_DIR>"`；若完全找不到桥文件，先人工检查目录（`package.json` 的 `name` 是否为 `qq-bot-roost`、`src/main.js` 是否存在），查不到就直接进入场景 B。
3. 判读结果：
   - `candidates` 非空 → **场景 A**（跳到第 1 节场景 A）。
   - 多个 `candidates` 都有 `panelHealth.reachable=true` → **停下问用户选哪一个**，把候选目录和端口列给用户。
   - 单个运行候选或已安装候选 → 用它的 `dir` 作为 `<ROOST_DIR>`。
   - 执行失败或 `candidates` 为空（退出码 1）→ **场景 B**（跳到第 2 节场景 B），不要反复试探。

### 1. 场景 A：本机已安装 Roost —— AI 全程完成

#### 1.1 检查版本是否包含 MCP、预检开启

1. 先确认版本基线：内建 MCP 需要框架 **`1.3.0-beta.1` 及以上**（看候选 `version`；低于此基线旧版没有 `/mcp` 与 `src/mcp-stdio.js`）。再看候选的 `hasMcpBridgeFile` 与 `hasMcpCode`（或检查 `<ROOST_DIR>/src/mcp-stdio.js` 是否存在）：
   - 已存在且满足基线 → 直接用。
   - 不存在但源码仓库有 `ts-src/mcp-stdio.ts`（且版本满足基线）→ 征得同意后在仓库跑 `npm run build:ts` 生成 `src/mcp-stdio.js`。
   - 版本低于基线或源码也没有 → **不要手动下载文件覆盖用户目录**；引导用户在面板用官方「在线升级」升到 **`1.3.0-beta.1` 及以上**（当前测试版在 GitHub `beta` 分支 <https://github.com/roost-qq/qq-bot-roost/tree/beta>；正式版 `1.3.0` 发布后从 <https://github.com/roost-qq/qq-bot-roost/releases> 取）：走面板 `POST /api/update/apply` 官方升级流程（只替换代码目录并备份，**不会自动重启**）；完成后需再征得用户同意重启程序（`--stop-roost` 后 `--start-roost`，或请用户手动重启）才生效，先告知用户。
2. 用 `--probe` 结果看面板是否在运行（`panelHealth.reachable` 且 `dirHashMatch`）：
   - 面板在跑（推荐）→ 执行 `--enable-mcp --dir <ROOST_DIR> --bot main` 热开启（不重启机器人进程）。若面板设了 `accessKey` 或 `loginPassword`，CLI 会自动从 `<ROOST_DIR>/config/bot.json` 读取鉴权，无需手填。
   - 面板没在跑但 Roost 进程在跑（`webui.enabled=false` 关了面板）→ 询问用户是否临时打开面板接口，或经用户同意后重启一次框架（带 `--mcp` 启动本次强制开启 MCP；无任何密钥时会生成并落盘专属 token；若已有密钥而配置里 `enabled` 仍为 false，则只在本次生效（不写盘），需同时用面板保存或改配置持久化）。
3. 确认目标 `botId`（单机器人默认 `main`，多机器人看 `<ROOST_DIR>/config/bots/` 下的 `.json` 文件名或让用户确认）。

#### 1.2 跑预检 `--check`

```bash
"<NODE>" "<ROOST_DIR>/src/mcp-stdio.js" --check --dir "<ROOST_DIR>" --bot "<BOT_ID>" --json
```

- 退出码 0 且 `ok: true` 才继续；非 0 时按输出 `error` 排查（最常见：MCP 没开、token 不一致、选了已离线进程）。

#### 1.3 注册到目标 AI 客户端

先问或判断用户要把 `roost` 装进哪个客户端。推荐优先本地 stdio 桥。

- **自动安装（推荐先试）**：`--install --client <key> --bot <BOT_ID> --dir <ROOST_DIR>`
- **打印片段手动贴**：`--print --client <key> --bot <BOT_ID> --dir <ROOST_DIR>`
  - 写进客户端的 stdio 配置建议显式带 `--dir <ROOST_DIR>`：桥未传 `--dir` 时默认按脚本自身所在 Roost 目录与 cwd/`~/roost` 自动定位，脚本被拷到别处或非常规部署时显式指定更稳；`--check`、`--probe` 等 CLI 子命令也请带 `--dir <ROOST_DIR>`。
  - `http` 直连需求：加 `--transport http`（默认不带明文 token，带 `<MCP_TOKEN>` 占位符；确需带真 token 时经用户同意加 `--with-token`）；不传 `--dir` 且 cwd 不在 Roost 时会回退到脚本自身所在 Roost 目录与 `~/roost` 解析，仍解析不到发现记录（Roost 未运行或该 `--bot` 未开 MCP）就会输出占位 URL，请带 `--dir <ROOST_DIR>` 并确认 Roost 在运行。`--client codex` 的 HTTP 片段会带 `Authorization` 请求头（`http_headers = { Authorization = 'Bearer <MCP_TOKEN>' }`，`--with-token` 时为明文；`--print` 与 `--install` 两条路径都生效）；若你的 Codex 版本不识别该字段，请改用 stdio 或手工补鉴权头。

**支持的 `<key>` 与客户端要求速查**（精确写法与更多客户端见 `docs/MCP安装指南.md`）：

| `<key>` | 目标 | 必须提醒用户/注意 |
|---|---|---|
| `workbuddy` | `~/.workbuddy/mcp.json` `mcpServers` | 默认写 `"command": "node"`（WorkBuddy 自动用托管 Node）；装完必须去**连接器管理右上角点「信任」**并重启会话 |
| `claude-code` / `claude` | 官方 `claude mcp add-json`（回退 `~/.claude.json`） | 若 Windows `add-json` 报参数错误，CLI 已自动回退备份写 `~/.claude.json`；重启 Claude Code |
| `claude-desktop` | Claude Desktop 配置文件 `mcpServers` | **彻底退出** Claude Desktop（系统托盘也退）重开；别用 Custom Connector 连 `127.0.0.1` |
| `codex` | `~/.codex/config.toml` `[mcp_servers.roost]` | TOML 已自动写好 `tool_timeout_sec = 65`；高危审批可用 Codex 原生 `default_tools_approval_mode="writes"` |
| `cursor` | `~/.cursor/mcp.json` | 重启或新开会话 |
| `vscode` | `.vscode/mcp.json` / 用户级 `mcp.json` 的 **`servers`** | CLI 已自动用 `servers` 键 |
| `dsh` | `~/.dsh/profiles/<profile>/cordis.patch.yml` | **CLI 不自动改此 YAML（退出码非 0 正常）**：把 `--print --client dsh` 打印的 YAML 插到**顶层独立的 `- insert:`**，**绝不放进 `dsh-roost managed extensions` 托管块内**；改完完全重启 DSH；工具名前缀 `mcp__roost__*` |
| `gemini` / `qwen` | `~/.gemini/settings.json` / `~/.qwen/settings.json` | HTTP 直连字段是 `httpUrl`（CLI 已自动处理）；服务器名固定用 `roost`（别带 `_`）；项目级需批准 |
| `opencode` | `opencode.json` 的 **`mcp.servers`** | V2 结构；HTTP 已带 `oauth:false`；首轮工具发现只等 2 秒，首轮没看到工具下一轮自动有 |
| `kimi` | `~/.kimi-code/mcp.json`（或 `$KIMI_CODE_HOME/mcp.json`，旧版 `~/.kimi/mcp.json`） | 默认文件监听热生效；不支持动态加载模型的客户端要新开窗口 |
| `roo` | Roo 全局 `mcp_settings.json` / `.roo/mcp.json` | HTTP `type` 已写 `"streamable-http"` |
| `cline` | VS Code Cline 全局存储 `cline_mcp_settings.json` | HTTP `type:"http"`，`timeout` 秒（已写 65）；慎开 `autoApprove` |
| `trae` | 全局 `mcp.json` / `.trae/mcp.json` | **`command` 不能含空格**：CLI 自动选无空格 Node 或套 `cmd /c` 包装；项目级要在 Trae 里手动开总开关 |
| `codebuddy` / `codebuddy-cli` | `~/.codebuddy/.mcp.json` 优先（CLI 自动处理三文件优先级，只读第一个存在的文件） | HTTP `type:"http"`；改完重启/新会话 |
| `codebuddy-ide` | `~/.codebuddy/mcp.json` | HTTP `type:"streamableHttp"`（驼峰）；保存后点「连接」 |
| `kiro` | `~/.kiro/settings/mcp.json` | 注意 agent 级 `mcpServers` 优先级更高 |
| `zed` | `settings.json` 的 `context_servers` | 默认只打印片段；`command` 是字符串；HTTP 直连必须带 `Authorization` 头 |
| `cherrystudio` | 设置 → MCP → 添加 → 粘贴 JSON（CLI 只打印） | 命令填真实 `node.exe` 绝对路径（不是内置 bun）；**Agent 模式还要去 Agent 编辑 → MCP 单独绑定**；模型要有扳手图标 |
| `windsurf` | Cascade「Open MCP config file」打开的文件（默认只打印） | HTTP 用 `serverUrl`；只消费 Tools |
| `goose` | `config.yaml` 的 `extensions` 映射（CLI 只打印 YAML） | 手工合并顶层 `extensions.roost` |

**Node 路径选择规则（写进配置前牢记）**：
- WorkBuddy 用默认 CLI 输出（`"command": "node"`）即可。
- **Claude Code（原生安装）与 Codex（Rust 原生）不带 Node**；Claude Desktop / Cursor / VS Code 是 Electron GUI（PATH 精简）；DSH 不改写 `command` 且 GUI PATH 精简——这些一律用 `node` 的**绝对路径**（CLI 会实跑 `-e process.versions.node` 验证 ≥22.13 后写入绝对路径，不会盲用 Electron/Bun 的 `process.execPath`）。
- 万一找不到合格 Node：运行 `node <Roost目录>/src/mcp-stdio.js --ensure-node --dir <ROOST_DIR>`（或借用本机 WorkBuddy/DSH 自带的 `node.exe` 绝对路径来执行这行命令），它会下载官方 Node 22 LTS 校验 sha256 解压到 `<ROOST_DIR>/node`。

#### 1.4 客户端内验证与激活

1. 提醒用户按上表要求**彻底重启客户端 / 点「信任」/ 点「连接」并新开一个会话**（不要在旧会话里硬等工具出现）。
2. 给用户一句可直接复制发给新会话助手的话：
   > 调用 Roost MCP 的 `roost_verify` 工具，汇报当前连接、权限和机器人网关检查结果。
3. 确认返回 `checklist` 且 `ok` 为 `true`（若只有 `gateway` 为 `warn` 说明网关离线但 MCP 链路本身是通的，转去排查 QQ 网关连接）。
4. 再引导**只读冒烟**：「列出最近 5 条消息」或「列出已安装插件」。测试发消息时先征得同意，优先 `msg_reply`/`msg_send` 传 `dry: true` 演练，或发主人私聊。

#### 1.5 拷入 Roost 使用说明（AGENTS.md）（可选，先问用户）

征得用户同意后，可把 `<ROOST_DIR>/docs/agent/AGENTS-roost.md` 内容合并进用户项目的 `AGENTS.md`（不要整文件覆盖已有 `AGENTS.md`）。

#### 1.6 可选：实时自动回复适配（用户提出「消息一来 AI 自动回复」时）

先向用户说清边界：**MCP 是客户端主动拉取，不能把 QQ 消息直接推进 AI 对话**。要 7×24 实时回复，必须走框架自带宿主协议（常驻订阅 `GET /events` SSE + `POST /rpc` 调 `msg.reply`），或部署 `dsh-roost` 常驻宿主。

按 `<ROOST_DIR>/docs/MCP安装指南.md` 第 6 节执行，关键步骤与红线：

1. 面板「外接 → 依赖」点「一键安装 ws」；生成 `host.token`（`PUT /api/host` 传 `{"token":"auto"}`，明文仅回传一次，**不进聊天上下文、不进共享仓库**）；再 `PUT /api/host` 传 `{"enabled":true,"forwardAll":false,"scopes":["read","message"]}` 热开启（灰度期只收 @与私聊；这里的 `scopes` 是宿主协议 `host.scopes`，与 MCP 的 `host.mcp.scopes` 正交）。从 `GET /api/host` 的 `state.port` 取实际端口。
   - `forwardAll` 有两层权限：`host.forwardAll` 只决定宿主是否转发**已收到的**全量群消息；要收全量还须 QQ 开放平台开通群聊消息能力与对应 intents，且群主/管理员在手机 QQ 群设置里手动给该机器人开启「接收全量消息」。改 `forwardAll` 不会让机器人凭空开始收全量群消息，示例与指南 §6.2 的灰度建议一致采用 `false`。
2. 适配器只读 `event: message` 帧的 `data.msgId` / `data.chat.chatId` / `data.content` / `data.sender.isBot`，经 `msg.reply` 带 `clientMsgId` 幂等回复；**默认不要开 `includeOutbound=1`，过滤 `sender.isBot` 与 `outbound` 防自循环**。
3. 只给 `read + message`（绝不给 `manage`）；先 `dry:true` 核对定位再实发；同一群只保留一个自动回复接管者；SSE 重连带 `since`/`Last-Event-ID`，收到 `gap` 如实记录遗漏。
4. 指南第 6.4 节有 Node 零依赖最小骨架，可据此按用户业务规则改写 `generateReply`；若要写进框架插件，遵守 `ctx.command`（给群友）与 `ctx.registerTool`（给 AI）两条通道分离。

---

### 2. 场景 B：本机未安装 Roost —— 从安装到登录上线再到 MCP

#### B1. 下载 Roost 与 Node（先定目录 `<ROOST_DIR>`）

1. 默认安装目录建议 `<用户主目录>/roost`（Windows `C:/Users/<用户名>/roost`，Linux/macOS `~/roost`）。**路径尽量不含空格**。先征得用户同意安装位置。
2. 获取 **`1.3.0-beta.1` 及以上**的 Roost 版本（低于此基线没有内建 MCP 与 `src/mcp-stdio.js`）：
   - 先查版本：GitHub Releases <https://github.com/roost-qq/qq-bot-roost/releases>；当前测试版 `1.3.0-beta.1` 在 `beta` 分支 <https://github.com/roost-qq/qq-bot-roost/tree/beta>（或问用户指定版本）；**版本号须 ≥ `1.3.0-beta.1`**。
   - **GitHub 压缩包**：beta 测试版下载 <https://github.com/roost-qq/qq-bot-roost/archive/refs/heads/beta.tar.gz>；正式版下载 `https://github.com/roost-qq/qq-bot-roost/archive/refs/tags/<tag>.tar.gz`（例如 <https://github.com/roost-qq/qq-bot-roost/archive/refs/tags/v1.3.0.tar.gz>）。到临时目录解压，把内层 `qq-bot-roost-<版本>/`（beta 包为 `qq-bot-roost-beta/`）里的内容复制到 `<ROOST_DIR>`（保证 `<ROOST_DIR>/package.json` 和 `<ROOST_DIR>/src/main.js` 直接存在）。若代理导致下载失败，可临时取消 `HTTP_PROXY`/`HTTPS_PROXY` 后直连重试。
   - **npm 包备选（仅正式版 `1.3.0` 起；beta 不走 npm）**：`npm pack qq-bot-roost@<版本> --pack-destination <临时目录>`（国内可加 `--registry=https://registry.npmmirror.com`），解压 `.tgz`，把 `package/` 目录内容复制到 `<ROOST_DIR>`。
   - 下载后校验 `<ROOST_DIR>/package.json` 的 `version` ≥ `1.3.0-beta.1` 且 `<ROOST_DIR>/src/mcp-stdio.js` 存在（任一不满足说明版本不对，停下来报告用户，别硬跑）。
3. 准备 Node ≥22.13：
   - 系统 `node -v` 达标 → 用系统 `node` 绝对路径。
   - 系统 Node 低于 22.13 或没有 Node → 借用本机其他 harness 自带的 `node.exe`（如 `~/.workbuddy/binaries/node/versions/*/node.exe`、`~/.dsh/dsh-runtimes/*/dependencies/node/bin/node.exe`）或直接用这些临时 Node 跑 `node <ROOST_DIR>/src/mcp-stdio.js --ensure-node --dir <ROOST_DIR>` 下载官方便携 Node 22 LTS 到 `<ROOST_DIR>/node`（校验 `SHASUMS256.txt` sha256）。**不要用 Bun 代替标准 Node**（Cherry Studio 的 `~/.cherrystudio/bin` 里是 Bun）。

#### B2. 后台首次拉起框架

```bash
"<NODE绝对路径>" "<ROOST_DIR>/src/mcp-stdio.js" --start-roost --dir "<ROOST_DIR>" --node "<NODE绝对路径>"
```

- 会后台拉起 `src/main.js --no-open`（不弹浏览器，stdout/stderr 重定向到 `<ROOST_DIR>/logs/roost-launch.log`），返回 `pid`。
- 循环轮询（每次间隔 2–3 秒，最多 30 秒）：
  ```bash
  "<NODE>" "<ROOST_DIR>/src/mcp-stdio.js" --probe --dir "<ROOST_DIR>"
  ```
- 直到 `candidates` 里 `<ROOST_DIR>` 的 `panelHealth.reachable === true` 且 `dirHashMatch === true` 才继续。
  - **关键**：未填 AppID/AppSecret 时 `/healthz` 返回 **503** 是正常的（`httpStatus: 503` 不代表失败，只要 `reachable: true` 且 `dirHashMatch: true`）！
  - 若 `logs/roost-launch.log` 报实例锁冲突（同 AppID 已有实例）→ 用 `--probe` 找到正在运行的那个目录，直接切到**场景 A** 处理，不要强行双开。

#### B3. 登录 QQ（先问用户偏好，默认推荐手机 QQ 扫码）

**默认：手机 QQ 扫码一键建号/绑定**

1. 运行：
   ```bash
   "<NODE>" "<ROOST_DIR>/src/mcp-stdio.js" --qr-start --dir "<ROOST_DIR>"
   ```
2. 从返回 JSON 取 `taskId` 和 `qrFile`。把 `qrFile`（一个本地 SVG 图片文件路径）发给用户或展示给用户，明确说：「请用手机 QQ 扫码这个二维码，并在手机上确认创建/绑定机器人。扫完告诉我一声（或我会自动轮询 2 分钟）」。
3. 分段轮询（每次 `--wait 20`，避免单次阻塞超过 20 秒）：
   ```bash
   "<NODE>" "<ROOST_DIR>/src/mcp-stdio.js" --qr-poll --task "<taskId>" --bot main --wait 20 --dir "<ROOST_DIR>"
   ```
   - `status: "pending"` → 继续轮询（最多反复 6–8 次，期间提醒用户扫码）。
   - `status: "expired"` → 告知二维码过期，征得用户同意后重新 `--qr-start`。
   - `status: "conflict"` → 该 AppID 已绑定本机另一个机器人（见 `error` 中的 botId），本次扫码任务已消费；重新 `--qr-start` 拿到新 `taskId`，再执行 `"<NODE>" "<ROOST_DIR>/src/mcp-stdio.js" --qr-poll --task "<新taskId>" --bot "<已存在botId>" --wait 20 --dir "<ROOST_DIR>"` 更新那只机器人，或询问用户改用方式二手填绑定。
   - `status: "online"`（或 `ok:true`）→ 凭证已安全落盘上线，进入 B4！
   - 全程 stdout 不会有 `appSecret`，**绝不要**去手调旧 `/api/bots/qr/poll` 拿明文 secret。

**备选：手填 AppID / AppSecret**

- 优先让用户自己在面板 `http://127.0.0.1:<port>` 填（更安全）。
- 用户坚持代填：请用户把凭证存成本地文件 `{"appId":"...","appSecret":"..."}`（不要在聊天里贴明文），运行：
  ```bash
  "<NODE>" "<ROOST_DIR>/src/mcp-stdio.js" --apply-credentials --file "<临时文件绝对路径>" --bot main --dir "<ROOST_DIR>"
  ```
- 该命令默认删掉临时凭证文件，保存并上线，stdout 只回脱敏状态。

**上线后常见非代码卡点提前告知用户**：
- 4014 / 网关鉴权失败：去 QQ 开放平台核对 AppSecret 与「群聊消息」能力 / intents。
- 未发布机器人只能和**沙箱群 / 体验白名单**用户互动：提示用户去开放平台后台把测试 QQ 群加入体验白名单。
- QQ 官方**没有列群列表接口**：请用户把机器人拉进群后**在群里 @机器人 发一句话（如 `/ping`）**，机器人收到后你才有该群的 `chatId`（groupOpenid）。群全量消息还要群主在手机 QQ 群设置里开启。

#### B4. 开启 MCP、接入客户端、自检

回到本文 **1.1 第 2 步（`--enable-mcp`）→ 1.2（`--check`）→ 1.3（注册客户端）→ 1.4（自检激活）** 完整执行一遍。

#### B5. 引导认领主人（重要收尾）

1. `owners` 为空时认领前除 `/claim` 外的主人指令不可用。在 `<ROOST_DIR>/logs/bot.log`（或对应机器人日志、面板「日志」页）查找 `认领码: XXXXXX`。
2. 请用户**用自己的 QQ 号在群里 @机器人 发 `/claim <认领码>`**（把具体码给用户）。
3. 认领成功后，如果用户想让 AI 改框架设置/装卸插件，可用 `--enable-mcp --allow-manage` 或在面板勾「允许 manage」一键生效（自动补齐 manage scope；高危操作仍需确认；`manage` 默认关是为了安全，重复执行 `--enable-mcp` 不带 `--allow-manage` 会收回该权限）。
4. 可选问用户是否要把 `webui.enabled` 设 `false` 彻底关面板（全局 `config/bot.json`，不是 `config/bots/` 下），或配开机自启（先问再做）。

## Common Mistakes

- 把 stdio `command` 写成裸 `"node"` 配在非 WorkBuddy 的桌面 GUI 上 → GUI PATH 找不到 `node`，必须写绝对路径（WorkBuddy 例外，它原生映射 `"node"`）。
- 把 Bun / Electron 环境下的 `process.execPath` 盲当成真实 node 写进配置 → 用 CLI 的 Node 解析器（它实跑验证）。
- 把 stdio `command` 写成 `node src/main.js` 或 `npx qq-bot-roost` → 会启动第二个 QQ 机器人撞实例锁。必须指向 `src/mcp-stdio.js`（桥）或 `roost-mcp` bin。
- 运行中直接手改 `config/bots/*.json` 的 `host` 段以为会热生效 → `host` 段不走配置热加载，而且下次面板保存会被内存旧值覆盖；用 `--enable-mcp` 或面板保存。
- 手调 `/api/bots/qr/poll` 把返回的 `appSecret` 读进模型对话或写进脚本 stdout → 必须用 `--qr-start` + `--qr-poll`（内部走 `/api/bots/qr/apply`）。
- 看到 `/healthz` 503 就判启动失败去反复重启框架 → 先看 `reachable` 与 `dirHashMatch`（缺凭证 503 是设计行为）。
- 用 `--stop-roost` 或手动 `taskkill /IM node.exe /F` 乱杀 → 后者会杀掉所有 Node 进程（包括用户的 AI 客户端！）；只允许用 `--stop-roost`（内部做了目录与优雅停机校验）。
- 为图省事把 `allowManage` 打开或把 token 写进提交进 git 的项目 `.mcp.json` → 违反安全边界。
- 在 `tools/list` 里找不到某个冷门方法就以为 Roost MCP 不支持 → 用 `roost_tools_search` 搜索或 `roost_rpc` 直调；`standard` 模式只铺高频工具以节省模型上下文，除 14 个默认排除方法外其余方法均可调用（仍受 `scopes` 约束）。
