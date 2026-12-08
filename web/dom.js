// 自 web/app.js 拆分（原行号 3-4, 95-99, 109-126, 135-191, 205-244）
// DOM 取用与通用提示：$ / $$ / errText / toast / confirmDialog / askDialog
export const $ = (s) => document.querySelector(s);
export const $$ = (s) => [...document.querySelectorAll(s)];
/** 错误 + 下一步，统一成一行给人看 */
export function errText(e) {
    const msg = String(e?.message || e || '');
    const hint = String(e?.hint || '');
    return hint && !msg.includes(hint) ? `${msg}（${hint}）` : msg;
}
/* ---------------- 轻量提示 ---------------- */
/**
 * 右下角短提示。此前只有调用点（概览页 dry 卡等 3 处）、全仓没有定义，
 * 点一下就抛 ReferenceError。这里补上：不引第三方、不新增 CSS 变量、
 * 容器用 createElement 动态生成，不进 index.html 的静态快照。
 * 主要反馈仍走就地文案 / 内联提示，toast 只承接瞬时确认。
 */
export function toast(message, kind = 'info') {
    let host = $('#toastHost');
    if (!host) {
        host = document.createElement('div');
        host.id = 'toastHost';
        host.className = 'toast-host';
        host.setAttribute('aria-live', 'polite');
        document.body.appendChild(host);
    }
    const el = document.createElement('div');
    el.className = 'toast' + (kind === 'error' ? ' toast-err' : kind === 'ok' ? ' toast-ok' : '');
    el.textContent = String(message ?? '');
    host.appendChild(el);
    setTimeout(() => {
        el.classList.add('toast-out');
        setTimeout(() => el.remove(), 240);
    }, 4000);
}
/* ---------------- 通用确认弹窗 ---------------- */
/**
 * 弹一个确认框，返回 Promise<boolean>。
 * 支持 Esc 取消、Enter 确认、点遮罩取消。
 * message 用 innerHTML 渲染，调用方只传自己写死的文案，不要塞用户输入。
 */
export function confirmDialog({ title = '确认', message = '', okText = '确定', danger = false } = {}) {
    const mask = $('#modalMask');
    const btnOk = $('#modalOk');
    const btnCancel = $('#modalCancel');
    $('#modalTitle').textContent = title;
    $('#modalBody').innerHTML = message;
    btnOk.textContent = okText;
    /**
     * 危险按钮有两套，是**分工**不是重复（详见 style.css `.btn.danger` 上方注释）：
     * 行内小按钮用 `.danger`（红描边），一屏一个的主操作用 `.btn-danger`（实心红）。
     * 确认键属于后者。
     *
     * `remove('danger')` 不能省：`#modalOk` 在 HTML 里的初始 class 就带 `danger`，
     * 不清掉的话非危险场景会残留一圈红描边。
     */
    btnOk.classList.remove('danger');
    btnOk.classList.toggle('btn-danger', danger);
    btnOk.classList.toggle('primary', !danger);
    btnOk.hidden = false;
    btnCancel.hidden = false;
    mask.hidden = false;
    btnCancel.focus();
    return new Promise((resolve) => {
        const cleanup = () => {
            btnOk.removeEventListener('click', onOk);
            btnCancel.removeEventListener('click', onCancel);
            mask.removeEventListener('click', onMask);
            document.removeEventListener('keydown', onKey);
        };
        const done = (v) => {
            cleanup();
            mask.hidden = true;
            resolve(v);
        };
        const onOk = () => done(true);
        const onCancel = () => done(false);
        const onMask = (e) => {
            if (e.target === mask)
                done(false);
        };
        const onKey = (e) => {
            if (e.key === 'Escape')
                return done(false);
            /**
             * 默认焦点在「取消」上（删除类操作的安全默认）。
             * 以前 Enter 无条件走 done(true)：焦点明明在取消，回车却执行了删除。
             * 只有焦点真的在确认按钮上才认 Enter。
             */
            if (e.key === 'Enter')
                done(document.activeElement === btnOk);
        };
        btnOk.addEventListener('click', onOk);
        btnCancel.addEventListener('click', onCancel);
        mask.addEventListener('click', onMask);
        document.addEventListener('keydown', onKey);
    });
}
/* ---------------- 多选弹窗 ---------------- */
/**
 * 多选弹窗，返回被点按钮的 value；Esc / 点遮罩 / 没选就关 返回 'cancel'。
 *
 * 和 confirmDialog 的区别：
 *   · 那个是单例（共用 #modalMask），只能二选一；
 *   · 这里每次 new 一个原生 <dialog>，可以放任意个按钮，两个弹窗叠着也不打架。
 *
 * message 一律走 textContent，不认 HTML——它会带用户填的插件配置值，
 * 绝不能当 HTML 解析（这是 confirmDialog 那个 innerHTML 的历史包袱）。
 */
export function askDialog({ title = '确认', message = '', actions = [] } = {}) {
    const dlg = document.createElement('dialog');
    dlg.className = 'ask-dialog';
    dlg.setAttribute('aria-label', title);
    const h = document.createElement('h3');
    h.textContent = title;
    const p = document.createElement('p');
    p.className = 'ask-msg';
    p.textContent = message;
    const bar = document.createElement('div');
    bar.className = 'ask-actions';
    for (const a of actions) {
        const b = document.createElement('button');
        b.type = 'button';
        b.className = 'btn' + (a.kind === 'primary' ? ' primary' : a.kind === 'danger' ? ' btn-danger' : '');
        b.textContent = a.label;
        b.addEventListener('click', () => dlg.close(a.value));
        bar.append(b);
    }
    dlg.append(h, p, bar);
    document.body.append(dlg);
    return new Promise((resolve) => {
        dlg.addEventListener('close', () => {
            const v = dlg.returnValue || 'cancel';
            dlg.remove();
            resolve(v);
        });
        // 点遮罩（dialog 本体之外的区域）视为取消
        dlg.addEventListener('click', (e) => {
            if (e.target === dlg)
                dlg.close('cancel');
        });
        dlg.showModal();
        // 焦点给最后一个按钮（通常是「留在此页」），回车不会误执行破坏性操作
        bar.lastElementChild?.focus();
    });
}
