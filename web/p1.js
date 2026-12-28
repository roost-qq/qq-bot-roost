// 自 web/app.js 拆分（原行号 9362-9402, 9415-9429, 9437-9763, 9782-10103, 10119-10163）
// 界面优化第二批（P1 / P2 / P1#8）：只增不减的展示层增强
import { state } from './state.js';
import { $, $$, askDialog, toast } from './dom.js';
import { activateTab } from './nav.js';
import { loadServices } from './pages-overview.js';
import { saveCfgForm } from './pages-config.js';
import { MARKET, PLUGINS, openPluginPanel, renderMarketRows, renderPluginRows } from './pages-plugins.js';
import { escapeHtml } from './pages-people.js';
/* ---------------- P1 · 界面优化第二批（只增不减） ---------------- */
/*
 * 新增能力：配置页目录 / 未保存标记 / 空态引导 / 页面搜索 / 列显隐 / 底部状态条。
 * 约定：新 DOM 全部动态生成，不写进 index.html；不删任何原有 id、按钮、页面；
 * 不新增 CSS 变量、不动服务端。原有交互一个都不改道。
 */
/* ---- 空态：给「暂无数据」补一个可点的下一步动作 ---- */
export function emptyAction(label, act) {
    return `<div class="empty-act"><button type="button" class="btn small" data-empty-act="${escapeHtml(act)}">${escapeHtml(label)}</button></div>`;
}
export const EMPTY_ACTIONS = {
    'go-send': () => {
        const el = $('#sendTarget');
        if (!el)
            return;
        el.scrollIntoView({ behavior: 'smooth', block: 'center' });
        el.focus({ preventScroll: true });
    },
    'refresh-services': () => loadServices(),
    'clear-market': () => {
        const q = $('#marketSearch');
        const cat = $('#marketCat');
        const sort = $('#marketSort');
        if (q) {
            q.value = '';
            MARKET.q = '';
        }
        if (cat) {
            cat.value = '';
            MARKET.tag = '';
        }
        if (sort) {
            sort.value = '';
            MARKET.sort = '';
        }
        renderMarketRows();
    },
    'clear-plugins': () => {
        const q = $('#pluginSearch');
        const status = $('#pluginStatus');
        const sort = $('#pluginSort');
        if (q) {
            q.value = '';
            PLUGINS.q = '';
        }
        if (status) {
            status.value = '';
            PLUGINS.status = '';
        }
        if (sort) {
            sort.value = '';
            PLUGINS.sort = '';
        }
        renderPluginRows();
    },
    'go-config': () => {
        activateTab('config');
        history.replaceState(null, '', '#config');
    },
};
document.addEventListener('click', (e) => {
    const btn = e.target?.closest?.('[data-empty-act]');
    if (!btn)
        return;
    EMPTY_ACTIONS[btn.dataset.emptyAct]?.();
});
/* ---- 配置页：锚点目录 + 凭证区未保存标记 ----
   只有「连接凭证」会出现未保存状态（其余区块都是改动即存），
   所以标记就落在区块自己身上（.is-dirty 的黄边），不再额外挂文字。
   底部保存条删掉之后，原来插在那里的 #cfgDirtyMark 已经没有容身之处。 */
/**
 * 配置页有没有未保存的改动。
 * 除了给区块画黄边，还要能被「切页 / 关标签」的守卫读到，所以单独立一个变量——
 * 光靠 `.is-dirty` 类也能查，但每次查 DOM 不如读一个布尔值直接。
 */
export function clearCfgDirty() {
    $$('#cfgForm > .box.is-dirty').forEach((b) => b.classList.remove('is-dirty'));
    $('#cfgForm')?.classList.remove('is-dirty');
    state.cfgDirty = false;
}
export function markCfgDirty(box) {
    if (box)
        box.classList.add('is-dirty');
    state.cfgDirty = true;
}
/** 当前激活的页签名。面板的 id 就是 `tab-<name>`，不用另立状态。 */
export function activeTabName() {
    return (document.querySelector('.panel.active')?.id || '').replace(/^tab-/, '');
}
/**
 * 有未保存的凭证时，问一句再走。返回 true = 可以离开。
 *
 * 只在「用户主动切页」的入口调用，**不要**塞进 activateTab()：
 * 那是同步函数，启动阶段 syncNav 也会调，塞进去会变 async 并在首屏弹窗。
 */
