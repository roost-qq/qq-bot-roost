/** `src/mcp-stdio.js` 的命令行参数解析（纯函数，无外部依赖） */
export const VALUE_FLAGS = new Set([
    '--bot', '--url', '--token', '--client', '--transport', '--scope', '--config-path',
    '--dir', '--port', '--host', '--node', '--qr-out', '--task', '--wait', '--file',
    '--name', '--timeout', '--source', '--tool-mode', '--confirm-mode',
]);
export function parseArgv(argv = []) {
    const flags = new Set();
    const values = new Map();
    for (let i = 0; i < argv.length; i++) {
        const a = String(argv[i] || '');
        if (!a.startsWith('-'))
            continue;
        if (VALUE_FLAGS.has(a)) {
            const next = argv[i + 1];
            if (next !== undefined && !String(next).startsWith('--')) {
                values.set(a, String(next));
                i++;
            }
            else {
                values.set(a, '');
            }
        }
        else if (a.startsWith('--') && a.includes('=')) {
            const eq = a.indexOf('=');
            values.set(a.slice(0, eq), a.slice(eq + 1));
        }
        else {
            flags.add(a);
        }
    }
    return {
        has: (k) => flags.has(k),
        get: (k, def = '') => (values.has(k) ? String(values.get(k)) : def),
        raw: argv,
    };
}
export function cliHelpText() {
    return `roost-mcp（Roost 内建 MCP 独立启动与安装引导工具，零依赖）

运行形态:
  (无参数)                         本地 stdio 桥：AI 客户端拉起本进程转发到本机 Roost 的 /mcp
  --bot <botId>                    指定连接的机器人 id（默认 main 或唯一候选）
  --url <http://.../mcp>           显式指定远端 /mcp 地址（此时不读本机 token，用 ROOST_MCP_TOKEN 或 --token）
  --http --port 8931 [--host 127.0.0.1]   独立 HTTP 桥（L3）：本地固定端口转发到 /mcp；桥本身无鉴权，禁止直接暴露局域网/公网，共享须前置反向代理鉴权

安装与自检:
  --check [--json]                 预检桥到 Roost 的 MCP 链路（tools/list 可拉取则退出码 0，否则 1）
  --discover                       打印本地发现的 /mcp 地址与端口（不打印明文 token）
  --print --client <名字> [--transport stdio|http] [--with-token] [--explicit-node]
                                   打印指定客户端配置片段（默认不含明文 token）
  --install --client <名字> [--scope user|project] [--config-path <路径>]
                                   备份后安全合并客户端配置（JSONC/特殊 YAML/桌面弹窗类只打印不改写）
  --uninstall --client <名字>      备份后只移除 roost 配置项，保留其他 MCP server
  --node <路径>                    显式指定 node 可执行文件路径
  --ensure-node [--source npmmirror]  确保可用 Node ≥22.13（缺时下载官方便携 Node 到 <Roost>/node）

场景 A/B 框架定位、启停与扫码登录（stdout 只输出脱敏 JSON）:
  --probe [--dir <候选目录>]       只读探测本机 Roost 安装、运行面板端口、/healthz 与是否已支持 MCP
  --enable-mcp [--dir <目录>] [--allow-manage] [--inherit-token] [--tool-mode standard|all]
                                  经面板热开启 MCP（自动落盘并 reconfigure，不重启机器人、默认不打印明文 token）
  --start-roost [--dir <目录>] [--node <路径>]   后台拉起 Roost（日志写 logs/roost-launch.log，记录 pid）
  --stop-roost [--dir <目录>]      优雅停止 Roost（优先回环 /api/system/shutdown，仅操作本目录进程）
  --qr-start [--dir <目录>] [--qr-out <svg路径>]  创建手机 QQ 扫码任务并把二维码写成 SVG 文件
  --qr-poll --task <taskId> [--bot <botId>] [--wait 15]
                                   轮询扫码结果；成功时在面板服务端直接保存并上线（永不打印 appSecret）
  --apply-credentials --file <凭证json路径> [--bot <botId>] [--name <名称>]
                                   读取本地凭证 JSON（默认用完即删），经面板落盘并上线，stdout 只回脱敏结果
  --dir <Roost根目录>              指定 Roost 安装目录（默认按 --dir/当前目录/~/roost 等顺序查找）
  -v / --version                   打印版本号
  --help / -h                      打印本帮助`;
}
