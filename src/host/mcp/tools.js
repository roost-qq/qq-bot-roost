/**
 * MCP 工具列表构造与调用执行（直接投影 + roost_* 特殊工具）
 */
import { SPECIAL_TOOL_DEFS, STANDARD_METHODS, PROTECTED_SPECIAL_TOOLS, cleanJsonSchema, methodAnnotations, filterToolList, isExcludedForMcp, confirmPolicyOf, mcpEffectiveScopes, } from './policy.js';
import { runVerify, runEventsWait, toToolResult, toToolError, resolveMethodKey } from './extras.js';
const MUTATING_PLUGIN_METHODS = new Set([
    'plugin.enable', 'plugin.disable', 'plugin.reload', 'plugin.install', 'plugin.remove',
    'plugin.update', 'plugin.update.all', 'plugin.load', 'plugin.unload', 'plugin.rescan', 'config.set',
]);
export function shortDesc(method, scope, desc, parameters) {
    const req = Array.isArray(parameters?.required) ? parameters.required.join('、') : '';
    const base = `[${scope}] ${String(desc || method).replace(/\s+/g, ' ').slice(0, 96)}`;
    return `${base}${req ? `（必填：${req}）` : ''}`.slice(0, 220);
}
/** 生成当前客户端视角下的 tools/list 列表（含 enabled/disabled 裁剪与防锁死） */
export function listMcpTools(mcp) {
    const cfg = mcp.currentMcpCfg();
    const scopes = mcpEffectiveScopes(cfg);
    const mode = cfg.toolMode || 'standard';
    const standardSet = new Set(STANDARD_METHODS);
    const tools = [];
    const methodByTool = new Map();
    for (const spec of SPECIAL_TOOL_DEFS) {
        if (!scopes.has(spec.scope))
            continue;
        tools.push({
            name: spec.name,
            description: spec.desc,
            inputSchema: cleanJsonSchema(spec.inputSchema),
            annotations: methodAnnotations(spec.name, spec.scope, spec.readOnly),
        });
    }
    const seen = new Set();
    for (const [method, entry] of mcp.getIndex().byMethod) {
        const isPluginTool = method.startsWith('tool.');
        if (mode === 'standard' && ((!standardSet.has(method) && !isPluginTool) || method === 'media.upload'))
            continue;
        if (!scopes.has(entry.scope))
            continue;
        tools.push({
            name: entry.toolName,
            description: shortDesc(method, entry.scope, entry.desc, entry.parameters),
            inputSchema: entry.parameters,
            annotations: methodAnnotations(method, entry.scope),
        });
        methodByTool.set(entry.toolName, method);
    }
    // 合并 byTool 精确映射，保证 special 工具不被覆盖
    const merged = [];
    for (const t of tools) {
        if (seen.has(t.name))
            continue;
        seen.add(t.name);
        merged.push(t);
    }
    const filtered = filterToolList(merged, cfg, (t) => methodByTool.get(t.name) || mcp.toolMethodNameOf(t.name));
    mcp.lastToolGuardInfo = { unknownTools: filtered.unknownTools, unknownDisabled: filtered.unknownDisabled };
    mcp.toolMethodMap = methodByTool;
    return filtered.tools;
}
/** 把工具名解析回宿主方法名（兼容直接传 method 原名） */
export function resolveToolTarget(mcp, name) {
    if (mcp.getSpecialTool(name))
        return { kind: 'special', name };
    const idx = mcp.getIndex();
    if (idx.byTool.has(name))
        return { kind: 'method', method: idx.byTool.get(name).method };
    if (idx.byMethod.has(name))
        return { kind: 'method', method: name };
    return null;
}
async function execSpecial(mcp, name, args, ctx) {
    switch (name) {
        case 'roost_verify':
            return toToolResult(await runVerify(mcp));
        case 'roost_tools_search':
            return toToolResult(searchTools(mcp, args));
        case 'roost_describe':
            return toToolResult(describeMethods(mcp, args));
        case 'roost_events_wait':
            return toToolResult(await runEventsWait(mcp, args));
        case 'roost_job':
            return toToolResult(await mcp.jobs.wait(args.jobId, args.waitMs, args.cancel === true));
        case 'roost_batch':
            return await runBatch(mcp, args, ctx);
        case 'roost_media_upload': {
            const clean = { ...args };
            delete clean.async;
            if (!clean.dataBase64) {
                const alt = args.base64 || args.data;
                if (alt)
                    clean.dataBase64 = String(alt);
            }
            if (clean.dataBase64 && /^data:[^;]+;base64,/.test(clean.dataBase64)) {
                clean.dataBase64 = clean.dataBase64.replace(/^data:[^;]+;base64,/, '');
            }
            if (clean.fileType === undefined)
                clean.fileType = 1;
            return await mcp.invokeMethod('media.upload', clean, ctx);
        }
        case 'roost_rpc': {
            const method = String(args?.method ?? '').trim();
            if (!method)
                return toToolError({ code: 'BAD_PARAMS', message: '要给 method（宿主方法名）' });
            const params = { ...(args?.params && typeof args.params === 'object' ? args.params : {}) };
            if (args.confirm === true && params.confirm === undefined)
                params.confirm = true;
            return await mcp.invokeMethod(method, params, ctx);
        }
        default:
            return null;
    }
}
function searchTools(mcp, args) {
    const q = String(args?.query ?? '').trim().toLowerCase();
    const limit = Math.max(1, Math.min(50, Number(args?.limit) || 20));
    const scopes = mcpEffectiveScopes(mcp.currentMcpCfg());
    if (!q)
        return { ok: false, hint: '请给 query 关键词，如「群禁言」「markdown」「登录状态」' };
    const tokens = q.split(/\s+/).filter(Boolean);
    const scored = [];
    for (const [method, entry] of mcp.getIndex().byMethod) {
        const tName = entry.toolName.toLowerCase();
        const desc = String(entry.desc).toLowerCase();
        let score = 0;
        for (const t of tokens) {
            if (method.toLowerCase() === t || tName === t)
                score += 10;
            else if (method.toLowerCase().includes(t) || tName.includes(t))
                score += 5;
            else if (desc.includes(t))
                score += 2;
        }
        if (score > 0)
            scored.push({ score, item: { method, name: entry.toolName, scope: entry.scope, desc: entry.desc, callableWithCurrentScopes: scopes.has(entry.scope) } });
    }
    for (const s of SPECIAL_TOOL_DEFS) {
        if (`${s.name} ${s.desc}`.toLowerCase().includes(q)) {
            scored.push({ score: 3, item: { method: s.name, name: s.name, scope: s.scope, desc: s.desc, special: true, callableWithCurrentScopes: scopes.has(s.scope) } });
        }
    }
    scored.sort((a, b) => b.score - a.score);
    const rows = scored.slice(0, limit).map((x) => x.item);
    return { ok: true, count: rows.length, results: rows, hint: '用 roost_describe 查参数后直接调用工具名，或用 roost_rpc 传 method 原名调用' };
}
function describeMethods(mcp, args) {
    const list = [];
    if (args?.name)
        list.push(String(args.name));
    if (Array.isArray(args?.names))
        list.push(...args.names.map(String).slice(0, 20));
    if (!list.length)
        return { ok: false, error: '请提供 name 或 names' };
    const out = [];
    for (const raw of list) {
        const special = mcp.getSpecialTool(raw);
        if (special) {
            out.push({ name: special.name, special: true, scope: special.scope, desc: special.desc, parameters: cleanJsonSchema(special.inputSchema) });
            continue;
        }
        const method = resolveMethodKey(mcp, raw);
        const m = mcp.describeMethods().find((x) => x.name === method);
        if (!m || isExcludedForMcp(method, mcp.currentMcpCfg())) {
            out.push({ name: raw, error: m ? '该方法默认不对 MCP 开放（黑名单）' : '不存在的方法或工具' });
            continue;
        }
        const policy = confirmPolicyOf(method, {}, m.scope);
        out.push({
            method: m.name, name: mcp.getIndex().byMethod.get(m.name)?.toolName ?? m.name,
            scope: m.scope, desc: m.desc, parameters: cleanJsonSchema(m.parameters),
            confirm: policy.level,
        });
    }
    return { ok: true, items: out };
}
async function runBatch(mcp, args, ctx) {
    const calls = Array.isArray(args?.calls) ? args.calls.slice(0, 20) : [];
    if (!calls.length)
        return toToolError({ code: 'BAD_PARAMS', message: 'calls 要是非空数组（最多 20 项）' });
    const results = [];
    let okCount = 0;
    for (let i = 0; i < calls.length; i++) {
        const c = calls[i] || {};
        const target = resolveToolTarget(mcp, c.name || c.method || '');
        if (!target || target.kind === 'special') {
            results.push({ index: i, name: String(c.name || ''), ok: false, error: { code: 'BAD_TOOL', message: '批量中请填宿主方法名（暂不支持批量嵌套特殊 roost_* 工具）' } });
            continue;
        }
        const params = { ...(c.params || c.arguments || {}) };
        const r = await mcp.invokeMethod(target.method, params, ctx);
        const ok = !r?.isError;
        if (ok)
            okCount++;
        results.push({ index: i, name: target.method, ok, ...(ok ? { result: r?.structuredContent } : { error: r?.structuredContent?.error || r?.content?.[0]?.text }) });
    }
    return toToolResult({ ok: okCount === results.length, total: results.length, okCount, failCount: results.length - okCount, results });
}
/** 统一工具入口：含 async 后台任务、动态工具刷新通知 */
export async function executeMcpTool(mcp, name, rawArgs, ctx) {
    const args = rawArgs && typeof rawArgs === 'object' && !Array.isArray(rawArgs) ? { ...rawArgs } : {};
    const wantAsync = args.async === true;
    delete args.async;
    const target = resolveToolTarget(mcp, name);
    if (!target) {
        return toToolError({ code: 'NOT_FOUND', message: `未找到工具 ${name}。可用 roost_tools_search 搜索方法，或 roost_rpc 按方法名直调。` });
    }
    const run = async () => {
        if (target.kind === 'special') {
            const special = mcp.getSpecialTool(target.name);
            if (special.scope !== 'read' && !mcpEffectiveScopes(mcp.currentMcpCfg()).has(special.scope)) {
                return toToolError({ code: 'NO_SCOPE', message: `工具 ${target.name} 需要 ${special.scope} 权限` });
            }
            const r = await execSpecial(mcp, target.name, args, ctx);
            mcp.emitAuditLog(ctx.session, target.name, !r?.isError, ctx.startedAt || Date.now());
            return r;
        }
        const r = await mcp.invokeMethod(target.method, args, ctx);
        if (MUTATING_PLUGIN_METHODS.has(target.method))
            mcp.notifyToolsChanged();
        mcp.emitAuditLog(ctx.session, target.method, !r?.isError, ctx.startedAt || Date.now());
        return r;
    };
    // roost_batch / roost_rpc 自带 async 语义，其余高频长操作（插件安装、媒体上传）支持 async:true 转后台
    if (wantAsync && (target.kind === 'special' || ['plugin.install', 'plugin.update', 'plugin.update.all', 'plugin.remove', 'media.upload'].includes(target.method))) {
        const label = target.kind === 'special' ? target.name : target.method;
        return toToolResult(mcp.jobs.start(label, async (job) => {
            void job;
            const r = await run();
            if (r?.isError)
                throw new Error(r?.structuredContent?.error?.message || '任务执行失败');
            return r?.structuredContent ?? r;
        }));
    }
    // 普通直接方法默认同步执行；确认拦截在 invokeMethod 内按协议代际处理
    return await run();
}
/** 防锁死保留名（导出供自检与文档核对） */
export const LOCKOUT_PROTECTED = [...PROTECTED_SPECIAL_TOOLS];