export async function guardCfgDirty() {
    if (!state.cfgDirty)
        return true;
    const choice = await askDialog({
        title: '凭证还没保存',
        message: '这一页填的 AppID / AppSecret 还没落盘，离开就没了。',
        actions: [
            { label: '留在此页', value: 'cancel' },
            { label: '不保存，离开', value: 'discard' },
            { label: '保存并离开', value: 'save', kind: 'primary' },
        ],
    });
    if (choice === 'cancel')
        return false;
    if (choice === 'save')
        return saveCfgForm(); // 保存失败就留在原地
    clearCfgDirty(); // 明确丢弃
    return true;
}
// 关标签页 / 刷新：浏览器只认原生弹窗，改不了文案
window.addEventListener('beforeunload', (e) => {
    if (!state.cfgDirty)
        return;
    e.preventDefault();
    e.returnValue = ''; // 现代浏览器忽略这个值，但不设就不触发
});
export function initConfigNav() {
    const form = $('#cfgForm');
    if (!form)
        return;
    const boxes = [...form.children].filter((el) => el.classList.contains('box'));
    const toc = document.createElement('div');
    toc.className = 'cfg-toc';
    const tocLabel = document.createElement('span');
    tocLabel.className = 'cfg-toc-label';
    tocLabel.textContent = '本页：';
    toc.appendChild(tocLabel);
    boxes.forEach((box, i) => {
        const title = box.querySelector('.box-hd h3')?.textContent?.trim() || `第 ${i + 1} 组`;
        if (!box.id)
            box.id = `cfgBox${i + 1}`;
        const a = document.createElement('a');
        a.href = `#${box.id}`;
        a.textContent = title;
        // 用 scrollIntoView 而不是改 hash：别把锚点写进深链
        a.addEventListener('click', (e) => {
            e.preventDefault();
            box.scrollIntoView({ behavior: 'smooth', block: 'start' });
        });
        toc.appendChild(a);
    });
    form.parentNode.insertBefore(toc, form);
    /**
     * 只有「连接凭证」需要标记未保存：其余区块都改完就落盘了，
     * 再给它们加黄边等于骗人。事件订阅有自己的「有改动未应用」。
     */
    const onEdit = (e) => {
        const el = e.target;
        if (!el?.closest)
            return;
        // 事件订阅块装在凭证 box 里，但它有自己的「有改动未应用」，别再给凭证挂黄边
        if (el.closest('.intents-block'))
            return;
        const box = el.closest('.box');
        if (box && box.parentElement === form && box.dataset.cfg === 'creds')
            markCfgDirty(box);
    };
    form.addEventListener('input', onEdit);
    form.addEventListener('change', onEdit);
    // 统一标记，别让「改了就生效」和「要点保存」靠散落的文字区分
    const badge = (text = '改动即生效', kind = '') => {
        const b = document.createElement('span');
        b.className = `instant-badge${kind ? ` ${kind}` : ''}`;
        b.textContent = text;
        return b;
    };
    /**
     * 只给「改动即存」的区块挂徽标。
     * 事件订阅**不能挂**：它要点「应用订阅」才生效（每次应用都会重连网关），
     * 挂上去等于告诉用户勾完就算数。
     *
     * 「面板与日志」也不能挂：监听地址和端口要**重启进程**才生效，区块里那句
     * hint 说得没错，但顶上挂个绿色「改动即生效」把话盖过去了——用户照着徽标
     * 改完端口、等半天没变，只会以为面板坏了。这里改成黄色「改完需重启」。
     */
    $$('#cfgForm > .box').forEach((box) => {
        if (box.dataset.cfg === 'creds')
            return;
        const hd = box.querySelector('.box-hd h3');
        if (!hd || hd.querySelector('.instant-badge'))
            return;
        hd.appendChild(box.dataset.cfg === 'webui' ? badge('改完需重启', 'is-restart') : badge());
    });
}
/* ---- Ctrl+K 页面搜索 / Ctrl+S 保存配置 ---- */
export function initCommandPalette() {
    const mask = document.createElement('div');
    mask.className = 'cmd-mask';
    mask.id = 'cmdMask';
    mask.hidden = true;
    mask.innerHTML =
        '<div class="cmd-palette" role="dialog" aria-label="页面搜索">' +
            '<input class="cmd-input" id="cmdInput" placeholder="搜索页面…" autocomplete="off">' +
            '<ul class="cmd-list" id="cmdList"></ul>' +
            '<div class="cmd-foot"><span>↑↓ 选择</span><span>Enter 打开</span>' +
            '<span>Esc 关闭</span><span>Ctrl+S 保存当前配置</span></div>' +
            '</div>';
    document.body.appendChild(mask);
    const input = mask.querySelector('#cmdInput');
    const list = mask.querySelector('#cmdList');
    let shown = [];
    let idx = 0;
    const entries = () => {
        const seen = new Set();
        const out = [];
        /** ① 页签 */
        for (const b of $$('.tab[data-tab], .tab-item[data-tab]')) {
            const name = b.dataset.tab;
            if (seen.has(name))
                continue;
            seen.add(name);
            out.push({
                key: `tab:${name}`,
                label: (b.getAttribute('aria-label') || b.textContent || '').replace(/\s+/g, ' ').trim() || name,
                hint: name,
                run: () => { activateTab(name); history.replaceState(null, '', `#${name}`); },
            });
        }
        /**
         * ② 配置页的区块标题。
         *
         * 配置页一屏有八九个区块，滚到「群管能力」要翻半天；以前 Ctrl+K 只认页签，
         * 搜「群管」什么都搜不到。这里把区块标题也编进索引，选中后直接滚过去。
         */
        for (const h of $$('#cfgForm > .box .box-hd h3')) {
            const label = (h.textContent || '').trim();
            if (!label)
                continue;
            out.push({
                key: `cfg:${label}`,
                label: `配置 · ${label}`,
                hint: 'config',
                run: () => { activateTab('config'); setTimeout(() => cmdFlash(h.closest('.box') || h), 60); },
            });
        }
        /** ③ 已安装插件 → 直接打开它的设置面板 */
        for (const p of PLUGINS.all) {
            if (!p?.id)
                continue;
            out.push({
                key: `plugin:${p.id}`,
                label: `插件设置 · ${p.name || p.id}`,
                hint: p.id,
                run: () => { activateTab('plugins'); setTimeout(() => openPluginPanel(p.id), 80); },
            });
        }
        /**
         * ④ 正开着的插件设置面板里的字段。
         * schema 长起来能有两屏，改某一项时滚来滚去；这时按 Ctrl+K 打字段名就能跳。
         */
        if (!$('#pluginPanelMask')?.hidden) {
            for (const lab of $$('#ppConfig label, #ppConfig .pp-field-label')) {
                const label = (lab.textContent || '').replace(/\s+/g, ' ').trim().slice(0, 40);
                if (!label)
                    continue;
                out.push({ key: `pp:${label}`, label: `插件项 · ${label}`, hint: '当前插件', run: () => cmdFlash(lab) });
            }
        }
        return out;
    };
    /** 滚到目标并高亮 1.5 秒——搜到了得能一眼看出落在哪 */
    const cmdFlash = (el) => {
        if (!el)
            return;
        el.scrollIntoView({ block: 'center', behavior: 'smooth' });
        el.classList.add('cmd-hit');
        setTimeout(() => el.classList.remove('cmd-hit'), 1500);
    };
    const paint = () => {
        const q = input.value.trim().toLowerCase();
        shown = entries().filter((e) => e.label.toLowerCase().includes(q) || e.hint.toLowerCase().includes(q));
        idx = 0;
        list.innerHTML = shown.length
            ? shown
                .map((e, i) => `<li class="cmd-item${i === 0 ? ' cmd-active' : ''}" data-key="${escapeHtml(e.key)}">` +
                `<span>${escapeHtml(e.label)}</span><span class="cmd-key">${escapeHtml(e.hint)}</span></li>`)
                .join('')
            : '<li class="cmd-empty">没有匹配的页面</li>';
    };
    const move = (d) => {
        if (!shown.length)
            return;
        idx = (idx + d + shown.length) % shown.length;
        [...list.querySelectorAll('.cmd-item')].forEach((li, i) => li.classList.toggle('cmd-active', i === idx));
        list.querySelector('.cmd-active')?.scrollIntoView({ block: 'nearest' });
    };
    const close = () => { mask.hidden = true; };
    const open = () => { mask.hidden = false; input.value = ''; paint(); input.focus(); };
    const pick = (i) => {
        const e = shown[i];
        if (!e)
            return;
        close();
        e.run();
    };
    input.addEventListener('input', paint);
    input.addEventListener('keydown', (e) => {
        if (e.key === 'ArrowDown') {
            e.preventDefault();
            move(1);
        }
        else if (e.key === 'ArrowUp') {
            e.preventDefault();
            move(-1);
        }
        else if (e.key === 'Enter') {
            e.preventDefault();
            pick(idx);
        }
        else if (e.key === 'Escape') {
            e.preventDefault();
            close();
        }
    });
    list.addEventListener('click', (e) => {
        const li = e.target.closest('.cmd-item');
        if (li)
            pick(shown.findIndex((x) => x.key === li.dataset.key));
    });
    mask.addEventListener('click', (e) => { if (e.target === mask)
        close(); });
    document.addEventListener('keydown', (e) => {
        if (!(e.ctrlKey || e.metaKey))
            return;
        const k = e.key.toLowerCase();
        if (k === 'k') {
            e.preventDefault();
            mask.hidden ? open() : close();
            return;
        }
        if (k === 's') {
            const panel = $('#tab-config');
            if (!panel || !panel.classList.contains('active'))
                return;
            e.preventDefault();
            $('#cfgForm')?.requestSubmit();
        }
    });
}
/* ---- 宽表的列显隐（默认全显示，行内操作列永远保留） ---- */
export function initColumnToggle() {
    const tables = $$('main table').filter((t) => {
        if (t.hasAttribute('data-no-table-tools'))
            return false;
        const n = t.querySelectorAll('thead th').length;
        return n >= 5 && n <= 12;
    });
    tables.forEach((table) => {
        const heads = [...table.querySelectorAll('thead th')];
        const host = table.closest('.table-wrap') || table.parentElement;
        const bar = document.createElement('div');
        bar.className = 'col-bar';
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.className = 'btn col-btn';
        btn.textContent = '列显隐 ▾';
        const pop = document.createElement('div');
        pop.className = 'col-pop';
        pop.hidden = true;
        bar.append(btn, pop);
        host.parentNode.insertBefore(bar, host);
        const hidden = new Set();
        const apply = () => {
            table.querySelectorAll('tr').forEach((tr) => {
                // P2 的分组标题行只有一列，别按列索引误隐藏
                if (tr.dataset.groupHead)
                    return;
                [...tr.children].forEach((cell, i) => {
                    if (i < heads.length)
                        cell.classList.toggle('col-hidden', hidden.has(i));
                });
            });
        };
        const head = document.createElement('div');
        head.className = 'col-pop-head';
        head.innerHTML =
            '<span>显示哪些列</span><button type="button" class="btn small" data-col-all>全部显示</button>';
        pop.appendChild(head);
        heads.forEach((th, i) => {
            const lab = document.createElement('label');
            const cb = document.createElement('input');
            cb.type = 'checkbox';
            cb.checked = true;
            cb.dataset.col = String(i);
            // 末列通常是行内操作，禁止隐藏 = 功能永远可达
            if (i === heads.length - 1)
                cb.disabled = true;
            const txt = document.createElement('span');
            txt.textContent = (th.textContent || '').trim() || `第 ${i + 1} 列`;
            lab.append(cb, txt);
            pop.appendChild(lab);
        });
        btn.addEventListener('click', (e) => { e.stopPropagation(); pop.hidden = !pop.hidden; });
        pop.addEventListener('click', (e) => e.stopPropagation());
        pop.addEventListener('change', (e) => {
            const cb = e.target;
            if (!cb.dataset?.col)
                return;
            const i = Number(cb.dataset.col);
            if (i === heads.length - 1) {
                cb.checked = true;
                return;
            }
            if (cb.checked)
                hidden.delete(i);
            else
                hidden.add(i);
            apply();
        });
        head.querySelector('[data-col-all]')?.addEventListener('click', () => {
            hidden.clear();
            pop.querySelectorAll('input[data-col]').forEach((cb) => { cb.checked = true; });
            apply();
        });
        document.addEventListener('click', () => { if (!pop.hidden)
            pop.hidden = true; });
        // 动态重绘表格后重新套用；只观察 childList，改 class 不会自触发
        if (typeof MutationObserver !== 'undefined') {
            new MutationObserver(apply).observe(table, { childList: true, subtree: true });
        }
    });
}
/* ---- 底部状态条：只做新增展示，顶栏 7 个元素一个都不搬 ---- */
export function initStatusStrip() {
    if ($('#statusStrip'))
        return;
    const strip = document.createElement('div');
    strip.className = 'status-strip';
    strip.id = 'statusStrip';
    strip.innerHTML =
        '<span>栖 Roost</span>' +
            '<span id="ssVersion">版本 -</span>' +
            '<span id="ssMem">内存 -</span>' +
            '<span id="ssMsg">收发 -</span>' +
            '<span id="ssConn">状态 -</span>';
    document.body.appendChild(strip);
    document.body.classList.add('has-status-strip');
}
export function updateStatusStrip(s) {
    if (!s || !$('#statusStrip'))
        return;
    const put = (id, text) => { const el = $(id); if (el)
        el.textContent = text; };
    put('#ssVersion', `版本 ${s.version || '-'}`);
    put('#ssMem', `内存 ${s.memoryMB ?? '-'} MB`);
    put('#ssMsg', `收 ${s.counters?.recv ?? '-'} / 发 ${s.counters?.sent ?? '-'}`);
    put('#ssConn', `状态 ${s.state === 'online' ? '在线' : s.state === 'starting' ? '连接中' : '离线'}`);
}
/* ---------------- P2 · 真实数据进度条 / 加载态 / 表格工具 ---------------- */
/*
 * 仍然只增不减：新 DOM 全部动态生成，不写进 index.html；不删 id / 按钮 / 页面，
 * 不新增 CSS 变量，不动服务端。进度条一律用「本会话真实观测值」做基准，
 * 不假设官方 token 有效期或机器内存总量，避免画出编造的百分比。
 */
