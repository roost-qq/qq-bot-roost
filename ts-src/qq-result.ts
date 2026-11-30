/**
 * QQ 接口结果判定（P1-1 / P2-5 / 304024 的统一收口）
 * ===================================================
 *
 * 官方《API 调用指南》明确要求「按 `err_code` 判断请求是否失败，不要只依赖
 * HTTP 返回码」。腾讯网关/反代可能以 HTTP 200 + `{err_code, message}` 返回
 * 失败，也可能把 202 + 审核码混在 body 里。只看 `res.ok` 会把这类响应当成功：
 * `send()` 返回 `id:''`、账本记 SENT、插件收到成功回调，但用户什么都没收到。
 *
 * 这个模块只做三件纯事，零依赖、好测：
 *   1. `AUDIT_CODES` —— 审核中不是失败，两个码都要认（以前只认 304023）
 *   2. `businessCodeOf(data)` —— 从响应体里取业务码（兼容 `code` / `err_code`）
 *   3. `traceIdOf(res)` —— 取官方链路 id，面板「投递」页要靠它排查
 *
 * 成功响应**必须有平台消息 id**（`sendGroup` / `sendC2C` 的 `id`）。
 * 「非审核码 + 无 id」一律判失败，能同时兜住错误码、空响应、被代理截断三类。
 */

/** 审核中：主动 304023 / 被动 304024，两者都不是失败 */
export const AUDIT_CODES: readonly number[] = Object.freeze([304023, 304024]);

/** 这些接口的成功响应本来就没有消息 id，不该套「无 id 即失败」 */
export const NO_ID_ENDPOINTS: readonly RegExp[] = Object.freeze([
  /^\/gateway\/bot$/,
  /^\/users\/@me$/,
]);

/**
 * 从响应体里取业务码。官方新口径叫 `err_code`，老接口用 `code`，两种都认。
 * @returns 取不到返回 0
 */
export function businessCodeOf(data: any): number {
  const raw = data?.err_code ?? data?.code ?? data?.ret ?? 0;
  const n = Number(raw);
  return Number.isFinite(n) ? n : 0;
}

/**
 * 取官方链路 id。腾讯的响应头可能是 `X-Tps-Trace-Id` 或 `X-Trace-Id`。
 * fetch 的 Headers 大小写不敏感，直接 get 即可。
 */
export function traceIdOf(res: any): string {
  return String(res?.headers?.get?.('x-tps-trace-id')
    || res?.headers?.get?.('x-trace-id')
    || res?.headers?.get?.('trace-id')
    || '');
}

/**
 * 构造带完整诊断信息的错误。`status` / `qqCode` / `traceId` 都会进投递账本，
 * 面板「原因码」列直接展示；`uncertainOf()` 靠 status 把 4xx 判 failed。
 */
export function resultError({ status = 0, method = '', path = '', code = 0, message = '', traceId = '', body = null }: {
  status?: number; method?: string; path?: string; code?: number; message?: string; traceId?: string; body?: any;
}): Error & { status: number; qqCode: number; traceId: string; body: any } {
  const err = new Error(
    `HTTP ${status || '200'} ${method} ${path}: ${message}`
    + (code ? `（业务码 ${code}）` : '')
    + (traceId ? ` · trace ${traceId}` : ''),
  ) as any;
  err.status = status || 200;
  err.qqCode = Number(code) || 0;
  err.traceId = traceId;
  err.body = body;
  return err;
}

/** 是不是「审核中」响应 */
export function isAuditResponse(data: any): boolean {
  return AUDIT_CODES.includes(businessCodeOf(data));
}
