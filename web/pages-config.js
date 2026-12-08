// 自 web/app.js 拆分（原行号 2396-2466, 2470-2561, 2567-2623, 2631-2762, 2773-2838, 2848-2868, 2884-2966, 2975-3070, 3079-3090, 3097-3117, 3130-3218, 3224-3263, 3273-3277, 3283-3324, 3332-3447, 3455-3545）
// 配置、事件订阅 intents、实例锁、发图兼容、改动即生效、首次布局导览、首次启动引导、通知 SMTP
import { state } from './state.js';
import { $, $$, confirmDialog, errText, toast } from './dom.js';
import { api } from './api.js';
import { botById, loadBots, resetQr, startQr } from './bots.js';
import { activateTab } from './nav.js';
import { pollStatus } from './pages-overview.js';
import { escapeHtml, renderOwners } from './pages-people.js';
import { clearCfgDirty } from './p1.js';
/* ---------------- 配置 ---------------- */
export function fillForm(c) {
    const f = $('#cfgForm');
    f.appId.value = c.appId || '';
    f.appSecret.value = '';
    f.appSecret.placeholder = c.appSecretSet ? '已设置，留空则不修改' : '请输入 AppSecret';
    f.baseUrl.value = c.baseUrl || '';
    f.commandPrefix.value = c.commandPrefix || '/';
    f.connectionMode.value = c.connection?.mode || 'websocket';
    state.owners = [...(c.owners || [])];
    renderOwners();
    setIntents(c.intents);
    f.whitelistEnabled.checked = Boolean(c.whitelist?.enabled);
    f.whitelistGroups.value = (c.whitelist?.groups || []).join('\n');
    f.whitelistUsers.value = (c.whitelist?.users || []).join('\n');
    f.rateLimitEnabled.checked = c.rateLimit?.enabled !== false;
    f.perChatPerMinute.value = c.rateLimit?.perChatPerMinute ?? 30;
    f.dedupWindowSec.value = c.dedupWindowSec ?? 120;
    // @ 回复策略（bot 级；与 message.js 的 plugins.* 对应）
    // @ 别的机器人静默：默认开，所以用 !== false（老配置没这个字段也算开）
    f.ignoreOtherBotMention.checked = c.plugins?.ignoreOtherBotMention !== false;
    const safeBox = $("#pluginSafeMode");
    if (safeBox)
        safeBox.checked = c.plugins?.safeMode === true;
    f.groupOnlyMentioned.checked = c.plugins?.groupOnlyMentioned === true;
    f.commandRequiresMention.checked = c.plugins?.commandRequiresMention === true;
    // 静默消息交给协议层：默认开，所以用 !== false（老配置没这个字段也算开）
    f.forwardSilentToProtocol.checked = c.plugins?.forwardSilentToProtocol !== false;
    const ml = c.messageLog ?? {};
    f.messageLogEnabled.checked = ml.enabled !== false;
    const mute = ml.muteKinds ?? [];
    f.muteGroup.checked = mute.includes('group');
    f.muteC2c.checked = mute.includes('c2c');
    f.muteGuild.checked = mute.includes('guild');
    f.muteDm.checked = mute.includes('dm');
    f.webuiHost.value = c.webui?.host || '127.0.0.1';
    f.webuiPort.value = c.webui?.port ?? 15207;
    // 两把钥匙都不回显（后端只返回 *Set）：留空 = 不修改
    f.webuiAccessKey.value = '';
    f.webuiAccessKey.placeholder = c.webui?.accessKeySet ? '已设置（留空则保持不变）' : '未设置';
    if (f.webuiLoginPassword) {
        f.webuiLoginPassword.value = '';
        f.webuiLoginPassword.placeholder = c.webui?.loginPasswordSet ? '已设置（留空则保持不变）' : '未设置';
    }
    f.logLevel.value = c.logLevel || 'info';
    f.groupInvited.checked = Boolean(c.groupManage?.invited);
    // 严格只认 true：老配置文件里没这个字段时保持关闭
    f.mediaPlaceholderSpace.checked = c.media?.placeholderSpace === true;
    /**
     * 自更新签名校验开关（字段名仍是 security.trust.enforce，自更新那边要读）。
     *
     * 只管「框架升级」这一条链路：插件市场从 2026-11-19 起不再做签名校验。
     * `pubkeySet: false` 时必须说清楚「开了也没用」——否则用户打开开关、
     * 以为已经受保护，实际什么都没发生，这比没有开关更糟。
     */
    const trust = c.security?.trust ?? {};
    f.trustEnforce.checked = Boolean(trust.enforce);
    const trustHint = $('#trustHint');
    if (trustHint) {
        trustHint.textContent = !trust.pubkeySet
            ? '当前框架没有内置信任公钥，这个开关即使打开也不起作用（框架自更新照常放行）。'
            : !trust.pubkeyValid
                ? '信任公钥配错了，解析不了——这个开关打开也不会生效。检查配置里的 security.trust.pubkey。'
                : '开启后，框架自更新会校验 SHA256SUMS 签名，不符或缺失时拒绝更新；插件市场不做签名校验（内容哈希在「插件市场」页单独开关，默认开）。';
    }
}
/* ---------------- 事件订阅 intents ---------------- */
export const INTENTS = [
    {
        bit: 25, group: 'chat', name: '群聊与私聊', needsApply: true,
        events: '群里 @机器人、私聊消息、机器人入群/退群、加好友/删好友',
        note: '需要在开放平台开通「群聊」能力，否则连接会被拒（关闭码 4014）',
    },
    {
        bit: 24, group: 'chat', name: '群成员变动', needsApply: true,
        events: '群成员加入 / 退出、用户申请加群（仅机器人是群管理员时能收到）',
        note: '官方 2026-08 新增的独立订阅位，和「群聊与私聊」分开勾，不勾收不到成员事件',
    },
    {
        bit: 0, group: 'guild', name: '频道基础',
        events: '频道创建/更新/删除、子频道创建/更新/删除',
    },
    {
        bit: 30, group: 'guild', name: '频道 @消息',
        events: '频道里 @机器人 的消息、频道消息被撤回',
    },
    {
        bit: 1, group: 'guild', name: '频道成员',
        events: '成员加入频道、成员资料变更、成员离开',
    },
    {
        bit: 9, group: 'guild', name: '频道全量消息', needsApply: true,
        events: '频道内所有消息（不只 @机器人），仅私域机器人可申请',
    },
    {
        bit: 10, group: 'guild', name: '表情表态', needsApply: true,
        events: '为消息添加/删除表情表态',
    },
    {
        bit: 12, group: 'guild', name: '频道私信', needsApply: true,
        events: '用户私信机器人、私信被撤回',
    },
    {
        bit: 26, group: 'guild', name: '互动事件', needsApply: true,
        events: '按钮等互动组件的点击回调',
    },
    {
        bit: 27, group: 'guild', name: '消息审核', needsApply: true,
        events: '消息审核通过 / 不通过',
    },
    {
        bit: 28, group: 'guild', name: '论坛事件', needsApply: true,
        events: '论坛主题、帖子、评论的增删，仅私域机器人',
    },
    {
        bit: 29, group: 'guild', name: '音频动作', needsApply: true,
        events: '音频开始/结束、上麦/下麦',
    },
];
export const KNOWN_MASK = INTENTS.reduce((m, it) => m | (1 << it.bit), 0);
export function intentValueOf(bit) {
    return 1 << bit;
}
export function renderIntents() {
    const tick = `<span class="tick"><svg viewBox="0 0 12 12" fill="none" aria-hidden="true">
          <path d="M2 6.2 4.6 8.8 10 3.4" stroke="currentColor" stroke-width="1.8"
                stroke-linecap="round" stroke-linejoin="round"/></svg></span>`;
    for (const group of ['chat', 'guild']) {
        const box = $(group === 'chat' ? '#intentGroupChat' : '#intentGroupGuild');
        box.innerHTML = INTENTS.filter((it) => it.group === group)
            .map((it) => `
        <label class="intent-card" data-bit="${it.bit}">
          <input type="checkbox" data-bit="${it.bit}">
          <div class="card-top">
            ${tick}
            <span class="card-name">${it.name}</span>
          </div>
          <span class="card-desc">${it.events}</span>
          <div class="card-foot">
            ${it.needsApply ? '<span class="pill req">需申请</span>' : '<span class="pill free">默认可用</span>'}
            <span class="card-grp">${group === 'chat' ? '群聊' : '频道'}</span>
          </div>
        </label>`)
            .join('');
    }
    $$('#intentGroupChat input[type=checkbox], #intentGroupGuild input[type=checkbox]').forEach((cb) => {
        cb.addEventListener('change', () => {
            if ($('#intentsAdvanced').checked)
                return; // 高级模式下不联动
            updateIntentsValue();
        });
    });
}
/** 从数值反推勾选状态 */
export function setIntents(value) {
    const v = Number(value) || 0;
    state.intentsApplied = v;
    const unknown = v & ~KNOWN_MASK;
    $$('#intentGroupChat input[type=checkbox], #intentGroupGuild input[type=checkbox]').forEach((cb) => {
        const bit = Number(cb.dataset.bit);
        cb.checked = Boolean(v & (1 << bit));
    });
    // 含未知位（比如官方新加的事件），自动切到高级模式，避免静默丢配置
    const adv = unknown !== 0;
    $('#intentsAdvanced').checked = adv;
    const advRow = $('#intentsAdvRow');
    if (advRow)
        advRow.hidden = !adv;
    $('#intentsManual').value = v;
    $('#intentsValue').textContent = v;
    renderIntentSummary(v, adv);
    renderIntentsDirty();
}
/** 由勾选状态算出数值 */
export function updateIntentsValue() {
    let v = 0;
    $$('#intentGroupChat input[type=checkbox], #intentGroupGuild input[type=checkbox]').forEach((cb) => {
        if (cb.checked)
            v += 1 << Number(cb.dataset.bit);
    });
    $('#cfgForm').intents.value = v;
    $('#intentsValue').textContent = v;
    renderIntentSummary(v, false);
    /**
     * **不自动保存**：intents 是连接参数，改一次就要重连一次网关。
     * 自动保存会让「连勾五个」变成「重连五次」，机器人反复掉线。
     * 这里只标记未应用，由用户点「应用订阅」统一提交一次。
     */
    renderIntentsDirty();
}
/** 当前表单里的值是否还没应用 */
export function intentsDirty() {
    return Number($('#cfgForm').intents.value) !== state.intentsApplied;
}
export function renderIntentsDirty() {
    const dirty = intentsDirty();
    const btn = $('#intentsApply');
    if (btn)
        btn.disabled = !dirty;
    const st = $('#intentsStatus');
    if (!st)
        return;
    if (dirty) {
        st.textContent = '有改动未应用（会重连一次）';
        st.style.color = 'var(--warn-text)';
    }
    else if (st.textContent.startsWith('有改动')) {
        st.textContent = '';
        st.style.color = '';
    }
}
/**
 * 应用订阅（由「应用订阅」按钮触发）。
 *
 * 不做自动保存：intents 是**连接参数**，每次提交都会让网关重连，
 * 连着勾五个就要重连五次。改成先勾完、再点一次按钮只提交一次。
 */