/* ---- 状态卡迷你条 + 连接心跳 ---- */
export const statusTrail = [];
export function paintMiniBar(valueEl, ratio, kind, note) {
    const card = valueEl?.closest('.card');
    if (!card)
        return;
    let bar = card.querySelector('.mini-bar');
    if (!bar) {
        bar = document.createElement('div');
        bar.className = 'mini-bar';
        bar.appendChild(document.createElement('i'));
        card.appendChild(bar);
        const n = document.createElement('div');
        n.className = 'mini-bar-note';
        card.appendChild(n);
    }
    const pct = Math.max(0, Math.min(100, Math.round(ratio * 100)));
    bar.querySelector('i').style.width = `${pct}%`;
    bar.classList.toggle('warn', kind === 'warn');
    bar.classList.toggle('danger', kind === 'danger');
    const n = card.querySelector('.mini-bar-note');
    if (n)
        n.textContent = note;
}
export function renderHeartbeat() {
    let box = $('#hbBox');
    if (!box) {
        const cards = $('#tab-overview > .cards');
        if (!cards)
            return;
        box = document.createElement('div');
        box.className = 'box hb-box';
        box.id = 'hbBox';
        box.innerHTML =
            '<div class="hb-head"><b>连接心跳</b>' +
                '<span class="hint">最近 24 次状态推送 · 绿=在线 / 红=离线 / 灰=连接中或未知</span></div>' +
                '<div class="heartbeat" id="hbTrail"></div>';
        cards.parentNode.insertBefore(box, cards.nextSibling);
    }
    const trail = $('#hbTrail');
    if (!trail)
        return;
    trail.replaceChildren();
    for (let i = 0; i < 24; i++) {
        const d = document.createElement('span');
        d.className = `hb ${statusTrail[i] || 'unknown'}`;
        trail.appendChild(d);
    }
}
export function updateMeters(s) {
    if (!s)
        return;
    // 凭证：以本会话见过的最大剩余秒数为基准，不写死官方有效期
    const cred = Number(s.credentialExpiresIn) || 0;
    state.credPeak = Math.max(state.credPeak, cred);
    const credEl = $('#c-cred');
    if (credEl) {
        const r = state.credPeak ? cred / state.credPeak : 0;
        paintMiniBar(credEl, r, r < 0.15 ? 'danger' : r < 0.35 ? 'warn' : '', state.credPeak ? `相对本次会话峰值 ${Math.round(state.credPeak / 60)} 分` : '等待凭证数据');
    }
    // 内存：同样以会话峰值为基准，不假设机器内存总量
    const mem = Number(s.memoryMB) || 0;
    state.memPeak = Math.max(state.memPeak, mem);
    const memEl = $('#c-mem');
    if (memEl) {
        paintMiniBar(memEl, state.memPeak ? mem / state.memPeak : 0, '', state.memPeak ? `本次会话峰值 ${state.memPeak} MB` : '等待内存数据');
    }
    statusTrail.push(s.state === 'online' ? 'ok' : s.state === 'starting' ? 'unknown' : 'down');
    if (statusTrail.length > 24)
        statusTrail.shift();
    renderHeartbeat();
}
/* ---- 体检三态条：只观察现有 DOM，不包装原加载函数 ---- */
export function initDoctorMeter() {
    const list = $('#doctorList');
    const hd = $('#doctorBox .box-hd');
    if (!list || !hd || $('#doctorMeter'))
        return;
    const meter = document.createElement('div');
    meter.className = 'doctor-meter';
    meter.id = 'doctorMeter';
    meter.innerHTML = '<i class="dm-ok"></i><i class="dm-warn"></i><i class="dm-err"></i>';
    hd.appendChild(meter);
    const paint = () => {
        const items = [...list.querySelectorAll('.doctor-item')];
        const n = items.length || 1;
        const count = (c) => items.filter((x) => x.classList.contains(c)).length;
        const set = (cls, v) => {
            const el = meter.querySelector(`.dm-${cls}`);
            if (el)
                el.style.width = `${(v / n) * 100}%`;
        };
        set('ok', count('ok'));
        set('warn', count('warn'));
        set('err', count('error'));
        meter.title = `体检：${count('ok')} 正常 / ${count('warn')} 提醒 / ${count('error')} 异常`;
    };
    paint();
    if (typeof MutationObserver !== 'undefined') {
        new MutationObserver(paint).observe(list, { childList: true });
    }
}
/* ---- 加载态：保留原「加载中…」文案，补三行骨架 ---- */
export function markLoading(el) {
    if (!el?.classList || el.classList.contains('loading'))
        return;
    const t = (el.textContent || '').trim();
    if (!/加载中|正在读取|读取中|检查中/.test(t))
        return;
    el.classList.add('loading');
    const lines = document.createElement('div');
    lines.className = 'loading-lines';
    lines.innerHTML = '<i></i><i></i><i></i>';
    el.appendChild(lines);
}
export function upgradeLoading(root) {
    if (!root)
        return;
    root.querySelectorAll?.('.empty').forEach(markLoading);
    if (root.classList?.contains('empty'))
        markLoading(root);
}
export function initLoadingSkeleton() {
    upgradeLoading(document);
    if (typeof MutationObserver === 'undefined')
        return;
    new MutationObserver((muts) => {
        for (const m of muts) {
            for (const n of m.addedNodes)
                upgradeLoading(n);
            // 有些空态是复用节点改文字，不是替换 innerHTML。
            // 限定只在 .empty 自身的文字变化时才扫，避免日志逐行 append 时全量遍历
            if (m.type === 'characterData' && m.target.parentElement?.classList?.contains('empty')) {
                upgradeLoading(m.target.parentElement);
            }
        }
    }).observe(document.querySelector('main') || document.body, {
        childList: true,
        subtree: true,
        characterData: true,
    });
}
/* ---- 实时日志：偏离底部时给一个「滚动到底」圆钮 ---- */
export function initScrollBottom() {
    const view = $('#logView');
    if (!view)
        return;
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'scroll-bottom';
    btn.id = 'scrollBottom';
    btn.textContent = '↓';
    btn.title = '滚动到最新日志';
    btn.setAttribute('aria-label', '滚动到最新日志');
    btn.hidden = true;
    document.body.appendChild(btn);
    const sync = () => {
        const onLogPage = $('#tab-logs')?.classList.contains('active');
        const far = view.scrollHeight - view.scrollTop - view.clientHeight > 120;
        btn.hidden = !(onLogPage && far && $('#autoScroll')?.checked);
    };
    view.addEventListener('scroll', sync, { passive: true });
    window.addEventListener('hashchange', () => setTimeout(sync, 60));
    document.addEventListener('click', (e) => {
        if (e.target?.closest?.('[data-tab]'))
            setTimeout(sync, 60);
    });
    btn.addEventListener('click', () => { view.scrollTop = view.scrollHeight; sync(); });
    if (typeof MutationObserver !== 'undefined') {
        new MutationObserver(sync).observe(view, { childList: true });
    }
}
/* ---- 表格：分组折叠 / 行点选批量 / 表尾计数 / 导出所选 ---- */
export function initTableTools() {
    const tables = $$('main table').filter((t) => t.tBodies[0] && t.querySelectorAll('thead th').length >= 3 && !t.hasAttribute('data-no-table-tools'));
    tables.forEach((table) => {
        const heads = [...table.querySelectorAll('thead th')];
        const body = table.tBodies[0];
        const beforeEl = table.closest('.table-wrap') || table;
        const parent = beforeEl.parentNode;
        const tools = document.createElement('div');
        tools.className = 'table-tools';
        const gBtn = document.createElement('button');
        gBtn.type = 'button';
        gBtn.className = 'btn';
        gBtn.textContent = '按首列分组';
        const sBtn = document.createElement('button');
        sBtn.type = 'button';
        sBtn.className = 'btn';
        sBtn.textContent = '批量选择';
        tools.append(gBtn, sBtn);
        const foot = document.createElement('div');
        foot.className = 'table-foot';
        const count = document.createElement('span');
        const exportBtn = document.createElement('button');
        exportBtn.type = 'button';
        exportBtn.className = 'btn';
        exportBtn.textContent = '导出所选 CSV';
        exportBtn.disabled = true;
        foot.append(count, exportBtn);
        parent.insertBefore(tools, beforeEl);
        parent.insertBefore(foot, beforeEl.nextSibling);
        let grouped = false;
        let selectable = false;
        let suppress = false;
        const selected = new Set();
        const dataRows = () => [...body.querySelectorAll('tr')].filter((tr) => !tr.dataset.groupHead);
        const realRows = () => dataRows().filter((tr) => !(tr.children.length === 1 && tr.querySelector('.empty')));
        const paintCount = () => {
            count.textContent = `共 ${realRows().length} 行${selectable ? ` · 已选 ${selected.size}` : ''}`;
            exportBtn.disabled = !(selectable && selected.size > 0);
        };
        const hold = () => {
            suppress = true;
            setTimeout(() => { suppress = false; }, 0);
        };
        const clearGroups = () => {
            hold();
            body.querySelectorAll('tr[data-group-head]').forEach((tr) => tr.remove());
            dataRows().forEach((tr) => { tr.style.display = ''; delete tr.dataset.rowOf; });
        };
        const buildGroups = () => {
            clearGroups();
            const rows = dataRows();
            const groups = new Map();
            rows.forEach((tr) => {
                const key = (tr.children[0]?.textContent || '').trim() || '（空）';
                if (!groups.has(key))
                    groups.set(key, []);
                groups.get(key).push(tr);
            });
            // 首列几乎每行都不同（openid / 时间戳）时分组只会添乱，直接放弃
            if (rows.length < 4 || groups.size > Math.ceil(rows.length / 2)) {
                grouped = false;
                gBtn.classList.remove('on');
                toast('这张表首列取值太分散，不适合按首列分组');
                return;
            }
            hold();
            [...groups.entries()].reverse().forEach(([key, list]) => {
                const head = document.createElement('tr');
                head.dataset.groupHead = '1';
                const td = document.createElement('td');
                td.colSpan = heads.length;
                td.textContent = `▾ ${key}（${list.length}）`;
                head.appendChild(td);
                body.insertBefore(head, list[0]);
                list.forEach((tr) => { tr.dataset.rowOf = key; });
                head.addEventListener('click', () => {
                    const collapsed = head.dataset.collapsed === '1';
                    head.dataset.collapsed = collapsed ? '0' : '1';
                    td.textContent = `${collapsed ? '▾' : '▸'} ${key}（${list.length}）`;
                    list.forEach((tr) => { tr.style.display = collapsed ? '' : 'none'; });
                });
            });
            grouped = true;
            gBtn.classList.add('on');
        };
        gBtn.addEventListener('click', () => {
            if (grouped) {
                clearGroups();
                grouped = false;
                gBtn.classList.remove('on');
            }
            else
                buildGroups();
            paintCount();
        });
        sBtn.addEventListener('click', () => {
            selectable = !selectable;
            sBtn.classList.toggle('on', selectable);
            table.classList.toggle('table-selectable', selectable);
            if (!selectable) {
                selected.clear();
                body.querySelectorAll('.row-selected').forEach((tr) => tr.classList.remove('row-selected'));
            }
            paintCount();
        });
        body.addEventListener('click', (e) => {
            if (!selectable || e.target.closest('a,button,input'))
                return;
            const tr = e.target.closest('tr');
            if (!tr || tr.dataset.groupHead || !body.contains(tr))
                return;
            if (selected.has(tr))
                selected.delete(tr);
            else
                selected.add(tr);
            tr.classList.toggle('row-selected', selected.has(tr));
            paintCount();
        });
        exportBtn.addEventListener('click', () => {
            const rows = [...selected].filter((tr) => tr.isConnected && !tr.dataset.groupHead);
            if (!rows.length)
                return;
            const esc = (v) => `"${String(v).replace(/"/g, '""')}"`;
            const lines = [heads.map((th) => (th.textContent || '').trim())]
                .concat(rows.map((tr) => [...tr.children].map((td) => (td.textContent || '').trim())))
                .map((r) => r.map(esc).join(','))
                .join('\r\n');
            const blob = new Blob(['\ufeff' + lines], { type: 'text/csv;charset=utf-8' });
            const a = document.createElement('a');
            a.href = URL.createObjectURL(blob);
            a.download = `roost-table-${Date.now()}.csv`;
            a.click();
            setTimeout(() => URL.revokeObjectURL(a.href), 1000);
        });
        paintCount();
        if (typeof MutationObserver !== 'undefined') {
            new MutationObserver(() => {
                if (suppress)
                    return;
                // 表格被重绘：分组标题行会随 innerHTML 一起消失，这里只重置状态
                grouped = false;
                gBtn.classList.remove('on');
                selected.clear();
                body.querySelectorAll('.row-selected').forEach((tr) => tr.classList.remove('row-selected'));
                paintCount();
            }).observe(body, { childList: true });
        }
    });
}
/* ---------------- P1#8 · 插件卡片次要操作按需折叠 ---------------- */
/*
 * 盘点过 15 张表：只有「插件列表」行内是 4 个按钮（启用/重载/设置/卸载），
 * 其余表都是 1–2 个，收成菜单反而多一次点击。所以这里只处理插件卡片，
 * 而且**默认全部展开**：用户点「收起」才只留第一个按钮，再点恢复。
 * 按钮 DOM、class、data-act 与原有事件绑定一个都不动，只是切 hidden。
 */
