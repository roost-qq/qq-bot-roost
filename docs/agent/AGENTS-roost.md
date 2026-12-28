# Roost MCP 使用纪律（可合并进你的 `AGENTS.md`）

当你在当前环境中看到 `roost_*` 工具（或以 `mcp__roost__`、`mcp_roost_` 为前缀的 Roost 工具）时，它们连接的是本机/远端的 **Roost（栖）QQ 机器人框架内建 MCP**。请遵守以下规则：

## 首次连接与自检

1. 首次使用 Roost 工具或遇到连接报错时，先调用 **`roost_verify`** 自检 token、scope、黑名单、网关在线与 `forwardAll` 状态。
2. 不确定工具名或参数时：
   - 用 **`roost_tools_search`** 按中文或英文关键词搜方法；
   - 用 **`roost_describe`** 查目标方法的完整参数 Schema 和所需 scope；
   - 冷门能力可直接调用对应工具名或经 **`roost_rpc`** 传宿主方法名调用（不要在 `tools/list` 没看到就断言不支持）。
3. 工具名既支持投影形式（`msg_reply`、`group_mute`），也兼容在 `roost_rpc` 里传原名（`msg.reply`、`group.mute`）。参数别名 `groupId`→`groupOpenid`、单数 `memberOpenid`→`memberOpenids` 会自动归一。

## 收发消息与收消息边界

- **回复消息优先 `msg_reply`**（传原消息的 `msgId` 或 `eventId`），会自动引用/被动回复并定位会话；主动发消息用 `msg_send`（给 `kind`+`chatId` 或 `eventId`/`msgId` 自动定位）。
- **防串群**：`TARGET_MISMATCH` 报错表示显式给的会话与原消息会话不一致，**不要盲目绕过**，先核对目标会话。
- 不确定发送效果时可先给 `msg_send`/`msg_reply` 传 **`dry: true`** 演练（只返回定位结果不真发）。
- **发图片/文件**：优先用 **`roost_media_upload`** 传 `url` 或框架本机 `path` 拿 `file_info` 再发送，不要把大段 base64 塞进上下文。
- **发消息前先确认目标**：未经用户明确同意，不要向真实 QQ 群发送测试问候、广告或批量消息；优先给用户私聊或演练参数。
- **收消息用 `roost_events_wait` 长轮询**：
  - 保存上一次返回的 **`nextCursor`** 作为下一次的 `since`；`timeoutMs` 建议 `≤ 25000`，上限 `55000`（客户端默认超时常为 60 秒）。
  - 若返回 `gap` 字段，说明游标之前的缓冲已过期被推进，需如实告知用户可能有遗漏。
  - 如果只能收到 @机器人 的消息：可能 `host.forwardAll` 为 `false`（默认 master 为 `true`）或 QQ 平台群全量消息权限未开（需群主在手机 QQ 群设置开启）。QQ 官方没有「列群列表」接口，群 `chatId` 要从收到的消息 `data.chat.chatId` 获取。
  - **MCP 不是常驻机器人宿主**：MCP 是客户端主动拉取的模型，不能把 QQ 消息直接推进模型对话。用户要「消息一来 AI 自动回复」时，按 `docs/MCP安装指南.md` 第 6 节接入框架自带宿主协议（`GET /events` SSE 订阅 + `POST /rpc` 调 `msg.reply`）做常驻适配，或部署 dsh-roost 常驻宿主；只给 `read + message`，过滤 `sender.isBot`/`outbound` 防自循环，先用 `dry:true` 灰度。

## 权限、确认与红线

- **权限分级**：`read`（读）、`message`（发消息与日常群管）、`manage`（改配置/装卸插件/身份绑定，默认关闭）。
- **遇到 `NO_SCOPE`**：不要反复重试或用别的方法绕过，告诉用户「该操作需要 manage 权限，请管理员在面板「外接 → MCP」开启 allowManage」。
- **遇到 `EXCLUDED_METHOD`**：该方法在 14 个默认剔除名单中（`ext.register` 等内部回执、`dev.login.scan` 等本机弹窗登录、`dev.bot.set` 等高危平台写、`qr.svg`），**不要用任何旁路绕过**（如用 `qq.call` 变相读路径或改白名单）。
- **遇到 `CONFIRM_REQUIRED`（高危确认）**：先阅读 `preview` 把操作摘要告诉用户，**征得用户明确同意后**再带 `confirm: true` 重试。如果客户端走 MRTR 弹窗（返回 `input_required`），把弹窗交给用户决定；用户拒绝（`USER_DECLINED`）时**立即停止该操作**，不要换参数或换通道重试。
- **绝不尝试用 `config.set` 修改密钥、`appId`、`appSecret`、`host.mcp.*`、`host.token`**（本来就会被拒，反复尝试属于无效调用）。
- **长任务**：`plugin.install` 等耗时操作可传 `async: true` 拿 `jobId`，再用 **`roost_job`** 查询或取消（`waitMs` 最多 30000），不要用协议级 `tasks/*`（本服务不提供）。

## 常见可用设置与资源

- `config.set` 可改的运行时设置：`name`、`commandPrefix`、`owners`（需 `manage` 与确认）、`whitelist`、`rateLimit`、`groupManage`、`media`、`ledger`、`intents`（改后提示用户需重连）等白名单键。
- 只读上下文也可读 Resources（若客户端支持）：`roost://status`、`roost://config`（已脱敏）、`roost://messages/recent`、`roost://plugins`、`roost://capabilities`。

## 用插件与写插件的纪律（两条通道别混）

1. **AI 用插件能力 → 调工具 `tool_*`（`ctx.registerTool` 注册）**：`execute` 返回值直接回到你手里，不会发到任何 QQ 会话。需要按群/按人取数据时可在参数里附带 `msg: { chatId, userId, kind }` 作为上下文（它只是上下文，不是回复投递地址）。拿到结果后由你决定是否用 `msg_reply` / `msg_send` 发到指定会话。
2. **斜杠命令（`ctx.command`）是给群里人用的**：它用 `msg.reply` 把结果发进当前 QQ 群，回复内容可在账本（`ledger_recent` 等）里查到，但不应把它当作模型调工具拿数据的主通道（框架刻意不提供 `command.run`）。
3. **远程写插件闭环**（需用户已开启 `allowManage`）：
   - 先调 `plugin_dev_read({ id })` 看目录与已有代码（改别人插件前先读再改），再用 `plugin_dev_write` 写源码。
   - 简单起步可不传 `files`、传 `template: 'tool'`（纯 AI 工具骨架）或 `template: 'command'`（命令+工具双通道骨架）生成模板，再读改补全。
   - 自写插件的辅助逻辑优先注册进 `ctx.registerTool`，**在 `execute` 里 `return` 结果，不要在里面 `msg.reply`/`ctx.send` 往群里乱发消息**。若同时给群友斜杠命令，抽公共函数分别包装。
   - `plugin_dev_write` 会自动做语法/JSON/`id` 一致性预检（整批不合格零落盘）、覆盖前备份并热重载；它是高危代码执行操作，需要 `confirm: true` 或确认弹窗。
   - 写完后立刻从返回的 `tools` 列表拿工具名直接调用验证；若 `loaded:false`，按返回的 `loadError` 修好后重新 `plugin_dev_write` 覆盖即可（原文件已有备份）。
4. **想看机器人和插件在群里实际发了什么**：`roost_events_wait` 传 `includeOutbound: true` 即可同时收 `outbound` 事件（默认 false 只收用户入站消息，不会和机器人自己的话混淆）。