export async function applyIntents() {
    const tip = $('#cfgMsgTop');
    const local = $('#intentsStatus');
    const btn = $('#intentsApply');
    const v = Number($('#cfgForm').intents.value) || 0;
    if (btn)
        btn.disabled = true;
    if (tip)
        tip.textContent = '正在应用事件订阅（会重连）…';
    if (local) {
        local.textContent = '正在应用…';
        local.style.color = 'var(--muted)';
    }
    try {
        await api('/api/config', {
            method: 'PUT',
            body: JSON.stringify({ intents: v }),
        });
        state.intentsApplied = v;
        if (tip) {
            tip.textContent = `已生效（intents=${v}），网关正在重连`;
            setTimeout(() => {
                if (tip.textContent.startsWith('已生效'))
                    tip.textContent = '';
            }, 4000);
        }
        if (local) {
            local.textContent = `已生效（${v}），网关重连中`;
            local.style.color = 'var(--ok)';
            setTimeout(() => {
                if (local.textContent.startsWith('已生效'))
                    local.textContent = '';
            }, 6000);
        }
    }
    catch (e) {
        if (tip)
            tip.textContent = '应用失败: ' + e.message;
        if (local) {
            local.textContent = '应用失败：' + e.message;
            local.style.color = 'var(--err)';
        }
        if (btn)
            btn.disabled = false;
    }
}
export function renderIntentSummary(v, advanced) {
    const desc = $('#intentsDesc');
    const warn = $('#intentsWarn');
    if (!v) {
        desc.textContent = '未订阅任何事件，机器人收不到任何消息';
        warn.textContent = '没有订阅事件时，连接会成功但永远不会有消息进来。';
        warn.style.display = '';
        return;
    }
    const picked = INTENTS.filter((it) => v & (1 << it.bit)).map((it) => it.name);
    const unknown = advanced ? v & ~KNOWN_MASK : 0;
    desc.textContent = picked.length ? picked.join(' + ') : '自定义组合';
    const needsApply = INTENTS.filter((it) => (v & (1 << it.bit)) && it.needsApply).map((it) => it.name);
    const stat = $('#intentsStat');
    if (stat) {
        stat.innerHTML = `已选 <b>${picked.length}</b> 项`
            + (needsApply.length ? ` · 其中 <b>${needsApply.length}</b> 项需申请` : '');
    }
    const msgs = [];
    if (needsApply.length) {
        msgs.push(`「${needsApply.join('、')}」需要先在开放平台申请权限，否则连接会被拒（关闭码 4014）。`);
    }
    if (unknown) {
        msgs.push(`另有未识别的位 ${unknown}，可能是官方新增事件，已按原样保留。`);
    }
    warn.textContent = msgs.join(' ');
    warn.style.display = msgs.length ? '' : 'none';
}
export function bindIntentsUI() {
    renderIntents();
    /**
     * 只用 data-intent-preset：外观页的配色块也叫 data-preset，
     * 早先这里用 `$$('[data-preset]')` 会把它们一起绑上——在外观页点个配色，
     * 就会走到 `map[undefined] ?? []` 把订阅清空并自动保存。
     */
    $$('#tab-config [data-intent-preset]').forEach((btn) => {
        btn.addEventListener('click', () => {
            const map = {
                chat: [25],
                guild: [0, 30, 1],
                all: INTENTS.map((it) => it.bit),
                none: [],
            };
            const bits = map[btn.dataset.intentPreset] ?? [];
            $('#intentsAdvanced').checked = false;
            const advRow = $('#intentsAdvRow');
            if (advRow)
                advRow.hidden = true;
            $$('#intentGroupChat input[type=checkbox], #intentGroupGuild input[type=checkbox]').forEach((cb) => {
                cb.checked = bits.includes(Number(cb.dataset.bit));
            });
            updateIntentsValue();
        });
    });
    $('#intentsAdvanced').addEventListener('change', (e) => {
        const on = e.target.checked;
        const advRow = $('#intentsAdvRow');
        if (advRow)
            advRow.hidden = !on;
        if (on) {
            // 进入高级模式时，用当前勾选结果作为起点
            let v = 0;
            $$('#intentGroupChat input[type=checkbox], #intentGroupGuild input[type=checkbox]').forEach((cb) => {
                if (cb.checked)
                    v += 1 << Number(cb.dataset.bit);
            });
            $('#intentsManual').value = v;
            $('#intentsValue').textContent = v;
        }
        else {
            // 退出高级模式：按数值回填勾选
            setIntents(Number($('#intentsManual').value) || 0);
        }
    });
    $('#intentsApply')?.addEventListener('click', applyIntents);
    $('#intentsManual').addEventListener('input', (e) => {
        const v = Number(e.target.value) || 0;
        $('#intentsValue').textContent = v;
        renderIntentSummary(v, true);
        // 高级模式手填也只是改配置，由「应用订阅」统一生效
        $('#cfgForm').intents.value = v;
        renderIntentsDirty();
    });
}
export async function loadConfig() {
    try {
        fillForm(await api('/api/config'));
    }
    catch (e) {
        $('#cfgMsgTop').textContent = '读取配置失败: ' + e.message;
    }
    refreshInstances();
}
/* ---------------- 实例锁 ---------------- */
/**
 * 拉实例表并渲染。
 *
 * 为什么要有这块 UI：以前 `listInstances()` 定义了但**全仓零引用**。用户看到
 * 「AppID xxx 已有实例在运行（PID 2816）」时，既不知道 2816 是谁、也不知道
 * 上哪查，唯一出路是自己去删 `data/instances.json`——而大多数人不知道有这个文件。
 */
