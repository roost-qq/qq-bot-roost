# Roost 内建 MCP 安装指南

Roost（栖）在框架本体内建 MCP（Model Context Protocol）服务，端点为 Streamable HTTP `/mcp`。让 WorkBuddy、Claude Code / Claude Desktop、DeepSeek Harness（DSH）、Codex、Cursor、VS Code、Gemini CLI、Qwen Code、OpenCode、Kimi Code、Roo Code、Cline 等 AI 助手可以直接操作你的 QQ 机器人：默认权限 `read + message`，可收发消息、查消息账本、群管等；改运行时设置、装卸插件与写级官方接口需管理员显式开 `manage`，其中高危操作还需高危确认，另有 14 个方法默认不对 MCP 开放。

随框架附带零依赖独立启动与安装引导工具 `src/mcp-stdio.js`：

- **本地 stdio 桥**（推荐，最省心）：AI 客户端直接拉起本机 `<node绝对路径> <Roost目录>/src/mcp-stdio.js` 子进程（仅 WorkBuddy 可直接写 `"command": "node"`，见第 1 节 Node 规则），桥自动发现真实 `/mcp` 端口并读取本机配置文件里的 token——客户端配置里**不用写 token 明文**，也不怕端口顺延或重启换端口。桥定位 Roost 目录时优先按 `--dir`，其次按脚本自身所在 Roost 目录与 cwd/`~/roost` 探测；写进客户端的配置建议显式带 `--dir <Roost目录>`。
- **Streamable HTTP 直连**：支持 HTTP 远程 URL 的客户端直接连 `http://127.0.0.1:<端口>/mcp`（带 `Authorization: Bearer <token>`）；远程访问与密钥处理见 [第 2.5 节](#25-远程访问与密钥处理)。
- **独立 HTTP 桥**：`--http --port 8931 --host 127.0.0.1` 在本地另开一个转发端口，仅作本机固定端口转发或 sidecar；**绝不可直接对局域网/公网开放**（见第 2.5 节）。

> 想让你的 AI 助手自己装好并配好？按场景把对应话术发给 AI 助手：
> - **已装 Roost**：「请阅读 `<Roost目录>/docs/skills/installing-and-activating-roost-mcp/SKILL.md`，按里面的步骤帮我安装、注册并验证 Roost MCP。」
> - **未装 Roost**：「请把本指南（`<Roost目录>` 不存在时用仓库在线链接 `https://github.com/roost-qq/qq-bot-roost/blob/main/docs/MCP安装指南.md`——合并到 main 后生效，当前分支可用本地路径 `docs/MCP安装指南.md`）作为依据，按第 3 节帮我完成框架下载、Node 准备、扫码登录上线与 MCP 接入。」

> 想让 AI **7×24 实时收到 QQ 消息并自动回复**（而不是你叫一次它动一次）？见 [第 6 节：按框架自带宿主协议做实时收发适配](#6-实时收发适配让-ai-按框架自带宿主协议自动回复消息)。

---

## 1. 先分清你的场景

仅当本机已有 Roost 目录和 `src/mcp-stdio.js` 时，AI 才先用已验证的 Node 绝对路径做一次只读探测（不要自己猜）：

```bash
<node绝对路径> <Roost目录>/src/mcp-stdio.js --probe --dir <候选目录>
```

找不到桥文件、执行失败或 `candidates` 为空（退出码 1）时直接进入场景 B，不必反复试探。

- **场景 A：本机已装 Roost** —— AI 全程完成「开启 MCP → 预检 → 注册到 AI 客户端 → 自检激活」，默认**不重启**正在运行的 Roost 机器人。跳到 [第 2 节](#2-场景-a本机已安装-roost)。
- **场景 B：本机没有安装 Roost** —— AI 辅助下载框架、装便携 Node（如缺）、后台拉起、手机 QQ 扫码或手填凭证登录上线，再开启 MCP 接入客户端。跳到 [第 3 节](#3-场景-b本机未安装-roost-从框架安装到登录上线)。

> **版本基线：内建 MCP 需要 Roost `1.3.0-beta.1` 及以上**（`package.json` 的 `version` 需满足）。当前测试版发布在 GitHub 仓库 `roost-qq/qq-bot-roost` 的 [`beta` 分支](https://github.com/roost-qq/qq-bot-roost/tree/beta)，正式版 `1.3.0` 发布后在 [Releases](https://github.com/roost-qq/qq-bot-roost/releases) 取 tag；低于基线的版本没有 `src/mcp-stdio.js` 与 `/mcp` 端点，请先升级（面板「在线升级」或重新下载）。

### 关于 Node.js（各客户端怎么填 `command`）

Roost 要求 **Node.js ≥ 22.13**（与 `package.json` `engines` 一致）。

- **WorkBuddy**：自带托管 Node。它的 MCP 启动器会把 `command: "node"` 自动映射到内置 Node，因此 WorkBuddy 配置里直接写 `"command": "node"` 最省心（`--install --client workbuddy` 默认就这么写）。也可显式 `--node` 指定。
- **DeepSeek Harness（DSH）**：自带 Node，但启动 stdio MCP 时**不改写** `command`（桌面 GUI 的 PATH 里未必有 `node`），务必写 **node.exe 的绝对路径**。CLI 在 `--install`/`--print`/`--start-roost` 挑选 Node 绝对路径时会自动搜索：便携 Node `<Roost>/node` → `process.execPath`（实跑验证 ≥22.13，排除 Bun/Electron）→ `data/roost-launch.json` 记录的启动 Node → 系统 PATH 与常见安装目录 → WorkBuddy/DSH 等 harness 自带 Node。
- **Claude Code（原生二进制安装）与 Codex CLI（Rust 原生）**：**不带标准 `node.exe`**，配置里同样写独立 `node` 绝对路径，或直接连 HTTP。
- **Claude Desktop / Cursor / VS Code / Cherry Studio**：GUI 启动 PATH 精简或只内置 Bun（Cherry Studio），一律写 `node` 的**绝对路径**。
- **没有 Node ≥22.13 时**：用本机任意可用的 Node（如 WorkBuddy/DSH 自带 `node.exe` 的绝对路径）执行下面的命令自动下载 Node 22 LTS 官方便携版，校验官网 `SHASUMS256.txt` 的 sha256 后解压到 `<Roost目录>/node`（Windows 正好是 `<Roost目录>/node/node.exe`，`start.bat` 原生支持，在线升级不覆盖 `node/` 目录）；若机器上连这类 Node 都没有，见第 3 节 B1 第 2 步：
  ```bash
  <任意可用node绝对路径> <Roost目录>/src/mcp-stdio.js --ensure-node --dir <Roost目录>
  # 国内网络慢可加：--source npmmirror
  ```

---

## 2. 场景 A：本机已安装 Roost

### 2.1 开启 MCP

MCP 与宿主协议 `/rpc` 相互独立（正交）：

- `host.mcp.enabled = true` 即可开启 MCP，不要求开启 `host.enabled`（`/rpc`），也**不需要 `ws` 依赖**。
- `host.enabled = true` 且 `/rpc` 已监听时，`/mcp` 与 `/rpc` 共用同一端口。
- 只想给 AI 用 MCP、不开放 `/rpc`：在面板关掉「开启宿主协议（`/rpc`）」但开启「MCP 服务」，或直接在 JSON 配置里设 `host.enabled: false, host.mcp.enabled: true`（运行中请通过面板或 `PUT /api/host` 传 `{"enabled":false,"mcp":{"enabled":true}}` 热切换，不要只改 JSON 文件；`--enable-mcp` 只负责开 MCP，不会关闭 `/rpc`）。

**方法 1：一条命令热开启（AI 自动安装推荐）**

```bash
node <Roost目录>/src/mcp-stdio.js --enable-mcp --dir <Roost目录> --bot main
# 想一键允许 AI 改框架设置 / 装卸插件（高危操作仍有确认），追加 --allow-manage：会自动把 manage 补进 mcp.scopes
# 注意：重复执行 --enable-mcp 但不带 --allow-manage 会把 allowManage 写回 false（收回管理权限）
# 默认 token 策略：若未设 mcp.token 且外层 host.token 也为空，自动生成专属 token 并落盘；已有 token 则沿用不轮换（含外层 host.token，见下）
```

`--enable-mcp` 走面板 `PUT /api/host` 落盘并立即生效，**不重启正在运行的机器人进程**，且默认不回显明文 token。`--show-token` 仅在本次 `--enable-mcp` 自动生成新专属 token 时一次性回显 `issuedToken`；已有密钥则沿用不轮换、不回显，此时用 `--print --transport http --with-token` 读取本机密钥，或在面板点「生成专属密钥」轮换（见第 2.5 节）。这里「已有 token 则沿用不轮换」也包含外层 `host.token`：若 `mcp.token` 为空但外层 `host.token` 已有值，则沿用并继承它——此时 `/mcp` 与 `/rpc` 使用同一凭证，远程场景请另行生成专属密钥。

**方法 2：面板点击**

打开 Roost 面板（默认 `http://127.0.0.1:15207`）→「**外接**」页 → 找到「**MCP 服务（AI 助手直连）**」卡片：

- 勾选「启用 MCP 服务」，选择工具模式（默认 `standard`）和高危确认（默认 `auto`）。
- 建议点「生成专属密钥」使用 MCP 专属 token（与 `/rpc` token 隔离）；「继承宿主协议 token」会让 MCP 客户端直接持有 `/rpc` 凭证，两者**不等价**，远程场景不要继承（见第 2.5 节）。
- 默认权限 `read + message`（能查状态、收发消息、撤回等）；需要改 `owners`、`whitelist`、`config.set` 其他键、插件安装/配置、身份绑定等 `manage` 能力时，勾「允许 manage」即可一键生效（自动把 `manage` 补进 `mcp.scopes`），高危操作仍需确认；`config.set` 不能自提权。仅 `mcp.scopes` 含 `manage` 而 `allowManage: false` 时仍无效。
- 点「保存并应用 MCP」，卡片顶部会显示实际运行地址（如 `http://127.0.0.1:6801/mcp`）。

**方法 3：手动改配置文件（适合停服/首次部署）**

编辑 `config/bots/main.json`（多机器人按各自 id），把 `mcp` **合并**进已有的 `host` 对象（保留原有 `token`、`port` 等字段）：

```json
{
  "host": {
    "enabled": false,
    "port": 6801,
    "mcp": {
      "enabled": true,
      "token": "至少16位随机字符串（推荐专属密钥）；留空则继承 host.token，会一并交出 /rpc 凭证",
      "scopes": ["read", "message"],
      "allowManage": false
    }
  }
}
```

保存后重启 Roost 生效（运行中改 JSON 不会热加载 `host` 段，且下次面板保存可能覆盖手改内容——运行中请用 `--enable-mcp` 或面板）。

**只想跑「机器人 + MCP」、连网页面板都不开：**

```bash
node <Roost目录>/src/main.js --mcp-only
# 等价于 --no-web --mcp：不开面板，强制开启 MCP（若无密钥会自动生成并保存本机 host.mcp.token）；机器人照常连接 QQ
```

### 2.2 预检

```bash
node <Roost目录>/src/mcp-stdio.js --check --dir <Roost目录> --bot main --json
# 退出码 0 = 通过（能 initialize 并拉取到工具列表）；1 = 失败（输出 JSON 原因）
```

也可以看本地发现记录（不含 token）：

```bash
node <Roost目录>/src/mcp-stdio.js --discover --dir <Roost目录>
```

### 2.3 注册到 AI 客户端

内置安装 CLI 会自动备份原配置为 `<文件>.bak-roost-<时间戳>`、深合并 `roost` 条目、**绝不覆盖你已有的其他 MCP server**。带注释的 JSONC 文件不会硬改（原文件保持原样，打印片段请你手动合并）。

```bash
# 查看推荐配置片段（stdout 只打印片段本身；说明与提示走 stderr）
node <Roost目录>/src/mcp-stdio.js --print --client workbuddy --bot main
node <Roost目录>/src/mcp-stdio.js --print --client dsh --bot main
node <Roost目录>/src/mcp-stdio.js --print --client codex --bot main

# 自动写入（推荐先试预检或本地桥）
node <Roost目录>/src/mcp-stdio.js --install --client workbuddy --bot main
node <Roost目录>/src/mcp-stdio.js --install --client claude-desktop --bot main
node <Roost目录>/src/mcp-stdio.js --install --client cursor --bot main

# 只卸载 roost 这一项（其他 MCP server 保留），同样先备份
node <Roost目录>/src/mcp-stdio.js --uninstall --client workbuddy
```

#### 客户端支持策略一览

| 客户端（`--client` 取值） | 配置文件 / 入口（默认用户级） | 自动写入策略 | 关键写法与注意 |
|---|---|---|---|
| `workbuddy` | `~/.workbuddy/mcp.json`（`mcpServers`） | 自动写 JSON | 默认 `"command": "node"`（WorkBuddy 自动映射托管 Node）；**改完必须去连接器管理右上角点「信任」并重启会话** |
| `claude-code`（别名 `claude`） | 优先 `claude mcp add-json`；回退 `~/.claude.json`（`mcpServers`） | 优先官方 CLI | stdio 写绝对 node 路径；也可直连 HTTP `"type":"http"` |
| `claude-desktop`（别名 `desktop`） | Win `%APPDATA%/Claude/claude_desktop_config.json`；mac `~/Library/Application Support/Claude/claude_desktop_config.json` | 自动写 JSON | **改完完全退出 Claude Desktop 重开**；不要用 Custom Connector 填 `127.0.0.1`（它的连接器走云端代理） |
| `codex` | `~/.codex/config.toml` 的 `[mcp_servers.roost]`（TOML） | TOML 块合并（自动备份） | `tool_timeout_sec = 65`；高危审批可用 Codex 原生 `default_tools_approval_mode="writes"`（这是 Codex 侧的工具审批策略，与 MCP 的 `confirmMode` 是两层独立保护）；HTTP 直连片段会带 `Authorization` 请求头（`http_headers = { Authorization = 'Bearer <MCP_TOKEN>' }`，`--with-token` 时为明文；`--print` 与 `--install` 两条路径都生效）；若你的 Codex 版本不识别该字段，请改用 stdio 或手工补鉴权头 |
| `cursor` | `~/.cursor/mcp.json`（`mcpServers`） | 自动写 JSON | 重启 Cursor 或新开会话 |
| `vscode` | 项目级 `.vscode/mcp.json` 或用户级 `Code/User/mcp.json`，顶层 **`servers`**（不是 `mcpServers`！） | 自动写 JSON（注意 `servers` 键） | 写 `"type": "http"` 时走 HTTP 直连 |
| `cline` | VS Code `globalStorage/saoudrizwan.claude-dev/settings/cline_mcp_settings.json` | 自动写 JSON | HTTP 用 `"type": "http"`，`timeout` 单位秒（写 65）；慎开 `autoApprove` |
| `gemini` | `~/.gemini/settings.json`（`mcpServers`） | 自动写 JSON | HTTP 直连字段是 **`httpUrl`** 不是 `url`（`url` 会走旧 SSE）；服务器名固定用 `roost` 不要带下划线；`trust` 保持 `false`（避免客户端自动信任本机服务器） |
| `qwen` | `~/.qwen/settings.json`（`mcpServers`） | 自动写 JSON | 同 Gemini：`httpUrl`、`timeout` 毫秒；项目级可能要审批，本地写用户级最稳 |
| `opencode` | `~/.config/opencode/opencode.json`（Win `%APPDATA%/opencode/opencode.json`），键在 **`mcp.servers`** | 严格 JSON 自动写（JSONC 拒改并打印片段） | V2 结构 `mcp.servers`；`type:"local"` 的 `command` 是**数组**；HTTP 用 `type:"remote"` 且必须 **`"oauth": false`**；首轮工具发现只等 2 秒，可能未列出工具，下一轮对话会自动出现 |
| `kiro` | `~/.kiro/settings/mcp.json`（`mcpServers`） | 自动写 JSON | 注意 agent 级 `mcpServers` 优先级高于 user/workspace |
| `dsh` | `~/.dsh/profiles/<profile>/cordis.patch.yml`（桌面常为 `desktop`） | **只打印不改 YAML** | 粘贴到顶层独立 `- insert:`（`name: '@deepseek-ai/dsh-mcp-client'`），**严禁写进 `dsh-roost managed extensions` 托管块**；改完完全重启 DSH；工具名前缀 `mcp__roost__*` |
| `kimi`（Kimi Code） | 新版 `$KIMI_CODE_HOME/mcp.json` 或 `~/.kimi-code/mcp.json`（旧版 `~/.kimi/mcp.json`） | 自动写 JSON（按存在目录选择） | `url` 默认就是 Streamable HTTP；超时键是 `toolTimeoutMs`（毫秒）；默认监听热生效，不热加载模型请新开窗口 |
| `roo`（Roo Code） | `globalStorage/rooveterinaryinc.roo-cline/settings/mcp_settings.json` 或项目 `.roo/mcp.json` | 自动写 JSON | HTTP `type` 必须 **`"streamable-http"`**（带连字符）；单服务器串行调用工具 |
| `zed` | `zed: open settings file`（`settings.json` 的 **`context_servers`**） | 默认只打印（JSONC 风险） | `command` 是字符串；只消费 Tools + Prompts（我们全能力工具可达）；HTTP 直连必须带 `Authorization` 头否则它会弹 OAuth |
| `cherrystudio` | 面板「设置 → MCP → 添加服务器 → 粘贴 JSON」 | **只打印片段** | 内置 Bun 不是标准 Node，命令填真实 `node.exe` 绝对路径；普通聊天要开 MCP 勾选，**Agent 模式还要去「工作 → Agent → 编辑 → MCP」单独绑定**；模型需有扳手图标 |
| `trae` | 设置 → MCP → 手动添加，或全局 `mcp.json` / 项目 `.trae/mcp.json` | 自动写 JSON（优先无空格 Node） | 官方限制 **`command` 不能含空格**（`C:\Program Files\...` 会报错）：CLI 自动选无空格 Node 或在 Windows 用 `cmd /c` 包装；项目级需手动开「项目级 MCP」总开关 |
| `codebuddy-cli`（别名 `codebuddy`） | 按顺序读第一个存在的文件：`~/.codebuddy/.mcp.json` → `~/.codebuddy/mcp.json` → `~/.codebuddy.json`（**多文件不合并**） | 优先 `codebuddy mcp add-json`，回退按优先级写 | HTTP `"type":"http"`；变量展开只认全大写 `${VAR_NAME}` |
| `codebuddy-ide` | `~/.codebuddy/mcp.json` | 自动写 JSON | HTTP `"type":"streamableHttp"`（驼峰，与 CLI 不同）；保存后点「连接」 |
| `windsurf` | 以 Cascade「Open MCP config file」打开的为准（常见 `~/.codeium/windsurf/mcp_config.json` 或 `%APPDATA%/devin/mcp_config.json`） | 默认只打印（除非显式 `--config-path`） | HTTP 用 **`serverUrl`**；只消费 Tools；工具总数上限 100（我们 standard 远低于上限） |
| `goose` | `~/.config/goose/config.yaml`（Win `%APPDATA%/Block/goose/config/config.yaml`） | **只打印 YAML 片段** | 根级 `extensions` 是**映射对象**（别抄 Recipe 数组格式），`cmd`/`args`/`envs`，`timeout` 单位秒（默认 300） |

> `--scope project`：目前仅 VS Code（写 `<当前目录>/.vscode/mcp.json`）与 Claude Code（透传 `claude mcp add-json --scope project`）生效，其余客户端忽略该参数、仍写用户级路径；不传默认 `user`；自定义路径用 `--config-path <路径>`。
> 桥定位 Roost 目录时优先按 `--dir`，其次按脚本自身所在 Roost 目录与 cwd/`~/roost` 探测；写进客户端的配置建议显式带 `--dir <Roost目录>`。
> HTTP 直连打印：`--print --transport http` 默认把 token 写成 `<MCP_TOKEN>` 占位符（防误把密钥贴进共享配置）；把 `<MCP_TOKEN>` 替换为面板「生成专属密钥」复制的明文，或本次 `--enable-mcp --show-token` 自动生成新专属密钥时一次性给出的 `issuedToken`；本机自用也可加 `--with-token` 带出本机 token（勿写入会提交进 git 的共享配置）。`--print --transport http` 不传 `--dir` 且 cwd 不在 Roost 时，会先回退到脚本自身所在 Roost 目录与 `~/roost` 解析发现记录；仍解析不到（脚本被拷出 Roost、Roost 未运行或该 `--bot` 未开 MCP）就会输出占位 URL，请带 `--dir <Roost目录>` 并确认 Roost 在运行。`--client codex` 的 HTTP 片段会带 `Authorization` 请求头（`http_headers = { Authorization = 'Bearer <MCP_TOKEN>' }`，`--with-token` 时为明文；`--print` 与 `--install` 两条路径都生效）；若你的 Codex 版本不识别该字段，请改用 stdio 或手工补鉴权头。

### 2.4 验证与激活

1. 按上表要求重启客户端（或点「信任」、点「连接」、新开窗口）。
2. 在新会话里给 AI 发一句话：
   > 调用 Roost MCP 的 `roost_verify` 工具，汇报自检结果、当前权限和机器人网关状态。
3. `roost_verify` 返回 `checklist` 且 `ok` 为 `true`（网关未连接时会以 `warn` 提示，属于状态提醒），再做一个只读冒烟：「列出最近 5 条消息」或「列出插件」。
4. 需要测试发消息时：优先让 AI 先调 `msg_reply`/`msg_send` 的 `dry: true` 演练参数确认定位，或在征得你同意后发给你自己的私聊；**不要让 AI 未经同意往真实群发测试消息**。

### 2.5 远程访问与密钥处理

> **红线：默认只在本机回环使用；L3 独立 HTTP 桥绝不能直接对局域网/公网开放。**

**`/mcp` 的鉴权模型**：`/mcp` 使用静态 Bearer 令牌，取 `mcp.token`，为空时继承 `host.token`。支持三种传法：`Authorization: Bearer <token>`、`?access_token=<token>`、请求头 `x-roost-token`。401 响应**故意不带 `WWW-Authenticate`**（`/.well-known/oauth-*` 返回 404），避免客户端误触发 OAuth 流程。它**没有 OAuth、没有按客户端的细粒度权限、没有多密钥/按客户端吊销**：所有拿到同一个 token 的客户端共享同一套 `scopes` 与 `allowManage`。

**首选：不暴露 `/mcp`**。同机接入一律用 L2 本地 stdio 桥（见第 4 节），客户端配置零密钥，桥从本机配置读取 token。确需远程访问时走 TLS 隧道或反向代理，由代理层做调用方鉴权（mTLS / OAuth / 代理认证），MCP token 只存在于「反代 → 后端」这一跳，不分发给每个调用方。

**远程 HTTP 直连的最低要求**：

1. **必须生成 MCP 专属密钥**（两条路径任选其一，**不要继承 `host.token`**——继承等于把 `/rpc` 宿主协议凭证一并交出去）：
   - **面板路径**：在「外接 → MCP 服务」点「生成专属密钥」→ 复制输入框明文 → 再点「保存并应用 MCP」才生效；旧 token 在保存后立即失效。
   - **API 路径**：`PUT /api/host` 传 `{"mcp":{"token":"auto"}}`，明文仅一次性在响应 `issuedMcpToken` 回传（之后 `GET /api/host` 只回 `tokenSet: true`），旧 token 立即失效。顶层 `{"token":"auto"}` 轮换的是宿主 `host.token`，与 `mcp.token` 不要混用。
2. **网络层**：全程 HTTPS（或 TLS 隧道），监听地址由顶层 `host.host` 决定（`/mcp` 与 `/rpc` 共用），通过 `PUT /api/host` 传 `{"host":"<具体网卡IP>","allowRemote":true}` 修改，只监听具体网卡、**不要裸开 `0.0.0.0` / `::`**；`host.mcp.allowRemote` 只是允许非回环监听的安全开关，不改监听地址；`host.mcp.allowedOrigins` 仅约束带 `Origin` 的浏览器请求，不替代鉴权；`host.enabled=true` 时同地址的 `/rpc`、`/events`、`/ws` 一并按 `host.token` 暴露。
3. **权限最小化**：保持 `scopes: ["read","message"]`、`allowManage: false`、`confirmMode: "auto"`、不开 `allowExcluded`。
4. **多客户端隔离**：MCP 自身不能按客户端区分权限或单独吊销，只能靠反代层分别鉴权，或用不同机器人实例各自独立的 `mcp.token` 隔离。

**L3 独立 HTTP 桥绝不能直接对局域网/公网开放**：桥自身无鉴权，请求缺少 `Authorization` 时会自动代填本机 token，把桥绑到 `0.0.0.0` 等于把本机完整 MCP 凭证交出去。默认只监听 `127.0.0.1`，仅用于本机固定端口转发或 sidecar；确需共享必须前置带鉴权的反向代理，绝不裸开监听地址。

**密钥轮换与保管**：`PUT /api/host` 传 `{"mcp":{"token":"auto"}}` 后旧 token 立即失效，HTTP 直连对端收到 401 需同步更新客户端配置（或环境变量引用）；运行中的 L2 stdio 桥会在下次请求重读本机新 token，上游会话失效（404）时自动重握手；若客户端仍报 401/404，重启客户端会话即可。密钥不进共享客户端配置、聊天上下文或 git；本机自用可用 `--print --transport http --with-token` 带出明文，但不要写入会提交进仓库的文件。

---

## 3. 场景 B：本机未安装 Roost —— 从框架安装到登录上线

下面这条链路 AI 可以通过随包的 `src/mcp-stdio.js`（下载框架后获得）和你给的本地路径引导执行。

### B1. 下载 Roost 框架与准备 Node

1. 选目标安装目录：默认推荐 `<用户主目录>/roost`（例如 Windows `C:/Users/<你>/roost`——路径里**尽量不要含空格**，兼容 Trae 等客户端限制）。
2. 准备 Node ≥ 22.13：
   - 系统已有合格 Node：直接用其绝对路径。
   - 没有合格 Node 时：先用本机任意可用 Node（如 WorkBuddy/DSH 自带 `node.exe` 的绝对路径）执行 `<任意可用node绝对路径> <目标目录>/src/mcp-stdio.js --ensure-node --dir <目标目录>`（需先取得框架目录，见第 3 步）；若机器上连这类 Node 都没有，先用系统 `curl`/`tar` 从 `https://nodejs.org/dist/` 下载 Node 22 LTS 官方便携包（Windows 下载 `win-x64.zip`，用系统 `tar -xf` 解压到 `<目标目录>/node` 并去掉顶层版本目录，使 `<目标目录>/node/node.exe` 直接存在；Linux/macOS 下载 `tar.gz` 解压），核对同目录 `SHASUMS256.txt` 的 sha256 后再继续 B1。
3. 获取 Roost 代码（零 `npm install`、运行时零依赖）：
   - **版本基线：`1.3.0-beta.1` 及以上**（低于该版本没有内建 MCP，也没有 `src/mcp-stdio.js`）。当前测试版发布在 GitHub [`beta` 分支](https://github.com/roost-qq/qq-bot-roost/tree/beta)；正式版 `1.3.0` 发布后从 [Releases](https://github.com/roost-qq/qq-bot-roost/releases) 取。
   - **方式一：GitHub 压缩包（推荐）**
     - 仓库：<https://github.com/roost-qq/qq-bot-roost> · Releases：<https://github.com/roost-qq/qq-bot-roost/releases> · `beta` 分支：<https://github.com/roost-qq/qq-bot-roost/tree/beta>
     - **当前测试版（`1.3.0-beta.1`）**直接下载 beta 分支压缩包：<https://github.com/roost-qq/qq-bot-roost/archive/refs/heads/beta.tar.gz>
     - **正式版（`v1.3.0` 起）**：在 Releases 选 `v1.3.0` 或更高 tag，下载 `https://github.com/roost-qq/qq-bot-roost/archive/refs/tags/<tag>.tar.gz`（例：<https://github.com/roost-qq/qq-bot-roost/archive/refs/tags/v1.3.0.tar.gz>）。
     - 解压到目标目录（GitHub 压缩包顶层多一层 `qq-bot-roost-<ver>` 或 `qq-bot-roost-beta`，把里面的内容放进 `<目标目录>`，使 `<目标目录>/package.json` 与 `<目标目录>/src/main.js` 存在）。
   - **方式二：npm 官方包（`1.3.0` 正式版起，自带 `src/`、`web/`、`docs/`）**
     - `npm pack qq-bot-roost@<精确版本> --pack-destination <临时目录>`（国内可临时 `--registry=https://registry.npmmirror.com`；**beta 测试版不走 npm，请用方式一**），核对 npm 元数据 `dist.integrity`（sha512）后解包，把 `package/` 目录内容放到 `<目标目录>`。`src/mcp-stdio.js` 与 `docs/` 都在包内。
     - 比对命令：`npm view qq-bot-roost@<精确版本> dist.integrity`，再对本机 `.tgz` 运行 `openssl dgst -sha512 -binary <tgz> | openssl base64 -A`，结果应为 `sha512-` 后的那串值。
   - 注意：下载后核对 `<目标目录>/package.json` 的 `version` 为 **`1.3.0-beta.1` 或更高**，且存在 `src/mcp-stdio.js` 与 `ts-src/host/mcp/server.ts`；缺任一说明版本不对，停下来换版本。

### B2. 首次后台拉起框架（先保留面板用于扫码）

```bash
node <Roost目录>/src/mcp-stdio.js --start-roost --dir <Roost目录>
# 如果有多个 Node 或系统 node 版本不足：追加 --node <绝对路径/node.exe>
```

- 进程在后台独立运行，日志写到 `<Roost目录>/logs/roost-launch.log`（不占用当前终端），PID 记录在 `<Roost目录>/data/roost-launch.json`。
- **如何判断面板已就绪？** 反复执行 `--probe --dir <Roost目录>`，看 `panelHealth.reachable === true` 且 `dirHashMatch === true`。
  - **特别注意**：机器人还没填 AppID/AppSecret 时，`/healthz` 按框架设计返回 **HTTP 503**——这**不是启动失败**，只要 `panelHealth.reachable === true && dirHashMatch === true`，面板就已经可以正常调用接口了！

### B3. QQ 登录上线（两种方式）

#### 方式一：手机 QQ 扫码一键建号/绑定（默认推荐，全程不用去 q.qq.com 复制密钥）

```bash
# 第 1 步：生成二维码 SVG 文件
node <Roost目录>/src/mcp-stdio.js --qr-start --dir <Roost目录>
```

- 命令返回 `{"ok":true,"taskId":"...","qrFile":"...svg"}`。AI 立刻把这个 SVG 图片路径发给用户（或直接渲染展示），请用户**用手机 QQ 扫码并在手机上确认**。
- 第 2 步：轮询结果（服务端直接解密保存、查 AppID 冲突并上线；stdout 永不出现 `appSecret`）：

```bash
node <Roost目录>/src/mcp-stdio.js --qr-poll --task <taskId> --bot main --wait 20 --dir <Roost目录>
```

- 返回 `status: "pending"`：继续等 20 秒再跑一次 `--qr-poll`（**不要重新生成二维码**，同一任务一直轮询即可）。
- 返回 `status: "expired"`：二维码过期了，重新执行 `--qr-start`。
- 返回 `status: "conflict"`：该 AppID 已绑定本机另一个机器人（见 `error` 中的 botId），本次扫码任务已消费。请重新执行 `--qr-start` 获取新 `taskId`，再执行 `--qr-poll --task <新taskId> --bot <已存在botId> --wait 20 --dir <Roost目录>` 更新那只机器人；或改用方式二手填绑定。
- 返回 `status: "online"` / `ok: true`：凭证已落盘并上线成功！

> 区分两套「扫码」：这里用的是**手机 QQ 扫码建机器人/取 AppID+AppSecret**（`/api/bots/qr/*`，不弹本机电脑窗口，无头服务器也能用）；另一个是「开发者后台登录扫码」（`dev.login.scan`），它会在这台电脑上弹浏览器窗，普通使用根本不需要它，MCP 默认也把它列在黑名单里禁掉了。

#### 方式二：手填 AppID / AppSecret

- 如果用户在电脑前：优先让用户直接打开 `http://127.0.0.1:<面板端口>` 在配置页自己填，AI 只负责看状态。
- 如果用户把凭证交给 AI 代填：让用户把凭证写进一个临时 JSON 文件（例如 `<临时目录>/roost-cred.json`），内容是 `{"appId":"...","appSecret":"..."}`（**不要把 AppSecret 直接贴在聊天对话里**），然后 AI 执行：

```bash
node <Roost目录>/src/mcp-stdio.js --apply-credentials --file <临时目录>/roost-cred.json --bot main --dir <Roost目录>
```

- 该命令读取文件后**默认立即删除这个临时凭证文件**，通过面板接口落盘并触发上线，stdout 只输出 `{ ok, botId, appId, online, state, hint }`，绝不回显 `appSecret`。

#### 登录后新手最常见的三个「不是代码坏了」的卡点

1. **4014 / 网关拒连或群聊没反应**：去 [QQ 开放平台](https://q.qq.com) 确认该机器人已开通「群聊消息」能力与对应 intents；WebSocket 模式填错 AppSecret 会直接鉴权失败。
2. **机器人能上线、你在群里 @它 也没反应（未发布沙箱规则）**：未上架/未全量发布的机器人默认只在**沙箱群 / 体验白名单用户或群**里可见。到开放平台后台把测试 QQ 群/QQ 号加入体验白名单；如需通过开放平台接口调整体验范围，请先确认平台规则（相关 `dev.*` 写方法默认不对 MCP 开放）。
3. **官方没有「列出我加入了哪些群」的接口**：离线把机器人拉进群，它收不到群号（`GROUP_ADD_ROBOT` 只在机器人在线且非沙箱受限时按官方规则推送）。拉群后请在群里 @机器人 随便发一句话（如 `/ping`），AI 就能从 `roost_events_wait` 收到的 `events[i].data.chat.chatId`（groupOpenid）取值。另外「群全量消息」需要两层权限同时具备：QQ 开放平台已开通群聊消息能力与对应 intents，且**群主/管理员在手机 QQ 群设置里手动给该机器人开启「接收全量消息」**；没开时只能收到 @它的消息。

### B4. 开启 MCP、接入客户端与认领主人

```bash
node <Roost目录>/src/mcp-stdio.js --enable-mcp --dir <Roost目录> --bot main
node <Roost目录>/src/mcp-stdio.js --check --dir <Roost目录> --bot main
node <Roost目录>/src/mcp-stdio.js --install --client workbuddy --bot main   # 换成你的客户端
```

- 然后按客户端要求「信任 / 重启 / 新开窗口」，发一句「调用 `roost_verify` 自检」验收。
- **认领主人（强烈建议）**：`owners` 为空时认领前除 `/claim` 外的主人指令不可用。在 `<Roost目录>/logs/bot.log`（或对应机器人日志、面板「日志」页）找到形如 `认领码: XXXXXX` 的一行，把认领码告诉用户，请**用户用自己的 QQ 在群里 @机器人 发 `/claim <认领码>`**（或私聊按提示发）。认领成功后这个 QQ 就是主人，才适合一键开启 `manage` 权限（面板勾「允许 manage」或 `--enable-mcp --allow-manage`，自动补齐 manage scope；高危操作仍需确认）。

### B5. 可选收尾（先问用户再做）

- 想以后彻底不开网页可视化面板、只留 MCP：改全局配置 `config/bot.json` 的 `webui.enabled` 为 `false` 后重启（注意这是全局文件，不在 `config/bots/` 下），或用 `--no-web --mcp` 启动。
- 想开机自启 / 后台常驻：Windows 用任务计划程序（`wscript` 或 `pythonw` 等无窗包装调 `start.bat` 或直接 `node.exe src/main.js --no-open`），Linux 用 systemd user service。变更前向用户说明并征得同意。

---

## 4. 三种运行形态（L1 / L2 / L3）怎么选

| 形态 | 怎么跑 | 适合谁 |
|---|---|---|
| **L1 框架进程内 `/mcp`** | `host.mcp.enabled: true`（可与 `/rpc` 同端口，也可只开 MCP 独立监听一个端口） | 支持远程 Streamable HTTP URL 的客户端（DSH `streamable-http`、Claude Code `type:"http"`、Cursor、Zed 等） |
| **L2 本地 stdio 桥**（默认推荐） | 客户端配置 `command = node 绝对路径`、`args = ["<Roost目录>/src/mcp-stdio.js", "--bot", "main", "--dir", "<Roost目录>"]`；默认会按脚本自身所在 Roost 目录自动定位，`--dir` 在脚本被拷到别处或非常规部署时显式指定更稳 | 几乎所有支持 stdio 的 AI 助手；免填 token、不怕端口顺延、框架重启自动重连 |
| **L3 独立 HTTP 桥** | `node <Roost目录>/src/mcp-stdio.js --http --port 8931 --host 127.0.0.1` | 仅想在本机固定一个恒定端口（8931）转发到会变动的 `/mcp` 实际端口，或做本机 sidecar；**绝不可裸绑 `0.0.0.0` 对局域网/公网开放**，桥无鉴权且会自动代填本机 token，共享必须前置反代鉴权（见第 2.5 节） |

**L2 stdio 桥的自动恢复能力**：
- 启动时读 `data/mcp-endpoints.json` 找真实端口，从 `config/bots/<botId>.json` 读 token（本机文件，客户端配置零密钥）。
- 框架重启导致旧会话失效（上游回 HTTP 404）时，桥自动清空旧会话 ID、重新 `initialize` 握手并重试原请求，对客户端透明。
- stdout 只输出 JSON-RPC 协议帧，所有诊断日志只写 stderr；stdin 关闭时自动释放上游连接并退出。

---

## 5. 高频坑速查表（27 项）

| 现象 | 真实原因 | 处理办法 |
|---|---|---|
| Windows `ENOENT` / `spawn node ENOENT` | 桌面 GUI 的 PATH 里没有 `node`；或刚装完 Node 没重启所有 IDE 窗口 | 写验证过的 `node` 绝对路径（或跑 `--ensure-node` 后用 `<Roost>/node/node.exe`）；WorkBuddy 可直接写 `"node"` |
| 报 `没找到本机 Roost 目录`（L2 桥 / `--check` 等） | 未传 `--dir`，脚本自身不在 Roost 根目录下，cwd 与 `~/roost` 也找不到 Roost 安装目录 | 在客户端 args 或命令里加 `--dir <Roost目录>`；或确认 `src/mcp-stdio.js` 位于 Roost 根目录下（根目录含 `package.json` 与 `src/main.js`） |
| WorkBuddy 加了配置但工具一直不出现 | 新加的 MCP 还没被信任；或在旧会话里找新工具 | 到连接器管理右上角点「信任」，重启/新开对话；确认写的是 `~/.workbuddy/mcp.json` 的 `mcpServers` |
| 客户端报 401 `Unauthorized: MCP access token 不正确` | 客户端配置的 token 与 `mcp.token`（或继承的 `host.token`）不一致，或密钥已轮换 | 本地场景换 stdio 桥（自动读配置 token）；HTTP 直连在面板点「生成专属密钥」（或 `PUT /api/host` 传 `{"mcp":{"token":"auto"}}`）并更新客户端配置 |
| 401 后客户端弹浏览器要走 OAuth 授权 | 客户端发现 401 带 `WWW-Authenticate` 或缺 Authorization 头 | Roost 的 401 **不带** `WWW-Authenticate`、`/.well-known/oauth-*` 返回 404；检查客户端是否真带了 `Authorization: Bearer` 头（Zed/OpenCode 尤其注意；OpenCode 加 `"oauth": false`） |
| 403 `跨源请求被拒绝` | 浏览器脚本跨源调用带了不同源的 `Origin` 头 | MCP 本来给非浏览器 AI 客户端用；确需特定网页 Origin 时在 `host.mcp.allowedOrigins` 里显式加白名单 |
| 会话请求隔一会儿回 HTTP 404 | 框架重启或会话被清理，旧 `Mcp-Session-Id` 失效 | 标准 MCP 行为：客户端应重新 `initialize`；用 L2 stdio 桥会自动处理 |
| `tools/list` 有几十个工具但找不到 `dev_bots` / `plugin_market` | 默认 `toolMode: "standard"` 只平铺高频工具以省上下文 | 用 `roost_tools_search` 搜索方法名、`roost_describe` 查参数后直接调或经 `roost_rpc` 调用；或面板把 `toolMode` 改成 `all` |
| 提示 `EXCLUDED_METHOD` | 该方法是 14 个默认剔除项之一（内部回执、本机弹窗登录、改 IP 白名单等） | 这是不开放给 AI 的安全边界；开发者扫码请用户在面板操作；`allowExcluded` 默认关 |
| 提示 `NO_SCOPE`（缺 `manage`） | `allowManage` 默认是关的 | 确认确实需要后由管理员在面板勾「允许 manage」或 `--enable-mcp --allow-manage`（一键自动补齐 manage scope）；仅 `scopes` 含 `manage` 而 `allowManage: false` 仍无效；**不能通过 `config.set` 自提权** |
| 调用 `plugin.remove` 等返回 `CONFIRM_REQUIRED` 或弹确认框 | 高危操作保护：未得真人确认不执行 | 先把预览告诉用户，征得同意后传 `confirm: true` 重试；协议版本 `2026-07-28` 且声明 `elicitation` 的客户端直接完成弹窗；`decline`/超时绝不执行也不降级 |
| 改 `owners` 等敏感项想弹窗但客户端没弹 | 客户端不支持弹窗或未声明 `elicitation`（如 DSH 默认声明空 capabilities；Claude Code `-p` 非交互不弹） | 属于安全降级：走 `confirm` 参数预览核实，同时触发客户端自身工具审批；不要误以为弹窗一定存在 |
| `roost_events_wait` 收不到普通群消息、只收得到 @我的 | `forwardAll` 有两层权限：框架 `host.forwardAll` 只决定宿主是否转发**已收到的**全量群消息（默认 `true`）；QQ 侧还需开放平台开通群聊消息能力与对应 intents，且群主/管理员在手机 QQ 群设置里手动给该机器人开启「接收全量消息」 | 逐层核对：`roost_verify` 的 `forward_all` 项看框架值；开放平台核对能力与 intents；手机 QQ 群设置开启「接收全量消息」。灰度起步保持 `forwardAll: false`，确认上述权限全部打通后再改为 `true` |
| 开启了 `forwardAll` 仍收不到群全量消息 | `forwardAll: true` 不会让机器人凭空开始收全量群消息；若 QQ 侧两层权限未开，平台本身就不下推全量消息 | 先在群里 @机器人 发 `/ping` 看能否收到：@能收到说明连接正常，剩下的是开放平台能力/intents 或群主未在手机 QQ 开启「接收全量消息」 |
| 拉机器人进群后 AI 查不到群列表 | QQ 官方没有「查询机器人所在群列表」接口 | 在群里 @机器人 发一句话触发消息事件，从 `roost_events_wait` 返回的 `events[i].data.chat.chatId`（groupOpenid）取值 |
| 扫码 `--qr-poll` 一直 `pending` 或显示 `expired` | 用户没扫/没在手机上点确认；二维码约 2 分钟过期 | 提醒用户尽快用手机 QQ 扫码确认；`expired` 时重新 `--qr-start` |
| 首次启动 `--probe` 显示 `httpStatus: 503` 是不是失败了？ | 没填 AppID/AppSecret 时 `/healthz` 设计为返回 503 | 看 `panelHealth.reachable === true && dirHashMatch === true` 就是面板已就绪，可以继续 `--qr-start` |
| 手填凭证保存了但 `online: false` | 未调上线接口、4014 群权限未开、IP 白名单未放行本机出口 IP、AppID 被别处占用 | `--apply-credentials` 已自动调用上线接口；查看返回 `error` 与 `runtime_logs` 定位具体原因 |
| Windows 端口报 `EACCES`（不是 `EADDRINUSE`） | Hyper-V / WSL 保留了 6501–7100 整段端口（含默认 6800–6899） | 自动端口会自动换备用段（18300 起）；stdio 桥读发现文件自动跟上；HTTP 直连要固定端口时：若同时开了 `/rpc`（`host.enabled=true`）须设 `host.port`（`/mcp` 与其共用），若只开 MCP 才设 `host.mcp.port`，均选非保留段（如 18931）并经面板或 `PUT /api/host` 修改，不能用 `config.set` |
| `--enable-mcp` / CLI 面板接口报 401 或 403 | 面板设了 `webui.accessKey` 或 `loginPassword` | CLI 会自动从本地 `config/bot.json` 读 `accessKey`（或 `loginPassword` 换 Cookie），无需手填；若配置文件被改过请核对 |
| `--stop-roost` 没停掉进程 | 进程不是 `--start-roost` 拉起的、端口顺延且 `ports.json` 不对应 | `--stop-roost` 优先调优雅停机接口；兜底强杀前会校验命令行属于本目录，绝不误杀别的 Node 服务 |
| `--install --client dsh` / `goose` 返回退出码 1 | 这是为保护 YAML 注释与托管块 | 看 stdout 里的 `snippet`（或直接跑 `--print --client ...`），把片段合并进对应 YAML |
| OpenCode 配置写了但 V2 不读 / 一直 `needs authentication` | 写成了 V1 的 `mcp.<名字>`（V2 要放 `mcp.servers`）；HTTP 默认开 OAuth | 用 CLI `--print/--install --client opencode` 生成 `mcp.servers` 且带 `oauth:false` 的片段；注意首轮工具发现只等 2 秒 |
| Gemini CLI / Qwen 填了 URL 却连不上 `/mcp` | 写成了 `"url"`（在 Gemini 里映射旧版 SSE），字段名应为 `httpUrl` | 改 `httpUrl` 或直接用 stdio 桥（推荐） |
| Trae 报配置解析错误 | `command` 里含空格（`C:\Program Files\...`） | 用 `resolveNodeBinary` 自动选无空格路径（如 `<Roost>/node/node.exe`）或 CLI 自动生成的 `cmd /c` 包装 |
| Cherry Studio 里配置了工具但 Agent 模式看不到 | 只在全局加了服务器，没在 Agent 里绑定；或模型不支持工具调用 | 到「工作 → Agent → 编辑 → MCP」绑定 `roost`；确认模型名旁有扳手图标 |
| Codex / 部分客户端报配置 `Invalid input` | Windows shell 引号转义问题 | 直接用我们的 `--install --client codex`（写 TOML）或用 `--print` 手动粘贴片段 |

---

## 6. 实时收发适配：让 AI 按框架自带宿主协议自动回复消息

### 6.1 先分清三种「实时」，别走错路

MCP 是**客户端主动拉工具**的模型：服务端不能把 QQ 消息直接塞进某个 AI 对话里让它自己开口。所以「消息一来 AI 自动回复」必须由**常驻进程订阅框架自带的宿主协议事件**，拿到消息后调 AI 生成内容，再经框架的 `msg.reply` / `msg.send` 发出。

| 方式 | 通道 | 适合 | 是否常驻 |
|---|---|---|---|
| MCP 长轮询 | `/mcp` + `roost_events_wait` | 在 AI 客户端会话里等一会儿看新消息；配合客户端自身循环或定时任务 | 否（拉一次算一次） |
| **框架自带宿主协议（本节重点）** | `GET /events`（SSE）+ `POST /rpc`（或 `GET /ws`） | 让 AI 帮你写并运行一个常驻适配脚本/插件，收到 QQ 消息立刻按协议回复 | 是 |
| `dsh-roost` 常驻宿主 | 宿主协议 + DSH 常驻 AI 会话 | 已用 DSH 做主 AI 宿主、要完整记忆/任务/面板体验 | 是 |

两条落地路径任选：

- **路径 1（本节给出可运行骨架）**：AI 通过 MCP 先读懂框架能力，再代你写/改并运行一个常驻适配器（Node 零依赖），收发全走宿主协议，权限与限流仍由框架管。
- **路径 2**：部署 `dsh-roost`（已按宿主协议实现的常驻 AI 宿主），由 DSH 常驻会话自动搭话；本框架的 MCP 继续给其他 AI 助手做工具接入。

### 6.2 开启宿主协议（AI 可按步骤全程代办）

宿主协议与 MCP **正交**：`host.enabled` 管 `/rpc` + `/events` + `/ws`，`host.mcp.enabled` 管 `/mcp`，可以两个都开。

1. **装 `ws` 依赖**：面板「外接 → 依赖」点「一键安装 ws」。`PUT /api/host` 传 `enabled: true` 会同时检查 `ws` 依赖与非空 host token，缺任一项直接回 400（并列出缺的包），因此必须先装好 `ws` 并生成 host token；`/events` + `/rpc` 都是 HTTP 接口，装好后只用它们、不连 `/ws` 即可。
2. **生成 host token**：面板点「生成」，或调 `PUT /api/host` 传 `{"token":"auto"}`——明文**只在本次响应回传一次**（字段 `token`），之后 `GET /api/host` 只回 `tokenSet: true`；本机 `config/bots/<botId>.json` 的 `host.token` 也可读。**不要把 token 贴进聊天上下文或提交进 git**。
3. **热开启并设定收消息范围**：面板端口默认 `15207`；若设了 `webui.accessKey`，裸 curl 必须自己带 `X-Access-Key` 请求头；若设了 `loginPassword`，需先 POST `/api/login`（`{"key":"<loginPassword>"}`）取 `roost_sid` Cookie 并带上 `Cookie: roost_sid=<sid>`。CLI 会自动从本地 `config/bot.json` 读取这些凭证，裸 curl 不会自动带。

   ```bash
   curl -X PUT http://127.0.0.1:15207/api/host \
     -H 'Content-Type: application/json' \
     -H 'X-Access-Key: <面板 accessKey>' \
     -d '{"enabled":true,"forwardAll":false,"scopes":["read","message"]}'
   ```

   - **`forwardAll` 有两层权限**：`host.forwardAll` 只决定宿主协议是否转发**已收到的**全量群消息，不会让机器人凭空开始收全量群消息；QQ 侧还需要在开放平台开通「群聊消息」能力与对应 intents，并由**群主/管理员在手机 QQ 群设置里手动给该机器人开启「接收全量消息」**。示例用 `forwardAll: false`（只收 @机器人与私聊）做灰度起步；后续要收全量群消息，须先打通 QQ 侧两层权限再把 `forwardAll` 改为 `true`。
   - 这里的 `scopes` / `allowManage` 是**宿主协议 `host.scopes`**（管 `/rpc`、`/events`、`/ws`），与 MCP 的 `host.mcp.scopes` 正交且互不影响；给 `read` + `message` 就够收消息与回复，**不要给自动回复程序开 `manage`**，`allowManage` 默认关。
   - `allowRemote` 默认关、只监听回环；不要为图省事把宿主协议端口暴露到局域网/公网。
4. **取实际端口**：`GET /api/host` 的 `state.port` 与 `state.transports`（MCP 地址看同响应 `mcp.url`；宿主协议端点清单在连上后的 `GET /`）。端口默认 `6800 + sha1(botId) % 100`，Windows 开 Hyper-V/WSL 时 6501–7100 常被保留而自动顺延到 18300 段，**以 `state.port` 为准**。

### 6.3 事件与回复格式

- **订阅**：`GET /events?access_token=<host.token>&since=<seq>`（也支持 `Authorization: Bearer <token>`；断线重连带 `Last-Event-ID` 或 `since`）。SSE 每块形如 `id: <seq>` / `event: <名称>` / `data: <完整帧 JSON>`；事件帧（`frame.type === "event"`）的 `data` 内含 `type / seq / at / event / data`，`welcome`/`heartbeat` 帧无 `event`/`data` 但同样带 `id:`。
- **入站消息帧**：`event: message`，`data` 为序列化后的消息对象，关键字段：`msgId`（被动回复用）、`eventId`（回查账本）、`chat.kind` / `chat.chatId`、`content`、`sender.openid` / `sender.name` / `sender.isBot`、`addressed` / `mentioned`、`isCommand`、`command` / `args`。
- **其他帧/事件**：`welcome`（连接首帧）、`heartbeat`（25 秒保活）、`gap`（缓冲落后，环形缓冲只留最近 200 条 / 1 小时，收到即代表可能有遗漏）是非事件帧（`frame.type` 分别为 `welcome` / `heartbeat` / `gap`，不用于推进 `lastSeq`）；`notice`、`outbound` 是事件帧（`event: notice` / `event: outbound`；`outbound` 默认不推，只有 URL 带 `includeOutbound=1` 才推，自动回复程序**不要开**，避免自己的回复形成回环）。
- **回复**：`POST http://127.0.0.1:<state.port>/rpc` 必须带 `Authorization: Bearer <host.token>`（缺头或 token 不对会 401）：

  ```bash
  curl -X POST http://127.0.0.1:<state.port>/rpc \
    -H 'Content-Type: application/json' \
    -H 'Authorization: Bearer <host.token>' \
    -d '{"id":"c1","method":"msg.reply","params":{"msgId":"<原消息msgId>","kind":"group","chatId":"<原消息chat.chatId>","content":"回复正文","clientMsgId":"reply-<原消息msgId>"}}'
  ```

  成功回 `{"id":"c1","ok":true,"data":{...}}`，失败回 `ok: false` 与 `error.code`（`NO_SCOPE` / `BAD_PARAMS` / `TARGET_MISMATCH` 等）。
  - `msg.reply` 以原 `msgId` 做被动回复（群/单聊 60 分钟、频道 5 分钟被动窗口）。推荐把事件里的 `chat.kind`、`chat.chatId` 一并传入，无需依赖账本反查；若账本里有原消息，传入的会话必须与之相同，否则 `TARGET_MISMATCH` 防串群。
  - `clientMsgId` 是 5 分钟幂等键，重试沿用同一个值可避免重复发；联调阶段传 `dry: true` 只校验定位、不真发。
  - 非回复场景用 `msg.send`（`kind` + `chatId` + `content`，或只传 `eventId` / `msgId` 自动定位）；完整方法表与参数见 `docs/宿主协议v1.md`。

### 6.4 最小可运行适配器（Node ≥22.13，零依赖）

把 `ROOST_HOST_URL` 的端口换成 `GET /api/host` 返回的 `state.port`（如 `http://127.0.0.1:18300`；需要远程时不要裸开 `0.0.0.0`，见第 2.5 节），并把本机 `config/bots/<botId>.json` 里的 `host.token` 设为环境变量 `ROOST_HOST_TOKEN`（示例仅从环境变量读取，只在本机保存）：

```js
// roost-live-reply.mjs —— 常驻订阅宿主协议事件并被动回复
const BASE = process.env.ROOST_HOST_URL || 'http://127.0.0.1:18300';
const TOKEN = process.env.ROOST_HOST_TOKEN;
if (!TOKEN) throw new Error('请设置 ROOST_HOST_TOKEN');
// 灰度期白名单：只有名单内的群/私聊才回复（groupOpenid 或 c2c openid）
const ALLOWED_CHATS = new Set([]);

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function rpc(method, params) {
  const res = await fetch(`${BASE}/rpc`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', authorization: `Bearer ${TOKEN}` },
    body: JSON.stringify({ id: String(Date.now()), method, params }),
  });
  return res.json();
}
async function generateReply(d) {
  // 换成你的 AI 调用；注意不要把 Roost 的 host token 传给第三方模型服务
  return `收到：${d.content}`;
}

let lastSeq = 0;
for (;;) {
  try {
    const url = `${BASE}/events?access_token=${encodeURIComponent(TOKEN)}&since=${lastSeq}`;
    const res = await fetch(url, { headers: { accept: 'text/event-stream' } });
    if (!res.ok) { console.warn('SSE', res.status); await sleep(2000); continue; }
    const reader = res.body.getReader();
    const dec = new TextDecoder();
    let buf = '';
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      buf += dec.decode(value, { stream: true }).replace(/\r\n/g, '\n');
      let cut;
      while ((cut = buf.indexOf('\n\n')) >= 0) {
        const block = buf.slice(0, cut);
        buf = buf.slice(cut + 2);
        const id = /^id:\s*(\d+)/m.exec(block);
        const data = /^data:\s*(.+)$/m.exec(block);
        if (!data) continue; // 跳过 : 注释行与心跳注释
        let frame;
        try { frame = JSON.parse(data[1]); } catch { continue; }
        if (frame.type === 'gap') {
          // gap 帧同样带 id:，只前进不后退
          if (id) lastSeq = Math.max(lastSeq, Number(id[1]));
          console.warn('事件缓冲 gap，可能有遗漏');
          continue;
        }
        // 只有事件帧才按 id: 推进 lastSeq；welcome / heartbeat 等非事件帧跳过且不推进
        if (frame.type !== 'event') continue;
        if (id) lastSeq = Number(id[1]);
        if (frame.event !== 'message') continue;
        const d = frame.data || {};
        if (d.sender?.isBot || !d.content?.trim()) continue; // 防自循环
        // 灰度白名单：列表为空时不限制；上线前填主人私聊与授权群的 chatId
        if (ALLOWED_CHATS.size && !ALLOWED_CHATS.has(d.chat?.chatId)) continue;
        const out = await rpc('msg.reply', {
          msgId: d.msgId,
          kind: d.chat?.kind,
          chatId: d.chat?.chatId,
          content: await generateReply(d),
          clientMsgId: `reply-${d.msgId}`,
          // dry: true, // 首次联调先打开：只校验定位，不真发
        });
        if (!out?.ok) console.warn('回复失败', out?.error);
      }
    }
  } catch (e) { console.warn('SSE 断开，2 秒后重连：', e.message); }
  await sleep(2000);
}
```

**怎么让 AI 参与**：先让 AI 用 MCP 调 `roost_verify`、`roost_describe` 确认宿主协议能力，再由它按你的业务规则修改 `generateReply`（规则回复、调用你自己的模型 API，或把逻辑写进框架插件）。如果改的是框架插件，**给人用的斜杠命令走 `ctx.command` + `msg.reply`，给 AI 用的能力走 `ctx.registerTool` 并把结果 `return` 给模型**，两条通道不要混用（见 `docs/插件开发规范.md` 与 `docs/agent/AGENTS-roost.md`）。

### 6.5 上线前的安全与稳定性清单

1. **灰度**：先 `forwardAll: false` + `dry: true` 看定位是否准确；再在适配器里用 `ALLOWED_CHATS` 只放行主人私聊或白名单群（配合同一会话的最小回复冷却），确认回复内容合规后才逐步放开。
2. **防自循环**：忽略 `sender.isBot` 与 `outbound` 事件；群里若有其他机器人，按 `sender.openid` 维护白名单（只回复已授权用户）或黑名单。
3. **幂等与限流**：`clientMsgId` 由原消息 `msgId` 派生；同一会话设置最小回复间隔/冷却，避免模型异常刷屏。框架自身的 `rateLimit` 限流与暂停闸（`gate.*`）仍然生效。
4. **权限最小化**：自动回复程序只拿 `read + message`，绝不给 `manage`；host token 存本机环境变量或本机配置文件，不进聊天、不进共享仓库。
5. **单实例原则**：同一个群只留一个自动回复接管者（适配器 / dsh-roost / 插件别重复接管），否则会抢被动回复窗口并重复发言。
6. **断线与遗漏**：重连必须带 `since` / `Last-Event-ID`；收到 `gap` 时记日志，必要时用 `ledger_recent` / `ledger_around` 补看上下文，不要假装没丢消息。
7. **验收顺序**：`GET /health` → `GET /events` 收到 `welcome` → 群里 @机器人 发一句话确认收到 `message` → `dry: true` 核对 `msg.reply` 定位 → 正式发一条 → 观察账本与面板日志。
