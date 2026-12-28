/**
 * 本机 MCP 端口发现文件（`data/mcp-endpoints.json`）
 *
 * 只记录各机器人 `/mcp` 的实际监听地址、端口、PID 和权限范围，**绝不写明文 token**：
 * 本地 stdio 桥读它找到真实端口，再从本机 `config/bots/<id>.json` 读取 token，
 * 从而免疫端口顺延与 Hyper-V 保留段导致的重启换端口。
 */
import fs from 'node:fs/promises';
import path from 'node:path';
let writeChain = Promise.resolve();
async function mutate(file, fn) {
    const run = writeChain.then(async () => {
        let doc = null;
        try {
            doc = JSON.parse(await fs.readFile(file, 'utf8'));
        }
        catch { /* 首次或坏文件按空处理 */ }
        if (!doc || typeof doc !== 'object' || Array.isArray(doc))
            doc = { version: 1, bots: {} };
        if (!doc.bots || typeof doc.bots !== 'object' || Array.isArray(doc.bots))
            doc.bots = {};
        fn(doc);
        doc.updatedAt = new Date().toISOString();
        doc.pid = process.pid;
        await fs.mkdir(path.dirname(file), { recursive: true });
        const tmp = `${file}.${process.pid}.${Math.random().toString(36).slice(2, 8)}.tmp`;
        await fs.writeFile(tmp, JSON.stringify(doc, null, 2), 'utf8');
        await fs.rename(tmp, file);
    });
    writeChain = run.then(() => undefined, () => undefined);
    return run;
}
export function upsertMcpDiscovery(file, botId, entry) {
    return mutate(file, (doc) => {
        doc.bots[String(botId)] = { ...entry, botId: String(botId), updatedAt: new Date().toISOString(), pid: process.pid };
    });
}
export function removeMcpDiscovery(file, botId) {
    return mutate(file, (doc) => {
        const cur = doc.bots[String(botId)];
        if (cur && Number(cur.pid) === process.pid)
            delete doc.bots[String(botId)];
    });
}