export async function refreshInstances() {
    const body = $('#instancesBody');
    if (!body)
        return;
    let data;
    try {
        data = await api('/api/instances');
    }
    catch (e) {
        body.innerHTML = `<tr><td colspan="5" class="empty">读不到实例表：${escapeHtml(e.message)}</td></tr>`;
        return;
    }
    const list = Array.isArray(data?.instances) ? data.instances : [];
    if (!list.length) {
        body.innerHTML = '<tr><td colspan="5" class="empty">没有实例记录</td></tr>';
    }
    else {
        body.innerHTML = list
            .map((it) => {
            // 用内联色值：面板没有现成的状态类，硬造新 class 还得改 style.css
            const state = it.alive
                ? '<span style="color:var(--ok)">在跑</span>'
                : '<span style="color:var(--err)">已退出</span>';
            const self = it.self ? ' <span class="hint">本进程</span>' : '';
            const when = it.at ? new Date(it.at).toLocaleString('zh-CN') : '-';
            // 本进程那条是正在生效的互斥，清掉等于放开同进程双开
            const action = it.self
                ? '<span class="hint">—</span>'
                : `<button class="btn small" data-clear="${escapeHtml(it.appId)}">清理</button>`;
            return `<tr>
          <td class="mono">${escapeHtml(it.appId)}</td>
          <td class="mono">${it.pid || '-'}</td>
          <td>${state}${self}</td>
          <td>${escapeHtml(when)}</td>
          <td>${action}</td>
        </tr>`;
        })
            .join('');
    }
    const foot = $('#instancesFoot');
    if (foot) {
        foot.textContent = data?.file
            ? `记录文件：${data.file}${list.some((x) => !x.alive) ? '（「已退出」的记录可以直接清）' : ''}`
            : '';
    }
}
$('#btnRefreshInstances')?.addEventListener('click', () => refreshInstances());
// 清理按钮走事件委托：行是 innerHTML 拼的，逐行绑事件会在每次刷新后失效
document.addEventListener('click', async (e) => {
    const btn = e.target?.closest?.('[data-clear]');
    if (!btn)
        return;
    const appId = btn.dataset.clear;
    const ok = await confirmDialog({
        title: '清掉这条实例记录？',
        message: `AppID <b>${escapeHtml(appId)}</b> 的占用记录会被删除。<br><br>
      只有确认那个进程<b>已经不在跑了</b>才能清。如果它其实还活着，清掉之后两个进程会用同一个 AppID 连网关，互相踢下线。`,
        okText: '清掉',
        danger: true,
    });
    if (!ok)
        return;
    try {
        await api('/api/instances/clear', { method: 'POST', body: JSON.stringify({ appId }) });
        refreshInstances();
    }
    catch (err) {
        alert('清理失败：' + err.message);
    }
});
/* ---------------- 发图兼容：勾选即生效 ---------------- */
/**
 * 「保存配置」按钮在表单顶部/底部，离这块设置很远，勾完还得滚过去点一下才生效。
 * 这里跟 intents 那块不同：media 是纯配置、改了不影响连接，可以即改即存；
 * 后端 `/api/config` 是合并语义，其它配置项不会被这次请求碰。
 * 不需要防抖——勾一下就是一次，且不会像 intents 那样触发重连。
 */