export function initPluginMore() {
    const list = $('#pluginList');
    if (!list)
        return;
    const paint = (card, toggle) => {
        const on = card.dataset.collapsed === '1';
        [...card.querySelectorAll(':scope > .btn')]
            .filter((b) => !b.classList.contains('plugin-more'))
            .forEach((b, i) => { b.hidden = on && i > 0; });
        toggle.textContent = on ? '⋯ 更多' : '收起';
        toggle.title = on ? '展开全部操作' : '收起次要操作，只保留第一个按钮';
        toggle.setAttribute('aria-expanded', String(!on));
    };
    const decorate = (card) => {
        let toggle = card.querySelector(':scope > .plugin-more');
        if (!toggle) {
            const acts = [...card.querySelectorAll(':scope > .btn')];
            if (acts.length < 3)
                return;
            toggle = document.createElement('button');
            toggle.type = 'button';
            toggle.className = 'btn small plugin-more';
            toggle.setAttribute('aria-expanded', 'true');
            toggle.addEventListener('click', (e) => {
                e.stopPropagation();
                card.dataset.collapsed = card.dataset.collapsed === '1' ? '0' : '1';
                paint(card, toggle);
            });
            card.appendChild(toggle);
        }
        // 卡片可能被 applyUpdateMarks 追加了「更新」按钮，每次都按当前 DOM 重算
        paint(card, toggle);
    };
    const scan = () => $$('#pluginList .plugin').forEach(decorate);
    scan();
    if (typeof MutationObserver !== 'undefined') {
        let queued = false;
        new MutationObserver(() => {
            if (queued)
                return;
            queued = true;
            requestAnimationFrame(() => { queued = false; scan(); });
        }).observe(list, { childList: true, subtree: true });
    }
}
