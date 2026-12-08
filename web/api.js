// 自 web/app.js 拆分（原行号 10-10, 18-92）
// /api 请求封装（超时、GET 重试、错误码与 hint 透出）
import { state } from './state.js';
// 面板访问密钥不再由前端保存：服务端在首跳用 ?key= 换成 HttpOnly Cookie，
// 之后的请求浏览器自动带上。以前存 localStorage，等于任何一处 XSS 都能直接
// 读走面板全权（拿到 key 就能装插件 = 执行任意代码）。
// 顺手清掉旧版本残留的那份，否则它会一直躺在浏览器里。
try {
    localStorage.removeItem('qqbot_key');
}
catch { }
export async function api(path, opts = {}) {
    let url = path;
    if (state.CURRENT_BOT && !/[?&]bot=/.test(url)) {
        url += (url.includes('?') ? '&' : '?') + 'bot=' + encodeURIComponent(state.CURRENT_BOT);
    }
    /**
     * 超时 + 自动重试：服务重启时 fetch 会一直挂着（默认几分钟），
     * 页面就永远停在「加载中…」。
     *
     * 单次 12 秒超时；**GET 自动重试 2 次**（间隔 2 秒）——服务重启通常十几秒
     * 就绪，重试期间用户无感。POST/PUT 不重试，避免重复发送。
     */
    const canRetry = !opts.method || String(opts.method).toUpperCase() === 'GET';
    const maxAttempt = canRetry ? 2 : 0;
    let res;
    for (let attempt = 0;; attempt += 1) {
        const ctl = new AbortController();
        const timer = setTimeout(() => ctl.abort(), 12000);
        try {
            res = await fetch(url, {
                ...opts,
                signal: opts.signal || ctl.signal,
                headers: {
                    'Content-Type': 'application/json',
                    ...(opts.headers || {}),
                },
            });
            clearTimeout(timer);
            break;
        }
        catch (e) {
            clearTimeout(timer);
            /** 调用方自己传了 signal 就别替它重试 */
            if (opts.signal)
                throw e;
            if (e?.name === 'AbortError' && attempt < maxAttempt) {
                await new Promise((r) => setTimeout(r, 2000));
                continue;
            }
            if (e?.name === 'AbortError') {
                const err = new Error('请求超时（服务可能正在重启）');
                err.code = 'TIMEOUT';
                err.hint = '已自动重试，仍失败请手动刷新';
                throw err;
            }
            throw e;
        }
    }
    const text = await res.text();
    let data = null;
    try {
        data = text ? JSON.parse(text) : null;
    }
    catch {
        data = { raw: text };
    }
    if (!res.ok) {
        /**
         * 把后端的错误码和「下一步」一起带出来。
         *
         * 只给 `message` 的话，前端只能原样贴一句话，用户看不出是自己操作错了、
         * 平台限频了、还是该重新登录。`code` 用于分支判断，`hint` 用于展示。
         */
        const err = new Error(data?.error || `HTTP ${res.status}`);
        err.code = String(data?.code || '');
        err.hint = String(data?.hint || '');
        err.status = res.status;
        throw err;
    }
    /**
     * 凭证（accessKey / loginPassword）刚被改过：服务端已即时吊销旧凭证和所有
     * 会话，当前页面接下来每个请求都会 401。在这里直接跳登录页，别让用户对着
     * 一片「访问密钥无效」猜发生了什么。
     */
    if (data?.credentialsChanged) {
        const msg = data.message || '凭证已更新，请用新凭证重新登录';
        try {
            sessionStorage.setItem('roostLoginNotice', msg);
        }
        catch { /* 隐私模式下忽略 */ }
        location.reload();
        return data;
    }
    return data;
}