$('#mediaPlaceholderSpace').addEventListener('change', async (e) => {
    const on = e.target.checked;
    const tip = $('#mediaSpaceMsg');
    if (tip)
        tip.textContent = '正在应用…';
    try {
        await api('/api/config', {
            method: 'PUT',
            body: JSON.stringify({ media: { placeholderSpace: on } }),
        });
        if (tip) {
            tip.textContent = on ? '已生效：发图会带空格' : '已生效：恢复干净图';
            setTimeout(() => {
                if (tip.textContent.startsWith('已生效'))
                    tip.textContent = '';
            }, 4000);
        }
    }
    catch (err) {
        // 没保存成功就把勾选退回去，别让用户以为已经开了
        e.target.checked = !on;
        if (tip)
            tip.textContent = '应用失败: ' + err.message;
    }
});
/* ---------------- 改动即生效（除连接凭证 / 事件订阅） ---------------- */
/**
 * 这部分设置**不需要保存按钮**：改完就落盘。
 *
 * 为什么不和凭证一起提交：
 *   · 凭证（AppID/Secret/baseUrl/连接方式）改一半就落盘会直接断线，
 *     必须让人确认一次；
 *   · 事件订阅是连接参数，每次提交都要重连，所以单独一个「应用订阅」。
 * 其余都是纯配置，即改即存最省事。
 *
 * 只用 `change` 事件（失焦 / 勾选才触发），不用 `input`：
 * 数字框边打字边存会把 "1520" 存成 "1"、"15"、"152"，端口也能被存坏。
 */
export function collectAutoPayload(f) {
    const lines = (v) => v.split(/[\n,]/).map((x) => x.trim()).filter(Boolean);
    return {
        logLevel: f.logLevel.value,
        whitelist: {
            enabled: f.whitelistEnabled.checked,
            groups: lines(f.whitelistGroups.value),
            users: lines(f.whitelistUsers.value),
        },
        rateLimit: {
            enabled: f.rateLimitEnabled.checked,
            perChatPerMinute: Number(f.perChatPerMinute.value) || 30,
        },
        dedupWindowSec: Number(f.dedupWindowSec.value) || 0,
        plugins: {
            ignoreOtherBotMention: f.ignoreOtherBotMention.checked,
            safeMode: $("#pluginSafeMode")?.checked === true,
            groupOnlyMentioned: f.groupOnlyMentioned.checked,
            commandRequiresMention: f.commandRequiresMention.checked,
            forwardSilentToProtocol: f.forwardSilentToProtocol.checked,
        },
        messageLog: {
            enabled: f.messageLogEnabled.checked,
            muteKinds: [
                f.muteGroup.checked ? 'group' : null,
                f.muteC2c.checked ? 'c2c' : null,
                f.muteGuild.checked ? 'guild' : null,
                f.muteDm.checked ? 'dm' : null,
            ].filter(Boolean),
        },
        webui: {
            host: f.webuiHost.value.trim() || '127.0.0.1',
            port: Number(f.webuiPort.value) || 15207,
            accessKey: f.webuiAccessKey.value.trim(),
            ...(f.webuiLoginPassword?.value.trim() ? { loginPassword: f.webuiLoginPassword.value.trim() } : {}),
        },
        groupManage: { invited: f.groupInvited.checked },
        media: { placeholderSpace: f.mediaPlaceholderSpace.checked },
        security: { trust: { enforce: f.trustEnforce.checked } },
    };
}
export function bindAutoSave() {
    const form = $('#cfgForm');
    if (!form)
        return;
    /**
     * 拦住「回车提交」：凭证区填到一半按回车就会把这半截 AppID 存下去，
     * 而保存凭证还会触发重连。其它字段都是即改即存，回车没有任何理由提交表单。
     */
    form.addEventListener('keydown', (e) => {
        if (e.key !== 'Enter')
            return;
        const t = e.target;
        if (t.tagName === 'INPUT' && t.type !== 'checkbox' && t.type !== 'radio')
            e.preventDefault();
    });
    const locked = (el) => Boolean(el.closest('[data-cfg="creds"]')) || Boolean(el.closest('.intents-block'));
    form.addEventListener('change', (e) => {
        const el = e.target;
        if (!el?.name || locked(el))
            return;
        if (state.autoSaveTimer)
            clearTimeout(state.autoSaveTimer);
        // 500ms 合并连点：勾一串开关只存一次
        state.autoSaveTimer = setTimeout(async () => {
            state.autoSaveTimer = null;
            try {
                await api('/api/config', { method: 'PUT', body: JSON.stringify(collectAutoPayload(form)) });
                toast('已生效', 'ok');
            }
            catch (err) {
                toast('保存失败：' + (err?.message || err), 'error');
            }
        }, 500);
    });
}
$('#cfgForm').addEventListener('submit', async (e) => {
    e.preventDefault();
    if (await saveCfgForm()) {
        const msg = $('#cfgMsgTop');
        setTimeout(() => { if (msg)
            msg.textContent = ''; }, 4000);
    }
});
/**
 * 保存配置页表单。手动点「保存凭证」和扫码拿到新凭证后都走这里，
 * 保证「填进输入框」和「真正落盘」是同一条路径，不出现两套逻辑分叉。
 *
 * fromQr=true 时凭据刚刚失效（旧 AppSecret 已被扫码重置），消息要交给
 * tryOnlineAfterQr() 收尾，所以这里不设「4 秒后清空」。
 */
