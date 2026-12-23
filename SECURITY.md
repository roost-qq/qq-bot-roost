# 安全策略

## 支持范围

安全修复只针对最新版本。请尽量跟最新代码。

---

## 上报漏洞

**不要公开提 Issue。**

请通过 GitHub 的 [私密漏洞报告](https://docs.github.com/zh/code-security/security-advisories/guidance-on-reporting-and-writing-information-about-vulnerabilities/privately-reporting-a-security-vulnerability) 功能提交，或在 Issue 页面联系维护者索取私密渠道。

报告请包含：

- 影响范围（哪些配置下可被利用）
- 复现步骤
- 可能的后果
- 你希望的修复方式（可选）

我们会在确认后回复，并在修复发布时致谢（除非你希望匿名）。

---

## 部署时你必须自己守住的三件事

这三条不是代码 bug，是使用方式的问题，但后果比 bug 严重。

### 1. `config/` 里的 AppSecret（`config/bots/<机器人id>.json`）

它等同于机器人账号的密码。一旦泄露，别人可以冒充你的机器人。

- `config/` 下的配置已在 `.gitignore` 里，**提交前仍然要 `git status` 确认**
- 不要贴到 Issue、群聊、截图里
- 怀疑泄露时，立刻去 <https://q.qq.com> 重置 AppSecret

### 2. 面板的对外暴露

面板默认只监听 `127.0.0.1`，**这是安全的默认值**。

如果你把它改成 `0.0.0.0` 对外提供访问，**必须同时设置两把钥匙**：

- `webui.accessKey`：接口密钥，给机器调用（`X-Access-Key` 头 / `?key=`）用，**至少 16 位**随机串；
- `webui.loginPassword`：面板登录页密码，给人用，**至少 8 位且不能是常见口令**。

任一缺失或强度不足，框架会在**启动期直接报错退出**——这是有意的，
无钥匙的面板等于把机器人配置交给整个网络（包括改 AppID、启停插件、发消息的能力）。

```json
{
  "webui": {
    "host": "0.0.0.0",
    "accessKey": "一串至少 16 位的随机字符串",
    "loginPassword": "至少 8 位、非常见口令的登录密码"
  }
}
```

登录方式：

- 未登录访问 `/` 会返回 **401 登录页**；在表单输入 `webui.loginPassword`（未设时退回收 `webui.accessKey`），
  提交到 `/api/login` 校验（优先 `loginPassword || accessKey`），通过后换成 HttpOnly 会话 Cookie。
- 机器 / 脚本仍可用 `X-Access-Key` 头或 `?key=`；`?key=` 只是兼容首跳，成功后仍会换成 HttpOnly Cookie
  并跳转到干净地址，密钥不再留在地址栏、历史或反代日志里。
- 会话只在内存里，重启进程后需要重新登录。

更稳妥的做法是用 Nginx/Caddy 加一层 HTTPS 和 Basic Auth，并在反代上终结 TLS。

### 3. 外部插件的信任边界

外部插件是**独立子进程，用任意语言写的**，能力等同于在你这台机器上运行程序。

- 只安装你信任来源的插件
- 插件的 `requirements.txt` / `package.json` 会触发自动安装，等于执行第三方包的安装脚本。
  - `requirements.txt` 只接受「包名 + 版本约束」这一种形态，`-e` / `--index-url` /
    直接 URL / pip 选项一律拒绝（白名单式，防止把 pip 指到任意源）
- 不放心就设 `plugins.autoInstallDeps = false`，自己审一遍再装

内建插件（`index.js`）跑在主进程里，**能读到全部内存和配置**，风险更高。来源不明的一律不要放进 `plugins/`。

**插件注册的面板页**：从 0.8.9 起，插件页通过页面令牌（`?pt=`）访问自己的接口，
iframe 不带 `allow-same-origin`，读不到父页的 Cookie / localStorage / DOM，
也碰不到配置、日志、机器人列表。旧版本（0.8.8 及以前）的插件页会直接带面板密钥，
装旧插件等于交出面板密码——**务必用 0.8.9+ 的框架，并升级到配套插件**。

---

## 已知的安全设计

| 项 | 现状 |
|----|------|
| 面板 CSRF | 写操作强制 `Content-Type: application/json`，跨站表单过不了预检 |
| 面板路径穿越 | 静态文件用 `path.relative` 校验，跑出 `web/` 目录直接 403 |
| 插件页隔离 | 页面令牌 + 去同源沙箱，插件页读不到父页、也碰不到面板接口 |
| 面板自动更新 | 强制校验内容指纹（`SHA256SUMS`），对不上或缺失一律拒绝 |
| 凭证存储 | 明文存在 `config/bots/<机器人id>.json`，靠文件系统权限（`0o600`）保护。**没有加密** |
| 日志脱敏 | `runtime.sanitizePayload()` 会脱敏事件报文，但插件自己打的日志不保证 |

---

## 不在范围内的

- 官方 QQ 接口本身的安全问题（请报给腾讯）
- 用户自己改坏配置导致的故障
- 用户安装了恶意插件导致的后果