export async function saveCfgForm({ fromQr = false } = {}) {
    const f = $('#cfgForm');
    if (!f)
        return false;
    const lines = (v) => v.split(/[\n,]/).map((s) => s.trim()).filter(Boolean);
    const payload = {
        appId: f.appId.value.trim(),
        appSecret: f.appSecret.value.trim(),
        baseUrl: f.baseUrl.value.trim(),
        commandPrefix: f.commandPrefix.value.trim() || '/',
        connection: { mode: f.connectionMode.value === 'webhook' ? 'webhook' : 'websocket' },
        /**
         * 事件订阅有独立的「应用订阅」按钮，这里不能拿表单值去提交——
         * 否则「只改凭证」也会把待应用的订阅一起生效并重连。
         */
        intents: state.intentsApplied ?? Number(f.intents.value),
        logLevel: f.logLevel.value,
        whitelist: {
            enabled: f.whitelistEnabled.checked,
            groups: lines(f.whitelistGroups.value),
            users: lines(f.whitelistUsers.value),
        },
        rateLimit: {
            enabled: f.rateLimitEnabled.checked,
            perChatPerMinute: Number(f.perChatPerMinute.value) || 30,
        },
        dedupWindowSec: Number(f.dedupWindowSec.value) || 0,
        plugins: {
            ignoreOtherBotMention: f.ignoreOtherBotMention.checked,
            safeMode: $("#pluginSafeMode")?.checked === true,
            groupOnlyMentioned: f.groupOnlyMentioned.checked,
            commandRequiresMention: f.commandRequiresMention.checked,
            forwardSilentToProtocol: f.forwardSilentToProtocol.checked,
        },
        messageLog: {
            enabled: f.messageLogEnabled.checked,
            muteKinds: [
                f.muteGroup.checked ? 'group' : null,
                f.muteC2c.checked ? 'c2c' : null,
                f.muteGuild.checked ? 'guild' : null,
                f.muteDm.checked ? 'dm' : null,
            ].filter(Boolean),
        },
        webui: {
            host: f.webuiHost.value.trim() || '127.0.0.1',
            port: Number(f.webuiPort.value) || 15207,
            accessKey: f.webuiAccessKey.value.trim(),
            ...(f.webuiLoginPassword?.value.trim() ? { loginPassword: f.webuiLoginPassword.value.trim() } : {}),
        },
        groupManage: {
            invited: f.groupInvited.checked,
        },
        // 发图兼容：和 groupManage 一样是每台机器人一份，勾选后立即生效
        media: {
            placeholderSpace: f.mediaPlaceholderSpace.checked,
        },
        // 全局设置（config/bot.json），和 webui 一样不写进机器人配置
        security: {
            trust: { enforce: f.trustEnforce.checked },
        },
    };
    const btn = f.querySelector('button[type=submit]');
    if (btn)
        btn.disabled = true;
    $('#cfgMsgTop').textContent = '保存中…';
    try {
        const r = await api('/api/config', { method: 'PUT', body: JSON.stringify(payload) });
        // 后端在填完 AppID / AppSecret 后会把占位名换成官方昵称，这里同步显示
        const renamed = r?.name && r.name !== botById(state.CURRENT_BOT)?.name;
        // 换连接方式要重启才生效，后端会带 restartRequired + message，原样转达
        $('#cfgMsgTop').textContent = fromQr
            ? '新凭证已保存，正在尝试上线…'
            : r?.message
                ? r.message
                : (renamed ? `已保存，机器人昵称同步为「${r.name}」` : '已保存') +
                    (payload.appId ? '' : '（AppID 为空）');
        f.appSecret.value = '';
        /**
         * 这份表单**包含 intents**，所以保存成功后要把「已应用值」跟上，
         * 否则事件订阅那边会一直挂着「有改动未应用」。
         * 订阅区自己的「应用订阅」按钮仍然保留——只改订阅时才用它。
         */
        state.intentsApplied = Number(payload.intents) || 0;
        renderIntentsDirty();
        // 提示到此为止：凭证已落盘，再挂着「点保存设置」就是误导
        resetQr();
        clearCfgDirty();
        await loadBots();
        await pollStatus();
        return true;
    }
    catch (err) {
        $('#cfgMsgTop').textContent = '保存失败: ' + err.message;
        return false;
    }
    finally {
        if (btn)
            btn.disabled = false;
    }
}
/**
 * 扫码换凭证后尝试上线。
 *
 * 旧密钥在拿到新凭证那一刻就作废了，网关可能还挂着用旧票据建立的连接，
 * 所以先下线清掉旧连接和实例锁，再用新凭证上线（offline 在已离线时是空操作）。
 * 上线失败不吞：后端给的 error 写回凭证区消息，状态区也会同步刷新。
 */
export async function tryOnlineAfterQr() {
    const msg = $('#cfgMsgTop');
    const ok = await bringBotOnline();
    if (msg) {
        msg.textContent = ok
            ? '凭证已保存，机器人已上线'
            : '凭证已保存，但上线失败（详见状态区）';
        const text = msg.textContent;
        setTimeout(() => { if (msg.textContent === text)
            msg.textContent = ''; }, 6000);
    }
    return ok;
}
/**
 * 让当前（或第一只）机器人重新上线：先下线清掉旧票据连接和实例锁，再上线。
 * 配置页扫码、首次引导都走这里——上线结果由调用方决定怎么显示。
 * 返回 true/false，不吞错误（细节在状态区 / 机器人 error 字段里）。
 */
export async function bringBotOnline() {
    const botId = state.CURRENT_BOT || state.BOTS[0]?.id;
    if (!botId)
        return false;
    const id = encodeURIComponent(botId);
    try {
        await api(`/api/bots/${id}/offline`, { method: 'POST', body: '{}' });
    }
    catch { /* 本来就离线，忽略 */ }
    try {
        const r = await api(`/api/bots/${id}/online`, { method: 'POST', body: '{}' });
        if (r?.state === 'error' || r?.online === false) {
            throw new Error(r?.error || '连接失败');
        }
        await pollStatus();
        await loadBots();
        return true;
    }
    catch (e) {
        await pollStatus();
        await loadBots();
        return false;
    }
}
/* ---------------- 首次布局导览（2026-12-02 补） ---------------- */
/**
 * 三步走完：机器人 → 插件 → 配置。
 *
 * 为什么要有它：现在的首次引导只教「去哪拿 AppID/Secret」，配完之后新用户
 * 找不到「插件」「全局设置」在哪，只能翻文档——这是持续的新手流失点。
 *
 * 锚点只用**稳定属性**（id 与 data-tab）：class 会随改版变动，
 * 按层级 .a > .b 找更容易在下次重构时静默失效。
 */
export const TOUR_STEPS = [
    {
        sel: '#botTrigger',
        title: '这里是机器人',
        text: '一台机器人一份配置。以后要再养一只，也从这里新建。',
    },
    {
        sel: '.tab-item[data-tab="plugins"]',
        title: '功能都在「插件管理」里',
        text: '装插件、看它占用了哪些指令和工具、改它的设置，都在这页。',
    },
    {
        sel: '.tab-item[data-tab="config"]',
        title: '全局设置在这',
        text: '端口、代理、账号权限这些「跟机器人本身有关」的，在「配置」页。',
    },
];
export const TOUR_FLAG = 'roost_tour_done';
/** 定位到元素后画一个高亮框 + 说明卡 */
export function drawTourStep(step, index, total, onNext, onDone) {
    const target = document.querySelector(step.sel);
    /** 锚点不在（面板改版 / 这页没渲染）就跳过这一步，别把导览卡死 */
    if (!target) {
        onNext();
        return;
    }
    target.scrollIntoView({ block: 'center', behavior: 'smooth' });
    const rect = target.getBoundingClientRect();
    const pad = 6;
    const box = document.createElement('div');
    box.className = 'tour-hole';
    Object.assign(box.style, {
        top: rect.top - pad + 'px',
        left: rect.left - pad + 'px',
        width: rect.width + pad * 2 + 'px',
        height: rect.height + pad * 2 + 'px',
    });
    const card = document.createElement('div');
    card.className = 'tour-card';
    /** 目标在下半屏就放上面，免得卡片被裁掉 */
    const below = rect.bottom + 16;
    const placeAbove = below + 150 > window.innerHeight;
    Object.assign(card.style, {
        top: (placeAbove ? Math.max(12, rect.top - 150) : below) + 'px',
        left: Math.max(12, Math.min(rect.left, window.innerWidth - 320)) + 'px',
    });
    card.innerHTML = '<div class="tour-step">' + (index + 1) + ' / ' + total + '</div>'
        + '<div class="tour-title"></div>'
        + '<div class="tour-text"></div>'
        + '<div class="tour-actions">'
        + '  <button type="button" class="btn small" data-tour="skip">不再提示</button>'
        + '  <button type="button" class="btn small primary" data-tour="next">'
        + (index + 1 === total ? '知道了' : '下一步') + '</button>'
        + '</div>';
    /** 文案走 textContent：内容是常量，但别养成拼 HTML 的习惯 */
    card.querySelector('.tour-title').textContent = step.title;
    card.querySelector('.tour-text').textContent = step.text;
    const teardown = () => { box.remove(); card.remove(); };
    card.querySelector('[data-tour="skip"]').addEventListener('click', () => { teardown(); onDone(true); });
    card.querySelector('[data-tour="next"]').addEventListener('click', () => {
        teardown();
        if (index + 1 === total)
            onDone(false);
        else
            onNext();
    });
    document.body.appendChild(box);
    document.body.appendChild(card);
}
/** 走一遍导览。已看过 / 点过「不再提示」就不再出现 */
export function maybeStartTour() {
    try {
        if (localStorage.getItem(TOUR_FLAG) === '1')
            return;
        let i = 0;
        const done = () => localStorage.setItem(TOUR_FLAG, '1');
        const step = () => {
            if (i >= TOUR_STEPS.length)
                return done();
            drawTourStep(TOUR_STEPS[i], i, TOUR_STEPS.length, () => { i += 1; step(); }, done);
        };
        /** 等一帧，让凭证弹层先关掉，否则定位算在弹层后面 */
        setTimeout(step, 120);
    }
    catch (e) {
        /** 导览只是锦上添花，任何异常都不该影响面板启动 */
        console.warn('[tour] 起不来：', e && e.message ? e.message : e);
    }
}
/**
 * 首次引导：只提交 AppID / AppSecret（后端是增量保存，其它字段不动），
 * 然后上线。二维码扫完后也走这里，和手填共用同一条落盘路径。
 */
export async function saveSetupCredentials(appId, appSecret, tipEl) {
    if (!appId || !appSecret) {
        if (tipEl)
            tipEl.textContent = 'AppID 和 AppSecret 都要填';
        return false;
    }
    try {
        const r = await api('/api/config', {
            method: 'PUT',
            body: JSON.stringify({ appId, appSecret }),
        });
        if (r?.name && botById(state.CURRENT_BOT)) {
            // 昵称可能从占位名换成了官方名，刷新一下列表
            await loadBots();
        }
        const ok = await bringBotOnline();
        if (!ok && tipEl) {
            // 具体到「配置 → 连接凭证」，并给一个能直接跳过去的按钮——
            // 只说「稍后可在配置页重试」，用户还得自己找是哪个区块。
            tipEl.hidden = false;
            tipEl.textContent = '凭证已保存，但上线失败。去「配置 → 连接凭证」看原因';
            const go = document.createElement('button');
            go.type = 'button';
            go.className = 'btn small';
            go.style.marginLeft = '8px';
            go.textContent = '去配置';
            go.addEventListener('click', () => {
                hideSetup();
                activateTab('config');
                document.querySelector('#cfgForm .box[data-cfg="creds"]')?.scrollIntoView({ block: 'center' });
            });
            tipEl.append(go);
        }
        /** 配好凭证是新用户唯一的空窗期：这时候教布局，比让他自己翻文档强 */
        if (ok)
            maybeStartTour();
        return ok;
    }
    catch (e) {
        if (tipEl) {
            tipEl.hidden = false;
            tipEl.textContent = '保存失败：' + errText(e);
        }
        return false;
    }
}
/* ---------------- 首次启动引导 ---------------- */
/**
 * 引导是否该出现：只要当前机器人（或第一只）还没有 AppID，每次打开面板都弹。
 * 之前用 localStorage 记「跳过」标记，点过「稍后再说」就再也不弹——
 * 但引导的前提本就是「没填凭证」，跳过标记会让它和需求脱节：
 * 用户没配好就再也进不来引导。所以这里只看 AppID，不记任何标记。
 */
export function setupNeeded() {
    const bot = botById(state.CURRENT_BOT) || state.BOTS[0];
    // 全新安装：main 机器人配置在，但没有 AppID → 需要引导
    return Boolean(bot) && !bot.appId;
}
export function showSetup() {
    const mask = $('#setupMask');
    if (!mask)
        return;
    mask.hidden = false;
    /*
     * 滚轮落在遮罩（弹层以外的半透明区域）时，浏览器会去滚后面的面板。
     * 锁住 body 从根上掐断这种穿透；滚动条消失会让页面变宽，补一段 padding
     * 免得弹层位置跟着跳。原值在 hideSetup() 里还原。
     */
    if (state.setupBodyOverflow === null) {
        state.setupBodyOverflow = document.body.style.overflow;
        state.setupBodyPadRight = document.body.style.paddingRight;
        const gap = window.innerWidth - document.documentElement.clientWidth;
        if (gap > 0)
            document.body.style.paddingRight = `${gap}px`;
        document.body.style.overflow = 'hidden';
    }
    // 已有凭证的提示语按是否有 bot 调整
    const lead = $('#setupLead');
    if (lead) {
        lead.textContent = '还没有连接凭证。扫码最省事（手机 QQ 扫一下就有 AppID / AppSecret），'
            + '也可以手动填。配置好会自动保存并尝试上线。';
    }
}
export function hideSetup() {
    resetQr();
    const mask = $('#setupMask');
    if (mask)
        mask.hidden = true;
    if (state.setupBodyOverflow !== null) {
        document.body.style.overflow = state.setupBodyOverflow;
        document.body.style.paddingRight = state.setupBodyPadRight;
        state.setupBodyOverflow = null;
        state.setupBodyPadRight = null;
    }
}
export function skipSetup() {
    // 只是关掉弹层，不记跳过标记：没填 AppID 下次打开还会弹
    hideSetup();
    // 但也不能让用户以为「跳过 = 完事了」，留一条常驻提示在顶栏下面
    renderSetupHint();
}
/**
 * 顶栏下方的常驻提示：还没配凭证时挂着，配好后自动消失。
 *
 * 判据直接用 setupNeeded()，不另存 localStorage——弹层本来就该每次打开都弹
 * （没配就没法用），这条提示只是「关掉弹层之后还看得见」的兜底。
 */
export function renderSetupHint() {
    const old = $('#setupHint');
    if (!setupNeeded()) {
        old?.remove();
        return;
    }
    if (old)
        return;
    const bar = document.createElement('div');
    bar.id = 'setupHint';
    bar.className = 'setup-hint';
    const text = document.createElement('span');
    text.textContent = '还没配置凭证，机器人无法上线';
    const go = document.createElement('button');
    go.type = 'button';
    go.className = 'btn small';
    go.textContent = '去配置';
    go.addEventListener('click', () => showSetup());
    bar.append(text, go);
    document.querySelector('.topbar')?.insertAdjacentElement('afterend', bar);
}
export function markSetupDone(message) {
    // 配置已落盘，appId 会随 loadBots() 更新，setupNeeded() 自然不再成立
    const lead = $('#setupLead');
    if (lead)
        lead.textContent = '✓ ' + message;
    const err = $('#setupErr');
    if (err)
        err.hidden = true;
    // 成功后清掉输入框里的密钥，别留在 DOM 里
    const secret = $('#setupSecret');
    if (secret)
        secret.value = '';
    /*
     * 以前这里 setTimeout(hideSetup, 1200) 自动关弹层——用户还没看清
     * 「已上线」就被弹走，也没机会用第 2 步设公网访问。现在停在成功态，
     * 由用户自己点「完成，进入面板」才关。
     */
    const done = $('#setupDone');
    if (done)
        done.focus();
}
export function bindSetup() {
    // 手填保存
    $('#setupCredSave')?.addEventListener('click', async () => {
        const appId = $('#setupAppId')?.value.trim();
        const secret = $('#setupSecret')?.value.trim();
        const err = $('#setupErr');
        if (!appId || !secret) {
            if (err) {
                err.textContent = '请先填 AppID 和 AppSecret';
                err.hidden = false;
            }
            return;
        }
        const btn = $('#setupCredSave');
        if (btn) {
            btn.disabled = true;
            btn.dataset.label = btn.textContent;
            btn.textContent = '保存中…';
        }
        // 校验要等网关回话，一两秒里界面什么都不动，用户会以为没点上
        if (err) {
            err.hidden = false;
            err.textContent = '正在校验凭证…';
        }
        const ok = await saveSetupCredentials(appId, secret, err);
        if (btn) {
            btn.disabled = false;
            if (btn.dataset.label)
                btn.textContent = btn.dataset.label;
        }
        if (ok)
            markSetupDone('凭证已保存，机器人已上线。可以进入面板了。');
    });
    // 扫码
    $('#setupQrStart')?.addEventListener('click', () => startQr('setup'));
    // 公网选项显隐
    $('#setupPublic')?.addEventListener('change', (e) => {
        const fields = $('#setupPublicFields');
        if (fields)
            fields.hidden = !e.target.checked;
    });
    // 保存访问方式（webui 全局配置，增量提交；重启才生效）
    $('#setupNetSave')?.addEventListener('click', async () => {
        const key = $('#setupAccessKey')?.value.trim() || '';
        const loginPass = $('#setupLoginPassword')?.value.trim() || '';
        const host = $('#setupHost')?.value.trim() || '0.0.0.0';
        const port = Number($('#setupPort')?.value) || 15207;
        const err = $('#setupErr');
        if (!key || !loginPass) {
            if (err) {
                err.textContent = '对外服务要设两把钥匙：登录密码（给人用）和机器密钥（给脚本用），缺一不可';
                err.hidden = false;
            }
            return;
        }
        const btn = $('#setupNetSave');
        if (btn)
            btn.disabled = true;
        if (err)
            err.hidden = true;
        try {
            await api('/api/config', {
                method: 'PUT',
                body: JSON.stringify({ webui: { host, port, accessKey: key, loginPassword: loginPass } }),
            });
            if (err) {
                err.textContent = '已保存。重启框架后生效：用局域网 / 公网地址打开面板，在登录页输入登录密码。';
                err.hidden = false;
                err.classList.add('setup-ok');
            }
            const access = $('#setupAccessKey');
            if (access)
                access.value = '';
            const passInput = $('#setupLoginPassword');
            if (passInput)
                passInput.value = '';
        }
        catch (e) {
            if (err) {
                err.textContent = '保存失败：' + errText(e);
                err.hidden = false;
            }
        }
        finally {
            if (btn)
                btn.disabled = false;
        }
    });
    $('#setupSkip')?.addEventListener('click', skipSetup);
    $('#setupDone')?.addEventListener('click', skipSetup);
}
// 除连接凭证 / 事件订阅外的设置：改动即存
bindAutoSave();
bindSetup();
/* ---------------- 通知：SMTP 邮箱配置 ---------------- */
/**
 * 字段与 BetterGI「设置 → 通知」的邮件部分一致。
 * 密码和 AppSecret 一个待遇：不回显、只回 passSet、留空表示不修改、提交后立刻清空。
 */
export async function loadNotify() {
    try {
        const c = await api('/api/notify');
        const f = $('#notifyForm');
        f.enabled.checked = Boolean(c.enabled);
        f.host.value = c.host || '';
        f.port.value = c.port ?? 587;
        f.user.value = c.user || '';
        f.pass.value = '';
        f.pass.placeholder = c.passSet ? '已设置，留空则不修改' : '授权码 / 密码';
        f.from.value = c.from || '';
        f.fromName.value = c.fromName || '';
        f.ownerEmail.value = c.ownerEmail || '';
        const now = $('#notifySecurityNow');
        if (now) {
            now.textContent = c.host
                ? ` 当前判定：${c.resolvedSecurity}。`
                : ' 填好服务器和端口后这里会显示实际采用的加密方式。';
        }
    }
    catch (e) {
        $('#notifyMsg').textContent = '读取配置失败: ' + e.message;
    }
}
/** 通知表单 → 保存载荷。测试邮件也走这一份，避免两处各写一遍字段 */
export function notifyPayload(f) {
    return {
        enabled: f.enabled.checked,
        host: f.host.value.trim(),
        port: Number(f.port.value) || 587,
        user: f.user.value.trim(),
        pass: f.pass.value.trim(), // 空 = 保持原值
        from: f.from.value.trim(),
        fromName: f.fromName.value.trim(),
        ownerEmail: f.ownerEmail.value.trim(),
    };
}
/** 保存通知配置。返回是否成功——测试邮件要先确认这一步过了再发 */
export async function saveNotifyForm({ silent = false } = {}) {
    const f = $('#notifyForm');
    if (!f)
        return false;
    const btn = f.querySelector('button[type=submit]');
    if (btn)
        btn.disabled = true;
    if (!silent)
        $('#notifyMsg').textContent = '保存中…';
    try {
        await api('/api/notify', { method: 'PUT', body: JSON.stringify(notifyPayload(f)) });
        if (!silent) {
            $('#notifyMsg').textContent = '已保存，立即生效（不用重启）';
            setTimeout(() => ($('#notifyMsg').textContent = ''), 4000);
        }
        await loadNotify();
        return true;
    }
    catch (err) {
        $('#notifyMsg').textContent = '保存失败: ' + err.message;
        return false;
    }
    finally {
        if (btn)
            btn.disabled = false;
    }
}
$('#notifyForm').addEventListener('submit', (e) => {
    e.preventDefault();
    saveNotifyForm();
});
$('#btnNotifyTest').addEventListener('click', async (e) => {
    const btn = e.currentTarget;
    btn.disabled = true;
    /**
     * 先存再发。以前直接调 `/api/notify/test`，用的是**已保存**的配置：
     * 用户刚把服务器和授权码填进表单、点了「发送」，信发不出去还找不到原因——
     * 填的东西根本没落盘。现在把这一步显式做掉，测试发的就是眼前这份配置。
     */
    $('#notifyTestMsg').textContent = '正在保存配置…';
    const saved = await saveNotifyForm({ silent: true });
    if (!saved) {
        $('#notifyTestMsg').textContent = '配置没保存成功，先修上面的错误再测试';
        btn.disabled = false;
        return;
    }
    $('#notifyTestMsg').textContent = '正在发送…';
    try {
        const r = await api('/api/notify/test', { method: 'POST', body: '{}' });
        $('#notifyTestMsg').textContent = r?.message || '已发送，请查收主人邮箱';
    }
    catch (err) {
        $('#notifyTestMsg').textContent = '发送失败：' + err.message;
    }
    finally {
        btn.disabled = false;
    }
});
