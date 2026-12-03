/* QQ 机器人控制台前端：原生 JS，无框架、无构建 */

const $ = (s) => document.querySelector(s);
const $$ = (s) => [...document.querySelectorAll(s)];

// 面板访问密钥不再由前端保存：服务端在首跳用 ?key= 换成 HttpOnly Cookie，
// 之后的请求浏览器自动带上。以前存 localStorage，等于任何一处 XSS 都能直接
// 读走面板全权（拿到 key 就能装插件 = 执行任意代码）。
// 顺手清掉旧版本残留的那份，否则它会一直躺在浏览器里。
try { localStorage.removeItem('qqbot_key'); } catch {}

// 当前正在看的机器人。所有 /api 请求都会带上 ?bot=<id>
let CURRENT_BOT = localStorage.getItem('qqbot_bot') || '';

// 上下线请求进行中：按钮置灰，避免连点重复连网关
let CONN_BUSY = false;

async function api(path, opts = {}) {
  let url = path;
  if (CURRENT_BOT && !/[?&]bot=/.test(url)) {
    url += (url.includes('?') ? '&' : '?') + 'bot=' + encodeURIComponent(CURRENT_BOT);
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
  for (let attempt = 0; ; attempt += 1) {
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
    } catch (e) {
      clearTimeout(timer);
      /** 调用方自己传了 signal 就别替它重试 */
      if (opts.signal) throw e;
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
  try { data = text ? JSON.parse(text) : null; } catch { data = { raw: text }; }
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
    try { sessionStorage.setItem('roostLoginNotice', msg); } catch { /* 隐私模式下忽略 */ }
    location.reload();
    return data;
  }
  return data;
}

/** 错误 + 下一步，统一成一行给人看 */
function errText(e) {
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
function toast(message, kind = 'info') {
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
function confirmDialog({ title = '确认', message = '', okText = '确定', danger = false } = {}) {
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
      if (e.target === mask) done(false);
    };
    const onKey = (e) => {
      if (e.key === 'Escape') return done(false);
      /**
       * 默认焦点在「取消」上（删除类操作的安全默认）。
       * 以前 Enter 无条件走 done(true)：焦点明明在取消，回车却执行了删除。
       * 只有焦点真的在确认按钮上才认 Enter。
       */
      if (e.key === 'Enter') done(document.activeElement === btnOk);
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
function askDialog({ title = '确认', message = '', actions = [] } = {}) {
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
      if (e.target === dlg) dlg.close('cancel');
    });
    dlg.showModal();
    // 焦点给最后一个按钮（通常是「留在此页」），回车不会误执行破坏性操作
    bar.lastElementChild?.focus();
  });
}

/* ---------------- 机器人切换器 ---------------- */

let BOTS = [];

function botById(id) {
  return BOTS.find((b) => b.id === id) ?? null;
}

function updateBotTrigger() {
  const cur = botById(CURRENT_BOT) ?? BOTS[0] ?? null;
  $('#botNameLabel').textContent = cur ? cur.name : '无机器人';
  /**
   * 顶栏不再画状态点（见 index.html 里的说明）：那里只回答「我在管哪只鸟」。
   * 在线状态照旧在「运行」页和下拉列表里看，数据一点没少，只是不再用颜色当唯一信号。
   */
  const trigger = $('#botTrigger');
  if (trigger) {
    trigger.title = cur ? `${cur.name}${cur.online ? ' · 在线' : ' · 离线'}` : '还没有机器人';
  }
}

function renderBotMenu(keyword = '') {
  const kw = keyword.trim().toLowerCase();
  const items = BOTS.filter(
    (b) => !kw || b.id.toLowerCase().includes(kw) || b.name.toLowerCase().includes(kw),
  );

  $('#botList').innerHTML = items
    .map((b) => {
      const active = b.id === (CURRENT_BOT || BOTS[0]?.id);
      const stateText = b.online ? '在线' : b.state === 'error' ? '连接失败' : '离线';
      return `
        <div class="bot-item${active ? ' active' : ''}" data-id="${b.id}" role="option">
          <span class="bot-dot ${b.online ? 'on' : 'off'}"></span>
          <span class="bot-item-main">
            <b>${escapeHtml(b.name)}</b>
            <i>${b.id} · ${stateText} · ${b.plugins} 个插件</i>
          </span>
          <button class="bot-del" data-del="${b.id}" title="删除">
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round">
              <path d="M4 7h16M9 7V5h6v2M6 7l1 13h10l1-13"/>
            </svg>
          </button>
        </div>`;
    })
    .join('');

  /**
   * 空态文案分两种：搜出来的空和真的没有。以前一律「没有匹配的机器人」，
   * 第一次打开面板、一只鸟都没有时也这么说，等于让人去搜一个不存在的东西。
   */
  const emptyEl = $('#botEmpty');
  if (emptyEl) {
    emptyEl.hidden = items.length > 0;
    emptyEl.textContent = kw
      ? `没有匹配「${kw}」的机器人`
      : '还没有机器人。点下面「新建机器人」，填 AppID 就能开始。';
  }
  // 项目多时才显示搜索框，少的时候别占地方
  $('#botSearch').hidden = BOTS.length <= 3;

  $$('.bot-item').forEach((el) => {
    el.addEventListener('click', (e) => {
      if (e.target.closest('.bot-del')) return;
      selectBot(el.dataset.id);
    });
  });
  $$('.bot-del').forEach((el) => {
    el.addEventListener('click', (e) => {
      e.stopPropagation();
      deleteBot(el.dataset.del);
    });
  });
}

/**
 * 把单个机器人的最新状态同步到列表和「已打开」的下拉菜单。
 *
 * 不整体重渲染菜单——那会让搜索框丢焦点、正在点的人被闪一下。
 * 只改状态点和那一行文字。菜单没开就只更新数据，下次打开自然是新的。
 */
function syncBotListState(botId, { online, state }) {
  if (!botId) return;
  const b = BOTS.find((x) => x.id === botId);
  if (b) {
    b.online = online;
    b.state = state;
  }

  const menu = $('#botMenu');
  if (!menu || menu.hidden) return;
  const el = menu.querySelector(`.bot-item[data-id="${CSS.escape(botId)}"]`);
  if (!el) return;

  const dot = el.querySelector('.bot-dot');
  if (dot) dot.className = `bot-dot ${online ? 'on' : 'off'}`;

  const sub = el.querySelector('i');
  if (sub && b) {
    const stateText = online ? '在线' : state === 'error' ? '连接失败' : '离线';
    sub.textContent = `${b.id} · ${stateText} · ${b.plugins} 个插件`;
  }
}

async function loadBots() {
  try {
    const d = await api('/api/bots');
    BOTS = d.bots ?? [];
    if (!CURRENT_BOT || !botById(CURRENT_BOT)) {
      CURRENT_BOT = d.current ?? BOTS[0]?.id ?? '';
      if (CURRENT_BOT) localStorage.setItem('qqbot_bot', CURRENT_BOT);
    }
    updateBotTrigger();
    renderBotMenu($('#botSearch')?.value ?? '');
    renderSetupHint(); // 配好凭证后把「未配置」提示条撤掉
  } catch (e) {
    // 不能只改顶栏那三个字：下拉里一片「-」用户根本不知道发生了什么
    $('#botNameLabel').textContent = '加载失败';
    const list = $('#botList');
    if (list) {
      list.textContent = '';
      const box = document.createElement('div');
      box.className = 'empty';
      const msg = document.createElement('div');
      msg.textContent = '读不到机器人列表：' + errText(e);
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'btn small';
      btn.style.marginTop = '8px';
      btn.textContent = '重试';
      btn.addEventListener('click', () => loadBots());
      box.append(msg, btn);
      list.append(box);
    }
  }
}

/**
 * 打开机器人下拉。
 *
 * **每次打开都重新拉一次状态**：BOTS 是初始化时拉的快照，
 * 那时候机器人可能还没上线（启动要 1~2 秒）。不重拉的话，
 * 用户会看到「离线」，得手动点刷新才对——这就是之前那个 bug。
 *
 * 先用现有数据立刻渲染（菜单要马上出来，不能等网络），
 * 拉到新数据后 loadBots 内部会再渲染一次。
 */
async function openBotMenu() {
  $('#botMenu').hidden = false;
  $('#botTrigger').setAttribute('aria-expanded', 'true');
  renderBotMenu($('#botSearch')?.value ?? '');
  await loadBots();
  if (!$('#botSearch').hidden) $('#botSearch').focus();
}

function closeBotMenu() {
  $('#botMenu').hidden = true;
  $('#botTrigger').setAttribute('aria-expanded', 'false');
}

async function selectBot(id) {
  if (!id) return;
  CURRENT_BOT = id;
  localStorage.setItem('qqbot_bot', id);
  closeBotMenu();
  // 扫出来的是「当前这只鸟」的新凭证：换了机器人就不能再往新表单里灌
  if (qrSlot === 'cfg') resetQr();
  updateBotTrigger();
  // SSE 在连接建立时就绑死了机器人，切换后必须重建，否则状态还是旧的
  connectStream();
  /**
   * 日志缓冲跟着机器人走：不在这里清，切过去看到的是上一只鸟的记录，
   * 而且是混在一起的——排障时最容易把人带偏。initLogs 会重新拉当前这只的。
   */
  logBuf = [];
  if (logView) logView.innerHTML = '';
  /** 群名同理：不同机器人所在的群不一样，串了会显示成别人的群名 */
  GROUP_NAMES.clear();
  // 所有页签的数据都跟机器人走，重拉一遍
  await pollStatus();
  // 插件注册的页面也跟着机器人走：不同机器人启用的插件不一样
  await loadPluginPages();
  const tab = location.hash.slice(1) || 'overview';
  if (tab === 'config') loadConfig();
  if (tab === 'plugins') loadPlugins();
  if (tab === 'events') loadEvents();
  if (tab === 'ledger') loadLedger();
  if (tab === 'reach') loadReach();
  if (tab === 'onebot') loadOnebot();
  if (tab === 'delivery') loadDelivery();
  if (tab === 'groups') loadGroups();
  if (tab === 'roles') { loadRoles(); loadRoster(); loadPeople(); }
  if (tab === 'media') loadMedia();
  if (tab === 'stats') loadStats();
  // 体检是按机器人做的，切了要重查
  loadDoctor();
  // 停在插件页面上切机器人：这一页在新机器人下可能不存在，退回到概览
  if (tab.startsWith('page:')) {
    activateTab(tabButton(tab) ? tab : 'overview');
  }
  await loadBots();
}

async function deleteBot(id) {
  const b = botById(id);
  if (!b) return;
  closeBotMenu();
  const ok = await confirmDialog({
    title: `删除机器人「${b.name}」`,
    message:
      `将删除 <b>${id}</b> 的配置、权限、群档案、插件存档和日志。\n\n` +
      '<b>这个操作不可撤销。</b>插件代码不会被删，只删这个机器人的数据。',
    okText: '确认删除',
    danger: true,
  });
  if (!ok) return;

  try {
    await api('/api/bots/delete', { method: 'POST', body: JSON.stringify({ id, purge: true }) });
  } catch (e) {
    await confirmDialog({ title: '删除失败', message: e.message, okText: '知道了' });
    return;
  }
  if (CURRENT_BOT === id) {
    CURRENT_BOT = '';
    localStorage.removeItem('qqbot_bot');
  }
  await loadBots();
  if (CURRENT_BOT) await selectBot(CURRENT_BOT);
}

/* ---------------- 扫码（新建机器人 / 更新凭证） ---------------- */

/**
 * 官方有「绑定」接口，手机 QQ 扫一下就能拿到 AppID / AppSecret，
 * 不用去 q.qq.com 手动建机器人、再手动复制两个值。
 *
 * 二维码内容是官方给的一个 URL，我们本地画成二维码（web/vendor/qrcode.js）。
 * 密钥（bindKey）留在服务端，前端只拿到 taskId。
 *
 * 三个入口共用这套逻辑，区别只在「扫完之后把值填哪」：
 *   · `new`   —— 新建机器人弹窗：填进 #nbAppId / #nbSecret，等用户补个 ID 再创建；
 *   · `cfg`   —— 配置页的连接凭证：拿到新凭证即自动保存+上线（旧密钥已作废，
 *     不落盘就用旧票据连不上），见 QR_SLOTS.cfg.onDone；
 *   · `setup` —— 首次启动引导：拿到凭证即保存到当前机器人并上线，见 QR_SLOTS.setup.onDone。
 *
 * 同一时刻只允许一个扫码任务：换位置扫会先把上一个收掉，免得两个 interval
 * 抢同一个 taskId、或者把结果填到已经关掉的弹窗里。
 */
let qrTaskId = '';
let qrTimer = null;
let qrSlot = '';

const QR_SLOTS = {
  new: {
    box: '#nbQr', code: '#nbQrCode', tip: '#nbQrTip', btn: '#nbQrStart',
    hint: '用手机 QQ 扫码，确认后会自动填好 AppID / AppSecret',
    onDone(r) {
      $('#nbAppId').value = r.appId || '';
      $('#nbSecret').value = r.appSecret || '';
      $('#nbQrTip').textContent = `✓ 已拿到 AppID ${r.appId}，填个 ID 就能创建`;
      $('#nbId').focus();
    },
  },
  cfg: {
    box: '#cfgQr', code: '#cfgQrCode', tip: '#cfgQrTip', btn: '#cfgQrStart',
    hint: '用手机 QQ 扫码，确认后自动保存新凭证并尝试上线',
    async onDone(r) {
      const f = $('#cfgForm');
      if (!f) return;
      f.appId.value = r.appId || '';
      // 扫码给的是完整的一对，直接覆盖输入框；留空会被后端当成「不修改」
      f.appSecret.value = r.appSecret || '';
      const code = $('#cfgQrCode');
      if (code) code.innerHTML = '';
      /**
       * 只有走到这里（/qr/poll 返回 done、拿到新凭证）旧密钥才真正作废：
       * 二维码还没扫、或还在 pending 时旧凭证依然有效，机器人照常在线，
       * 所以 startQr 里不做任何破坏性动作。拿到新凭证后必须立刻保存并上线，
       * 否则机器人会一直拿已失效的旧票据连不上。
       */
      $('#cfgQrTip').textContent = `✓ 已拿到 AppID ${r.appId}，正在保存并尝试上线…`;
      const saved = await saveCfgForm({ fromQr: true });
      if (saved) await tryOnlineAfterQr();
      else {
        const tip = $('#cfgQrTip');
        if (tip) tip.textContent = '凭证没保存上，这张二维码已失效；请重新扫码或手动填写';
      }
    },
  },
  setup: {
    box: '#setupQr', code: '#setupQrCode', tip: '#setupQrTip', btn: '#setupQrStart',
    hint: '用手机 QQ 扫码，确认后自动配置并上线',
    async onDone(r) {
      const appId = $('#setupAppId');
      const secret = $('#setupSecret');
      if (appId) appId.value = r.appId || '';
      if (secret) secret.value = r.appSecret || '';
      const code = $('#setupQrCode');
      if (code) code.innerHTML = '';
      const tip = $('#setupQrTip');
      if (tip) tip.textContent = `✓ 已拿到 AppID ${r.appId}，正在配置并上线…`;
      const ok = await saveSetupCredentials(r.appId, r.appSecret, tip);
      if (ok) markSetupDone('凭证已保存，机器人已上线。可以进入面板了。');
    },
  },
};

function qrEls(name) {
  const s = QR_SLOTS[name];
  if (!s) return null;
  return { s, box: $(s.box), code: $(s.code), tip: $(s.tip), btn: $(s.btn) };
}

function stopQrPoll() {
  if (qrTimer) {
    clearInterval(qrTimer);
    qrTimer = null;
  }
}

/** 收掉两个位置的二维码，顺带清空任务——打开/关闭弹窗、重扫都走这里 */
function resetQr() {
  stopQrPoll();
  qrTaskId = '';
  qrSlot = '';
  for (const name of Object.keys(QR_SLOTS)) {
    const els = qrEls(name);
    if (!els) continue;
    if (els.box) els.box.hidden = true;
    if (els.code) els.code.innerHTML = '';
    if (els.tip) els.tip.textContent = '';
  }
}

function drawQr(url, code) {
  if (!code || typeof qrcode !== 'function') return false;
  const qr = qrcode(0, 'M'); // 0 = 自动选版本
  qr.addData(url);
  qr.make();
  code.innerHTML = qr.createSvgTag({ cellSize: 4, margin: 6 });
  return true;
}

async function startQr(name = 'new') {
  const els = qrEls(name);
  if (!els) return;
  const { box, tip, btn } = els;
  if (!box || !tip || !btn) return;

  if (qrSlot && qrSlot !== name) resetQr();
  qrSlot = name;
  box.hidden = false;
  tip.textContent = '正在生成二维码…';
  btn.disabled = true;
  try {
    const r = await api('/api/bots/qr/start', { method: 'POST', body: '{}' });
    qrTaskId = r.taskId;
    if (!drawQr(r.qrUrl, els.code)) {
      tip.textContent = '二维码库没加载上，刷新页面再试一次';
      return;
    }
    tip.textContent = els.s.hint;
    stopQrPoll();
    qrTimer = setInterval(pollQr, 2000);
  } catch (e) {
    tip.textContent = e.message;
  } finally {
    btn.disabled = false;
  }
}

async function pollQr() {
  if (!qrTaskId) return stopQrPoll();
  const els = qrEls(qrSlot);
  if (!els || !els.tip) return stopQrPoll();
  const { tip } = els;
  try {
    const r = await api('/api/bots/qr/poll', {
      method: 'POST',
      body: JSON.stringify({ taskId: qrTaskId }),
    });
    if (r.status === 'pending') return;
    stopQrPoll();
    qrTaskId = '';
    if (r.status === 'done') await els.s.onDone(r);
    else tip.textContent = r.message || '二维码失效了，重新生成一个';
  } catch (e) {
    stopQrPoll();
    if (tip) tip.textContent = e.message;
  }
}

/* ---------------- 新建机器人 ---------------- */

function openNewBot() {
  closeBotMenu();
  $('#nbId').value = '';
  $('#nbName').value = '';
  $('#nbAppId').value = '';
  $('#nbSecret').value = '';
  $('#nbErr').hidden = true;
  resetQr();
  $('#newBotMask').hidden = false;
  $('#nbId').focus();
}

function closeNewBot() {
  resetQr();
  $('#newBotMask').hidden = true;
}

async function submitNewBot() {
  const id = $('#nbId').value.trim();
  const err = $('#nbErr');
  err.hidden = true;

  if (!/^[a-z0-9][a-z0-9_-]{0,31}$/.test(id)) {
    err.textContent = 'ID 只能用小写字母、数字、下划线、短横线，且不能以符号开头';
    err.hidden = false;
    return;
  }

  const btn = $('#nbOk');
  btn.disabled = true;
  btn.textContent = '创建中…';
  try {
    await api('/api/bots', {
      method: 'POST',
      body: JSON.stringify({
        id,
        name: $('#nbName').value.trim() || id,
        appId: $('#nbAppId').value.trim(),
        appSecret: $('#nbSecret').value.trim(),
      }),
    });
    closeNewBot();
    await loadBots();
    await selectBot(id);
  } catch (e) {
    err.textContent = e.message;
    err.hidden = false;
  } finally {
    btn.disabled = false;
    btn.textContent = '创建并连接';
  }
}

// 传箭头函数：直接把 startQr 挂上去会把 click 事件当成位置名传进去
$('#nbQrStart')?.addEventListener('click', () => startQr('new'));
$('#cfgQrStart')?.addEventListener('click', () => startQr('cfg'));

$('#botTrigger')?.addEventListener('click', () => {
  if ($('#botMenu').hidden) openBotMenu();
  else closeBotMenu();
});
$('#botSearch')?.addEventListener('input', (e) => renderBotMenu(e.target.value));
$('#botAddBtn')?.addEventListener('click', openNewBot);
$('#nbCancel')?.addEventListener('click', closeNewBot);
$('#nbOk')?.addEventListener('click', submitNewBot);
$('#newBotMask')?.addEventListener('click', (e) => {
  if (e.target === $('#newBotMask')) closeNewBot();
});
document.addEventListener('click', (e) => {
  if (!$('#botSwitch')?.contains(e.target)) closeBotMenu();
});
document.addEventListener('keydown', (e) => {
  if (e.key === 'Escape' && !$('#botMenu').hidden) closeBotMenu();
});

/* ---------------- 主题与外观 ---------------- */

/**
 * 三个 localStorage 键的分工（改这段之前先看一眼，顺序很容易搞反）：
 *
 *   qqbot_appearance  新结构，唯一真相：{ mode, preset, base, seed, ink, bg }
 *   qqbot_theme       老键，只存 light / dark —— 降级回旧版本时还认得明暗
 *   qqbot_palette     老键，只存 a/b/c/d —— 降级时至少认得四套底色
 *
 * 后两个**只写不读**；只有在没有新键时（从旧版本升上来的用户）才拿来迁移。
 */
const THEME_KEY = 'qqbot_theme';
const PALETTE_KEY = 'qqbot_palette';
const APPEARANCE_KEY = 'qqbot_appearance';

/**
 * 五组底色。id 沿用 a/b/c/d/w：CSS 里本来就写着这五块。
 *
 * 现在**没有单独入口**了（「外观」页的底色那一行已撤）：底色由预设隐含，
 * 换底色 = 换预设。这张表留着是为了校验存下来的 base 是否合法，
 * 以及给自定义配色提供 ink 的候选色。
 *
 * **只在浅色下生效**——黑夜是固定黑白，不跟配色走（见 style.css 的
 * [data-theme="dark"]）。
 */
const BASES = [
  { id: 'a', name: '暖褐', light: '#f8f5f1', dark: '#0a0a0a' },
  { id: 'b', name: '冷蓝', light: '#f2f5fb', dark: '#0a0a0a' },
  { id: 'c', name: '青绿', light: '#f2efea', dark: '#0a0a0a' },
  { id: 'd', name: '紫调', light: '#f5f2fb', dark: '#0a0a0a' },
  // 默认：纯白底 + 蓝主色，不染色（黑夜不用它，黑夜是固定黑白）
  { id: 'w', name: '默认', light: '#ffffff', dark: '#0a0a0a' },
];

/** 浅色下按钮深字的候选：取该底色暗侧的面板色，跟着底色走才不脏 */
const BASE_INK = { a: '#1f1813', b: '#222a3b', c: '#182c2c', d: '#322e45', w: '#26262b' };

/**
 * 十套配色（**只在浅色下可用**）。
 *
 * 前四套 `native: true` 不参与派生：它们的 `--primary-*` 是 CSS 里手挑的，
 * 走原路径才能保证像素级零回归。后四套的 seed 会派生出 hover/fill/soft/border，
 * 取自主流暗色项目的原生强调色（Catppuccin red / Tokyo Night yellow /
 * One Dark green / Catppuccin pink），落在 8 个高星配色项目实测的
 * L 0.70–0.85 / C 0.08–0.14 区间内。
 */
const PRESETS = [
  { id: 'a', name: '琥珀', base: 'a', seed: '#af5504', native: true },
  { id: 'rose', name: '玫红', base: 'a', seed: '#b02a48' },
  { id: 'b', name: '靛蓝', base: 'b', seed: '#3b55d9', native: true },
  /**
   * 浅蓝：满大街按钮的那个蓝（Element UI 主色 #409EFF）。
   * 它比靛蓝亮一档、色相偏青，走派生配色——底色也会跟着变成极浅的蓝。
   * 按钮文字由 inkFor 自动选：白字在这个亮度上只有 2.6:1，会落到深色字上。
   */
  { id: 'sky', name: '浅蓝', base: 'b', seed: '#409eff' },
  { id: 'gold', name: '姜黄', base: 'b', seed: '#8a6400' },
  { id: 'c', name: '青', base: 'c', seed: '#2e6e76', native: true },
  { id: 'green', name: '松绿', base: 'c', seed: '#3f7d20' },
  { id: 'd', name: '紫罗兰', base: 'd', seed: '#5a48cf', native: true },
  { id: 'pink', name: '品红', base: 'd', seed: '#a03a72' },
  { id: 'default', name: '默认', base: 'w', seed: '#2563eb', native: true },
];

/** 当前外观（已收敛过的）。全站只有这一份，改外观一律走 applyAppearance() */
let APPEARANCE = null;
/** 背景图的 objectURL：换图 / 清除时要 revoke，不 then 会一直占内存 */
let bgObjectUrl = '';

/* --- 色彩小工具：只用来选黑/白，不做派生（派生交给 CSS） --- */

function hexToRgb(hex) {
  const s = String(hex || '').replace('#', '');
  return [0, 2, 4].map((i) => parseInt(s.slice(i, i + 2), 16) / 255);
}

function relLuminance(hex) {
  const [r, g, b] = hexToRgb(hex)
    .map((c) => (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4));
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

function contrastRatio(a, b) {
  const [x, y] = [relLuminance(a), relLuminance(b)].sort((m, n) => n - m);
  return (x + 0.05) / (y + 0.05);
}

/**
 * 浅色下主色按钮上的字用白还是用该底色的深色。
 *
 * 深色主题不用这套：那边按钮固定白底黑字（--primary-ink 写死在 CSS 里）。
 * 浅黄 seed 上白字只有 1.44:1，必须翻深色——所以比两个候选的对比度，谁高用谁。
 */
function inkFor(seed, base) {
  const dark = BASE_INK[base] || BASE_INK.a;
  return contrastRatio(seed, '#ffffff') >= contrastRatio(seed, dark) ? '#ffffff' : dark;
}

const HEX_RE = /^#[0-9a-f]{6}$/i;
const isHex = (v) => HEX_RE.test(String(v || ''));

/**
 * 这个浏览器会不会算相对色（`oklch(from …)`）。
 *
 * 不会的话，CSS 里那块派生被 @supports 挡住了，**自定义主色不会生效**——
 * 页面必须说清楚，否则用户拖半天取色器以为坏了。内置四套不受影响。
 */
const CAN_DERIVE = (() => {
  try { return CSS.supports('color', 'oklch(from red l c h)'); } catch { return false; }
})();

/**
 * 把任意输入（localStorage / 导入的 JSON / 页面上的临时改动）收敛成合法结构。
 *
 * 兼容旧版存下来的 `seed: {light, dark}`：深色现在不参与渲染，取 light 就够。
 * seed 或 base 一旦和预设本身不一致，就把 preset 降级成 `custom`，免得
 * 用户改了主色、预设名却还写着「琥珀」。
 */
function normalizeAppearance(input) {
  const src = input && typeof input === 'object' ? input : {};
  const byId = PRESETS.find((p) => p.id === src.preset) || null;
  const base = BASES.some((b) => b.id === src.base) ? src.base : (byId?.base || 'a');
  const fallback = byId || PRESETS[0];
  const rawSeed = typeof src.seed === 'string' ? src.seed : src.seed?.light;
  const seed = isHex(rawSeed) ? rawSeed : fallback.seed;
  let preset = byId ? byId.id : 'custom';
  if (byId && (byId.base !== base || byId.seed !== seed)) preset = 'custom';

  /**
   * custom = **用户自己挑的那个色**，与 seed（当前生效色）分开存。
   *
   * 不分开的话，切一次预设就把用户的色覆盖掉了，再点「自定义」看到的
   * 是上一个预设的颜色——那就等于没记住（2026-11-19 主人反馈）。
   * 空串表示「还没自定义过」，UI 上显示成彩虹点。
   */
  const custom = isHex(src.custom) ? src.custom : (preset === 'custom' ? seed : '');

  const bg = src.bg && typeof src.bg === 'object' ? src.bg : {};
  const clamp = (v, lo, hi, dflt) => {
    const n = Number(v);
    return Number.isFinite(n) ? Math.min(hi, Math.max(lo, Math.round(n))) : dflt;
  };

  return {
    v: 1,
    mode: ['auto', 'light', 'dark'].includes(src.mode) ? src.mode : 'auto',
    preset,
    base,
    seed,
    custom,
    ink: inkFor(seed, base),
    bg: {
      on: Boolean(bg.on),
      blur: clamp(bg.blur, 0, 24, 10),
      bright: clamp(bg.bright, 40, 100, 88),
      alpha: clamp(bg.alpha, 60, 96, 78),
    },
  };
}

function readAppearance() {
  try {
    const raw = localStorage.getItem(APPEARANCE_KEY);
    if (raw) return normalizeAppearance(JSON.parse(raw));
  } catch { /* 坏 JSON 当没有，往下走迁移 */ }

  /**
   * 迁移：旧版本只存「明暗 + 四选一」。
   * 映射成对应的内置预设，浅色画面和升级前一模一样。
   */
  let mode = 'auto';
  let base = 'a';
  try {
    const t = localStorage.getItem(THEME_KEY);
    if (t === 'light' || t === 'dark') mode = t;
    const p = localStorage.getItem(PALETTE_KEY);
    if (['a', 'b', 'c', 'd'].includes(p)) base = p;
  } catch {}
  const preset = PRESETS.find((x) => x.id === base) || PRESETS[0];
  return normalizeAppearance({ v: 1, mode, preset: preset.id, base: preset.base, seed: preset.seed });
}

function resolveTheme(mode = APPEARANCE?.mode || 'auto') {
  if (mode === 'light' || mode === 'dark') return mode;
  return window.matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light';
}

/** 插件页的变量由服务端按明暗注入，主题一变就得让 iframe 重新取一次 */
function reloadPluginFrames() {
  $$('.plugin-page').forEach((f) => {
    if (!f.dataset.key || !f.getAttribute('src')) return;
    const url = pluginPageUrl(f.dataset.key, f.dataset.token);
    if (f.getAttribute('src') !== url) f.src = url;
  });
}

/* ---------------- 插件页 ↔ 面板桥 ---------------- */

/**
 * 插件页为什么需要这座桥
 * --------------------
 * 插件页跑在 `sandbox="allow-scripts allow-forms"` 的 iframe 里，有两个硬限制：
 *
 *   1. 没有 `allow-same-origin` → 它是 **opaque origin**：`localStorage` 抛
 *      SecurityError、`navigator.clipboard` 被权限策略拒绝；
 *   2. 沙箱里的 `window.open` 只有在开了 `allow-popups` 时才放行。
 *
 * 所以「复制一段文本」这件事插件页自己做不到，得让**顶层面板**代劳 ——
 * 面板有完整的 origin 和 clipboard 权限。
 *
 * 为什么只能用 `e.source` 校验
 * --------------------------
 * opaque origin 的 `e.origin` 恒为字符串 `"null"`，按 origin 判断等于没判断。
 * 唯一可靠的判据是 `e.source === 某个 iframe 的 contentWindow`：确认这条消息
 * 确实来自我们自己挂上去的插件页，而不是页面里别的 iframe 或外部窗口。
 *
 * 能力只开两个，参数都走白名单；不做「任意脚本执行」那种通用通道 ——
 * 那等于把面板的权限完全交给插件，跟去掉沙箱没区别。
 */
const BRIDGE_WINDOW_MS = 1000;
const BRIDGE_MAX_PER_WINDOW = 3;
/** WeakMap：iframe 被销毁后记录自然回收，不用手动清理 */
const bridgeHits = new WeakMap();

function bridgeAllowed(frame) {
  const now = Date.now();
  const rec = bridgeHits.get(frame) || { at: 0, n: 0 };
  if (now - rec.at > BRIDGE_WINDOW_MS) {
    rec.at = now;
    rec.n = 0;
  }
  rec.n += 1;
  bridgeHits.set(frame, rec);
  return rec.n <= BRIDGE_MAX_PER_WINDOW;
}

/**
 * 弹窗被拦时的兜底。
 *
 * `window.open` 需要「用户手势」，而 postMessage 的处理函数不算 —— 浏览器
 * 可能直接返回 null。这时不能只说一句「失败」，得给一个**可点击的真链接**：
 * 用户点它属于真实手势，一定打得开。
 */
function openLinkFallback(url) {
  let host = $('#toastHost');
  if (!host) {
    host = document.createElement('div');
    host.id = 'toastHost';
    host.className = 'toast-host';
    host.setAttribute('aria-live', 'polite');
    document.body.appendChild(host);
  }
  const el = document.createElement('div');
  el.className = 'toast';
  const a = document.createElement('a');
  a.href = url;
  a.target = '_blank';
  a.rel = 'noopener noreferrer';
  a.textContent = '点这里打开';
  a.style.cssText = 'color:inherit;text-decoration:underline;margin-left:4px';
  el.append(document.createTextNode('浏览器拦截了新标签页，'), a);
  host.appendChild(el);
  setTimeout(() => el.remove(), 15000);
}

window.addEventListener('message', (e) => {
  const data = e.data;
  if (!data || data.__roost !== 1) return;

  // 只认自己挂的插件页；别的 iframe / 外部窗口发同样的消息一律丢弃
  const frame = $$('.plugin-page').find((f) => f.contentWindow === e.source);
  if (!frame) return;

  const reply = (ok, error) => {
    try {
      e.source.postMessage(
        { __roost: 1, id: data.id, type: 'ack', ok, ...(error ? { error } : {}) },
        '*',
      );
    } catch {
      // 对方已经导航走了，回执发不出去很正常
    }
  };

  if (data.type === 'open-external') {
    let url;
    try {
      url = new URL(String(data.url ?? ''));
    } catch {
      return reply(false, '地址不合法');
    }
    if (url.protocol !== 'http:' && url.protocol !== 'https:') {
      return reply(false, '只允许打开 http / https 地址');
    }
    if (!bridgeAllowed(frame)) return reply(false, '操作太频繁，请稍后再试');

    // noopener：新页面拿不到 window.opener，断掉反向控制面板的可能
    let win = null;
    try {
      win = window.open(url.href, '_blank', 'noopener,noreferrer');
    } catch {
      win = null;
    }
    if (!win) {
      // 被弹窗拦截：给一个可点击的链接，由用户点击产生真实手势
      openLinkFallback(url.href);
      return reply(false, '弹窗被拦截，已在右下角给出可点击的链接');
    }
    return reply(true);
  }

  if (data.type === 'copy-text') {
    if (!bridgeAllowed(frame)) return reply(false, '操作太频繁，请稍后再试');
    const text = String(data.text ?? '');
    if (!text) return reply(false, '没有要复制的内容');

    if (navigator.clipboard?.writeText) {
      navigator.clipboard.writeText(text).then(
        () => reply(true),
        () => reply(false, '复制失败'),
      );
      return;
    }
    // 非安全上下文 / 老浏览器：textarea + execCommand
    try {
      const ta = document.createElement('textarea');
      ta.value = text;
      ta.style.cssText = 'position:fixed;top:-1000px;left:0;opacity:0';
      document.body.appendChild(ta);
      ta.select();
      const ok = document.execCommand('copy');
      ta.remove();
      return reply(ok, ok ? undefined : '复制失败');
    } catch {
      return reply(false, '复制失败');
    }
  }

  reply(false, `不支持的操作：${data.type}`);
});

/* ---------------- 背景图（IndexedDB 存原图，不进 localStorage） ---------------- */

/**
 * 为什么放 IndexedDB 而不是 localStorage：
 * 一张 1080p 的 JPEG 转成 base64 就是 2–4 MB，localStorage 上限 5 MB，
 * 而且它每次读都是同步的——`theme-boot.js` 在首屏前读一次会明显卡。
 * Blob 存 IndexedDB、渲染时 `URL.createObjectURL`，和 kun-galgame-forum 一样。
 */
const BG_DB = 'roost-ui';
const BG_STORE = 'kv';
const BG_KEY = 'background';

function bgDb() {
  return new Promise((resolve, reject) => {
    if (typeof indexedDB === 'undefined') return reject(new Error('这个浏览器不支持 IndexedDB'));
    const req = indexedDB.open(BG_DB, 1);
    req.onupgradeneeded = () => {
      if (!req.result.objectStoreNames.contains(BG_STORE)) req.result.createObjectStore(BG_STORE);
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error || new Error('打不开本地图片库'));
  });
}

async function bgGet() {
  const db = await bgDb();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(BG_STORE, 'readonly');
    const req = tx.objectStore(BG_STORE).get(BG_KEY);
    req.onsuccess = () => resolve(req.result || null);
    req.onerror = () => reject(req.error);
  });
}

async function bgPut(blob) {
  const db = await bgDb();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(BG_STORE, 'readwrite');
    tx.objectStore(BG_STORE).put(blob, BG_KEY);
    tx.oncomplete = () => resolve(true);
    tx.onerror = () => reject(tx.error);
  });
}

async function bgDel() {
  const db = await bgDb();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(BG_STORE, 'readwrite');
    tx.objectStore(BG_STORE).delete(BG_KEY);
    tx.oncomplete = () => resolve(true);
    tx.onerror = () => reject(tx.error);
  });
}

/**
 * 把背景图落到 CSS 变量上。
 *
 * 亮度是真的去压整张图（`filter: brightness()`），不是盖一层黑——盖黑会把
 * 图片的对比也压平，看起来灰蒙蒙；压亮度还能保留层次。
 */
function paintBackground() {
  const root = document.documentElement;
  const bg = APPEARANCE?.bg;
  if (!bg) return;
  root.style.setProperty('--bg-blur', `${bg.blur}px`);
  root.style.setProperty('--bg-bright', `${bg.bright}%`);
  root.style.setProperty('--surface-alpha', `${bg.alpha}%`);
  if (bg.on && bgObjectUrl) {
    root.style.setProperty('--bg-img', `url("${bgObjectUrl}")`);
    root.dataset.bg = 'image';
  } else {
    root.removeAttribute('data-bg');
    root.style.removeProperty('--bg-img');
  }
}

/** 启动时把图读回来（boot 只能先按 localStorage 的开关铺好半透明，这里补上图） */
async function loadBackground() {
  if (!APPEARANCE?.bg?.on) {
    paintBackground();
    return;
  }
  try {
    const blob = await bgGet();
    if (!blob) {
      // 开关在、图没了（清过缓存 / 换过浏览器）：老实关掉，别让面板悬空
      APPEARANCE.bg.on = false;
      saveAppearance();
      paintBackground();
      reloadPluginFrames();
      return;
    }
    if (bgObjectUrl) URL.revokeObjectURL(bgObjectUrl);
    bgObjectUrl = URL.createObjectURL(blob);
  } catch (e) {
    appearanceSay(`背景图读取失败：${e?.message || e}`, 'error');
  }
  paintBackground();
  /**
   * 背景图是异步读回来的：此刻玻璃开关才真正确定，而 iframe 地址里的
   * glass 参数依赖 bgObjectUrl。补一次重载，否则首次打开面板时插件页
   * 停在「无玻璃」版本，直到用户下次动外观。
   */
  reloadPluginFrames();
}

/* ---------------- 落地 ---------------- */

/**
 * 落地一次外观。
 *
 * 全站只有这一个写入口：页头按钮、外观页、导入，最后都走到这里。
 *
 * 深色是固定黑白：**不加 data-appearance，也不写种子**——CSS 那边
 * 派生块被 `:not([data-theme="dark"])` 挡着，双保险。
 */
function applyAppearance(input, { persist = true } = {}) {
  const next = normalizeAppearance(input);
  const root = document.documentElement;
  const native = Boolean(PRESETS.find((p) => p.id === next.preset)?.native);

  APPEARANCE = next;
  const theme = resolveTheme(next.mode);
  root.dataset.theme = theme;
  /**
   * 黑夜不写 data-palette：CSS 里浅色块虽然已经用 :not([data-theme="dark"])
   * 挡住了，这里再摘掉属性是第二道保险——属性不在，选择器根本不匹配。
   */
  if (theme === 'light') root.dataset.palette = next.base;
  else root.removeAttribute('data-palette');
  /**
   * 写上 preset：CSS 用它区分「内置预设」和「派生配色」——派生配色要把背景
   * 也按主色色相重新生成，预设则保持各自设计好的底色。
   */
  root.dataset.preset = next.preset;
  /**
   * native  = 四套内置（手挑底色，CSS 里定死）
   * derived = 其余（含自定义）：底色按主色色相现场生成，见 style.css
   */
  root.dataset.colorway = native ? 'native' : 'derived';

  if (theme === 'light' && !native) {
    root.dataset.appearance = 'custom';
    root.style.setProperty('--seed-light', next.seed);
    root.style.setProperty('--ink-light', next.ink);
  } else {
    root.removeAttribute('data-appearance');
    root.style.removeProperty('--seed-light');
    root.style.removeProperty('--ink-light');
  }
  // 深色下这两个变量不再参与渲染，清掉免得残留
  root.style.removeProperty('--seed-dark');
  root.style.removeProperty('--ink-dark');

  updateThemeBtn(theme);
  updatePaletteBtn();
  paintBackground();

  if (persist) saveAppearance();
  /**
   * 插件页地址里带的是完整外观，不只明暗：换预设、调玻璃透明度都要让
   * iframe 重新取一次样式。reloadPluginFrames 内部会比对 URL，相同就不动，
   * 所以首次初始化、重复渲染都不会白白重载。
   */
  reloadPluginFrames();
}

function saveAppearance() {
  if (!APPEARANCE) return;
  try { localStorage.setItem(APPEARANCE_KEY, JSON.stringify(APPEARANCE)); } catch {}
  /**
   * 老键同时写一份：降级回旧版本时，明暗和四套底色还在。
   * 只有「明确选了明或暗」才写 THEME_KEY：跟随系统时留空，旧版本才会继续跟着系统走。
   */
  try {
    if (APPEARANCE.mode === 'auto') localStorage.removeItem(THEME_KEY);
    else localStorage.setItem(THEME_KEY, document.documentElement.dataset.theme || 'light');
    localStorage.setItem(PALETTE_KEY, APPEARANCE.base);
  } catch {}
}

function updateThemeBtn(t) {
  const btn = $('#btnTheme');
  if (btn) btn.title = t === 'dark' ? '切换到白天模式' : '切换到黑夜模式';
}

/** 页头按钮只报「当前是哪套」，配色细节交给外观页 */
function updatePaletteBtn() {
  const btn = $('#btnPalette');
  if (!btn || !APPEARANCE) return;
  const dark = document.documentElement.dataset.theme === 'dark';
  const name = dark
    ? '黑白（黑夜固定）'
    : (PRESETS.find((p) => p.id === APPEARANCE.preset)?.name || '自定义配色');
  btn.title = `当前配色：${name}（点击打开外观设置）`;
  btn.setAttribute('aria-label', `打开外观设置，当前配色是${name}`);
}

/* ---------------- 外观页 ---------------- */

/** 背景图区的提示。单独一个函数：这个框在页面中部，错误不能写到最底下的 #apMsg 去 */
let bgNote = '';
function bgSay(text, kind = '') {
  bgNote = String(text ?? '');
  const el = $('#apBgMsg');
  if (!el) return;
  el.textContent = bgNote;
  el.style.color = kind === 'error' ? 'var(--err)' : kind === 'ok' ? 'var(--ok)' : '';
}

function appearanceSay(text, kind = '') {
  const el = $('#apMsg');
  if (!el) return;
  el.textContent = String(text ?? '');
  el.style.color = kind === 'error' ? 'var(--err)' : kind === 'ok' ? 'var(--ok)' : '';
}

/**
 * 重画外观页。
 *
 * 这一页本身就是预览：色块、边框、按钮都用当前变量渲染，改主色时整页跟着变。
 * 深色下配色区整块禁用——不是藏掉，是让人看见「深色固定黑白」这件事。
 */
function renderAppearance() {
  if (!APPEARANCE) return;
  const dark = document.documentElement.dataset.theme === 'dark';

  $$('#apMode [data-mode]').forEach((b) => {
    const on = b.dataset.mode === APPEARANCE.mode;
    b.classList.toggle('on', on);
    b.setAttribute('aria-pressed', String(on));
  });

  // 配色区在深色下整体禁用 + 说明
  const colorWrap = $('#apColors');
  if (colorWrap) {
    colorWrap.classList.toggle('ap-off', dark);
    colorWrap.querySelectorAll('button, input').forEach((el) => { el.disabled = dark; });
  }
  const darkNote = $('#apDarkNote');
  if (darkNote) darkNote.hidden = !dark;

  const presets = $('#apPresets');
  if (presets) {
    presets.innerHTML = PRESETS.map((p) => `
      <button type="button" class="ap-preset${p.id === APPEARANCE.preset ? ' on' : ''}"
              data-preset="${p.id}" aria-pressed="${p.id === APPEARANCE.preset}">
        <i style="background:${p.seed}"></i>${escapeHtml(p.name)}
      </button>`).join('');
    /**
     * 「自定义」常驻：不选中时显示彩虹点（= 自己挑），选中时显示当前主色。
     * 点它才弹取色器——取色器本身不再占一行，平时藏着。
     */
    const isCustom = APPEARANCE.preset === 'custom';
    const customDot = isHex(APPEARANCE.custom)
      ? ` style="background:${APPEARANCE.custom}"`
      : ' class="ap-rainbow"';
    presets.insertAdjacentHTML('beforeend', `
      <button type="button" class="ap-preset ap-custom${isCustom ? ' on' : ''}"
              data-preset="custom" aria-pressed="${isCustom}" title="用自己的主色">
        <i${customDot}></i>自定义
      </button>`);
  }

  const seedInput = $('#apSeed');
  if (seedInput) seedInput.value = APPEARANCE.seed;

  const hint = $('#apSeedHint');
  if (hint) {
    if (dark) {
      hint.textContent = '';
      hint.style.color = '';
    } else if (!CAN_DERIVE) {
      hint.textContent = '这个浏览器不支持相对色语法（Chrome / Edge 119+、Safari 16.4+），'
        + '自定义主色不会生效；内置预设不受影响。';
      hint.style.color = 'var(--warn-text)';
    } else {
      const ratio = contrastRatio(APPEARANCE.seed, APPEARANCE.ink);
      hint.textContent = `按钮文字对比度 ${ratio.toFixed(1)}:1`
        + (ratio >= 4.5 ? '' : '（偏低，把主色调深或调浅一点）');
      hint.style.color = ratio >= 4.5 ? '' : 'var(--warn-text)';
    }
  }

  // 背景图控件
  const sliders = [
    ['#apBgBlur', '#apBgBlurVal', APPEARANCE.bg.blur, 'px'],
    ['#apBgBright', '#apBgBrightVal', APPEARANCE.bg.bright, '%'],
    ['#apBgAlpha', '#apBgAlphaVal', APPEARANCE.bg.alpha, '%'],
  ];
  for (const [sel, labelSel, val, unit] of sliders) {
    const el = $(sel);
    if (el) el.value = String(val);
    const lb = $(labelSel);
    if (lb) lb.textContent = `${val}${unit}`;
  }
  const bgMsg = $('#apBgMsg');
  if (bgMsg) {
    bgMsg.textContent = bgNote || (APPEARANCE.bg.on ? '已启用（存在这台浏览器里）' : '未设置');
    if (!bgNote) bgMsg.style.color = '';
  }
  const clearBtn = $('#apBgClear');
  if (clearBtn) clearBtn.disabled = !APPEARANCE.bg.on;
}

function initAppearance() {
  APPEARANCE = readAppearance();
  // 先落地再画：boot 已经写过一次属性，这里补齐行内变量并纠正坏数据
  applyAppearance(APPEARANCE, { persist: false });
  renderAppearance();
  loadBackground();

  $('#apMode')?.addEventListener('click', (e) => {
    const b = e.target.closest('[data-mode]');
    if (!b) return;
    applyAppearance({ ...APPEARANCE, mode: b.dataset.mode });
    renderAppearance();
  });

  $('#apPresets')?.addEventListener('click', (e) => {
    const b = e.target.closest('[data-preset]');
    if (!b) return;
    if (b.dataset.preset === 'custom') {
      applyAppearance({ ...APPEARANCE, preset: 'custom', seed: APPEARANCE.custom || APPEARANCE.seed });
      renderAppearance();
      // 必须在这次点击的调用栈里触发，否则浏览器不给开取色器
      $('#apSeed')?.click();
      return;
    }
    const p = PRESETS.find((x) => x.id === b.dataset.preset);
    if (!p) return;
    applyAppearance({ ...APPEARANCE, preset: p.id, base: p.base, seed: p.seed });
    renderAppearance();
    appearanceSay('');
  });

  $('#apSeed')?.addEventListener('input', (e) => {
    const v = e.target.value;
    if (!isHex(v)) return;
    applyAppearance({ ...APPEARANCE, preset: 'custom', seed: v, custom: v });
    renderAppearance();
  });

  /* --- 背景图 --- */
  $('#apBgPick')?.addEventListener('click', () => {
    bgNote = '';           // 上一轮的报错别带进这次选择
    renderAppearance();
    $('#apBgFile')?.click();
  });

  $('#apBgFile')?.addEventListener('change', async (e) => {
    const file = e.target.files?.[0];
    e.target.value = ''; // 允许重复选同一张
    if (!file) return;
    if (!/^image\//.test(file.type)) {
      bgSay(`「${file.name}」不是图片文件`, 'error');
      renderAppearance();
      return;
    }
    if (file.size > 12 * 1024 * 1024) {
      const mb = (file.size / 1024 / 1024).toFixed(1);
      bgSay(`「${file.name}」有 ${mb} MB，超过 12 MB 上限——先压到 1080p 级别再试`, 'error');
      renderAppearance();
      return;
    }
    try {
      /**
       * 先让浏览器解一次：HEIC / 改过扩展名的假图片在这里就会失败。
       * 不校验的话，图存进去了却画不出来，表现得就和「没有反应」一样。
       */
      try {
        const bmp = await createImageBitmap(file);
        bmp.close?.();
      } catch {
        bgSay('这张图浏览器解不开，换 JPG / PNG / WebP 试试', 'error');
        renderAppearance();
        return;
      }
      await bgPut(file);
      if (bgObjectUrl) URL.revokeObjectURL(bgObjectUrl);
      bgObjectUrl = URL.createObjectURL(file);
      applyAppearance({ ...APPEARANCE, bg: { ...APPEARANCE.bg, on: true } });
      bgSay('已设为背景（存在这台浏览器里）', 'ok');
      renderAppearance();
    } catch (err) {
      bgSay(`存不进本地图片库：${err?.message || err}`, 'error');
      renderAppearance();
    }
  });

  $('#apBgClear')?.addEventListener('click', async () => {
    try { await bgDel(); } catch { /* 已经没有了 */ }
    if (bgObjectUrl) {
      URL.revokeObjectURL(bgObjectUrl);
      bgObjectUrl = '';
    }
    applyAppearance({ ...APPEARANCE, bg: { ...APPEARANCE.bg, on: false } });
    bgSay('背景已清除', 'ok');
    renderAppearance();
  });

  $('#apBgBlur')?.addEventListener('input', (e) => {
    applyAppearance({ ...APPEARANCE, bg: { ...APPEARANCE.bg, blur: Number(e.target.value) } });
    renderAppearance();
  });

  $('#apBgBright')?.addEventListener('input', (e) => {
    applyAppearance({ ...APPEARANCE, bg: { ...APPEARANCE.bg, bright: Number(e.target.value) } });
    renderAppearance();
  });

  $('#apBgAlpha')?.addEventListener('input', (e) => {
    applyAppearance({ ...APPEARANCE, bg: { ...APPEARANCE.bg, alpha: Number(e.target.value) } });
    renderAppearance();
  });

  $('#apExport')?.addEventListener('click', () => {
    const el = $('#apJson');
    if (!el || !APPEARANCE) return;
    el.value = JSON.stringify(APPEARANCE, null, 2);
    appearanceSay('已导出到上面，可以复制走或存成文件（背景图不包含在内）', 'ok');
  });

  $('#apImport')?.addEventListener('click', () => {
    const raw = $('#apJson')?.value?.trim() || '';
    if (!raw) {
      appearanceSay('先把 JSON 粘到上面', 'error');
      return;
    }
    let cfg;
    try {
      cfg = JSON.parse(raw);
    } catch (e) {
      appearanceSay('不是合法 JSON：' + (e?.message || e), 'error');
      return;
    }
    if (!cfg || typeof cfg !== 'object' || (!cfg.seed && !cfg.preset)) {
      appearanceSay('这份 JSON 里没有 seed / preset，不像是外观配置', 'error');
      return;
    }
    // 导入不带背景图：图存在本地库里，导出的 JSON 里只有开关
    applyAppearance({ ...cfg, bg: { ...APPEARANCE.bg, on: APPEARANCE.bg.on } });
    renderAppearance();
    appearanceSay('已导入', 'ok');
  });

  $('#apReset')?.addEventListener('click', () => {
    applyAppearance({ v: 1, mode: 'auto', preset: 'a', base: 'a', seed: PRESETS[0].seed });
    renderAppearance();
    appearanceSay('已恢复默认：琥珀，跟随系统明暗；背景图未动（用「清除」单独删）', 'ok');
  });

  updatePaletteBtn();
}

function initTheme() {
  initAppearance();

  const btn = $('#btnTheme');
  btn?.addEventListener('click', () => {
    const cur = document.documentElement.dataset.theme === 'dark' ? 'light' : 'dark';
    applyAppearance({ ...APPEARANCE, mode: cur });
    renderAppearance();
  });

  /** 页头「更换主题」跳外观页：轮换四套的行为在有了外观页之后只会让人错过想要的那套 */
  $('#btnPalette')?.addEventListener('click', () => {
    activateTab('appearance');
    history.replaceState(null, '', '#appearance');
  });

  // 跟随系统：只在 mode=auto 时生效；手动选过明暗就不该被系统改回去
  const mq = window.matchMedia('(prefers-color-scheme: dark)');
  mq.addEventListener?.('change', () => {
    if (APPEARANCE?.mode !== 'auto') return;
    applyAppearance({ ...APPEARANCE }, { persist: false });
    renderAppearance();
  });
}

/* ---------------- 工具 ---------------- */
/* ---------------- 工具 ---------------- */

/**
 * 时长格式化。
 * 用「时:分:秒」而不是「21分 33秒」——指标卡片很窄，
 * 中文单位加空格会折行，冒号版紧凑且一眼能读。
 */
function fmtDuration(ms) {
  if (!ms || ms < 0) return '-';
  const s = Math.floor(ms / 1000);
  const d = Math.floor(s / 86400);
  const h = Math.floor((s % 86400) / 3600);
  const m = Math.floor((s % 3600) / 60);
  const sec = s % 60;
  const p2 = (n) => String(n).padStart(2, '0');

  if (d) return `${d}天 ${p2(h)}:${p2(m)}`;
  if (h) return `${h}:${p2(m)}:${p2(sec)}`;
  if (m) return `${m}:${p2(sec)}`;
  return `${sec}s`;
}

function fmtAgo(ts) {
  if (!ts) return '-';
  const diff = Date.now() - ts;
  if (diff < 60000) return `${Math.max(1, Math.floor(diff / 1000))} 秒前`;
  if (diff < 3600000) return `${Math.floor(diff / 60000)} 分钟前`;
  if (diff < 86400000) return `${Math.floor(diff / 3600000)} 小时前`;
  return new Date(ts).toLocaleDateString('zh-CN');
}

function shortId(id) {
  if (!id) return '-';
  return id.length > 18 ? id.slice(0, 8) + '…' + id.slice(-6) : id;
}

/**
 * 「昵称（id）」——可读性优先。
 *
 * 以前面板上只有截断的 openid（`577C4A90…90D08`），用户根本认不出
 * 是哪个群、是哪个人。现在有昵称就放前面，id 缩在括号里；
 * 没有昵称（没说过话、群名没拉到）就退回原来的截断 id。
 *
 * @param {string} name 昵称 / 群名，可为空
 * @param {string} id openid
 * @returns {string}
 */
function labelWithId(name, id) {
  const s = shortId(id);
  const n = String(name ?? '').trim();
  return n ? `${escapeHtml(n)}（${escapeHtml(s)}）` : escapeHtml(s);
}

/**
 * 带头像的名字（权限页认人用）。
 *
 * 头像拿不到就只显示名字——**不塞默认头像**：一个通用小人像会让人以为
 * 「这就是他」，两三个人并排时反而更难认，比空着更糟。
 * `referrerpolicy` 是必须的：qlogo 的图对来源有校验，带 referer 会 403。
 */
function labelWithAvatar(name, id, avatar) {
  const url = String(avatar ?? '').trim();
  /**
   * 只认 http(s)：头像来自平台事件，理论上不会有 `data:` / `javascript:`，
   * 但这是拼进 `src` 的字符串，走白名单比"应该不会"便宜。
   */
  const ok = /^https?:\/\//i.test(url);
  const head = ok
    ? `<img class="who-av" src="${escapeHtml(url)}" alt="" loading="lazy" referrerpolicy="no-referrer">`
    : '';
  return head + labelWithId(name, id);
}

/**
 * 账本列表的头像：只认 http(s)，并把 qlogo 的 `s=640` 换成 `s=100`。
 *
 * 缩略图不是为了省服务器（图是腾讯的），是为了面板本身：一页 50 条，
 * 640px 的图每张 ~70KB，滚动时能明显感觉到卡。
 */
function ledgerAvatar(url) {
  const s = String(url ?? '').trim();
  if (!/^https?:\/\//i.test(s)) return '';
  return s.replace(/([?&]s=)\d+/, '$1100');
}

/* ---------------- Tab ---------------- */

/** 找到某个页签的按钮：一级按钮，或分组菜单里的项 */
function tabButton(name) {
  return (
    $$('[data-tab]').find(
      (b) =>
        b.dataset.tab === name &&
        (b.classList.contains('tab') || b.classList.contains('tab-item')),
    ) ?? null
  );
}

/**
 * 页面级错误边界。
 *
 * 之前任意一个 loadXxx 抛错都是静默的：面板停在「加载中…」，只留一条控制台
 * unhandled rejection，用户看不出哪里坏了。现在失败就在该页顶部亮一条可重试
 * 的错误条——就地反馈，不弹窗、不打断在别的页面上的操作。
 */
function showPageError(name, err) {
  const panel = document.getElementById(`tab-${name}`);
  const msg = (err && (err.message || err.reason?.message)) || String(err || '未知错误');
  console.error(`[webui] ${name} 加载失败`, err);
  if (!panel) return;
  let bar = panel.querySelector(':scope > .page-error');
  if (!bar) {
    bar = document.createElement('div');
    bar.className = 'page-error';
    bar.setAttribute('role', 'alert');
    bar.innerHTML =
      '<span class="pe-msg"></span>' +
      '<button type="button" class="btn small" data-pe-retry>重试</button>' +
      '<button type="button" class="icon-btn" data-pe-close aria-label="关闭提示">✕</button>';
    bar.addEventListener('click', (e) => {
      if (e.target.closest('[data-pe-retry]')) {
        bar.remove();
        activateTab(name);
      } else if (e.target.closest('[data-pe-close]')) {
        bar.remove();
      }
    });
    panel.prepend(bar);
  }
  bar.querySelector('.pe-msg').textContent = `这个页面没加载出来：${msg}`;
}

/** 包一层：同步抛错和未处理的 Promise 都收敛到 showPageError */
/**
 * 插件页的子页签（已安装 / 市场）。
 *
 * 放在 activateTab 定义之前，让「进插件页先回到已安装」的调用点在同一个函数里。
 * 这里只切显隐和按钮状态，不碰 MARKET——市场数据由 activateTab 之后单独安排
 * 后台预拉，两者职责分开。
 *
 * 属性用 data-plugin-subtab，不用 data-tab：后者会被全局 activateTab() 抢走。
 */
let activeSubtab = 'installed';
function setPluginSubtab(which) {
  activeSubtab = which === 'market' ? 'market' : 'installed';
  const installed = $('#installedBox');
  const market = $('#marketBox');
  if (installed) installed.hidden = activeSubtab !== 'installed';
  if (market) market.hidden = activeSubtab !== 'market';
  $$('[data-plugin-subtab]').forEach((b) => {
    const on = b.dataset.pluginSubtab === activeSubtab;
    b.classList.toggle('active', on);
    b.setAttribute('aria-selected', on ? 'true' : 'false');
  });
}

function safeLoad(name, fn) {
  try {
    const r = fn();
    if (r && typeof r.catch === 'function') r.catch((e) => showPageError(name, e));
  } catch (e) {
    showPageError(name, e);
  }
}

/* 兜底：没被 safeLoad 覆盖到的异常至少留个可查的痕迹，别让人对着白屏猜 */
window.addEventListener('error', (e) => {
  console.error('[webui] 未捕获异常', e.error || e.message);
});
window.addEventListener('unhandledrejection', (e) => {
  console.error('[webui] 未处理的 Promise 拒绝', e.reason);
});

function activateTab(name) {
  const btn = tabButton(name);
  if (!btn) return;
  /** 切走消息页时记一下分界线（此刻 chat 常量可能还没初始化，放到回调里读） */
  const prevTab = document.querySelector('.panel.active')?.id || '';
  $$('.tab[data-tab], .tab-item[data-tab]').forEach((b) => b.classList.toggle('active', b === btn));
  /**
   * 选中的项在菜单里时，父级也要亮。
   * 否则用户看着「概览」亮着、内容却是日志，会以为自己点错了。
   */
  $$('.tab-group').forEach((g) => {
    const on = Boolean(g.querySelector('.tab-item.active'));
    g.classList.toggle('has-active', on);
    g.querySelector('.tab-parent')?.classList.toggle('active', on);
  });
  $$('.panel').forEach((p) => p.classList.toggle('active', p.id === `tab-${name}`));
  /** 消息记录页要全宽（像 QQ），给 main 打标；不用 :has，老浏览器也认 */
  document.querySelector('main')?.classList.toggle('wide-main', name === 'chat');
  // 插件指标只在插件页轮询，切走就停——别在后台白耗请求
  if (name === 'plugins') {
    // 每次进插件页先回到「已安装」；市场数据在后台预拉，不阻塞列表渲染
    setPluginSubtab('installed');
    safeLoad('plugins', loadPlugins);
    startPluginDashPolling();
    safeLoad('market', () => loadMarket({ reveal: false }));
  } else {
    stopPluginDashPolling();
  }
  if (name === 'events') safeLoad('events', loadEvents);
  if (name === 'ledger') safeLoad('ledger', loadLedger);
  /**
   * 消息记录页：第一次进入时绑事件+拉会话；刷新后 hash=#chat 也走这里，不会卡在「加载中」。
   * 必须延后到下一个 tick：activateTab 在启动阶段（syncNav）就会被调用，
   * 那时 chat 常量（本文件末尾定义）还没初始化，直接引用会 TDZ 报错。
   */
  if (name === 'chat') {
    setTimeout(() => {
      try {
        chatBind(); chatLoadSessions();
        /**
         * 从别的页签切回来也回到最新（对齐 QQ）：DOM 留着旧 scrollTop，
         * 不主动贴底就会停在半截，看起来像「新消息没进来」。
         */
        if (chat.current) { chatScrollToLatest(); chatApplySeenSplit(); }
      } catch (e) { console.error('[chat] 初始化失败', e); }
    }, 0);
  } else if (prevTab === 'tab-chat') {
    setTimeout(() => {
      try { chatMarkSeen(); } catch (e) { console.error('[chat] 记录分界线失败', e); }
    }, 0);
  }
  if (name === 'sandbox') startSandboxPolling();
  else stopSandboxPolling();
  /** 查询页：只在查过之后重跑一次，没查过就保持空状态，别一进来就打一次全表扫 */
  if (name === 'search') {
    /**
     * `srchView` 声明在文件中部：`activateTab` 可能在脚本执行到那儿之前就被调用
     * （hash 直接是 #search 时），同步读它会撞 TDZ。放进回调里读，那时脚本已经跑完。
     */
    safeLoad('search', () => (srchView.touched ? loadSearch(true) : undefined));
  }
  // 统计页：进来先拉一次，之后 10 秒一轮（统计本身是 1 秒批量落盘的，不用更密）
  if (name === 'stats') {
    safeLoad('stats', loadStats);
    startStatsPolling();
  } else {
    stopStatsPolling();
  }
  // 插件自定义页面：第一次点开才真正去拉 html，不点不请求；切机器人后地址会变，重新加载
  if (name.startsWith('page:')) {
    const frame = $(`#tab-${CSS.escape(name)} .plugin-page`);
    if (frame?.dataset.key) {
      const url = pluginPageUrl(frame.dataset.key, frame.dataset.token);
      if (frame.getAttribute('src') !== url) frame.src = url;
    }
  }
  if (name === 'config') safeLoad('config', loadConfig);
  /**
   * 外观页没有网络请求，只有一次重画：页头切明暗、别处导入之后回到这一页，
   * 色块和取色器要跟当前状态对齐。
   */
  if (name === 'appearance') renderAppearance();
  if (name === 'dev') safeLoad('dev', loadDev);
  if (name === 'groups') safeLoad('groups', loadGroups);
  if (name === 'reach') safeLoad('reach', loadReach);
  if (name === 'delivery') safeLoad('delivery', loadDelivery);
  if (name === 'roles') {
    safeLoad('roles', loadRoles);
    safeLoad('roles', loadRoster);
    safeLoad('roles', loadPeople);
  }
  if (name === 'identity') safeLoad('identity', loadIdentity);
  if (name === 'media') safeLoad('media', loadMedia);
  if (name === 'notify') safeLoad('notify', loadNotify);
  if (name === 'onebot') safeLoad('onebot', loadOnebot);
  // 纯展示同步：侧栏 / 底栏高亮、面包屑、抽屉收起。不碰任何数据加载。
  syncNav(name);
}

/**
 * 一级按钮和下拉菜单项都走同一套激活逻辑。
 *
 * 用**事件委托**绑在 nav 上，不是逐个 addEventListener。
 * 插件页面（`loadPluginPages`）的按钮是运行时动态创建的吗——
 * 不，动态创建的就是它。页面同步的 `$$('.tab-item')` 那时候还不存在，
 * 逐个绑的方式永远漏掉它们，表现就是「点了骰子战绩没反应」。
 *
 * 委托在祖先元素上，后来加进来的子元素一样能响应。
 */
$('nav')?.addEventListener('click', async (e) => {
  const btn = e.target.closest('.tab[data-tab], .tab-item[data-tab]');
  if (!btn || !btn.isConnected) return;
  if (btn.dataset.tab === location.hash.slice(1)) return; // 点当前页不问
  if (!(await guardCfgDirty())) return;
  activateTab(btn.dataset.tab);
  // 记进地址栏，刷新后还停在这一页，也方便直接分享 /#config
  history.replaceState(null, '', `#${btn.dataset.tab}`);
});

/* ---------------- 分组开合 ---------------- */

/**
 * 分组开合只有一条通路：`initNavChrome` 里给 .tab-parent 绑的手风琴。
 *
 * 这里原本还有一套「点标题弹浮层」的下拉逻辑（`.open` + `menu.hidden`），
 * 和手风琴叠在同一批元素上，靠 CSS 特异性压住其中一套——两边都会写
 * `hidden` 和 `aria-expanded`，改哪边都要先猜另一边，所以整套删掉了。
 * 现在 `.tab-menu` 上的 `hidden` 只是「这是个菜单」的语义标记，
 * 开合状态一律由 `.group-collapsed` 决定（见 style.css 的侧栏段）。
 */

/**
 * 概览页那张「外接协议」卡：补上它一直缺的点击。
 *
 * 卡片自带 `cursor:pointer` 和「点击查看外接协议状态」的 title，但从加进来
 * 就没绑过事件——点了什么都不发生。以前「外接」在侧栏是一级项，用户还能
 * 自己在导航里找到；现在它收进「排查」组，这张卡就是最该能点的入口。
 */
$('#hostStatusCard')?.addEventListener('click', () => {
  activateTab('onebot');
  history.replaceState(null, '', '#onebot');
});

// 支持直接打开 /#config 这类地址
window.addEventListener('hashchange', async () => {
  const name = location.hash.slice(1);
  if (!name) return;
  if (!(await guardCfgDirty())) {
    // 用户选择留下：把地址栏改回去，否则刷新会跑到目标页
    history.replaceState(null, '', `#${activeTabName()}`);
    return;
  }
  activateTab(name);
});

/* ---------------- 概览 ---------------- */

/** 宿主协议状态：概览卡与「外接」页的实时行共用同一份 status 快照 */
const HOST_STATE_TEXT = {
  running: '运行中',
  disabled: '未开启',
  stopped: '已停止',
  'missing-deps': '缺依赖',
  error: '启动失败',
};

function hostStatusTone(state) {
  if (state === 'running') return 'var(--ok)';
  if (state === 'error' || state === 'missing-deps') return 'var(--err)';
  return 'var(--warn)';
}

function hostDot(color) {
  return '<span style="display:inline-block;width:8px;height:8px;border-radius:50%;'
    + `background:${color};margin-right:6px;vertical-align:middle"></span>`;
}

function renderHostOverview(host) {
  const el = $('#c-host');
  if (!el) return;
  const state = host?.state ?? 'disabled';
  const label = HOST_STATE_TEXT[state] ?? state;
  const detail = state === 'running'
    ? `${label} · ${Number(host?.connections ?? 0)} 连接`
    : label;
  el.innerHTML = hostDot(hostStatusTone(state)) + escapeHtml(detail);
  el.title = state === 'running'
    ? `实际监听 ${host?.host ?? '127.0.0.1'}:${host?.port ?? 0}` +
      ` · seq ${host?.seq ?? 0} · 点击查看`
    : escapeHtml(host?.error || '点击查看外接协议');
  el.onclick = () => { location.hash = 'onebot'; };
}

function renderHostLive(host) {
  const el = $('#hostLiveStatus');
  if (!el || !host) return;
  const state = host.state ?? 'disabled';
  const label = HOST_STATE_TEXT[state] ?? state;
  const tr = host.transports ?? {};
  const channels = [tr.ws ? 'WS' : null, tr.sse ? 'SSE' : null, tr.http ? 'HTTP' : null]
    .filter(Boolean).join('/') || '—';
  const text = state === 'running'
    ? `${label} · ${host.host ?? '127.0.0.1'}:${host.port ?? 0}` +
      ` · ${Number(host.connections ?? 0)} 个连接 · ${channels} · seq ${host.seq ?? 0}`
    : label;
  el.innerHTML = hostDot(hostStatusTone(state)) + escapeHtml(text)
    + (host.error ? `<div style="color:var(--err);margin-top:4px">${escapeHtml(host.error)}</div>` : '');
  const hint = $('#hostStateHint');
  if (hint) {
    hint.textContent = state === 'running'
      ? `实时：${label} · ${host.port ?? 0} · ${Number(host.connections ?? 0)} 连接`
      : `实时：${label}`;
  }
}

function renderStatus(s) {
  // 迟到的别的机器人的状态包，直接丢掉
  if (s && s.botId && CURRENT_BOT && s.botId !== CURRENT_BOT) return;
  /**
   * 沙盒接口只在 mock 下注册，真机下点进去只会「读取失败」。
   * 状态包从 SSE 和轮询两条路来，统一在这里按 mock 显隐入口。
   * 当前正停在沙盒页又切回真机时退回概览，别留一个空白页。
   */
  const isMock = Boolean(s?.mock);
  const sandboxBtn = $('.tab-item[data-tab="sandbox"]');
  if (sandboxBtn) sandboxBtn.hidden = !isMock;
  if (!isMock && $('.panel.active')?.id === 'tab-sandbox') activateTab('overview');
  const pill = $('#connPill');
  // 以机器人实例状态为准：mock 模式下没有网关连接，但机器人是「在线」的
  const state = s.state || (s.connected ? 'online' : 'offline');
  const online = state === 'online';
  const starting = state === 'starting';

  // 把最新状态同步回机器人列表，下拉菜单里才不会显示旧状态
  syncBotListState(s.botId, { online, state });

  pill.classList.toggle('online', online);
  pill.classList.toggle('offline', !online && !starting);
  pill.classList.toggle('busy', starting);
  pill.disabled = starting || CONN_BUSY;
  // 失败原因存在 dataset 上，点击时用来弹详情；成功后清掉，免得残留旧错误
  const connErr = state === 'error' ? String(s.error || '').trim() : '';
  if (connErr) pill.dataset.error = connErr;
  else delete pill.dataset.error;

  const connLabel = starting ? '连接中' : online ? '在线' : state === 'error' ? '连接失败' : '离线';
  $('#connText').textContent = connLabel;
  // 手机顶栏只留圆点，色弱用户分不出三个状态；形状在 CSS 里区分，读屏靠这句
  pill.setAttribute('aria-label', `连接状态：${connLabel}${connErr ? `（${connErr}）` : ''}`);
  $('#connAction').textContent = CONN_BUSY ? (online ? '下线中…' : '上线中…') : online ? '下线' : '上线';
  pill.title = online
    ? '点击下线（只断开连接，插件与存档保留）'
    : connErr
      ? `连接失败：${connErr}（点击看详情）`
      : '点击上线';
  $('#connDot').style.background = '';
  $('#botName').textContent = online ? s.botName || '已连接' : '未连接';

  $('#c-conn').textContent = online ? '在线' : state === 'error' ? '连接失败' : '离线';
  // 概览卡是排查的第一站，原因就挂在这儿，不用翻日志
  $('#c-conn').title = connErr || '';
  /** 外接协议状态跟着同一份 5 秒 status 走，概览卡和外接页实时行一起刷 */
  renderHostOverview(s.host);
  renderHostLive(s.host);
  $('#c-uptime').textContent = fmtDuration(s.uptimeMs);
  $('#c-cred').textContent = s.credentialExpiresIn
    ? `${Math.floor(s.credentialExpiresIn / 60)} 分`
    : '-';
  $('#c-mem').textContent = `${s.memoryMB} MB`;
  $('#c-recv').textContent = s.counters.recv;
  $('#c-sent').textContent = s.counters.sent;
  $('#c-cmd').textContent = s.counters.commands;
  const blocked =
    (s.counters.dedup ?? 0) +
    (s.counters.limited ?? 0) +
    (s.counters.rejected ?? 0) +
    (s.counters.gated ?? 0) +
    (s.counters.ignored ?? 0);
  $('#c-err').textContent = `${s.counters.errors} / ${blocked}`;

  /**
   * E3：dry 出站截获。开着时不真发、只记下本来会发什么，点一下切换。
   * 只影响本进程内建插件；外部子进程插件走 NDJSON，不经过 outbound。
   */
  const dryEl = $('#c-dry');
  if (dryEl) {
    const on = Boolean(s.dry?.on);
    dryEl.textContent = on ? `开 · ${s.dry?.recent?.length ?? 0} 条` : '关';
    dryEl.style.cursor = 'pointer';
    dryEl.onclick = async () => {
      try {
        const r = await api('/api/dry', { method: 'POST', body: JSON.stringify({ on: !on }) });
        if (r?.ok) toast(r.on ? 'dry 模式已开：消息不会真发' : 'dry 模式已关');
        else toast(r?.error || '切换失败');
      } catch {
        toast('切换失败：连不上面板接口');
      }
    };
  }

  $('#i-botid').textContent = s.botId || '-';
  $('#i-gw').textContent = s.gatewayUrl || '-';
  $('#i-session').textContent = shortId(s.sessionId);
  $('#i-intents').textContent = s.intents;
  $('#i-prefix').textContent = s.prefix;
  $('#i-reconn').textContent = s.reconnectCount;
  const evEl = $('#i-events');
  if (evEl) {
    if (!s.events || !s.events.length) {
      evEl.innerHTML = '<span style="color:var(--warn)">一条都没收到</span>';
    } else {
      evEl.textContent = s.events.map((e) => `${e.name}×${e.count}`).join('  ');
    }
  }
  $('#i-node').textContent = `${s.node} (${s.platform})`;
  // 框架版本：status 里直接带，不用等用户点「检查更新」
  if (s.version) { SELF_VERSION = String(s.version); $('#updCurrent').textContent = s.version; }

  /**
   * 闸状态跟着每 2 秒的 status 一起刷。
   *
   * 不单独开一个轮询接口：暂停是紧急操作，如果面板要等用户点进某一页
   * 才去查，「原来还暂停着」就会拖很久才被发现。
   */
  renderGate(s.gate);

  const body = $('#chatBody');
  if (!s.chats?.length) {
    body.innerHTML = `<tr><td colspan="4" class="empty">暂无活跃会话${emptyAction('去发消息', 'go-send')}</td></tr>`;
  } else {
    body.innerHTML = s.chats.map((c) => `
      <tr>
        <td title="${escapeHtml(c.id)}">${labelWithId(c.name, c.id)}</td>
        <td>${c.kind === 'group' ? '群聊' : c.kind === 'c2c' ? '私聊' : c.kind}</td>
        <td class="num">${c.count}</td>
        <td>${fmtAgo(c.last)}</td>
      </tr>`).join('');
  }
  updateStatusStrip(s);
  updateMeters(s);
}

/** 上一次看到的进程实例标识，用来判断服务是不是重启过 */
let lastInstanceId = '';

async function pollStatus() {
  try {
    const d = await api('/api/status');
    /**
     * 进程重启 ⇒ 页面令牌全部重新生成、会话也全失效。
     * 已打开的插件页 iframe 手里还是旧令牌，接下来每个请求都会被判成跨站（403），
     * 用户看到的就是「切过去先红一下，等一会儿才好」。
     *
     * 这里一发现实例换了就立刻刷新令牌并重载 iframe，不必等兜底轮询。
     */
    const iid = String(d?.instanceId || '');
    if (lastInstanceId && iid && iid !== lastInstanceId) {
      refreshPageTokens();
    }
    lastInstanceId = iid;
    renderStatus(d);
  } catch (e) {
    $('#connText').textContent = '面板断开';
    $('#connPill').className = 'status-pill offline';
  }
}

/* 上下线按钮：只断/连网关，不卸载插件、不清存档 */
$('#connPill').addEventListener('click', async () => {
  if (CONN_BUSY) return;
  const botId = CURRENT_BOT || BOTS[0]?.id;
  if (!botId) return;

  const pill = $('#connPill');
  const online = pill.classList.contains('online');
  /**
   * 连接失败时先给原因，别直接又去重试——用户点这一下想知道的是「为什么」。
   * 手机上顶栏只露一个圆点，这里是唯一能看到原因的地方。
   */
  if (!online && pill.dataset.error) {
    const choice = await askDialog({
      title: '连接失败',
      message: pill.dataset.error,
      actions: [
        { label: '关闭', value: 'cancel' },
        { label: '查看日志', value: 'logs' },
        { label: '重新上线', value: 'retry', kind: 'primary' },
      ],
    });
    if (choice === 'logs') { activateTab('logs'); return; }
    if (choice !== 'retry') return;
  }

  const action = online ? 'offline' : 'online';

  CONN_BUSY = true;
  $('#connAction').textContent = online ? '下线中…' : '上线中…';
  $('#connPill').disabled = true;

  try {
    const r = await api(`/api/bots/${encodeURIComponent(botId)}/${action}`, {
      method: 'POST',
      body: '{}',
    });
    if (r?.state === 'error') throw new Error(r.error || '连接失败');
  } catch (e) {
    alert(`${online ? '下线' : '上线'}失败：${e.message}`);
  } finally {
    CONN_BUSY = false;
    $('#connPill').disabled = false;
    await pollStatus();
    await loadBots();
  }
});

$('#btnReconnect').addEventListener('click', async (e) => {
  e.target.disabled = true;
  try { await api('/api/gateway/reconnect', { method: 'POST' }); }
  catch (err) { alert('重连失败: ' + err.message); }
  finally { setTimeout(() => { e.target.disabled = false; pollStatus(); }, 1200); }
});

/* ---------------- 后台服务 ---------------- */

async function loadServices() {
  const wrap = $('#serviceList');
  if (!wrap) return;
  try {
    const d = await api('/api/services');
    const list = d.services || [];
    if (!list.length) {
      wrap.innerHTML = `<div class="empty">没有启用任何后台服务${emptyAction('刷新', 'refresh-services')}</div>`;
      return;
    }
    wrap.innerHTML = list
      .map(
        (s) => `
      <div class="service-item">
        <span class="service-dot ${s.state === 'running' ? 'ok' : s.state === 'error' ? 'bad' : ''}"></span>
        <span class="service-name">${escapeHtml(s.label || s.name)}</span>
        <span class="service-detail">${escapeHtml(s.detail || '')}</span>
      </div>`,
      )
      .join('');
  } catch (e) {
    wrap.innerHTML = `<div class="empty">加载失败: ${escapeHtml(e.message)}</div>`;
  }
}

/* ---------------- 框架版本与更新 ---------------- */

let pendingUpdate = null;

/** beta 订阅开关：即改即存（和发图兼容一样，纯配置、不影响连接） */
async function loadUpdateChannel() {
  const box = $('#updChannelBeta');
  if (!box) return;
  try {
    const cfg = await api('/api/config');
    box.checked = cfg?.update?.channel === 'beta';
  } catch {
    // 读不到就按默认 stable 显示，不打断面板
  }
}

$('#updChannelBeta')?.addEventListener('change', async (e) => {
  const on = e.target.checked;
  try {
    await api('/api/config', {
      method: 'PUT',
      body: JSON.stringify({ update: { channel: on ? 'beta' : 'stable' } }),
    });
    // 切完渠道立刻重查一次，让用户马上看到差异
    checkFrameworkUpdate();
  } catch (err) {
    e.target.checked = !on;
    const msg = $('#updMsg');
    if (msg) msg.textContent = '渠道切换失败：' + err.message;
  }
});

async function checkFrameworkUpdate() {
  const btn = $('#btnCheckUpdate');
  const msg = $('#updMsg');
  btn.disabled = true;
  msg.textContent = '正在检查…';
  try {
    const d = await api('/api/update/check');
    $('#updCurrent').textContent = d.current || '-';
    if (!d.ok) {
      msg.textContent = '检查失败：' + (d.error || '未知错误');
      // 上一次检查如果留下了「立即更新」按钮，这次失败必须收掉——
      // 否则用户会对着一个指向未知版本的按钮点下去
      $('#btnApplyUpdate').hidden = true;
      pendingUpdate = null;
      return;
    }
    if (!d.hasUpdate) {
      /**
       * 磁盘上已经是新版、但进程还在跑旧代码。
       *
       * 这时候说「已是最新」会让人以为更新没成功——明明行为还是旧的。
       * 该做的是重启，不是再点一次「检查更新」。
       */
      if (d.needsRestart) {
        msg.innerHTML =
          `代码已更新到 <b>v${escapeHtml(d.current)}</b>，但程序还在跑更新前的版本。<br>` +
          '<b>重启程序后新版本才会生效</b>（配置、存档、插件都不受影响）。';
      } else {
        msg.textContent = `已是最新版本 v${d.current}`;
      }
      $('#btnApplyUpdate').hidden = true;
      pendingUpdate = null;
      return;
    }
    pendingUpdate = d;
    msg.innerHTML =
      `发现新版本 <b>v${escapeHtml(d.latest)}</b>` +
      (d.channel === 'beta' ? ' <span class="beta-tag">Beta</span>' : '') +
      (d.publishedAt ? `（${escapeHtml(d.publishedAt.slice(0, 10))}）` : '') +
      '<br>更新只替换代码目录，配置 / 存档 / 日志 / 插件都不会动。';
    $('#btnApplyUpdate').hidden = false;
  } catch (e) {
    msg.textContent = '检查失败：' + e.message;
  } finally {
    btn.disabled = false;
  }
}

$('#btnCheckUpdate').addEventListener('click', checkFrameworkUpdate);

$('#btnApplyUpdate').addEventListener('click', async (e) => {
  if (!pendingUpdate) return;
  const ok = await confirmDialog({
    title: `更新到 v${pendingUpdate.latest}`,
    message:
      `当前版本 <b>v${pendingUpdate.current}</b>，将更新到 <b>v${pendingUpdate.latest}</b>。<br><br>` +
      '只替换 <code>src/ web/ test/ docs/</code> 等代码目录，' +
      '<b>配置、存档、日志、插件都不会动</b>，更新前还会自动备份到 <code>data/backups/</code>。<br><br>' +
      '更新完成后需要<b>手动重启程序</b>才会生效。',
    okText: '确认更新',
  });
  if (!ok) return;

  e.target.disabled = true;
  const msg = $('#updMsg');
  msg.textContent = '正在下载并替换…（可能需要几十秒）';
  try {
    const r = await api('/api/update/apply', { method: 'POST', body: '{}' });
    msg.innerHTML =
      `<b>已更新 v${escapeHtml(r.from)} → v${escapeHtml(r.to)}</b>，` +
      `备份在 <code>${escapeHtml(r.backup || '')}</code>。<br>` +
      '<b>请关闭程序后重新启动，新版本才会生效。</b>';
    $('#btnApplyUpdate').hidden = true;
  } catch (err) {
    msg.textContent = '更新失败：' + err.message + '（代码已自动还原）';
    e.target.disabled = false;
  }
});

/* ---------------- 关闭程序 ---------------- */

$('#btnShutdown')?.addEventListener('click', async () => {
  const ok = await confirmDialog({
    title: '关闭机器人程序',
    message:
      '确定要关闭吗？\n\n' +
      '机器人会从 QQ 下线，正在进行的对话会中断。\n' +
      '存档、权限、主动消息额度都会保存，不会丢数据。\n\n' +
      '<b>需要重新运行 node src/main.js 才能恢复。</b>',
    okText: '关闭程序',
    danger: true,
  });
  if (!ok) return;

  const btn = $('#btnShutdown');
  btn.disabled = true;
  btn.style.opacity = '.5';

  try {
    await api('/api/shutdown', { method: 'POST', body: '{}' });
  } catch {
    // 进程退出时连接会断，请求报错属于正常现象，不用提示
  }

  // 盖一个「已关闭」的提示，免得用户对着不动的界面猜
  $('#modalTitle').textContent = '程序已关闭';
  $('#modalBody').innerHTML =
    '机器人已经停止，这个页面可以关掉了。\n\n' +
    '要重新启动，在 <b>bot</b> 目录再运行一次 <b>node src/main.js</b>，' +
    '或用 <b>start.bat</b>。';
  $('#modalOk').hidden = true;
  $('#modalCancel').hidden = true;
  $('#modalMask').hidden = false;
});

$('#btnRefreshCred').addEventListener('click', async (e) => {
  e.target.disabled = true;
  try { await api('/api/credential/refresh', { method: 'POST' }); alert('凭证已刷新'); }
  catch (err) { alert('刷新失败: ' + err.message); }
  finally { e.target.disabled = false; }
});

/* ---------------- 暂停闸 ---------------- */

/** 最近一次拿到的闸状态。按钮要靠它判断「现在点下去是开还是关」 */
let LAST_GATE = null;

/**
 * 画闸状态。
 *
 * 按钮文案跟着状态走（「暂停」/「放开」），而不是固定文案 + 一个指示灯——
 * 指示灯那种设计，用户点之前得先抬头看灯，点错了还要再点一次。
 */
function renderGate(gate) {
  LAST_GATE = gate ?? null;
  const el = $('#gateState');
  const bg = $('#btnGateGlobal');
  const bb = $('#btnGateBot');
  if (!el || !bg || !bb) return;

  const g = gate?.global ?? {};
  const b = gate?.bot ?? {};

  bg.textContent = g.paused ? '放开全局' : '全局暂停';
  bg.classList.toggle('primary', Boolean(g.paused));
  bb.textContent = b.paused ? '放开这只鸟' : '暂停这只鸟';
  bb.classList.toggle('primary', Boolean(b.paused));

  const why = [];
  if (g.paused) why.push(`全局已暂停${g.reason ? `（${g.reason}）` : ''}`);
  if (b.paused) why.push(`这只鸟已暂停${b.reason ? `（${b.reason}）` : ''}`);

  if (why.length) {
    el.innerHTML = `<b style="color:var(--warn-text)">${escapeHtml(why.join(' · '))}</b>`;
    el.title = '暂停期间消息照样进账本，恢复后能补看';
  } else {
    el.textContent = '运行中';
    el.title = '';
  }
}

async function setGate(scope, paused) {
  try {
    await api('/api/gate', { method: 'POST', body: JSON.stringify({ scope, paused }) });
    /**
     * 本地先翻转，不等下一次 status 推送。
     * status 是 2 秒一轮，点完等两秒才变，用户会以为没点上、再点一次，
     * 结果又翻回去了——这种「点了没反应」最容易被当成 bug。
     */
    if (LAST_GATE) {
      const k = scope === 'global' ? 'global' : 'bot';
      renderGate({ ...LAST_GATE, [k]: { ...(LAST_GATE[k] ?? {}), paused } });
    }
  } catch (e) {
    alert(`操作失败: ${e.message}`);
  }
}

$('#btnGateGlobal')?.addEventListener('click', () => {
  setGate('global', !LAST_GATE?.global?.paused);
});

$('#btnGateBot')?.addEventListener('click', () => {
  setGate('bot', !LAST_GATE?.bot?.paused);
});

$('#btnSend').addEventListener('click', async (e) => {
  const scene = $('#sendScene').value;
  const target = $('#sendTarget').value.trim();
  const content = $('#sendContent').value.trim();
  const hint = $('#sendHint');
  if (!target || !content) { hint.textContent = '请填写目标和内容'; return; }
  e.target.disabled = true;
  try {
    await api('/api/send', { method: 'POST', body: JSON.stringify({ scene, target, content }) });
    hint.textContent = '已发送';
    $('#sendContent').value = '';
  } catch (err) {
    hint.textContent = '发送失败: ' + err.message;
  } finally { e.target.disabled = false; }
});

/* ---------------- 配置 ---------------- */

function fillForm(c) {
  const f = $('#cfgForm');
  f.appId.value = c.appId || '';
  f.appSecret.value = '';
  f.appSecret.placeholder = c.appSecretSet ? '已设置，留空则不修改' : '请输入 AppSecret';
  f.baseUrl.value = c.baseUrl || '';
  f.commandPrefix.value = c.commandPrefix || '/';
  f.connectionMode.value = c.connection?.mode || 'websocket';

  owners = [...(c.owners || [])];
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
  if (safeBox) safeBox.checked = c.plugins?.safeMode === true;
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

const INTENTS = [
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

const KNOWN_MASK = INTENTS.reduce((m, it) => m | (1 << it.bit), 0);

function intentValueOf(bit) {
  return 1 << bit;
}

function renderIntents() {
  const tick = `<span class="tick"><svg viewBox="0 0 12 12" fill="none" aria-hidden="true">
          <path d="M2 6.2 4.6 8.8 10 3.4" stroke="currentColor" stroke-width="1.8"
                stroke-linecap="round" stroke-linejoin="round"/></svg></span>`;

  for (const group of ['chat', 'guild']) {
    const box = $(group === 'chat' ? '#intentGroupChat' : '#intentGroupGuild');
    box.innerHTML = INTENTS.filter((it) => it.group === group)
      .map(
        (it) => `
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
        </label>`,
      )
      .join('');
  }

  $$('#intentGroupChat input[type=checkbox], #intentGroupGuild input[type=checkbox]').forEach((cb) => {
    cb.addEventListener('change', () => {
      if ($('#intentsAdvanced').checked) return; // 高级模式下不联动
      updateIntentsValue();
    });
  });
}

/** 最后一次「加载 / 应用」的 intents 值。用来判断有没有未应用的改动 */
let intentsApplied = null;

/** 从数值反推勾选状态 */
function setIntents(value) {
  const v = Number(value) || 0;
  intentsApplied = v;
  const unknown = v & ~KNOWN_MASK;

  $$('#intentGroupChat input[type=checkbox], #intentGroupGuild input[type=checkbox]').forEach((cb) => {
    const bit = Number(cb.dataset.bit);
    cb.checked = Boolean(v & (1 << bit));
  });

  // 含未知位（比如官方新加的事件），自动切到高级模式，避免静默丢配置
  const adv = unknown !== 0;
  $('#intentsAdvanced').checked = adv;
  const advRow = $('#intentsAdvRow');
  if (advRow) advRow.hidden = !adv;
  $('#intentsManual').value = v;
  $('#intentsValue').textContent = v;
  renderIntentSummary(v, adv);
  renderIntentsDirty();
}

/** 由勾选状态算出数值 */
function updateIntentsValue() {
  let v = 0;
  $$('#intentGroupChat input[type=checkbox], #intentGroupGuild input[type=checkbox]').forEach((cb) => {
    if (cb.checked) v += 1 << Number(cb.dataset.bit);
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
function intentsDirty() {
  return Number($('#cfgForm').intents.value) !== intentsApplied;
}

function renderIntentsDirty() {
  const dirty = intentsDirty();
  const btn = $('#intentsApply');
  if (btn) btn.disabled = !dirty;
  const st = $('#intentsStatus');
  if (!st) return;
  if (dirty) {
    st.textContent = '有改动未应用（会重连一次）';
    st.style.color = 'var(--warn-text)';
  } else if (st.textContent.startsWith('有改动')) {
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
async function applyIntents() {
  const tip = $('#cfgMsgTop');
  const local = $('#intentsStatus');
  const btn = $('#intentsApply');
  const v = Number($('#cfgForm').intents.value) || 0;
  if (btn) btn.disabled = true;
  if (tip) tip.textContent = '正在应用事件订阅（会重连）…';
  if (local) { local.textContent = '正在应用…'; local.style.color = 'var(--muted)'; }
  try {
    await api('/api/config', {
      method: 'PUT',
      body: JSON.stringify({ intents: v }),
    });
    intentsApplied = v;
    if (tip) {
      tip.textContent = `已生效（intents=${v}），网关正在重连`;
      setTimeout(() => {
        if (tip.textContent.startsWith('已生效')) tip.textContent = '';
      }, 4000);
    }
    if (local) {
      local.textContent = `已生效（${v}），网关重连中`;
      local.style.color = 'var(--ok)';
      setTimeout(() => {
        if (local.textContent.startsWith('已生效')) local.textContent = '';
      }, 6000);
    }
  } catch (e) {
    if (tip) tip.textContent = '应用失败: ' + e.message;
    if (local) { local.textContent = '应用失败：' + e.message; local.style.color = 'var(--err)'; }
    if (btn) btn.disabled = false;
  }
}

function renderIntentSummary(v, advanced) {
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

function bindIntentsUI() {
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
      if (advRow) advRow.hidden = true;
      $$('#intentGroupChat input[type=checkbox], #intentGroupGuild input[type=checkbox]').forEach((cb) => {
        cb.checked = bits.includes(Number(cb.dataset.bit));
      });
      updateIntentsValue();
    });
  });

  $('#intentsAdvanced').addEventListener('change', (e) => {
    const on = e.target.checked;
    const advRow = $('#intentsAdvRow');
    if (advRow) advRow.hidden = !on;
    if (on) {
      // 进入高级模式时，用当前勾选结果作为起点
      let v = 0;
      $$('#intentGroupChat input[type=checkbox], #intentGroupGuild input[type=checkbox]').forEach((cb) => {
        if (cb.checked) v += 1 << Number(cb.dataset.bit);
      });
      $('#intentsManual').value = v;
      $('#intentsValue').textContent = v;
    } else {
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

async function loadConfig() {
  try {
    fillForm(await api('/api/config'));
  } catch (e) {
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
async function refreshInstances() {
  const body = $('#instancesBody');
  if (!body) return;
  let data;
  try {
    data = await api('/api/instances');
  } catch (e) {
    body.innerHTML = `<tr><td colspan="5" class="empty">读不到实例表：${escapeHtml(e.message)}</td></tr>`;
    return;
  }
  const list = Array.isArray(data?.instances) ? data.instances : [];
  if (!list.length) {
    body.innerHTML = '<tr><td colspan="5" class="empty">没有实例记录</td></tr>';
  } else {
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
  if (!btn) return;
  const appId = btn.dataset.clear;
  const ok = await confirmDialog({
    title: '清掉这条实例记录？',
    message: `AppID <b>${escapeHtml(appId)}</b> 的占用记录会被删除。<br><br>
      只有确认那个进程<b>已经不在跑了</b>才能清。如果它其实还活着，清掉之后两个进程会用同一个 AppID 连网关，互相踢下线。`,
    okText: '清掉',
    danger: true,
  });
  if (!ok) return;
  try {
    await api('/api/instances/clear', { method: 'POST', body: JSON.stringify({ appId }) });
    refreshInstances();
  } catch (err) {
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
  if (tip) tip.textContent = '正在应用…';
  try {
    await api('/api/config', {
      method: 'PUT',
      body: JSON.stringify({ media: { placeholderSpace: on } }),
    });
    if (tip) {
      tip.textContent = on ? '已生效：发图会带空格' : '已生效：恢复干净图';
      setTimeout(() => {
        if (tip.textContent.startsWith('已生效')) tip.textContent = '';
      }, 4000);
    }
  } catch (err) {
    // 没保存成功就把勾选退回去，别让用户以为已经开了
    e.target.checked = !on;
    if (tip) tip.textContent = '应用失败: ' + err.message;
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
function collectAutoPayload(f) {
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

let autoSaveTimer = null;
function bindAutoSave() {
  const form = $('#cfgForm');
  if (!form) return;

  /**
   * 拦住「回车提交」：凭证区填到一半按回车就会把这半截 AppID 存下去，
   * 而保存凭证还会触发重连。其它字段都是即改即存，回车没有任何理由提交表单。
   */
  form.addEventListener('keydown', (e) => {
    if (e.key !== 'Enter') return;
    const t = e.target;
    if (t.tagName === 'INPUT' && t.type !== 'checkbox' && t.type !== 'radio') e.preventDefault();
  });
  const locked = (el) =>
    Boolean(el.closest('[data-cfg="creds"]')) || Boolean(el.closest('.intents-block'));

  form.addEventListener('change', (e) => {
    const el = e.target;
    if (!el?.name || locked(el)) return;
    if (autoSaveTimer) clearTimeout(autoSaveTimer);
    // 500ms 合并连点：勾一串开关只存一次
    autoSaveTimer = setTimeout(async () => {
      autoSaveTimer = null;
      try {
        await api('/api/config', { method: 'PUT', body: JSON.stringify(collectAutoPayload(form)) });
        toast('已生效', 'ok');
      } catch (err) {
        toast('保存失败：' + (err?.message || err), 'error');
      }
    }, 500);
  });
}

$('#cfgForm').addEventListener('submit', async (e) => {
  e.preventDefault();
  if (await saveCfgForm()) {
    const msg = $('#cfgMsgTop');
    setTimeout(() => { if (msg) msg.textContent = ''; }, 4000);
  }
});

/**
 * 保存配置页表单。手动点「保存凭证」和扫码拿到新凭证后都走这里，
 * 保证「填进输入框」和「真正落盘」是同一条路径，不出现两套逻辑分叉。
 *
 * fromQr=true 时凭据刚刚失效（旧 AppSecret 已被扫码重置），消息要交给
 * tryOnlineAfterQr() 收尾，所以这里不设「4 秒后清空」。
 */
async function saveCfgForm({ fromQr = false } = {}) {
  const f = $('#cfgForm');
  if (!f) return false;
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
    intents: intentsApplied ?? Number(f.intents.value),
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
  if (btn) btn.disabled = true;
  $('#cfgMsgTop').textContent = '保存中…';
  try {
    const r = await api('/api/config', { method: 'PUT', body: JSON.stringify(payload) });
    // 后端在填完 AppID / AppSecret 后会把占位名换成官方昵称，这里同步显示
    const renamed = r?.name && r.name !== botById(CURRENT_BOT)?.name;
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
    intentsApplied = Number(payload.intents) || 0;
    renderIntentsDirty();
    // 提示到此为止：凭证已落盘，再挂着「点保存设置」就是误导
    resetQr();
    clearCfgDirty();
    await loadBots();
    await pollStatus();
    return true;
  } catch (err) {
    $('#cfgMsgTop').textContent = '保存失败: ' + err.message;
    return false;
  } finally {
    if (btn) btn.disabled = false;
  }
}

/**
 * 扫码换凭证后尝试上线。
 *
 * 旧密钥在拿到新凭证那一刻就作废了，网关可能还挂着用旧票据建立的连接，
 * 所以先下线清掉旧连接和实例锁，再用新凭证上线（offline 在已离线时是空操作）。
 * 上线失败不吞：后端给的 error 写回凭证区消息，状态区也会同步刷新。
 */
async function tryOnlineAfterQr() {
  const msg = $('#cfgMsgTop');
  const ok = await bringBotOnline();
  if (msg) {
    msg.textContent = ok
      ? '凭证已保存，机器人已上线'
      : '凭证已保存，但上线失败（详见状态区）';
    const text = msg.textContent;
    setTimeout(() => { if (msg.textContent === text) msg.textContent = ''; }, 6000);
  }
  return ok;
}

/**
 * 让当前（或第一只）机器人重新上线：先下线清掉旧票据连接和实例锁，再上线。
 * 配置页扫码、首次引导都走这里——上线结果由调用方决定怎么显示。
 * 返回 true/false，不吞错误（细节在状态区 / 机器人 error 字段里）。
 */
async function bringBotOnline() {
  const botId = CURRENT_BOT || BOTS[0]?.id;
  if (!botId) return false;
  const id = encodeURIComponent(botId);
  try {
    await api(`/api/bots/${id}/offline`, { method: 'POST', body: '{}' });
  } catch { /* 本来就离线，忽略 */ }
  try {
    const r = await api(`/api/bots/${id}/online`, { method: 'POST', body: '{}' });
    if (r?.state === 'error' || r?.online === false) {
      throw new Error(r?.error || '连接失败');
    }
    await pollStatus();
    await loadBots();
    return true;
  } catch (e) {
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
const TOUR_STEPS = [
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

const TOUR_FLAG = 'roost_tour_done';

/** 定位到元素后画一个高亮框 + 说明卡 */
function drawTourStep(step, index, total, onNext, onDone) {
  const target = document.querySelector(step.sel);
  /** 锚点不在（面板改版 / 这页没渲染）就跳过这一步，别把导览卡死 */
  if (!target) { onNext(); return; }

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
    if (index + 1 === total) onDone(false);
    else onNext();
  });

  document.body.appendChild(box);
  document.body.appendChild(card);
}

/** 走一遍导览。已看过 / 点过「不再提示」就不再出现 */
function maybeStartTour() {
  try {
    if (localStorage.getItem(TOUR_FLAG) === '1') return;
    let i = 0;
    const done = () => localStorage.setItem(TOUR_FLAG, '1');
    const step = () => {
      if (i >= TOUR_STEPS.length) return done();
      drawTourStep(TOUR_STEPS[i], i, TOUR_STEPS.length, () => { i += 1; step(); }, done);
    };
    /** 等一帧，让凭证弹层先关掉，否则定位算在弹层后面 */
    setTimeout(step, 120);
  } catch (e) {
    /** 导览只是锦上添花，任何异常都不该影响面板启动 */
    console.warn('[tour] 起不来：', e && e.message ? e.message : e);
  }
}

/**
 * 首次引导：只提交 AppID / AppSecret（后端是增量保存，其它字段不动），
 * 然后上线。二维码扫完后也走这里，和手填共用同一条落盘路径。
 */
async function saveSetupCredentials(appId, appSecret, tipEl) {
  if (!appId || !appSecret) {
    if (tipEl) tipEl.textContent = 'AppID 和 AppSecret 都要填';
    return false;
  }
  try {
    const r = await api('/api/config', {
      method: 'PUT',
      body: JSON.stringify({ appId, appSecret }),
    });
    if (r?.name && botById(CURRENT_BOT)) {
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
    if (ok) maybeStartTour();
    return ok;
  } catch (e) {
    if (tipEl) { tipEl.hidden = false; tipEl.textContent = '保存失败：' + errText(e); }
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
function setupNeeded() {
  const bot = botById(CURRENT_BOT) || BOTS[0];
  // 全新安装：main 机器人配置在，但没有 AppID → 需要引导
  return Boolean(bot) && !bot.appId;
}

// 引导弹层显示期间锁住背景滚动，关掉时恢复原值
let setupBodyOverflow = null;
let setupBodyPadRight = null;

function showSetup() {
  const mask = $('#setupMask');
  if (!mask) return;
  mask.hidden = false;
  /*
   * 滚轮落在遮罩（弹层以外的半透明区域）时，浏览器会去滚后面的面板。
   * 锁住 body 从根上掐断这种穿透；滚动条消失会让页面变宽，补一段 padding
   * 免得弹层位置跟着跳。原值在 hideSetup() 里还原。
   */
  if (setupBodyOverflow === null) {
    setupBodyOverflow = document.body.style.overflow;
    setupBodyPadRight = document.body.style.paddingRight;
    const gap = window.innerWidth - document.documentElement.clientWidth;
    if (gap > 0) document.body.style.paddingRight = `${gap}px`;
    document.body.style.overflow = 'hidden';
  }
  // 已有凭证的提示语按是否有 bot 调整
  const lead = $('#setupLead');
  if (lead) {
    lead.textContent = '还没有连接凭证。扫码最省事（手机 QQ 扫一下就有 AppID / AppSecret），'
      + '也可以手动填。配置好会自动保存并尝试上线。';
  }
}

function hideSetup() {
  resetQr();
  const mask = $('#setupMask');
  if (mask) mask.hidden = true;
  if (setupBodyOverflow !== null) {
    document.body.style.overflow = setupBodyOverflow;
    document.body.style.paddingRight = setupBodyPadRight;
    setupBodyOverflow = null;
    setupBodyPadRight = null;
  }
}

function skipSetup() {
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
function renderSetupHint() {
  const old = $('#setupHint');
  if (!setupNeeded()) { old?.remove(); return; }
  if (old) return;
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

function markSetupDone(message) {
  // 配置已落盘，appId 会随 loadBots() 更新，setupNeeded() 自然不再成立
  const lead = $('#setupLead');
  if (lead) lead.textContent = '✓ ' + message;
  const err = $('#setupErr');
  if (err) err.hidden = true;
  // 成功后清掉输入框里的密钥，别留在 DOM 里
  const secret = $('#setupSecret');
  if (secret) secret.value = '';
  /*
   * 以前这里 setTimeout(hideSetup, 1200) 自动关弹层——用户还没看清
   * 「已上线」就被弹走，也没机会用第 2 步设公网访问。现在停在成功态，
   * 由用户自己点「完成，进入面板」才关。
   */
  const done = $('#setupDone');
  if (done) done.focus();
}

function bindSetup() {
  // 手填保存
  $('#setupCredSave')?.addEventListener('click', async () => {
    const appId = $('#setupAppId')?.value.trim();
    const secret = $('#setupSecret')?.value.trim();
    const err = $('#setupErr');
    if (!appId || !secret) {
      if (err) { err.textContent = '请先填 AppID 和 AppSecret'; err.hidden = false; }
      return;
    }
    const btn = $('#setupCredSave');
    if (btn) {
      btn.disabled = true;
      btn.dataset.label = btn.textContent;
      btn.textContent = '保存中…';
    }
    // 校验要等网关回话，一两秒里界面什么都不动，用户会以为没点上
    if (err) { err.hidden = false; err.textContent = '正在校验凭证…'; }
    const ok = await saveSetupCredentials(appId, secret, err);
    if (btn) {
      btn.disabled = false;
      if (btn.dataset.label) btn.textContent = btn.dataset.label;
    }
    if (ok) markSetupDone('凭证已保存，机器人已上线。可以进入面板了。');
  });

  // 扫码
  $('#setupQrStart')?.addEventListener('click', () => startQr('setup'));

  // 公网选项显隐
  $('#setupPublic')?.addEventListener('change', (e) => {
    const fields = $('#setupPublicFields');
    if (fields) fields.hidden = !e.target.checked;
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
    if (btn) btn.disabled = true;
    if (err) err.hidden = true;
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
      if (access) access.value = '';
      const passInput = $('#setupLoginPassword');
      if (passInput) passInput.value = '';
    } catch (e) {
      if (err) { err.textContent = '保存失败：' + errText(e); err.hidden = false; }
    } finally {
      if (btn) btn.disabled = false;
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
async function loadNotify() {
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
  } catch (e) {
    $('#notifyMsg').textContent = '读取配置失败: ' + e.message;
  }
}

/** 通知表单 → 保存载荷。测试邮件也走这一份，避免两处各写一遍字段 */
function notifyPayload(f) {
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
async function saveNotifyForm({ silent = false } = {}) {
  const f = $('#notifyForm');
  if (!f) return false;
  const btn = f.querySelector('button[type=submit]');
  if (btn) btn.disabled = true;
  if (!silent) $('#notifyMsg').textContent = '保存中…';
  try {
    await api('/api/notify', { method: 'PUT', body: JSON.stringify(notifyPayload(f)) });
    if (!silent) {
      $('#notifyMsg').textContent = '已保存，立即生效（不用重启）';
      setTimeout(() => ($('#notifyMsg').textContent = ''), 4000);
    }
    await loadNotify();
    return true;
  } catch (err) {
    $('#notifyMsg').textContent = '保存失败: ' + err.message;
    return false;
  } finally {
    if (btn) btn.disabled = false;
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
  } catch (err) {
    $('#notifyTestMsg').textContent = '发送失败：' + err.message;
  } finally {
    btn.disabled = false;
  }
});

/* ---------------- 插件注册的面板页面 ---------------- */

/**
 * 把插件注册的页面挂到标签栏上。
 *
 * 每次插件列表刷新都重跑一遍：插件装了/卸了/重载了，页面也跟着变。
 * 已存在的标签不重建，避免正在看的页面被刷掉。
 */
async function loadPluginPages() {
  let list = [];
  try {
    list = await api('/api/pages');
  } catch {
    return; // 拿不到就不显示，不影响其它页
  }

  const nav = $('#pluginPageItems');
  const main = $('main');
  if (!nav || !main) return;

  const wanted = new Set(list.map((p) => `page:${p.key}`));

  /**
   * 先记住当前停在哪一页，再去删失效的插件面板。
   *
   * 原实现是在函数末尾才读 $('.panel.active')，但那一页可能刚被下面的
   * .panel[data-plugin-page] 清理删掉了 —— 读到 null，「插件卸载后回退概览」
   * 就永远不成立；activateTab() 不跑，syncNav() 也不跑，面包屑还停在旧页名，
   * 内容区则整个空着。这是 HEAD 就有的 bug，不是 2026-11-06 重构引入的。
   */
  const activeId = $('.panel.active')?.id?.replace(/^tab-/, '') ?? '';

  // 去掉已经不存在的
  $$('.tab-item[data-plugin-page]').forEach((b) => {
    if (!wanted.has(b.dataset.tab)) b.remove();
  });
  $$('.panel[data-plugin-page]').forEach((p) => {
    if (!wanted.has(p.dataset.tab)) p.remove();
  });

  for (const p of list) {
    const tabName = `page:${p.key}`;
    if ($$('.tab-item').some((b) => b.dataset.tab === tabName)) continue;

    const btn = document.createElement('button');
    btn.className = 'tab-item';
    btn.dataset.tab = tabName;
    btn.dataset.pluginPage = p.key;
    btn.textContent = p.label;
    btn.title = `来自插件 ${p.pluginId}`;
    nav.appendChild(btn);

    const sec = document.createElement('section');
    sec.className = 'panel';
    sec.id = `tab-${tabName}`;
    sec.dataset.pluginPage = p.key;
    sec.dataset.tab = tabName;

    const frame = document.createElement('iframe');
    frame.className = 'plugin-page';
    frame.title = p.label;
    /**
     * 只给脚本、表单和弹窗，**不给 allow-same-origin**。
     *
     * 以前这两个都开，注释自己都写着「等于没有隔离」——因为确实没有：
     * 同源意味着插件页能读 parent.document 和 localStorage，而 localStorage
     * 里存着面板访问密钥。于是「装一个插件」就等于「把面板密码交给插件作者」，
     * 而且一个纯 HTML 页面就够了，不需要执行任何后端代码。
     *
     * 现在去掉 allow-same-origin，插件页变成 opaque origin：读不到父页任何
     * 东西，调接口只能靠地址上那把只属于这个页面的令牌（?pt=）。代价是它
     * 不再自动带 Cookie，所以插件页必须用 pt 而不是 key（旧写法仍兼容）。
     *
     * `allow-popups` + `allow-popups-to-escape-sandbox` 是后加的，理由很具体：
     * 插件常要打开一个本机服务（锅巴面板在 2536 端口），而沙箱里没有
     * `allow-popups` 时 `window.open` 直接被拦、连报错都没有。
     *
     * 为什么必须带 `-to-escape-sandbox`：如果新窗口继承沙箱，它同样是 opaque
     * origin，那个服务若用 localStorage 存登录态（锅巴就是）会直接白屏。
     * 放开这一项不会泄露面板密钥 —— 新窗口是独立 origin，且我们用
     * `noopener` 打开，`window.opener` 是 null，回不到面板。
     *
     * 剩下的风险仅剩「插件能弹窗」，而插件本来就能在宿主进程里跑后端代码，
     * 这点权限不算新增攻击面。
     */
    frame.setAttribute('sandbox', 'allow-scripts allow-forms allow-popups allow-popups-to-escape-sandbox');
    /**
     * 地址在「点开的时候」才算，不在这里定死：
     * 页面数据是跟着当前机器人的，切了机器人必须重新拼地址才能拿到对的 bot。
     */
    frame.dataset.key = p.key;
    // 页面令牌：不是面板密钥，只对这一个插件自己的接口有效
    frame.dataset.token = p.token || '';
    /**
     * **不在建标签时设 src。**
     *
     * 上一版是「建好就开始加载，点过去就是现成的」，出发点是好的，但代价是：
     * 打开面板的瞬间把所有插件页一次性拉起来（斗罗后台那种 37KB HTML + 几百行
     * 内联脚本 + 自己再拉数据），几个插件一起抢主线程，第一次打开明显卡。
     *
     * 现在改成空闲预载：`requestIdleCallback` 里补上 src，用户点过去时多半已经好了；
     * 真没载完也不怕——`activateTab` 里本来就有「地址不一致就设上」的兜底。
     * 顺带一个好处：切机器人后未打开过的页面不会拿旧 bot 的地址预载两次。
     */
    idlePreloadPage(frame);
    sec.appendChild(frame);
    main.appendChild(sec);
  }

  // 一个插件页面都没有时，菜单里别留一条空的分隔线和「插件页面」标题
  const hasPages = nav.children.length > 0;
  const sep = $('#pluginPageSep');
  const label = $('#pluginPageLabel');
  if (sep) sep.hidden = !hasPages;
  if (label) label.hidden = !hasPages;

  /**
   * 分组标题上的项数：插件这一组是「插件管理 + N 个插件页面」，动态算。
   * 其余 4 组是静态 HTML 写死的数字，只有这一组会随插件安装变化。
   */
  const cnt = $('#navCountPlugin');
  if (cnt) cnt.textContent = String(1 + nav.children.length);

  // 正停在被删掉的那个插件页上（插件卸载了），退回概览，别让内容区空着
  if (activeId.startsWith('page:') && !tabButton(activeId)) activateTab('overview');
}

/**
 * 插件页面 iframe 的地址：带**页面令牌**、当前机器人和完整外观状态。
 *
 * 这里刻意不带 accessKey —— iframe 是 opaque origin，插件页一行
 * `location.search` 就能读到地址上的所有参数，带 key 等于把面板密钥
 * 交给插件作者。令牌只对这一个插件的接口有效（服务端 pageTokenAllows 收口），
 * 泄露了也换不到面板权限。
 *
 * 外观参数也只含颜色与开关，不含背景图本体：blob 只在父页有效，
 * 玻璃效果由服务端下发的 CSS 变量 + 父页 iframe 的背景负责。
 */
function pluginPageUrl(key, token) {
  const q = new URLSearchParams();
  if (token) q.set('pt', token);
  if (CURRENT_BOT) q.set('bot', CURRENT_BOT);
  /**
   * 服务端只认白名单，颜色一律按 hex 校验；这里发的是 APPEARANCE 里的
   * 收敛值（normalizeAppearance 已校验过 hex），两边口径一致。
   */
  q.set('theme', resolveTheme());
  if (APPEARANCE) {
    q.set('preset', APPEARANCE.preset);
    q.set('base', APPEARANCE.base);
    q.set('seed', APPEARANCE.seed);
    q.set('ink', APPEARANCE.ink);
    const glass = APPEARANCE.bg.on && Boolean(bgObjectUrl);
    if (glass) {
      q.set('glass', '1');
      q.set('alpha', String(APPEARANCE.bg.alpha));
    }
  }
  const s = q.toString();
  return `/api/pages/${encodeURIComponent(key)}/html${s ? `?${s}` : ''}`;
}

/**
 * 空闲时预载一个插件页。
 *
 * 为什么不是立刻设 src：打开面板那一瞬间所有插件页一起加载，会跟首屏的
 * 状态、插件列表抢主线程和连接，表现为「第一次打开卡一下」。
 * 放到空闲时段做，用户点过去时基本已经好了；`activateTab` 另有兜底。
 */
function idlePreloadPage(frame) {
  const run = () => {
    // 已经加载过（点开过 / 别处设过）就别打断它
    if (!frame.isConnected || frame.getAttribute('src') || !frame.dataset.key) return;
    frame.src = pluginPageUrl(frame.dataset.key, frame.dataset.token);
  };
  if (typeof requestIdleCallback === 'function') {
    requestIdleCallback(run, { timeout: 4000 });
  } else {
    // Safari 到现在还不支持 requestIdleCallback，退化成「等首屏忙完」
    setTimeout(run, 1500);
  }
}

/**
 * 跟着进程重启自动换令牌。
 *
 * 页面令牌只存在服务端内存里，进程重启就全部重新生成。而面板页如果是在重启
 * **之前**打开的，iframe 里还挂着旧令牌，插件页的所有请求都会被判成跨站
 * （403），表现为「数据空白」或者直接 `Failed to fetch` —— 用户完全看不出
 * 是重启导致的，只会觉得面板坏了。
 *
 * 这里定期问一次页面列表：令牌变了就更新 iframe 的地址并重载它。
 * 只在令牌真的变化时才重载（也就是重启过），平时不会打断用户操作。
 */
async function refreshPageTokens() {
  let list = null;
  try {
    list = await api('/api/pages');
  } catch {
    return 0;
  }
  if (!Array.isArray(list)) return 0;

  let reloaded = 0;
  for (const p of list) {
    for (const f of $$('.plugin-page')) {
      if (f.dataset.key !== p.key) continue;
      if (f.dataset.token === (p.token || '')) continue;
      f.dataset.token = p.token || '';
      // 只重载已经打开过的（没加载过的不去碰，免得白跑一次请求）
      if (f.getAttribute('src')) {
        f.src = pluginPageUrl(f.dataset.key, f.dataset.token);
        reloaded += 1;
      }
    }
  }
  return reloaded;
}

// 15 秒足够快，又不会给面板添负担；令牌不变时这里什么都不做
setInterval(() => {
  refreshPageTokens();
}, 15000);

/**
 * 切回面板时立刻补一次。
 *
 * 两个真实场景：
 *   1. 浏览器会把后台标签页的定时器降频（Chrome 最长到 1 分钟一次），
 *      所以「去改个配置再切回来」最容易撞上旧令牌
 *   2. 保存配置会触发 config-watch 热加载，插件被卸载重载 → 页面令牌
 *      跟着重新生成 → 已打开的 iframe 立刻变无效
 * 回来这一下立刻修，比等定时器体感好得多。
 */
window.addEventListener('focus', () => {
  refreshPageTokens();
});
document.addEventListener('visibilitychange', () => {
  if (!document.hidden) refreshPageTokens();
});

/* ---------------- 统计 ---------------- */

/** 每天一根柱子，纯 CSS 不用图表库——多引一个库就破了零依赖 */
function renderStatsChart(series) {
  if (!series?.length) return '<div class="empty">还没有数据</div>';
  const max = Math.max(1, ...series.map((s) => s.messages));
  return (
    '<div class="bars">' +
    series
      .map((s) => {
        const h = Math.max(2, Math.round((s.messages / max) * 100));
        const zero = s.messages === 0 ? ' zero' : '';
        return `<div class="bar-wrap" title="${escapeHtml(s.day)}：${s.messages} 条 / ${s.commands} 个命令">
          <div class="bar${zero}" style="height:${h}%"></div>
          <span class="bar-day">${escapeHtml(s.day.slice(5))}</span>
        </div>`;
      })
      .join('') +
    '</div>'
  );
}

/** 排行条：名字 + 占比条 + 数值 */
function renderStatList(items, label, value, unit = '') {
  if (!items?.length) return `<div class="empty">暂无数据${emptyAction('去检查配置', 'go-config')}</div>`;
  const max = Math.max(1, ...items.map(value));
  return items
    .map(
      (it) => `<div class="stat-row">
        <span class="stat-name" title="${escapeHtml(label(it))}">${escapeHtml(label(it))}</span>
        <span class="stat-track"><i style="width:${Math.round((value(it) / max) * 100)}%"></i></span>
        <span class="stat-val">${value(it)}${unit}</span>
      </div>`,
    )
    .join('');
}

let statsTimer = null;

/** 统计页只在打开时轮询，切走就停——和插件指标一个思路，不在后台白耗请求 */
function startStatsPolling() {
  stopStatsPolling();
  statsTimer = setInterval(loadStats, 10000);
}

function stopStatsPolling() {
  if (statsTimer) clearInterval(statsTimer);
  statsTimer = null;
}

/* ---------------- 体检 ---------------- */

const DOCTOR_ICON = { ok: '✓', warn: '!', error: '✕' };

/**
 * 跑一遍体检并渲染。
 *
 * 自动跑一次：用户最常问的就是「我配好了为什么没反应」，与其等他去点，
 * 不如打开面板就告诉他。只有出现 error 时才自动展开，全绿就只留一行字。
 */
/**
 * 首次体检：等网关就绪再跑。
 *
 * 以前是打开面板立刻体检。刚启动时网关还在握手，state 是 starting，
 * 体检必定报「还没连上」——用户打开面板看到的第一个东西就是一条黄字，
 * 而他其实什么都没做错，几秒后自己就好了。
 *
 * 现在：状态还在 starting / idle 就等，连上（或明确失败、被下线）再跑。
 * 最多等 12 秒——12 秒还没连上，那是真有问题，这时候报出来才有意义。
 */
async function doctorWhenReady({ maxWaitMs = 12000 } = {}) {
  const deadline = Date.now() + maxWaitMs;
  while (Date.now() < deadline) {
    const s = await api('/api/status').catch(() => null);
    const st = s?.state;
    // 已经就绪，或者明确失败 / 被下线：都别等了
    if (st === 'online' || st === 'offline' || st === 'stopped' || st === 'error' || s?.mock) break;
    await new Promise((r) => setTimeout(r, 800));
  }
  loadDoctor();
}

async function loadDoctor({ expand } = {}) {
  const list = $('#doctorList');
  const summary = $('#doctorSummary');
  if (!list || !summary) return;

  summary.textContent = '检查中…';
  let d;
  try {
    d = await api('/api/doctor');
  } catch (e) {
    summary.textContent = `检查失败：${e.message}`;
    return;
  }

  const items = d.items ?? [];
  const bad = items.filter((x) => x.level === 'error');
  const warn = items.filter((x) => x.level === 'warn');

  summary.textContent = d.summary || '';
  summary.className = bad.length ? 'hint err-text' : 'hint';

  list.innerHTML = items
    .map(
      (x) => `<div class="doctor-item ${x.level}">
        <span class="doctor-icon">${DOCTOR_ICON[x.level] ?? '·'}</span>
        <div class="doctor-body">
          <b>${escapeHtml(x.title)}</b>
          <div class="doctor-detail">${escapeHtml(x.detail)}</div>
          ${x.fix ? `<div class="doctor-fix">→ ${escapeHtml(x.fix)}</div>` : ''}
        </div>
      </div>`,
    )
    .join('');

  // 全绿就不占地方，只留标题那一行
  list.hidden = expand === true ? false : !(bad.length || warn.length);
}

async function loadStats() {
  const days = Number($('#statsDays')?.value) || 7;
  const tip = $('#statsUnavailable');
  const cards = $('#statsCards');
  const chart = $('#statsChart');
  const foot = $('#statsFoot');

  let d;
  try {
    d = await api(`/api/stats?days=${days}`);
    /** 群名只拉一次（按机器人缓存），拉不到就用短码兜底，别让排行等它 */
    if (!GROUP_NAMES.size) await loadGroupNames();
  } catch (e) {
    if (tip) {
      tip.hidden = false;
      tip.textContent = `统计读取失败：${e.message}`;
    }
    return;
  }

  if (!d?.available) {
    if (tip) {
      tip.hidden = false;
      tip.textContent =
        '统计不可用：当前 Node 不支持内置 SQLite（需要 22.5 以上）。其它功能不受影响。';
    }
    if (cards) cards.innerHTML = '';
    if (chart) chart.innerHTML = '';
    if (foot) foot.textContent = '';
    return;
  }

  if (tip) tip.hidden = true;

  if (cards) {
    cards.innerHTML = [
      ['今日消息', d.today.messages],
      ['今日活跃', d.today.users],
      ['今日命令', d.today.commands],
      ['累计消息', d.total],
      ['成员档案', d.members.total],
      ['7 日活跃成员', d.members.active],
    ]
      .map(([k, v]) => `<div class="card"><div class="k">${k}</div><div class="v">${v}</div></div>`)
      .join('');
  }

  if (chart) chart.innerHTML = renderStatsChart(d.series);
  if (foot) {
    // 措辞要和表结构对得上：确实存了会话/成员 id，别写成「只有数量」
    foot.textContent = `明细保留 ${d.retentionDays} 天；只记录数量、时间与会话/成员 id，不存消息正文。`;
  }

  const cmds = $('#statsTopCommands');
  if (cmds) cmds.innerHTML = renderStatList(d.topCommands, (x) => '/' + x.name, (x) => x.count, ' 次');

  const chats = $('#statsTopChats');
  if (chats) {
    /**
     * scope 存的是 msg.kind，取值只有 group / c2c / guild / dm
     * （见 src/events.js 的 message 字段）。别写成 'channel'——那个值不存在。
     */
    const scopeName = (s) => (s === 'group' ? '群' : s === 'guild' ? '频道' : '私聊');
    /**
     * 会话名：以前一律 `chatId.slice(0,10)…`，一列 openid 前缀根本认不出是哪个群。
     * 群名走 `/api/groups` 那份缓存（有就显示名字，没有才退回短码）。
     */
    chats.innerHTML = renderStatList(
      d.topChats,
      (x) => {
        const nm = x.scope === 'group' ? (GROUP_NAMES.get(String(x.chatId)) || '') : '';
        return nm ? `${nm}` : `${scopeName(x.scope)} ${shortId(String(x.chatId))}`;
      },
      (x) => x.messages,
      ' 条',
    );
    /**
     * 行可点：直接跳到消息记录页的那个会话。
     * 群聊/私聊才有对应的会话视图，频道和频道私信跳不过去，不给手型。
     */
    chats.querySelectorAll('.stat-row').forEach((row, i) => {
      const x = d.topChats?.[i];
      const kind = String(x?.scope ?? '') === 'group' ? 'group' : 'c2c';
      if (!x?.chatId || (x.scope !== 'group' && x.scope !== 'c2c')) return;
      row.dataset.chat = String(x.chatId);
      row.dataset.kind = kind;
      row.dataset.name = GROUP_NAMES.get(String(x.chatId)) || '';
      row.title = '点开这个会话';
      row.style.cursor = 'pointer';
    });
  }
}

/**
 * 群名缓存：openid → 群名。
 *
 * 统计页的会话排行、权限页的作用域下拉都要它。按机器人切换清空——
 * 不同机器人所在的群不一样，串了会显示成别人的群名。
 */
const GROUP_NAMES = new Map();

async function loadGroupNames() {
  try {
    const list = await api('/api/groups');
    GROUP_NAMES.clear();
    for (const g of list || []) {
      const id = String(g?.groupOpenid || '');
      const nm = String(g?.groupName || '').trim();
      if (id && nm) GROUP_NAMES.set(id, nm);
    }
  } catch { /* 拉不到就退回短码，不影响排行本身 */ }
}

/* ---------------- 插件 ---------------- */

/** 把插件上报的指标渲染成小 chip，最多 3 个 */
function renderDashChips(metrics) {
  return (metrics ?? [])
    .slice(0, 3)
    .map(
      (m) =>
        `<span class="dash-chip">${escapeHtml(m.label)} <b>${escapeHtml(String(m.value))}${
          m.unit ? escapeHtml(m.unit) : ''
        }</b></span>`,
    )
    .join('');
}

let pluginDashTimer = null;

/**
 * 只刷新指标，**不重建卡片**。
 *
 * 整块重绘会让滚动位置丢失、正在点的按钮消失，用户会以为界面在抽风。
 * 所以这里只改 .plugin-metrics 的 innerHTML。
 */
async function refreshPluginDashboards() {
  const wrap = $('#pluginList');
  if (!wrap || !wrap.querySelector('.plugin')) return;

  let dash;
  try {
    dash = await api('/api/plugins/dashboard');
  } catch {
    return; // 网络抖一下不打断轮询，下一轮继续
  }

  for (const [id, d] of Object.entries(dash || {})) {
    const card = wrap.querySelector(`.plugin[data-id="${CSS.escape(id)}"]`);
    if (!card) continue;

    const html = renderDashChips(d?.metrics);
    let box = card.querySelector('.plugin-metrics');

    if (box) {
      box.innerHTML = html;
      if (!html) box.remove(); // 指标清空了，容器也别留着占位
    } else if (html) {
      // 首次没指标、后来才有了：补一个容器
      const info = card.querySelector('.info');
      if (info) {
        box = document.createElement('div');
        box.className = 'plugin-metrics';
        box.innerHTML = html;
        info.appendChild(box);
      }
    }
  }
}

function startPluginDashPolling() {
  stopPluginDashPolling();
  pluginDashTimer = setInterval(refreshPluginDashboards, 5000);
}

function stopPluginDashPolling() {
  if (pluginDashTimer) clearInterval(pluginDashTimer);
  pluginDashTimer = null;
}

/** 插件卡片上的声明摘要：命令/工具/钩子数量 + 版本要求 */
function renderDecl(p) {
  const pr = p.provides || {};
  const bits = [];
  if (pr.commands?.length) bits.push(`命令 ${pr.commands.length}`);
  if (pr.tools?.length) bits.push(`工具 ${pr.tools.length}`);
  if (pr.hooks?.length) bits.push(`钩子 ${pr.hooks.length}`);
  const eng = Object.entries(p.engines || {});
  if (!bits.length && !eng.length) return '';
  const detail = [
    pr.commands?.length ? `命令：${pr.commands.join('、')}` : '',
    pr.tools?.length ? `工具：${pr.tools.join('、')}` : '',
    pr.hooks?.length ? `钩子：${pr.hooks.join('、')}` : '',
  ].filter(Boolean).join('；');
  const engText = eng.map(([k, v]) => `${k} ${v}`).join(' / ');
  return [
    bits.length
      ? `<span class="hint" title="${escapeHtml(detail)}">声明 ${escapeHtml(bits.join(' · '))}</span>`
      : '',
    eng.length
      ? `<span class="hint" title="插件声明的版本要求">${p.enginesOk === false ? '⚠ ' : ''}需 ${escapeHtml(engText)}</span>`
      : '',
  ].join('');
}

/**
 * 顶部「N 个插件有新版本」提示。
 *
 * 单独抽出来：更新检查是**异步补进来**的，画列表的时候还不知道结果。
 */
function renderUpdateTip(upd) {
  const tip = $('#pluginUpdateTip');
  if (!tip) return;
  const n = (upd.updates || []).length;
  tip.innerHTML = n
    ? `<b>${n} 个插件有新版本</b>，去「插件市场」一键更新。` +
      `<a href="javascript:void(0)" id="lnkUpdateAll">全部更新</a>`
    : '';
  const lnk = $('#lnkUpdateAll');
  if (lnk) lnk.addEventListener('click', () => updateAllFromMarket());
}

/* ---------------- 插件列表：视图偏好 / 筛选工具 ---------------- */

/** 视图偏好键：和侧栏紧凑模式同一套 localStorage 范式，隐私模式下静默失败 */
const PLUGIN_VIEW_KEY = 'roost_plugin_view';
const PLUGIN_VIEWS = ['list', 'grid', 'large'];

/** 已安装列表的视图状态；all/dash/updates 是缓存，筛选排序只重渲染不请求 */
/**
 * 手机端一次渲染多少张插件卡。插件卡片在手机上大约一屏一张，
 * 三十个插件就是三十屏，先给 10 个，剩下的点「显示更多」按需追加。
 * 桌面不限量，行为和以前一致。
 */
const PLUGIN_PAGE = 10;

/**
 * 与 CSS 的 720px 断点保持一致；列表分页都按它判断。
 *
 * 必须定义在这里（而不是挪到表格卡片化那段）：`renderPluginRows` 与
 * `openLedgerChat` 都在它上面，虽然调用发生在 `await` 之后、运行时不会踩 TDZ，
 * 但同一个文件里跨 5000 行引用一个 `const` 太脆——挪一次代码顺序就炸。
 */
const isPhoneView = () => window.matchMedia('(max-width: 720px)').matches;

const PLUGINS = { all: [], dash: {}, updates: {}, q: '', status: '', sort: '', shown: PLUGIN_PAGE };

/** 输入防抖：搜索框用，避免每次按键都重画整个列表 */
function debounce(fn, ms = 180) {
  let timer;
  return (...args) => {
    clearTimeout(timer);
    timer = setTimeout(() => fn(...args), ms);
  };
}

/** 版本比较：a>b 为 1，a<b 为 -1，相等 0。按 . 和 - 分段，纯数字段按数值比 */
function compareVersion(a, b) {
  const pa = String(a || '0').split(/[.-]/);
  const pb = String(b || '0').split(/[.-]/);
  for (let i = 0; i < Math.max(pa.length, pb.length); i++) {
    const x = pa[i] ?? '0';
    const y = pb[i] ?? '0';
    const nx = Number(x);
    const ny = Number(y);
    if (Number.isFinite(nx) && Number.isFinite(ny)) {
      if (nx !== ny) return nx > ny ? 1 : -1;
    } else if (x !== y) {
      return x > y ? 1 : -1;
    }
  }
  return 0;
}

/** 状态归一：筛选、排序、徽章共用一份口径 */
function pluginState(p) {
  if (p.error || (p.runtimeErrors && p.runtimeErrors.length)) return 'error';
  if (!p.enabled) return 'disabled';
  if (p.loaded) return 'running';
  return 'idle';
}
const PLUGIN_STATE_ORDER = ['running', 'idle', 'disabled', 'error'];
const PLUGIN_STATE_TEXT = {
  running: '运行中', idle: '未加载', disabled: '已禁用', error: '出错',
};

/** 切换视图：只改容器 class，不重建卡片、不重新请求，滚动位置原样保留 */
function applyPluginView() {
  let view = 'grid';
  try {
    const saved = localStorage.getItem(PLUGIN_VIEW_KEY);
    if (PLUGIN_VIEWS.includes(saved)) view = saved;
  } catch {}
  ['pluginList', 'marketList'].forEach((id) => {
    const el = document.getElementById(id);
    if (!el) return;
    el.classList.remove('view-list', 'view-grid', 'view-large');
    el.classList.add(`view-${view}`);
  });
  document.querySelectorAll('.view-btn').forEach((btn) => {
    const on = btn.dataset.view === view;
    btn.classList.toggle('on', on);
    btn.setAttribute('aria-pressed', String(on));
  });
}

/**
 * 把「可更新」标记补到**已经画好的**卡片上——不重建卡片。
 *
 * 整块重绘会丢滚动位置、把用户正在点的按钮弄没（`refreshPluginDashboards` 同一个教训）。
 * 而更新检查要走市场索引（秒级），列表是毫秒级的，所以两件事必须分开。
 *
 * 反方向也要处理：结果里**没有**的插件说明它已经是最新，旧标记和「更新」按钮要摘掉，
 * 否则更新完还一直挂着「可更新 4.4.6」，看着像没成功。
 */
function applyUpdateMarks(upd) {
  // 结果存进缓存：筛选/排序重渲染时，「可更新」标记和按钮不能丢
  PLUGINS.updates = Object.fromEntries((upd.updates || []).map((u) => [u.id, u]));
  // 先刷顶部提示：列表可能是空的（插件全卸载了），提示也得跟着清掉
  renderUpdateTip(upd);

  const wrap = $('#pluginList');
  if (!wrap || !wrap.querySelector('.plugin')) return;

  const map = new Map((upd.updates || []).map((u) => [u.id, u]));

  for (const card of wrap.querySelectorAll('.plugin')) {
    const id = card.dataset.id;
    const u = map.get(id);
    const oldBtn = card.querySelector('[data-update-one]');

    if (!u) {
      card.querySelector('.upd-tag')?.remove();
      oldBtn?.remove();
      continue;
    }

    if (oldBtn) {
      // 已经有按钮了：只同步版本号，别重建（按钮上可能正显示「更新中…」）
      oldBtn.dataset.from = u.current;
      oldBtn.dataset.to = u.latest;
      if (u.name) oldBtn.dataset.name = u.name;
      continue;
    }

    const title = card.querySelector('.plugin-title');
    if (title && !title.querySelector('.upd-tag')) {
      const tag = document.createElement('span');
      tag.className = 'upd-tag';
      tag.textContent = `可更新 ${u.latest}`;
      title.appendChild(tag);
    }

    const actions = card.querySelector('.plugin-actions');
    if (!actions) continue;
    const btn = document.createElement('button');
    btn.className = 'btn small primary';
    btn.dataset.updateOne = id;
    btn.dataset.from = u.current;
    btn.dataset.to = u.latest;
    btn.dataset.name = u.name || id;
    btn.textContent = '更新';
    // 点击统一走 #pluginList 上的事件委托（见 bindPluginListActions），列表重建也不会重复绑
    actions.prepend(btn);
  }
}

/**
 * 按当前筛选/排序重渲染已安装插件。
 * 只从 PLUGINS 缓存取数，不请求后端——搜索/切状态/排序都是纯前端操作。
 */
function renderPluginRows() {
  const wrap = $('#pluginList');
  if (!wrap) return;

  const q = PLUGINS.q.trim().toLowerCase();
  let rows = PLUGINS.all.filter((p) => {
    if (q) {
      const hay = [p.id, p.name, p.shortDesc, p.description, ...(p.tags || [])]
        .filter(Boolean).join(' ').toLowerCase();
      if (!hay.includes(q)) return false;
    }
    if (PLUGINS.status === 'update') return !!PLUGINS.updates[p.id];
    if (PLUGINS.status) return pluginState(p) === PLUGINS.status;
    return true;
  });

  if (PLUGINS.sort === 'name') {
    rows.sort((a, b) => String(a.name || a.id).localeCompare(String(b.name || b.id), 'zh-CN'));
  } else if (PLUGINS.sort === 'status') {
    rows.sort((a, b) =>
      PLUGIN_STATE_ORDER.indexOf(pluginState(a)) - PLUGIN_STATE_ORDER.indexOf(pluginState(b)) ||
      String(a.name || a.id).localeCompare(String(b.name || b.id), 'zh-CN'));
  } else if (PLUGINS.sort === 'version') {
    rows.sort((a, b) => compareVersion(b.version, a.version));
  }

  const count = $('#pluginCount');
  if (count) {
    count.textContent = isPhoneView() && rows.length > PLUGINS.shown
      ? `已显示 ${Math.min(PLUGINS.shown, rows.length)} / ${rows.length}（共 ${PLUGINS.all.length}）`
      : `显示 ${rows.length} / ${PLUGINS.all.length}`;
  }

  if (!PLUGINS.all.length) {
    wrap.innerHTML = '<div class="empty">还没有插件，把文件夹放进 plugins/ 即可</div>';
    return;
  }
  if (!rows.length) {
    wrap.innerHTML = `<div class="empty">没有匹配的插件，换个关键词或状态试试 ${emptyAction('清除筛选', 'clear-plugins')}</div>`;
    return;
  }

  /**
   * 手机上按 PLUGIN_PAGE 分页：插件卡一屏一张，三十个就是三十屏。
   * 桌面保持不限量——网格密度够，多一次点击反而是负担。
   */
  const phone = isPhoneView();
  const visible = phone ? rows.slice(0, PLUGINS.shown) : rows;

  wrap.innerHTML = visible.map((p) => {
    // 插件自己上报的指标，卡片上最多露 3 个，详情在「设置 → 运行数据」
    const d = PLUGINS.dash[p.id];
    const chips = renderDashChips(d?.metrics);
    const u = PLUGINS.updates[p.id];
    const state = pluginState(p);
    const badgeCls = state === 'running' ? 'on' : state === 'disabled' ? 'off' : '';

    return `
      <div class="plugin" data-id="${escapeHtml(p.id)}" data-name="${escapeHtml(p.name || p.id)}" data-state="${state}">
        <div class="plugin-body">
          <div class="plugin-head">
            <div class="plugin-title">
              ${
                p.icon
                  ? `<img class="plugin-icon" src="${escapeHtml(p.icon)}" alt="" loading="lazy">`
                  : ''
              }<span class="name">${escapeHtml(p.name || p.id)}</span>
              <span class="hint plugin-ver">v${escapeHtml(p.version || '0.0.0')}</span>
              ${u ? `<span class="upd-tag">可更新 ${escapeHtml(u.latest)}</span>` : ''}
            </div>
            <button type="button" class="plugin-toggle${p.enabled ? ' on' : ''}" role="switch"
              aria-checked="${p.enabled ? 'true' : 'false'}" data-act="${p.enabled ? 'disable' : 'enable'}"
              title="${p.enabled ? '点击禁用' : '点击启用'} ${escapeHtml(p.name || p.id)}"
              aria-label="${p.enabled ? '禁用' : '启用'}插件 ${escapeHtml(p.name || p.id)}">
              <span class="plugin-toggle-knob"></span>
            </button>
          </div>
          ${
            (p.shortDesc || p.description)
              ? `<div class="plugin-desc">${escapeHtml(p.shortDesc || p.description)}</div>`
              : ''
          }
          <div class="plugin-meta">
            <span class="badge ${badgeCls} plugin-status" title="运行状态">${PLUGIN_STATE_TEXT[state]}</span>
            <span class="plugin-id">${escapeHtml(p.id)}</span>
            <span class="kind-tag ${p.kind === 'external' ? 'ext' : 'int'}">
              ${p.kind === 'external' ? '外部 · ' + escapeHtml(p.runtime) : '内建 · node'}
            </span>
            ${p.pid ? `<span class="hint">pid ${p.pid}</span>` : ''}
            ${
              p.frameworkVersion
                ? `<span class="hint" title="插件声明的框架版本要求">需框架 ${escapeHtml(p.frameworkVersion)}</span>`
                : ''
            }
            ${renderDecl(p)}
          </div>
          ${chips ? `<div class="plugin-metrics">${chips}</div>` : ''}
          ${
            p.error
              ? `<div class="err">加载失败: ${escapeHtml(p.error)}${
                  p.errorStack
                    ? `<details class="err-stack"><summary>查看堆栈</summary><pre>${escapeHtml(
                        p.errorStack,
                      )}</pre></details>`
                    : ''
                }</div>`
              : ''
          }
          ${
            (p.runtimeErrors && p.runtimeErrors.length)
              ? `<div class="err"><div>运行期错误（最近 ${p.runtimeErrors.length} 条，插件加载成功但每轮抛错）：</div>
                  ${p.runtimeErrors.slice().reverse().map((e) =>
                    `<details class="err-stack"><summary>${escapeHtml(
                      new Date(e.at).toLocaleString('zh-CN'),
                    )} · ${escapeHtml(e.message)}</summary><pre>${escapeHtml(e.stack || '')}</pre></details>`,
                  ).join('')}</div>`
              : ''
          }
          ${p.menuMissing ? '<div class="err">未提供指令菜单，用户看不到它能做什么</div>' : ''}
        </div>
        <div class="plugin-actions">
          ${
            u
              ? `<button class="btn small primary" data-update-one="${escapeHtml(p.id)}" data-from="${escapeHtml(u.current)}" data-to="${escapeHtml(u.latest)}" data-name="${escapeHtml(u.name || p.id)}">更新</button>`
              : ''
          }
          <button class="btn small" data-act="reload">重载</button>
          <button class="btn small" data-act="panel">设置</button>
          <button class="btn small danger" data-act="remove" title="删除插件代码，数据保留">卸载</button>
        </div>
      </div>`;
  }).join('')
    + (phone && rows.length > visible.length
      ? `<div class="plugin-more"><button type="button" class="btn" data-plugin-more>显示更多（还有 ${rows.length - visible.length} 个）</button></div>`
      : '');

  bindPluginListActions(wrap);
  // 缓存里已有更新数据时，同步标记到新画的卡片（第二趟尚未回来也可能发生）
  if (Object.keys(PLUGINS.updates).length) applyUpdateMarks({ updates: Object.values(PLUGINS.updates) });
}

/** 事件委托：只在容器上绑一次，列表重建后按钮照样能用 */
let pluginListBound = false;
function bindPluginListActions(wrap) {
  if (pluginListBound) return;
  pluginListBound = true;
  wrap.addEventListener('click', async (e) => {
    const upd = e.target.closest('[data-update-one]');
    if (upd) {
      updateFromMarket(upd.dataset.updateOne, upd);
      return;
    }
    const btn = e.target.closest('button[data-act]');
    if (!btn) return;
    const card = btn.closest('.plugin');
    if (!card) return;
    const id = card.dataset.id;
    // 「设置」不是启停操作，走独立弹窗
    if (btn.dataset.act === 'panel') {
      openPluginPanel(id);
      return;
    }

    /**
     * 卸载是不可逆的（代码目录直接删），必须先问清楚。
     * 数据目录不删——用户重装后还想接着用存档。
     */
    if (btn.dataset.act === 'remove') {
      const name = card.dataset.name || id;
      const ok = await confirmDialog({
        title: `卸载插件「${name}」`,
        message:
          `会删除 <code>plugins/${escapeHtml(id)}</code> 整个目录，插件代码就没了。\n\n` +
          '它的<b>数据会保留</b>（群档案、插件存档都在 data/ 里），重装之后还能接着用。\n\n' +
          '确定卸载？',
        okText: '卸载',
        danger: true,
      });
      if (!ok) return;
    }

    btn.disabled = true;
    try {
      await api(`/api/plugins/${encodeURIComponent(id)}/${btn.dataset.act}`, { method: 'POST' });
      await loadPlugins();
    } catch (e) {
      alert('操作失败: ' + e.message);
      btn.disabled = false;
    }
  });
}

async function loadPlugins() {
  // 插件装了/卸了，它注册的面板页面也会变，顺带刷一下标签栏
  loadPluginPages();
  try {
    /**
     * 只等「列表 + 运行数据」——都是毫秒级。
     *
     * 「有没有新版」以前也塞在同一个 `Promise.all` 里，于是整页要陪它等一次市场索引
     * （国内直连 GitHub 常要 8~11 秒才失败切镜像），表现就是进插件页后整块空白。
     * 现在拆成两趟：这里先把卡片画出来，更新标记由 `applyUpdateMarks` 异步补。
     */
    const [list, dash] = await Promise.all([
      api('/api/plugins'),
      api('/api/plugins/dashboard').catch(() => ({})),
    ]);
    PLUGINS.all = list || [];
    PLUGINS.dash = dash || {};
    renderPluginRows();
    // 没有插件就不可能有更新，顺手把上次留下的「N 个有新版本」清掉
    if (!PLUGINS.all.length) renderUpdateTip({ updates: [] });
  } catch (e) {
    const wrap = $('#pluginList');
    if (wrap) wrap.innerHTML = `<div class="empty">加载失败: ${escapeHtml(e.message)}</div>`;
    return;
  }

  /**
   * 第二趟：更新检查（可能要走市场索引，秒级）。
   *
   * 刻意不 await —— 列表已经画出来了，没必要让调用方（比如更新完成后的刷新）干等。
   * 失败就**保持现状**：不能因为一次网络抖动，把已经显示的「可更新」标记全摘掉。
   *
   * 那句「正在检查」是有必要的：冷启动第一次要真连一次市场索引，国内线路
   * 会先直连 GitHub、十几秒失败后才切镜像。这段时间里卡片上没有任何标记，
   * 看着和「全部是最新版」一模一样——那是**错的结论**，得让用户知道还在查。
   * 延迟 800ms 才显示，是因为命中缓存时只要几毫秒，闪一下反而更吵。
   */
  const PENDING_TIP = '正在检查插件更新…';
  const pendingTip = setTimeout(() => {
    const tip = $('#pluginUpdateTip');
    if (tip && !tip.textContent.trim()) tip.innerHTML = `<span class="hint">${PENDING_TIP}</span>`;
  }, 800);

  api('/api/plugins/updates')
    .then((upd) => applyUpdateMarks(upd))
    .catch(() => {
      // 查不到就把「正在检查」收掉，别让它永远挂着
      const tip = $('#pluginUpdateTip');
      if (tip && tip.textContent.trim() === PENDING_TIP) tip.innerHTML = '';
    })
    .finally(() => clearTimeout(pendingTip));
}

/* ---------------- 事件账本 ---------------- */

const LEDGER_KIND = { group: '群', c2c: '私聊', guild: '频道', dm: '私信' };
/**
 * 当前展开的会话 + 分页状态。
 *
 * 页码从 1 起，**第 1 页 = 最新的 `limit` 条**，页码越大越早；页内按时间正序
 * （老的在上）。以前是 `cursor`（追加式加载），点「下一页」只是把列表再加长
 * 50 条，看不出在第几页、也回不去——所以改成整页翻。
 */
let ledgerView = { chatId: '', name: '', page: 1, pages: 1, total: 0, limit: 50 };

function fmtBytes(n) {
  const v = Number(n) || 0;
  if (v < 1024) return `${v} B`;
  if (v < 1024 * 1024) return `${(v / 1024).toFixed(1)} KB`;
  if (v < 1024 * 1024 * 1024) return `${(v / 1024 / 1024).toFixed(1)} MB`;
  // 依赖 store 可能到 GB 级，只到 MB 会显示成「3120.0 MB」
  return `${(v / 1024 / 1024 / 1024).toFixed(2)} GB`;
}

function fmtWhen(ts) {
  if (!ts) return '-';
  return new Date(Number(ts)).toLocaleString('zh-CN', { hour12: false });
}

/** 列表里用的短格式：年份对「刚才/上周」没意义，省下来的宽度给正文 */
function fmtShort(ts) {
  if (!ts) return '-';
  const d = new Date(Number(ts));
  const p = (n) => String(n).padStart(2, '0');
  return `${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`;
}

async function loadLedger() {
  const body = $('#ledgerChats');
  if (!body) return;
  try {
    /** fast=1 跳过最多 2.5 秒群名等待——群名后台补，别让账本页卡「加载中」 */
    const st = await api('/api/ledger/stats?fast=1');
    renderLedgerStats(st);
    renderLedgerChats(st);
    syncLedgerRetention(st?.retentionDays);
    syncLedgerImages(st);
    /** fast=1 首屏用短码；群名在后台补好后 3 秒静默刷新一次，不阻塞首屏 */
    if ((st?.byChat || []).some((c) => !c?.name || c.name === c.chatId)) {
      setTimeout(async () => {
        try {
          const again = await api('/api/ledger/stats?fast=1');
          renderLedgerStats(again);
          renderLedgerChats(again);
        } catch { /* 静默刷新失败就保持短码 */ }
      }, 3000);
    }
  } catch (e) {
    body.innerHTML = `<tr><td colspan="5" class="empty">加载失败: ${escapeHtml(e.message)}</td></tr>`;
  }
}

function renderLedgerStats(st) {
  const el = $('#ledgerStats');
  if (!el) return;
  const days = Number(st?.retentionDays);
  const cards = [
    ['记录条数', Number(st?.total ?? 0)],
    ['占用', fmtBytes(st?.bytes)],
    ['保留', days === 0 ? '永久' : `${days} 天`],
  ];
  /**
   * 时间范围用**短格式**：`2026/11/1 01:23:57 → 2026/11/4 21:13:33` 比卡片宽一倍，
   * 会直接溢出到框外（截图实测）。年份在「最近」这个语境里没有信息量，
   * 省下来的宽度正好放进一张卡。
   */
  const range = st?.oldestAt
    ? `${fmtShort(st.oldestAt)}<br>→ ${fmtShort(st.newestAt)}`
    : '还没有记录';
  /**
   * 有图才出这张卡：留档关着时 `mediaRows` 恒为 0，
   * 每台机器都挂一张「图片留档 0 条」的卡只是噪音。
   */
  const mediaRows = Number(st?.mediaRows ?? 0);
  if (mediaRows) cards.push(['图片留档', `${mediaRows} 条`]);
  el.innerHTML = cards
    .map(([k, v]) => `<div class="card"><div class="k">${k}</div><div class="v">${escapeHtml(String(v))}</div></div>`)
    .join('') + `<div class="card"><div class="k">时间范围</div><div class="v lg-range-v">${range}</div></div>`;
}

function renderLedgerChats(st) {
  const body = $('#ledgerChats');
  if (!body) return;
  const list = st?.byChat ?? [];
  if (!list.length) {
    body.innerHTML = '<tr><td colspan="5" class="empty">账本里还没有记录（或者账本关着）</td></tr>';
    return;
  }
  body.innerHTML = list
    .map((c) => {
      const id = String(c.chatId ?? '');
      const short = id.length > 14 ? `${id.slice(0, 14)}…` : id;
      /**
       * 群会话优先显示群名（后端 `/api/ledger/stats` 补过一次，没补到就是空串）。
       * 没有再退回 openid 短码——短码虽然难认，但至少能区分是哪一行。
       * 群名不加 `mono`：那是给人读的，等宽字反而更难扫。
       */
      /** 后端没补到群名时用前端本地缓存（跨刷新记住），仍是短码就显示短码 */
      const name = String(c.name ?? '').trim() || String(chatNames()[id] ?? '').trim();
      if (name) chatRememberName(id, name);
      return `<tr>
        <td class="lg-chat${name ? '' : ' mono'}" title="${escapeHtml(name ? `${name} · ${id}` : id)}">${escapeHtml(name || short)}</td>
        <td class="lg-kind">${escapeHtml(LEDGER_KIND[c.kind] ?? c.kind ?? '')}</td>
        <td class="num lg-num">${Number(c.rows ?? 0)}</td>
        <td class="lg-range">${escapeHtml(fmtShort(c.oldestAt))} → ${escapeHtml(fmtShort(c.newestAt))}</td>
        <td class="lg-ops">
          <button class="btn small" data-ledger-open="${escapeHtml(id)}" data-ledger-name="${escapeHtml(name)}">查看</button>
          <button class="btn small danger" data-ledger-del="${escapeHtml(id)}">删除</button>
        </td>
      </tr>`;
    })
    .join('');
}

function syncLedgerRetention(days) {
  const sel = $('#ledgerRetention');
  const input = $('#ledgerRetentionDays');
  if (!sel || !input) return;
  const d = Number(days);
  const known = ['0', '7', '30'];
  if (known.includes(String(d))) {
    sel.value = String(d);
    input.style.display = 'none';
  } else {
    sel.value = 'custom';
    input.style.display = '';
    input.value = String(d);
  }
}

/**
 * 图片留档开关的回填。
 *
 * 关着的时候给一句「已过去的消息不补」——用户点开开关时最容易的误解
 * 就是「打开之后以前的图也会出现」，而实际只从下一条消息开始。
 */
function syncLedgerImages(st) {
  const on = $('#ledgerSaveImages');
  const kb = $('#ledgerImageMax');
  const hint = $('#ledgerMediaHint');
  if (on) on.checked = st?.saveImages === true;
  if (kb) kb.value = String(Number(st?.imageMaxKb ?? 2048));
  if (hint) {
    const n = Number(st?.mediaRows ?? 0);
    hint.textContent = n
      ? `已留档 ${n} 条消息的图片`
      : '开启后新收到的图片会下载留档；已过去的消息不补';
  }
}

async function openLedgerChat(chatId, name = '') {
  /**
   * 群名存下来：结果行点「跳到聊天」时要靠它当会话标题，不然只能显示一串 openid。
   * 手机上一页 50 条等于往下滚十几屏，服务端本来就支持分页，直接把页大小压到 20。
   */
  ledgerView = { chatId, name: String(name ?? '').trim(), page: 1, pages: 1, total: 0, limit: isPhoneView() ? 20 : 50 };
  const box = $('#ledgerRowsBox');
  if (box) box.hidden = false;
  const t = $('#ledgerRowsTitle');
  /** 有群名就写群名（加短码备查），没有就只写短码 */
  if (t) {
    const short = String(chatId).slice(0, 14);
    const label = String(name ?? '').trim();
    t.textContent = label ? `记录 · ${label}（${short}…）` : `记录 · ${short}`;
  }
  const body = $('#ledgerRows');
  if (body) body.innerHTML = '<tr><td colspan="3" class="empty">加载中…</td></tr>';
  await loadLedgerRows();
}

/**
 * 分页条：页码、总页数、总条数、上一页 / 下一页可用性。
 *
 * 输入框正在打字时**不回写 value**——用户敲「12」敲到一半，这里把 value 改成
 * 「1」就把光标顶掉了。
 */
function renderLedgerPager() {
  const prev = $('#ledgerPrev');
  const next = $('#ledgerNext');
  const input = $('#ledgerPageInput');
  const pages = $('#ledgerPages');
  const total = $('#ledgerTotal');
  if (input) {
    input.max = String(ledgerView.pages);
    if (document.activeElement !== input) input.value = String(ledgerView.page);
  }
  if (pages) pages.textContent = String(ledgerView.pages);
  if (total) total.textContent = ledgerView.total ? `共 ${ledgerView.total} 条` : '没有记录';
  if (prev) prev.disabled = ledgerView.page <= 1;
  if (next) next.disabled = ledgerView.page >= ledgerView.pages;
}

/** 跳到第 n 页（超出范围夹紧）。同页不重复请求，只把输入框还原成真实页码 */
async function goLedgerPage(n) {
  const target = Math.min(Math.max(Number(n) || 1, 1), Math.max(ledgerView.pages, 1));
  if (target === ledgerView.page) {
    renderLedgerPager();
    return;
  }
  ledgerView.page = target;
  await loadLedgerRows();
}

async function loadLedgerRows() {
  const body = $('#ledgerRows');
  const chatId = ledgerView.chatId;
  if (!body || !chatId) return;
  body.innerHTML = '<tr><td colspan="3" class="empty">加载中…</td></tr>';
  try {
    const q = new URLSearchParams({
      chatId,
      limit: String(ledgerView.limit),
      page: String(ledgerView.page),
    });
    const d = await api(`/api/ledger?${q.toString()}`);
    const items = d?.items ?? [];
    ledgerView.total = Number(d?.total ?? items.length);
    ledgerView.pages = Math.max(1, Number(d?.pages ?? 1));
    /** 后端会把越界页码夹到最后一页，前端跟着收敛，免得两边显示不一致 */
    ledgerView.page = Math.min(Math.max(Number(d?.page ?? ledgerView.page) || 1, 1), ledgerView.pages);
    if (!items.length) {
      body.innerHTML = '<tr><td colspan="3" class="empty">这个会话没有记录</td></tr>';
      renderLedgerPager();
      return;
    }
    body.innerHTML = items
      .map((x) => {
        /**
         * 「谁」列的兜底顺序：插件名 → 来源（OneBot / 宿主 / …）→ 机器人实例名。
         *
         * 加来源这一档是因为 OneBot 客户端发的消息 `plugin` 是空串，
         * 以前一律显示成 `main`——和「机器人自己内建的菜单」长得一样，
         * 排查时分不出这句话是谁让发的。入站（gateway/webhook）不进这一档：
         * 那些行有 userName，本来就不会走到兜底。
         */
        const srcTag = x.source && x.source !== 'gateway' && x.source !== 'webhook'
          ? (SOURCE_LABEL[x.source] ?? String(x.source))
          : '';
        const actor = x.plugin && x.plugin !== '__core' ? x.plugin : (srcTag || x.botId || 'main');
        const who = x.userName || x.userId || actor;
        /**
         * 发言人：群名片优先（`userName` 现在就是群内昵称），QQ 昵称放第二行。
         *
         * 两个名字一样就只留一行——不然每行都重复一遍，反而更难扫。
         * 头像用缩略图（`s=640` 换成 `s=100`），一页 50 条不然要拖几百 KB。
         * openid / QQ 号**不进界面文字**，只放 `data-*`：调试和复制要用，
         * 但账本列表是给人扫的，塞两串长 id 只会把内容挤没。
         */
        const nick = String(x.nickname ?? '').trim();
        const card = String(x.card ?? '').trim();
        const name = String(x.userName ?? '').trim() || card || nick || who;
        const sub = nick && nick !== name ? nick : '';
        const av = ledgerAvatar(x.avatar);
        /**
         * 图片（v6）。缩略图是**浏览器缩放**出来的，不是真缩略图文件——
         * 框架零依赖，没有图片缩放能力。`loading="lazy"` 保证滚动到才下载，
         * 一页 50 条不会一上来就拉几十张图。
         *
         * 文件名是内容哈希，同一张图被转发多次只存一份、也只下载一次。
         */
        const thumbs = (Array.isArray(x.media) ? x.media : [])
          .filter((m) => m && m.url)
          .map((m) => `<a class="lg-thumb-a" href="${escapeHtml(m.url)}" target="_blank" rel="noopener"><img class="lg-thumb" src="${escapeHtml(m.url)}" alt="图片" loading="lazy" referrerpolicy="no-referrer"></a>`)
          .join('');
        /**
         * 行上的 `data-chat` / `data-kind` / `data-seq` 是「点这行跳到聊天页那条消息」
         * 用的（见 openChatAt）。以前这行只是一段文本：看到一句可疑的话，
         * 想看前后文只能自己切到聊天页、翻会话、再凭时间往上翻。
         */
        return `<tr data-chat="${escapeHtml(String(x.chatId ?? ''))}" data-kind="${escapeHtml(String(x.kind ?? ''))}" data-seq="${escapeHtml(String(x.seq ?? ''))}" data-name="${escapeHtml(ledgerView.name)}" title="点开这条会话" data-openid="${escapeHtml(String(x.openid ?? x.userId ?? ''))}" data-uin="${escapeHtml(String(x.uin ?? ''))}">
          <td class="lg-when">${escapeHtml(fmtWhen(x.at))}</td>
          <td class="lg-who" title="${escapeHtml(name)}">${av
          ? `<img class="who-av lg-av" src="${escapeHtml(av)}" alt="" loading="lazy" referrerpolicy="no-referrer">`
          : ''}<span class="lg-name">${escapeHtml(name)}</span>${sub
          ? `<span class="sub lg-sub">${escapeHtml(sub)}</span>`
          : ''}</td>
          <td class="lg-content">${escapeHtml(String(x.content ?? '').slice(0, 200))}${thumbs
          ? `<div class="lg-thumbs">${thumbs}</div>`
          : ''}</td>
        </tr>`;
      })
      .join('');
    renderLedgerPager();
  } catch (e) {
    /** 带重试：服务重启时 20 秒超时，用户点一下就能恢复，不用整页刷新 */
    body.innerHTML = `<tr><td colspan="3" class="empty">加载失败: ${escapeHtml(errText(e))} `
      + '<button type="button" class="btn small" data-ledger-retry>重试</button></td></tr>';
    body.querySelector('[data-ledger-retry]')?.addEventListener('click', () => loadLedgerRows());
  }
}

/**
 * 删除：先 dryRun 数一遍，让用户**输入那个数字**再真删。
 *
 * 为什么用 `prompt` 而不是 `confirmDialog`：这里要的不是「确定/取消」，
 * 而是「把条数打出来」。只点两下的删除对不可逆操作太轻了。
 */
async function ledgerDelete(cond) {
  try {
    const pre = await api('/api/ledger/delete', {
      method: 'POST',
      body: JSON.stringify({ ...cond, dryRun: true }),
    });
    const count = Number(pre?.count ?? 0);
    if (!count) return alert('这个条件下没有可删的记录');
    const typed = window.prompt(
      `将删除 ${count} 条记录，不可恢复。\n请输入 ${count} 确认：`,
      '',
    );
    if (typed === null) return;
    if (Number(typed) !== count) return alert('数字对不上，已取消');
    const r = await api('/api/ledger/delete', {
      method: 'POST',
      body: JSON.stringify({ ...cond, confirm: count }),
    });
    alert(r?.message || `删了 ${r?.removed ?? 0} 条`);
    await loadLedger();
    if (ledgerView.chatId) await loadLedgerRows();
  } catch (e) {
    alert(`删除失败: ${e.message}`);
  }
}

$('#ledgerChats')?.addEventListener('click', (e) => {
  const open = e.target.closest('[data-ledger-open]');
  if (open) {
    return openLedgerChat(open.getAttribute('data-ledger-open'), open.getAttribute('data-ledger-name') || '');
  }
  const del = e.target.closest('[data-ledger-del]');
  if (del) return ledgerDelete({ chatId: del.getAttribute('data-ledger-del') });
});

$('#ledgerPrev')?.addEventListener('click', () => goLedgerPage(ledgerView.page - 1));
$('#ledgerNext')?.addEventListener('click', () => goLedgerPage(ledgerView.page + 1));
/** 输入页码：回车或失焦都跳；输错（0 / 超范围）夹到合法区间 */
$('#ledgerPageInput')?.addEventListener('change', (e) => goLedgerPage(e.target.value));
$('#ledgerPageInput')?.addEventListener('keydown', (e) => {
  if (e.key !== 'Enter') return;
  e.preventDefault();
  goLedgerPage(e.target.value);
  e.target.blur();
});

$('#ledgerDelChat')?.addEventListener('click', () => {
  if (!ledgerView.chatId) return;
  return ledgerDelete({ chatId: ledgerView.chatId });
});

$('#ledgerRetention')?.addEventListener('change', (e) => {
  const input = $('#ledgerRetentionDays');
  if (!input) return;
  const custom = e.target.value === 'custom';
  input.style.display = custom ? '' : 'none';
  if (custom) input.focus();
});

$('#ledgerRetentionSave')?.addEventListener('click', async () => {
  const sel = $('#ledgerRetention');
  const input = $('#ledgerRetentionDays');
  const raw = sel?.value === 'custom' ? Number(input?.value) : Number(sel?.value);
  if (!Number.isInteger(raw) || raw < 0 || raw > 36500) return alert('天数要在 0–36500 之间（0 = 永久）');
  try {
    await api('/api/ledger/retention', { method: 'PUT', body: JSON.stringify({ days: raw }) });
    alert(raw === 0 ? '已改成永久保留' : `已改成保留 ${raw} 天，超出部分会在下次清理时删掉`);
    await loadLedger();
  } catch (e) {
    alert(`保存失败: ${e.message}`);
  }
});

/**
 * 图片留档保存。
 *
 * 打开时提醒「只从下一条开始」：用户最容易误以为打开就能补回以前的图，
 * 而那些附件的 URL 早过期了，补也补不回来。
 */
$('#ledgerImagesSave')?.addEventListener('click', async () => {
  const on = $('#ledgerSaveImages')?.checked === true;
  const kb = Number($('#ledgerImageMax')?.value);
  if (!Number.isFinite(kb) || kb < 64 || kb > 51200) return alert('单张上限要在 64–51200 KB 之间');
  try {
    await api('/api/ledger/images', {
      method: 'PUT',
      body: JSON.stringify({ saveImages: on, imageMaxKb: kb }),
    });
    alert(on ? `已开启图片留档（单张 ≤ ${kb} KB），从下一条消息开始生效` : '已关闭图片留档（已存的图还在，随账本一起删）');
    await loadLedger();
    /** 正在看某个会话就把列表也刷一遍，缩略图立刻出来 */
    if (ledgerView.chatId) await loadLedgerRows();
  } catch (e) {
    alert(`保存失败: ${e.message}`);
  }
});

$('#ledgerVacuum')?.addEventListener('click', async () => {
  try {
    const r = await api('/api/ledger/vacuum', { method: 'POST', body: '{}' });
    alert(r?.message || '已排队');
  } catch (e) {
    alert(`压缩失败: ${e.message}`);
  }
});

/** 换 openid：先预览条数，再要用户输入那个数——改历史数据比删更难挽回 */
$('#ledgerRemapGo')?.addEventListener('click', async () => {
  const from = String($('#ledgerRemapFrom')?.value ?? '').trim();
  const to = String($('#ledgerRemapTo')?.value ?? '').trim();
  const scope = $('#ledgerRemapScope')?.value ?? 'both';
  if (!from || !to) return alert('旧 openid 和新 openid 都要填');
  if (from === to) return alert('新旧是同一个，不用改');
  try {
    const pre = await api('/api/ledger/remap', {
      method: 'POST',
      body: JSON.stringify({ from, to, scope, dryRun: true }),
    });
    const total = Number(pre?.total ?? 0);
    if (!total) return alert('这个 openid 下没有记录');
    const typed = window.prompt(
      `将改动 ${total} 条（会话 ${pre.chat} / 发送者 ${pre.user}），改完不可自动还原。\n请输入 ${total} 确认：`,
      '',
    );
    if (typed === null) return;
    if (Number(typed) !== total) return alert('数字对不上，已取消');
    const r = await api('/api/ledger/remap', {
      method: 'POST',
      body: JSON.stringify({ from, to, scope, confirm: total }),
    });
    alert(r?.message || '已改完');
    await loadLedger();
  } catch (e) {
    alert(`改失败: ${e.message}`);
  }
});

$('#ledgerExport')?.addEventListener('click', () => {
  const q = ledgerView.chatId ? `?chatId=${encodeURIComponent(ledgerView.chatId)}` : '';
  window.location.href = `/api/ledger/export${q}`;
});

/** JSONL 才是「导回」用的格式：一行一条，正文里的换行不用转义 */
$('#ledgerExportJson')?.addEventListener('click', () => {
  const p = new URLSearchParams({ format: 'jsonl' });
  if (ledgerView.chatId) p.set('chatId', ledgerView.chatId);
  window.location.href = `/api/ledger/export?${p.toString()}`;
});

$('#ledgerImport')?.addEventListener('click', () => $('#ledgerImportFile')?.click());

$('#ledgerImportFile')?.addEventListener('change', async (e) => {
  const file = e.target.files?.[0];
  if (!file) return;
  try {
    const text = await file.text();
    const rows = text
      .split('\n')
      .map((l) => l.trim())
      .filter(Boolean)
      .map((l) => {
        try {
          return JSON.parse(l);
        } catch {
          return null;
        }
      })
      .filter(Boolean);
    if (!rows.length) {
      return alert('文件里没有可识别的记录。要的是「导出 JSON」那种一行一条的格式。');
    }
    if (!window.confirm(`将导入 ${rows.length} 行。重复的会自动跳过，继续？`)) return;
    const r = await api('/api/ledger/import', {
      method: 'POST',
      body: JSON.stringify({ rows }),
    });
    alert(r?.message || '导入完成');
    await loadLedger();
    if (ledgerView.chatId) await loadLedgerRows();
  } catch (err) {
    alert(`导入失败: ${err.message}`);
  } finally {
    /** 清掉，否则同一个文件选第二次不会触发 change */
    e.target.value = '';
  }
});

/* ---------------- 事件订阅与接收 ---------------- */

async function loadEvents() {
  const sum = $('#eventSummary');
  const wrap = $('#eventGroups');
  if (!sum || !wrap) return;

  let d;
  try {
    d = await api('/api/events');
  } catch (e) {
    sum.innerHTML = `<div class="empty">加载失败: ${escapeHtml(e.message)}</div>`;
    return;
  }

  sum.innerHTML = `
    <div class="ev-stat"><b>${d.total}</b><span>已登记事件</span></div>
    <div class="ev-stat"><b>${d.enabled.length}</b><span>已订阅 intent</span></div>
    <div class="ev-stat" title="内存计数，重启进程后归零"><b>${d.received}</b><span>本次启动收到过</span></div>
    <div class="ev-stat"><b>${d.intents}</b><span>intents 掩码</span></div>
  `;

  wrap.innerHTML = d.groups
    .map((g) => {
      const rows = g.items
        .map((it) => {
          const cls = !it.subscribed ? 'off' : it.count > 0 ? 'hit' : 'on';
          const meta = [
            it.intentName,
            it.message ? `→ Message(${it.message})` : '→ 原始 d',
            it.doc ? '' : '文档未列出',
          ]
            .filter(Boolean)
            .join(' · ');
          const right =
            it.count > 0
              ? `<span class="ev-count">${it.count} 次</span><span class="ev-ago">${fmtAgo(it.lastAt)}</span>`
              : `<span class="ev-never">${it.subscribed ? '等待中' : '未订阅'}</span>`;
          return `
            <div class="ev-row ${cls}">
              <b class="ev-dot ${cls}"></b>
              <code class="ev-name">${it.name}</code>
              <span class="ev-desc">${it.desc}<i class="ev-meta">${meta}</i></span>
              <span class="ev-right">${right}</span>
            </div>`;
        })
        .join('');
      return `
        <div class="ev-group">
          <div class="ev-group-hd">${g.group}<span>${g.items.length}</span></div>
          ${rows}
        </div>`;
    })
    .join('');
}

/* ---------------- 插件刷新与市场 ---------------- */

/** 重新扫描 plugins/ 目录，加载新放进去的、卸载已删除的 */
async function rescanPlugins() {
  const btn = $('#btnRescanPlugins');
  const old = btn.textContent;
  btn.disabled = true;
  btn.textContent = '刷新中…';
  try {
    const r = await api('/api/plugins/rescan', { method: 'POST', body: '{}' });
    const parts = [];
    if (r.added?.length) parts.push(`新加载：${r.added.join('、')}`);
    if (r.removed?.length) parts.push(`已卸载：${r.removed.join('、')}`);
    // 加载失败要说出来，不然用户只会看到「没有新插件」，以为插件没放进去
    if (r.errors?.length) {
      parts.push('加载失败：' + r.errors.map((e) => `${e.id}（${e.error}）`).join('、'));
    }
    const msg = parts.join('\n') || '没有发现新插件';
    await loadPlugins();
    await confirmDialog({ title: '刷新完成', message: msg, okText: '知道了' });
  } catch (e) {
    await confirmDialog({ title: '刷新失败', message: e.message, okText: '知道了' });
  } finally {
    btn.disabled = false;
    btn.textContent = old;
  }
}

/* ---------------- 下载源 ---------------- */

let MIRRORS = null;

/**
 * 「外接」页依赖卡的安装源下拉补过值没有。
 *
 * `loadMirrorBar()` 只在「插件」页跑，所以那张卡的下拉第一次显示时可能
 * 还停在 HTML 默认值上。补一次就够，之后不能反复覆盖——用户可能正在选。
 */
let NPM_CARD_BACKFILLED = false;

/**
 * 下载源选择器。
 *
 * 国内直连 GitHub 经常超时，插件市场和框架更新都会失败。
 * 这里不猜哪个快——把源列出来，配一个测速按钮，用户按自己网络挑。
 */
async function loadMirrorBar() {
  const sel = $('#mirrorSelect');
  if (!sel) return;

  try {
    const d = await api('/api/mirror');
    MIRRORS = d;
    sel.innerHTML = (d.presets || [])
      .map(
        (p) =>
          `<option value="${escapeHtml(p.id)}"${p.id === d.current?.id ? ' selected' : ''}>${escapeHtml(
            p.name,
          )}</option>`,
      )
      .join('');
    syncMirrorCustom();
    syncProxy();
    syncNpmRegistry();
    const preset = (d.presets || []).find((p) => p.id === d.current?.id);
    $('#mirrorTip').textContent = preset?.note ?? '';
  } catch {
    sel.innerHTML = '<option value="auto">自动</option>';
  }
}

/**
 * npm 源的几组控件。
 *
 * 同一个配置有两个入口：「插件」页的下载源那一行，和「外接」页的依赖卡片
 * ——后者才是用户装不上时待着的地方，不该逼他切页去找开关。
 * 两边显示同一个值、写同一份配置，所以统一在这里遍历，别各写一套。
 */
function npmRegistryEls() {
  return [
    { sel: $('#npmRegistrySelect'), inp: $('#npmRegistryCustom') },
    { sel: $('#onebotNpmRegistry'), inp: $('#onebotNpmRegistryCustom') },
  ].filter((p) => p.sel);
}

/**
 * npm 源那一行。
 *
 * 和「下载源」分开：那个改的是 GitHub 地址，这个改的是 npm registry——
 * 装插件依赖 / 外接依赖走的是后者。留空表示「跟随系统」，
 * 也就是不覆盖用户自己 `npm config set` 过的值。
 *
 * @param {{id?: string, custom?: string}} [cur] 要显示的选择，默认取已加载的配置
 */
function syncNpmRegistry(cur = MIRRORS?.npmRegistry ?? {}) {
  const id = String(cur.id ?? 'official');
  /** 官方源 = 跟随系统（留空），这样用户清掉选择后还能吃到自己的 .npmrc */
  const value = id === 'npmmirror' ? 'npmmirror' : id === 'custom' ? 'custom' : '';

  for (const { sel, inp } of npmRegistryEls()) {
    sel.value = value;
    if (!inp) continue;
    inp.hidden = value !== 'custom';
    if (value === 'custom') inp.value = cur.custom ?? '';
  }
}

/**
 * 从接口给的「实际生效的源」倒推下拉该选哪一项。
 *
 * `deps.registry` 是 `{url, source}`（真会走的地址 + 它是从哪来的），
 * 下拉要的是 `{id, custom}`。只有 `source === 'config'` 才说明用户真在面板里
 * 选过——环境变量 / `.npmrc` 生效时下拉就该显示「跟随系统」，那正是它的语义。
 */
function npmChoiceFromRegistry(reg) {
  if (reg?.source !== 'config') return { id: 'official', custom: '' };
  const hit = (reg.presets ?? []).find((x) => x.url && x.url === reg.url);
  if (hit && hit.id !== 'custom') return { id: hit.id, custom: '' };
  return { id: 'custom', custom: reg.url ?? '' };
}

/**
 * 只存 npm 源这一个字段。
 *
 * 不借道 `saveMirror()`：那个会把下载源 / 自定义前缀 / Gitee 令牌整包发一遍，
 * 而「外接」页的依赖卡完全可能在「插件」页从没打开过的情况下被用——
 * 那时那几个下拉还是空的，整包发上去就是拿空值覆盖用户已有设置
 * （Gitee 令牌被清掉最要命，且不会报错）。
 * 服务端现在对「没传的字段」保留原值，所以只发这一个字段是安全的。
 *
 * @param {string} value `''` / `'official'` / `'npmmirror'` / 完整 URL
 * @param {HTMLElement} [fromEl] 触发的那组控件，用来决定把错误显示在哪儿
 */
async function saveNpmRegistry(value, fromEl) {
  const inCard = String(fromEl?.id ?? '').startsWith('onebot');
  try {
    const r = await api('/api/mirror', {
      method: 'PUT',
      body: JSON.stringify({ npmRegistry: value }),
    });
    MIRRORS = { ...(MIRRORS ?? {}), npmRegistry: r.npmRegistry };
    syncNpmRegistry();
    /** 依赖卡里那一行「安装源：…」是渲染出来的，得重读一次才跟得上 */
    if (inCard) await loadOnebot();
  } catch (e) {
    const out = inCard ? $('#onebotDepsCheck') : $('#mirrorTip');
    if (out) {
      out.hidden = false;
      out.textContent = `切换安装源失败：${e.message}`;
    }
  }
}

/**
 * 接上一组 npm 源控件：改一边，另一边跟着变，然后统一走 `saveNpmRegistry()`。
 *
 * 镜像只是让两处显示一致，不参与保存——保存只看用户刚动的那一个。
 */
function bindNpmRegistry(selId, inpId) {
  const sel = $(`#${selId}`);
  const inp = $(`#${inpId}`);
  if (!sel) return;

  const other = () => npmRegistryEls().find((p) => p.sel !== sel);

  sel.addEventListener('change', () => {
    if (inp) inp.hidden = sel.value !== 'custom';
    const o = other();
    if (o) {
      o.sel.value = sel.value;
      if (o.inp) {
        o.inp.hidden = sel.value !== 'custom';
        if (sel.value === 'custom' && inp?.value) o.inp.value = inp.value;
      }
    }
    /** 选「自定义」时地址还空着，后端会（正确地）拒绝——等填完再保存 */
    if (sel.value !== 'custom') saveNpmRegistry(sel.value, sel);
  });

  inp?.addEventListener('change', () => {
    const o = other();
    if (o?.inp && o.sel.value === 'custom') o.inp.value = inp.value;
    saveNpmRegistry(inp.value.trim(), sel);
  });
}

/**
 * 代理栏：`auto` / `off` 是开关，其它值是具体地址。
 *
 * 选「手动填写」时才露输入框；**不要**在切到手动时立刻保存——那时地址还是空的，
 * 后端会（正确地）拒绝。等用户填完再提交。
 */
function syncProxy() {
  const sel = $('#proxySelect');
  const inp = $('#proxyCustom');
  const tip = $('#proxyTip');
  if (!sel) return;

  const setting = String(MIRRORS?.proxy?.setting ?? 'auto');
  const isUrl = setting !== 'auto' && setting !== 'off';
  sel.value = isUrl ? 'custom' : setting;
  if (inp) {
    inp.hidden = !isUrl;
    if (isUrl) inp.value = setting;
  }

  if (tip) {
    const p = MIRRORS?.proxy;
    if (isUrl) {
      tip.textContent = `当前：${setting}（手动）`;
    } else if (p?.active) {
      const from = { system: '系统设置', env: '环境变量' }[p.source] ?? p.source;
      tip.textContent = `当前：${p.active}（${from}）`;
    } else {
      tip.textContent = '当前：直连';
    }
  }
}

/** 选了「自定义前缀」才显示前缀框，选了「Gitee」才显示令牌框 */
function syncMirrorCustom() {
  const sel = $('#mirrorSelect');
  const inp = $('#mirrorCustom');
  const tok = $('#mirrorGiteeToken');
  if (!sel) return;
  if (inp) {
    inp.hidden = sel.value !== 'custom';
    if (!inp.hidden && !inp.value) inp.value = MIRRORS?.current?.custom ?? '';
  }
  if (tok) {
    tok.hidden = sel.value !== 'gitee';
    if (!tok.hidden && !tok.value) tok.value = MIRRORS?.current?.giteeToken ?? '';
  }
}

async function saveMirror() {
  const sel = $('#mirrorSelect');
  const inp = $('#mirrorCustom');
  const tok = $('#mirrorGiteeToken');
  const psel = $('#proxySelect');
  const pinp = $('#proxyCustom');
  const tip = $('#mirrorTip');
  if (!sel) return;

  // 「手动填写」时取输入框，其余取下拉值（auto / off）
  const proxy = psel?.value === 'custom' ? (pinp?.value ?? '').trim() : (psel?.value ?? 'auto');

  /** npm 源：选「自定义」时取输入框，其余取下拉值（空 = 跟随系统） */
  const nsel = $('#npmRegistrySelect');
  const ninp = $('#npmRegistryCustom');
  const npmRegistry = nsel?.value === 'custom' ? (ninp?.value ?? '').trim() : (nsel?.value ?? '');

  try {
    const r = await api('/api/mirror', {
      method: 'PUT',
      body: JSON.stringify({
        mirror: sel.value,
        mirrorCustom: inp?.value ?? '',
        giteeToken: tok?.value ?? '',
        proxy,
        npmRegistry,
      }),
    });
    MIRRORS = { ...(MIRRORS ?? {}), current: r.current, proxy: r.proxy, npmRegistry: r.npmRegistry };
    syncProxy();
    syncNpmRegistry();
    const preset = (MIRRORS.presets || []).find((p) => p.id === sel.value);
    if (tip) tip.textContent = `已切换：${preset?.name ?? sel.value}（立即生效）`;
  } catch (e) {
    if (tip) tip.textContent = `切换失败：${e.message}`;
  }
}

async function testMirrors() {
  const tip = $('#mirrorTip');
  const btn = $('#btnMirrorTest');
  if (!tip || !btn) return;

  btn.disabled = true;
  tip.textContent = '测速中（最多 6 秒）…';
  try {
    const d = await api('/api/mirror/test', {
      method: 'POST',
      body: JSON.stringify({ custom: $('#mirrorCustom')?.value ?? '' }),
    });
    const rows = (d.results || []).map((r) =>
      r.ok ? `${r.name} ${r.ms}ms` : `${r.name} ✗`,
    );
    const okCount = (d.results || []).filter((r) => r.ok).length;
    tip.textContent = `${okCount}/${(d.results || []).length} 可用：${rows.join(' · ')}`;
  } catch (e) {
    tip.textContent = `测速失败：${e.message}`;
  } finally {
    btn.disabled = false;
  }
}

/** 市场内容哈希开关的说明：关掉时必须把风险说清楚，别让用户以为照旧受保护 */
function setMarketHashHint(on) {
  const el = $('#marketHashHint');
  if (!el) return;
  el.textContent = on
    ? '安装 / 更新会比对索引 sha256，内容不符就拒绝。'
    : '已关闭：不再校验下载内容完整性，仅建议兼容旧索引时临时使用。';
}

/**
 * 拉市场数据并渲染。reveal=false 用于进插件页时的后台预拉：只填数据，不切页签。
 * 在途请求复用（loading），成功过的用缓存（loaded），只有 force 才真重拉。
 */
async function loadMarket({ reveal = true, force = false } = {}) {
  const box = $('#marketBox');
  const list = $('#marketList');
  const meta = $('#marketMeta');
  if (reveal) box.hidden = false;
  if (MARKET.loading && !force) return MARKET.loading;
  if (MARKET.loaded && !force) return;

  meta.textContent = '获取中…';
  list.innerHTML = '<div class="empty">正在从 GitHub 获取插件列表…</div>';
  // 下载源选择器：第一次拉数据时就准备好，切到市场页签不用再等
  if (!MIRRORS) loadMirrorBar();

  const task = (async () => {
    let d;
    try {
      d = await api('/api/market');
    } catch (e) {
      meta.textContent = '获取失败';
      list.innerHTML = `<div class="empty">${escapeHtml(e.message)}</div>`;
      return; // 不置 loaded：切到市场页签时会再试一次
    }

    meta.textContent = `${d.repo} · 更新于 ${d.updated || '未知'}`;
    // 内容哈希开关：后端只回「开 / 关」，老配置没字段时按默认开处理
    const hashBox = $('#marketVerifyHash');
    if (hashBox) {
      hashBox.checked = d.verifyHash !== false;
      setMarketHashHint(hashBox.checked);
    }
    // 网络不通时后端会退回本地缓存，得让用户知道这是旧数据
    if (d.stale) {
      meta.innerHTML =
        `${escapeHtml(d.repo)} · <span class="stale-tip">离线缓存（${escapeHtml(d.staleAge || '未知')}）</span>`;
    }
    if (!d.plugins.length) {
      MARKET.all = [];
      list.innerHTML = '<div class="empty">市场里还没有插件</div>';
      MARKET.loaded = true;
      return;
    }

    const upd = {};
    for (const u of d.updates || []) upd[u.id] = u;
    MARKET.all = d.plugins;
    MARKET.upd = upd;
    MARKET.loaded = true;
    buildMarketCats();
    renderMarketRows();
  })();
  MARKET.loading = task;
  try {
    await task;
  } finally {
    MARKET.loading = null;
  }
}

/** 市场数据与筛选状态 */
const MARKET = { all: [], upd: {}, q: '', tag: '', sort: '', loaded: false, loading: null };

/**
 * 插件声明的框架版本要求，可能是 `1.2.0` / `>=1.2.0` / `^1.2` 三种写法。
 * 只取第一段数字来比：面板不解析语义化范围，能挡住「装的框架太老」就够。
 */
function minFrameworkOf(spec) {
  const m = String(spec || '').match(/(\d+(?:\.\d+)*)/);
  return m ? m[1] : '';
}

/** 本框架版本：status 里带的，进市场页时用来判断插件声明的框架要求是否满足 */
let SELF_VERSION = '';

/** 搜索框和标签筛选都在前端做——索引就几十条，没必要每次都请求 */
function matchMarket(p) {
  const tag = MARKET.tag;
  if (tag) {
    const tags = [...(p.tags || []), p.category].filter(Boolean);
    if (!tags.includes(tag)) return false;
  }
  const q = MARKET.q.trim().toLowerCase();
  if (!q) return true;
  /**
   * 命令名也进搜索：用户往往记得「有个 /签到 的插件」，不记得插件叫什么。
   * 索引里 22/30 带 commands，不搜它等于把最有用的线索扔了。
   */
  return [p.id, p.name, p.description, p.author, ...(p.tags || []), ...(p.commands || [])]
    .filter(Boolean)
    .join(' ')
    .toLowerCase()
    .includes(q);
}

/** 用索引里出现过的标签填充筛选下拉 */
function buildMarketCats() {
  const sel = $('#marketCat');
  if (!sel) return;
  const tags = new Set();
  for (const p of MARKET.all) {
    for (const t of p.tags || []) tags.add(t);
    if (p.category) tags.add(p.category);
  }
  const keep = MARKET.tag || '';
  sel.innerHTML =
    '<option value="">全部分类</option>' +
    [...tags].sort().map((t) => `<option value="${escapeHtml(t)}">${escapeHtml(t)}</option>`).join('');
  sel.value = keep;
  buildCatChips();
}

/**
 * 分类计数 chip。
 * 下拉换成 chip 是为了让「哪个分类有内容、有几个」一眼可见——几十条插件时
 * 下拉里翻一遍才知道有没有东西。下拉本身保留，键盘和窄屏仍用它。
 */
function buildCatChips() {
  const sel = $('#marketCat');
  const filter = sel?.closest('.market-filter');
  if (!filter) return;
  let box = $('#catChips');
  if (!box) {
    box = document.createElement('div');
    box.id = 'catChips';
    box.className = 'cat-chips';
    filter.insertAdjacentElement('afterend', box);
  }
  const counts = new Map();
  for (const p of MARKET.all) {
    for (const t of new Set([...(p.tags || []), p.category].filter(Boolean))) {
      counts.set(t, (counts.get(t) || 0) + 1);
    }
  }
  // 条目多的排前面，同样多按名字排，避免每次刷新顺序乱跳
  const order = [...counts.keys()].sort(
    (a, b) => counts.get(b) - counts.get(a) || a.localeCompare(b, 'zh')
  );
  const chips = [
    `<button type="button" class="cat-chip${MARKET.tag ? '' : ' on'}" data-cat="">全部 <b>${MARKET.all.length}</b></button>`,
    ...order.map(
      (t) =>
        `<button type="button" class="cat-chip${MARKET.tag === t ? ' on' : ''}" data-cat="${escapeHtml(t)}">${escapeHtml(t)} <b>${counts.get(t)}</b></button>`
    ),
  ];
  box.innerHTML = chips.join('');
}

/** 只改高亮，不重建——重建会让横向滚动的 chip 条跳回开头 */
function syncCatChips() {
  $$('#catChips .cat-chip').forEach((c) => {
    c.classList.toggle('on', (c.dataset.cat || '') === (MARKET.tag || ''));
  });
}

function renderMarketRows() {
  const list = $('#marketList');
  const upd = MARKET.upd;
  const shown = MARKET.all.filter(matchMarket);
  syncCatChips();

  // 排序只动Shown数组，不改 MARKET.all（分类 chip 的计数依赖原始顺序）
  if (MARKET.sort === 'name') {
    shown.sort((a, b) => String(a.name || a.id).localeCompare(String(b.name || b.id), 'zh-CN'));
  } else if (MARKET.sort === 'version') {
    shown.sort((a, b) => compareVersion(b.version, a.version));
  }
  // 「最近收录」已移除：它依赖的 addedAt 在索引 schema 4 已退役，
  // 排序恒为 0 等于没有功能。热度/最新发布要等索引采集 publishedAt/downloads
  // 之后再上，别用假数据冒充。

  const count = $('#marketCount');
  if (count) count.textContent = `显示 ${shown.length} / ${MARKET.all.length}`;

  if (!shown.length) {
    list.innerHTML = `<div class="empty">没有匹配的插件${
      MARKET.q || MARKET.tag ? '，换个关键词或分类试试' : ''
    }${MARKET.q || MARKET.tag ? emptyAction('清除筛选', 'clear-market') : ''}</div>`;
    return;
  }

  list.innerHTML = shown
    .map(
      (p) => {
        const u = upd[p.id];
        return `
      <div class="plugin">
        <div class="plugin-body">
          <div class="plugin-head">
            <div class="plugin-title">
              <span class="name">${escapeHtml(p.name || p.id)}</span>
              <span class="hint plugin-ver">v${escapeHtml(p.version || '0.0.0')}</span>
              ${u ? `<span class="upd-tag">可更新 ${escapeHtml(u.current)} → ${escapeHtml(u.latest)}</span>` : ''}
            </div>
            ${
              p.installed
                ? '<span class="badge on plugin-status">已安装</span>'
                : ''
            }
          </div>
          ${p.description ? `<div class="plugin-desc">${escapeHtml(p.description)}</div>` : ''}
          <div class="plugin-meta">
            <span class="plugin-id">${escapeHtml(p.id)}</span>
            <span class="kind-tag ${p.runtime === 'node' ? 'int' : 'ext'}">
              ${p.runtime === 'node' ? '内建 · node' : '外部 · ' + escapeHtml(p.runtime || '')}
            </span>
            ${verifyTag(p)}
            ${p.author ? `<span class="hint plugin-author" title="${escapeHtml('作者 ' + p.author)}">by ${escapeHtml(p.author)}</span>` : ''}
            ${u ? `<span class="hint">本地 v${escapeHtml(u.current)}</span>` : ''}
            ${(() => {
              /**
               * 命令名：用户找插件常常只记得命令（「有个 /签到 的」），
               * 记得插件名的反而是少数。索引里 22/30 带这个字段。
               */
              const cmds = (p.commands || []).filter(Boolean);
              if (!cmds.length) return '';
              const shownCmds = cmds.slice(0, 3).join(' ');
              const more = cmds.length > 3 ? ` 等 ${cmds.length} 个` : '';
              return `<span class="hint plugin-cmds" title="${escapeHtml(cmds.join('、'))}">${escapeHtml(shownCmds)}${escapeHtml(more)}</span>`;
            })()}
            ${(() => {
              /**
               * 框架版本要求：装错版本会在加载时报一堆看不懂的错，
               * 不如在卡片上直接标出来。本框架版本太老就标红。
               */
              const need = minFrameworkOf(p.frameworkVersion);
              if (!need) return '';
              const low = Boolean(SELF_VERSION) && compareVersion(SELF_VERSION, need) < 0;
              return low
                ? `<span class="hint plugin-fw is-warn" title="${escapeHtml(`这个插件要求框架 ${need} 以上，当前 ${SELF_VERSION}。装上去可能直接报错。`)}">需框架 ${escapeHtml(need)}+</span>`
                : `<span class="hint plugin-fw" title="插件声明的框架版本要求">需框架 ${escapeHtml(need)}+</span>`;
            })()}
          </div>
          ${(() => {
            /**
             * 更新说明：索引里目前 30 个插件一个都没填，所以只能显示占位。
             * 有值时取前三行——卡片上放全文没人看，想看全的点进详情。
             */
            const raw = Array.isArray(p.changelog) ? p.changelog.join('\n') : String(p.changelog || '');
            const lines = raw.split('\n').map((l) => l.trim()).filter(Boolean);
            if (!lines.length) return '<div class="plugin-changelog is-empty">更新说明：作者未提供</div>';
            const head = lines.slice(0, 3).map((l) => `<div>${escapeHtml(l)}</div>`).join('');
            const rest = lines.length > 3 ? `<div class="hint">还有 ${lines.length - 3} 条</div>` : '';
            return `<div class="plugin-changelog" title="${escapeHtml(raw)}">${head}${rest}</div>`;
          })()}
          ${
            p.credits
              ? `<div class="plugin-credits" title="${escapeHtml(p.credits)}">${escapeHtml(p.credits)}</div>`
              : ''
          }
          ${(p.tags || []).length ? `<div class="plugin-tags">${p.tags.map((t) => `<span class="tag">${escapeHtml(t)}</span>`).join('')}</div>` : ''}
        </div>
        <div class="plugin-actions">
          ${
            u
              ? `<button class="btn small primary" data-update="${escapeHtml(p.id)}" data-name="${escapeHtml(p.name || p.id)}" data-from="${escapeHtml(u.current)}" data-to="${escapeHtml(u.latest)}">更新到 ${escapeHtml(u.latest)}</button>`
              : p.installed
                ? ''
                : `<button class="btn small primary" data-install="${escapeHtml(p.id)}">安装</button>`
          }
        </div>
      </div>`;
      },
    )
    .join('');

  $$('[data-install]').forEach((b) => {
    b.addEventListener('click', () => installFromMarket(b.dataset.install, b));
  });
  $$('[data-update]').forEach((b) => {
    b.addEventListener('click', () => updateFromMarket(b.dataset.update, b));
  });
}

/** 一键更新全部有新版 的插件 */
async function updateAllFromMarket() {
  let count = 0;
  let names = '';
  try {
    /**
     * 不带 `force=1`：这份结果进页面时刚拉过一次，缓存里就是最新的。
     * 强制刷新意味着再走一趟市场索引（秒级），而我们只是要个列表文案。
     * 真要重查，后端在缓存过期时也会先返回旧值、后台刷新。
     */
    const d = await api('/api/plugins/updates');
    count = (d.updates || []).length;
    names = (d.updates || []).map((u) => `${u.name || u.id} ${u.current}→${u.latest}`).join('\n');
  } catch {
    /* 拿不到详情就用通用文案 */
  }
  if (!count) {
    alert('没有可更新的插件');
    return;
  }

  const ok = await confirmDialog({
    title: `更新 ${count} 个插件`,
    message:
      `以下插件会被覆盖更新：\n\n${escapeHtml(names)}\n\n` +
      '<b>插件目录会被整体覆盖</b>——手动改过的代码会丢失。' +
      '玩家存档在 <code>data/</code> 下，不受影响。\n\n' +
      '更新后会自动重载。',
    okText: '全部更新',
  });
  if (!ok) return;

  /**
   * 批量更新走一个接口：服务端只同步一次市场仓库，比前端循环 N 次快得多。
   * 代价是拿不到逐条进度，所以按钮进 loading 态——否则几秒里界面一动不动，
   * 用户会再点一次。结果也不再 `alert`（阻塞、还要多点一下），改成 toast：
   * 成功一条汇总，失败逐条说清是哪个插件、为什么。
   */
  const btn = $('#lnkUpdateAll');
  /** `<a>` 没有 disabled，用 aria-disabled + 样式表达「正在跑」，并挡住重复点 */
  if (btn) {
    if (btn.getAttribute('aria-disabled') === 'true') return;
    btn.setAttribute('aria-disabled', 'true');
    btn.classList.add('is-busy');
    btn.textContent = `更新中…（共 ${count} 个）`;
  }
  toast(`开始更新 ${count} 个插件…`, 'ok');
  try {
    const r = await api('/api/market/update-all', { method: 'POST', body: '{}' });
    const done = r.updated?.length ?? 0;
    toast(`更新完成：成功 ${done} 个${r.skipped?.length ? `，跳过 ${r.skipped.length} 个` : ''}`, done ? 'ok' : 'warn');
    for (const f of r.failed ?? []) toast(`${f.id} 更新失败：${f.error}`, 'error');
    await loadPlugins();
    // 市场页开着才刷，关着就别白等一次索引
    if (activeSubtab === 'market') await loadMarket({ force: true });
  } catch (e) {
    toast('批量更新失败: ' + errText(e), 'error');
  } finally {
    if (btn) {
      btn.removeAttribute('aria-disabled');
      btn.classList.remove('is-busy');
      btn.textContent = '全部更新';
    }
  }
}

/**
 * 更新插件。会覆盖本地目录，必须先跟用户说清楚。
 *
 * 版本号直接用按钮上带的（`applyUpdateMarks` 写的 `data-from` / `data-to`），
 * **不再为了弹窗去 `updates?force=1` 查一次**：那一下要么整轮拉市场索引（秒级），
 * 要么命中缓存白等。用户点完按钮几秒没反应，只会以为没点上。
 */
async function updateFromMarket(id, btn) {
  const from = btn?.dataset?.from || '';
  const to = btn?.dataset?.to || '';
  const name = btn?.dataset?.name || id;

  const ok = await confirmDialog({
    title: `更新插件「${name}」`,
    message:
      `将把 <b>${escapeHtml(id)}</b> 从 ` +
      `<b>v${escapeHtml(from || '?')}</b> 更新到 <b>v${escapeHtml(to || '?')}</b>。<br><br>` +
      '<b>插件目录会被整体覆盖</b>——如果你手动改过这个插件的代码，改动会丢失。' +
      '玩家存档在 <code>data/</code> 下，不受影响。<br><br>' +
      '更新后会自动重载插件。',
    okText: '确认更新',
  });
  if (!ok) return;

  // 下载 + 解包要好几秒，点了就先给反馈，别让界面一动不动
  const label = btn?.textContent;
  if (btn) {
    btn.disabled = true;
    btn.textContent = '更新中…';
  }
  try {
    const r = await api('/api/market/update', {
      method: 'POST',
      body: JSON.stringify({ id }),
    });
    if (btn) btn.textContent = '已更新';
    await loadPlugins();
    // 市场页开着才刷：它=又一次索引拉取，关着就是白等
    if (activeSubtab === 'market') await loadMarket({ force: true });
    if (r.error) alert(r.error);
  } catch (e) {
    alert('更新失败: ' + e.message);
    if (btn) {
      btn.disabled = false;
      btn.textContent = label || '重试';
    }
  }
}

async function installFromMarket(id, btn) {
  const ok = await confirmDialog({
    title: `安装插件「${id}」`,
    message:
      // 这里走 innerHTML：加粗要用 <b>，写 `**…**` 只会显示成两个星号
      '插件代码会从 GitHub 拉下来，并<b>在当前进程里运行</b>。\n\n' +
      '只装你信得过的来源——它能读到机器人的全部数据。',
    okText: '确认安装',
  });
  if (!ok) return;

  btn.disabled = true;
  btn.textContent = '安装中…';
  try {
    const r = await api('/api/market/install', { method: 'POST', body: JSON.stringify({ id }) });
    await loadPlugins();
    // 装完要刷新市场数据（「已安装」标记会变），但别强行把用户切到市场页签
    await loadMarket({ reveal: false, force: true });
    await confirmDialog({
      title: '安装完成',
      message: r.added?.length
        ? `已加载：${r.added.join('、')}`
        : r.errors?.length
          ? `插件已安装，但加载失败：\n${r.errors.map((e) => `${e.id}：${e.error}`).join('\n')}`
          : '插件已安装，但没能自动加载，看日志找原因',
      okText: '知道了',
    });
  } catch (e) {
    await confirmDialog({ title: '安装失败', message: e.message, okText: '知道了' });
    btn.disabled = false;
    btn.textContent = '安装';
  }
}

$('#btnRescanPlugins')?.addEventListener('click', rescanPlugins);

// 统计：换时间范围、手动刷新
$('#btnRefreshStats')?.addEventListener('click', loadStats);
$('#btnDoctor')?.addEventListener('click', () => loadDoctor({ expand: true }));

// 导出：直接开下载，不用 fetch——会话在 Cookie 里，浏览器自己会带上
$('#btnExportStats')?.addEventListener('click', () => {
  const days = Number($('#statsDays')?.value) || 7;
  const q = new URLSearchParams({ days: String(days) });
  if (CURRENT_BOT) q.set('bot', CURRENT_BOT);
  window.location.href = `/api/stats/export?${q}`;
});
$('#statsDays')?.addEventListener('change', loadStats);
$('#btnRefreshMarket')?.addEventListener('click', () => loadMarket({ force: true }));

// 市场筛选：纯前端过滤，输入防抖，避免每次按键都重画整个网格
const onMarketSearch = debounce((v) => { MARKET.q = v; renderMarketRows(); });
$('#marketSearch')?.addEventListener('input', (e) => onMarketSearch(e.target.value));
$('#marketCat')?.addEventListener('change', (e) => {
  MARKET.tag = e.target.value;
  renderMarketRows();
});
$('#marketSort')?.addEventListener('change', (e) => {
  MARKET.sort = e.target.value;
  renderMarketRows();
});

// 已安装列表筛选：都是从缓存重渲染，不碰后端
/** 筛选条件一变，手机端的分页要回到第一页，否则会停在上一次的「显示更多」位置 */
const resetPluginPage = () => { PLUGINS.shown = PLUGIN_PAGE; };
const onPluginSearch = debounce((v) => { PLUGINS.q = v; resetPluginPage(); renderPluginRows(); });
$('#pluginSearch')?.addEventListener('input', (e) => onPluginSearch(e.target.value));
$('#pluginStatus')?.addEventListener('change', (e) => {
  PLUGINS.status = e.target.value;
  resetPluginPage();
  renderPluginRows();
});
$('#pluginSort')?.addEventListener('change', (e) => {
  PLUGINS.sort = e.target.value;
  resetPluginPage();
  renderPluginRows();
});
/** 手机端「显示更多」：只把渲染窗口往前推一页，不重新请求后端 */
document.addEventListener('click', (e) => {
  if (!e.target?.closest?.('[data-plugin-more]')) return;
  PLUGINS.shown += PLUGIN_PAGE;
  renderPluginRows();
});

// 视图切换：两份控件共用一份偏好（已安装 / 市场同步切换）
document.addEventListener('click', (e) => {
  const btn = e.target.closest?.('.view-btn');
  if (!btn || !PLUGIN_VIEWS.includes(btn.dataset.view)) return;
  try { localStorage.setItem(PLUGIN_VIEW_KEY, btn.dataset.view); } catch {}
  applyPluginView();
});
// 分类 chip 与下拉是同一份状态：点 chip 也把下拉同步过去，键盘用户不受影响
document.addEventListener('click', (e) => {
  const chip = e.target.closest?.('.cat-chip');
  if (!chip) return;
  MARKET.tag = chip.dataset.cat || '';
  const sel = $('#marketCat');
  if (sel) sel.value = MARKET.tag;
  renderMarketRows();
});

// 下载源：换源立即保存并生效，测速只是给个参考
$('#btnMirrorTest')?.addEventListener('click', testMirrors);
$('#mirrorSelect')?.addEventListener('change', () => {
  syncMirrorCustom();
  saveMirror();
});
$('#mirrorCustom')?.addEventListener('change', saveMirror);
$('#mirrorGiteeToken')?.addEventListener('change', saveMirror);

/**
 * npm 源：选「自定义」只露出输入框（此时地址还空着，后端会正确地拒绝），
 * 其余选项立即保存。两处入口（插件页 / 外接页依赖卡）都接上，互相镜像。
 */
bindNpmRegistry('npmRegistrySelect', 'npmRegistryCustom');
bindNpmRegistry('onebotNpmRegistry', 'onebotNpmRegistryCustom');

/**
 * 代理：选「自动 / 直连」立即保存；选「手动填写」只露出输入框，等填完再保存。
 *
 * **不能在这里调 syncProxy()**：它是「按已保存的设置回填下拉」，
 * 用户刚选的值还没保存，调一下就把选择弹回去（实测：选「自动」瞬间跳回「手动」）。
 */
$('#proxySelect')?.addEventListener('change', (e) => {
  const v = e.target.value;
  const inp = $('#proxyCustom');
  if (v === 'custom') {
    if (inp) {
      inp.hidden = false;
      inp.focus?.();
    }
    return;
  }
  saveMirror();
});
$('#proxyCustom')?.addEventListener('change', saveMirror);

/**
 * 市场内容哈希校验：改完立即落盘生效，不重启。
 * 失败时把勾选弹回去——安全开关最怕「面板显示开着、后端其实没保存」的假状态。
 */
$('#marketVerifyHash')?.addEventListener('change', async (e) => {
  const on = e.target.checked;
  try {
    const r = await api('/api/market/settings', {
      method: 'PUT',
      body: JSON.stringify({ verifyHash: on }),
    });
    const actual = r?.verifyHash !== false;
    if (actual !== on) e.target.checked = actual;
    setMarketHashHint(actual);
    toast(`内容哈希校验已${actual ? '开启' : '关闭'}`, actual ? 'ok' : 'info');
  } catch (err) {
    e.target.checked = !on;
    setMarketHashHint(!on);
    toast(`保存失败：${errText(err)}`, 'error');
  }
});

/* 子页签：切到市场时确保数据拉过；切回已安装只切显隐，不产生请求 */
$$('[data-plugin-subtab]').forEach((btn) => {
  btn.addEventListener('click', () => {
    const to = btn.dataset.pluginSubtab;
    setPluginSubtab(to);
    if (to === 'market') safeLoad('market', () => loadMarket({ reveal: true }));
  });
});

/* ---------------- 插件设置面板 ---------------- */

let PP = null; // 当前打开面板的插件数据

async function openPluginPanel(id) {
  try {
    PP = await api(`/api/plugins/${encodeURIComponent(id)}/panel`);
  } catch (e) {
    await confirmDialog({ title: '打不开', message: e.message, okText: '知道了' });
    return;
  }
  $('#ppTitle').textContent = `${PP.name} · 设置`;
  renderPPConfig();
  renderPPData();
  renderPPDash();
  switchPPTab('config');
  // 拍一份「刚打开时」的表单快照，关闭时用它判断有没有改动
  PP.baseline = ppSnapshot();
  $('#pluginPanelMask').hidden = false;
}

/**
 * 把插件设置表单里所有字段的**当前值**拍成 { key: value }。
 *
 * 刻意读表单而不是用接口返回值：接口返回的是脱敏后的配置（secret 是 ***），
 * 拿它当基线会让「用户没动过的密钥字段」永远和基线不相等，一关就误报。
 */
function ppSnapshot() {
  const out = {};
  $$('[data-cfg]').forEach((el) => {
    const k = el.dataset.cfg;
    const type = PP?.schema?.[k]?.type;
    if (type === 'boolean') out[k] = el.checked;
    else if (type === 'number') out[k] = Number(el.value);
    else out[k] = el.value;
  });
  return out;
}

/** 和快照比，返回改动过的字段名。json 类型按字符串比，避免格式空白差异。 */
function ppChanged() {
  if (!PP?.baseline) return [];
  const now = ppSnapshot();
  return Object.keys(now).filter((k) => String(now[k]) !== String(PP.baseline[k]));
}

/** 关闭插件设置面板。有未保存改动时先问一句。 */
async function closePluginPanel() {
  const changed = ppChanged();
  if (changed.length) {
    const choice = await askDialog({
      title: '设置还没保存',
      message: `「${PP.name}」有 ${changed.length} 项改动没保存：\n${changed.slice(0, 6).join('、')}${changed.length > 6 ? ' 等' : ''}`,
      actions: [
        { label: '留在此页', value: 'cancel' },
        { label: '不保存，关闭', value: 'discard' },
        { label: '保存并关闭', value: 'save', kind: 'primary' },
      ],
    });
    if (choice === 'cancel') return;
    if (choice === 'save' && !(await savePPConfig({ silent: true }))) return; // 保存失败留在原地
  }
  $('#pluginPanelMask').hidden = true;
}

function switchPPTab(name) {
  $$('.pp-tab').forEach((b) => b.classList.toggle('active', b.dataset.pp === name));
  $('#ppConfig').hidden = name !== 'config';
  $('#ppData').hidden = name !== 'data';
  $('#ppDash').hidden = name !== 'dash';
  $('#ppGroups').hidden = name !== 'groups';
  $('#ppSave').hidden = name !== 'config';
  $('#ppReset').hidden = name !== 'config';
  if (name === 'groups') renderPPGroups();
}

/**
 * 「分群开关」标签：这个插件在哪些群是关的。
 *
 * 和群页面那个「插件」弹窗读写同一份配置（cfg.plugins.groups），
 * 只是视角反过来——那边是「一个群能开哪些」，这边是「一个插件在哪些群关」。
 */
async function renderPPGroups() {
  const box = $('#ppGroups');
  if (!box) return;
  box.innerHTML = '<div class="empty">读取中…</div>';

  let d;
  try {
    d = await api(`/api/plugins/${encodeURIComponent(PP.id)}/groups`);
  } catch (e) {
    box.innerHTML = `<div class="empty">读取失败: ${escapeHtml(e.message)}</div>`;
    return;
  }
  if (!d.groups?.length) {
    box.innerHTML = '<div class="empty">还没有群。把机器人拉进群后这里会自动出现。</div>';
    return;
  }

  const g = d.global ?? { mode: 'all', list: [] };
  const gText =
    g.mode === 'all'
      ? '全部启用'
      : `${g.mode === 'exclude' ? '排除' : '仅启用'} ${(g.list ?? []).length} 个`;
  box.innerHTML =
    `<div class="pp-hint">取消勾选 = 这个群不用这个插件；其它群照全局来（全局：${escapeHtml(gText)}）。改完立即生效。</div>` +
    d.groups
      .map((x) => {
        /**
         * 群名优先，没有名字就用备注，再没有才退回 openid 前缀。
         *
         * 以前这里固定渲染「名字 + shortId」两行，而名字永远是空的，
         * 于是每个群都是同一串 `577C4A90…` 出现两次——用户根本分不清
         * 要在哪个群关掉插件。现在把第二行让给「最近活跃」，
         * 认不出名字时至少能靠时间对上号。
         */
        const title = x.name || x.note || '';
        const label = title ? escapeHtml(title) : escapeHtml(shortId(x.chatId));
        const meta = [
          title ? escapeHtml(shortId(x.chatId)) : '',
          x.lastActiveAt ? escapeHtml(agoText(x.lastActiveAt)) : '还没说过话',
        ]
          .filter(Boolean)
          .join(' · ');
        return `<label class="gplug-item">
          <input type="checkbox" data-gid="${escapeHtml(x.chatId)}" ${x.enabled ? 'checked' : ''}>
          <span class="gp-name">${label}</span>
          <span class="gp-id">${meta}</span>
        </label>`;
      })
      .join('');

  box.querySelectorAll('input[data-gid]').forEach((cb) => {
    cb.addEventListener('change', async () => {
      cb.disabled = true;
      try {
        await api(`/api/plugins/${encodeURIComponent(PP.id)}/groups`, {
          method: 'PUT',
          body: JSON.stringify({ chatId: cb.dataset.gid, enabled: cb.checked }),
        });
      } catch (e) {
        cb.checked = !cb.checked;
        await confirmDialog({ title: '改不了', message: e.message, okText: '知道了' });
      } finally {
        cb.disabled = false;
      }
    });
  });
}

/**
 * 「运行数据」标签：插件自己决定显示什么。
 * 数据来自插件导出的 dashboard() 或 ctx.setDashboard()，框架只负责排版。
 */
function renderPPDash() {
  const box = $('#ppDash');
  const d = PP.dashboard;
  if (!d || (!d.metrics?.length && !d.note)) {
    box.innerHTML =
      '<div class="empty">这个插件没有提供运行数据。<br>' +
      '插件可以导出 <code>dashboard()</code> 或用 <code>ctx.setDashboard()</code> 上报。</div>';
    return;
  }

  const cards = (d.metrics ?? [])
    .map(
      (m) => `
      <div class="dash-card">
        <div class="dash-k">${escapeHtml(m.label)}</div>
        <div class="dash-v">${escapeHtml(m.value)}${
          m.unit ? `<span class="dash-unit">${escapeHtml(m.unit)}</span>` : ''
        }</div>
        ${m.hint ? `<div class="dash-hint">${escapeHtml(m.hint)}</div>` : ''}
      </div>`,
    )
    .join('');

  box.innerHTML =
    (cards ? `<div class="dash-grid">${cards}</div>` : '') +
    (d.note ? `<pre class="dash-note">${escapeHtml(d.note)}</pre>` : '') +
    `<div class="pp-hint" style="margin-top:10px">插件上报于 ${new Date(
      d.updatedAt || Date.now(),
    ).toLocaleTimeString()}</div>`;
}

/**
 * 把配置里的时间值转成 `<input type="datetime-local">` 认的 `YYYY-MM-DDTHH:mm`。
 *
 * 存的是 ISO 字符串（带 Z 或时区），输入框只吃本地时间；直接塞 ISO 进去
 * 浏览器会当成非法值、显示成空白，用户以为没存上。
 */
function toLocalInput(v) {
  const s = String(v ?? '').trim();
  if (!s) return '';
  const d = new Date(s);
  if (Number.isNaN(d.getTime())) return '';
  const pad = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

/**
 * 多选控件：一组复选框。
 *
 * 用容器 `data-multi="键名"` 标记，**不给每个复选框挂 `data-cfg`**——
 * `savePPConfig` 是按 `[data-cfg]` 逐个取值的，同一键出现多次只会留下最后一个。
 * 容器由 `savePPConfig` 单独收集成一个数组。
 */
function multiChecks(id, options, value) {
  const picked = new Set(
    (Array.isArray(value) ? value : value === undefined || value === null || value === '' ? [] : [value])
      .map(String),
  );
  const items = (options || [])
    .map((o) => (o && typeof o === 'object' ? { value: o.value, label: o.label ?? o.value } : { value: o, label: o }))
    .map(({ value: val, label }) => {
      const on = picked.has(String(val));
      return `<label class="pp-check"><input type="checkbox" value="${escapeHtml(String(val))}" ${
        on ? 'checked' : ''
      }> ${escapeHtml(String(label))}</label>`;
    })
    .join('');
  return `<span class="pp-multi" data-multi="${id}">${items || '<i>没有可选项（作者没写 options）</i>'}</span>`;
}

function renderPPConfig() {
  const keys = Object.keys(PP.schema || {});
  const box = $('#ppConfig');
  if (!keys.length) {
    box.innerHTML =
      '<div class="empty">这个插件没有声明可配置项。<br>' +
      '在插件的 config 里写默认值，就会自动出现在这里。</div>';
    return;
  }

  /**
   * 「快速填入」预设。
   *
   * 一次填好几个字段（比如换了服务商，baseUrl 和 model 要一起改），
   * 所以按钮放在整个表单上面，不是挂在某一个字段旁边。
   * 只填表，不保存——用户还能改完再点保存，填错了也不会直接落盘。
   */
  const presets = Array.isArray(PP.presets) ? PP.presets : [];
  const presetBar = presets.length
    ? `<div class="pp-presets">
         <span class="pp-presets-label">快速填入</span>
         ${presets
           .map(
             (p, i) =>
               `<button type="button" class="btn small" data-preset="${i}" title="${escapeHtml(
                 p.desc || '',
               )}">${escapeHtml(p.name || '预设')}</button>`,
           )
           .join('')}
       </div>
       <div class="pp-hint pp-presets-tip" hidden></div>`
    : '';

  /**
   * 两个面板分属两个进程：想调「接话策略」的人常常跑去 DSH 能力页，
   * 想调「记不记得」的人又跑来这里（调研报告 §16.4-1）。各留一行指路。
   * 认插件用 schema 里的 `decide`（ai-chat 独有）兜底，光比 id 在改名后会失效。
   */
  const isAiChat = PP.id === 'ai-chat' || Object.hasOwn(PP.schema || {}, 'decide');
  const crossHint = isAiChat
    ? '<div class="pp-hint">记忆、心情、主动搭话、扩展不在这里，在 DSH 侧栏「能力」页；'
      + '这一页只管什么时候接话、防吵、冷却和合并。</div>'
    : '';

  box.innerHTML = crossHint + presetBar + keys
    .map((k) => {
      const s = PP.schema[k];
      const v = PP.config?.[k] ?? s.default;
      const id = escapeHtml(k);
      let input;
      // 作者声明了 min/max/pattern/required 就带上，浏览器先拦一道；
      // 后端 setConfig 还会再校验一次（面板不是唯一入口）
      const attrs = [
        s.min !== undefined ? `min="${escapeHtml(String(s.min))}"` : '',
        s.max !== undefined ? `max="${escapeHtml(String(s.max))}"` : '',
        s.pattern ? `pattern="${escapeHtml(s.pattern)}"` : '',
        s.required ? 'required' : '',
        s.placeholder ? `placeholder="${escapeHtml(s.placeholder)}"` : '',
      ]
        .filter(Boolean)
        .join(' ');

      if (s.type === 'boolean') {
        /**
         * 内层**不能用 label**：外层已经是 `<label class="pp-field">`，
         * HTML 规范不允许 label 嵌套 label，浏览器会重新解析这段，
         * 结果就是复选框和文字竖着排、位置也歪。
         */
        input = `<span class="pp-switch"><input type="checkbox" data-cfg="${id}" ${
          v ? 'checked' : ''
        }> <span class="pp-switch-text">${v ? '开' : '关'}</span></span>`;
      } else if (s.type === 'number') {
        input = `<input type="number" data-cfg="${id}" value="${Number(v) || 0}" ${attrs}>`;
      } else if (s.type === 'select') {
        /**
         * 选项可以是纯字符串，也可以是 `{ value, label }`。
         *
         * 后者是为了「值给代码、文字给人」：比如 access 的值必须是
         * `allowlist`（代码里要判断），但下拉里写「只白名单」才好懂。
         * 值用 value 属性带上，显示用 label。
         */
        input = `<select data-cfg="${id}">${(s.options || [])
          .map((o) => {
            const val = o && typeof o === 'object' ? o.value : o;
            const text = o && typeof o === 'object' ? (o.label ?? o.value) : o;
            return `<option value="${escapeHtml(String(val))}" ${
              val === v ? 'selected' : ''
            }>${escapeHtml(String(text))}</option>`;
          })
          .join('')}</select>`;
      } else if (s.type === 'json') {
        input = `<textarea data-cfg="${id}" rows="4">${escapeHtml(JSON.stringify(v ?? null, null, 2))}</textarea>`;
      } else if (s.type === 'textarea') {
        // 人设、提示词这类长文本，单行 input 没法编辑
        input = `<textarea data-cfg="${id}" rows="4" ${
          s.placeholder ? `placeholder="${escapeHtml(s.placeholder)}"` : ''
        }>${escapeHtml(v ?? '')}</textarea>`;
      } else if (s.type === 'date') {
        /** 只取日期部分：存的值可能是 ISO 时间戳 */
        input = `<input type="date" data-cfg="${id}" value="${escapeHtml(String(v ?? '').slice(0, 10))}" ${attrs}>`;
      } else if (s.type === 'datetime') {
        input = `<input type="datetime-local" data-cfg="${id}" value="${escapeHtml(toLocalInput(v))}" ${attrs}>`;
      } else if (s.type === 'url') {
        /** `type="url"` 让浏览器先拦一道明显的错；后端 set() 仍会按 pattern 校验 */
        input = `<input type="url" data-cfg="${id}" value="${escapeHtml(v ?? '')}" ${attrs}>`;
      } else if (s.type === 'multiselect') {
        input = multiChecks(id, s.options, v);
      } else {
        input = `<input type="text" data-cfg="${id}" value="${escapeHtml(v ?? '')}" ${attrs}>`;
      }
      return `<label class="pp-field"><span>${escapeHtml(s.label || k)}${
        s.required ? '<i class="req">*</i>' : ''
      }</span>${input}${s.desc ? `<i>${escapeHtml(s.desc)}</i>` : ''}</label>`;
    })
    .join('');

  /**
   * 预设按钮：把值填进表单，**不自动保存**。
   *
   * 用户可能还要改模型名或者接着填 API Key，自动保存会把半成品写进配置。
   */
  box.querySelectorAll('button[data-preset]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const p = presets[Number(btn.dataset.preset)];
      if (!p?.values) return;
      for (const [k, val] of Object.entries(p.values)) {
        const el = box.querySelector(`[data-cfg="${CSS.escape(k)}"]`);
        if (!el) continue;
        if (el.type === 'checkbox') el.checked = Boolean(val);
        else el.value = String(val ?? '');
      }
      // 让用户知道「填好了但没保存」，否则以为已经生效
      const hint = box.querySelector('.pp-presets-tip');
      if (hint) {
        hint.textContent = `已填入「${p.name}」的参数，检查后点下面的保存才会生效`;
        hint.hidden = false;
      }
    });
  });

  // 开关旁边那个「开/关」要跟着勾选变，否则勾了还显示「关」，看着像没点上
  box.querySelectorAll('.pp-switch input[type="checkbox"]').forEach((el) => {
    el.addEventListener('change', () => {
      const t = el.parentElement?.querySelector('.pp-switch-text');
      if (t) t.textContent = el.checked ? '开' : '关';
    });
  });
}

function renderPPData() {
  const keys = PP.dataKeys || [];
  const box = $('#ppData');
  if (!keys.length) {
    box.innerHTML = '<div class="empty">这个插件还没有存任何数据。</div>';
    return;
  }

  box.innerHTML =
    `<div class="pp-hint">共 ${keys.length} 条。改完点保存立即生效，插件不用重载。
      <button class="btn small danger" id="ppClearAll" style="margin-left:8px">清除全部数据</button>
    </div>` +
    keys
      .map(
        (k) => `
      <div class="pp-data-row">
        <div class="pp-data-key">${escapeHtml(k)}</div>
        <textarea rows="3" data-val="${escapeHtml(k)}">${escapeHtml(JSON.stringify(PP.data[k], null, 2))}</textarea>
        <div class="pp-data-acts">
          <button class="btn small" data-save="${escapeHtml(k)}">保存</button>
          <button class="btn small danger" data-del="${escapeHtml(k)}">删除</button>
        </div>
      </div>`,
      )
      .join('');

  $$('[data-save]').forEach((b) => b.addEventListener('click', () => savePPData(b.dataset.save, b)));
  $$('[data-del]').forEach((b) => b.addEventListener('click', () => deletePPData(b.dataset.del, b)));
  $('#ppClearAll')?.addEventListener('click', (e) => clearPPData(e.currentTarget));
}

/**
 * 清空这个插件的全部存档。
 *
 * 只删数据，不动配置、不动插件本身。删了没法恢复，
 * 所以弹窗里把「多少条」写清楚，还要手打确认。
 */
async function clearPPData(btn) {
  const n = (PP.dataKeys ?? []).length;
  if (!n) return;
  const ok = await confirmDialog({
    title: '清除全部数据',
    message:
      `要把「${PP.name || PP.id}」的 ${n} 条存档全部删掉吗？\n\n` +
      '插件配置不受影响，但玩家数据、运行记录这些会一起没了，删了没法恢复。',
    okText: '全部删除',
    danger: true,
  });
  if (!ok) return;
  btn.disabled = true;
  try {
    const r = await api(`/api/plugins/${encodeURIComponent(PP.id)}/data`, {
      method: 'POST',
      body: JSON.stringify({ clear: true }),
    });
    PP.data = {};
    PP.dataKeys = [];
    renderPPData();
    await confirmDialog({
      title: '已清除',
      message: `删掉了 ${r.cleared ?? n} 条存档。`,
      okText: '知道了',
    });
  } catch (e) {
    await confirmDialog({ title: '清除失败', message: e.message, okText: '知道了' });
    btn.disabled = false;
  }
}

async function savePPConfig({ silent = false } = {}) {
  const patch = {};
  let bad = null;

  $$('[data-cfg]').forEach((el) => {
    const k = el.dataset.cfg;
    const type = PP.schema[k]?.type;
    if (type === 'boolean') patch[k] = el.checked;
    else if (type === 'number') patch[k] = Number(el.value);
    else if (type === 'json') {
      try {
        patch[k] = JSON.parse(el.value || 'null');
      } catch {
        bad = k;
      }
    } else patch[k] = el.value;
  });

  /**
   * 多选：容器里勾中的值拼成数组。
   * 这些复选框**没有** `data-cfg`（同一键出现多次会被上面那圈覆盖成最后一个），
   * 所以在这里单独收一遍。
   */
  $$('[data-multi]').forEach((box) => {
    const k = box.dataset.multi;
    const boxes = Array.from(box.querySelectorAll('input[type="checkbox"]'));
    /**
     * 一个复选框都没有 = 作者写了 multiselect 却漏了 options。
     * 此时**不能提交空数组**：用户只是点了下保存，这个键的原值就没了。
     * 跳过它，键不出现在 patch 里，后端保持原值不动。
     */
    if (!boxes.length) return;
    patch[k] = boxes.filter((i) => i.checked).map((i) => i.value);
  });

  if (bad) {
    await confirmDialog({ title: '格式不对', message: `「${bad}」不是合法 JSON`, okText: '知道了' });
    return false;
  }

  try {
    const r = await api(`/api/plugins/${encodeURIComponent(PP.id)}/config`, {
      method: 'PUT',
      body: JSON.stringify(patch),
    });
    PP.config = r.config;
    PP.baseline = ppSnapshot(); // 保存成功后基线跟上，再关就不该弹了
    if (!silent) await confirmDialog({ title: '已保存', message: '配置已生效，插件立刻能读到新值。', okText: '知道了' });
    return true;
  } catch (e) {
    await confirmDialog({ title: '保存失败', message: e.message, okText: '知道了' });
    return false;
  }
}

/**
 * 恢复出厂配置。
 *
 * 走单独接口，而不是「把每个默认值提交一遍」：那个接口是合并语义，
 * 插件升级后遗留的旧键会一直留在文件里。后端是删了重建，才真的干净。
 *
 * **会连 API Key 一起清掉**，所以必须让用户明确确认——这不是「改一下」，
 * 是「清空重来」。
 */
async function resetPPConfig() {
  const ok = await confirmDialog({
    title: `恢复「${PP.name}」的默认设置`,
    message:
      '所有配置项会恢复成插件声明的默认值。<br><br>' +
      '<b>填过的内容会一起清空</b>，包括 API 密钥这类需要重新申请或重新粘贴的值。' +
      '<br><br>确定要恢复吗？',
    okText: '恢复默认',
    danger: true,
  });
  if (!ok) return;

  const btn = $('#ppReset');
  btn.disabled = true;
  try {
    const r = await api(`/api/plugins/${encodeURIComponent(PP.id)}/resetconfig`, {
      method: 'POST',
      body: '{}',
    });
    PP.config = r.config ?? {};
    // 重新渲染，让表单显示新的（默认）值
    renderPPConfig();
    await confirmDialog({
      title: '已恢复默认',
      message: '配置已重置。需要重新填的项（比如 API 密钥）请补上再保存。',
      okText: '知道了',
    });
  } catch (e) {
    await confirmDialog({ title: '恢复失败', message: e.message, okText: '知道了' });
  } finally {
    btn.disabled = false;
  }
}

async function savePPData(key, btn) {
  const ta = document.querySelector(`[data-val="${CSS.escape(key)}"]`);
  if (!ta) return;
  let value;
  try {
    value = JSON.parse(ta.value);
  } catch {
    await confirmDialog({ title: '格式不对', message: `「${key}」的内容不是合法 JSON`, okText: '知道了' });
    return;
  }
  btn.disabled = true;
  try {
    await api(`/api/plugins/${encodeURIComponent(PP.id)}/data`, {
      method: 'POST',
      body: JSON.stringify({ key, value }),
    });
    PP.data[key] = value;
  } catch (e) {
    await confirmDialog({ title: '保存失败', message: e.message, okText: '知道了' });
  } finally {
    btn.disabled = false;
  }
}

async function deletePPData(key, btn) {
  const ok = await confirmDialog({
    title: `删除 ${key}`,
    message: '这条存档会被直接删掉，不可恢复。',
    okText: '删除',
    danger: true,
  });
  if (!ok) return;
  btn.disabled = true;
  try {
    await api(`/api/plugins/${encodeURIComponent(PP.id)}/data`, {
      method: 'POST',
      body: JSON.stringify({ key, remove: true }),
    });
    delete PP.data[key];
    PP.dataKeys = Object.keys(PP.data);
    renderPPData();
  } catch (e) {
    await confirmDialog({ title: '删除失败', message: e.message, okText: '知道了' });
    btn.disabled = false;
  }
}

$$('.pp-tab').forEach((b) => b.addEventListener('click', () => switchPPTab(b.dataset.pp)));
$('#ppClose')?.addEventListener('click', () => { closePluginPanel(); });
$('#ppSave')?.addEventListener('click', savePPConfig);
$('#ppReset')?.addEventListener('click', resetPPConfig);
$('#pluginPanelMask')?.addEventListener('click', (e) => {
  if (e.target === $('#pluginPanelMask')) closePluginPanel();
});

/* ---------------- 主人与群组 ---------------- */

let owners = [];

function renderOwners() {
  const wrap = $('#ownerChips');
  if (!wrap) return;
  if (!owners.length) {
    wrap.innerHTML = '<span class="hint">还没有主人。可以在这里手动添加，或去「权限」页绑定；机器人被拉进群不会自动产生主人。</span>';
    return;
  }
  /**
   * openid 是外部输入（手输 / 导入别人的配置），必须转义。
   * 以前直接拼进 innerHTML：填 `<img src=x onerror=...>` 就能在面板里执行，
   * 而面板能调所有 /api。
   */
  wrap.innerHTML = owners
    .map(
      (o) =>
        `<span class="chip" data-id="${escapeHtml(o)}">${escapeHtml(shortId(o))}<button class="chip-x" title="移除">×</button></span>`,
    )
    .join('');  wrap.querySelectorAll('.chip-x').forEach((btn) => {
    btn.addEventListener('click', () => removeOwner(btn.closest('.chip').dataset.id));
  });
}

async function saveOwners() {
  await api('/api/config', { method: 'PUT', body: JSON.stringify({ owners }) });
}

async function addOwner() {
  const input = $('#ownerInput');
  const v = input.value.trim();
  if (!v) return;
  // openid 是十六进制串；挡掉明显的乱填和带尖括号的输入
  if (!/^[0-9A-Fa-f]{16,64}$/.test(v)) {
    alert('openid 应该是一串十六进制字符（16–64 位），可以在「权限 → 最近说过话的人」里点一下自动填入');
    return;
  }
  if (owners.includes(v)) { input.value = ''; return; }
  owners.push(v);
  await saveOwners();
  input.value = '';
  renderOwners();
  pollStatus();
}

async function removeOwner(id) {
  owners = owners.filter((x) => x !== id);
  await saveOwners();
  renderOwners();
  pollStatus();
}

$('#btnAddOwner')?.addEventListener('click', addOwner);
$('#ownerInput')?.addEventListener('keydown', (e) => {
  if (e.key === 'Enter') { e.preventDefault(); addOwner(); }
});

async function loadGroups() {
  const body = $('#groupBody');
  if (!body) return;
  try {
    renderGroups(await api('/api/groups'));
  } catch (e) {
    body.innerHTML = `<tr><td colspan="6" class="empty">加载失败: ${escapeHtml(e.message)}</td></tr>`;
  }
}

function renderGroups(list) {
  const body = $('#groupBody');
  if (!list.length) {
    body.innerHTML = '<tr><td colspan="6" class="empty">还没有群。把机器人拉进群后这里会自动出现。</td></tr>';
    return;
  }
  body.innerHTML = list
    .map((g) => `
      <tr data-id="${escapeHtml(g.groupOpenid)}" data-name="${escapeHtml(g.groupName || '')}">
        <td title="${escapeHtml(g.groupOpenid)}">${labelWithId(g.groupName, g.groupOpenid)}${
          g.memberNum ? `<span class="sub"> · ${g.memberNum} 人</span>` : ''
        }</td>
        <td title="${escapeHtml(g.inviterOpenid || '')}">${g.inviterOpenid ? labelWithId(g.inviterName, g.inviterOpenid) : '-'}</td>
        <td title="${escapeHtml(g.ownerOpenid || '')}">${g.ownerOpenid ? labelWithId(g.ownerName, g.ownerOpenid) : '-'}</td>
        <td><span class="badge ${g.enabled ? 'on' : 'off'}">${g.enabled ? '在用' : '已移出'}</span></td>
        <td>${g.lastActiveAt ? fmtAgo(g.lastActiveAt) : '-'}</td>
        <td class="num">
          <button class="btn small" data-act="plugins" title="这个群能用哪些插件">插件</button>
          <button class="btn small danger" data-act="del">删除</button>
        </td>
      </tr>`)
    .join('');

  body.querySelectorAll('button[data-act]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      const row = btn.closest('tr');
      const id = row.dataset.id;
      if (btn.dataset.act === 'plugins') {
        openGroupPlugins(id, row.dataset.name || '');
        return;
      }
      if (!confirm('确定删除这个群的档案？机器人不会退群，只是忘掉这条记录（权限不受影响）。')) {
        return;
      }
      btn.disabled = true;
      try {
        await api(`/api/groups/${encodeURIComponent(id)}`, { method: 'DELETE' });
        await loadGroups();
      } catch (e) {
        alert('操作失败: ' + e.message);
        btn.disabled = false;
      }
    });
  });
}

/* ---------------- 可达性 ---------------- */

/**
 * 能不能主动找到人。
 *
 * 这块数据的特殊之处：**三个值不是两个**。`1` 可以、`0` 不可以、`null` 未知。
 *
 * 面板上必须把「未知」和「不可以」显示得完全不一样。如果两者都是灰色、
 * 或者都写「否」，用户会以为这些人真的发不出去，然后跑去手动放开——
 * 而实际情况只是「机器人上线之前就加的好友，事件补不回来」。
 */

/** 依据的英文 key → 中文。事件里带参数（`friend_add:0`），所以按冒号前匹配 */
const REACH_EVIDENCE = {
  friend_add: '加好友事件',
  friend_del: '删好友事件',
  c2c_msg_reject: '用户关了推送',
  c2c_msg_receive: '用户开了推送',
  observed_c2c: '收到过私聊',
  group_msg_reject: '群管理员关了推送',
  group_msg_receive: '群管理员开了推送',
  'send:no-friend': '发送失败·无好友',
  'send:rejected': '发送失败·被拒收',
  manual: '人工标注',
};

function evidenceText(ev) {
  const raw = String(ev || '').trim();
  if (!raw) return '-';
  return REACH_EVIDENCE[raw.split(':')[0]] ?? raw;
}

/** 一句话结论。和后端 `reach.canC2C` 的判定顺序必须一致 */
const REACH_VERDICT = {
  ok: { text: '能发', cls: 'on' },
  'not-friend': { text: '不能：没加好友', cls: 'off' },
  'push-off': { text: '不能：关了推送', cls: 'off' },
  unknown: { text: '未知，照常尝试', cls: '' },
};

/**
 * 行内三态下拉。
 *
 * 用下拉而不是「标为好友 / 标为陌生人」两个按钮：后者没法表达「撤销标注」，
 * 而且改错了只能改到另一个错的值上。`value=""` 就是回到未知。
 */
function triSelect(field, v, yes = '是', no = '否') {
  const sel = (val, text) =>
    `<option value="${val}"${String(v ?? '') === val ? ' selected' : ''}>${text}</option>`;
  return `<select class="mini-select" data-field="${field}" title="人工标注">${
    sel('', '未知') + sel('1', yes) + sel('0', no)
  }</select>`;
}

/* ---------------- 消息查询 ---------------- */

/** 上一次查询的条件与游标（「下一页」要用） */
let srchView = { cursor: 0, terms: [], touched: false };

/**
 * 命中词高亮。
 *
 * 不能「先把整段转义、再替换词」：词里带 `<` `&` 时转义后就匹配不上了。
 * 正确做法是按原串切分，逐段转义，命中的那段包 `<mark>`。
 */
function markTerms(text, terms) {
  const src = String(text ?? '');
  const list = (Array.isArray(terms) ? terms : []).filter(Boolean).sort((a, b) => b.length - a.length);
  if (!list.length) return escapeHtml(src);
  const re = new RegExp(
    `(${list.map((t) => String(t).replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|')})`,
    'gi',
  );
  return src
    .split(re)
    .map((part, i) => (i % 2 === 1 ? `<mark>${escapeHtml(part)}</mark>` : escapeHtml(part)))
    .join('');
}

function srchCondOf() {
  return {
    q: String($('#srchQ')?.value ?? '').trim(),
    person: String($('#srchPerson')?.value ?? '').trim(),
    kind: String($('#srchKind')?.value ?? ''),
    days: String($('#srchDays')?.value ?? ''),
  };
}

async function loadSearch(reset) {
  const body = $('#srchRows');
  if (!body) return;
  const cond = srchCondOf();
  if (!cond.q && !cond.person && !cond.kind && !cond.days) {
    body.innerHTML = '<tr><td colspan="4" class="empty">输入关键词或发言人再查</td></tr>';
    return;
  }
  if (reset) {
    srchView.cursor = 0;
    body.innerHTML = '<tr><td colspan="4" class="empty">查询中…</td></tr>';
  }

  const p = new URLSearchParams({ limit: isPhoneView() ? '20' : '50' });
  if (cond.q) p.set('q', cond.q);
  if (cond.person) p.set('person', cond.person);
  if (cond.kind) p.set('kind', cond.kind);
  if (cond.days) p.set('days', cond.days);
  if (!reset && srchView.cursor) p.set('beforeSeq', String(srchView.cursor));

  let d;
  try {
    d = await api(`/api/ledger/search?${p.toString()}`);
  } catch (e) {
    body.innerHTML = `<tr><td colspan="4" class="empty">查询失败: ${escapeHtml(e.message)}</td></tr>`;
    return;
  }

  const items = d?.items ?? [];
  srchView.terms = Array.isArray(d?.terms) ? d.terms : [];
  srchView.touched = true;
  if (reset) body.innerHTML = '';

  if (!items.length) {
    /** 后端会带 `note` 解释「为什么空」（比如关键词全是疑问词被剥光了） */
    const empty = String(d?.note ?? '').trim() || '没有匹配的记录';
    if (reset) body.innerHTML = `<tr><td colspan="4" class="empty">${escapeHtml(empty)}</td></tr>`;
    const more = $('#srchMore');
    if (more) more.disabled = true;
    const hint = $('#srchMoreHint');
    if (hint) hint.textContent = '';
    return;
  }

  body.insertAdjacentHTML(
    'beforeend',
    items
      .map((x) => {
        const nick = String(x.nickname ?? '').trim();
        const card = String(x.card ?? '').trim();
        const name = String(x.userName ?? '').trim() || card || nick || String(x.userId ?? '') || '（机器人）';
        const sub = nick && nick !== name ? nick : '';
        const av = ledgerAvatar(x.avatar);
        const chatName = String(x.chatName ?? '').trim();
        const chatShort = String(x.chatId ?? '').slice(0, 10);
        return `<tr data-chat="${escapeHtml(String(x.chatId ?? ''))}" data-kind="${escapeHtml(String(x.kind ?? ''))}" data-seq="${escapeHtml(String(x.seq ?? ''))}" data-name="${escapeHtml(chatName)}" title="点开这条会话" data-openid="${escapeHtml(String(x.openid ?? ''))}" data-uin="${escapeHtml(String(x.uin ?? ''))}">
          <td class="lg-when">${escapeHtml(fmtWhen(x.at))}</td>
          <td class="lg-chat" title="${escapeHtml(String(x.chatId ?? ''))}">${escapeHtml(chatName || `${chatShort}…`)}</td>
          <td class="lg-who" title="${escapeHtml(name)}">${av
          ? `<img class="who-av lg-av" src="${escapeHtml(av)}" alt="" loading="lazy" referrerpolicy="no-referrer">`
          : ''}<span class="lg-name">${escapeHtml(name)}</span>${sub
          ? `<span class="sub lg-sub">${escapeHtml(sub)}</span>`
          : ''}</td>
          <td class="lg-content">${markTerms(String(x.content ?? '').slice(0, 300), srchView.terms)}</td>
        </tr>`;
      })
      .join(''),
  );

  /** 结果按时间倒序，游标取最后一条（最老的）的 seq，下一页接着往更早翻 */
  srchView.cursor = Number(items[items.length - 1]?.seq) || 0;

  const more = $('#srchMore');
  if (more) more.disabled = !d?.hasMore;
  const hint = $('#srchMoreHint');
  if (hint) {
    const bits = [`本页 ${items.length} 条`];
    if (d?.relaxed) bits.push('多个关键词没有同时命中的记录，已放宽为任一');
    if (d?.hasMore) bits.push('还有更早的记录，点「下一页」');
    hint.textContent = bits.join(' · ');
  }
}

$('#btnSearch')?.addEventListener('click', () => safeLoad('search', () => loadSearch(true)));
$('#btnSearchReset')?.addEventListener('click', () => {
  for (const id of ['#srchQ', '#srchPerson', '#srchKind', '#srchDays']) {
    const el = $(id);
    if (el) el.value = '';
  }
  const body = $('#srchRows');
  if (body) body.innerHTML = '<tr><td colspan="4" class="empty">还没有查询</td></tr>';
  const more = $('#srchMore');
  if (more) more.disabled = true;
  const hint = $('#srchMoreHint');
  if (hint) hint.textContent = '';
  srchView = { cursor: 0, terms: [], touched: false };
});
for (const id of ['#srchQ', '#srchPerson']) {
  $(id)?.addEventListener('keydown', (e) => {
    if (e.key !== 'Enter') return;
    e.preventDefault();
    safeLoad('search', () => loadSearch(true));
  });
}
$('#srchMore')?.addEventListener('click', () => safeLoad('search', () => loadSearch(false)));

/* ---------------- 人物反查 ---------------- */

/**
 * 复制到剪贴板。
 *
 * 面板跑在 `127.0.0.1`，属于安全上下文，`navigator.clipboard` 通常可用；
 * 但它会因「文档没焦点」「权限被拒」偶发失败，所以留一条 `execCommand` 退路
 * （老浏览器 / 内嵌 webview 里这条反而是唯一能用的）。
 */
async function copyToClipboard(text) {
  const s = String(text ?? '');
  if (!s) return false;
  try {
    if (navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(s);
      return true;
    }
  } catch { /* 往下走备用方案 */ }
  try {
    const ta = document.createElement('textarea');
    ta.value = s;
    ta.setAttribute('readonly', '');
    ta.style.position = 'fixed';
    ta.style.top = '-1000px';
    document.body.appendChild(ta);
    ta.select();
    const ok = document.execCommand('copy');
    ta.remove();
    return ok;
  } catch {
    return false;
  }
}

/** 消息 / 人物两个模式互斥显示 */
function srchShowMode(which) {
  const isWho = which === 'who';
  const msg = $('#srchMsgBox');
  const who = $('#srchWhoBox');
  if (msg) msg.hidden = isWho;
  if (who) who.hidden = !isWho;
  $('#srchModeMsg')?.classList.toggle('active', !isWho);
  $('#srchModeWho')?.classList.toggle('active', isWho);
}

async function loadWho() {
  const body = $('#whoRows');
  if (!body) return;
  const q = String($('#whoQ')?.value ?? '').trim();
  if (!q) {
    body.innerHTML = '<tr><td colspan="5" class="empty">输入昵称 / QQ 号 / openid 再查</td></tr>';
    return;
  }
  body.innerHTML = '<tr><td colspan="5" class="empty">查询中…</td></tr>';

  let d;
  try {
    d = await api(`/api/people/search?q=${encodeURIComponent(q)}&limit=50`);
  } catch (e) {
    body.innerHTML = `<tr><td colspan="5" class="empty">查询失败: ${escapeHtml(e.message)}</td></tr>`;
    return;
  }

  const items = Array.isArray(d?.items) ? d.items : [];
  const hint = $('#whoHint');
  if (!items.length) {
    body.innerHTML = '<tr><td colspan="5" class="empty">没找到这个人</td></tr>';
    if (hint) hint.textContent = '试试只输昵称里的一两个字，或者直接粘 openid / QQ 号。';
    return;
  }

  body.innerHTML = items
    .map((p) => {
      const av = ledgerAvatar(p.avatar);
      const name = String(p.name || p.card || p.nickname || '').trim();
      /** 群名片 / QQ 昵称**和显示名不同**时才作为副行，否则整行都是重复字 */
      const sub = [p.card, p.nickname].filter(Boolean).filter((x) => x !== name);
      const uin = String(p.uin ?? '');
      const id = String(p.openid ?? '');
      return `<tr data-openid="${escapeHtml(id)}" data-uin="${escapeHtml(uin)}">
        <td>${av
        ? `<img class="who-av" src="${escapeHtml(av)}" alt="" loading="lazy" referrerpolicy="no-referrer">`
        : '<span class="who-av who-av-none"></span>'}</td>
        <td class="lg-who">${escapeHtml(name || '（未知）')}${p.bound ? '<span class="chip-tag">已绑定</span>' : ''}${sub.length
        ? `<span class="sub lg-sub">${escapeHtml(sub.join(' · '))}</span>`
        : ''}</td>
        <td class="mono">${uin ? escapeHtml(uin) : '<span class="muted">未绑定</span>'}</td>
        <td class="mono" title="${escapeHtml(id)}">${escapeHtml(id.slice(0, 12))}…</td>
        <td><button class="btn small" data-copy="${escapeHtml(id)}">复制 id</button></td>
      </tr>`;
    })
    .join('');

  if (hint) hint.textContent = `找到 ${items.length} 个人 · 点「复制 id」可一键复制 openid`;
}

$('#srchModeMsg')?.addEventListener('click', () => srchShowMode('msg'));
$('#srchModeWho')?.addEventListener('click', () => srchShowMode('who'));
$('#btnWho')?.addEventListener('click', () => safeLoad('search', loadWho));
$('#whoQ')?.addEventListener('keydown', (e) => {
  if (e.key !== 'Enter') return;
  e.preventDefault();
  safeLoad('search', loadWho);
});
/** 复制：事件委托，`data-copy` 里放要复制的原文 */
$('#whoRows')?.addEventListener('click', async (e) => {
  const btn = e.target.closest('[data-copy]');
  if (!btn) return;
  const ok = await copyToClipboard(btn.getAttribute('data-copy'));
  const old = btn.textContent;
  btn.textContent = ok ? '已复制' : '复制失败';
  setTimeout(() => {
    btn.textContent = old;
  }, 1200);
});

/* ---------------- 投递账本 ---------------- */

/**
 * 状态文案。
 *
 * `unknown` 是唯一需要人动手的状态——**它不会自动重发**，
 * 所以文案要把「去核对」写清楚，而不是只显示「未知」。
 */
const DELIVERY_LABEL = {
  pending: { text: '发送中', tip: '正在发' },
  sent: { text: '已发送', tip: '确认送达' },
  audited: { text: '审核中', tip: '主动消息进了审核，既不是成功也不是失败' },
  failed: { text: '失败', tip: '确定没发出去，可以重试' },
  unknown: { text: '结果未知', tip: '超时或崩溃，不知道服务端收没收到。不会自动重发，需要人工核对' },
};

/**
 * 来源标签（账本 v4）：**只列「谁发起的」那几种**。
 *
 * `gateway` / `webhook` 是入站传输，不会出现在投递账本里；
 * 空串是早于本版的老记录，显示成 `-` 而不是猜一个。
 */
const SOURCE_LABEL = {
  plugin: '插件',
  host: '宿主',
  onebot: 'OneBot',
  api: '直连',
  mock: '模拟',
  dev: '调试',
  import: '导入',
};

async function loadDelivery() {
  const body = $('#deliveryBody');
  if (!body) return;
  try {
    // 50 条经常不够定位一次事故：翻到昨天的记录就断了
    renderDelivery(await api('/api/delivery?limit=200'));
  } catch (e) {
    body.innerHTML = `<tr><td colspan="8" class="empty">加载失败: ${escapeHtml(e.message)}</td></tr>`;
  }
}

/** 手动刷新：投递记录只增不减，页面开着时不会自己更新 */
$('#btnRefreshDelivery')?.addEventListener('click', (e) => {
  const btn = e.currentTarget;
  btn.disabled = true;
  loadDelivery().finally(() => { btn.disabled = false; });
});
$('#btnRefreshEvents')?.addEventListener('click', (e) => {
  const btn = e.currentTarget;
  btn.disabled = true;
  loadEvents().finally(() => { btn.disabled = false; });
});

/**
 * 投递表的行内操作：复制请求 ID、查看单条详情。
 * 用事件委托——表格每次刷新都是整块 innerHTML 重建，逐行绑定会漏。
 */
$('#deliveryBody')?.addEventListener('click', async (e) => {
  const copy = e.target.closest('button[data-rid]');
  if (copy) {
    const ok = await copyToClipboard(copy.dataset.rid);
    toast(ok ? '已复制，可在日志里搜这个 ID' : '复制失败，请手动选中', ok ? 'ok' : 'error');
    return;
  }
  const detail = e.target.closest('button[data-rid-detail]');
  if (!detail) return;
  const rid = detail.dataset.ridDetail;
  try {
    const d = await api(`/api/delivery?requestId=${encodeURIComponent(rid)}`);
    const it = d?.item ?? null;
    if (!it) { toast('没有这条记录', 'error'); return; }
    const when = it.created_at
      ? new Date(Number(it.created_at)).toLocaleString('zh-CN', { hour12: false })
      : '-';
    await askDialog({
      title: '投递详情',
      message: [
        `请求 ID：${it.request_id}`,
        `状态：${DELIVERY_LABEL[it.state]?.text ?? it.state ?? '-'}`,
        `尝试：${it.attempts ?? 0} 次`,
        `原因码：${it.code || '-'}`,
        `会话：${it.chat_id || '-'}`,
        `来源：${SOURCE_LABEL[it.source] ?? it.source ?? '-'}`,
        `创建：${when}`,
        `摘要：${it.digest || '-'}`,
      ].join('\n'),
      actions: [{ label: '关闭', value: 'cancel' }],
    });
  } catch (err) {
    toast('读取失败：' + errText(err), 'error');
  }
});

function renderDelivery(d) {
  const stats = d?.stats ?? {};
  const el = $('#deliveryStats');
  if (el) {
    const by = stats.by ?? {};
    el.innerHTML = Object.keys(DELIVERY_LABEL)
      .map((k) => {
        const v = by[k] ?? 0;
        // 有值才显眼：全 0 的时候整排彩色卡片只会让人以为出事了
        const hot = k === 'unknown' && v > 0;
        return `<div class="card"><div class="k">${DELIVERY_LABEL[k].text}</div>`
          + `<div class="v"${hot ? ' style="color:var(--warn-text)"' : ''}>${v}</div></div>`;
      })
      .join('');
  }

  const body = $('#deliveryBody');
  const items = d?.items ?? [];
  if (!items.length) {
    body.innerHTML = '<tr><td colspan="8" class="empty">还没有记录（只有带幂等键的发送才记账）</td></tr>';
    return;
  }
  body.innerHTML = items
    .map((x) => {
      const st = DELIVERY_LABEL[x.state] ?? { text: x.state, tip: '' };
      const when = x.created_at ? new Date(Number(x.created_at)).toLocaleString('zh-CN', { hour12: false }) : '-';
      const warn = x.state === 'unknown' || x.state === 'failed';
      /**
       * 摘要空的老记录（修 `digestTextOf` 之前发的）一律是 `…(0)#da39a3ee`，
       * 一列看下来完全分不清谁是谁。显示成一句人话，原文挂在 title 上备查。
       */
      const digest = String(x.digest ?? '');
      const digestText = /^…\(0\)#/.test(digest) ? '（无正文）' : digest.slice(0, 60);
      const rid = String(x.request_id ?? '');
      return `<tr>
        <td>${escapeHtml(when)}</td>
        <td>${escapeHtml(SOURCE_LABEL[x.source] ?? (x.source ? String(x.source) : '-'))}</td>
        <td class="mono">${escapeHtml(String(x.chat_id ?? '').slice(0, 12))}</td>
        <td${warn ? ' style="color:var(--warn-text)"' : ''} title="${escapeHtml(st.tip)}">${escapeHtml(st.text)}</td>
        <td title="${escapeHtml(digest)}">${escapeHtml(digestText)}</td>
        <td class="num">${Number(x.attempts ?? 0)}</td>
        <td class="mono">${escapeHtml(String(x.code ?? ''))}</td>
        <td class="mono">${rid
          ? `<span title="${escapeHtml(rid)}">${escapeHtml(rid.slice(0, 10))}…</span>`
            + `<button type="button" class="btn small" data-rid="${escapeHtml(rid)}" title="复制完整 ID">复制</button>`
            + `<button type="button" class="btn small" data-rid-detail="${escapeHtml(rid)}" title="查看这条投递的全部尝试">详情</button>`
          : '-'}</td>
      </tr>`;
    })
    .join('');
}

async function loadReach() {
  const ub = $('#reachUserBody');
  const gb = $('#reachGroupBody');
  if (!ub || !gb) return;
  try {
    renderReach(await api('/api/reach'));
  } catch (e) {
    ub.innerHTML = `<tr><td colspan="6" class="empty">加载失败: ${escapeHtml(e.message)}</td></tr>`;
    gb.innerHTML = `<tr><td colspan="5" class="empty">加载失败: ${escapeHtml(e.message)}</td></tr>`;
  }
}

function renderReach(d) {
  const ub = $('#reachUserBody');
  const gb = $('#reachGroupBody');
  if (!ub || !gb) return;

  const users = d?.users ?? [];
  const groups = d?.groups ?? [];

  ub.innerHTML = users.length
    ? users
        .map((u) => {
          const v = REACH_VERDICT[u.verdict] ?? REACH_VERDICT.unknown;
          const extra = u.lastFailCode ? ` · 失败码 ${u.lastFailCode}` : '';
          return `<tr data-openid="${escapeHtml(u.openid)}">
            <td title="${escapeHtml(u.openid)}">${labelWithAvatar(u.name, u.openid, u.avatar)}</td>
            <td>${triSelect('friend', u.friend)}</td>
            <td>${triSelect('c2cPush', u.c2cPush)}</td>
            <td><span class="badge ${v.cls}">${v.text}</span></td>
            <td title="${escapeHtml(u.evidence || '')}">${escapeHtml(evidenceText(u.evidence))}${escapeHtml(extra)}</td>
            <td>${u.updatedAt ? fmtAgo(u.updatedAt) : '-'}</td>
          </tr>`;
        })
        .join('')
    : '<tr><td colspan="6" class="empty">还没有记录。收到私聊消息、或被加好友之后才会出现。</td></tr>';

  gb.innerHTML = groups.length
    ? groups
        .map(
          (g) => `<tr data-group="${escapeHtml(g.groupOpenid)}">
            <td title="${escapeHtml(g.groupOpenid)}">${labelWithId(g.name, g.groupOpenid)}${
              g.memberNum ? `<span class="sub"> · ${g.memberNum} 人</span>` : ''
            }</td>
            <td>${triSelect('push', g.push, '开', '关')}</td>
            <td title="${escapeHtml(g.by || '')}">${g.by ? labelWithId('', g.by) : '-'}</td>
            <td title="${escapeHtml(g.evidence || '')}">${escapeHtml(evidenceText(g.evidence))}</td>
            <td>${g.updatedAt ? fmtAgo(g.updatedAt) : '-'}</td>
          </tr>`,
        )
        .join('')
    : '<tr><td colspan="5" class="empty">还没有记录。群管理员改过推送开关之后才会出现。</td></tr>';
}

/**
 * 行内标注：改下拉即提交。
 *
 * 委托绑在 tbody 上，因为 `renderReach` 每次都整个重建 innerHTML，
 * 逐行 `addEventListener` 会随着重绘丢掉。
 */
async function saveReachPatch(sel, body) {
  sel.disabled = true;
  try {
    renderReach(await api('/api/reach', { method: 'POST', body: JSON.stringify(body) }));
  } catch (e) {
    alert('标注失败: ' + e.message);
    sel.disabled = false;
  }
}

$('#reachUserBody')?.addEventListener('change', (e) => {
  const sel = e.target.closest('select[data-field]');
  if (!sel) return;
  const openid = sel.closest('tr')?.dataset.openid;
  if (!openid) return;
  // 空字符串 = 撤销标注，要显式传 null，不能传 ''（后端会当成非法值）
  saveReachPatch(sel, { openid, [sel.dataset.field]: sel.value === '' ? null : Number(sel.value) });
});

$('#reachGroupBody')?.addEventListener('change', (e) => {
  const sel = e.target.closest('select[data-field]');
  if (!sel) return;
  const groupOpenid = sel.closest('tr')?.dataset.group;
  if (!groupOpenid) return;
  saveReachPatch(sel, {
    groupOpenid,
    push: sel.value === '' ? null : Number(sel.value),
  });
});

$('#btnReloadReach')?.addEventListener('click', loadReach);

/** 列表里没有的人（比如老好友、从没私聊过）手动登记一条 */
$('#btnReachSave')?.addEventListener('click', async () => {
  const openid = $('#reachOpenidInput')?.value.trim() ?? '';
  if (!openid) return alert('先填 openid');
  const friend = $('#reachFriendSel')?.value ?? '';
  const c2cPush = $('#reachPushSel')?.value ?? '';
  if (friend === '' && c2cPush === '') return alert('好友和推送至少选一个，不然登记了也是未知');

  const btn = $('#btnReachSave');
  btn.disabled = true;
  try {
    const body = { openid };
    if (friend !== '') body.friend = Number(friend);
    if (c2cPush !== '') body.c2cPush = Number(c2cPush);
    renderReach(await api('/api/reach', { method: 'POST', body: JSON.stringify(body) }));
    $('#reachOpenidInput').value = '';
    $('#reachFriendSel').value = '';
    $('#reachPushSel').value = '';
  } catch (e) {
    alert('登记失败: ' + e.message);
  } finally {
    btn.disabled = false;
  }
});

/**
 * 分群插件开关。
 *
 * 一个机器人常在好几个群里，有的群要骰子、有的群嫌吵。这里给每个群
 * 一份独立的启用名单，不配的群跟着全局走。
 *
 * 只改「分发时」的判断，不动加载——插件在进程里是全局加载的，
 * 按群卸载等于每个群一套运行时。
 *
 * @param {string} chatId 群 openid
 * @param {string} [name] 群名（有就显示在副标题里，没有退回短码）
 */
async function openGroupPlugins(chatId, name = '') {
  const mask = $('#gplugMask');
  const list = $('#gplugList');
  const save = $('#gplugSave');
  const cancel = $('#gplugCancel');
  if (!mask || !list || !save || !cancel) return;

  let d;
  try {
    d = await api(`/api/groups/${encodeURIComponent(chatId)}/plugins`);
  } catch (e) {
    return alert('读取失败: ' + e.message);
  }

  const own = d.own;
  const g = d.global ?? { mode: 'all', list: [] };
  /**
   * 副标题写群名，短码只在没有名字时兜底。
   *
   * 这个弹窗是「只对这个群生效」的开关面板，标题写一串 openid 时用户根本
   * 无法确认自己改的是哪个群——改了错的群比不改更糟。
   */
  $('#gplugSub').textContent = name
    ? `群「${name}」：只影响这一个群（${shortId(chatId)}），其它群不受影响。`
    : `群 ${shortId(chatId)}：只影响这一个群，其它群不受影响。`;  $('#gplugGlobalHint').textContent =
    g.mode === 'all'
      ? '（全局：全部启用）'
      : `（全局：${g.mode === 'exclude' ? '排除' : '仅启用'} ${(g.list ?? []).length} 个）`;

  for (const r of document.querySelectorAll('input[name="gplugMode"]')) {
    r.checked = r.value === (own ? 'custom' : 'global');
  }

  list.innerHTML = d.plugins?.length
    ? d.plugins
        .map(
          (p) => `<label class="gplug-item">
            <input type="checkbox" value="${escapeHtml(p.id)}" ${p.enabled ? 'checked' : ''}>
            <span class="gp-name">${escapeHtml(p.name)}</span>
            <span class="gp-id">${escapeHtml(p.id)}</span>
            <span class="gp-ver">${escapeHtml(p.version || '')}</span>
          </label>`,
        )
        .join('')
    : '<div class="gplug-empty">这个机器人还没加载任何插件</div>';

  const syncMode = () => {
    const custom = document.querySelector('input[name="gplugMode"]:checked')?.value === 'custom';
    list.hidden = !custom;
  };
  for (const r of document.querySelectorAll('input[name="gplugMode"]')) r.onchange = syncMode;
  syncMode();

  mask.hidden = false;

  cancel.onclick = () => {
    mask.hidden = true;
  };
  save.onclick = async () => {
    const custom = document.querySelector('input[name="gplugMode"]:checked')?.value === 'custom';
    save.disabled = true;
    try {
      const body = custom
        ? {
            mode: 'include',
            list: [...list.querySelectorAll('input[type=checkbox]:checked')].map((x) => x.value),
          }
        : { reset: true };
      await api(`/api/groups/${encodeURIComponent(chatId)}/plugins`, {
        method: 'PUT',
        body: JSON.stringify(body),
      });
      mask.hidden = true;
      await loadGroups();
    } catch (e) {
      alert('保存失败: ' + e.message);
    } finally {
      save.disabled = false;
    }
  };
}

$('#btnReloadGroups')?.addEventListener('click', loadGroups);

/**
 * 手动登记群：官方没有「列出所在群」的接口，只能靠事件被动发现。
 *
 * 全页只留这一个入口（带备注框的那套）。以前「群列表」卡片底下还有一个
 * 只填 openid 的框，两个入口行为还不一样：一个能写备注、一个把备注写死成
 * 「手动登记」。同一个动作两套实现，用户不知道该用哪个。
 */
$('#btnAddGroup')?.addEventListener('click', async () => {
  const gid = $('#groupOpenidInput')?.value.trim();
  const note = $('#groupNoteInput')?.value.trim();
  if (!gid) return toast('群 openid 不能为空', 'error');
  try {
    await api('/api/groups', { method: 'POST', body: JSON.stringify({ groupOpenid: gid, note }) });
    if ($('#groupOpenidInput')) $('#groupOpenidInput').value = '';
    if ($('#groupNoteInput')) $('#groupNoteInput').value = '';
    await loadGroups();
    toast('已登记', 'ok');
  } catch (e) {
    toast(`登记失败：${e.message}`, 'error');
  }
});
/** 排查段里的「去登记」：把焦点送回上面那个唯一的入口 */
$('#lnkGotoGroupAdd')?.addEventListener('click', () => {
  const input = $('#groupOpenidInput');
  input?.scrollIntoView({ block: 'center', behavior: 'smooth' });
  input?.focus();
});

/* ---------------- 权限 ---------------- */

const LEVEL_TEXT = { 0: '主人', 1: '管理员', 2: '群管', 3: '助手' };
const levelText = (n) => LEVEL_TEXT[n] ?? (n >= 9999 ? '普通成员' : `${n} 级管理`);

/**
 * 人员一览：按权限等级分组，昵称优先。
 *
 * 昵称/头像来自「最近说过话的人」内存索引（重启即空），而 owner 只存 openid，
 * 所以这里用 openid 把两份数据对起来：roles 行自带 name，owner 行靠 candidates 补。
 * 没说过话的人补不到，只能显示截断 openid——如实显示，不编一个名字出来。
 */
async function loadRoster() {
  const box = $('#rosterList');
  if (!box) return;
  try {
    const [rolesData, people] = await Promise.all([
      api('/api/roles'),
      api('/api/roles/candidates').catch(() => []),
    ]);
    const byOpenid = new Map();
    for (const p of Array.isArray(people) ? people : []) {
      if (p?.openid) byOpenid.set(p.openid, p);
    }

    const rows = [
      ...(rolesData?.owners ?? []).map((openid) => ({ scope: 'global', openid, level: 0 })),
      ...(rolesData?.rows ?? []),
    ];
    if (!rows.length) {
      box.innerHTML = '<div class="empty">还没有配置权限</div>';
      return;
    }

    // 按等级分组，再按 openid 去重（同一人可能在多个群有不同等级，各归各组）
    const groups = new Map();
    for (const r of rows) {
      const lv = Number(r.level);
      const key = Number.isInteger(lv) ? lv : 9999;
      const person = byOpenid.get(r.openid) ?? {};
      // 频道事件常拿不到 name，退回 QQ 昵称 → 群名片；两者都为空才显示截断 openid
      const name = String(r.name || person.name || person.nickname || person.card || '').trim();
      const avatar = String(person.avatar || '').trim();
      if (!groups.has(key)) groups.set(key, new Map());
      const bucket = groups.get(key);
      // 同一等级同一人，合并作用域（如同时管两个群）
      const prev = bucket.get(r.openid);
      const scopeNote = r.scope === 'global' ? '全局' : scopeText(r.scope);
      if (prev) {
        if (!prev.scopes.includes(scopeNote)) prev.scopes.push(scopeNote);
      } else {
        bucket.set(r.openid, { openid: r.openid, name, avatar, scopes: [scopeNote] });
      }
    }

    const order = [...groups.keys()].sort((a, b) => a - b);
    box.innerHTML = order
      .map((lv) => {
        const peopleIn = [...groups.get(lv).values()];
        return `<div class="roster-group">
          <div class="roster-group-hd">
            <span class="lv-num">${lv}</span>
            <span>${escapeHtml(levelText(lv))}</span>
            <span class="count">${peopleIn.length} 人</span>
          </div>
          <div class="roster-people">
            ${peopleIn
              .map(
                (p) =>
                  `<span class="roster-person" title="${escapeHtml(p.openid)}">${labelWithAvatar(
                    p.name,
                    p.openid,
                    p.avatar,
                  )}<span class="scope-note">${escapeHtml(p.scopes.join(' / '))}</span></span>`,
              )
              .join('')}
          </div>
        </div>`;
      })
      .join('');
  } catch (e) {
    box.innerHTML = `<div class="empty">读取失败：${escapeHtml(e.message)}</div>`;
  }
}

$('#btnReloadRoster')?.addEventListener('click', loadRoster);

/** 多久以前说过话 */
function agoText(ts) {
  const s = Math.max(0, Math.round((Date.now() - ts) / 1000));
  if (s < 60) return '刚刚';
  if (s < 3600) return `${Math.round(s / 60)} 分钟前`;
  if (s < 86400) return `${Math.round(s / 3600)} 小时前`;
  return `${Math.round(s / 86400)} 天前`;
}

/** msg.kind → 权限作用域前缀 */
const SCOPE_OF_KIND = { group: 'group', guild: 'channel', dm: 'channel', c2c: 'user' };

function scopeText(scope) {
  const [kind, ...rest] = String(scope).split(':');
  const id = rest.join(':');
  const label =
    kind === 'group' ? '群' : kind === 'channel' ? '频道' : kind === 'user' ? '私聊' : kind;
  return id ? `${label} ${shortId(id)}` : label;
}

/**
 * 「最近说过话的人」。
 *
 * openid 是每个机器人独立的长串，用户不可能手输。让人从刚说过话的名单里点一下，
 * 比去日志里翻要靠谱——这也是这一页最容易卡住的地方。
 */
async function loadPeople() {
  const box = $('#peopleList');
  if (!box) return;
  try {
    const list = await api('/api/roles/candidates');
    if (!Array.isArray(list) || !list.length) {
      box.innerHTML =
        '<div class="empty">还没有收到消息。让要授权的人在群里说句话，这里就会出现。</div>';
      return;
    }
    box.innerHTML = list
      .map((p) => {
        const scope = `${SCOPE_OF_KIND[p.scope] ?? 'group'}:${p.chatId}`;
        return `<button class="person" data-openid="${escapeHtml(p.openid)}" data-scope="${escapeHtml(
          scope,
        )}" title="${escapeHtml(p.openid)}">
          <b>${escapeHtml(p.name || '（无昵称）')}</b>
          <span class="mono">${escapeHtml(shortId(p.openid))}</span>
          <i>${escapeHtml(scopeText(scope))} · ${escapeHtml(agoText(p.at))}</i>
        </button>`;
      })
      .join('');
  } catch (e) {
    box.innerHTML = `<div class="empty">读取失败：${escapeHtml(e.message)}</div>`;
  }
}

/**
 * 最近用过的权限作用域（最多 8 条，新的在前）。
 *
 * 只存在本机 localStorage：这是「用起来顺手」的缓存，不是权限数据本身，
 * 丢了最多下次多打几个字，不该占配置项、也不该跟着机器人走。
 */
const ROLE_SCOPES_KEY = 'roost_role_scopes';

function roleScopesRecent() {
  try {
    const raw = JSON.parse(localStorage.getItem(ROLE_SCOPES_KEY) || '[]');
    return Array.isArray(raw) ? raw.filter((x) => typeof x === 'string' && x) : [];
  } catch {
    return [];
  }
}

function rememberRoleScope(scope) {
  const s = String(scope || '').trim();
  if (!s) return;
  try {
    const next = [s, ...roleScopesRecent().filter((x) => x !== s)].slice(0, 8);
    localStorage.setItem(ROLE_SCOPES_KEY, JSON.stringify(next));
  } catch { /* 隐私模式下静默失败，不影响主流程 */ }
}

async function loadRoles() {
  const body = $('#roleBody');
  if (!body) return;
  try {
    const data = await api('/api/roles');
    // 主人存在 config.owners、不在 roles 表里；并进同一张表展示，0 级排在最前
    const rows = [
      ...(data.owners ?? []).map((openid) => ({ scope: 'global', openid, level: 0, isOwner: true })),
      ...(data.rows ?? []),
    ];

    // 作用域候选：global + 已知群
    const scopes = new Set(['global']);
    for (const r of rows) scopes.add(r.scope);
    /** 最近用过的排前面：权限页最常做的是「再给同一个群加个人」 */
    for (const s of roleScopesRecent()) scopes.add(s);
    try {
      for (const g of await api('/api/groups')) scopes.add(`group:${g.groupOpenid}`);
    } catch {}
    $('#scopeList').innerHTML = [...scopes].map((x) => `<option value="${x}">`).join('');

    if (!rows.length) {
      body.innerHTML = '<tr><td colspan="4" class="empty">还没有配置权限</td></tr>';
      return;
    }
    body.innerHTML = rows
      .map(
        (r) => `
        <tr>
          <td title="${escapeHtml(r.scope)}">${escapeHtml(r.groupName ? `${r.groupName}（${shortId(r.scope.split(':').slice(1).join(':'))}）` : scopeText(r.scope))}</td>
          <td title="${escapeHtml(r.openid)}">${labelWithId(r.name, r.openid)}</td>
          <td>${levelText(r.level)} <span class="hint">${r.level}</span></td>
          <td class="num"><button class="btn small danger" data-scope="${escapeHtml(r.scope)}" data-openid="${escapeHtml(r.openid)}" data-owner="${r.isOwner ? '1' : '0'}">移除</button></td>
        </tr>`,
      )
      .join('');

    body.querySelectorAll('button[data-scope]').forEach((btn) => {
      btn.addEventListener('click', async () => {
        const isOwner = btn.dataset.owner === '1';
        const choice = await askDialog({
          title: isOwner ? '移除主人' : '移除权限',
          message: `${btn.dataset.openid}\n作用域：${btn.dataset.scope}\n\n移除后此人立刻失去该作用域的权限。`,
          actions: [
            { label: '取消', value: 'cancel' },
            { label: '移除', value: 'ok', kind: 'danger' },
          ],
        });
        if (choice !== 'ok') return;
        btn.disabled = true;
        try {
          await api(isOwner ? '/api/owners/remove' : '/api/roles/remove', {
            method: 'POST',
            body: JSON.stringify({ scope: btn.dataset.scope, openid: btn.dataset.openid }),
          });
          await Promise.all([loadRoles(), loadRoster()]);
        } catch (e) {
          toast('移除失败: ' + e.message, 'error');
          btn.disabled = false;
        }
      });
    });
  } catch (e) {
    body.innerHTML = `<tr><td colspan="4" class="empty">加载失败: ${escapeHtml(e.message)}</td></tr>`;
  }
}

$('#btnReloadRoles')?.addEventListener('click', loadRoles);
$('#btnReloadPeople')?.addEventListener('click', loadPeople);

/**
 * 点一个人 → 把 openid 和作用域填进表单，用户只要选等级再点保存。
 * 不直接写入权限：授予权限是不可逆的外部状态变更，得让人确认一次。
 */
$('#peopleList')?.addEventListener('click', (e) => {
  const btn = e.target.closest('.person');
  if (!btn) return;
  const openid = $('#roleOpenid');
  const scope = $('#roleScope');
  if (openid) openid.value = btn.dataset.openid;
  if (scope) scope.value = btn.dataset.scope;
  openid?.scrollIntoView({ block: 'center', behavior: 'smooth' });
  $('#roleLevel')?.focus();
});

$('#btnAddRole')?.addEventListener('click', async () => {
  const scope = $('#roleScope').value.trim();
  const openid = $('#roleOpenid').value.trim();
  const levelRaw = $('#roleLevel').value.trim();
  // 空框不能当 0 级主人：Number('') === 0，手一抖就绑了个主人代价太大
  if (!levelRaw) return toast('请填等级', 'error');
  const level = Number(levelRaw);
  if (!Number.isInteger(level) || level < 0 || level > 98) return toast('等级需是 0-98 的整数', 'error');
  if (!openid) return toast('openid 要填', 'error');
  try {
    if (level === 0) {
      // 主人是全局 0 级，存 config.owners，不走 roles 表；作用域在这里没有意义
      const ok = await askDialog({
        title: '设为主人',
        message: `${openid}\n\n0 级主人拥有全部权限，且不受作用域限制。设错了要在这里手动移除。`,
        actions: [
          { label: '取消', value: 'cancel' },
          { label: '设为主人', value: 'ok', kind: 'danger' },
        ],
      });
      if (ok !== 'ok') return;
      await api('/api/owners/add', { method: 'POST', body: JSON.stringify({ openid }) });
    } else {
      if (!scope) return toast('作用域要填', 'error');
      /**
       * 作用域格式先挡一道：`group:xxx` / `c2c:xxx` / `guild:xxx` / `dm:xxx` 或 `global`。
       *
       * 后端不校验这个字段，写错的字符串会被原样存下来——这条权限永远不会命中，
       * 而用户以为「给过了」。在这里拦下来，比事后排查「为什么他还是没权限」便宜得多。
       */
      if (scope !== 'global' && !/^(group|c2c|guild|dm):.+$/.test(scope)) {
        return toast('作用域要写成 group:群openid / c2c:用户openid / guild:频道id / dm:…，或者 global', 'error');
      }
      // 1 级管理员同样能改别人的权限，也要确认
      if (level <= 1) {
        const ok = await askDialog({
          title: '授予管理员',
          message: `${openid}\n作用域：${scope}\n等级：${level}（管理员，可管理该作用域内其他成员的权限）`,
          actions: [
            { label: '取消', value: 'cancel' },
            { label: '授予', value: 'ok', kind: 'danger' },
          ],
        });
        if (ok !== 'ok') return;
      }
      await api('/api/roles/set', {
        method: 'POST',
        body: JSON.stringify({ scope, openid, level }),
      });
      /** 记下用过的 scope：下次打同一个群不用再翻群列表找 openid */
      rememberRoleScope(scope);
    }
    $('#roleOpenid').value = '';
    await Promise.all([loadRoles(), loadRoster()]);
  } catch (e) {
    toast('保存失败: ' + e.message, 'error');
  }
});

/* ---------------- 外接页：宿主协议（上）+ OneBot v11（下） ---------------- */

/**
 * 一次切页把两半都刷出来。
 *
 * **分开取数、各自兜错**：OneBot 那半边挂了（比如依赖目录读不到），
 * 不能连累宿主协议的状态也白屏；反过来也一样。依赖卡是两边共用的，
 * 随便哪半边成功都能把它渲染出来。
 */
async function loadOnebot() {
  const body = $('#onebotDepsBody');
  try {
    renderOnebot(await api('/api/onebot'));
  } catch (e) {
    if (body) {
      body.innerHTML = `<tr><td colspan="5" class="empty">加载失败: ${escapeHtml(e.message)}</td></tr>`;
    }
  }
  try {
    renderHost(await api('/api/host'));
  } catch (e) {
    const st = $('#hostStateHint');
    if (st) st.textContent = '读取失败';
    const hint = $('#hostConnHint');
    if (hint) hint.innerHTML = `<b>${escapeHtml(e.message)}</b>`;
  }
  /**
   * 插件依赖单独取数、单独兜错：它挂了不该连累上面两张卡，
   * 反过来也一样（`loadPluginDeps` 内部自己 try）。
   */
  await loadPluginDeps();
}

/**
 * 插件依赖卡：数据来自 `/api/deps/plugins`（每个插件自己的 package.json）。
 *
 * 与上面「两条出口共用」那张卡是两回事：
 *   · 那张卡是框架自己的 ws / silk-wasm / ffmpeg，装到 `data/deps/ext`；
 *   · 这张卡是插件各自的依赖，走共用 store（同版本的包全机只存一份）。
 */
async function loadPluginDeps() {
  const body = $('#pluginDepsBody');
  if (!body) return;
  try {
    const [list, ov] = await Promise.all([
      api('/api/deps/plugins'),
      api('/api/deps/overview').catch(() => null),
    ]);
    renderPluginDeps(list, ov);
  } catch (e) {
    body.innerHTML = `<tr><td colspan="5" class="empty">加载失败: ${escapeHtml(e.message)}</td></tr>`;
    const summary = $('#pluginDepsSummary');
    if (summary) summary.textContent = '';
  }
}

/** 带 `≥` 的大小：条目数超上限时后端只给下限，不假装精确 */
function fmtBytesMaybe(n, truncated) {
  return `${truncated ? '≥' : ''}${fmtBytes(n)}`;
}

function renderPluginDeps(d, ov) {
  const body = $('#pluginDepsBody');
  const summary = $('#pluginDepsSummary');
  if (!body) return;
  const rows = Array.isArray(d?.plugins) ? d.plugins : [];

  if (summary) {
    const sizes = ov?.sizes ?? {};
    const kind = ov?.installer?.label ?? '未找到 npm / pnpm';
    const mode = ov?.strict === false ? '兼容（hoisted，可蹭传递依赖）' : '严格（isolated）';
    const storeSize = sizes.store ? fmtBytesMaybe(sizes.store.bytes, sizes.store.truncated) : '—';
    const npmSize = sizes.npmCache ? fmtBytesMaybe(sizes.npmCache.bytes, sizes.npmCache.truncated) : '—';
    summary.innerHTML =
      `安装器：<code>${escapeHtml(kind)}</code>　依赖解析：${escapeHtml(mode)}` +
      `<br>共享存储 <code>${escapeHtml(ov?.dirs?.store ?? '')}</code> 占用 ${storeSize}` +
      `　npm 缓存 ${npmSize}（缓存可随时清，清了只影响下次下载速度）` +
      /** 上一次检查/重装的失败原因：重绘会冲掉它，所以每次都补回来 */
      (depsLastError ? `<br><b class="deps-err">上次操作失败：${escapeHtml(depsLastError)}</b>` : '');
  }

  body.innerHTML = rows.length
    ? rows.map((p) => {
      const badge = p.ok
        ? '<span class="badge on">正常</span>'
        : '<span class="badge off">有问题</span>';
      const what = p.hasVenv ? 'Python（.venv）' : `${p.checked} 个包`;
      const detail = Array.isArray(p.problems) && p.problems.length
        ? p.problems.map((x) => escapeHtml(x)).join('<br>')
        : (p.hasNodeModules ? '已装在插件目录' : '尚未安装（首次加载时会自动装）');
      const action = p.ok
        ? `<button class="btn small" data-dep-check="${escapeHtml(p.id)}">检查</button>`
        : `<button class="btn small primary" data-dep-repair="${escapeHtml(p.id)}">重装</button>`;
      return `<tr>
        <td class="mono">${escapeHtml(p.name || p.id)}<div class="hint">${escapeHtml(p.version || '')}</div></td>
        <td>${escapeHtml(what)}</td>
        <td>${badge}</td>
        <td class="hint">${detail}</td>
        <td>${action}</td>
      </tr>`;
    }).join('')
    : '<tr><td colspan="5" class="empty">没有插件声明依赖</td></tr>';
}

/**
 * 单个插件的检查 / 重装。
 *
 * 重装走的是与加载时同一条 `ensurePluginDeps`：同样的 store、同样的
 * `--ignore-scripts`。装完接口里会带回新的检查结论，直接重绘即可。
 */
/**
 * 上一次依赖操作失败的原因。
 *
 * 以前失败信息直接写进 `#pluginDepsSummary`，紧接着 `finally` 里的
 * `loadPluginDeps()` 整块重绘 summary，把这行字冲掉了——用户只看到「转了一下，
 * 什么都没变」。现在存成状态，重绘时补回去，直到下一次操作才清。
 */
let depsLastError = '';

async function pluginDepsAction(kind, id, btn) {
  const old = btn?.textContent;
  depsLastError = '';
  if (btn) {
    btn.disabled = true;
    btn.textContent = kind === 'repair' ? '重装中…' : '检查中…';
  }
  try {
    await api(kind === 'repair' ? '/api/deps/repair' : '/api/deps/check', {
      method: 'POST',
      body: JSON.stringify({ id }),
    });
  } catch (e) {
    depsLastError = `${id}：${e.message}`;
  } finally {
    if (btn) {
      btn.disabled = false;
      btn.textContent = old;
    }
    await loadPluginDeps();
  }
}

/** 宿主协议那半边：配置表单 + 运行状态 + 方法表 */
function renderHost(d) {
  const cfg = d?.cfg ?? {};
  const st = d?.state ?? {};
  const cap = d?.capability ?? {};
  const set = (sel, fn) => {
    const el = $(sel);
    if (el) fn(el);
  };

  set('#hostEnabled', (el) => { el.checked = Boolean(cfg.enabled); });
  set('#hostListenHost', (el) => { el.value = cfg.host ?? '127.0.0.1'; });
  set('#hostPort', (el) => {
    const auto = !Number(cfg.port);
    el.value = auto ? '' : String(cfg.port);
    el.placeholder = auto ? `自动（当前 ${st.port || '未监听'}）` : '端口（留空=自动）';
  });
  set('#hostMaxConnections', (el) => { el.value = String(Number(cfg.maxConnections) || 4); });
  /** 后端不回显明文，输入框恒为空：「留空=不改」 */
  set('#hostToken', (el) => {
    el.value = '';
    el.type = 'password';
    el.placeholder = cfg.tokenSet
      ? 'access token（已设置，留空=不改）'
      : 'access token（至少 16 位）';
  });
  // 保存/切页签后重新渲染：明文没了，复制按钮必须跟着消失（程序赋值不触发 input 事件）
  syncTokenCopy('#hostToken', '#btnHostCopyToken');
  const scopes = Array.isArray(cfg.scopes) ? cfg.scopes : [];
  set('#hostScopeMessage', (el) => { el.checked = scopes.includes('message'); });
  set('#hostForwardAll', (el) => { el.checked = cfg.forwardAll !== false; });
  set('#hostAllowRemote', (el) => { el.checked = Boolean(cfg.allowRemote); });
  set('#hostAllowManage', (el) => { el.checked = Boolean(cfg.allowManage); });
  /**
   * 总闸关着时「申请管理权限」不可勾：勾了也不会生效，
   * 让它可点只会让人以为权限已经开了。两层关系要在控件上看得出来。
   */
  set('#hostScopeManage', (el) => {
    el.disabled = !cfg.allowManage;
    el.checked = Boolean(cfg.allowManage) && scopes.includes('manage');
  });

  const label = HOST_STATE_TEXT[st.state] ?? st.state ?? '未知';
  set('#hostStateHint', (el) => {
    el.textContent = st.state === 'running'
      ? `${label} · 端口 ${st.port} · ${st.connections ?? 0} 个连接 · seq ${st.seq ?? 0}`
      : label;
  });

  const hint = $('#hostConnHint');
  if (hint) {
    if (st.state === 'running') {
      const h = st.host ?? '127.0.0.1';
      const base = `http://${h}:${st.port}`;
      const row = (k, v) => `
        <div style="display:flex;gap:8px;align-items:center;flex-wrap:wrap;margin-top:6px">
          <span class="hint" style="min-width:74px">${k}</span>
          <code style="word-break:break-all">${escapeHtml(v)}</code>
          <button class="btn small" data-copy="${escapeHtml(v)}">复制</button>
        </div>`;
      const granted = (st.scopes ?? []).join(' + ') || '—';
      hint.innerHTML =
        row('WebSocket', `ws://${h}:${st.port}/`) +
        row('HTTP RPC', `${base}/rpc`) +
        row('事件流', `${base}/events`) +
        (cfg.tokenSet
          ? '<div class="hint" style="margin-top:6px">令牌<b>已设置、不回显</b>'
            + '（避免本机任意进程一条 GET 就抄走）：要给新客户端配就点「生成」，'
            + '生成时会出现「复制」按钮，保存后自动消失；旧的保存后立即失效。'
            + '<b>不要拼进地址</b>，用 Authorization 头或 access_token 参数</div>'
          : '<div class="hint" style="margin-top:6px"><b>还没设 token</b>：客户端会被拒。点「生成」</div>') +
        `<div class="hint" style="margin-top:6px">生效权限：${escapeHtml(granted)}` +
        `　缓冲 ${Number(st.buffered ?? 0)} 条` +
        `　调用 成功 ${Number(st.actions?.ok ?? 0)} / 失败 ${Number(st.actions?.fail ?? 0)}</div>` +
        (st.online === false
          ? '<div class="hint" style="margin-top:6px;color:var(--err)"><b>机器人本体没上线</b>：' +
            '客户端能连上，但发消息、调官方接口会失败——先到「运行」页让它上线</div>'
          : '');
    } else if (st.state === 'missing-deps') {
      hint.innerHTML = `<b>${escapeHtml(st.error || '缺依赖')}</b>` +
        '。到下面「依赖」卡装，装完会自动重连。';
    } else if (st.state === 'error') {
      /** 端口被系统保留 / 被占都不是缺依赖，别再一律让用户去装依赖 */
      hint.innerHTML = `<b>${escapeHtml(st.error || '没起来')}</b>`;
    } else {
      hint.textContent = '开启后这里会显示连接串和运行状态。';
    }
  }

  const capBody = $('#hostCapBody');
  const methods = Array.isArray(cap.methods) ? cap.methods : [];
  if (capBody) {
    capBody.innerHTML = methods.length
      ? methods.map((m) => `<tr>
          <td class="mono">${escapeHtml(m.name ?? '')}</td>
          <td><span class="badge${m.scope === 'manage' ? ' off' : m.scope === 'message' ? '' : ' on'}">${escapeHtml(m.scope ?? '')}</span></td>
          <td class="hint">${escapeHtml(m.desc ?? '')}</td>
        </tr>`).join('')
      : '<tr><td colspan="3" class="empty">协议还没就绪，开启后可见</td></tr>';
  }
  set('#hostCapHint', (el) => {
    el.textContent = `共 ${methods.length} 个方法 · roost-host/${cap.protocol ?? 1}` +
      ` · 已授权限 ${(cap.scopes ?? []).join('+') || '—'}`;
  });
}

function renderOnebot(d) {
  const body = $('#onebotDepsBody');
  const hint = $('#onebotDepsHint');
  if (!body) return;

  /* ---------- 配置表单 ---------- */
  const cfg = d?.cfg ?? {};
  const st = d?.state ?? {};
  if ($('#onebotEnabled')) $('#onebotEnabled').checked = Boolean(cfg.enabled);
  if ($('#onebotHost')) $('#onebotHost').value = cfg.host ?? '127.0.0.1';
  if ($('#onebotPort')) {
    /**
     * 0 表示「自动分配」，但输入框里显示一个 0 会让人以为配错了。
     * 留空 + 占位符显示实际端口，比让人去猜 0 的含义好。
     */
    const auto = !Number(cfg.port);
    $('#onebotPort').value = auto ? '' : String(cfg.port);
    $('#onebotPort').placeholder = auto
      ? `自动（当前 ${st.port || '未监听'}）`
      : '端口（留空=自动）';
  }
  const pinBtn = $('#btnOnebotPinPort');
  if (pinBtn) {
    pinBtn.hidden = !(st.state === 'running' && !Number(cfg.port) && Number(st.port) > 0);
    pinBtn.dataset.port = String(st.port ?? '');
  }
  if ($('#onebotSelfUin')) $('#onebotSelfUin').value = cfg.selfUin ?? '';
  if ($('#onebotMode')) $('#onebotMode').value = cfg.mode ?? 'exclusive';
  if ($('#onebotToken')) {
    /**
     * **不回显**：后端只给「设过没有」（`tokenSet`）。
     *
     * 以前本机请求会给明文（为了复制到客户端），但面板没设 `accessKey` 时
     * 本机任何进程一条 GET 都能抄走它——那等于把「管理权限」降维成一个
     * 可复制的凭证。要复制给客户端就点「生成」换一个新的，旧的立刻失效。
     */
    $('#onebotToken').value = '';
    $('#onebotToken').type = 'password';
    $('#onebotToken').placeholder = cfg.tokenSet
      ? 'access token（已设置，留空=不改）'
      : 'access token（至少 16 位）';
  }
  syncTokenCopy('#onebotToken', '#btnOnebotCopyToken');

  /* ---------- 状态 ---------- */
  const stateHint = $('#onebotStateHint');
  const connHint = $('#onebotConnHint');
  const STATE_TEXT = {
    running: '运行中',
    disabled: '未开启',
    stopped: '已停止',
    'missing-deps': '缺依赖',
    error: '启动失败',
  };
  if (stateHint) {
    const label = STATE_TEXT[st.state] ?? st.state ?? '未知';
    const extra =
      st.state === 'running'
        ? ` · 端口 ${st.port}${Number(cfg.port) ? '' : '（自动分配）'} · ${st.connections ?? 0} 个连接`
        : '';
    stateHint.textContent = label + extra;
  }

  if (connHint) {
    if (st.state === 'running') {
      const host = st.host ?? '127.0.0.1';
      /**
       * **地址里不带 token**。
       *
       * 客户端（aurobot / NoneBot）都有独立的「令牌」输入框，令牌塞进 URL 会
       * 被截屏、被复制到聊天里、被日志记下来，泄漏面反而更大。
       * 这里只给干净的地址；token 本身**不回显**（见下面），要用就点「生成」换一个。
       */
      const wsUrl = `ws://${host}:${st.port}/`;
      const httpUrl = `http://${host}:${st.port}`;
      const row = (label, value) => `
        <div style="display:flex;gap:8px;align-items:center;flex-wrap:wrap;margin-top:6px">
          <span class="hint" style="min-width:74px">${label}</span>
          <code style="word-break:break-all">${escapeHtml(value)}</code>
          <button class="btn small" data-copy="${escapeHtml(value)}">复制</button>
        </div>`;
      const ids = st.ids ?? {};
      connHint.innerHTML =
        row('WebSocket', wsUrl) +
        row('HTTP', httpUrl) +
        (cfg.tokenSet
          ? '<div class="hint" style="margin-top:6px">令牌<b>已设置、不回显</b>（避免本机任意进程一条 GET 就抄走）：'
            + '要给新客户端配就点「生成」，生成时会出现「复制」按钮，保存后自动消失——旧的保存后立即失效</div>'
          : '<div class="hint" style="margin-top:6px"><b>还没设 token</b>：客户端会被拒。点「生成」</div>') +
        `<div class="hint" style="margin-top:6px">合成号：${Number(ids.synthUsers ?? 0)} 人 / ${Number(ids.synthGroups ?? 0)} 群` +
        `　动作：成功 ${Number(st.actions?.ok ?? 0)} / 失败 ${Number(st.actions?.fail ?? 0)}</div>` +
        (st.online === false
          ? `<div class="hint" style="margin-top:6px;color:var(--err)"><b>机器人本体没上线</b>` +
            `${st.botError ? `（${escapeHtml(st.botError)}）` : ''}：客户端能连上，但发消息会失败——先到「运行」页让它上线</div>`
          : '') +
        (st.selfOpenidBound ? '' : '<div class="hint" style="margin-top:6px"><b>机器人自己的 openid 没绑</b>：已按「过滤所有机器人消息」处理，避免自激</div>') +
        /**
         * `forwardAll` 只承诺「收到的都推」。群主没给这个群开「接收所有消息」时，
         * 非 @ 的群聊根本到不了框架——不写清楚的话，用户会以为是 OneBot 这边丢了。
         *
         * 判据只能用「见过非 @ 的群消息没有」（`upstream.groupAll`）：那个开关在
         * 群主的手机 QQ 里，配置和接口都查不到，不能靠 intents 猜。
         */
        (st.upstream && st.upstream.groupAll === false && cfg.forwardAll !== false
          ? '<div class="hint" style="margin-top:6px"><b>只收得到 @ 机器人的群消息</b>：'
            + '群主还没给这个群开「接收全量消息」（最新版手机 QQ → 群成员列表点机器人）。'
            + '这与 intents 无关——全量事件同样走「群聊与私聊」（1<<25），本机已订阅；'
            + '群主开完之后普通群聊才会到达框架</div>'
          : '');
    } else if (st.state === 'missing-deps' || st.state === 'error') {
      connHint.innerHTML = `<b>${escapeHtml(st.error || '没起来')}</b>`;
    } else {
      connHint.textContent = '开启后这里会显示连接串和运行状态。';
    }
  }

  /* ---------- 依赖 ---------- */
  const pkgs = d?.deps?.packages ?? {};
  const rows = Object.entries(pkgs).map(([name, p]) => {
    const ok = Boolean(p.resolvable);
    const badge = ok
      ? '<span class="badge on">已安装</span>'
      : p.required
        ? '<span class="badge off">未安装·必需</span>'
        : '<span class="badge">未安装·可选</span>';
    const action = ok
      ? `<button class="btn small" data-remove="${escapeHtml(name)}">卸载</button>`
      : `<button class="btn small primary" data-install="${escapeHtml(name)}">一键安装</button>`;
    /**
     * 系统 PATH 里那份 ffmpeg 单独提示：托管目录里没有时才提——有的话
     * 二进制路径已经显示出来了，再提一句只是噪音。提它是因为能省 62MB。
     */
    const sysHint = !ok && p.system
      ? `<div class="hint" style="color:var(--ok)">系统里已有：<code>${escapeHtml(p.system)}</code></div>`
      : '';
    return `<tr>
      <td class="mono">${escapeHtml(name)}</td>
      <td>${escapeHtml(p.desc ?? '')}<div class="hint">${escapeHtml(p.size ?? '')}</div>${sysHint}</td>
      <td>${badge}</td>
      <td class="mono">${escapeHtml(p.version || '—')}</td>
      <td>${action}</td>
    </tr>`;
  });
  body.innerHTML = rows.join('') || '<tr><td colspan="5" class="empty">没有依赖声明</td></tr>';

  if (!hint) return;
  /**
   * 「这次安装实际会走哪个源」。
   *
   * 下拉框只显示用户存的选择（跟随系统 / npmmirror / 官方 / 自定义）；
   * 选了「跟随系统」时真正生效的可能是环境变量或 `.npmrc`，用户看不到。
   * 装不上要换源的时候，得先知道自己现在在哪个源上。
   */
  const reg = d?.deps?.registry ?? {};
  const REG_FROM = {
    explicit: '本次请求指定',
    config: '面板设置',
    env: '环境变量 npm_config_registry',
    npmrc: '.npmrc',
    default: '默认',
  };
  const regName =
    (reg.presets ?? []).find((x) => x.url && x.url === reg.url)?.name ?? reg.url ?? '—';
  const regLine =
    `安装源：<code>${escapeHtml(regName)}</code>` +
    (reg.source && reg.source !== 'default' ? `（来自${REG_FROM[reg.source] ?? reg.source}）` : '');

  /**
   * 下拉框补一次值。
   *
   * `syncNpmRegistry()` 平时由「插件」页的 `loadMirrorBar()` 驱动；用户直接
   * 进「外接」页时它没跑过，下拉会停在默认的「跟随系统」，而实际可能早就
   * 选了 npmmirror。以接口返回的实际源为准补一次——**只补一次**，
   * 之后不再覆盖用户正在改的选择。
   */
  if (!NPM_CARD_BACKFILLED && reg.url) {
    NPM_CARD_BACKFILLED = true;
    syncNpmRegistry(npmChoiceFromRegistry(reg));
  }

  if (d?.deps?.ready) {
    hint.innerHTML =
      `依赖已就绪，装在 <code>${escapeHtml(d?.deps?.dir ?? '')}</code>` +
      '（宿主协议与 OneBot 共用这一份）' +
      `<br>${regLine}`;
  } else {
    const missing = (d?.deps?.missing ?? []).join('、') || '—';
    hint.innerHTML =
      `还缺：<b>${escapeHtml(missing)}</b>。装不上时可以手动执行：` +
      `<code>${escapeHtml(d?.manual ?? '')}</code>` +
      `<br>${regLine}　装不上先换个源再试` +
      /**
       * 内置包这条路要说出来：用户遇到「npm 装不上」时，最想知道的是
       * 「还有没有别的办法」，而不是再换一次源。
       */
      '<br>npm 走不通时会自动改用<b>市场内置包</b>（ws / silk-wasm，直接解包，不需要 npm）';
  }

  /* ---------- 能力矩阵 ---------- */
  const capBody = $('#onebotCapBody');
  const capHint = $('#onebotCapHint');
  const cap = d?.capability;
  if (capBody && Array.isArray(cap?.list)) {
    const LEVEL = {
      support: ['badge on', '支持'],
      degrade: ['badge', '降级'],
      unsupported: ['badge off', '不支持'],
    };
    capBody.innerHTML = cap.list
      .map((c) => {
        const [cls, text] = LEVEL[c.level] ?? ['badge', c.level];
        const why = c.why || c.note || '';
        return `<tr>
          <td class="mono">${escapeHtml(c.name)}</td>
          <td><span class="${cls}">${text}</span></td>
          <td class="hint">${escapeHtml(why)}</td>
        </tr>`;
      })
      .join('');
  }
  if (capHint && cap?.summary) {
    capHint.textContent =
      `共 ${cap.list.length} 项：支持 ${cap.summary.support} · 降级 ${cap.summary.degrade}` +
      ` · 不支持 ${cap.summary.unsupported}`;
  }
}

async function onebotDepsAction(kind, name, btn) {
  const label = btn?.textContent;
  if (btn) {
    btn.disabled = true;
    btn.textContent = kind === 'install' ? '安装中…' : '卸载中…';
  }
  /** 装/卸之后上一次的检查结论就不作数了，先撤掉，别让人对着旧结果判断 */
  const check = $('#onebotDepsCheck');
  if (check) check.hidden = true;
  try {
    const r = await api(`/api/ext/deps/${kind}`, {
      method: 'POST',
      body: JSON.stringify({ packages: [name] }),
    });
    /**
     * 后端把「安装没成功」包在 HTTP 200 + {ok:false, error} 里返回（为了不破坏
     * 老客户端的状态码契约），api() 只在非 2xx 才抛。所以这里必须主动看 ok，
     * 否则装不上时面板一声不吭——正是那次「ws 装不上且无报错」的根因之一。
     */
    if (r && r.ok === false) {
      const hint = $('#onebotDepsHint');
      if (hint) hint.innerHTML = `失败：${escapeHtml(r.error || '未知原因')}`;
    } else if (Array.isArray(r?.fromMirror) && r.fromMirror.length) {
      /**
       * 走的是市场内置包：必须说出来。
       *
       * npm 那条路已经失败过一次（否则不会回退），用户下次再点「安装」还会
       * 遇到同样的问题；不写明来源，他只会以为「刚才那一下碰巧成了」。
       */
      const hint = $('#onebotDepsHint');
      const list = r.fromMirror.map((x) => `${x.name}@${x.version}`).join('、');
      if (hint) {
        hint.innerHTML = `npm 没装上，已改用<b>市场内置包</b>：<code>${escapeHtml(list)}</code>`
          + '（装入后功能一致，只是不走 npm）';
      }
    }
  } catch (e) {
    const hint = $('#onebotDepsHint');
    if (hint) hint.innerHTML = `失败：${escapeHtml(e.message)}`;
  } finally {
    if (btn) {
      btn.disabled = false;
      btn.textContent = label;
    }
    await loadOnebot();
  }
}

/**
 * 手动检查：**只验不装**。
 *
 * 面板上那排「已安装」是文件系统层面的判断——`require.resolve` 过了就算过。
 * 但文件被杀毒隔离、平台子包放错架构（x64 机器装了 ia32）、下到一半断电，
 * 这几种全都照样显示「已安装」，直到用户发第一条语音才炸。
 *
 * 后端这条路径会真 `require` 一次、真跑一次 `ffmpeg -version`，专门抓这种
 * 半坏状态。ffmpeg 是可选依赖，所以「没装」不算故障，只有「找到了但跑不起来」
 * 才算。
 */
async function onebotDepsVerify(btn) {
  const out = $('#onebotDepsCheck');
  const label = btn?.textContent;
  if (btn) {
    btn.disabled = true;
    btn.textContent = '检查中…';
  }
  if (out) {
    out.hidden = false;
    out.textContent = '正在检查（会真加载模块、跑一次 ffmpeg -version）…';
  }
  try {
    const r = await api('/api/ext/deps/verify', { method: 'POST', body: JSON.stringify({}) });

    const ff = r.ffmpeg ?? {};
    const ffText = ff.ok
      ? `ffmpeg 可用（${ff.source === 'system' ? '系统 PATH' : '托管目录'}：`
        + `<code>${escapeHtml(ff.path)}</code>）`
      : ff.path
        ? `<b>ffmpeg 找到了但跑不起来</b>：${escapeHtml(ff.error || '')}`
        : 'ffmpeg 没装（可选，发 mp3/ogg 语音才需要）';

    const stat = [
      (r.checked ?? []).length ? `已验 ${(r.checked ?? []).length} 项` : '',
      (r.missing ?? []).length ? `未安装 ${(r.missing ?? []).length} 项` : '',
    ].filter(Boolean).join(' · ');

    /** 「找到了但跑不起来」是真故障；「没装」只是没装 */
    const broken = !r.ok || Boolean(ff.path && !ff.ok);
    if (out) {
      out.innerHTML = broken
        ? `<span class="badge off">有问题</span> ${escapeHtml((r.errors ?? []).join('；') || '见下')}`
          + `<br>${ffText}`
        : `<span class="badge on">通过</span> ${escapeHtml(stat)}<br>${ffText}`;
    }
  } catch (e) {
    if (out) out.innerHTML = `检查失败：${escapeHtml(e.message)}`;
  } finally {
    if (btn) {
      btn.disabled = false;
      btn.textContent = label;
    }
  }
}

$('#btnOnebotCheckDeps')?.addEventListener('click', (e) => onebotDepsVerify(e.currentTarget));
$('#btnOnebotReloadDeps')?.addEventListener('click', loadOnebot);
$('#btnOnebotReload')?.addEventListener('click', loadOnebot);

/**
 * 能力表展开/收起。
 *
 * 之前用原生 `<details>` + `list-style:none`，箭头被隐藏后整块看着像纯文本，
 * 点了没反应——不是没实现，是**看不出来能点**。换成显式按钮，行为一眼可见。
 */
$('#btnOnebotCapToggle')?.addEventListener('click', () => {
  const wrap = $('#onebotCapWrap');
  const btn = $('#btnOnebotCapToggle');
  if (!wrap || !btn) return;
  wrap.hidden = !wrap.hidden;
  btn.textContent = wrap.hidden ? '展开' : '收起';
});

/** 连接串一键复制：外接页上下两半都有连接串，共用一份逻辑 */
function bindCopyHint(selector) {
  $(selector)?.addEventListener('click', async (e) => {
    const btn = e.target.closest('[data-copy]');
    if (!btn) return;
    const text = btn.dataset.copy ?? '';
    const old = btn.textContent;
    try {
      await navigator.clipboard.writeText(text);
      btn.textContent = '已复制';
    } catch {
      // 剪贴板被拒：选中那段 code，让用户 Ctrl+C
      const code = btn.parentElement?.querySelector('code');
      if (code) {
        const range = document.createRange();
        range.selectNodeContents(code);
        const sel = window.getSelection();
        sel.removeAllRanges();
        sel.addRange(range);
      }
      btn.textContent = '按 Ctrl+C';
    }
    setTimeout(() => {
      btn.textContent = old;
    }, 1400);
  });
}
bindCopyHint('#onebotConnHint');
bindCopyHint('#hostConnHint');

const onebotTokenInput = () => $('#onebotToken');

/**
 * 「复制」按钮只在**输入框里真的有明文**时存在。
 *
 * 后端不回显（面板没设 accessKey 时，本机任意进程一条 GET 就能抄走），
 * 所以输入框平时恒为空，常驻一个「复制」只会是永远点不动的死按钮。
 * 点「生成」是唯一拿到明文的时刻：那一刻按钮出现，用户复制、保存；
 * 保存后 `loadOnebot()` 重新渲染把输入框清空，按钮随之消失。
 * 显隐由输入框内容驱动，不另存状态，就不会出现「按钮还在但没东西可复制」。
 */
function syncTokenCopy(inputId, btnId) {
  const input = $(inputId);
  const btn = $(btnId);
  if (input && btn) btn.hidden = !input.value;
}

/** 一组 token 输入框的复制按钮：点击复制，写不进剪贴板就退化成 Ctrl+C */
function bindTokenCopy(inputId, btnId, hintId) {
  const input = $(inputId);
  const btn = $(btnId);
  if (!input || !btn) return;
  input.addEventListener('input', () => syncTokenCopy(inputId, btnId));
  btn.addEventListener('click', async () => {
    const val = input.value;
    if (!val) return;
    const hint = $(hintId);
    try {
      await navigator.clipboard.writeText(val);
      if (hint) hint.innerHTML = 'token 已复制到剪贴板，<b>填到客户端</b>后记得点「保存并应用」。';
    } catch {
      // 非安全上下文 / 权限被拒：明文已经在输入框里，选中让用户自己按 Ctrl+C
      input.type = 'text';
      input.select();
      if (hint) hint.innerHTML = '浏览器不允许写剪贴板，已选中，<b>按 Ctrl+C 复制</b>。';
    }
  });
  syncTokenCopy(inputId, btnId);
}

bindTokenCopy('#onebotToken', '#btnOnebotCopyToken', '#onebotConnHint');
bindTokenCopy('#hostToken', '#btnHostCopyToken', '#hostConnHint');

/** 生成 token：48 位十六进制，够长且没有 URL 特殊字符 */
$('#btnOnebotGenToken')?.addEventListener('click', () => {
  const bytes = new Uint8Array(24);
  crypto.getRandomValues(bytes);
  const token = [...bytes].map((b) => b.toString(16).padStart(2, '0')).join('');
  const input = onebotTokenInput();
  const hint = $('#onebotConnHint');
  if (input) {
    input.value = token;
    input.type = 'text';   // 刚生成的一定要看得见
    input.select();        // 剪贴板不可用时，供用户按 Ctrl+C
  }
  syncTokenCopy('#onebotToken', '#btnOnebotCopyToken');
  if (hint) {
    hint.innerHTML = '已生成，<b>点「复制」</b>填到客户端，再点「保存并应用」；旧 token 保存后立即失效。';
  }
});

/** 清除：等于把门拆了，必须同时关掉监听（后端也会这么做） */
$('#btnOnebotClearToken')?.addEventListener('click', async () => {
  const ok = await confirmDialog({
    title: '清除 access token',
    message: '清除后兼容模式会<b>自动关闭</b>，已连接的客户端会断开。要重新用就再生成一个。',
    okText: '清除',
    danger: true,
  });
  if (!ok) return;
  const hint = $('#onebotConnHint');
  try {
    await api('/api/onebot', { method: 'PUT', body: JSON.stringify({ token: null }) });
    await loadOnebot();
    if (hint) hint.innerHTML = 'token 已清除，兼容模式已关闭。';
  } catch (e) {
    if (hint) hint.innerHTML = `<b>${escapeHtml(e.message)}</b>`;
  }
});

$('#btnOnebotSave')?.addEventListener('click', async () => {
  const btn = $('#btnOnebotSave');
  const hint = $('#onebotConnHint');
  const body = {
    enabled: Boolean($('#onebotEnabled')?.checked),
    host: ($('#onebotHost')?.value ?? '').trim() || '127.0.0.1',
    port: Number($('#onebotPort')?.value) || 0,
    selfUin: ($('#onebotSelfUin')?.value ?? '').trim(),
    mode: $('#onebotMode')?.value ?? 'exclusive',
  };
  const token = ($('#onebotToken')?.value ?? '').trim();
  if (token) body.token = token;

  if (btn) btn.disabled = true;
  try {
    const r = await api('/api/onebot', { method: 'PUT', body: JSON.stringify(body) });
    await loadOnebot();
    if (r?.warning && hint) hint.innerHTML = `<b>${escapeHtml(r.warning)}</b>`;
  } catch (e) {
    if (hint) hint.innerHTML = `<b>${escapeHtml(e.message)}</b>`;
  } finally {
    if (btn) btn.disabled = false;
  }
});

/**
 * 「固定为当前端口」：自动分配是按 botId 哈希算的，本来就稳定，
 * 但有人就是想要一个写死的端口（反代、防火墙放行）。点一下写回配置即可。
 */
$('#btnOnebotPinPort')?.addEventListener('click', async () => {
  const btn = $('#btnOnebotPinPort');
  const hint = $('#onebotConnHint');
  const port = Number(btn?.dataset.port) || 0;
  if (!port) return;
  if (btn) btn.disabled = true;
  try {
    await api('/api/onebot', { method: 'PUT', body: JSON.stringify({ port }) });
    await loadOnebot();
    if (hint) hint.innerHTML = `端口已固定为 <b>${port}</b>`;
  } catch (e) {
    if (hint) hint.innerHTML = `<b>${escapeHtml(e.message)}</b>`;
  } finally {
    if (btn) btn.disabled = false;
  }
});

$('#onebotDepsBody')?.addEventListener('click', (e) => {
  const ins = e.target.closest('[data-install]');
  const rem = e.target.closest('[data-remove]');
  if (ins) onebotDepsAction('install', ins.dataset.install, ins);
  else if (rem) onebotDepsAction('remove', rem.dataset.remove, rem);
});

/* ---------------- 插件依赖（共享存储） ---------------- */

$('#btnPluginDepsReload')?.addEventListener('click', () => loadPluginDeps());

$('#btnPluginDepsCheck')?.addEventListener('click', async (e) => {
  const btn = e.currentTarget;
  const old = btn.textContent;
  btn.disabled = true;
  btn.textContent = '检查中…';
  try {
    await api('/api/deps/check', { method: 'POST', body: JSON.stringify({}) });
  } catch (err) {
    const summary = $('#pluginDepsSummary');
    if (summary) summary.innerHTML = `<b>${escapeHtml(err.message)}</b>`;
  } finally {
    btn.disabled = false;
    btn.textContent = old;
    await loadPluginDeps();
  }
});

$('#pluginDepsBody')?.addEventListener('click', (e) => {
  const chk = e.target.closest('[data-dep-check]');
  const rep = e.target.closest('[data-dep-repair]');
  if (chk) pluginDepsAction('check', chk.dataset.depCheck, chk);
  else if (rep) pluginDepsAction('repair', rep.dataset.depRepair, rep);
});

/* ---------------- 宿主协议：表单与按钮 ---------------- */

const hostTokenInput = () => $('#hostToken');

/** 同 OneBot：生成时明文显示 + 选中，复制按钮随之出现 */
$('#btnHostGenToken')?.addEventListener('click', () => {
  const bytes = new Uint8Array(24);
  crypto.getRandomValues(bytes);
  const token = [...bytes].map((b) => b.toString(16).padStart(2, '0')).join('');
  const input = hostTokenInput();
  const hint = $('#hostConnHint');
  if (input) {
    input.value = token;
    input.type = 'text';
    input.select();
  }
  syncTokenCopy('#hostToken', '#btnHostCopyToken');
  if (hint) {
    hint.innerHTML = '已生成，<b>点「复制」</b>填到客户端，再点「保存并应用」；旧 token 保存后立即失效。';
  }
});

$('#btnHostClearToken')?.addEventListener('click', async () => {
  const ok = await confirmDialog({
    title: '清除宿主协议 token',
    message: '清除后宿主协议会<b>自动关闭</b>，已连接的客户端会断开。要重新用就再生成一个。',
    okText: '清除',
    danger: true,
  });
  if (!ok) return;
  const hint = $('#hostConnHint');
  try {
    await api('/api/host', { method: 'PUT', body: JSON.stringify({ token: null }) });
    await loadOnebot();
    if (hint) hint.innerHTML = 'token 已清除，宿主协议已关闭。';
  } catch (e) {
    if (hint) hint.innerHTML = `<b>${escapeHtml(e.message)}</b>`;
  }
});

/**
 * 总闸与 scope 联动：打开总闸就顺手勾上 manage scope，关掉就取消。
 * 让用户勾两次才能开一个权限，只会造成「明明开了却还是 403」的困惑。
 */
$('#hostAllowManage')?.addEventListener('change', () => {
  const on = Boolean($('#hostAllowManage')?.checked);
  const scope = $('#hostScopeManage');
  if (!scope) return;
  scope.disabled = !on;
  scope.checked = on;
});

$('#btnHostCapToggle')?.addEventListener('click', () => {
  const wrap = $('#hostCapWrap');
  const btn = $('#btnHostCapToggle');
  if (!wrap || !btn) return;
  wrap.hidden = !wrap.hidden;
  btn.textContent = wrap.hidden ? '展开' : '收起';
});

$('#btnHostReload')?.addEventListener('click', loadOnebot);

$('#btnHostSave')?.addEventListener('click', async () => {
  const btn = $('#btnHostSave');
  const hint = $('#hostConnHint');
  const scopes = ['read'];
  if ($('#hostScopeMessage')?.checked) scopes.push('message');
  if ($('#hostScopeManage')?.checked && $('#hostAllowManage')?.checked) scopes.push('manage');
  const body = {
    enabled: Boolean($('#hostEnabled')?.checked),
    host: ($('#hostListenHost')?.value ?? '').trim() || '127.0.0.1',
    port: Number($('#hostPort')?.value) || 0,
    scopes,
    allowManage: Boolean($('#hostAllowManage')?.checked),
    forwardAll: Boolean($('#hostForwardAll')?.checked),
    allowRemote: Boolean($('#hostAllowRemote')?.checked),
    maxConnections: Number($('#hostMaxConnections')?.value) || 4,
  };
  const token = (hostTokenInput()?.value ?? '').trim();
  if (token) body.token = token;

  if (btn) btn.disabled = true;
  try {
    const r = await api('/api/host', { method: 'PUT', body: JSON.stringify(body) });
    await loadOnebot();
    if (r?.warning && hint) hint.innerHTML = `<b>${escapeHtml(r.warning)}</b>`;
  } catch (e) {
    if (hint) hint.innerHTML = `<b>${escapeHtml(e.message)}</b>`;
  } finally {
    if (btn) btn.disabled = false;
  }
});

/* ---------------- 身份（QQ号 / 群号 ↔ openid） ---------------- */

/**
 * 为什么这一页存在：openid 是「每个 AppID 一套」的，换机器人就全变；
 * 号码不会变，但官方没有任何查询接口。只能人工指认一次。
 *
 * 页面数据来自三处，缺一样管理员就认不出「这是谁」：
 *   identity.json  已绑的号码（跨机器人共享）
 *   stats.db       这人活跃吗、说了多少条
 *   events 账本    最近说过什么（认人最快的一条线索）
 * 后两者关掉时对应列留空，页面照常能用——**不能白屏**。
 */
async function loadIdentity() {
  const ub = $('#identUserBody');
  const gb = $('#identGroupBody');
  try {
    const d = await api('/api/identity');
    renderIdentity(d);
  } catch (e) {
    const msg = `<tr><td colspan="5" class="empty">加载失败: ${escapeHtml(e.message)}</td></tr>`;
    if (ub) ub.innerHTML = msg;
    if (gb) gb.innerHTML = '<tr><td colspan="3" class="empty">加载失败</td></tr>';
  }
}

/** 这只鸟下「当前生效」的那条 claim：按 lastSeenAt 取最新，相等时后追加的优先 */
function currentClaim(rec, botId) {
  let best = null;
  for (const c of rec?.claims ?? []) {
    if (c.state !== 'active' || String(c.botId ?? '') !== String(botId ?? '')) continue;
    if (!best || (c.lastSeenAt || 0) >= (best.lastSeenAt || 0)) best = c;
  }
  return best;
}

function renderIdentity(d) {
  const botId = d?.bot ?? '';
  const users = d?.unresolved?.users ?? [];
  const groups = d?.unresolved?.groups ?? [];

  /* ---- 未识别的人 ---- */
  const ub = $('#identUserBody');
  if (ub) {
    ub.innerHTML = users.length
      ? users
          .map((u) => {
            const said = (u.recent ?? []).at(-1);
            const where = (u.chats ?? [])
              .slice(0, 2)
              .map((c) => escapeHtml(c.name || shortId(c.chatId)))
              .join('、');
            const tail = [
              where ? `<b>${where}</b>` : '',
              said ? escapeHtml(String(said.content ?? '').slice(0, 40)) : '',
            ]
              .filter(Boolean)
              .join(' · ');
            return `<tr data-openid="${escapeHtml(u.userId)}">
              <td title="${escapeHtml(u.userId)}">${labelWithId(u.name, u.userId)}</td>
              <td>${u.lastSeen ? fmtAgo(u.lastSeen) : '-'}</td>
              <td>${u.messages || 0}</td>
              <td>${tail || '<span class="hint">还没有记录</span>'}</td>
              <td>
                <input class="ident-uin" placeholder="QQ号" inputmode="numeric" style="width:96px">
                <button class="btn small primary ident-bind">绑定</button>
                <div class="hint ident-err" hidden></div>
              </td>
            </tr>`;
          })
          .join('')
      : '<tr><td colspan="5" class="empty">都认出来了。新来的人说过话之后会出现在这里。</td></tr>';
  }

  /* ---- 未识别的群 ---- */
  const gb = $('#identGroupBody');
  if (gb) {
    gb.innerHTML = groups.length
      ? groups
          .map(
            (g) => `<tr data-group="${escapeHtml(g.groupOpenid)}">
              <td title="${escapeHtml(g.groupOpenid)}">${labelWithId(g.name, g.groupOpenid)}</td>
              <td>${g.lastActiveAt ? fmtAgo(g.lastActiveAt) : '-'}</td>
              <td>
                <input class="ident-uin" placeholder="群号" inputmode="numeric" style="width:96px">
                <button class="btn small primary ident-bind">绑定</button>
                <div class="hint ident-err" hidden></div>
              </td>
            </tr>`,
          )
          .join('')
      : '<tr><td colspan="3" class="empty">都认出来了。</td></tr>';
  }

  /* ---- 已绑定 ---- */
  const bb = $('#identBoundBody');
  if (bb) {
    const all = [...(d?.users ?? []), ...(d?.groups ?? [])];
    bb.innerHTML = all.length
      ? all
          .map((rec) => {
            const isGroup = rec.kind === 'group';
            const uin = isGroup ? rec.groupUin : rec.uin;
            const mine = currentClaim(rec, botId);
            const active = (rec.claims ?? []).filter((c) => c.state === 'active');
            const last = active.reduce((a, c) => Math.max(a, c.lastSeenAt || 0), 0);
            const off = rec.status === 'disabled' ? ' <span class="badge off">已停用</span>' : '';
            return `<tr data-kind="${rec.kind}" data-uin="${escapeHtml(uin)}">
              <td>${isGroup ? '群' : '人'}${off}</td>
              <td class="mono" data-copy="${escapeHtml(uin)}" title="点一下复制">${escapeHtml(uin)}</td>
              <td class="mono"${mine ? ` data-copy="${escapeHtml(mine.openid)}" title="点一下复制完整 openid"` : ` title="${escapeHtml(mine?.openid ?? '')}"`}>${
                mine ? escapeHtml(shortId(mine.openid)) : '<span class="badge off">这只鸟没绑</span>'
              }</td>
              <td>${active.length} 条</td>
              <td>${last ? fmtAgo(last) : '-'}</td>
              <td><button class="btn small danger ident-unbind">解绑</button></td>
            </tr>`;
          })
          .join('')
      : '<tr><td colspan="6" class="empty">还没有绑定。从上面两张表里认一个，填上号码就行。</td></tr>';
  }

  const hint = $('#identBoundHint');
  if (hint) {
    const n = (d?.users?.length ?? 0) + (d?.groups?.length ?? 0);
    hint.textContent = `跨机器人共享（${n} 条）。解绑只影响当前这只鸟，旧记录留痕不删。`;
  }
}

/** 绑定：409 时问一句要不要改绑（force） */
async function identBind({ kind, uin, openid, btn }) {
  const errBox = btn.parentElement.querySelector('.ident-err');
  const showErr = (m) => {
    if (!errBox) return;
    errBox.hidden = false;
    errBox.textContent = m;
  };
  if (!/^\d{5,12}$/.test(uin)) {
    showErr('号码要 5–12 位数字');
    return;
  }
  btn.disabled = true;
  if (errBox) errBox.hidden = true;
  try {
    await api('/api/identity/bind', {
      method: 'POST',
      body: JSON.stringify({ kind, uin, openid }),
    });
    await loadIdentity();
    return;
  } catch (e) {
    const msg = String(e.message ?? '');
    /**
     * 409 = 这个 openid 已经绑到别的号码上了。
     * 这不是错误，是「管理员改主意了」——问一句，确认后带 force 重发，
     * 旧号码那条 claim 会被标成失效（留痕不删）。
     */
    if (msg.includes('已经绑到')) {
      const ok = await confirmDialog({
        title: '这个 openid 已经有主了',
        message:
          `${escapeHtml(msg)}<br><br>` +
          `继续的话，旧号码上这条 openid 会被标成失效（<b>记录保留</b>），` +
          `然后绑到 <b>${escapeHtml(uin)}</b>。`,
        okText: '改绑',
        danger: true,
      });
      if (ok) {
        try {
          await api('/api/identity/bind', {
            method: 'POST',
            body: JSON.stringify({ kind, uin, openid, force: true }),
          });
          await loadIdentity();
          return;
        } catch (e2) {
          showErr(String(e2.message ?? '改绑失败'));
        }
      }
    } else {
      showErr(msg || '绑定失败');
    }
    btn.disabled = false;
  }
}

$('#btnIdentReload')?.addEventListener('click', loadIdentity);

/** 两张「未识别」表用同一套委托：表格每次整块重建，逐行绑事件会丢 */
for (const id of ['#identUserBody', '#identGroupBody']) {
  $(id)?.addEventListener('click', (e) => {
    const btn = e.target.closest('.ident-bind');
    if (!btn) return;
    const tr = btn.closest('tr');
    const input = tr.querySelector('.ident-uin');
    const isGroup = tr.hasAttribute('data-group');
    identBind({
      kind: isGroup ? 'group' : 'user',
      uin: String(input?.value ?? '').trim(),
      openid: isGroup ? tr.dataset.group : tr.dataset.openid,
      btn,
    });
  });
  // 回车即绑定：填个号码还要去点按钮太别扭
  $(id)?.addEventListener('keydown', (e) => {
    if (e.key !== 'Enter') return;
    const input = e.target.closest('.ident-uin');
    if (!input) return;
    input.closest('tr')?.querySelector('.ident-bind')?.click();
  });
}

$('#identBoundBody')?.addEventListener('click', async (e) => {
  const btn = e.target.closest('.ident-unbind');
  if (!btn) return;
  const tr = btn.closest('tr');
  const kind = tr.dataset.kind;
  const uin = tr.dataset.uin;
  const ok = await confirmDialog({
    title: '解绑',
    message:
      `把 <b>${escapeHtml(uin)}</b> 在当前这只鸟上的绑定解掉？<br><br>` +
      `只是这条不再生效，<b>记录和旧 openid 都留着</b>——别的时候换回来还能用。`,
    okText: '解绑',
    danger: true,
  });
  if (!ok) return;
  btn.disabled = true;
  try {
    await api('/api/identity/unbind', {
      method: 'POST',
      body: JSON.stringify({ kind, uin }),
    });
    await loadIdentity();
  } catch (err) {
    btn.disabled = false;
    btn.parentElement.innerHTML = `<span class="hint">${escapeHtml(err.message ?? '解绑失败')}</span>`;
  }
});

/* ---------------- 日志 ---------------- */

const logView = $('#logView');
const LEVEL_ORDER = { debug: 10, info: 20, warn: 30, error: 40 };
const LEVEL_LABEL = { debug: 'DEBUG', info: 'INFO', warn: 'WARN', error: 'ERROR' };
let logBuf = [];

/** 模块名 → 颜色类（plugin:dice 这类取前缀 plugin） */
function tagClass(tag) {
  if (!tag) return '';
  const base = String(tag).split(':')[0];
  const known = ['gateway', 'api', 'core', 'webui', 'plugins', 'roles', 'groups', 'message', 'token', 'plugin'];
  return known.includes(base) ? `tag-${base}` : 'tag-other';
}

/** 按内容判断消息类型，决定正文颜色 */
function msgClass(text) {
  const s = String(text ?? '');
  if (/失败|错误|出错|异常|超时|拒绝|无效|不正确|无法|error|failed/i.test(s)) return 'msg-err';
  if (/^收到\s/.test(s)) return 'msg-in';
  if (/已就绪|已连接|已恢复|成功|已加载|已启用|已禁用|已设为|已设置|已保存|已重载|已移除/.test(s)) {
    return 'msg-ok';
  }
  if (/(^|[\s：:])[\/][a-z]/i.test(s)) return 'msg-cmd';
  return '';
}

/**
 * 视图层折叠：只把**连续相同**的 `[ext-bridge]` INFO 合成一行 ×N。
 * 思路照 pino-quiet（缓冲上一条，相同计数，不同才落新行），
 * 但只作用在展示层——logBuf 仍存每一条原始日志，搜索/过滤不受影响。
 */
function foldKeyOf(e) {
  if (e?.level !== 'info' || !String(e.msg ?? '').startsWith('[ext-bridge] ')) return null;
  return `info|${e.tag ?? ''}|${e.msg}`;
}

function bumpFold(el, e) {
  const n = Number(el.dataset.foldCount || 1) + 1;
  el.dataset.foldCount = String(n);
  const time = el.querySelector('.t');
  if (time) time.textContent = e.time;
  let badge = el.querySelector('.log-fold');
  if (!badge) {
    badge = document.createElement('span');
    badge.className = 'log-fold';
    el.appendChild(badge);
  }
  badge.textContent = `×${n}`;
  el.title = `连续 ${n} 条相同日志 · 首次 ${el.dataset.firstTime ?? e.time} · 最近 ${e.time}`;
}

/** 追加一行；跟上一行是同类折叠日志就只更新计数 */
function pushFolded(e) {
  const key = foldKeyOf(e);
  const last = logView.lastElementChild;
  if (key && last?.dataset.foldKey === key) {
    bumpFold(last, e);
    return;
  }
  logView.appendChild(logLine(e, key));
}

function logLine(e, foldKey = null) {
  const el = document.createElement('div');
  el.className = `log-line ${e.level}`;
  el.dataset.level = e.level;
  if (foldKey) {
    el.dataset.foldKey = foldKey;
    el.dataset.foldCount = '1';
    el.dataset.firstTime = e.time;
  }

  const lv = `<span class="lv">${LEVEL_LABEL[e.level] ?? e.level}</span>`;
  const tag = e.tag ? `<span class="tag ${tagClass(e.tag)}">${escapeHtml(e.tag)}</span>` : '';
  const cls = msgClass(e.msg);
  const body = `<span class="m${cls ? ' ' + cls : ''}">${escapeHtml(e.msg)}</span>`;

  el.innerHTML = `<span class="t">${e.time}</span>${lv}${tag}${body}`;
  return el;
}

function escapeHtml(s) {
  return String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

/**
 * 插件分级标签。
 *
 * 分级是**我们的判断**（写在插件仓的 verified.json 里），不是插件自述；
 * 签名是另一回事——它是「这份索引没被改过」的全体属性，所有签名插件
 * 都落同一个状态，所以不能做成档位。
 */
function verifyTag(p) {
  const map = {
    official: ['官方维护', 'vt-official', '跟着框架一起发布，代码在同一个仓库里'],
    reviewed: ['已复核', 'vt-reviewed', '我们看过代码、试过能跑，但不由我们维护'],
    self: ['作者自证', 'vt-self', '作者声明的内容，我们没有核对'],
  };
  const [label, cls, tip] = map[p.verified] || ['未验证', 'vt-none', '没有分级信息'];
  return `<span class="verify-tag ${cls}" title="${escapeHtml(tip)}">${label}</span>`;
}

function applyFilter() {
  renderLogs();
}

/* 日志来源分类：给「来源」下拉用 */
function logSourceOf(e) {
  const tag = e.tag ?? '';
  if (tag.startsWith('plugin:') || tag === 'plugins') return 'plugin';
  if (tag === 'gateway' || tag === 'api' || tag === 'token') return 'net';
  return 'core';
}

function logMatches(e) {
  const min = LEVEL_ORDER[$('#logLevelFilter').value] ?? 0;
  if ((LEVEL_ORDER[e.level] ?? 0) < min) return false;

  const src = $('#logSourceFilter').value;
  if (src !== 'all' && logSourceOf(e) !== src) return false;

  const kw = ($('#logSearch').value ?? '').trim().toLowerCase();
  if (kw) {
    const hay = `${e.msg ?? ''} ${e.tag ?? ''}`.toLowerCase();
    if (!hay.includes(kw)) return false;
  }
  return true;
}

/** 按当前过滤条件整页重绘（切换筛选时用） */
function renderLogs() {
  const atBottom = logView.scrollTop + logView.clientHeight >= logView.scrollHeight - 40;
  logView.innerHTML = '';
  for (const e of logBuf) {
    if (logMatches(e)) pushFolded(e);
  }
  if ($('#autoScroll').checked && atBottom) logView.scrollTop = logView.scrollHeight;
}

function appendLog(e) {
  logBuf.push(e);
  if (logBuf.length > 600) {
    logBuf.shift();
    // 缓冲区裁剪的同时要把 DOM 也裁掉，否则只 appendChild 不删，节点无限累积
    if (logView.firstElementChild && logView.children.length > 600) logView.firstElementChild.remove();
  }
  if (!logMatches(e)) return;
  const atBottom = logView.scrollTop + logView.clientHeight >= logView.scrollHeight - 40;
  pushFolded(e);
  if ($('#autoScroll').checked && atBottom) logView.scrollTop = logView.scrollHeight;
}

$('#logLevelFilter').addEventListener('change', applyFilter);
$('#logSourceFilter').addEventListener('change', applyFilter);
// 输入防抖：每敲一个字就重绘 600 条日志会卡
let logSearchTimer = null;
$('#logSearch').addEventListener('input', () => {
  clearTimeout(logSearchTimer);
  logSearchTimer = setTimeout(applyFilter, 180);
});
$('#btnClearLog').addEventListener('click', async () => {
  /**
   * 清屏以前是直接清空：一屏排障信息点错就没了，也没有撤销。
   * 这里问一句——它不是「删除数据」，但确实是不可逆的丢失。
   */
  if (!logBuf.length) return;
  const ok = await confirmDialog({
    title: '清空日志',
    message: `将清空当前 ${logBuf.length} 条日志（只清这个页面上的，服务端日志文件不动）。`,
    okText: '清空',
    danger: true,
  });
  if (!ok) return;
  logBuf = [];
  logView.innerHTML = '';
});

/**
 * 日志导出用的纯文本。
 *
 * 按**当前筛选条件**导出：用户搜了「超时」再导出，拿到的应该是超时那些，
 * 而不是全量 600 条再让他自己挑。
 */
function logTextAll() {
  return logBuf
    .filter(logMatches)
    .map((e) => `${e.time} [${(LEVEL_LABEL[e.level] ?? e.level)}]${e.tag ? ` ${e.tag}` : ''} ${e.msg}`)
    .join('\n');
}

$('#btnCopyLog')?.addEventListener('click', async () => {
  const text = logTextAll();
  if (!text) return toast('当前筛选下没有日志', 'warn');
  const ok = await copyToClipboard(text);
  toast(ok ? `已复制 ${text.split('\n').length} 行` : '复制失败，可改用「导出」', ok ? 'ok' : 'error');
});

$('#btnExportLog')?.addEventListener('click', () => {
  const text = logTextAll();
  if (!text) return toast('当前筛选下没有日志', 'warn');
  /**
   * 用 Blob + <a download> 导出：面板没有下载路由，也不必为一次导出加一个接口。
   * 文件名带时间戳，连着导几次不会互相覆盖。
   */
  const d = new Date();
  const p = (n) => String(n).padStart(2, '0');
  const stamp = `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}`;
  const blob = new Blob([text], { type: 'text/plain;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = `roost-log-${stamp}.txt`;
  document.body.appendChild(a);
  a.click();
  a.remove();
  /** 立刻 revoke 会让部分浏览器拿不到内容，延后一拍 */
  setTimeout(() => URL.revokeObjectURL(url), 1000);
  toast(`已导出 ${text.split('\n').length} 行`, 'ok');
});

async function initLogs() {
  try {
    const list = await api('/api/logs?limit=300&level=debug');
    // 缓冲区也要清，否则切换机器人后日志会重复堆叠
    logBuf = [];
    logView.innerHTML = '';
    list.forEach(appendLog);
    logView.scrollTop = logView.scrollHeight;
  } catch (e) {
    /**
     * 以前这里是 `catch {}`：接口挂了就留一块空白，和「还没开始记录」长得一样。
     * 现在给失败态 + 重试——服务重启期间最容易撞上这个。
     */
    logView.innerHTML = '';
    const box = document.createElement('div');
    box.className = 'empty';
    box.innerHTML = `日志加载失败：${escapeHtml(errText(e))} · <button type="button" class="btn small" id="logRetry">重试</button>`;
    logView.appendChild(box);
    $('#logRetry')?.addEventListener('click', () => initLogs());
  }
}

/* ---------------- SSE ---------------- */

let stream = null;

function connectStream() {
  // 调试用：地址带 ?nosse 就不建 SSE。
  // 无头浏览器截图时 SSE 长连接会让页面一直处于加载态，截不到渲染结果。
  if (location.search.includes('nosse')) return;
  /**
   * 必须带 bot 参数。
   * 服务端在连接建立时用 pickRuntime() 绑定机器人，不带就是 runtimes[0]；
   * 切到机器人 B 后，5 秒一次的 pollStatus 显示 B，2 秒一次的 SSE 又用 A 覆盖回来。
   */
  // 不再拼 key：SSE 也是普通同源请求，Cookie 会自动带上。
  // 以前把密钥拼在 EventSource 的地址上，每次重连都往反代 access log 写一次。
  const sp = new URLSearchParams();
  if (CURRENT_BOT) sp.set('bot', CURRENT_BOT);
  const target = `/api/stream?${sp}`;
  /**
   * 去重：同 URL 且连接还活着就直接复用。
   *
   * 启动时 `activateTab('chat')` 在 `loadBots()` **之前**跑，那会儿 CURRENT_BOT
   * 还是空，会先建一条 `/api/stream?`；紧接着启动流程又建 `?bot=main`——
   * 两条长连接常驻，把浏览器同域并发（HTTP/1.1 上限 6）占掉两份，
   * 刷新就转圈、SSE 互相挤断。
   */
  if (stream && stream.__url === target && stream.readyState !== EventSource.CLOSED) return;
  stream?.close?.();
  const es = new EventSource(target);
  es.__url = target;
  stream = es;
  es.addEventListener('status', (ev) => {
    try { renderStatus(JSON.parse(ev.data)); } catch {}
  });
  es.addEventListener('log', (ev) => {
    try { appendLog(JSON.parse(ev.data)); } catch {}
  });
  /**
   * 聊天消息也走这条连接（以前另开一条 EventSource，两条长连接把浏览器
   * 同域并发占满，刷新会转圈、SSE 互相挤断）。
   */
  es.addEventListener('message', (ev) => { if (chat.sseShared) chatOnSseMessage(ev); });
  es.onerror = () => {
    es.close();
    const warn = $('#chatSseWarn');
    if (warn) warn.hidden = false;
    setTimeout(connectStream, 3000);
  };
  es.onopen = () => {
    const warn = $('#chatSseWarn');
    if (warn) warn.hidden = true;
  };
}

/* ---------------- 启动 ---------------- */

(async function init() {
  /**
   * 插件注册的页面标签 + 深链接先处理。
   *
   * 这两步放在最前面：/#page:xxx 这类地址要**立刻**切过去，
   * 不能等 loadBots / pollStatus / 日志这些网络请求跑完——
   * 用户看到的应该是自己点的那一页，而不是先闪一下概览。
   */
  await loadPluginPages();
  const initial = location.hash.slice(1);
  if (initial) activateTab(initial);

  await loadBots(); // 先确定当前机器人，后面的请求都会带上 ?bot=
  await pollStatus();
  // 首次启动：没有凭证就自动进入引导（扫码 / 手填 + 可选公网），
  // 用户跳过过则不再自动弹。放在 loadBots 之后才知道有没有 AppID。
  if (setupNeeded()) showSetup();
  await initLogs();
  connectStream();
  initTheme();
  setInterval(pollStatus, 5000);
  bindIntentsUI();
  loadConfig();
  loadUpdateChannel();
  loadGroups();
  // 后台服务状态：detail 会变（内存、下次重启时间），30 秒刷一次够了
  loadServices();
  setInterval(loadServices, 30000);
  // 打开面板就体检一次：等网关就绪再跑，别在握手阶段就报「还没连上」
  doctorWhenReady();
  // 机器人确定后再刷一次：上面那次是抢时间，这次才是准数据
  if (initial) activateTab(initial);
})();

/* ============================================================
   响应式导航外观（2026-11-06 重构新增）
   ------------------------------------------------------------
   这一整段只做「壳」：高亮、面包屑、抽屉开合、表格标签、theme-color。
   不调用任何数据加载函数，不改任何 API、轮询或 iframe 逻辑。
   ============================================================ */

/**
 * 页签切换后同步各处导航状态。
 * 由 activateTab() 末尾调用；切机器人 / hashchange 走的也是 activateTab，
 * 所以不需要额外注册第二套监听。
 */
function syncNav(name) {
  const nav = $('#mainNav');
  if (!nav) return;
  const btn = $$('[data-tab]').find(
    (b) => b.dataset.tab === name && b.classList.contains('tab-item'),
  );
  const crumb = $('#navCrumb');
  if (crumb) {
    crumb.textContent = btn ? btn.textContent.trim()
      : (name.startsWith('page:') ? '插件页面' : '概览');
  }
  // 停在非高频页时，底栏「更多」给个提示态，免得用户以为没有当前页
  const more = $('#navMore');
  if (more) {
    const inMore = Boolean(btn) && !btn.hasAttribute('data-primary');
    more.classList.toggle('has-active', inMore);
    // ::after 用 attr(data-page) 显示页名；false 时必须清空，否则会残留上一页
    more.dataset.page = inMore ? btn.textContent.trim().slice(0, 4) : '';
    more.setAttribute('aria-label', inMore ? `全部功能（当前：${btn.textContent.trim()}）` : '全部功能');
  }
  // 切到某个页签时把它所在的折叠组展开，否则用户看不到自己选中了哪一页
  const group = btn?.closest('.tab-group');
  if (group?.classList.contains('group-collapsed')) setGroupCollapsed(group, false);
  // 选完页就把抽屉 / 平板展开态收起来
  nav.classList.remove('drawer-open', 'expanded');
  const toggle = $('#navToggle');
  if (toggle) toggle.setAttribute('aria-expanded', 'false');
  if (more) more.setAttribute('aria-expanded', 'false');
}

/* 侧栏偏好：纯外观状态，存 localStorage，不参与任何业务数据 */
const NAV_COMPACT_KEY = 'roost_nav_compact';
const NAV_GROUPS_KEY = 'roost_nav_groups';

/** 折叠 / 展开一个分组，并记住选择 */
function setGroupCollapsed(group, on) {
  if (!group) return;
  group.classList.toggle('group-collapsed', on);
  // aria-expanded 跟着走：视觉上收起来了，读屏也该说「已收起」
  group.querySelector('.tab-parent')?.setAttribute('aria-expanded', String(!on));
  /**
   * 存的是「当前哪些组收着」的全量快照，不是增量。
   *
   * 增量写法（往列表里加/删这一组的 key）在「默认全折叠」下会出事：
   * 首屏没有 localStorage，5 组都是靠默认值收起的；这时点开其中一组，
   * 增量写进去的是一个**空数组**——等于告诉下次「一组都没收」，
   * 刷新后 5 组全部摊开，用户会以为面板把自己的选择忘了。
   */
  const list = $$('.app-nav .tab-group')
    .filter((g) => g.classList.contains('group-collapsed'))
    .map((g) => g.dataset.group);
  try { localStorage.setItem(NAV_GROUPS_KEY, JSON.stringify(list)); } catch {}
}

/**
 * 恢复上次的收起 / 折叠状态；当前页所在组强制展开。
 *
 * 没有历史偏好时**默认全折叠**。21 项平铺下来侧栏 816px 高，一屏塞不满还得滚，
 * 而绝大多数人日常只用置顶那三项 + 一两个分组——先给一张目录，比先给一堵墙好。
 */
function applyNavPrefs() {
  let list = null;
  try {
    if (localStorage.getItem(NAV_COMPACT_KEY) === '1') {
      document.body.classList.add('nav-compact');
    }
    const raw = localStorage.getItem(NAV_GROUPS_KEY);
    if (raw) {
      const parsed = JSON.parse(raw);
      if (Array.isArray(parsed)) list = parsed;
    }
  } catch {}
  $$('.app-nav .tab-group').forEach((g) => {
    // 没有历史偏好时全折叠；有偏好就照偏好来
    const collapsed = list ? list.includes(g.dataset.group) : true;
    g.classList.toggle('group-collapsed', collapsed);
    g.querySelector('.tab-parent')?.setAttribute('aria-expanded', String(!collapsed));
  });
  const active = $('.app-nav .tab-item.active')?.closest('.tab-group');
  if (active) setGroupCollapsed(active, false);
}

/**
 * 给表格单元格补 data-label，供窄屏卡片化的 td::before 使用。
 *
 * 12 张表的行几乎全是 JS 动态渲染的（app.js 里 80 多处 <td 模板），
 * 逐处改模板既伤业务代码又容易漏。这里用 MutationObserver 在 tbody
 * 内容变化时按 thead 的列序自动贴标签，纯展示、零业务侵入。
 * 空状态行（colspan）不贴，避免卡片上出现一个没有值的字段。
 */
function initTableLabels() {
  const labelsFor = (table) =>
    [...table.querySelectorAll('thead th')].map((th) => th.textContent.trim());

  const decorate = (tbody) => {
    const table = tbody.closest('table');
    if (!table) return;
    const labels = labelsFor(table);
    for (const tr of tbody.rows) {
      Array.from(tr.cells).forEach((td, i) => {
        if (td.hasAttribute('colspan') || !labels[i]) return;
        if (!td.dataset.label) td.dataset.label = labels[i];
      });
    }
  };

  const bodies = $$('table tbody');
  bodies.forEach(decorate);
  if (typeof MutationObserver === 'undefined') return;

  const mo = new MutationObserver((records) => {
    for (const r of records) {
      const t = r.target;
      if (!t) continue;
      if (t.tagName === 'TBODY') decorate(t);
      else if (t.closest) {
        const tb = t.closest('tbody');
        if (tb) decorate(tb);
      }
    }
  });
  // subtree: 业务若往已有 <tr> 里追加 <td>（不是整块 innerHTML 替换）也要补标签
  bodies.forEach((tb) => mo.observe(tb, { childList: true, subtree: true }));
}

/** 手机浏览器地址栏跟随当前页面底色，纯展示，不碰主题 */
function initThemeColor() {
  const meta = document.querySelector('meta[name="theme-color"]');
  if (!meta) return;
  /**
   * 直接读算出来的 `--bg`，不再维护「配色 → 两个颜色」的表。
   *
   * 表的问题是新加一套配色就得记得补一行，忘一次手机地址栏就是旧颜色；
   * 读计算值则连自定义主色、换底色都自动正确。rAF 是为了等这一帧的
   * 样式重算结束——属性刚改完时取计算值，读到的可能还是上一帧。
   */
  const apply = () => {
    const bg = getComputedStyle(document.documentElement).getPropertyValue('--bg').trim();
    if (bg) meta.setAttribute('content', bg);
  };
  apply();
  if (typeof MutationObserver === 'undefined') return;
  new MutationObserver(() => requestAnimationFrame(apply)).observe(document.documentElement, {
    attributes: true,
    attributeFilter: ['data-theme', 'data-palette', 'data-appearance'],
  });
}

(function initNavChrome() {
  const nav = $('#mainNav');
  if (!nav) return;
  const toggle = $('#navToggle');
  const more = $('#navMore');
  const close = $('#navClose');

  const setOpen = (on) => {
    // 只挂当前档位对应的 class：同时挂两个，用户拖动窗口跨断点时会残留另一个形态
    const isPhone = window.matchMedia('(max-width: 720px)').matches;
    nav.classList.toggle('drawer-open', on && isPhone);
    nav.classList.toggle('expanded', on && !isPhone);
    if (toggle) toggle.setAttribute('aria-expanded', String(on));
    if (more) more.setAttribute('aria-expanded', String(on));
  };

  toggle?.addEventListener('click', (e) => {
    e.stopPropagation();
    if (window.matchMedia('(max-width: 720px)').matches) {
      // 手机：打开全量抽屉
      setOpen(!nav.classList.contains('drawer-open'));
    } else if (window.matchMedia('(min-width: 721px) and (max-width: 1023px)').matches) {
      // 平板：展开 / 收回 60px 图标条
      setOpen(!nav.classList.contains('expanded'));
    } else {
      // 桌面：收起 / 展开侧栏，记住选择
      const compact = !document.body.classList.contains('nav-compact');
      document.body.classList.toggle('nav-compact', compact);
      try { localStorage.setItem(NAV_COMPACT_KEY, compact ? '1' : '0'); } catch {}
      toggle.setAttribute('aria-expanded', String(!compact));
      toggle.title = compact ? '展开侧栏' : '收起侧栏';
    }
  });

  // 分组标题点击 = 折叠 / 展开下级菜单（手风琴）
  $$('.app-nav .tab-parent').forEach((p) => {
    p.addEventListener('click', (e) => {
      e.stopPropagation();
      const g = p.closest('.tab-group');
      if (!g) return;
      // 手机抽屉是全量清单，分组一律摊开，点标题不做开合（免得点了没反应）
      if (nav.classList.contains('drawer-open')) return;
      // 桌面收起态下点分组图标 = 「我想看这一组」，直接展开侧栏并展开该组
      if (document.body.classList.contains('nav-compact')
        && window.matchMedia('(min-width: 1024px)').matches) {
        document.body.classList.remove('nav-compact');
        try { localStorage.setItem(NAV_COMPACT_KEY, '0'); } catch {}
        setGroupCollapsed(g, false);
        return;
      }
      /**
       * 平板图标条（721–1023）不跑手风琴：那一档折叠时只露图标，
       * 点图标的本意就是「把这组列出来」，所以直接把 240px 浮层拉起来、
       * 该组保持展开。再让它去 toggle 折叠状态，用户会看到浮层里只有标题。
       */
      if (window.matchMedia('(min-width: 721px) and (max-width: 1023px)').matches) {
        setGroupCollapsed(g, false);
        setOpen(true);
        return;
      }
      setGroupCollapsed(g, !g.classList.contains('group-collapsed'));
    });
  });

  more?.addEventListener('click', (e) => {
    e.stopPropagation();
    setOpen(true);
  });
  close?.addEventListener('click', (e) => {
    e.stopPropagation();
    setOpen(false);
  });
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') setOpen(false);
  });

  // 初始化：先恢复偏好，再补一次外观同步（无 hash 时 activateTab 不会被调用）
  applyNavPrefs();
  applyPluginView();
  if (toggle) {
    toggle.title = document.body.classList.contains('nav-compact') ? '展开侧栏' : '收起侧栏';
  }
  syncNav(location.hash.slice(1) || 'overview');
  initTableLabels();
  initThemeColor();
})();

/* ---------------- P1 · 界面优化第二批（只增不减） ---------------- */
/*
 * 新增能力：配置页目录 / 未保存标记 / 空态引导 / 页面搜索 / 列显隐 / 底部状态条。
 * 约定：新 DOM 全部动态生成，不写进 index.html；不删任何原有 id、按钮、页面；
 * 不新增 CSS 变量、不动服务端。原有交互一个都不改道。
 */

/* ---- 空态：给「暂无数据」补一个可点的下一步动作 ---- */
function emptyAction(label, act) {
  return `<div class="empty-act"><button type="button" class="btn small" data-empty-act="${escapeHtml(act)}">${escapeHtml(label)}</button></div>`;
}

const EMPTY_ACTIONS = {
  'go-send': () => {
    const el = $('#sendTarget');
    if (!el) return;
    el.scrollIntoView({ behavior: 'smooth', block: 'center' });
    el.focus({ preventScroll: true });
  },
  'refresh-services': () => loadServices(),
  'clear-market': () => {
    const q = $('#marketSearch');
    const cat = $('#marketCat');
    const sort = $('#marketSort');
    if (q) { q.value = ''; MARKET.q = ''; }
    if (cat) { cat.value = ''; MARKET.tag = ''; }
    if (sort) { sort.value = ''; MARKET.sort = ''; }
    renderMarketRows();
  },
  'clear-plugins': () => {
    const q = $('#pluginSearch');
    const status = $('#pluginStatus');
    const sort = $('#pluginSort');
    if (q) { q.value = ''; PLUGINS.q = ''; }
    if (status) { status.value = ''; PLUGINS.status = ''; }
    if (sort) { sort.value = ''; PLUGINS.sort = ''; }
    renderPluginRows();
  },
  'go-config': () => {
    activateTab('config');
    history.replaceState(null, '', '#config');
  },
};

document.addEventListener('click', (e) => {
  const btn = e.target?.closest?.('[data-empty-act]');
  if (!btn) return;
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
let cfgDirty = false;

function clearCfgDirty() {
  $$('#cfgForm > .box.is-dirty').forEach((b) => b.classList.remove('is-dirty'));
  $('#cfgForm')?.classList.remove('is-dirty');
  cfgDirty = false;
}

function markCfgDirty(box) {
  if (box) box.classList.add('is-dirty');
  cfgDirty = true;
}

/** 当前激活的页签名。面板的 id 就是 `tab-<name>`，不用另立状态。 */
function activeTabName() {
  return (document.querySelector('.panel.active')?.id || '').replace(/^tab-/, '');
}

/**
 * 有未保存的凭证时，问一句再走。返回 true = 可以离开。
 *
 * 只在「用户主动切页」的入口调用，**不要**塞进 activateTab()：
 * 那是同步函数，启动阶段 syncNav 也会调，塞进去会变 async 并在首屏弹窗。
 */
async function guardCfgDirty() {
  if (!cfgDirty) return true;
  const choice = await askDialog({
    title: '凭证还没保存',
    message: '这一页填的 AppID / AppSecret 还没落盘，离开就没了。',
    actions: [
      { label: '留在此页', value: 'cancel' },
      { label: '不保存，离开', value: 'discard' },
      { label: '保存并离开', value: 'save', kind: 'primary' },
    ],
  });
  if (choice === 'cancel') return false;
  if (choice === 'save') return saveCfgForm(); // 保存失败就留在原地
  clearCfgDirty();                             // 明确丢弃
  return true;
}

// 关标签页 / 刷新：浏览器只认原生弹窗，改不了文案
window.addEventListener('beforeunload', (e) => {
  if (!cfgDirty) return;
  e.preventDefault();
  e.returnValue = ''; // 现代浏览器忽略这个值，但不设就不触发
});

function initConfigNav() {
  const form = $('#cfgForm');
  if (!form) return;
  const boxes = [...form.children].filter((el) => el.classList.contains('box'));

  const toc = document.createElement('div');
  toc.className = 'cfg-toc';
  const tocLabel = document.createElement('span');
  tocLabel.className = 'cfg-toc-label';
  tocLabel.textContent = '本页：';
  toc.appendChild(tocLabel);
  boxes.forEach((box, i) => {
    const title = box.querySelector('.box-hd h3')?.textContent?.trim() || `第 ${i + 1} 组`;
    if (!box.id) box.id = `cfgBox${i + 1}`;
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
    if (!el?.closest) return;
    // 事件订阅块装在凭证 box 里，但它有自己的「有改动未应用」，别再给凭证挂黄边
    if (el.closest('.intents-block')) return;
    const box = el.closest('.box');
    if (box && box.parentElement === form && box.dataset.cfg === 'creds') markCfgDirty(box);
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
    if (box.dataset.cfg === 'creds') return;
    const hd = box.querySelector('.box-hd h3');
    if (!hd || hd.querySelector('.instant-badge')) return;
    hd.appendChild(box.dataset.cfg === 'webui' ? badge('改完需重启', 'is-restart') : badge());
  });
}

/* ---- Ctrl+K 页面搜索 / Ctrl+S 保存配置 ---- */
function initCommandPalette() {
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
      if (seen.has(name)) continue;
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
      if (!label) continue;
      out.push({
        key: `cfg:${label}`,
        label: `配置 · ${label}`,
        hint: 'config',
        run: () => { activateTab('config'); setTimeout(() => cmdFlash(h.closest('.box') || h), 60); },
      });
    }
    /** ③ 已安装插件 → 直接打开它的设置面板 */
    for (const p of PLUGINS.all) {
      if (!p?.id) continue;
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
        if (!label) continue;
        out.push({ key: `pp:${label}`, label: `插件项 · ${label}`, hint: '当前插件', run: () => cmdFlash(lab) });
      }
    }
    return out;
  };
  /** 滚到目标并高亮 1.5 秒——搜到了得能一眼看出落在哪 */
  const cmdFlash = (el) => {
    if (!el) return;
    el.scrollIntoView({ block: 'center', behavior: 'smooth' });
    el.classList.add('cmd-hit');
    setTimeout(() => el.classList.remove('cmd-hit'), 1500);
  };

  const paint = () => {
    const q = input.value.trim().toLowerCase();
    shown = entries().filter(
      (e) => e.label.toLowerCase().includes(q) || e.hint.toLowerCase().includes(q),
    );
    idx = 0;
    list.innerHTML = shown.length
      ? shown
          .map(
            (e, i) =>
              `<li class="cmd-item${i === 0 ? ' cmd-active' : ''}" data-key="${escapeHtml(e.key)}">` +
              `<span>${escapeHtml(e.label)}</span><span class="cmd-key">${escapeHtml(e.hint)}</span></li>`,
          )
          .join('')
      : '<li class="cmd-empty">没有匹配的页面</li>';
  };
  const move = (d) => {
    if (!shown.length) return;
    idx = (idx + d + shown.length) % shown.length;
    [...list.querySelectorAll('.cmd-item')].forEach((li, i) =>
      li.classList.toggle('cmd-active', i === idx),
    );
    list.querySelector('.cmd-active')?.scrollIntoView({ block: 'nearest' });
  };
  const close = () => { mask.hidden = true; };
  const open = () => { mask.hidden = false; input.value = ''; paint(); input.focus(); };
  const pick = (i) => {
    const e = shown[i];
    if (!e) return;
    close();
    e.run();
  };

  input.addEventListener('input', paint);
  input.addEventListener('keydown', (e) => {
    if (e.key === 'ArrowDown') { e.preventDefault(); move(1); }
    else if (e.key === 'ArrowUp') { e.preventDefault(); move(-1); }
    else if (e.key === 'Enter') { e.preventDefault(); pick(idx); }
    else if (e.key === 'Escape') { e.preventDefault(); close(); }
  });
  list.addEventListener('click', (e) => {
    const li = e.target.closest('.cmd-item');
    if (li) pick(shown.findIndex((x) => x.key === li.dataset.key));
  });
  mask.addEventListener('click', (e) => { if (e.target === mask) close(); });
  document.addEventListener('keydown', (e) => {
    if (!(e.ctrlKey || e.metaKey)) return;
    const k = e.key.toLowerCase();
    if (k === 'k') { e.preventDefault(); mask.hidden ? open() : close(); return; }
    if (k === 's') {
      const panel = $('#tab-config');
      if (!panel || !panel.classList.contains('active')) return;
      e.preventDefault();
      $('#cfgForm')?.requestSubmit();
    }
  });
}

/* ---- 宽表的列显隐（默认全显示，行内操作列永远保留） ---- */
function initColumnToggle() {
  const tables = $$('main table').filter((t) => {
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
        if (tr.dataset.groupHead) return;
        [...tr.children].forEach((cell, i) => {
          if (i < heads.length) cell.classList.toggle('col-hidden', hidden.has(i));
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
      if (i === heads.length - 1) cb.disabled = true;
      const txt = document.createElement('span');
      txt.textContent = (th.textContent || '').trim() || `第 ${i + 1} 列`;
      lab.append(cb, txt);
      pop.appendChild(lab);
    });
    btn.addEventListener('click', (e) => { e.stopPropagation(); pop.hidden = !pop.hidden; });
    pop.addEventListener('click', (e) => e.stopPropagation());
    pop.addEventListener('change', (e) => {
      const cb = e.target;
      if (!cb.dataset?.col) return;
      const i = Number(cb.dataset.col);
      if (i === heads.length - 1) { cb.checked = true; return; }
      if (cb.checked) hidden.delete(i); else hidden.add(i);
      apply();
    });
    head.querySelector('[data-col-all]')?.addEventListener('click', () => {
      hidden.clear();
      pop.querySelectorAll('input[data-col]').forEach((cb) => { cb.checked = true; });
      apply();
    });
    document.addEventListener('click', () => { if (!pop.hidden) pop.hidden = true; });
    // 动态重绘表格后重新套用；只观察 childList，改 class 不会自触发
    if (typeof MutationObserver !== 'undefined') {
      new MutationObserver(apply).observe(table, { childList: true, subtree: true });
    }
  });
}

/* ---- 底部状态条：只做新增展示，顶栏 7 个元素一个都不搬 ---- */
function initStatusStrip() {
  if ($('#statusStrip')) return;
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

function updateStatusStrip(s) {
  if (!s || !$('#statusStrip')) return;
  const put = (id, text) => { const el = $(id); if (el) el.textContent = text; };
  put('#ssVersion', `版本 ${s.version || '-'}`);
  put('#ssMem', `内存 ${s.memoryMB ?? '-'} MB`);
  put('#ssMsg', `收 ${s.counters?.recv ?? '-'} / 发 ${s.counters?.sent ?? '-'}`);
  put(
    '#ssConn',
    `状态 ${s.state === 'online' ? '在线' : s.state === 'starting' ? '连接中' : '离线'}`,
  );
}

(function initP1() {
  initStatusStrip();
  initConfigNav();
  initCommandPalette();
  initColumnToggle();
})();

/* ---------------- P2 · 真实数据进度条 / 加载态 / 表格工具 ---------------- */
/*
 * 仍然只增不减：新 DOM 全部动态生成，不写进 index.html；不删 id / 按钮 / 页面，
 * 不新增 CSS 变量，不动服务端。进度条一律用「本会话真实观测值」做基准，
 * 不假设官方 token 有效期或机器内存总量，避免画出编造的百分比。
 */

/* ---- 状态卡迷你条 + 连接心跳 ---- */
let credPeak = 0;
let memPeak = 0;
const statusTrail = [];

function paintMiniBar(valueEl, ratio, kind, note) {
  const card = valueEl?.closest('.card');
  if (!card) return;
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
  if (n) n.textContent = note;
}

function renderHeartbeat() {
  let box = $('#hbBox');
  if (!box) {
    const cards = $('#tab-overview > .cards');
    if (!cards) return;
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
  if (!trail) return;
  trail.replaceChildren();
  for (let i = 0; i < 24; i++) {
    const d = document.createElement('span');
    d.className = `hb ${statusTrail[i] || 'unknown'}`;
    trail.appendChild(d);
  }
}

function updateMeters(s) {
  if (!s) return;
  // 凭证：以本会话见过的最大剩余秒数为基准，不写死官方有效期
  const cred = Number(s.credentialExpiresIn) || 0;
  credPeak = Math.max(credPeak, cred);
  const credEl = $('#c-cred');
  if (credEl) {
    const r = credPeak ? cred / credPeak : 0;
    paintMiniBar(
      credEl,
      r,
      r < 0.15 ? 'danger' : r < 0.35 ? 'warn' : '',
      credPeak ? `相对本次会话峰值 ${Math.round(credPeak / 60)} 分` : '等待凭证数据',
    );
  }
  // 内存：同样以会话峰值为基准，不假设机器内存总量
  const mem = Number(s.memoryMB) || 0;
  memPeak = Math.max(memPeak, mem);
  const memEl = $('#c-mem');
  if (memEl) {
    paintMiniBar(
      memEl,
      memPeak ? mem / memPeak : 0,
      '',
      memPeak ? `本次会话峰值 ${memPeak} MB` : '等待内存数据',
    );
  }
  statusTrail.push(s.state === 'online' ? 'ok' : s.state === 'starting' ? 'unknown' : 'down');
  if (statusTrail.length > 24) statusTrail.shift();
  renderHeartbeat();
}

/* ---- 体检三态条：只观察现有 DOM，不包装原加载函数 ---- */
function initDoctorMeter() {
  const list = $('#doctorList');
  const hd = $('#doctorBox .box-hd');
  if (!list || !hd || $('#doctorMeter')) return;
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
      if (el) el.style.width = `${(v / n) * 100}%`;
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
function markLoading(el) {
  if (!el?.classList || el.classList.contains('loading')) return;
  const t = (el.textContent || '').trim();
  if (!/加载中|正在读取|读取中|检查中/.test(t)) return;
  el.classList.add('loading');
  const lines = document.createElement('div');
  lines.className = 'loading-lines';
  lines.innerHTML = '<i></i><i></i><i></i>';
  el.appendChild(lines);
}
function upgradeLoading(root) {
  if (!root) return;
  root.querySelectorAll?.('.empty').forEach(markLoading);
  if (root.classList?.contains('empty')) markLoading(root);
}
function initLoadingSkeleton() {
  upgradeLoading(document);
  if (typeof MutationObserver === 'undefined') return;
  new MutationObserver((muts) => {
    for (const m of muts) {
      for (const n of m.addedNodes) upgradeLoading(n);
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
function initScrollBottom() {
  const view = $('#logView');
  if (!view) return;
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
    if (e.target?.closest?.('[data-tab]')) setTimeout(sync, 60);
  });
  btn.addEventListener('click', () => { view.scrollTop = view.scrollHeight; sync(); });
  if (typeof MutationObserver !== 'undefined') {
    new MutationObserver(sync).observe(view, { childList: true });
  }
}

/* ---- 表格：分组折叠 / 行点选批量 / 表尾计数 / 导出所选 ---- */
function initTableTools() {
  const tables = $$('main table').filter(
    (t) => t.tBodies[0] && t.querySelectorAll('thead th').length >= 3,
  );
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
    const dataRows = () =>
      [...body.querySelectorAll('tr')].filter((tr) => !tr.dataset.groupHead);
    const realRows = () =>
      dataRows().filter(
        (tr) => !(tr.children.length === 1 && tr.querySelector('.empty')),
      );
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
        if (!groups.has(key)) groups.set(key, []);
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
      if (grouped) { clearGroups(); grouped = false; gBtn.classList.remove('on'); }
      else buildGroups();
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
      if (!selectable || e.target.closest('a,button,input')) return;
      const tr = e.target.closest('tr');
      if (!tr || tr.dataset.groupHead || !body.contains(tr)) return;
      if (selected.has(tr)) selected.delete(tr); else selected.add(tr);
      tr.classList.toggle('row-selected', selected.has(tr));
      paintCount();
    });
    exportBtn.addEventListener('click', () => {
      const rows = [...selected].filter((tr) => tr.isConnected && !tr.dataset.groupHead);
      if (!rows.length) return;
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
        if (suppress) return;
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

(function initP2() {
  initDoctorMeter();
  initLoadingSkeleton();
  initScrollBottom();
  initTableTools();
})();

/* ---------------- P1#8 · 插件卡片次要操作按需折叠 ---------------- */
/*
 * 盘点过 15 张表：只有「插件列表」行内是 4 个按钮（启用/重载/设置/卸载），
 * 其余表都是 1–2 个，收成菜单反而多一次点击。所以这里只处理插件卡片，
 * 而且**默认全部展开**：用户点「收起」才只留第一个按钮，再点恢复。
 * 按钮 DOM、class、data-act 与原有事件绑定一个都不动，只是切 hidden。
 */
function initPluginMore() {
  const list = $('#pluginList');
  if (!list) return;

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
      if (acts.length < 3) return;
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
      if (queued) return;
      queued = true;
      requestAnimationFrame(() => { queued = false; scan(); });
    }).observe(list, { childList: true, subtree: true });
  }
}

(function initP18() {
  initPluginMore();
})();

/* ---------------- 开放平台（开发者后台） ----------------
 *
 * 和「配置」页的区别要说在前面：那边改的是**本机运行时**（AppID / 密钥 / intents），
 * 这边改的是**开放平台后台里的机器人资料与回调**。两条链的凭据完全不同：
 * 本页用的是开发者票据（账号级），机器人 token 碰不到这些字段。
 */

let DEV_CURRENT = '';
/**
 * 本机这只鸟：`{ id, name, appid }`，由后端按 `?bot=` 算好递下来。
 *
 * 面板只改它。账号级票据 + 一个账号下好几只机器人，允许在页面里随便挑
 * 就等于「一点就把线上那只能改坏」，所以这里不是「默认选中」，是**唯一目标**。
 */
let DEV_BOUND = null;
/** 当前是否已登录开放平台（勾选逻辑要据此决定「写不写盘」） */
let DEV_LOGGED_IN = false;
/** 当前机器人的详情（`loadDevBot` 拿回来的那份），改配置时用来比对「有没有变」 */
let DEV_BOT = null;
/** 体验白名单：测试用户 + 白名单群（每次切换机器人重读） */
let DEV_SCOPE = { users: [], groups: [], limits: {} };
/** 选好但还没保存的头像（dataURL，已缩到 256px） */
let DEV_AVATAR_DATA = '';

/** 扫码进行中的三个状态：面板据此禁用按钮、开着轮询 */
const DEV_SCAN_ACTIVE = ['starting', 'waiting', 'verifying'];
let devScanTimer = null;
/** 上次处理过的自动续期时间戳：轮询里靠它只重载一次列表 */
let DEV_AUTO_AT = 0;

function devSay(text, kind = '') {
  const el = $('#devLoginMsg');
  if (!el) return;
  el.textContent = String(text ?? '');
  el.style.color = kind === 'error' ? 'var(--err)' : kind === 'ok' ? 'var(--ok)' : '';
}

function devScanSay(text, kind = '') {
  const el = $('#devScanMsg');
  if (!el) return;
  el.textContent = String(text ?? '');
  el.style.color = kind === 'error' ? 'var(--err)' : kind === 'ok' ? 'var(--ok)' : '';
}

/**
 * 配置区的提示位。
 *
 * 不能复用 `devLoginMsg`——它在「备选：手动粘贴」折叠区里，用户保存配置时
 * 那段多半是收起来的，消息写进去等于没提示。
 */
function devEditSay(text, kind = '') {
  const el = $('#devEditMsg');
  if (!el) return;
  el.textContent = String(text ?? '');
  el.style.color = kind === 'error' ? 'var(--err)' : kind === 'ok' ? 'var(--ok)' : '';
}

/** 头像那一行的提示位（上传进度 / 失败原因都写这里，别混进 devEditMsg） */
function devAvatarSay(text, kind = '') {
  const el = $('#devAvatarMsg');
  if (!el) return;
  el.textContent = String(text ?? '');
  el.style.color = kind === 'error' ? 'var(--err)' : kind === 'ok' ? 'var(--ok)' : '';
}

/**
 * 把选中的图片裁成正方形并缩到 `size`，输出 **PNG**。
 *
 * 为什么是正方形：官方「修改机器人资料」里选了图之后要裁剪成正方形，
 * 我们提前裁好，省得平台上被居中切掉半个脑袋。
 * 为什么是 PNG：官方原话「建议使用 png 格式图片，以保持最佳效果」；
 * 而且 PNG 有 alpha，不会像 JPEG 那样把透明底压成黑边。
 * 为什么是 512：弹窗建议 144×144、创建页要求 240×240 以上，取 512
 * 既够清晰又远小于 2 MB 的上限。
 */
function devShrinkImage(dataUrl, size = 512) {
  return new Promise((resolve, reject) => {
    const im = new Image();
    im.onload = () => {
      try {
        const side = Math.min(im.width || 0, im.height || 0);
        if (!side) throw new Error('读不到图片尺寸');
        // 居中裁一块正方形，再缩到目标尺寸
        const sx = Math.round((im.width - side) / 2);
        const sy = Math.round((im.height - side) / 2);
        const canvas = document.createElement('canvas');
        canvas.width = size;
        canvas.height = size;
        const ctx = canvas.getContext('2d');
        ctx.fillStyle = '#fff';
        ctx.fillRect(0, 0, size, size);
        ctx.drawImage(im, sx, sy, side, side, 0, 0, size, size);
        resolve(canvas.toDataURL('image/png'));
      } catch (e) {
        reject(e);
      }
    };
    im.onerror = () => reject(new Error('这张图浏览器解不开'));
    im.src = dataUrl;
  });
}

/**
 * 扫码进度渲染。
 *
 * 状态机在后端（`src/dev/browser.js`），前端只照着 `scan.state` 画，
 * 不自己推——否则两边的判断迟早对不上（比如后端超时了前端还在转圈）。
 */
function devPaintScan(scan) {
  const btn = $('#devScanBtn');
  const cancelBtn = $('#devScanCancelBtn');
  if (!btn) return;

  const active = DEV_SCAN_ACTIVE.includes(scan?.state);
  btn.disabled = active;
  if (cancelBtn) cancelBtn.hidden = !active;

  if (scan?.state === 'starting') {
    btn.textContent = '正在打开浏览器…';
    devScanSay(scan.message || '正在启动浏览器…');
    return;
  }
  if (active) {
    btn.textContent = '等待扫码…';
    devScanSay(scan.message || '等待扫码…');
    return;
  }

  btn.textContent = scan?.state === 'ok' && scan?.alive ? '重新扫码' : '扫码登录';
  if (scan?.state === 'ok') devScanSay(scan.message || '登录成功', 'ok');
  else if (scan?.state === 'expired') devScanSay(scan.message || '等待超时，请重新发起扫码', 'error');
  else if (scan?.state === 'error') devScanSay(scan.message || '扫码启动失败', 'error');
  else if (scan?.state === 'canceled') devScanSay(scan.message || '已取消', 'error');
  // idle：保留 HTML 里的默认说明，不要用空字符串盖掉
}

/**
 * 「记住登录」两个勾（扫码区、备选区）永远同进退。
 *
 * 勾选状态以**用户的选择**为准（存在 localStorage），不再拿「本机有没有
 * dev-session.json」当唯一真相——那会把两件事混成一件：磁盘上有没有票，和
 * 用户想不想记住。踩过的坑：取消勾选后票据文件被删掉，前端一看 `loggedIn`
 * 是 false 就按「未登录默认勾上」把它画回勾选，用户刚取消的选择当场被覆盖，
 * 提示却还写着「已取消」。
 *
 * `remembered` 只在**没有存过偏好**时用来做初值（比如换了个浏览器）。
 */
const DEV_REMEMBER_KEY = 'roost.devRemember';

function devRememberPref() {
  try {
    const v = localStorage.getItem(DEV_REMEMBER_KEY);
    return v === null ? null : v === '1';
  } catch {
    return null; // 隐私模式下 localStorage 会抛，按「没存过」处理
  }
}

function devSetRememberPref(on) {
  try {
    localStorage.setItem(DEV_REMEMBER_KEY, on ? '1' : '0');
  } catch { /* 存不了就只在这次页面里有效，不影响功能 */ }
}

function devPaintRemember(on) {
  for (const sel of ['#devScanRemember', '#devRemember']) {
    const box = $(sel);
    if (box) box.checked = Boolean(on);
  }
}

/** 「记住登录」那一行的提示位 */
function devRememberSay(text, kind = '') {
  const el = $('#devRememberMsg');
  if (!el) return;
  el.textContent = String(text ?? '');
  el.style.color = kind === 'error' ? 'var(--err)' : kind === 'ok' ? 'var(--ok)' : '';
}

/**
 * 自动续期的状态行。
 *
 * 这条存在的唯一理由：续期会**真的弹一个浏览器窗口**。不说清楚，
 * 用户看到窗口自己冒出来只会以为出问题了。
 *
 * `loggedIn` 一起传进来：**没登录过就不谈换票**。续期的前提是「本机留着
 * 长期登录态」，前提不成立时它本来就不该跑，面板也不该在上面写换票的事。
 *
 * `updatedAt` 是当前票据的到手时间：**比失败还新的票 = 那条失败已经翻篇了**。
 * 后端在你登录成功时也会清掉这条记录，这里再兜一刀是为了老版本后端 / 老页面
 * 混跑时不把一句过期的结论一直挂在「已登录」下面。
 */
/**
 * 自动换票的浏览器模式回显。
 *
 * 后端给的是生效模式（环境变量可能覆盖面板设置），这里如实显示：
 * 被覆盖时把下拉框锁住并说明，免得用户改了半天发现「没生效」还以为坏了。
 */
function devPaintBrowserMode(a) {
  const sel = $('#devBrowserMode');
  const msg = $('#devBrowserModeMsg');
  if (!sel || !a) return;
  const mode = ['headless', 'window', 'off'].includes(a.mode) ? a.mode : 'headless';
  sel.value = mode;
  if (a.envOverride) {
    sel.disabled = true;
    if (msg) {
      msg.textContent = `环境变量已指定为「${mode === 'off' ? '完全关闭' : mode === 'window' ? '有头窗口' : '后台无窗'}」，面板设置暂不生效（去掉环境变量后自动恢复）。`;
      msg.style.color = 'var(--warn, #b58900)';
    }
  }
  else {
    sel.disabled = false;
    if (msg) {
      msg.textContent = mode === 'off'
        ? '已关闭：票据过期时不会启动浏览器，面板会如实提示要手动重登。手动扫码不受影响。'
        : mode === 'window'
          ? '有头模式：换票时会弹出可见窗口，适合排障（正常用建议后台无窗）。'
          : '后台模式：票据过期时无窗换票，拿到就关，不打扰桌面。';
      msg.style.color = '';
    }
  }
}

function devPaintAuto(a, loggedIn = true, updatedAt = 0) {
  const el = $('#devAutoMsg');
  if (!el) return;
  /** 「什么事都没发生」时的那句话，下面好几个分支要回到它；按浏览器模式换文案 */
  const idleText = a?.mode === 'window'
    ? '票据过期时会弹出可见浏览器窗口换新票（有头模式，排障用），拿到就关。'
    : '票据过期时会在后台自动换新票（无头浏览器，不弹窗），拿到后自动关闭。';
  el.style.color = '';
  if (a?.enabled === false) {
    el.textContent = '自动换票已关闭：票据过期后不会启动浏览器，需要手动扫码或粘 Cookie。';
    return;
  }
  const last = a?.last;
  if (!loggedIn) {
    el.textContent = '还没登录：登录成功之后才会自动续期，现在不用管换票。';
    return;
  }
  if (last?.reason === 'running') {
    el.textContent = '票据过期了，正在后台换新票（不弹窗，拿到就关）…';
    return;
  }
  /**
   * 「让路」不是「失败」：人正在扫码，续期这一轮本来就不该插手（两边抢同一个
   * profile，窗口会互相关掉）。以前这里按失败画成红字 + 「5 分钟内不会再尝试」，
   * 于是刚点完扫码就看到「自动换票没成功」——纯粹自己吓自己。
   *
   * 扫码收尾后这条就过期了（人已经登上了），直接回到默认说明，不留旧结论。
   * `no-login`（本机没有 profile，换不了票）要留着说，那是需要人动手的。
   */
  if (last?.skipped) {
    if (last.reason === 'scan-busy' && a?.scanBusy === false) {
      el.textContent = idleText;
      return;
    }
    const t0 = new Date(last.at).toLocaleTimeString('zh-CN');
    el.textContent = `${t0} ${last.message || '正在扫码登录，自动换票先让路（扫完就有新票）'}。`;
    return;
  }
  /**
   * 换票成功但平台还没放开——这条必须写清楚「不用重新扫码」。
   * 否则用户看到「平台还在忙」还是会去点扫码，一扫又把窗口和限频拖回来。
   */
  if (a?.warmupPending) {
    el.textContent = '票据已换新（不用重新扫码），等平台放开后自动补一次，大约 65 秒。';
    return;
  }
  if (a?.warmup?.ok === true && a?.warmup?.at) {
    const t2 = new Date(a.warmup.at).toLocaleTimeString('zh-CN');
    el.textContent = `${t2} 平台已放开，补拉成功${a.warmup.botCount == null ? '' : `（${a.warmup.botCount} 只机器人）`}。`;
    return;
  }
  if (!last?.at) {
    el.textContent = idleText;
    return;
  }
  /**
   * 失败结论过期了：**手里这张票比那次失败还新**。
   *
   * 典型场面：扫码过程中自动换票被钩起来、跑满 25 秒只拿到半份票，留一条红字；
   * 几秒后人真的扫上了，票也换了一份，面板上却还挂着「自动换票没成功……3 分钟内
   * 不会再尝试」。人看到的是「已登录」和「登录失败」同时存在，只能反复点扫码。
   * 票已经换了，这条结论就不成立了，回到默认说明。
   */
  if (!last.ok && updatedAt && Number(last.at) < Number(updatedAt)) {
    el.textContent = idleText;
    return;
  }
  const t = new Date(last.at).toLocaleTimeString('zh-CN');
  if (last.ok) {
    el.textContent = `${t} 票据过期，已自动换新${last.message ? `（${last.message}）` : ''}。`;
  } else {
    el.style.color = 'var(--err)';
    const cool = Number(a?.retryInMs) > 0 ? `（${Math.ceil(a.retryInMs / 60_000)} 分钟内不会再自动尝试）` : '';
    el.textContent = `${t} 自动换票没成功：${last.message || last.reason}。点「扫码登录」手动补一次${cool}。`;
  }
}

function devPaintStatus(st) {
  const el = $('#devLoginState');
  if (!el) return;
  devPaintScan(st?.scan);
  devPaintBrowserMode(st?.autoRelogin);
  devPaintAuto(st?.autoRelogin, Boolean(st?.loggedIn), Number(st?.updatedAt) || 0);
  /**
   * 勾选状态：**用户选过就按用户的**（localStorage），没选过才看磁盘。
   *
   * 这里绝不能按登录态去覆盖：取消勾选后 `loggedIn` 可能同时变 false（比如
   * 用户先退出登录再取消），覆盖回去就会「点了取消还是勾着」。
   */
  DEV_LOGGED_IN = Boolean(st?.loggedIn);
  const pref = devRememberPref();
  if (pref !== null) {
    devPaintRemember(pref);
  } else if (st?.loggedIn && typeof st?.remembered === 'boolean') {
    devPaintRemember(st.remembered);
  } else {
    // 第一次来、又没登录：默认勾上（这是「默认记住登录」的落点）
    devPaintRemember(true);
  }

  if (!st?.loggedIn) {
    el.textContent = '未登录：点「扫码登录」，或展开下面的备选区手动粘贴。';
    $('#devBotsBox').hidden = true;
    $('#devEditBox').hidden = true;
    return;
  }
  const when = st.updatedAt ? new Date(st.updatedAt).toLocaleString('zh-CN') : '未知';
  /**
   * 通道状态露出来是为了排查：默认请求走框架自己发，只有显式开了
   * `ROOST_DEV_PAGE_TRANSPORT=1` 才借扫码窗口的页面上下文。
   */
  const channel = st.scan?.alive ? ' · 扫码窗口已开（可直接看机器人页）' : ' · 扫码窗口已关，接口不受影响';
  /**
   * 限频冷却得说出来。平台回 `10000` 之后我们主动停手 60 秒，
   * 面板上如果只写「已登录」，用户点任何按钮都失败却不知道为什么。
   */
  const cool = Number(st.cooldownMs) > 0 ? ` · 平台限频，约 ${Math.ceil(st.cooldownMs / 1000)} 秒后自动恢复` : '';
  el.textContent = `已登录 · 票据更新于 ${when}${st.remembered ? ' · 已记住' : ' · 仅本次进程'}${channel}${cool}`;
}

function devStopScanWatch() {
  if (devScanTimer) {
    clearTimeout(devScanTimer);
    devScanTimer = null;
  }
}

/**
 * 轮询扫码状态。
 *
 * 用 setTimeout 串行而不是 setInterval：每次请求回来再排下一次，
 * 后端慢的时候不会堆一堆并发请求上去。
 */
async function devScanWatch() {
  devStopScanWatch();
  let st;
  try {
    st = await api('/api/dev/login/scan');
  } catch (e) {
    devScanSay('查询扫码状态失败：' + errText(e), 'error');
    return;
  }
  devPaintStatus(st);

  /**
   * 自动续期成功了就把列表重读一遍：换票意味着可能换了账号，
   * 不刷新的话面板还挂着上一个人的机器人。
   */
  const autoAt = Number(st?.autoRelogin?.last?.at) || 0;
  if (autoAt > DEV_AUTO_AT && st?.autoRelogin?.last?.ok) {
    DEV_AUTO_AT = autoAt;
    await loadDevBots();
    return;
  }

  if (DEV_SCAN_ACTIVE.includes(st?.scan?.state)) {
    devScanTimer = setTimeout(devScanWatch, 1200);
    return;
  }
  if (st?.scan?.state === 'ok') await loadDevBots();
}

async function loadDev() {
  let st;
  try {
    st = await api('/api/dev/status');
  } catch (e) {
    devScanSay('读取登录状态失败：' + errText(e), 'error');
    return;
  }
  // 没登录也要先把「本机是哪只鸟」画出来：扫码前用户得先确认改的是谁
  if (st?.bound) {
    DEV_BOUND = st.bound;
    paintDevBound();
  }
  devPaintStatus(st);
  /**
   * 老状态自愈：**用户明确取消过「记住」，但机器上还留着票据 / 扫码 profile**。
   *
   * 以前取消只删票据文件，扫码用的浏览器 profile 还在，于是后台续期照样能自动
   * 登录——用户看到「我明明没让它记住，怎么每次打开还在登录」。后端已经改成
   * 取消时连 profile 一起清，但**修复之前**取消过的人不会自己变干净，所以这里
   * 按用户的选择补一刀（幂等，且只在偏好明确为 false 时做）。
   */
  if (devRememberPref() === false && (st?.remembered === true || st?.profile === true)) {
    try {
      const out = await api('/api/dev/remember', {
        method: 'POST',
        body: JSON.stringify({ remember: false }),
      });
      if (typeof out?.remembered === 'boolean') devPaintRemember(out.remembered);
      devPaintStatus(out);
      /**
       * 后端顺带作废了那张已过期的票（`droppedExpired`）时要把话说全：
       * 用户以为只是「不保存」，实际内存里那份也用不了了，得重新扫码。
       */
      devScanSay(
        out?.droppedExpired
          ? '已按你的选择清掉本机登录记录，那张已过期的票也一并作废（后台不会再自动登录）'
          : '已按你的选择清掉本机登录记录（后台不会再自动登录）',
        'ok',
      );
      /** 用清理后的真实状态继续往下走，否则后面还会拿着旧状态去拉机器人列表（bound 保留） */
      st = { ...st, ...out };
    } catch {
      /* 后台清理失败不影响当前会话 */
    }
  }
  // 回显手填的浏览器路径，用户不用记得自己上次填了什么
  const bp = $('#devBrowserPath');
  if (bp && document.activeElement !== bp) bp.value = String(st?.browserPath || '');
  if (DEV_SCAN_ACTIVE.includes(st?.scan?.state)) devScanWatch();
  if (!st?.loggedIn) return;
  await loadDevBots();
}

/** 「当前机器人」这一块的提示位（登错号、账号里没这只，都写这里） */
function devBoundSay(text, kind = '') {
  const el = $('#devBoundMsg');
  if (!el) return;
  el.textContent = String(text ?? '');
  el.style.color = kind === 'error' ? 'var(--err)' : kind === 'ok' ? 'var(--ok)' : '';
}

/** 把「本机这只鸟」画出来：扫码前就要能看到改的是谁，不能等登录完才显示 */
function paintDevBound() {
  const name = DEV_BOUND?.name || '';
  const appid = DEV_BOUND?.appid || '';
  const inline = $('#devBoundInline');
  if (inline) inline.textContent = appid ? `${name}，AppID ${appid}` : `${name || '当前机器人'}（还没填 AppID）`;
  const n = $('#devBoundName');
  if (n) n.textContent = name || '没找到当前机器人';
  const a = $('#devBoundAppid');
  if (a) a.textContent = appid ? `AppID ${appid} · 这个页面只会改它` : '本机配置里没有 AppID';
}

/**
 * 「能不能干活」的全部判断都交给后端 `/api/dev/session?verify=1`。
 *
 * 以前是「列表 + 本地选中」两段各判一半，出现过的坑是：账号里一只都没有，
 * 面板依旧显示「已登录」并让用户去改——点下去才 11001。现在六个状态由后端
 * 给（`ready` / `account-empty` / `bot-missing` / `no-appid` / `busy` /
 * `expired`），前端只负责照着渲染，不在两处各推一遍。
 */
/**
 * 「等平台放开」时的一次性自动刷新。
 *
 * 只排一次，不做轮询：这时候平台本来就不接受请求，轮询除了加深限频没好处。
 * 真按后端给的 `retryAfterMs` 醒过来一次就够。
 */
let devWakeTimer = null;
/** 自动唤醒已经试过几次：防止「一直没放开」时每 66 秒无限重来 */
let devWakeCount = 0;
function scheduleDevWake(ms) {
  if (devWakeTimer) clearTimeout(devWakeTimer);
  devWakeTimer = setTimeout(() => {
    devWakeTimer = null;
    loadDevBots();
  }, Math.max(1000, Number(ms) || 66_000));
}

/**
 * 账号下多只机器人时，给一个「改哪一只」的下拉。
 *
 * 只有一只（或者平台没回清单）就整行隐藏——多一个只有单个选项的下拉，
 * 只会让人以为还有别的地方可选。
 */
function paintDevBotPick(st) {
  const row = $('#devBotPickRow');
  const sel = $('#devBotPick');
  const list = Array.isArray(st?.bots) ? st.bots.filter((b) => b?.appid) : [];
  if (!row || !sel) return;
  if (list.length < 2) { row.hidden = true; return; }
  row.hidden = false;
  sel.innerHTML = list
    .map((b) => `<option value="${escapeHtml(b.appid)}">${escapeHtml(b.name || '未命名')}（${escapeHtml(b.appid)}）</option>`)
    .join('');
  sel.value = DEV_CURRENT || list[0].appid;
}

$('#devBotPick')?.addEventListener('change', async (e) => {
  const appid = String(e.target.value || '');
  if (!appid || appid === DEV_CURRENT) return;
  /**
   * 只切「面板在看哪一只」，不动本机配置里绑的那只。
   * 后面所有操作（改配置、改沙箱名单）都读 `DEV_CURRENT`，所以切完直接重拉一遍即可。
   */
  DEV_CURRENT = appid;
  await loadDevBot(appid);
  await loadDevScope(appid);
});

async function loadDevBots() {
  let st;
  try {
    st = await api('/api/dev/session?verify=1');
  } catch (e) {
    devEditSay('检查登录状态失败：' + errText(e), 'error');
    return;
  }
  DEV_BOUND = st?.bound || DEV_BOUND;
  paintDevBound();
  $('#devBotsBox').hidden = false;
  $('#devBotCount').textContent = st?.botCount == null ? '' : `账号下共 ${st.botCount} 只`;
  paintDevBotPick(st);

  if (st?.state === 'ready') {
    if (devWakeTimer) { clearTimeout(devWakeTimer); devWakeTimer = null; }
    devWakeCount = 0;
    devBoundSay(st.message || '可以改。', 'ok');
    DEV_CURRENT = String(st.bot?.appid || DEV_BOUND?.appid || '');
    await loadDevBot(DEV_CURRENT);
    return;
  }

  /**
   * 「票已经换好、平台还没放开」——**不是失败**，是等一会。
   *
   * 换票成功之后不再连打（连打只会把平台恢复时间往后推），后端已经排了一次
   * 65 秒后的补拉。这里只做两件事：把话说清楚（不用重新扫码），并照着同一个
   * 时间自己醒来刷新一次。
   */
  if (st?.state === 'renewed-wait') {
    $('#devEditBox').hidden = true;
    $('#devScopeBox').hidden = true;
    DEV_SCOPE = { users: [], groups: [], limits: {} };
    DEV_BOT = null;
    const wait = Math.ceil(Number(st?.retryAfterMs || 65_000) / 1000);
    /**
     * 自动刷新最多 3 次。平台真长时间不放开的（极少见）如果一直排下去，就变成
     * 每 66 秒打一次接口的循环，反而更难恢复。到次数就把动作交给用户。
     */
    if (devWakeCount >= 3) {
      devBoundSay('票据已换新，但平台一直没放开。过一会再来看，或点「扫码登录」重新登一次。', 'error');
      devEditSay('');
      return;
    }
    devWakeCount += 1;
    devBoundSay(`票据已换新（不用重新扫码），平台还没放开；约 ${wait} 秒后自动刷新（第 ${devWakeCount} 次）。`, '');
    devEditSay('');
    scheduleDevWake(wait * 1000 + 1500);
    return;
  }

  /**
   * 每种「不能改」都写清为什么 + 下一步。`hint` 是后端码表给的，
   * 前端不重复维护一份文案（改口径只改一处）。
   */
  $('#devEditBox').hidden = true;
  // 白名单同样收起来：账号里没这只鸟的时候，列出名单只会让人以为「能改」
  $('#devScopeBox').hidden = true;
  DEV_SCOPE = { users: [], groups: [], limits: {} };
  DEV_BOT = null;
  const tail = st?.hint ? ` ${st.hint}` : '';
  const text = `${st?.message || '现在不能改'}。${tail}`;
  devBoundSay(text, 'error');
  devEditSay('');
}

async function loadDevBot(appid) {
  if (!appid) return;
  let bot;
  try {
    ({ bot } = await api('/api/dev/bot?appid=' + encodeURIComponent(appid)));
  } catch (e) {
    devEditSay('读机器人配置失败：' + errText(e), 'error');
    return;
  }
  DEV_BOT = bot;
  $('#devEditBox').hidden = false;
  $('#devEditHint').textContent = `appid ${bot.appid}`;
  /**
   * 顺手把扫码窗口切到这个机器人的设置页。
   *
   * 管理端是「列表 → 点进详情」两层，只停在列表上时用户还得自己找一遍；
   * 面板选了谁，窗口就跟到谁，两边不至于看串。失败无所谓——窗口不在
   * （例如走的是粘贴 Cookie）就只是个 `opened:false`。
   */
  api('/api/dev/focus', { method: 'POST', body: JSON.stringify({ appid: bot.appid }) }).catch(() => {});
  $('#devName').value = bot.base?.name ?? '';
  $('#devDesc').value = bot.base?.desc ?? '';
  $('#devWebhook').value = bot.connect?.webhookUrl ?? '';
  $('#devIps').value = (bot.ipWhitelist ?? []).join('\n');

  /**
   * 头像：预览当前那张，并把「待选的」清掉。
   *
   * 清 `DEV_AVATAR_DATA` 很重要——不清的话，用户换完头像再点一次「保存头像」，
   * 会拿上一张已经用过的图再传一次，白耗一次平台的修改次数。
   */
  DEV_AVATAR_DATA = '';
  const avSrc = $('#devAvatarSrc');
  if (avSrc) avSrc.value = '';
  const avImg = $('#devAvatarImg');
  const avSrcRaw = String(bot.base?.avatar || '').trim();
  /**
   * 只有真·图片地址才塞进 `src`。
   *
   * 平台回的 `bot_avatar` 绝大多数时候是图床 URL，但也见过只给一个
   * `avatar_id` 的情况——那种塞进 `src` 只会得到 `http://host/<id>` 这种
   * 必然 404 的地址，界面留一个裂图标，比明说「预览不了」更糟。
   */
  const viewable = /^(https?:|data:|blob:)/i.test(avSrcRaw);
  if (avImg) {
    if (viewable) {
      avImg.src = avSrcRaw;
      avImg.dataset.empty = '0';
      avImg.title = avSrcRaw;
    } else {
      avImg.removeAttribute('src');
      avImg.dataset.empty = '1';
      avImg.title = avSrcRaw ? `avatar_id ${avSrcRaw}` : '平台侧还没有头像';
    }
  }
  if (!avSrcRaw) devAvatarSay('平台侧还没有头像');
  else if (!viewable) devAvatarSay(`平台只回了 avatar_id（${avSrcRaw}），不是图片地址，这里预览不了；换过一张图就会显示`, '');
  else devAvatarSay('');
  $('#devBotMeta').textContent = [
    bot.developer?.adminName ? `管理员 ${bot.developer.adminName}` : '',
    bot.connect?.mode === 3 ? '当前 WebSocket' : bot.connect?.mode ? '当前 Webhook' : '',
    bot.base?.modifyRemain != null ? `资料可改 ${bot.base.modifyRemain} 次` : '',
  ].filter(Boolean).join(' · ');
  devEditSay('');
  // 白名单和资料是两个接口，串行拉：这一只的资料先画出来，名单晚一点不影响
  await loadDevScope(bot.appid);
}

function devScopeSay(text, kind = '') {
  const el = $('#devScopeMsg');
  if (!el) return;
  el.textContent = String(text ?? '');
  el.style.color = kind === 'error' ? 'var(--err)' : kind === 'ok' ? 'var(--ok)' : '';
}

/**
 * 白名单两块的渲染。
 *
 * 「不在群内」单独标出来，是因为它不是失败：官方允许先把群号加进白名单，
 * 机器人再被拉进群。不标的话用户会以为加错了，反复删了再加。
 */
function devPaintScope() {
  const box = $('#devScopeBox');
  if (!box) return;

  const users = Array.isArray(DEV_SCOPE.users) ? DEV_SCOPE.users : [];
  const groups = Array.isArray(DEV_SCOPE.groups) ? DEV_SCOPE.groups : [];
  const maxGroups = Number(DEV_SCOPE.limits?.groups) || 20;

  const uList = $('#devUserList');
  if (uList) {
    uList.innerHTML = users.length
      ? users.map((u) => `
        <div class="dev-scope-item">
          <div class="dev-scope-item-main">
            <span class="dev-scope-item-name">${escapeHtml(u.name || '（平台没给昵称）')}</span>
            <span class="dev-scope-item-id">${escapeHtml(u.uin)}</span>
          </div>
          <button type="button" class="btn small" data-scope-remove="users" data-id="${escapeHtml(u.uin)}">移除</button>
        </div>`).join('')
      : '<div class="dev-scope-empty">还没有测试用户。发布前只有名单里的人能私聊调试。</div>';
  }

  const gList = $('#devGroupList');
  if (gList) {
    gList.innerHTML = groups.length
      ? groups.map((g) => `
        <div class="dev-scope-item">
          <div class="dev-scope-item-main">
            <span class="dev-scope-item-name" title="${escapeHtml(g.name || g.groupId)}">${escapeHtml(g.name || '未知群名')}</span>
            <span class="dev-scope-item-id">${escapeHtml(g.groupId)}</span>
            ${g.inGroup === false ? '<span class="dev-scope-item-warn">机器人不在这个群</span>' : ''}
          </div>
          <button type="button" class="btn small" data-scope-remove="groups" data-id="${escapeHtml(g.groupId)}">移除</button>
        </div>`).join('')
      : '<div class="dev-scope-empty">还没有白名单群。</div>';
  }

  $('#devUserCount').textContent = `${users.length} 个`;
  $('#devGroupCount').textContent = `${groups.length} / ${maxGroups}`;
  $('#devScopeHint').textContent = `appid ${DEV_SCOPE.appid || DEV_CURRENT || ''}`;
}

async function loadDevScope(appid) {
  const id = String(appid || '').trim();
  if (!id) return;
  const box = $('#devScopeBox');
  try {
    const out = await api('/api/dev/scope?appid=' + encodeURIComponent(id));
    DEV_SCOPE = { users: out.users || [], groups: out.groups || [], limits: out.limits || {}, appid: out.appid || id };
    if (box) box.hidden = false;
    devScopeSay('');
    devPaintScope();
  } catch (e) {
    // 读不到名单不影响改资料，所以不隐藏整页，只在这里说清楚
    DEV_SCOPE = { users: [], groups: [], limits: {}, appid: id };
    if (box) box.hidden = false;
    devPaintScope();
    devScopeSay('读白名单失败：' + errText(e), 'error');
  }
}

/**
 * 加 / 删一条。
 *
 * 不弹二次确认：删的是「名单里一个人/一个群」，不是删机器人。平台那边
 * 加回来也只是填一次号码，代价远小于每次都被 confirm 打断。
 */
async function devScopeChange(kind, action, ids, label) {
  if (!DEV_CURRENT) return;
  const who = DEV_BOT?.base?.name || DEV_CURRENT;
  devScopeSay(action === 1 ? `正在添加${label}…` : `正在移除${label} ${ids.join('、')}…`);
  try {
    await api('/api/dev/scope', {
      method: 'POST',
      body: JSON.stringify({ appid: DEV_CURRENT, kind, action, ids }),
    });
    // 回读平台侧真实状态，不用本地数组「猜」成功
    await loadDevScope(DEV_CURRENT);
    devScopeSay(`${action === 1 ? '已添加' : '已移除'}：${ids.join('、')}（${who}）`, 'ok');
    return true;
  } catch (e) {
    devScopeSay(`${action === 1 ? '添加' : '移除'}失败：` + errText(e), 'error');
    return false;
  }
}

async function devSave(patch, what) {
  if (!DEV_CURRENT) return;
  // 报「改哪只」时带上名字：账号下好几只时，只说 appid 用户对不上号
  const who = DEV_BOT?.base?.name || DEV_CURRENT;
  if (!window.confirm(`确认修改「${who}」（AppID ${DEV_CURRENT}）的${what}？`)) return;
  try {
    const out = await api('/api/dev/bot', {
      method: 'POST',
      body: JSON.stringify({ appid: DEV_CURRENT, patch }),
    });
    // 先回读再报成功：loadDevBot 会清空提示位，顺序反了用户就看不到「已保存」
    await loadDevBot(DEV_CURRENT);
    devEditSay(`已保存：${(out.parts || []).join(' / ')}`, 'ok');
  } catch (e) {
    devEditSay('保存失败：' + errText(e), 'error');
  }
}

(function initDev() {
  /* ---------------- 记住登录（勾/取消立刻生效） ----------------
   *
   * 以前这个勾只在「点扫码登录 / 点导入」那一刻被读一次，已经登录的情况下
   * 勾它什么都不会发生，刷新页面又空回去——用户看到的现象就是「少了个保存
   * 按钮」。现在它自己就是个开关：勾上 = 把内存里的票据写盘，取消 = 删盘
   * （登录态仍在，只是重启要重登），两边都不需要重新登录。
   */
  const devSetRemember = async (on) => {
    const want = Boolean(on);

    /**
     * 没登录时这里没有任何票可以写盘或删——以前照样发请求，必然回
     * `401 NOT_LOGGED_IN`，然后把勾弹回去，用户观感是「勾不动」。
     * 现在只记下意图：下次登录时按它决定要不要保存。
     */
    if (!DEV_LOGGED_IN) {
      devSetRememberPref(want);
      devPaintRemember(want);
      devRememberSay(
        want ? '已记住：下次登录会保存票据，重启不用重扫' : '已取消：下次登录不保存，重启要重新扫码',
        'ok',
      );
      return;
    }

    devRememberSay(want ? '正在写入本机…' : '正在删除本机票据…');
    try {
      const out = await api('/api/dev/remember', {
        method: 'POST',
        body: JSON.stringify({ remember: want }),
      });
      /**
       * 以**后端实际结果**为准记住这次选择：勾上但写盘失败时，不能显示成
       * 「已记住」。同时把偏好落下来，刷新/退出登录都不会把它冲掉。
       */
      const actual = typeof out?.remembered === 'boolean' ? out.remembered : want;
      devSetRememberPref(actual);
      devPaintRemember(actual);
      devPaintStatus(out);
      /**
       * `droppedExpired`：这张票本来就已被平台判过期，后端在取消「记住」时
       * 一并作废了。必须说出来——否则用户会以为「我只是取消保存」，
       * 下次要改机器人时才发现得重新扫码。
       */
      devRememberSay(
        out?.droppedExpired
          ? '已取消：本机票据已删，那张已被判过期的票也一并作废——需要时重新扫码登录'
          : out?.remembered
            ? '已记住：重启框架不用重扫（票据存在 data/dev-session.json，权限 0600）'
            : '已取消：票据只在这次进程里有效，重启要重新扫码',
        'ok',
      );
    } catch (e) {
      // 失败要把勾弹回去，不能让界面显示一个没生效的状态
      devSetRememberPref(!want);
      devPaintRemember(!want);
      devRememberSay('改不了：' + errText(e), 'error');
    }
  };

  $('#devScanRemember')?.addEventListener('change', (e) => devSetRemember(e.target.checked));
  /** 自动换票浏览器模式：只改后台换票，不影响手动扫码 */
  $('#devBrowserMode')?.addEventListener('change', async (e) => {
    const mode = e.target?.value;
    try {
      const out = await api('/api/dev/browser-mode', {
        method: 'POST',
        body: JSON.stringify({ mode }),
      });
      devPaintBrowserMode(out?.autoRelogin);
      devPaintAuto(out?.autoRelogin, DEV_LOGGED_IN, 0);
      devScanSay(
        mode === 'off'
          ? '已关闭自动换票：票据过期后不会再启动浏览器，需要手动重登'
          : mode === 'window'
            ? '已改成有头模式：换票时会弹出可见窗口'
            : '已改成后台模式：换票不弹窗',
        'ok',
      );
    } catch (err) {
      /** 失败把选择弹回去，别显示一个没生效的模式 */
      api('/api/dev/status').then((st) => devPaintBrowserMode(st?.autoRelogin)).catch(() => { });
      devScanSay('改不了浏览器模式：' + errText(err), 'error');
    }
  });
  $('#devRemember')?.addEventListener('change', (e) => devSetRemember(e.target.checked));

  /* ---------------- 扫码（主路径） ---------------- */

  $('#devScanBtn')?.addEventListener('click', async () => {
    const btn = $('#devScanBtn');
    devStopScanWatch();
    if (btn) {
      btn.disabled = true;
      btn.textContent = '正在打开浏览器…';
    }
    devScanSay('正在启动浏览器…');
    try {
      /**
       * 这个请求会**同步等到窗口就绪**才返回（通常 1–3 秒），
       * 所以按钮在期间保持禁用，避免用户连点开出多个窗口。
       */
      const st = await api('/api/dev/login/scan', {
        method: 'POST',
        body: JSON.stringify({ remember: Boolean($('#devScanRemember')?.checked) }),
      });
      devPaintStatus(st);
      if (DEV_SCAN_ACTIVE.includes(st?.scan?.state)) devScanWatch();
    } catch (e) {
      if (btn) {
        btn.disabled = false;
        btn.textContent = '扫码登录';
      }
      devScanSay('启动扫码失败：' + errText(e), 'error');
    }
  });

  $('#devScanCancelBtn')?.addEventListener('click', async () => {
    devStopScanWatch();
    try {
      devPaintStatus(await api('/api/dev/login/scan/cancel', { method: 'POST' }));
    } catch (e) {
      devScanSay('取消失败：' + errText(e), 'error');
    }
  });

  /* ---------------- 手动检查登录状态（自动检测漏了时的兜底） ----------------
   *
   * 自动检测再稳也有漏的时候：轮询正在退避、页面登录慢半拍、票刚种上又被页面
   * 刷掉、或者用户扫完顺手把窗口关了。以前唯一的自救办法是「再扫一次码」，
   * 扫多了窗口和限频反而更难恢复。这个按钮只做一件小事：立刻核一次。
   */
  $('#devRecheckBtn')?.addEventListener('click', async () => {
    const btn = $('#devRecheckBtn');
    const label = btn?.textContent || '检查登录状态';
    if (btn) {
      btn.disabled = true;
      btn.textContent = '检查中…';
    }
    try {
      const out = await api('/api/dev/login/recheck', { method: 'POST' });
      devPaintStatus(out);
      const r = out?.recheck || {};
      if (r.ok) {
        devScanSay(r.message || '已确认登录', 'ok');
        await loadDevBots();
      } else {
        devScanSay(r.message || '没检测到登录态', 'error');
      }
    } catch (e) {
      devScanSay('检查失败：' + errText(e), 'error');
    } finally {
      if (btn) {
        btn.disabled = false;
        btn.textContent = label;
      }
    }
  });

  /* ---------------- 备选：手动粘贴 ---------------- */

  $('#devImportBtn')?.addEventListener('click', async () => {
    const input = $('#devCookieInput')?.value?.trim() || '';
    if (!input) {
      devSay('先粘贴 Cookie 或 cURL', 'error');
      return;
    }
    devSay('正在验证票据…');
    try {
      const out = await api('/api/dev/login/import', {
        method: 'POST',
        body: JSON.stringify({ input, remember: Boolean($('#devRemember')?.checked) }),
      });
      devSay(`登录成功，账号下读到 ${out.botCount} 个机器人`, 'ok');
      $('#devCookieInput').value = '';
      devPaintStatus(out);
      await loadDevBots();
    } catch (e) {
      devSay('导入失败：' + errText(e), 'error');
    }
  });

  $('#devLogoutBtn')?.addEventListener('click', async () => {
    if (!window.confirm('退出后本机保存的票据会被删除，确认？')) return;
    devStopScanWatch();
    await api('/api/dev/logout', { method: 'POST' }).catch(() => {});
    DEV_CURRENT = '';
    DEV_BOT = null;
    devSay('已退出', 'ok');
    devScanSay('已退出。需要重新登录时点「扫码登录」。', 'ok');
    // 票据文件已被删；勾保持用户之前的选择，别在这里替他改主意
    const keep = devRememberPref() !== false;
    devRememberSay(
      keep
        ? '已退出：本机保存的票据已删除，下次登录仍会记住'
        : '已退出：本机保存的票据已删除，下次登录也不保存',
      'ok',
    );
    devPaintStatus({ loggedIn: false });
  });

  $('#devOpenDashBtn')?.addEventListener('click', () => {
    window.open('https://q.qq.com/qqbot/dashboard/', '_blank', 'noopener');
  });

  /* ---------------- 手填浏览器路径 ---------------- */

  const devBrowserSay = (text, kind = '') => {
    const el = $('#devBrowserMsg');
    if (!el) return;
    el.textContent = String(text ?? '');
    el.style.color = kind === 'error' ? 'var(--err)' : kind === 'ok' ? 'var(--ok)' : '';
  };

  const devSaveBrowserPath = async (path) => {
    try {
      const out = await api('/api/dev/browser', {
        method: 'POST',
        body: JSON.stringify({ path }),
      });
      const saved = String(out?.browserPath || '');
      const input = $('#devBrowserPath');
      if (input) input.value = saved;
      devBrowserSay(saved ? `已保存：${saved}` : '已改回自动探测（Edge → Chrome → Chromium → Brave → Vivaldi）', 'ok');
    } catch (e) {
      devBrowserSay('保存失败：' + errText(e), 'error');
    }
  };

  $('#devBrowserSave')?.addEventListener('click', () => {
    const p = $('#devBrowserPath')?.value?.trim() || '';
    if (!p) {
      devBrowserSay('先填一个可执行文件路径', 'error');
      return;
    }
    devSaveBrowserPath(p);
  });

  $('#devBrowserClear')?.addEventListener('click', () => devSaveBrowserPath(''));

  /* ---------------- 配置：一框一存 ----------------
   *
   * 平台把「资料 / 连接 / 白名单」分开计次数，合并提交会出现「一半成功」，
   * 用户也说不清是哪条没生效。所以每个输入框配自己的按钮，只发自己那一项。
   */
  const devBotNow = () => DEV_BOT?.base || {};

  $('#devSaveName')?.addEventListener('click', () => {
    if (!DEV_CURRENT) return;
    const name = ($('#devName')?.value || '').trim();
    if (!name) {
      devEditSay('昵称不能是空的', 'error');
      return;
    }
    if (name === (devBotNow().name || '')) {
      devEditSay('昵称没变，不用保存', 'error');
      return;
    }
    devSave({ base: { name } }, '昵称');
  });

  $('#devSaveDesc')?.addEventListener('click', () => {
    if (!DEV_CURRENT) return;
    const desc = ($('#devDesc')?.value || '').trim();
    if (desc === (devBotNow().desc || '')) {
      devEditSay('简介没变，不用保存', 'error');
      return;
    }
    devSave({ base: { desc } }, '简介');
  });

  /* ---------------- 头像 ---------------- */

  /**
   * 头像拉不下来（图床 403、地址过期、被策略拦）时别留一个裂图标：
   * 退回灰圈占位，并说清是「预览失败」而不是「没有头像」——两者下一步完全不同。
   */
  $('#devAvatarImg')?.addEventListener('error', () => {
    const img = $('#devAvatarImg');
    if (!img || img.dataset.empty === '1') return;
    img.dataset.empty = '1';
    img.removeAttribute('src');
    devAvatarSay('这张头像预览不出来（图床拒绝或地址已过期），不影响换新图', 'error');
  });

  $('#devAvatarPick')?.addEventListener('click', () => $('#devAvatarFile')?.click());

  $('#devAvatarFile')?.addEventListener('change', async (e) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    // 源图只要求浏览器能解开；真正的格式/大小限制在裁完之后的 PNG 上
    if (!/^image\//i.test(file.type)) {
      devAvatarSay('要选图片文件', 'error');
      return;
    }
    if (file.size > 16 * 1024 * 1024) {
      devAvatarSay('这张图超过 16 MB，先自己压一下', 'error');
      return;
    }
    devAvatarSay('正在读图…');
    const raw = await new Promise((resolve) => {
      const reader = new FileReader();
      reader.onload = () => resolve(String(reader.result || ''));
      reader.onerror = () => resolve('');
      reader.readAsDataURL(file);
    });
    if (!raw) {
      devAvatarSay('读这个文件失败，换一张试试', 'error');
      return;
    }
    let small;
    try {
      small = await devShrinkImage(raw, 512);
    } catch (err) {
      devAvatarSay('处理这张图失败：' + err.message, 'error');
      return;
    }
    /**
     * 官方上限 2 MB。512 的 PNG 正常只有几百 KB，但极端图（大片噪点）
     * 也会顶上去——这里量的是 base64 解码后的字节数，不是字符串长度。
     */
    const bytes = Math.round((small.length - small.indexOf(',') - 1) * 0.75);
    if (bytes > 2 * 1024 * 1024) {
      devAvatarSay(`裁完还有 ${(bytes / 1024 / 1024).toFixed(1)} MB，超过官方的 2 MB 上限，换张简单的图`, 'error');
      return;
    }
    DEV_AVATAR_DATA = small;
    const img = $('#devAvatarImg');
    if (img) {
      img.src = small;
      img.dataset.empty = '0';
    }
    const src = $('#devAvatarSrc');
    if (src) src.value = '';
    devAvatarSay(`已选 ${file.name} → 正方形 ${Math.round(bytes / 1024)} KB PNG（上传前会再用这个尺寸），点「保存头像」`, 'ok');
  });

  $('#devSaveAvatar')?.addEventListener('click', async () => {
    if (!DEV_CURRENT) return;
    const raw = String($('#devAvatarSrc')?.value || '').trim();
    const body = { appid: DEV_CURRENT };
    if (raw) {
      // 填了 http(s) 就当图片来源；否则当成官方页面给的 avatar_id 直接用
      if (/^https?:\/\//i.test(raw)) body.url = raw;
      else body.avatarId = raw;
    } else if (DEV_AVATAR_DATA) {
      body.dataUrl = DEV_AVATAR_DATA;
    } else {
      devAvatarSay('先选一张本地图片，或填图片地址 / avatar_id', 'error');
      return;
    }
    if (!window.confirm(`确认给 ${DEV_CURRENT} 换头像？平台侧会立即生效。`)) return;
    devAvatarSay('正在上传…');
    try {
      const out = await api('/api/dev/avatar', { method: 'POST', body: JSON.stringify(body) });
      await loadDevBot(DEV_CURRENT);
      devEditSay(`头像已更新（${out.uploaded ? '上传并套用' : '按 avatar_id 套用'}）`, 'ok');
    } catch (e) {
      devAvatarSay('换头像失败：' + errText(e), 'error');
    }
  });

  /* ---------------- 连接 / 白名单 ---------------- */

  $('#devSaveWebhook')?.addEventListener('click', () => {
    if (!DEV_CURRENT) return;
    const url = ($('#devWebhook')?.value || '').trim();
    if (!/^https?:\/\//i.test(url)) {
      devEditSay('Webhook 要填 http(s) 地址', 'error');
      return;
    }
    devSave({ connect: { action: 1, webhookUrl: url } }, 'Webhook');
  });

  $('#devSaveConnect')?.addEventListener('click', () => {
    if (!DEV_CURRENT) return;
    const action = Number($('#devConnectAction')?.value) || 1;
    const patch = { connect: { action } };
    if (action === 1) {
      const url = ($('#devWebhook')?.value || '').trim();
      if (!/^https?:\/\//i.test(url)) {
        devEditSay('「保存 Webhook」需要先在上面填一个 http(s) 地址', 'error');
        return;
      }
      patch.connect.webhookUrl = url;
    }
    devSave(patch, action === 1 ? 'Webhook' : action === 2 ? 'Webhook 校验' : '连接方式');
  });

  $('#devSaveIps')?.addEventListener('click', () => {
    if (!DEV_CURRENT) return;
    const addresses = ($('#devIps')?.value || '').split('\n').map((s) => s.trim()).filter(Boolean);
    const bad = addresses.find((ip) => !/^[0-9a-fA-F:.]+$/.test(ip));
    if (bad) {
      devEditSay(`这行不像 IP：${bad}（只支持 IPv4 / IPv6，一行一个）`, 'error');
      return;
    }
    devSave({ ip: { mode: 'replace', addresses } }, 'IP 白名单');
  });

  /* ---------------- 白名单：测试用户 / 白名单群 ----------------
   *
   * 和上面那些「保存」按钮不同，这里是**加一条立刻发一次**。平台侧本来就是
   * 单条增删的接口，凑一批再提交没有任何好处，反而会出现「三条里错一条」
   * 却不知道是哪条。
   */
  const devAddScope = async (kind) => {
    if (!DEV_CURRENT) return;
    const isUser = kind === 'users';
    const input = isUser ? $('#devUserInput') : $('#devGroupInput');
    const raw = String(input?.value || '').trim();
    if (!raw) {
      devScopeSay(isUser ? '先填一个 QQ 号' : '先填一个群号', 'error');
      return;
    }
    // 本机先挡一次：官方校验是 QQ 号 5~11 位、群号 5~10 位纯数字
    const ok = isUser ? /^\d{5,11}$/.test(raw) : /^\d{5,10}$/.test(raw);
    if (!ok) {
      devScopeSay(isUser ? `QQ 号要 5~11 位纯数字，这个不对：${raw}` : `群号要 5~10 位纯数字，这个不对：${raw}`, 'error');
      return;
    }
    const list = isUser ? DEV_SCOPE.users : DEV_SCOPE.groups;
    const dup = isUser
      ? list.some((u) => u.uin === raw)
      : list.some((g) => g.groupId === raw);
    if (dup) {
      devScopeSay(`已经在白名单里了：${raw}`, 'error');
      return;
    }
    const done = await devScopeChange(kind, 1, [raw], isUser ? '测试用户' : '白名单群');
    // 成功才清空：失败时把号码留着，用户改一下就能重试
    if (done && input) input.value = '';
  };

  $('#devAddUser')?.addEventListener('click', () => devAddScope('users'));
  $('#devAddGroup')?.addEventListener('click', () => devAddScope('groups'));
  // 回车就加，省一次点按钮；不拦的话会触发页面里的其他默认行为
  for (const [sel, kind] of [['#devUserInput', 'users'], ['#devGroupInput', 'groups']]) {
    $(sel)?.addEventListener('keydown', (e) => {
      if (e.key !== 'Enter') return;
      e.preventDefault();
      devAddScope(kind);
    });
  }

  /**
   * 移除按钮用事件委托：列表是每次回读后重画的，逐个绑会越绑越多，
   * 而且新渲染出来的行压根绑不上（这是列表类 UI 最容易踩的坑）。
   */
  for (const sel of ['#devUserList', '#devGroupList']) {
    $(sel)?.addEventListener('click', (e) => {
      const btn = e.target.closest('[data-scope-remove]');
      if (!btn) return;
      const kind = btn.dataset.scopeRemove;
      const id = btn.dataset.id || '';
      if (!id) return;
      devScopeChange(kind, 2, [id], kind === 'users' ? '测试用户' : '白名单群');
    });
  }

  /* ---------------- 开发页的状态自检（每 4 秒） ----------------
   *
   * 为什么需要：自动续期、扫码成功都发生在**后端**，而页面原来只在
   * 「点了扫码」或「点了保存」时才去读状态。于是出现过「日志说票已到手、
   * 页面还停在『登录已过期』」——用户只能靠手动刷新页面才发现其实好了。
   *
   * 这条轮询只打本地 `/api/dev/status`（不联网、不碰平台），代价可以忽略。
   * 只在开发页可见时才跑，切到别的页签就完全停手。
   */
  let lastLoggedIn = null;
  let lastAutoAt = 0;
  /** 上一次处理过的「65 秒补拉」时间戳 */
  let lastWarmAt = 0;
  const devTabVisible = () => {
    const el = $('#tab-dev');
    return Boolean(el && !el.hidden && el.classList.contains('active'));
  };

  setInterval(async () => {
    if (document.hidden || !devTabVisible()) return;
    let st;
    try {
      st = await api('/api/dev/status');
    } catch {
      return; // 本地接口偶发失败，下一轮再说，别在界面上刷错误
    }
    devPaintStatus(st);

    const logged = Boolean(st?.loggedIn);
    const autoAt = Number(st?.autoRelogin?.last?.at) || 0;
    const autoOk = Boolean(st?.autoRelogin?.last?.ok) && autoAt > lastAutoAt;
    /**
     * 只在「登录态变了」或「刚续期成功」时重读机器人详情：
     * 无条件重读会把用户正在编辑的昵称/简介覆盖掉。
     */
    /**
     * 补拉完成（`warmup.at` 变了）：说明平台已经放开，立刻把数据拉回来。
     * 这条是「65 秒后自己好」的落点——用户什么都不用点。
     */
    const warmAt = Number(st?.autoRelogin?.warmup?.at) || 0;
    const warmDone = warmAt > lastWarmAt;
    if (warmDone) lastWarmAt = warmAt;

    if ((lastLoggedIn === false && logged) || autoOk || warmDone) {
      lastLoggedIn = logged;
      if (autoOk) lastAutoAt = autoAt;
      await loadDevBots();
      return;
    }
    lastLoggedIn = logged;
  }, 4000)?.unref?.();
})();

/* ---------------- 素材页（机器人级 Markdown 图床） ----------------
 * 三条接口都在后端做了鉴权 / CSRF / 归属校验，前端只负责选文件、base64 编码
 * 和展示。用 var 是刻意的：activateTab 可能在脚本执行到这里之前就被 hash 触发，
 * let/const 会撞 TDZ，safeLoad 把异常吞成「页面加载失败」很难查。
 */
var MEDIA_STATE = null;
function mediaState() {
  if (!MEDIA_STATE) {
    MEDIA_STATE = { images: [], cursor: '', total: 0, quota: 100, loading: false, files: [], selected: new Set(), batchMode: false };
  }
  return MEDIA_STATE;
}

/**
 * 素材时间戳一律按**毫秒**进来（`api.js` 的 `toMillis` 已经把官方的秒归一了）。
 *
 * 这里仍按量级再兜一次：面板可能连着**没升级的框架**（旧版给秒），
 * 或者有插件直接把自己拼的列表塞进 `MEDIA_STATE`。乘错方向的后果是
 * 「50000 年」或「1970」，两种都看不出是单位错了。
 */
function mediaMs(v) {
  const n = Number(v) || 0;
  if (!n) return 0;
  return n < 1e12 ? n * 1000 : n;
}

function mediaTime(ms) {
  const n = mediaMs(ms);
  return n ? new Date(n).toLocaleString('zh-CN', { hour12: false }) : '—';
}

function mediaLeft(ms) {
  const n = mediaMs(ms);
  if (!n) return '—';
  const days = Math.ceil((n - Date.now()) / 86400000);
  return days <= 0 ? '已过期' : `剩 ${days} 天`;
}

async function loadMedia({ more = false } = {}) {
  const st = mediaState();
  if (st.loading) return;
  st.loading = true;
  const listEl = $('#mediaList');
  const moreBtn = $('#mediaMore');
  const msgEl = $('#mediaListMsg');
  if (msgEl) msgEl.textContent = '加载中…';
  if (moreBtn) moreBtn.disabled = true;
  try {
    const q = !more || !st.cursor ? '' : `?cursor=${encodeURIComponent(st.cursor)}`;
    const r = await api(`/api/media-images${q}`);
    st.images = more ? [...st.images, ...(r?.images || [])] : (r?.images || []);
    st.cursor = String(r?.nextCursor || '');
    st.total = Number(r?.total) || 0;
    st.quota = Number(r?.quota) || 100;
    renderMedia();
    if (msgEl) msgEl.textContent = '';
  } catch (e) {
    if (listEl) listEl.innerHTML = `<div class="empty">${escapeHtml(errText(e))}</div>`;
    if (msgEl) msgEl.textContent = '';
  } finally {
    st.loading = false;
    if (moreBtn) {
      moreBtn.disabled = false;
      moreBtn.hidden = !st.cursor;
    }
  }
}

/**
 * 删除成功后立即把卡片从本地摘掉，不等 list 接口重拉：
 *   · loadMedia() 有 loading 闸门，删除时若有别的加载在跑会被直接跳过；
 *   · 官方 list 有同步延迟，马上重拉可能把刚删的又带回来。
 * 只移除 deleted / missing，failed 的留在列表上让用户看到并重试。
 */
function dropMediaCards(ids) {
  const st = mediaState();
  const gone = new Set(ids);
  if (!gone.size) return;
  st.images = st.images.filter((x) => !gone.has(x.imageId));
  st.total = Math.max(0, st.total - gone.size);
  for (const id of gone) st.selected.delete(id);
  renderMedia();
}

function updateMediaSelection() {
  const st = mediaState();
  const n = st.selected.size;
  const batch = st.batchMode;
  const batchBtn = $('#mediaBatchBtn');
  const all = $('#mediaSelectAll');
  const del = $('#mediaDeleteSelected');
  const cnt = $('#mediaSelCount');
  const hint = $('#mediaListHint');
  if (batchBtn) batchBtn.textContent = batch ? '退出批量' : '批量管理';
  if (all) {
    all.hidden = !batch;
    all.textContent = (n && n === st.images.length) ? '取消全选' : '全选';
  }
  if (del) {
    del.hidden = !batch;
    del.disabled = !n;
    del.textContent = n ? `删除所选 (${n})` : '删除所选';
  }
  if (cnt) { cnt.hidden = !batch; cnt.textContent = `已选 ${n} 张`; }
  if (hint) {
    hint.textContent = batch
      ? '批量模式：直接点卡片选中或取消，再点「删除所选」；点「退出批量」返回普通模式。'
      : '缩略图是平台给的短时效预览链接，只在这里看一眼，不会存到本机。';
  }
}

function renderMedia() {
  const list = $('#mediaList');
  if (!list) return;
  const st = mediaState();
  const quota = $('#mediaQuota');
  if (quota) quota.textContent = `已用 ${st.total} / ${st.quota} 张`;
  // 切机器人 / 刷新后清掉已不在列表里的选中项
  const ids = new Set(st.images.map((x) => x.imageId));
  for (const id of st.selected) if (!ids.has(id)) st.selected.delete(id);
  list.classList.toggle('batch', st.batchMode);
  updateMediaSelection();
  if (!st.images.length) {
    list.innerHTML = '<div class="empty">还没有素材，先在上面传一张</div>';
    return;
  }
  list.innerHTML = st.images.map((it) => {
    const id = escapeHtml(it.imageId);
    const name = escapeHtml(it.fileName || '未命名');
    const url = escapeHtml(it.url);
    const md = escapeHtml(`![${it.fileName || '图片'}](${it.url || ''})`);
    const picked = st.selected.has(it.imageId) ? ' selected' : '';
    /** 素材的 url 是 qqbot-media:// 伪协议、previewUrl 是短时效签名，<img> 都用不了；
        走后端按 id 代拉新鲜预览的代理路由（对齐锅巴的 chatEmojiUrl） */
    const thumb = it.imageId
      ? `<img class="media-thumb" src="/api/media-images/${encodeURIComponent(it.imageId)}/file${CURRENT_BOT ? `?bot=${encodeURIComponent(CURRENT_BOT)}` : ''}" alt="" loading="lazy">`
      : '<div class="media-thumb"></div>';
    // 批量模式下不生成卡片按钮：点卡片任意位置都是选中，不会误触到复制 / 单张删除
    const actions = st.batchMode ? '' : `<div class="media-actions">
      <button type="button" class="btn small" data-media-copy="url" data-id="${id}">复制引用</button>
      <button type="button" class="btn small" data-media-copy="md" data-value="${md}">复制 Markdown</button>
      <button type="button" class="btn small danger" data-media-del="${id}">删除</button>
    </div>`;
    return `<div class="media-item${picked}" data-media-id="${id}">
      ${thumb}
      <span class="media-stale-badge">已失效</span>
      <div class="media-meta">
        <div class="media-name">${name}</div>
        <span class="hint">${mediaTime(it.createdAt)} · ${escapeHtml(mediaLeft(it.expiresAt))}</span>
        ${actions}
      </div>
    </div>`;
  }).join('');
  /**
   * 缩略图加载失败 = 官方已清掉 COS 文件（90 天未引用），给卡片打失效标记。
   * 不能用内联 onerror：CSP `script-src 'self'` 会拦掉内联事件处理器。
   */
  list.querySelectorAll('.media-thumb').forEach((img) => {
    const mark = () => img.closest('.media-item')?.classList.add('is-stale');
    if (img.complete && img.naturalWidth === 0) mark();
    else img.addEventListener('error', mark, { once: true });
  });
  // 预览链接是短时效的，过期就留空方块，不要一页碎图标
  list.querySelectorAll('.media-thumb').forEach((img) => {
    img.addEventListener('error', () => { img.style.visibility = 'hidden'; });
  });
}

async function copyMediaText(text) {
  try {
    await navigator.clipboard.writeText(text);
    toast('已复制', 'ok');
  } catch {
    const ta = document.createElement('textarea');
    ta.value = text;
    ta.style.position = 'absolute';
    ta.style.left = '-9999px';
    document.body.appendChild(ta);
    ta.select();
    const ok = document.execCommand('copy');
    ta.remove();
    toast(ok ? '已复制' : '复制失败，请手动选择', ok ? 'ok' : 'error');
  }
}

function pickMediaFiles(files) {
  const st = mediaState();
  const pick = $('#mediaPick');
  const btn = $('#mediaUploadBtn');
  const msg = $('#mediaMsg');
  st.files = [];
  if (btn) btn.disabled = true;
  if (msg) msg.textContent = '';
  if (!files || !files.length) {
    if (pick) pick.textContent = '还没选文件';
    return;
  }
  const skipped = [];
  for (const file of Array.from(files)) {
    if (!/^image\/(png|jpeg|gif|webp)$/.test(file.type)) {
      skipped.push(`${file.name}（格式不支持）`);
    } else if (file.size > 10 * 1024 * 1024) {
      skipped.push(`${file.name}（${(file.size / 1024 / 1024).toFixed(1)}MB 超限）`);
    } else {
      st.files.push(file);
    }
  }
  if (btn) btn.disabled = !st.files.length;
  if (!st.files.length) {
    if (pick) pick.textContent = skipped.join('、') || '没有可用图片';
    return;
  }
  const names = st.files.slice(0, 3).map((f) => f.name).join('、');
  const more = st.files.length > 3 ? ` 等 ${st.files.length} 张` : '';
  const skipTip = skipped.length ? `；跳过 ${skipped.length} 张：${skipped.slice(0, 2).join('、')}` : '';
  if (pick) pick.textContent = `已选 ${st.files.length} 张：${names}${more}${skipTip}`;
}

async function uploadMediaFiles() {
  const st = mediaState();
  const files = st.files.slice();
  if (!files.length) return;
  const btn = $('#mediaUploadBtn');
  const msg = $('#mediaMsg');
  if (btn) btn.disabled = true;
  const done = [];
  const failed = [];
  try {
    for (let i = 0; i < files.length; i++) {
      const file = files[i];
      if (msg) msg.textContent = `正在上传 ${i + 1}/${files.length}：${file.name}（申请 → 直传 → 完成）…`;
      try {
        const dataUrl = await new Promise((resolve, reject) => {
          const fr = new FileReader();
          fr.onload = () => resolve(String(fr.result || ''));
          fr.onerror = () => reject(new Error('读取图片失败'));
          fr.readAsDataURL(file);
        });
        const data = dataUrl.slice(dataUrl.indexOf(',') + 1);
        await api('/api/media-images/upload', {
          method: 'POST',
          body: JSON.stringify({ name: file.name, data }),
        });
        done.push(file.name);
      } catch (e) {
        failed.push(`${file.name}：${errText(e)}`);
      }
    }
    st.files = [];
    const input = $('#mediaFile');
    if (input) input.value = '';
    if (msg) msg.textContent = failed.length ? failed.join('；') : '';
    if ($('#mediaPick')) {
      $('#mediaPick').textContent = failed.length
        ? `本次 ${done.length} 张成功、${failed.length} 张失败，可重新选择`
        : `已上传 ${done.length} 张，可以继续选图`;
    }
    if (failed.length) {
      toast(`成功 ${done.length} 张，失败 ${failed.length} 张`, 'error');
    } else {
      toast(`已上传 ${done.length} 张`, 'ok');
    }
    await loadMedia();
  } finally {
    if (btn) btn.disabled = !st.files.length;
  }
}

async function deleteSelectedMedia() {
  const st = mediaState();
  const ids = [...st.selected];
  if (!ids.length) return;
  const ok = await confirmDialog({
    title: '批量删除素材',
    message: `确定删除选中的 <b>${ids.length}</b> 张吗？删除后 <b>qqbot-media://</b> 引用立即失效；已经发出去的消息不受影响。`,
    okText: `删除 ${ids.length} 张`,
    danger: true,
  });
  if (!ok) return;
  const btn = $('#mediaDeleteSelected');
  const msg = $('#mediaListMsg');
  if (btn) btn.disabled = true;
  try {
    if (msg) msg.textContent = `正在删除 ${ids.length} 张…`;
    const r = await api('/api/media-images/delete', {
      method: 'POST',
      body: JSON.stringify({ imageIds: ids, confirm: true }),
    });
    const gone = [
      ...(r?.deleted || []).map((x) => x.imageId),
      ...(r?.missing || []),
    ];
    st.selected.clear();
    dropMediaCards(gone); // 先本地摘卡片，立即见效，不等 list 重拉
    const d = r?.deleted?.length || 0;
    const m = r?.missing?.length || 0;
    const f = r?.failed?.length || 0;
    const tip = [d && `成功 ${d} 张`, m && `${m} 张已不存在`, f && `${f} 张失败`].filter(Boolean).join('，');
    if (msg) msg.textContent = r?.error || tip;
    toast(tip || '已删除', (f || m) ? 'error' : 'ok');
  } catch (e) {
    if (msg) msg.textContent = errText(e);
    toast(errText(e), 'error');
  } finally {
    updateMediaSelection();
  }
}

document.addEventListener('click', async (e) => {
  if (e.target?.closest?.('#mediaBatchBtn')) {
    const st = mediaState();
    st.batchMode = !st.batchMode;
    if (!st.batchMode) st.selected.clear();
    renderMedia();
    return;
  }
  if (e.target?.closest?.('#mediaSelectAll')) {
    const st = mediaState();
    if (st.selected.size === st.images.length) st.selected.clear();
    else st.images.forEach((x) => st.selected.add(x.imageId));
    renderMedia();
    return;
  }
  if (e.target?.closest?.('#mediaDeleteSelected')) return deleteSelectedMedia();
  if (mediaState().batchMode) {
    const item = e.target?.closest?.('.media-item');
    if (item) {
      const st = mediaState();
      const id = item.dataset.mediaId;
      if (st.selected.has(id)) st.selected.delete(id);
      else st.selected.add(id);
      item.classList.toggle('selected', st.selected.has(id));
      updateMediaSelection();
      return;
    }
  }
  const copyBtn = e.target?.closest?.('[data-media-copy]');
  if (copyBtn) {
    const kind = copyBtn.dataset.mediaCopy;
    if (kind === 'md') return copyMediaText(copyBtn.dataset.value || '');
    const it = mediaState().images.find((x) => x.imageId === copyBtn.dataset.id);
    if (it?.url) await copyMediaText(it.url);
    return;
  }
  const delBtn = e.target?.closest?.('[data-media-del]');
  if (delBtn) {
    const id = delBtn.dataset.mediaDel;
    const ok = await confirmDialog({
      title: '删除素材',
      message: '删除后 <b>qqbot-media://</b> 引用立即失效；已经发出去的消息不受影响。',
      okText: '删除',
      danger: true,
    });
    if (!ok) return;
    try {
      await api('/api/media-images/delete', {
        method: 'POST',
        body: JSON.stringify({ imageId: id, confirm: true }),
      });
      dropMediaCards([id]);
      toast('已删除', 'ok');
    } catch (err) {
      toast(errText(err), 'error');
    }
    return;
  }
  if (e.target?.closest?.('#mediaUploadBtn')) return uploadMediaFiles();
  if (e.target?.closest?.('#mediaRefresh')) return loadMedia();
  if (e.target?.closest?.('#mediaMore')) return loadMedia({ more: true });
  if (e.target?.closest?.('#mediaCleanStale')) return cleanStaleMedia();
});

/**
 * 清理失效素材：官方 90 天未引用会清掉 COS 文件，但列表里还挂着。
 * 缩略图 onerror 时已给卡片打 is-stale，这里批量删掉。
 */
async function cleanStaleMedia() {
  const stale = [...document.querySelectorAll('#mediaList .media-item.is-stale')]
    .map((el) => el.dataset.mediaId).filter(Boolean);
  if (!stale.length) {
    toast('没有检测到失效素材（先滚动让缩略图都加载一遍）', 'info');
    return;
  }
  if (!confirm(`将删除 ${stale.length} 张已失效的素材，确定吗？`)) return;
  let ok = 0, fail = 0;
  for (const id of stale) {
    try {
      await api('/api/media-images/delete', { method: 'POST', body: JSON.stringify({ imageId: id }) });
      ok += 1;
    } catch { fail += 1; }
  }
  toast(`已清理 ${ok} 张${fail ? `，${fail} 张失败` : ''}`, fail ? 'error' : 'ok');
  await loadMedia();
}

const mediaDrop = $('#mediaDrop');
if (mediaDrop) {
  mediaDrop.addEventListener('click', (e) => {
    // label 自己会触发 file input，别再点一次，否则弹两个选择框
    if (e.target?.closest?.('label') || e.target?.closest?.('input')) return;
    $('#mediaFile')?.click();
  });
  mediaDrop.addEventListener('dragover', (e) => {
    e.preventDefault();
    mediaDrop.classList.add('drag');
  });
  mediaDrop.addEventListener('dragleave', () => mediaDrop.classList.remove('drag'));
  mediaDrop.addEventListener('drop', (e) => {
    e.preventDefault();
    mediaDrop.classList.remove('drag');
    pickMediaFiles(e.dataTransfer?.files);
  });
}
$('#mediaFile')?.addEventListener('change', (e) => pickMediaFiles(e.target.files));

// hash 直达 #media 时，activateTab 可能在本块执行前就跑过了，补一次
if (location.hash.slice(1) === 'media') activateTab('media');

/* ---------------- 沙盒（仅 mock 模式） ---------------- */

/**
 * 用 var 不用 let：启动阶段 activateTab('...') 会在脚本执行到这一行之前
 * 就调 stopSandboxPolling()，let 会撞 TDZ（Cannot access before initialization）。
 */
var sandboxTimer = null;
let sandboxLastId = '';

function startSandboxPolling() {
  stopSandboxPolling();
  refreshSandbox();
  sandboxTimer = setInterval(refreshSandbox, 2000);
}

function stopSandboxPolling() {
  if (sandboxTimer) clearInterval(sandboxTimer);
  sandboxTimer = null;
}

async function refreshSandbox() {
  const state = $('#sandboxState');
  const log = $('#sandboxLog');
  if (!state || !log) return;
  let r;
  try {
    r = await api('/api/sandbox/messages');
  } catch (e) {
    // 请求封装对非 2xx 抛异常且带 status，真机下沙盒接口 404 是正常现象
    if (e?.status === 404) {
      state.textContent = '仅 mock 模式可用';
      log.innerHTML = '<div class="empty">真实机器人下没有沙盒（正常）</div>';
    } else {
      state.textContent = '读取失败';
      log.innerHTML = `<div class="empty">${escapeHtml(errText(e))}</div>`;
    }
    return;
  }
  // 请求封装成功时直接返回解析后的 JSON（没有 status 字段），别再判 r.status
  const msgs = Array.isArray(r?.messages) ? r.messages : [];
  state.textContent = `${msgs.length} 条 · 仅 mock 模式`;
  if (!msgs.length) {
    log.innerHTML = '<div class="empty">还没有假消息，在上方输入一条试试</div>';
    return;
  }
  log.innerHTML = msgs
    .slice()
    .reverse()
    .map((m) => {
      const t = new Date(Number(m.at) || Date.now()).toLocaleTimeString('zh-CN', { hour12: false });
      // 方向前缀：← 入站（人说的话）、→ 出站（机器人回的）。不做左右气泡——
      // 这一页的用途是「看清机器人到底回了什么」，气泡会把长文本挤成窄条。
      const out = m.direction === 'out';
      const who = (out ? '→ ' : '← ') + (m.userName || m.userId || '');
      return `<div class="log-line ${out ? 'sb-out' : 'sb-in'}"><span class="t">${escapeHtml(t)}</span><span class="tag">${escapeHtml(who)}</span><span class="m">${escapeHtml(m.content || '')}</span></div>`;
    })
    .join('');
  // 新消息来了就滚到底
  const last = msgs[msgs.length - 1];
  if (last && last.id !== sandboxLastId) {
    sandboxLastId = last.id;
    log.scrollTop = log.scrollHeight;
  }
}

$('#sandboxSend')?.addEventListener('click', async () => {
  const input = $('#sandboxText');
  const user = $('#sandboxUser');
  const text = String(input?.value || '').trim();
  if (!text) {
    toast('先输入一条消息', 'info');
    return;
  }
  const btn = $('#sandboxSend');
  if (btn) btn.disabled = true;
  try {
    const r = await api('/api/mock/message', {
      method: 'POST',
      body: JSON.stringify({ text, userId: String(user?.value || '').trim() || 'mock-user' }),
    });
    // 请求封装成功直接返回 JSON（{ ok: true }），非 2xx 由 catch 处理
    if (r?.ok) {
      if (input) input.value = '';
      toast('已注入管线', 'ok');
      await refreshSandbox();
    } else {
      toast(`注入失败：${escapeHtml(r?.error || '未知错误')}`, 'error');
    }
  } catch (e) {
    toast(
      `注入失败：${e?.status === 404 ? '只有 mock 模式能用' : errText(e)}`,
      'error',
    );
  } finally {
    if (btn) btn.disabled = false;
  }
});

$('#sandboxText')?.addEventListener('keydown', (e) => {
  if (e.key === 'Enter') $('#sandboxSend')?.click();
});

/* ============================================================
   消息记录（框架原生聊天式视图）
   ============================================================
   数据来自本机账本（官方没有历史消息接口），实时增量走 SSE 的
   `event: message`。按官方 msgId 去重——账本历史那份和 SSE 那份
   是同一条时只显示一次。所有字段都是后端白名单，不整包 payload。
   */
const chat = {
  kind: 'group',
  sessions: [],
  current: null,
  msgs: [],
  hasMore: false,
  follow: true,
  mode: 'text',
  quote: null,
  atList: [],
  stream: null,
  unread: new Map(),
  emojiTab: 'recent',
  historySeq: 0,   // 历史请求序号：快速切会话时旧响应不能覆盖新会话
  sessionsSeq: 0,  // 会话列表请求序号：快速切群聊/私聊时旧响应不能覆盖
  liveSeq: 0,      // SSE 消息伪序号（负数递减），不参与账本 beforeSeq
  vstart: null,    // 虚拟滚动窗口起点（null=跟随最新）
  /**
   * 未读分界线（对齐 QQ 的「955 条新消息」）：
   * 记的是**上次退出时最新那条消息的 seq**，不是当时视口停在哪。
   * 重新进入先滚到最新，若这期间新消息够多就浮一个 pill，点它跳回断点往下看。
   */
  seen: new Map(),  // 会话 key → 上次离开时最后一条消息的 seq
  newSince: 0,      // 本次进入后，分界线之后有多少条新消息
  splitKey: null,   // 分界线消息的 key（pill 跳转目标）
  splitOver: false, // 分界线已超出当前一页（显示「50+」）
  newCount: 0,      // 不在底部时实时累计的新消息条数（pill 文案用）
  painting: false,  // 重绘中：scroll 监听此时不要调整虚拟窗口，否则会自激抖动
  loadingHistory: false, // 翻页请求在途：滚到顶时 scroll 会连发，必须防重入
  /**
   * 输入框里「还没发出去」的图片字节：`local:<id>` → File。
   *
   * 插入图片时**不再立刻上传素材库**（那会把没发出去的图也堆进官方 100 张配额，
   * 发完也不会自己消失）。字节先留在这里，发送时按内容形态决定：
   *   · 单图 + 纯文本  → 直传富媒体（`msg_type=7`），一张素材都不占；
   *   · 多图 / 图在文字中间 → 才上传素材库换 `qqbot-media://` 引用，发完即删。
   */
  imgFiles: new Map(),
  imgUrls: new Set(),       // 为预览建的 objectURL，清空输入框时统一释放
  /**
   * 已展开的合并转发卡片：`<消息 key>:<第几个转发>`。
   *
   * 重绘是整体换 `innerHTML`，`<details open>` 的状态活不过一次重绘——
   * 新消息一来（SSE 触发重绘）刚展开的转发就自己收回去，用户得反复点。
   * 这里记一份，重绘时按 key 补回 `open`。
   */
  forwardOpen: new Set(),
  renderStart: 0,  // 本次渲染的窗口起点（只读）
  avgH: 0,         // 气泡平均高度（估算 spacer 用）
};

/**
 * 把输入框里的 @昵称 显示文本换成官方 markdown 标签——
 * 输入框里只显示蓝色 @昵称（给人看），发送时才转 <qqbot-at-user>（给官方看）。
 */
/** @ 列表：蓝色 @昵称 chips（点 × 移除），输入框里只显示文本不显示 XML 标签 */
/**
 * 输入框高亮：@昵称直接显示为蓝色（用叠层，不给下方 chip）。
 * textarea 本身不能局部着色，所以文字透明 + 高亮层同步渲染。
 */
/**
 * 富文本输入框不再需要「叠层高亮」：@ 和图片都是真实 DOM 节点，
 * 浏览器自己就会渲染。保留这个空函数只为兼容旧调用点。
 */
function chatPaintInputHl() {}

/* ---------------- 富文本输入框（contenteditable） ---------------- */

/**
 * 把编辑器内容序列化回 Markdown：文本照抄，图片/at 还原成语法。
 *
 * 真正的实现在 `chatRichNodes()` + `chatNodesToMarkdown()`（发送判定也要用同一份
 * 节点流，两套 walk 迟早分叉）。这里只是「纯序列化」的便捷入口。
 */
function chatRichGetMarkdown() {
  return chatNodesToMarkdown(chatRichNodes());
}

/** 纯文本（不含图片语法），用来判断要不要走 markdown */
function chatRichGetText() {
  const root = $('#chatMd');
  if (!root) return '';
  let out = '';
  const walk = (node) => {
    if (node.nodeType === 3) { out += node.textContent; return; }
    if (node.nodeType !== 1) return;
    if (node.tagName === 'IMG') return;
    if (node.classList.contains('chat-at-inline')) { out += `@${node.dataset.name || ''}`; return; }
    if (node.tagName === 'BR') { out += '\n'; return; }
    if (node.tagName === 'DIV' || node.tagName === 'P') {
      if (out && !out.endsWith('\n')) out += '\n';
      node.childNodes.forEach(walk);
      return;
    }
    node.childNodes.forEach(walk);
  };
  root.childNodes.forEach(walk);
  return out;
}

function chatRichClear({ dispose = false, keep = [] } = {}) {
  const root = $('#chatMd');
  if (root) root.innerHTML = '';
  if (!dispose) return;
  /**
   * 发成功之后才释放：失败要把快照原样放回输入框，
   * 提前 revoke 会让还原出来的 `<img>` 全变成破图。
   *
   * `keep` 是「刚发出去、账本可能还没存上」的那几张：它们的 objectURL
   * 要留给 `chatPatchLocalMedia()` 当兜底预览用，现在不能释放。
   */
  const hold = new Set(Array.isArray(keep) ? keep : []);
  for (const u of [...chat.imgUrls]) {
    if (hold.has(u)) continue;
    try { URL.revokeObjectURL(u); } catch { /* 已释放 */ }
    chat.imgUrls.delete(u);
  }
  chat.imgFiles.clear();
}

/** 在光标处插入节点；编辑器为空或没焦点时追加到末尾 */
function chatRichInsert(node) {
  const root = $('#chatMd');
  if (!root) return;
  root.focus();
  const sel = window.getSelection();
  let range = null;
  if (sel && sel.rangeCount && root.contains(sel.anchorNode)) range = sel.getRangeAt(0);
  if (!range) {
    range = document.createRange();
    range.selectNodeContents(root);
    range.collapse(false);
  }
  range.deleteContents();
  range.insertNode(node);
  const after = document.createRange();
  after.setStartAfter(node);
  after.collapse(true);
  sel.removeAllRanges();
  sel.addRange(after);
}

/**
 * 插入一张图片（原子节点，退格整张删）。
 *
 * `src` 是**发送时真正要用的地址**，只有两种形态：
 *   · `qqbot-media://…` —— 素材库里已经有的图，发 markdown 时原样引用，不用再传；
 *   · `local:<id>`      —— 刚粘贴 / 刚选的本地图，字节还在 `chat.imgFiles` 里，
 *                          发送时才决定「直传富媒体」还是「上传素材库换引用」。
 *
 * 以前是「插入即上传素材库」，后果是：随手插一张又删掉、或者只发一条图文，
 * 素材库里都会多一张永远不清理的图，攒满官方 100 张配额后所有上传都失败。
 *
 * @returns {HTMLImageElement|null}
 */
function chatRichInsertImage(src, previewSrc) {
  const root = $('#chatMd');
  if (!root) return null;
  const img = document.createElement('img');
  img.className = 'chat-input-emoji';
  img.src = previewSrc || '';
  img.dataset.src = String(src || '');
  img.setAttribute('contenteditable', 'false');
  img.alt = '表情';
  chatRichInsert(img);
  return img;
}

/**
 * 把本地 File 挂进输入框：字节留在内存，预览用 objectURL。
 *
 * 不走上传——上传是发送时的事，见 `chatPlanSend()`。
 */
function chatRichInsertLocalFile(file) {
  if (!file) return null;
  const id = `i${Date.now().toString(36)}${Math.random().toString(36).slice(2, 7)}`;
  chat.imgFiles.set(id, file);
  let preview = '';
  try {
    preview = URL.createObjectURL(file);
    chat.imgUrls.add(preview);
  } catch { /* 拿不到预览地址就只留个空框，不影响发送 */ }
  return chatRichInsertImage(`local:${id}`, preview);
}

/**
 * 输入框里图片的右键菜单：设宽高 / 删除。
 *
 * 尺寸记在 `data-w` / `data-h` 上，序列化时写成官方 `![#宽px #高px](url)`；
 * 留空表示交给后端按原图补。
 */
function chatRichImageMenu(img, x, y) {
  document.querySelector('#imgSizeMenu')?.remove();
  const menu = document.createElement('div');
  menu.id = 'imgSizeMenu';
  menu.className = 'chat-menu img-size-menu';
  menu.style.left = `${Math.min(x, window.innerWidth - 260)}px`;
  menu.style.top = `${Math.min(y, window.innerHeight - 130)}px`;
  menu.innerHTML = `
    <div class="img-size-row">
      <label>宽 <input type="number" id="imgSizeW" min="1" max="2000" step="1" placeholder="自动"></label>
      <span class="img-size-x">×</span>
      <label>高 <input type="number" id="imgSizeH" min="1" max="2000" step="1" placeholder="自动"></label>
      <span class="img-size-unit">px</span>
    </div>
    <div class="img-size-row img-size-actions">
      <button type="button" class="btn small" data-img-ok>确定</button>
      <button type="button" class="btn small" data-img-del>删除图片</button>
    </div>`;
  document.body.appendChild(menu);

  const wEl = menu.querySelector('#imgSizeW');
  const hEl = menu.querySelector('#imgSizeH');
  if (img.dataset.w) wEl.value = img.dataset.w;
  if (img.dataset.h) hEl.value = img.dataset.h;

  const close = () => {
    menu.remove();
    document.removeEventListener('mousedown', onOutside, true);
  };
  const onOutside = (ev) => { if (!menu.contains(ev.target)) close(); };
  setTimeout(() => document.addEventListener('mousedown', onOutside, true), 0);

  menu.querySelector('[data-img-ok]').addEventListener('click', () => {
    const w = Math.max(0, Math.floor(Number(wEl.value || 0)));
    const h = Math.max(0, Math.floor(Number(hEl.value || 0)));
    if (w) img.dataset.w = String(w); else delete img.dataset.w;
    if (h) img.dataset.h = String(h); else delete img.dataset.h;
    /** 视觉尺寸跟着走：只给宽就等比，只给高就定高 */
    if (w) { img.style.width = `${w}px`; img.style.height = 'auto'; }
    else if (h) { img.style.width = 'auto'; img.style.height = `${h}px`; }
    else { img.style.width = ''; img.style.height = ''; }
    close();
  });
  menu.querySelector('[data-img-del]').addEventListener('click', () => { img.remove(); close(); });
}

/** 插入一个 @昵称（原子节点） */
function chatRichInsertAt(name) {
  const span = document.createElement('span');
  span.className = 'chat-at-inline';
  span.dataset.name = name;
  span.setAttribute('contenteditable', 'false');
  span.textContent = `@${name}`;
  chatRichInsert(span);
  const sp = document.createTextNode(' ');
  span.parentNode?.insertBefore(sp, span.nextSibling);
  const sel = window.getSelection();
  if (sel) {
    const r = document.createRange();
    r.setStartAfter(sp);
    r.collapse(true);
    sel.removeAllRanges();
    sel.addRange(r);
  }
}

function chatApplyAtTags(text) {
  let out = String(text || '');
  const used = new Set();
  for (const x of chat.atList) {
    const label = `@${x.name || x.openid.slice(0, 8)}`;
    const tag = `<qqbot-at-user id="${x.openid}" />`;
    if (out.includes(label)) {
      out = out.replace(label, tag);
      used.add(x.openid);
    }
  }
  /** 输入框里被删掉的 @ 目标补在末尾，保证点过 @ 就一定生效 */
  for (const x of chat.atList) {
    if (!used.has(x.openid)) out += `<qqbot-at-user id="${x.openid}" />`;
  }
  return out;
}

/** 撤回状态持久化：账本无该字段，用 localStorage 存 msgId（对齐锅巴的视觉回显） */
const RECALL_KEY = 'qqbot_chat_recalled';
function chatRecalledSet() { try { return new Set(JSON.parse(localStorage.getItem(RECALL_KEY) || '[]')); } catch { return new Set(); } }
function chatIsRecalled(m) {
  return m?.recalled === true || (!!m?.msgId && chatRecalledSet().has(String(m.msgId)));
}
function chatMarkRecalled(msgId) {
  if (!msgId) return;
  const set = chatRecalledSet(); set.add(String(msgId));
  try { localStorage.setItem(RECALL_KEY, JSON.stringify([...set].slice(-500))); } catch { /* 存储满就算了 */ }
}

/** 会话元数据 + 未读：账本无这些字段，用 localStorage 持久化（对齐锅巴） */
const CHAT_META_KEY = 'qqbot_chat_meta';
function chatMeta() { try { return JSON.parse(localStorage.getItem(CHAT_META_KEY) || '{}'); } catch { return {}; } }
function chatSaveMeta(key, patch) {
  const all = chatMeta();
  all[key] = { ...(all[key] || {}), ...patch };
  try { localStorage.setItem(CHAT_META_KEY, JSON.stringify(all)); } catch { /* 存储满就算了 */ }
}
/**
 * 群名本地缓存：后端 groupNames 是磁盘持久化 + 10 分钟 TTL，但新群/冷群
 * 第一次仍要等后台补拉（30 QPM 限流）。前端再记一份，拿到过名字直接用，
 * 首屏不等、不闪短码。
 */
const CHAT_NAME_KEY = 'qqbot_chat_names';
function chatNames() { try { return JSON.parse(localStorage.getItem(CHAT_NAME_KEY) || '{}'); } catch { return {}; } }
function chatRememberName(chatId, name) {
  if (!chatId || !name || String(name) === String(chatId)) return;
  const all = chatNames();
  all[String(chatId)] = String(name);
  try { localStorage.setItem(CHAT_NAME_KEY, JSON.stringify(all)); } catch { /* 存储满就算了 */ }
}
/** 会话时间：当天 HH:mm，跨天 M-DD（对齐锅巴） */
function chatShortTime(at) {
  if (!at) return '';
  const d = new Date(Number(at));
  const now = new Date();
  const sameDay = d.getFullYear() === now.getFullYear() && d.getMonth() === now.getMonth() && d.getDate() === now.getDate();
  return sameDay
    ? d.toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit' })
    : `${d.getMonth() + 1}-${String(d.getDate()).padStart(2, '0')}`;
}

/**
 * 消息时间：**每条消息下面都显示**（不再靠分组藏起来）。
 *
 * 以前「同人 5 分钟内」的连续分组会把时间 `display:none` 掉，只有 hover
 * 才冒出来——一个人连发几条时，后面几条完全看不出是什么时候发的。
 *
 * 格式按「离现在多远」收敛，避免每行都挂一长串日期：
 *   · 当天        → `23:31:05`
 *   · 今年其它天   → `12-01 23:31:05`
 *   · 往年        → `2025-12-01 23:31:05`
 * 精确到秒是故意的：同一分钟连发几条时，只有秒能分出先后。
 */
function chatMsgTimeText(at) {
  const t = Number(at) || 0;
  if (!t) return '';
  const d = new Date(t);
  const p = (n) => String(n).padStart(2, '0');
  const hms = `${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}`;
  const md = `${p(d.getMonth() + 1)}-${p(d.getDate())}`;
  const now = new Date();
  if (d.toDateString() === now.toDateString()) return hms;
  if (d.getFullYear() === now.getFullYear()) return `${md} ${hms}`;
  return `${d.getFullYear()}-${md} ${hms}`;
}

function chatSessionKey(s) {
  return `${s?.kind || chat.kind}:${s?.chatId || ''}`;
}

async function chatLoadSessions() {
  /**
   * 等 CURRENT_BOT 就绪：启动阶段 activateTab('chat') 会在 loadBots() 之前跑，
   * 那时不带 bot 参数打 stats → 后端选错 runtime → 空列表。
   * 最多等 2 秒（loadBots 正常几百 ms），超时就照旧发，别把面板卡死。
   */
  for (let i = 0; i < 20 && !CURRENT_BOT; i++) await new Promise((r) => setTimeout(r, 100));
  /** 序号保护：快速切群聊/私聊时，旧请求的结果不能覆盖新列表 */
  const mySeq = ++chat.sessionsSeq;
  const wantedKind = chat.kind;
  try {
    /** fast=1 跳过群名补名的最多 2.5 秒等待，聊天页先显示、后台慢慢补名字 */
    const st = await api('/api/ledger/stats?fast=1');
    if (mySeq !== chat.sessionsSeq || wantedKind !== chat.kind) return;
    /** 后端 /api/ledger/stats 返回的是 byChat，字段是 rows / newestAt / name（后端补的群名） */
    const raw = Array.isArray(st?.byChat) ? st.byChat : [];
    const kw = String($('#chatSearch')?.value || '').trim().toLowerCase();
    /** 关键词时补一次消息全文搜索（后端 /api/ledger/search 现成的） */
    let hitIds = null;
    if (kw) {
      try {
        const sr = await api(`/api/ledger/search?q=${encodeURIComponent(kw)}&limit=100`);
        hitIds = new Set((Array.isArray(sr?.items) ? sr.items : []).map((x) => String(x?.chatId || '')));
      } catch { /* 搜索失败就只按名字过滤 */ }
    }
    const meta = chatMeta();
    chat.sessions = raw
      .filter((s) => String(s?.kind || '') === chat.kind || (!s?.kind && chat.kind === 'group'))
      .filter((s) => !meta[chatSessionKey({ kind: chat.kind, chatId: s?.chatId })]?.blocked)
      .filter((s) => !kw || String(s?.name || s?.chatId || s?.lastContent || '').toLowerCase().includes(kw)
        || (hitIds && hitIds.has(String(s?.chatId))))
      .map((s) => {
        const key = chatSessionKey({ kind: chat.kind, chatId: s?.chatId });
        const m = meta[key] || {};
        return {
          kind: chat.kind,
          chatId: String(s?.chatId ?? ''),
          /** 名字优先级：手动备注 > 后端补名 > 本地缓存 > 短码 */
          name: String(m.note || s?.name || chatNames()[String(s?.chatId)] || s?.chatId || '').slice(0, 40),
          count: Number(s?.rows) || 0,
          last: String(s?.lastContent || `${Number(s?.rows) || 0} 条消息`),
          at: Number(s?.newestAt || 0),
          pinned: Boolean(m.pinned ?? s?.pinned),
          time: chatShortTime(s?.newestAt),
        };
      })
      .sort((a, b) => (Number(b.pinned) - Number(a.pinned)) || (b.at - a.at));
    /** 未读从 localStorage 恢复（刷新不丢） */
    chat.unread = new Map(Object.entries(meta).filter(([, v]) => Number(v?.unread) > 0)
      .map(([k, v]) => [k, Number(v.unread)]));
    /** 后端补到名字就记进本地缓存，下次首屏直接用 */
    for (const s of raw) if (s?.name && String(s.name) !== String(s.chatId)) chatRememberName(s.chatId, s.name);
    chatPaintSessions();
  } catch (e) {
    const box = $('#chatSessions');
    if (box) box.innerHTML = `<div class="empty">加载失败：${escapeHtml(errText(e))}</div>`;
  } finally {
    /** 兜底：列表还停在「加载中」占位时用已有数据重绘，避免并发路径卡住 */
    const box = $('#chatSessions');
    if (box && box.textContent.trim() === '加载中…') chatPaintSessions();
  }
}

/** 会话右键菜单：置顶 / 改备注 / 查群信息 / 拉黑（对齐锅巴；元数据存 localStorage） */
function chatSessionMenu(ev, s) {
  const key = chatSessionKey(s);
  const m = chatMeta()[key] || {};
  const items = [
    { label: m.pinned ? '取消置顶' : '置顶会话', act: 'pin' },
    { label: m.note ? '修改备注' : '设置备注', act: 'note' },
    { label: '查看会话信息', act: 'info' },
    { label: m.blocked ? '取消拉黑' : '拉黑会话', act: 'block', danger: true },
  ];
  const menu = $('#chatMenu');
  if (!menu) return;
  menu.innerHTML = items.map((x) => `<button type="button" data-act="${x.act}" data-key="${escapeHtml(key)}" class="${x.danger ? 'danger' : ''}">${x.label}</button>`).join('');
  menu.dataset.kind = 'session';
  menu.hidden = false;
  menu.style.left = '0px'; menu.style.top = '0px';
  const mw = menu.offsetWidth || 180, mh = menu.offsetHeight || 160;
  menu.style.left = `${Math.max(0, Math.min(ev.clientX, innerWidth - mw - 4))}px`;
  menu.style.top = `${Math.max(0, Math.min(ev.clientY, innerHeight - mh - 4))}px`;
  menu.querySelectorAll('[data-act]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      chatCloseMenu();
      await chatSessionMenuAction(btn.dataset.act, btn.dataset.key);
    });
  });
  setTimeout(() => document.addEventListener('click', chatCloseMenu, { once: true }), 0);
}
async function chatSessionMenuAction(act, key) {
  const s = chat.sessions.find((x) => chatSessionKey(x) === key);
  if (!s) return;
  const m = chatMeta()[key] || {};
  if (act === 'pin') { chatSaveMeta(key, { pinned: !m.pinned }); toast(m.pinned ? '已取消置顶' : '已置顶', 'ok'); }
  else if (act === 'note') {
    const note = prompt('备注（留空清除）', m.note || s.name || '');
    if (note !== null) { chatSaveMeta(key, { note: note.trim() }); toast('备注已保存', 'ok'); }
  }
  else if (act === 'info') {
    toast(`${s.name} · ${s.count} 条消息 · ${new Date(s.at).toLocaleString('zh-CN')}`, 'ok');
  }
  else if (act === 'block') {
    chatSaveMeta(key, { blocked: !m.blocked });
    toast(m.blocked ? '已取消拉黑' : '已拉黑（仅在面板隐藏，重启可恢复）', 'ok');
  }
  await chatLoadSessions();
}

function chatPaintSessions() {
  const box = $('#chatSessions');
  if (!box) return;
  if (!chat.sessions.length) {
    box.innerHTML = '<div class="empty">还没有会话记录</div>';
    return;
  }
  box.innerHTML = chat.sessions.map((s) => {
    const key = chatSessionKey(s);
    const unread = Number(chat.unread.get(key) || 0);
    const active = chat.current && chatSessionKey(chat.current) === key;
    const icon = chat.kind === 'group' ? '群' : '友';
    const time = s.at ? new Date(Number(s.at)).toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit' }) : '';
    return `<button type="button" class="chat-session${active ? ' active' : ''}" data-key="${escapeHtml(key)}">
      <span class="chat-session-avatar">${icon}${unread ? `<span class="chat-unread">${unread > 99 ? '99+' : unread}</span>` : ''}</span>
      <span class="chat-session-texts">
        <span class="chat-session-title">
          ${s.pinned ? '<span class="chat-session-pin">置顶</span>' : ''}
          <span class="chat-session-name">${escapeHtml(s.name)}</span>
          <span class="chat-session-time">${escapeHtml(s.time || time)}</span>
        </span>
        <span class="chat-session-sum-row">
          <span class="chat-session-sum">${escapeHtml(s.last || '（无文字）')}</span>
        </span>
      </span>
    </button>`;
  }).join('');
  box.querySelectorAll('.chat-session').forEach((el) => {
    el.addEventListener('click', () => {
      const s = chat.sessions.find((x) => chatSessionKey(x) === el.dataset.key);
      if (s) chatOpenSession(s);
    });
    el.addEventListener('contextmenu', (e) => {
      e.preventDefault();
      const s = chat.sessions.find((x) => chatSessionKey(x) === el.dataset.key);
      if (s) chatSessionMenu(e, s);
    });
  });
}

async function chatOpenSession(s, { keepScroll = false } = {}) {
  /**
   * 先把旧会话「当时的最新消息」记成分界线，再切走。
   * 同一个会话重新打开（刷新/重复点击）不能记——否则断点被冲成最新，
   * 「N 条新消息」永远出不来。
   */
  if (!chat.current || chatSessionKey(chat.current) !== chatSessionKey(s)) chatMarkSeen();
  chat.historySeq += 1;   // 让在途的旧请求失效，避免覆盖新会话
  chat.current = s;
  chat.msgs = [];
  chat.vstart = null;     // 换会话重置：跟随最新
  chat.avgH = 0;
  chat.hasMore = false;
  chat.quote = null;
  /** 转发卡片的展开状态是上一个会话的，切走就清空（key 里带消息 key，不清也不会串） */
  chat.forwardOpen.clear();
  /** 分界线状态属于上一个会话，切走就清空 */
  chat.newSince = 0;
  chat.newCount = 0;
  chat.splitKey = null;
  chat.splitOver = false;
  chat.unread.set(chatSessionKey(s), 0);
  chatSaveMeta(chatSessionKey(s), { unread: 0 });
  $('#chatTitle') && ($('#chatTitle').textContent = s.name);
  $('#chatHead') && ($('#chatHead').hidden = false);
  $('#chatComposer') && ($('#chatComposer').hidden = false);
  $('#chatEmpty') && ($('#chatEmpty').hidden = true);
  $('#chatSide')?.closest('.chat-body')?.classList.add('chat-detail');
  $('#chatQuote') && ($('#chatQuote').hidden = true);
  chatPaintSessions();
  await chatLoadHistory({ reset: true, keepScroll });
  /**
   * 进入会话一律到最新（对齐 QQ）——以前会停在上次的位置，
   * 让人以为「没收到新消息」。断点靠下面的 pill 找回来。
   */
  if (!keepScroll) chatScrollToLatest();
  chatApplySeenSplit();
}

/**
 * 「查询」「账本」的结果行点一下就跳到聊天页那条消息。
 *
 * 以前搜到一条只能看到一行文本：想看上下文得自己切到聊天页、找到会话、
 * 再凭时间一路往上翻——搜到了等于没搜到。这里一次点到位：
 * 切页 → 切群聊/私聊 → 打开会话 → 翻到那条 → 高亮一下。
 *
 * 目标消息可能远早于「最近 50 条」，所以要按 `hasMore` 往前补页；
 * 但**必须设上限**：一年前的记录最多补 CHAT_JUMP_MAX_PAGES 页，
 * 补不到就老实说「这条太早」，不能把面板拖死。
 */
const CHAT_JUMP_MAX_PAGES = 12;

async function openChatAt({ kind = 'group', chatId = '', seq = 0, name = '' } = {}) {
  const id = String(chatId ?? '').trim();
  if (!id) return;
  const wantSeq = Number(seq) || 0;
  const wantKind = String(kind ?? '') === 'c2c' ? 'c2c' : 'group';

  activateTab('chat');
  /**
   * activateTab 里聊天的初始化走 `setTimeout(0)`（那时 chat 常量才存在），
   * 它结尾会 `chatScrollToLatest()` 把位置贴到底——必须等它跑完再跳，
   * 否则刚跳过去就被贴回底部。两个 tick 兜住 rAF 之前的时序。
   */
  await new Promise((r) => setTimeout(r, 0));
  await new Promise((r) => requestAnimationFrame(r));

  if (chat.kind !== wantKind) {
    /** 复用群聊/私聊切换的那套状态清理，避免把上一个会话的消息带过来 */
    const btn = $(`.chat-kind[data-kind="${wantKind}"]`);
    chat.kind = wantKind;
    $$('.chat-kind').forEach((x) => x.classList.toggle('active', x === btn));
    chat.current = null;
    chat.msgs = [];
    $('#chatTitle') && ($('#chatTitle').textContent = '');
    $('#chatComposer') && ($('#chatComposer').hidden = true);
    $('#chatHead') && ($('#chatHead').hidden = true);
    $('#chatEmpty') && ($('#chatEmpty').hidden = false);
    $('#tab-chat')?.querySelector('.chat-body')?.classList.remove('chat-detail');
  }

  await chatLoadSessions();
  /**
   * 会话列表只覆盖「有记录且没过期」的会话；搜到的很老会话可能不在里面，
   * 这时现造一个——`chatOpenSession` 只用到 kind / chatId / name 三个字段。
   */
  const sess = chat.sessions.find((x) => String(x?.chatId) === id)
    ?? { kind: wantKind, chatId: id, name: String(name || id).slice(0, 40), count: 0, last: '', at: 0, pinned: false, time: '' };
  await chatOpenSession(sess);
  if (!wantSeq) return;

  /** 目标不在最近这批里就往前补页；`chatLoadHistory` 会 prepend 并重绘 */
  const findIdx = () => chat.msgs.findIndex((m) => Number(m?.seq) === wantSeq);
  let idx = findIdx();
  let pages = 0;
  while (idx < 0 && chat.hasMore && pages < CHAT_JUMP_MAX_PAGES) {
    await chatLoadHistory();
    pages += 1;
    idx = findIdx();
  }
  if (idx < 0) {
    toast(`这条消息太早，只加载到 ${chat.msgs.length} 条，没能定位`, 'warn');
    return;
  }

  const box = $('#chatMsgs');
  if (!box) return;
  const key = chatMsgKey(chat.msgs[idx]);
  chat.follow = false;
  chat.newCount = 0;
  /**
   * 目标可能不在当前虚拟窗口里（大会话只渲染 80 条）：先把窗口挪过去再滚。
   * 落点放屏幕正中，别贴到最顶——`scrollTop < 40` 会触发「继续往前加载」，
   * 一进页面就自己翻历史，会让人以为跳错了地方。
   */
  const place = () => {
    const el = box.querySelector(`.chat-msg[data-key="${CSS.escape(key)}"]`);
    if (!el) return null;
    box.scrollTop += el.getBoundingClientRect().top - box.getBoundingClientRect().top
      - Math.round((box.clientHeight - el.offsetHeight) / 2);
    return el;
  };
  let el = place();
  if (!el) {
    chat.vstart = Math.max(0, Math.min(idx - Math.floor(CHAT_VWIN / 3), Math.max(0, chat.msgs.length - CHAT_VWIN)));
    chatPaintMsgs();
    await new Promise((r) => requestAnimationFrame(r));
    el = place();
  }
  chatPaintNewTip();
  if (!el) return;
  /** 高亮两秒：翻过来一眼能认出是哪条，不用再数时间。复用引用跳转那套 `chat-hit` */
  el.classList.add('chat-hit');
  setTimeout(() => el.classList.remove('chat-hit'), 2200);
}

/** 结果表整行可点：事件委托，翻页新插入的行不用重新绑 */
function bindJumpRows(sel) {
  $(sel)?.addEventListener('click', (e) => {
    /** 表格行是 `tr[data-chat]`，统计页的排行是 `div.stat-row[data-chat]` */
    const tr = e.target?.closest?.('tr[data-chat], .stat-row[data-chat]');
    if (!tr || !tr.dataset.chat) return;
    /** 点「重试」这类行内按钮时不跳转，让按钮自己的 handler 干活 */
    if (e.target.closest('button, a')) return;
    /** 点了「可复制」单元格：复制优先，别顺手跳页（document 上的复制监听比这里晚，拦不住） */
    if (e.target.closest('td[data-copy]')) return;
    openChatAt({
      kind: tr.dataset.kind,
      chatId: tr.dataset.chat,
      seq: tr.dataset.seq,
      name: tr.dataset.name,
    }).catch((err) => toast(`跳转失败：${errText(err)}`, 'error'));
  });
}
bindJumpRows('#srchRows');
bindJumpRows('#ledgerRows');
bindJumpRows('#statsTopChats');

/**
 * 单元格点了就复制。
 *
 * 面板里到处是 openid、群号、请求 ID 这类长串：显示时截断成 `abc123…`，
 * 想拿去别处用只能手动选中——而这些格子往往还是表格里的，一拖就串行。
 * 约定：`<td data-copy="完整值">` 单击写剪贴板，`title` 里挂完整值备查。
 */
document.addEventListener('click', async (e) => {
  const cell = e.target?.closest?.('td[data-copy]');
  if (!cell) return;
  const v = String(cell.dataset.copy || '');
  if (!v) return;
  const ok = await copyToClipboard(v);
  toast(ok ? '已复制' : '复制失败，请手动选中', ok ? 'ok' : 'error');
});

async function chatLoadHistory({ reset = false, keepScroll = false } = {}) {
  if (!chat.current) return;
  /**
   * 翻页防重入：滚到顶部时 scroll 每帧都会触发一次，
   * 不拦的话一次滑动能并发好几个请求（响应还会被序号丢弃，纯浪费）。
   * reset（切会话/刷新）必须能打断，所以只拦非 reset。
   */
  if (!reset && chat.loadingHistory) return;
  if (!reset) chat.loadingHistory = true;
  /** 每次请求拿一个序号；响应回来时若会话已换/有更新的请求，直接丢弃旧结果 */
  const mySeq = ++chat.historySeq;
  const wantedChatId = String(chat.current.chatId);
  const box = $('#chatMsgs');
  const prevTop = box?.scrollTop || 0;
  const prevHeight = box?.scrollHeight || 0;
  try {
    /** 只用账本真 seq（正数），SSE 伪 seq 是负数，不能当翻页游标 */
    const realSeqs = !reset ? chat.msgs.map((m) => Number(m?.seq) || 0).filter((n) => n > 0) : [];
    const beforeSeq = realSeqs.length ? Math.min(...realSeqs) : 0;
    const d = await api(`/api/ledger/chat?chatId=${encodeURIComponent(wantedChatId)}&limit=50${beforeSeq ? `&beforeSeq=${beforeSeq}` : ''}`);
    if (mySeq !== chat.historySeq || String(chat.current?.chatId) !== wantedChatId) return;
    const incoming = Array.isArray(d?.items) ? d.items : [];
    chat.hasMore = Boolean(d?.hasMore);
    if (reset) chat.msgs = incoming;
    else {
      const seen = new Set(chat.msgs.map((m) => m.msgId || m.seq));
      chat.msgs = [...incoming.filter((m) => !seen.has(m.msgId || m.seq)), ...chat.msgs];
    }
    chatRefreshLastMsgId();
    chatPaintMsgs();
    await new Promise((r) => requestAnimationFrame(r));
    if (box) {
      if (reset) box.scrollTop = box.scrollHeight;
      else if (keepScroll) box.scrollTop = prevTop + (box.scrollHeight - prevHeight);
    }
    const notes = $('#chatNotes');
    if (notes) notes.innerHTML = d?.available === false
      ? '<p class="hint">账本未开启：到「账本」页打开「消息记录」后才有历史。</p>'
      : '';
  } catch (e) {
    toast(`读取历史失败：${errText(e)}`, 'error');
    /** 失败也要给可见提示，不能留一块空白让人以为没加载 */
    const bb = $('#chatMsgs');
    if (bb && !bb.textContent.trim()) {
      bb.innerHTML = `<div class="empty">历史加载失败：${escapeHtml(errText(e))} · <button type="button" class="btn small" id="chatRetry">重试</button></div>`;
      $('#chatRetry')?.addEventListener('click', () => chatLoadHistory({ reset: true }));
    }
  } finally {
    /** 提前 return 的路径（序号失效）也会走到这里，锁一定要释放 */
    if (!reset) chat.loadingHistory = false;
  }
}

function chatMsgKey(m) {
  const id = String(m?.msgId || '').trim();
  if (id) return id;
  /** SSE 入站消息 seq 固定 0，不能拿 seq:0 当 key（多条会被折叠成一条丢消息） */
  const idx = String(m?.msgIdx || '').trim();
  if (idx) return `idx:${idx}`;
  const seq = Number(m?.seq) || 0;
  if (seq) return `seq:${seq}`;
  /** 最后兜底：时间 + 发送者 + 正文摘要，保证不同消息不同 key */
  return `m:${Number(m?.at) || 0}:${String(m?.userId || '')}:${String(m?.content || '').slice(0, 60)}`;
}

/** 取本会话最新一条官方 msgId（自动被动回复用它）；只认别人发的那条，自己发的回自己没意义 */
function chatRefreshLastMsgId() {
  if (!chat.current) return;
  const inbound = chat.msgs.filter((m) => !m?.self && m?.msgId);
  const last = inbound.reduce((a, b) => (Number(b?.at) || 0) > (Number(a?.at) || 0) ? b : a, null);
  chat.current.lastMsgId = last ? String(last.msgId) : '';
}

/**
 * 被动回复用的 `msg_id`：**只能是别人发的消息**。
 *
 * 官方被动回复的 `msg_id` 是「用户发给机器人那条」的官方 id，拿机器人自己发出去
 * 的 id 去回复官方不认。所以：
 *   · 引用的是**别人的**消息 → 用被引用那条（回复关系最准，窗口也按那条算）
 *   · 引用的是**自己的**消息 → 引用关系照旧走 `message_reference`，
 *     被动标识退回本会话最新一条**用户**消息；一条都没有就不带（走主动）
 *
 * 不这么分的话，「引用机器人自己刚说的话」会拿自己的 id 当被动标识，
 * 官方要么报错要么当成主动消息——用户看到的是「引用自己消息发不出去」。
 */
function chatPassiveMsgId() {
  const q = chat.quote;
  if (q?.msgId && !q.self) return String(q.msgId);
  return String(chat.current?.lastMsgId || '');
}

function chatDedupe(list) {
  const seen = new Set();
  const out = [];
  for (const m of list) {
    const k = chatMsgKey(m);
    if (seen.has(k)) continue;
    seen.add(k);
    out.push(m);
  }
  return out.sort((a, b) => (Number(a?.at) || 0) - (Number(b?.at) || 0));
}

/**
 * 给 `refMsgIdx` 补上 `refMsgId`。
 *
 * 引用条要跳转，靠的是被引用那条的**官方 msgId**（`data-ref`）。但两个来源里
 * 只有一个是全的：
 *   · `/api/ledger/chat` 会按 `ref_msg_idx` 反查好 `refMsgId`；
 *   · **SSE 实时推送只带 `refMsgIdx`**（消息序号），没有 `msgId`。
 *
 * 于是刚推过来的消息点引用条就是「被引用的消息不在已加载范围内」——因为
 * `data-ref` 是空串。这里用内存里的消息按 `msgIdx → msgId` 建一次索引补齐。
 *
 * 被引用那条不在内存（更早的页）就补不上，点击时的提示是对的。
 */
function chatLinkRefIds(list) {
  const byIdx = new Map();
  for (const m of list) {
    const idx = String(m?.msgIdx || '').trim();
    const id = String(m?.msgId || '').trim();
    if (idx && id) byIdx.set(idx, id);
  }
  for (const m of list) {
    if (m?.refMsgId) continue;
    const idx = String(m?.refMsgIdx || '').trim();
    if (!idx) continue;
    const id = byIdx.get(idx);
    if (id) m.refMsgId = id;
  }
  return list;
}

/**
 * 合并转发的标题：`[群聊的聊天记录]`、`[张三的聊天记录]`、
 * `[光夜和九尾狐仙 许樱月的聊天记录]` 都是同一类东西。
 *
 * **不能只认「群聊的聊天记录」**：单聊转发过来的标题是「某人 / 某几个人的
 * 聊天记录」，以前那种只匹配群聊的写法会让整条转发退化成一坨纯文本
 * （`=== 消息 1 ===` 直接露在气泡里）。锚在正文开头，避免把普通聊天里
 * 提到「[聊天记录]」的消息也当成转发卡片。
 */
const FORWARD_TITLE_RE = /^\s*\[\s*([^[\]]{0,40}?聊天记录)\s*\]/;

/** 这条消息是不是合并转发（靠标题判，和有没有子消息无关） */
function chatIsForwardText(s) {
  return FORWARD_TITLE_RE.test(String(s || ''));
}

/** 合并转发：默认折叠成卡片，点开显示子消息；支持嵌套转发和图片 */
function chatForwardHtml(el, rawText = '', openKey = '') {
  const children = Array.isArray(el?.children) ? el.children
    : Array.isArray(el?.elements) ? el.elements : [];
  let items = children;
  /** 退化路径：从原始文本切「=== 消息 N ===」，尽力还原可读摘要 */
  if (!items.length && rawText) {
    items = String(rawText).split(/===+\s*消息\s*\d+\s*===+/).slice(1).map((chunk) => {
      let text = String(chunk).trim();
      /**
       * 先把 `[附件N] ... URL:xxx` 整块摘出来（含图片 URL），单独存成附件。
       * 必须先做这步：否则后面的 `[发送者]` 清理会把附件一起吞掉。
       */
      const atts = [];
      const attRe = /\[附件\d+\][\s\S]{0,500}?URL:(https?:\/\/[^\s]+)/g;
      let mm;
      while ((mm = attRe.exec(text)) && atts.length < 6) {
        atts.push({ type: 'image', url: mm[1] });
      }
      text = text.replace(/\[附件\d+\][\s\S]{0,500}?URL:https?:\/\/[^\s]+/g, '').trim();
      /** 发言人在 chunk 末尾 `[发送者] xxx`，取到结尾（但不含换行） */
      const who = /\[发送者\]\s*([^\n]*)$/.exec(text)?.[1]?.trim() || '';
      text = text.replace(/\[发送者\][^\n]*$/g, '').trim();
      /** 去掉固定的 `[消息内容]` 标签，这不是正文 */
      text = text.replace(/^\[消息内容\]\s*/, '').trim();
      return { type: 'text', content: text.slice(0, 2000), author: who ? { name: who } : null, attachments: atts };
    });
    /**
     * **一条消息都没有分隔符**（有的客户端单条转发不带 `=== 消息 1 ===`）。
     * 这时不能摆一个「无可读内容」——把标题剥掉，剩下的整段当唯一一条。
     */
    if (!items.length) {
      const bodyText = String(rawText).replace(FORWARD_TITLE_RE, '').replace(/^\s*\[消息内容\]\s*/, '').trim();
      if (bodyText) items = [{ type: 'text', content: bodyText.slice(0, 4000), author: null, attachments: [] }];
    }
  }
  /**
   * 方案1：官方上报的合并转发常把同一条消息报两遍（正文+图片文件名完全相同，
   * 只有 rkey 签名不同）。按「正文 + 图片文件名」去重，避免展开后看到两条一样的。
   */
  const seenFwd = new Set();
  items = items.filter((c) => {
    const body = String(c?.content ?? '').trim().slice(0, 500);
    const files = (Array.isArray(c?.attachments) ? c.attachments : [])
      .map((a) => String(a?.filename || (a?.url || '').split('fileid=')[1]?.slice(0, 24) || a?.url || ''))
      .join('|');
    const key = `${body}\u0000${files}`;
    if (seenFwd.has(key)) return false;
    seenFwd.add(key);
    return true;
  });
  /** 标题按原文取（单聊转发是「某人的聊天记录」），结构化报文没有就用通用名 */
  const title = String(el?.title || '').trim()
    || (String(rawText || '').match(FORWARD_TITLE_RE)?.[1] || '群聊的聊天记录');
  const summary = items.length
    ? String(items[0]?.content ?? items[0]?.author?.name ?? '').slice(0, 40)
    : String(el?.content ?? '').slice(0, 40);
  /** 每个子消息渲染成一行，图片直接显示 */
  const body = items.map((c, i) => {
    const who = c?.author?.card || c?.author?.name || c?.author?.nickname || '';
    const text = String(c?.content ?? '');
    const imgs = (Array.isArray(c?.attachments) ? c.attachments : [])
      .filter((a) => String(a?.type || a?.contentType || '').startsWith('image') && a?.url)
      .slice(0, 4);
    /** 嵌套转发：展开状态跟外层共用 key 前缀，序号在子层内各自从 0 起 */
    const nested = c?.type === 'chatRecord' ? chatForwardHtml(c, '', openKey ? `${openKey}.${i}` : '') : '';
    return `<div class="chat-forward-item">
      ${who ? `<div class="chat-forward-who">${escapeHtml(who)}</div>` : ''}
      ${text ? `<div class="chat-forward-text">${escapeHtml(text)}</div>` : ''}
      ${imgs.map((a) => `<img class="chat-forward-img" src="${escapeHtml(a.url)}" data-preview="${escapeHtml(a.url)}" data-qq-url="${escapeHtml(a.url)}" alt="图片" loading="lazy" title="点击查看大图">`).join('')}
      ${nested}
    </div>`;
  }).join('');
  return `<details class="chat-forward"${openKey ? ` data-fwd="${escapeHtml(openKey)}"` : ''}${openKey && chat.forwardOpen.has(openKey) ? ' open' : ''}>
    <summary><span class="chat-forward-title">${escapeHtml(title)}</span>
      <span class="chat-forward-sum">${escapeHtml(summary || '查看转发内容')}</span>
      <span class="chat-forward-count">${items.length} 条消息</span>
    </summary>
    <div class="chat-forward-body">${body || '<div class="empty">无可读内容</div>'}</div>
  </details>`;
}

/**
 * @高亮：只把**真实 at**（后端用 \u0001...\u0002 标记）染成蓝色。
 * 正文里手打的 @（#绑定uid、邮箱等）一律不动——以前用正则猜，非真实 @ 被误加粗。
 */
function chatHighlightAt(text) {
  /** 先保护真实 at 标记，换成占位符，避免被后面的通用正则二次处理 */
  const real = [];
  let out = escapeHtml(String(text ?? '')).replace(/\u0001([\s\S]{1,40}?)\u0002/g, (_, who) => {
    real.push(`<span class="chat-at">@${who}</span>`);
    return `\u0000${real.length - 1}\u0000`;
  });
  /**
   * 别人的 at 消息账本没存原始标签（contentRaw 空），只能靠保守特征补染：
   * 行首/空格/标签后的 @ + 中文或字母数字，排除 a@b.com 邮箱和 URL 里的 @。
   */
  out = out.replace(/(^|[\s>])@([\u4e00-\u9fa5A-Za-z0-9_]{1,20})(?=[\s\u3000，。！？、）」]|$)/g,
    (_, pre, who) => `${pre}<span class="chat-at">@${who}</span>`);
  /** 还原真实 at 占位符 */
  return out.replace(/\u0000(\d+)\u0000/g, (_, i) => real[Number(i)] ?? '');
}

/**
 * Ark 卡片渲染。
 *
 * 两种形状都得认：
 *
 *   · **出站 / 官方元素**：`{ template_id, kv: [{key, value, obj}] }`；
 *   · **入站**（`parseArk()` → `safeArk()`）：扁平字段
 *     `{ type, name, prompt, title, desc, url, fields }`，**没有 kv**。
 *
 * 以前只认第一种，于是群里每张卡片（小黑盒 / B 站 / 小程序分享）都渲染成
 * 「Ark 卡片 · 模板 0」加一句「（无内容）」——2026-12-03 主人截图报的就是这个。
 */
function chatArkHtml(ark) {
  if (!ark || typeof ark !== 'object') return '';
  const tpl = Number(ark.template_id) || 0;
  const kv = Array.isArray(ark.kv) ? ark.kv : [];
  /** 只放行 http(s)，挡 `javascript:` 等点击型 XSS */
  const safeUrl = (u) => {
    try {
      const x = new URL(String(u || ''));
      return x.protocol === 'https:' || x.protocol === 'http:' ? x.href : '';
    } catch { return ''; }
  };

  /** 入站：扁平字段，按 QQ 那张分享卡片的样子排（标题 / 描述 / 缩略图 / 来源） */
  if (!kv.length) {
    const f = ark.fields && typeof ark.fields === 'object' ? ark.fields : {};
    const title = String(ark.title || f.title || '').trim();
    const desc = String(ark.desc || f.desc || '').trim();
    const tag = String(f.tag || '').trim();
    const url = safeUrl(ark.url || f.jump_url);
    /** 缩略图：官方 news 模板放在 `preview`，各家的叫法不统一，能认的都认 */
    const pic = safeUrl(f.preview || f.pic || f.pic_url || f.image || '');
    const PIC_KEYS = ['preview', 'pic', 'pic_url', 'image'];
    /** fields 里其它可读字段也排出来，别让信息白白丢掉 */
    const extra = Object.entries(f)
      .filter(([k, v]) => !['title', 'desc', 'tag', 'jump_url', ...PIC_KEYS].includes(k) && typeof v === 'string' && v.trim())
      .map(([k, v]) => `<div class="chat-ark-row"><span class="chat-ark-k">${escapeHtml(k)}</span><span class="chat-ark-v">${escapeHtml(v)}</span></div>`)
      .join('');
    const body = [
      title ? `<div class="chat-card-t">${escapeHtml(title)}</div>` : '',
      desc ? `<div class="chat-card-d">${escapeHtml(desc)}</div>` : '',
      extra,
      tag ? `<div class="chat-card-src">${escapeHtml(tag)}</div>` : '',
    ].join('');
    if (!body) return '';
    /**
     * 对齐 QQ：**整张卡片就是链接**（点哪儿都能跳），不再在下面挂一行裸 URL
     * ——那行长链接比卡片本身还抢眼，而且 QQ 那边从来不显示。
     * `name`（「图文H5」这类内部类型名）也不显示，只留 tag 当来源。
     */
    const thumb = pic
      ? `<img class="chat-card-pic" src="${escapeHtml(pic)}" alt="" loading="lazy" referrerpolicy="no-referrer">`
      : '';
    const cls = 'chat-ark-card chat-card';
    const inner = `<div class="chat-card-row">${thumb}<div class="chat-card-body">${body}</div></div>`;
    return url
      ? `<a class="${cls} chat-card-link" href="${escapeHtml(url)}" target="_blank" rel="noopener noreferrer" title="${escapeHtml(url)}">${inner}</a>`
      : `<div class="${cls}">${inner}</div>`;
  }

  const rows = kv.filter((k) => k?.value || k?.obj).map((k) => {
    let val = escapeHtml(String(k.value ?? ''));
    if (Array.isArray(k?.obj) && k.obj.length) {
      val = k.obj.map((o) => {
        const items = Array.isArray(o?.obj_kv) ? o.obj_kv : [];
        const desc = items.find((x) => x?.key === 'desc')?.value || '';
        const link = items.find((x) => x?.key === 'link')?.value || '';
        const href = safeUrl(link);
        const linkHtml = href
          ? ` <a href="${escapeHtml(href)}" target="_blank" rel="noopener noreferrer">链接</a>`
          : '';
        return `<div class="chat-ark-list-item">${escapeHtml(String(desc))}${linkHtml}</div>`;
      }).join('');
    }
    return `<div class="chat-ark-row"><span class="chat-ark-k">${escapeHtml(String(k.key || ''))}</span><span class="chat-ark-v">${val}</span></div>`;
  }).join('');
  return `<div class="chat-ark-card"><div class="chat-ark-title">Ark 卡片 · 模板 ${tpl}</div>${rows || '<div class="empty">（无内容）</div>'}</div>`;
}

/**
 * 图文卡片（`msg_type=8`）在气泡里的样子。
 *
 * 入站是 `elements[].card`，出站乐观气泡是 `m.tuwenCard`（**不是 `m.card`**——
 * 那个字段是账本里的群名片，拿来判断会把每条消息都画成一张空卡片）。
 */
function chatCardHtml(card) {
  /** 账本里 `card` 可能是群名片字符串，类型不对就当没有 */
  if (!card || typeof card !== 'object') return '';
  const c = card?.content && typeof card.content === 'object' ? card.content : card;
  if (!c || typeof c !== 'object') return '';
  const title = String(c.title || '').trim();
  const desc = String(c.description || '').trim();
  const pic = String(c.pic_url || c.picUrl || '').trim();
  const url = String(c.url || '').trim();
  /** 只放行 http(s)：挡 `javascript:` / `data:` 这类点击型 XSS */
  const safeUrl = (u) => {
    try {
      const x = new URL(u);
      return x.protocol === 'https:' || x.protocol === 'http:' ? x.href : '';
    } catch { return ''; }
  };
  const picSafe = safeUrl(pic);
  const urlSafe = safeUrl(url);
  const thumb = picSafe
    ? `<img class="chat-card-pic" src="${escapeHtml(picSafe)}" alt="" loading="lazy" referrerpolicy="no-referrer">`
    : '';
  const body = [
    title ? `<div class="chat-card-t">${escapeHtml(title)}</div>` : '',
    desc ? `<div class="chat-card-d">${escapeHtml(desc)}</div>` : '',
    urlSafe ? `<a class="chat-card-u" href="${escapeHtml(urlSafe)}" target="_blank" rel="noopener noreferrer">${escapeHtml(urlSafe)}</a>` : '',
  ].join('');
  return `<div class="chat-ark-card chat-card"><div class="chat-ark-title">图文卡片</div><div class="chat-card-row">${thumb}<div class="chat-card-body">${body || '<div class="empty">（无内容）</div>'}</div></div></div>`;
}

function chatBubbleHtml(m) {
  const self = m?.self === true;
  /**
   * 群里显示**群昵称**（card / userName），下面小字补**QQ 全局昵称**（nickname）。
   * 两个一样就只留一行，不然每条消息都重复一遍。
   */
  const groupNick = String(m?.card || m?.userName || '').trim();
  const globalNick = String(m?.nickname || '').trim();
  const name = groupNick || globalNick || m?.userId || '?';
  const nick = globalNick && globalNick !== name ? globalNick : '';
  const recalled = chatIsRecalled(m);
  const parts = [];
  if (m?.refMsgId || m?.quoted) {
    parts.push(`<div class="chat-quote-ref" data-ref="${escapeHtml(String(m.refMsgId || ''))}" title="点击定位被引用的消息">↳ ${escapeHtml(String(m.quoted || m.refMsgId).slice(0, 80))}</div>`);
  }
  /** 撤回：压暗 + 删除线 + 标记（对齐锅巴），状态随账本持久化 */
  if (recalled) parts.push('<div class="chat-recalled-mark">已撤回</div>');

  /**
   * 乐观气泡（刚发出、历史还没拉回来）：卡片内容由 `chatSend` 直接塞在
   * `m.tuwenCard` 上。拉回历史后这个字段不存在，改走 `elements`。
   *
   * **不能用 `m.card`**：那是账本的群名片字段（`authorCard`），
   * 拿它判断会把每条带群名片的消息都渲染成一张空卡片。
   */
  /**
   * 卡片画出来之后，正文里官方给的 `[卡片消息] 图文H5\n摘要: …` 描述就是
   * 重复信息（同一份 title/desc 再来一遍）。`cardDrawn` 用来把它剥掉。
   */
  let cardDrawn = false;
  if (m?.tuwenCard) {
    const h = chatCardHtml(m.tuwenCard);
    if (h) { parts.push(h); cardDrawn = true; }
  }
  if (m?.ark) {
    const h = chatArkHtml(m.ark);
    if (h) { parts.push(h); cardDrawn = true; }
  }

  let text = String(m?.content || '');
  if (cardDrawn && /^\[卡片消息\]/.test(text)) text = '';
  const raw = String(m?.contentRaw || '');
  const els0 = Array.isArray(m?.elements) ? m.elements : [];
  const hasStructuredForward = els0.some((e) => e?.type === 'chatRecord');
  /**
   * 没有结构化 elements 的转发只能靠标题认：`[群聊的聊天记录]` /
   * `[张三的聊天记录]` / `[A和B的聊天记录]` 都算。只认「群聊」会让单聊转发
   * 整条退化成一坨纯文本（`=== 消息 1 ===` 直接露在气泡里）。
   */
  const forwardText = hasStructuredForward
    ? ''
    : (chatIsForwardText(raw) ? raw : (chatIsForwardText(text) ? text : ''));
  /**
   * 账本把图片/表情也转成了占位文字（`[图片]`、`【表情: 惊讶】`），
   * 前端又渲染了 media 图片 → 同一张图显示两遍。剥掉占位符，剩下的正文才显示。
   */
  /**
   * 只有确实有 media 可渲染时才剥占位符——QQ 内置表情（如「【表情: 惊讶】」）
   * 没有 media，剥完就什么都不剩，会误显示成「（无文字内容）」。
   */
  let media = Array.isArray(m?.media) ? m.media : [];

  /**
   * 单张图片的 HTML（下面「按占位符位置插入」和「末尾兜底」两处共用）。
   */
  /**
   * 按账本宽高预留比例：图片加载前就先占好高度，加载完不会把下面的内容顶下去。
   * 「最底下滚动抽搐」很大一部分就是懒加载图高度突变造成的。
   *
   * 关键：输出的是**缩放后的显示尺寸**，不是原始尺寸。
   * 原始尺寸 + `max-height` 只会截高度、不缩宽度 → 竖图被压成方的。
   * 这三个上限要和 style.css 里 `.chat-bubble img` / `.is-long` 保持一致。
   */
  const CHAT_IMG_MAX_W = 340;
  const CHAT_IMG_MAX_H = 340;
  const CHAT_IMG_LONG_H = 440;
  const imgDimAttr = (w, h, maxH) => {
    if (!(w > 0 && h > 0)) return '';
    const scale = Math.min(1, CHAT_IMG_MAX_W / w, (maxH || CHAT_IMG_MAX_H) / h);
    return ` width="${Math.round(w * scale)}" height="${Math.round(h * scale)}"`;
  };
  const imgHtmlOf = (a) => {
    const kind = String(a?.t || a?.type || a?.contentType || a?.mime || '').toLowerCase();
    const url = String(a?.url || '');
    if (!(kind.startsWith('image') || kind === 'image') || !url) return '';
    /**
     * 账本 media 的宽高字段是 w/h（不是 width/height），以前读错永远是 0，
     * 导致长图裁剪和表情包判断全部失效。
     * 表情包没有 subType 字段，用小尺寸（≤120 见方）兜底识别。
     */
    const w = Number(a?.w ?? a?.width) || 0, h = Number(a?.h ?? a?.height) || 0;
    const isSticker = Number(a?.subType ?? a?.sub_type) === 1 || (w > 0 && h > 0 && w <= 120 && h <= 120);
    /** 长图：高度超过宽度 2.6 倍就裁剪 + 点击查看完整提示 */
    const isLong = !isSticker && w > 0 && h > w * 2.6;
    return `<span class="chat-img-wrap is-loading${isLong ? ' is-long' : ''}${isSticker ? ' is-sticker' : ''}">` +
      `<img class="chat-media-img"${imgDimAttr(w, h, isLong ? CHAT_IMG_LONG_H : CHAT_IMG_MAX_H)} src="${escapeHtml(url)}" data-qq-url="${escapeHtml(url)}" data-preview="${escapeHtml(url)}" alt="图片" loading="lazy" title="点击查看大图">` +
      (isLong ? '<span class="chat-img-more">长图 · 点击查看完整</span>' : '') + '</span>';
  };

  /**
   * 按占位符原始位置排正文和图片（对齐 QQ）：
   *   `111【表情: 惊讶】222` → 111 / 图片 / 222，
   * 而不是把占位符剥掉合并成 `111222` 再把图片挪到末尾。
   *
   * 占位符本身就是渲染锚点，跟有没有 media 无关：有图就填图；没图
   * （当时没存档 / 直链过期）就回退成「未留存」块或内置小黄脸，
   * 别只留一个干巴巴的 `[图片]` 字样。
   */
  const PH = /\[图片(?::[^\]]*)?\]|【表情:[^】]*】/g;
  const placeholders = text.match(PH) || [];
  /**
   * 只有「图片类」media 才参与占位符填充——视频/语音/文件混在同条消息里时，
   * 不能被占位符吃掉（它们由下面的主循环按自己的类型渲染）。
   */
  const isImageMedia = (a) => {
    const k = String(a?.t || a?.type || a?.contentType || a?.mime || '').toLowerCase();
    return (k.startsWith('image') || k === 'image') && Boolean(String(a?.url || ''));
  };
  const imageItems = media.filter(isImageMedia);
  if (placeholders.length) {
    const imgs = imageItems.slice();
    /** 已经填进占位符的图片，主循环要跳过（但视频/语音/文件照常渲染） */
    const used = new Set();
    let cursor = 0;
    PH.lastIndex = 0;
    let m2;
    /**
     * 行内流：文字和表情回退必须落在**同一个** block 里。
     *
     * `.chat-bubble > .chat-text` 是 `display:block`。以前每个 `【表情: x】`
     * 各自包一层 chat-text，于是 `私发就好了【表情】【表情】` 被拆成三行，
     * 两个表情竖着排（QQ 里是横排）。现在攒进一个 flow，遇到图片才断开。
     */
    let flow = [];
    const flushFlow = () => {
      if (!flow.length) return;
      const html = flow.join('');
      flow = [];
      parts.push(`<span class="chat-text${recalled ? ' is-recalled' : ''}">${html}</span>`);
    };
    const pushFlow = (chunk) => {
      if (forwardText) return;
      const t = String(chunk || '').trim();
      if (t) flow.push(chatRenderInlineFaces(chatHighlightAt(t)));
    };
    while ((m2 = PH.exec(text)) !== null) {
      pushFlow(text.slice(cursor, m2.index));
      /** 图比占位符少时，后面的占位符不能凭空消失：
       *  `【表情: 名字】` 回退成内置小黄脸图，`[图片]` 回退成「未留存」占位块 */
      const a = imgs.shift();
      const html = a ? imgHtmlOf(a) : '';
      if (html) {
        flushFlow();
        parts.push(html);
        used.add(a);
      } else if (/^【表情/.test(m2[0])) {
        /** 名字在表里就染成小黄脸；不在表里时原样保留文字，不能吞掉 */
        flow.push(chatRenderInlineFaces(escapeHtml(m2[0])));
      } else if (/^\[图片/.test(m2[0])) {
        flushFlow();
        parts.push('<span class="chat-img-wrap is-lost" title="这张图发送时没有存档，原始链接也已过期"></span>');
      }
      cursor = m2.index + m2[0].length;
    }
    pushFlow(text.slice(cursor));
    flushFlow();
    /** 多出来的图片跟在文字后面 */
    for (const a of imgs) { const html = imgHtmlOf(a); if (html) { parts.push(html); used.add(a); } }
    /** 只跳过已渲染的图片；视频/语音/文件仍由主循环处理（不改原数组） */
    media = media.filter((a) => !used.has(a));
  } else if (!forwardText && text) {
    /** 没有占位符的纯文字：`【表情: 名字】` 之类由 chatRenderInlineFaces 兜底 */
    parts.push(`<span class="chat-text${recalled ? ' is-recalled' : ''}">${chatRenderInlineFaces(chatHighlightAt(text))}</span>`);
  }

  /** 各类消息段：图片放大 / 视频 / 语音 / 文件（按占位符渲染过的图片已从 media 移除） */
  for (const a of media) {
    const kind = String(a?.t || a?.type || a?.contentType || a?.mime || '').toLowerCase();
    const url = String(a?.url || '');
    const fname = String(a?.filename || a?.file || '');
    const size = Number(a?.size) || 0;
    const sizeText = size ? ` · ${size >= 1048576 ? `${(size / 1048576).toFixed(1)}MB` : `${Math.round(size / 1024)}KB`}` : '';
    if (kind.startsWith('image') || kind === 'image') {
      if (url) {
        /**
         * 账本 media 的宽高字段是 w/h（不是 width/height），以前读错永远是 0，
         * 导致长图裁剪和表情包判断全部失效。
         * 表情包没有 subType 字段，用小尺寸（≤120 见方）兜底识别。
         */
        const w = Number(a?.w ?? a?.width) || 0, h = Number(a?.h ?? a?.height) || 0;
        const isSticker = Number(a?.subType ?? a?.sub_type) === 1 || (w > 0 && h > 0 && w <= 120 && h <= 120);
        /** 长图：高度超过宽度 2.6 倍就裁剪 + 点击查看完整提示 */
        const isLong = !isSticker && w > 0 && h > w * 2.6;
        parts.push(`<span class="chat-img-wrap is-loading${isLong ? ' is-long' : ''}${isSticker ? ' is-sticker' : ''}">` +
          `<img class="chat-media-img"${imgDimAttr(w, h, isLong ? CHAT_IMG_LONG_H : CHAT_IMG_MAX_H)} src="${escapeHtml(url)}" data-qq-url="${escapeHtml(url)}" data-preview="${escapeHtml(url)}" alt="图片" loading="lazy" title="点击查看大图">` +
          (isLong ? '<span class="chat-img-more">长图 · 点击查看完整</span>' : '') + '</span>');
      }
    } else if (kind.startsWith('video') || kind === 'video') {
      parts.push(url ? `<video class="chat-video" src="${escapeHtml(url)}" controls preload="metadata"></video>` : `<span class="chat-file">[视频] ${escapeHtml(fname)}</span>`);
    } else if (kind.startsWith('audio') || kind === 'audio' || a?.wavUrl) {
      const src = String(a?.wavUrl || url || '');
      const asr = String(a?.asrText || '');
      parts.push(src ? `<div class="chat-audio"><audio controls preload="metadata" src="${escapeHtml(src)}"></audio>${asr ? `<div class="chat-asr">${escapeHtml(asr)}</div>` : ''}</div>` : `<span class="chat-file">[语音]</span>`);
    } else if (url || fname) {
      parts.push(`<div class="chat-file"><span class="chat-file-ico">文</span><a href="${escapeHtml(url || '#')}" target="_blank" rel="noopener" download>${escapeHtml(fname || '文件')}</a>${sizeText}</div>`);
    }
  }

  let hasForward = false;
  /**
   * 转发卡片的展开状态要跨重绘保留：key = `消息 key:第几个转发`。
   * 一条消息里可能有多个转发（正文夹着好几个 chatRecord），所以带序号。
   */
  const fwdKey = chatMsgKey(m);
  let fwdIdx = 0;
  for (const e of els0) {
    if (e?.type === 'chatRecord') { hasForward = true; parts.push(chatForwardHtml(e, '', `${fwdKey}:${fwdIdx++}`)); }
    /** Ark 卡片：elements 里带 ark 字段 */
    if (e?.ark) parts.push(chatArkHtml(e.ark));
    /** 图文卡片（msg_type=8）：elements 里带 card 字段 */
    if (e?.card) parts.push(chatCardHtml(e.card));
  }
  if (forwardText) parts.push(chatForwardHtml(null, forwardText, `${fwdKey}:${fwdIdx++}`));
  if (!parts.length) parts.push('<span class="chat-text">（无文字内容）</span>');

  const initial = escapeHtml(String(name).slice(0, 1));
  const uid = escapeHtml(m?.userId || '');
  const avatar = m?.avatar
    ? `<img class="chat-avatar" src="${escapeHtml(m.avatar)}" alt="" data-user="${uid}" data-initial="${initial}">`
    : `<button type="button" class="chat-avatar" data-user="${uid}">${initial}</button>`;
  /** 跨天日期分隔（对齐锅巴 dateFlags）：和上一条不是同一天就插一条日期 */
  let dayMark = '';
  /**
   * 连续消息分组（对齐 Rocket.Chat isMessageSequential）：
   * 同一个人、5 分钟内、不跨天 → 后续消息隐藏头像和昵称，只留气泡，
   * 避免一个人连发几条时头像重复刷屏。
   */
  let seq = false;
  if (m?.at) {
    const idx = chat.msgs.indexOf(m);
    const prev = idx > 0 ? chat.msgs[idx - 1] : null;
    const d = new Date(Number(m.at));
    const sameDay = prev?.at && new Date(Number(prev.at)).toDateString() === d.toDateString();
    if (!sameDay) dayMark = `<div class="chat-day-mark">${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}</div>`;
    /** 撤回/系统消息不参与合并，避免把不同性质的消息拼成一组 */
    seq = Boolean(
      prev
      && sameDay
      && !recalled && !chatIsRecalled(prev)
      && Boolean(prev.self) === Boolean(self)
      && String(prev.userId || '') === String(m.userId || '')
      && Number(m.at) - Number(prev.at) < 5 * 60 * 1000,
    );
  }
  return `${dayMark}<div class="chat-msg${self ? ' self' : ''}${recalled ? ' recalled' : ''}${seq ? ' seq' : ''}" data-key="${escapeHtml(chatMsgKey(m))}">
    ${avatar}
    <div class="chat-bubble-wrap">
      <div class="chat-sender">${escapeHtml(name)}${
        nick && nick !== name ? `<span class="chat-sender-nick">${escapeHtml(nick)}</span>` : ''
      }</div>
      <div class="chat-bubble${m?.pending ? ' is-pending' : ''}${m?.failed ? ' is-failed' : ''}" data-msg="${escapeHtml(chatMsgKey(m))}">${parts.join('')}</div>
      <div class="chat-msg-time">${chatMsgTimeText(m?.at)}${
        m?.pending ? ' · <span class="chat-send-state">发送中…</span>' : ''
      }${m?.failed ? ` · <span class="chat-send-state is-err">发送失败 <button type="button" class="btn small" data-retry="${escapeHtml(String(m.clientId || ''))}">重试</button></span>` : ''
      }</div>
    </div>
  </div>`;
}

/**
 * 转发消息里的图片是 QQ 直链（rkey 会过期 + 防盗链），浏览器直接加载会破图。
 * 按需把它们缓存到本地账本媒体目录，成功就换成代理 URL（长期有效）。
 * 只在聊天页看图时触发，不做无差别全量存。
 */
/** 已缓存的直链集合（内存级，DOM 重建也不丢）——避免每次重绘重复 POST */
const chatCachedUrls = new Set();
async function chatCacheForwardImages() {
  const imgs = [...document.querySelectorAll('#chatMsgs img[data-qq-url]')];
  for (const img of imgs) {
    const url = img.dataset.qqUrl || '';
    /** 只缓存 QQ 官方图片域；不用正则，避免转义地狱 */
    if (!url.startsWith('https://multimedia.nt.qq.com.cn/')) continue;
    if (chatCachedUrls.has(url)) continue;
    chatCachedUrls.add(url);
    try {
      const r = await api('/api/ledger/media/cache', {
        method: 'POST',
        body: JSON.stringify({ url, bot: CURRENT_BOT }),
      });
      if (r?.ok && r?.url) img.src = r.url;
    } catch { /* 缓存失败就保留原直链 */ }
  }
}

/**
 * 虚拟滚动：DOM 只渲染最近 VWIN 条，更早的用顶部 spacer 撑高。
 * 滚到顶时把窗口往前推一屏（vstart -= VWIN），并补偿 scrollTop。
 * 消息不多时（<= VWIN*2）不启用，行为与以前一致。
 */
const CHAT_VWIN = 80;

/**
 * 重绘前抓「视口顶部第一条消息」当锚点。
 * 全量重绘（innerHTML 换掉）后 scrollTop 失去参照，图片高度一变就整体上跳/下跳，
 * 表现就是「在最底下滚动时抽搐」。按锚点还原偏移才是稳的。
 */
function chatCaptureAnchor(box) {
  if (!box) return null;
  const boxTop = box.getBoundingClientRect().top;
  for (const el of box.querySelectorAll('.chat-msg')) {
    const r = el.getBoundingClientRect();
    if (r.bottom > boxTop + 1) return { key: el.dataset.key || '', offset: r.top - boxTop };
  }
  return null;
}

/** 按锚点把滚动位置还原（元素已被移出窗口时不动，交给 follow 逻辑） */
function chatRestoreAnchor(box, anchor) {
  if (!box || !anchor || !anchor.key) return;
  const el = box.querySelector(`.chat-msg[data-key="${CSS.escape(anchor.key)}"]`);
  if (!el) return;
  const delta = el.getBoundingClientRect().top - box.getBoundingClientRect().top - anchor.offset;
  if (Math.abs(delta) > 0.5) box.scrollTop += delta;
}

/** 滚到最新（进入会话 / 点「新消息」按钮）：关掉虚拟窗口，跟随最新 */
function chatScrollToLatest() {
  const box = $('#chatMsgs');
  if (!box) return;
  chat.follow = true;
  chat.vstart = null;
  chat.newCount = 0;
  box.scrollTop = box.scrollHeight;
  /**
   * 图片是懒加载的，这一刻的 scrollHeight 还不是最终高度。
   * 补两帧再贴一次，避免「滚到底了但还差一截」。
   */
  const pin = () => { if (chat.follow && box.isConnected) box.scrollTop = box.scrollHeight; };
  requestAnimationFrame(pin);
  setTimeout(pin, 120);
  chatPaintNewTip();
}

/** 新消息达到这个条数才浮 pill——太少就别打扰，直接看最新 */
const CHAT_NEW_MIN = 10;
const CHAT_SEEN_KEY = 'chatSeen';

/** 本会话最后一条**真 seq**（SSE 伪序号是负数，不能当分界线） */
function chatLastRealSeq() {
  for (let i = chat.msgs.length - 1; i >= 0; i -= 1) {
    const n = Number(chat.msgs[i]?.seq) || 0;
    if (n > 0) return n;
  }
  return 0;
}

function chatSaveSeen() {
  try {
    const obj = {};
    let n = 0;
    for (const [k, v] of chat.seen) {
      if (n >= 200) break;   // 会话太多就截断，分界线只是便利功能
      obj[k] = v;
      n += 1;
    }
    localStorage.setItem(CHAT_SEEN_KEY, JSON.stringify(obj));
  } catch { /* 存不下不影响主流程 */ }
}

function chatLoadSeen() {
  try {
    const raw = localStorage.getItem(CHAT_SEEN_KEY);
    const obj = raw ? JSON.parse(raw) : null;
    if (!obj || typeof obj !== 'object') return;
    for (const [k, v] of Object.entries(obj)) {
      const n = Number(v) || 0;
      if (n > 0) chat.seen.set(k, n);
    }
  } catch { /* 脏数据忽略 */ }
}

/**
 * 记下「现在的最新消息」当分界线（离开会话 / 切页签 / 页面隐藏时调用）。
 * 注意记的是最后一条消息，不是视口位置——用户要的是 QQ 那种「从哪开始是新消息」。
 */
function chatMarkSeen() {
  if (!chat.current) return;
  const seq = chatLastRealSeq();
  if (!seq) return;
  chat.seen.set(chatSessionKey(chat.current), seq);
  chatSaveSeen();
}

/** 在当前已加载的消息里找分界线（不在本页时返回 over=true） */
function chatFindSplit() {
  if (!chat.current) return null;
  const seen = Number(chat.seen.get(chatSessionKey(chat.current))) || 0;
  if (!seen) return null;
  const idx = chat.msgs.findIndex((m) => Number(m?.seq) === seen);
  if (idx >= 0) {
    return { key: chatMsgKey(chat.msgs[idx]), count: chat.msgs.length - 1 - idx, over: false };
  }
  const oldest = chat.msgs.reduce((min, m) => {
    const n = Number(m?.seq) || 0;
    return n > 0 && (!min || n < min) ? n : min;
  }, 0);
  /** 分界线比本页最老的还老：说明这期间新消息超过一页 */
  if (oldest && seen < oldest) return { key: null, count: chat.msgs.length, over: true };
  return null;
}

/** 进入会话后算分界线，决定要不要浮 pill */
function chatApplySeenSplit() {
  const f = chatFindSplit();
  chat.splitKey = f?.key || null;
  chat.splitOver = Boolean(f?.over);
  chat.newSince = f?.count || 0;
  chatPaintNewTip();
}

/**
 * 跳到分界线（QQ 那个「↑ N 条新消息」）。
 * 分界线超出一页时先往前翻，最多 3 页，避免一口气拉几千条。
 */
async function chatJumpToSplit() {
  const box = $('#chatMsgs');
  if (!box) return;
  for (let i = 0; i < 3 && !chat.splitKey && chat.splitOver && chat.hasMore; i += 1) {
    const before = chat.msgs.length;
    await chatLoadHistory({ keepScroll: true });
    if (chat.msgs.length === before) break;
    const f = chatFindSplit();
    chat.splitKey = f?.key || null;
    chat.splitOver = Boolean(f?.over);
  }
  const key = chat.splitKey;
  if (!key) {
    toast('这期间新消息太多了，已停在最早加载的位置', 'warn');
    chat.newSince = 0;
    chatPaintNewTip();
    return;
  }
  const jump = () => {
    const el = box.querySelector(`.chat-msg[data-key="${CSS.escape(key)}"]`);
    if (!el) return false;
    chat.follow = false;
    box.scrollTop += el.getBoundingClientRect().top - box.getBoundingClientRect().top - 8;
    return true;
  };
  if (!jump()) {
    /** 不在当前虚拟窗口里：把窗口挪过去再跳 */
    const idx = chat.msgs.findIndex((m) => chatMsgKey(m) === key);
    if (idx < 0) { toast('这条分界线已经不在记录里了', 'warn'); return; }
    chat.follow = false;
    chat.vstart = Math.max(0, Math.min(idx - 2, Math.max(0, chat.msgs.length - CHAT_VWIN)));
    chatPaintMsgs();
    await new Promise((r) => requestAnimationFrame(r));
    jump();
  }
  /** 跳过一次就消费掉分界线，别让 pill 一直挂着 */
  chat.newSince = 0;
  chat.splitKey = null;
  chat.splitOver = false;
  chatPaintNewTip();
}

/**
 * 底部悬浮 pill，两种语义按优先级：
 *   ① 刚进入且新消息够多 → `↑ N 条新消息`（跳到断点往下看）
 *   ② 翻历史时又来了新消息 → `↓ N 条新消息`（回最新）
 * 已经在底部就一律隐藏。
 *
 * 这个函数在 scroll 里每帧都会调用，所以状态没变就不碰 DOM——
 * 反复写 hidden/textContent 会让下一帧的布局读取强制重排（layout thrashing）。
 */
let chatTipState = '';
function chatPaintNewTip() {
  const tip = $('#chatNew');
  if (!tip) return;
  /**
   * 断点提示要**先判断**：进入会话本来就在底部，跳转方向是往上，
   * 不能被下面的「在底部就隐藏」吃掉——那正是它最该出现的时刻。
   * 这一支不需要读布局，滚动时最省。
   */
  const since = chat.newSince || 0;
  let act = '';
  let text = '';
  if (since >= CHAT_NEW_MIN && (chat.splitKey || chat.splitOver)) {
    act = 'split';
    text = `↑ ${since > 99 ? '99+' : since} 条新消息`;
  } else if (chat.newCount > 0) {
    const box = $('#chatMsgs');
    const atBottom = !box || box.scrollHeight - box.scrollTop - box.clientHeight < 60;
    if (!atBottom) {
      act = 'latest';
      text = `↓ ${chat.newCount > 99 ? '99+' : chat.newCount} 条新消息`;
    }
  }
  const fp = act ? `${act}|${text}` : '';
  if (fp === chatTipState) return;   // 状态没变，什么都不做
  chatTipState = fp;
  if (!act) { tip.hidden = true; return; }
  tip.hidden = false;
  tip.dataset.act = act;
  tip.textContent = text;
}

function chatPaintMsgs() {
  const box = $('#chatMsgs');
  if (!box) return;
  /**
   * 重绘会整体换掉 innerHTML，滚动位置必须靠锚点还原——
   * 否则图片一加载高度就变，视口跟着上下跳（用户看到的「抽搐」）。
   * painting 期间 scroll 监听不改虚拟窗口，避免自己触发自己。
   */
  const anchor = chat.follow ? null : chatCaptureAnchor(box);
  const wasAtBottom = chat.follow || box.scrollHeight - box.scrollTop - box.clientHeight < 60;
  chat.painting = true;
  chat.msgs = chatLinkRefIds(chatDedupe(chat.msgs));
  const total = chat.msgs.length;
  /** 小会话全渲染；大会话只渲染窗口 [start, end) */
  let start = 0, end = total;
  if (total > CHAT_VWIN * 2) {
    const maxStart = Math.max(0, total - CHAT_VWIN);
    /** vstart 为 null 表示跟随最新（默认停在一屏底部） */
    start = chat.vstart == null ? maxStart : Math.max(0, Math.min(chat.vstart, maxStart));
    end = Math.min(total, start + CHAT_VWIN);
  }
  /** 只记渲染结果，不覆盖 vstart 的 null 语义（null=跟随最新） */
  chat.renderStart = start;
  const visible = chat.msgs.slice(start, end);
  /** 上下占位高度按已测平均高度估算（无测量时 64px 兜底） */
  const avgH = Number(chat.avgH) || 64;
  const topH = start > 0 ? Math.round(start * avgH) : 0;
  const botH = end < total ? Math.round((total - end) * avgH) : 0;
  box.innerHTML =
    (chat.hasMore ? `<button type="button" class="btn small" id="chatMore" style="margin:0 auto 12px;display:block">↑ 加载更早的消息</button>` : '')
    + (topH ? `<div class="chat-vspacer" data-side="top" data-count="${start}" style="height:${topH}px"></div>` : '')
    + (visible.length ? visible.map(chatBubbleHtml).join('') : (total ? '' : '<div class="empty">这个会话还没有消息</div>'))
    + (botH ? `<div class="chat-vspacer" data-side="bottom" data-count="${total - end}" style="height:${botH}px"></div>` : '');
  /** 重绘完成：跟随最新就贴底，否则按锚点还原，最后解除 painting 锁 */
  if (wasAtBottom && chat.follow) box.scrollTop = box.scrollHeight;
  else chatRestoreAnchor(box, anchor);
  requestAnimationFrame(() => { chat.painting = false; });
  /** 后台标签页 rAF 会暂停：兜底解锁，否则 scroll 监听会被永久短路 */
  setTimeout(() => { chat.painting = false; }, 150);
  /** 记录平均高度供下次估算 spacer */
  requestAnimationFrame(() => {
    const els = box.querySelectorAll('.chat-msg');
    if (els.length) {
      let sum = 0;
      els.forEach((e) => { sum += e.getBoundingClientRect().height + 14; });
      chat.avgH = sum / els.length;
    }
  });
  /**
   * 图片的 load/error 状态统一由 #chatMsgs 上的捕获委托处理（见 chatBind），
   * 重绘不再逐张绑监听。这里只补一次「已经加载完但还没标状态」的——
   * 缓存命中时 load 可能早于委托生效。
   */
  box.querySelectorAll('.chat-img-wrap.is-loading').forEach((wrap) => {
    const img = wrap.querySelector('.chat-media-img');
    if (!img || !img.complete) return;
    wrap.classList.toggle('is-error', img.naturalWidth === 0);
    wrap.classList.remove('is-loading');
  });
  chatCacheForwardImages();
  /**
   * 右键 / 头像 / 重试按钮 / 「加载更早」的监听全部走 #chatMsgs 上的事件委托
   * （见 chatBind），重绘只换 innerHTML——以前每次重绘要绑几百个监听器，
   * 占掉一次重绘 11ms 里的 8ms。
   */
}

/** 发送失败的消息点「重试」：先摘掉失败那条，再按原 body 重发 */
async function chatRetrySend(id) {
  const idx = chat.msgs.findIndex((x) => String(x.clientId || '') === id);
  if (idx < 0) return;
  const msg = chat.msgs[idx];
  const body = msg.retryBody;
  chat.msgs.splice(idx, 1);
  chatPaintMsgs();
  if (!body) return;
  try {
    const r = await api('/api/send', { method: 'POST', body: JSON.stringify(body) });
    if (r?.ok) { toast('已重发', 'ok'); await chatLoadHistory({ reset: true }); }
    else { msg.failed = true; msg.err = r?.error || '未知'; chat.msgs.push(msg); chatPaintMsgs(); toast(`重发失败：${msg.err}`, 'error'); }
  } catch (e) { chat.msgs.push(msg); chatPaintMsgs(); toast(`重发失败：${errText(e)}`, 'error'); }
}

/** 右键菜单：面板内浮层（不用浏览器原生 prompt，那会被当成系统警告） */
function chatCloseMenu() {
  const menu = $('#chatMenu');
  if (menu) menu.hidden = true;
}
function chatContextMenu(ev, key) {
  const m = chat.msgs.find((x) => chatMsgKey(x) === key);
  if (!m) return;
  ev.preventDefault();
  const self = m?.self === true;
  /** 图片类选项只在真有图片时显示——以前无条件显示，纯文本也有「收藏图片」 */
  const hasImage = (Array.isArray(m?.media) ? m.media : []).some((x) => {
    const t = String(x?.t || x?.type || x?.contentType || x?.mime || '').toLowerCase();
    return t.startsWith('image') && !!x?.url;
  });
  const choices = [
    ['copy', '复制正文', ''],
    ...(hasImage ? [['copyImg', '复制图片', ''], ['fav', '收藏图片为表情', '']] : []),
    ['quote', '引用回复', ''],
    ['at', '@ TA', ''],
    ['repeat', '复读这条', ''],
    ['raw', '查看原始消息', ''],
  ];
  /**
   * 撤回：所有带官方 msgId 的消息都给入口——管理员可以撤他人的消息，
   * 权限交给后端判断，失败时后端会给「不是你发的/超过 2 分钟」等人话提示。
   */
  if (m?.msgId) choices.splice(2, 0, ['recall', '撤回', 'danger']);
  const menu = $('#chatMenu');
  if (!menu) return;
  menu.innerHTML = choices.map(([action, label, cls]) =>
    `<button type="button" class="chat-menu-item ${cls}" data-action="${action}">${escapeHtml(label)}</button>`
  ).join('');
  /**
   * 先显示再量真实尺寸定位——以前按 choices.length*38 估算，
   * 实际每项约 29px，菜单被往上顶，和鼠标点击位置有明显偏移。
   */
  menu.hidden = false;
  menu.style.left = '0px'; menu.style.top = '0px';
  const mw = menu.offsetWidth || 170, mh = menu.offsetHeight || choices.length * 30;
  menu.style.left = `${Math.max(0, Math.min(ev.clientX, window.innerWidth - mw - 4))}px`;
  menu.style.top = `${Math.max(0, Math.min(ev.clientY, window.innerHeight - mh - 4))}px`;
  menu.querySelectorAll('.chat-menu-item').forEach((btn) => {
    btn.addEventListener('click', () => {
      chatCloseMenu();
      chatMenuAction(btn.dataset.action, m);
    });
  });
  setTimeout(() => document.addEventListener('click', chatCloseMenu, { once: true }), 0);
}

async function chatMenuAction(action, m) {
  if (action === 'copy') {
    const text = String(m?.content || '');
    navigator.clipboard?.writeText(text).then(() => toast('已复制', 'ok'));
  } else if (action === 'quote') {
    /**
     * `self` 要记下来：引用自己的消息时，**引用关系照旧**（`message_reference`），
     * 但**不能拿它当被动回复的 `msg_id`**——官方被动回复要的是「用户发给机器人
     * 那条」的 id，机器人自己发出去的 id 传过去会被当成无效/走主动。
     * 具体取值见 `chatPassiveMsgId()`。
     */
    chat.quote = { msgId: m?.msgId || '', text: String(m?.content || '').slice(0, 60), self: m?.self === true };
    const q = $('#chatQuote');
    if (q) {
      q.hidden = false;
      q.innerHTML = `引用：${escapeHtml(chat.quote.text)} <button type="button" class="btn small" id="chatQuoteClear">取消</button>`;
      $('#chatQuoteClear')?.addEventListener('click', () => { chat.quote = null; q.hidden = true; });
    }
  } else if (action === 'raw') {
    const raw = {
      msgId: m?.msgId || '', msgIdx: m?.msgIdx || '', refMsgIdx: m?.refMsgIdx || '',
      refMsgId: m?.refMsgId || '', quoted: m?.quoted || '',
      content: m?.content || '', contentRaw: m?.contentRaw || '',
      elements: m?.elements || [], attachments: m?.attachments || [],
      source: m?.source || '', userId: m?.userId || '',
    };
    const dlg = $('#chatRawDlg');
    if (dlg) { $('#chatRawText').textContent = JSON.stringify(raw, null, 2); dlg.showModal?.(); }
  } else if (action === 'recall') {
    chatRecall(m);
  } else if (action === 'fav') {
    chatFavoriteEmoji(m);
  } else if (action === 'at') {
    /**
     * 真 @：官方只有 markdown 支持 `<qqbot-at-user id="OPENID" />`（框架 markdown.at()）。
     * 我们账本里就是 openid（32 位），不用转 QQ 号——复用锅巴适配同一套结论。
     */
    const openid = String(m?.userId || '');
    if (!openid) { toast('这条消息没有可 @ 的用户 ID', 'error'); return; }
    /**
     * 昵称兜底：本条 → 同一个人的其它消息 → openid 短码。
     * SSE 推来的消息 / 系统消息经常没带 card/nickname，
     * 以前直接掉到 openid，用户以为 @ 变成了一串 ID。
     */
    const label = String(m?.card || m?.nickname || m?.userName || chatNameOf(openid) || openid.slice(0, 8));
    if (!chat.atList.some((x) => x.openid === openid)) chat.atList.push({ openid, name: label });
    /** 输入框里只放蓝色 @昵称，发送时 chatApplyAtTags() 才换官方标签 */
    const atLabel = `@${label}`;
    const root = $('#chatMd');
    /** 已经 @ 过同一个人就不重复插 */
    const already = root && [...root.querySelectorAll('.chat-at-inline')].some((x) => x.dataset.name === label);
    if (root && !already) chatRichInsertAt(label);
    chatSetMode('text');
    toast(`已 @ ${label}`, 'ok');
    root?.focus();
  } else if (action === 'repeat') {
    /**
     * 复读：直接把一样的内容发出去。
     * 原文带 at 标签时用 contentRaw（保留真实 @），否则用清洗后的正文。
     */
    const raw = String(m?.contentRaw || '');
    const text = raw.includes('qqbot-at-user') ? raw : String(m?.content || '');
    if (!text.trim()) { toast('这条消息没有可复读的正文', 'error'); return; }
    await chatSendText(text);
  } else if (action === 'copyImg') {
    chatCopyImages(m);
  }
}

/**
 * 按文件头判真实图片格式，返回扩展名（不含点），判不出来返回空串。
 *
 * 剪贴板 / 拖拽拿到的 `File.type` 不可信：从网页复制一张 JPEG，浏览器
 * 常常照样报 `image/png`。照着它起文件名，后端按字节判出 image/jpeg 就会
 * 报「扩展名 .png 与实际格式 image/jpeg 不符」（官方 40035001），
 * 用户看到的是「粘贴图片失败」，其实只是名字写错了。扩展名一律按字节说话。
 */
function sniffImageExt(bytes) {
  const b = bytes || [];
  if (b.length >= 8 && b[0] === 0x89 && b[1] === 0x50 && b[2] === 0x4e && b[3] === 0x47) return 'png';
  if (b.length >= 3 && b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return 'jpg';
  if (b.length >= 4 && b[0] === 0x47 && b[1] === 0x49 && b[2] === 0x46 && b[3] === 0x38) return 'gif';
  if (b.length >= 12 && b[0] === 0x52 && b[1] === 0x49 && b[2] === 0x46 && b[3] === 0x46
    && b[8] === 0x57 && b[9] === 0x45 && b[10] === 0x42 && b[11] === 0x50) return 'webp';
  return '';
}

/**
 * 把任意图片字节重编码成 PNG。
 *
 * 剪贴板只认 PNG。`new ClipboardItem({ 'image/gif': blob })` 会直接抛
 * "Type image/gif not supported on write"，webp / jpeg 在各浏览器上支持面也不齐。
 * 所以复制前一律解码再编码成 PNG —— 代价是动图只剩首帧，这一点在提示里说明。
 */
async function blobToPng(blob) {
  const url = URL.createObjectURL(blob);
  try {
    const img = new Image();
    await new Promise((resolve, reject) => {
      img.onload = resolve;
      img.onerror = () => reject(new Error('图片解码失败'));
      img.src = url;
    });
    const w = img.naturalWidth || img.width;
    const h = img.naturalHeight || img.height;
    if (!w || !h) throw new Error('图片尺寸未知');
    const canvas = document.createElement('canvas');
    canvas.width = w;
    canvas.height = h;
    const ctx = canvas.getContext('2d');
    if (!ctx) throw new Error('画布不可用');
    // 透明底的 PNG / webp 直接画就行，不需要铺白底：剪贴板里的 PNG 支持 alpha
    ctx.drawImage(img, 0, 0);
    const out = await new Promise((res) => canvas.toBlob(res, 'image/png'));
    if (!out) throw new Error('PNG 编码失败');
    return out;
  } finally {
    URL.revokeObjectURL(url);
  }
}

/** 复制图片：优先走本地代理字节转 PNG 进剪贴板（对齐锅巴） */
async function chatCopyImages(m) {
  const imgs = (Array.isArray(m?.media) ? m.media : [])
    .filter((x) => x?.url && String(x?.t || x?.type || '').startsWith('image')).slice(0, 9);
  if (!imgs.length) { toast('这条消息没有图片', 'error'); return; }

  /**
   * 先判能力再抓图。原来是把 `new ClipboardItem(...)` 放在 try 里逐张试，
   * http 环境下 ClipboardItem 根本不存在，于是每张图都先下载一遍再被丢掉，
   * 最后才走「复制链接」的兜底——白下载一轮。
   */
  if (!(globalThis.ClipboardItem && navigator.clipboard?.write)) {
    try {
      await navigator.clipboard?.writeText(imgs.map((x) => x.url).join('\n'));
      toast('已复制图片链接（当前环境不支持复制图片字节）', 'ok');
    } catch (e) { toast(`复制失败：${errText(e)}`, 'error'); }
    return;
  }

  try {
    let gifDown = false;
    let picked = null;
    /**
     * 剪贴板一次只放得下一张图。
     *
     * 原实现是 `clipboard.write([item1, item2, ...])`，Chromium 直接抛
     * "Support for multiple ClipboardItems is not implemented"——一条消息里
     * 有两张图就整条复制失败。改成按顺序试到第一张能解码的就停：既不炸，
     * 也不用把整条消息的图都下下来。
     */
    for (const x of imgs) {
      try {
        const blob = await fetch(x.url).then((r) => r.blob());
        const isGif = blob.type === 'image/gif';
        // PNG 原样用，其它格式（gif/webp/jpeg/未知类型）一律转 PNG
        const png = blob.type === 'image/png' ? blob : await blobToPng(blob);
        picked = new ClipboardItem({ 'image/png': png });
        gifDown = isGif;
        break;
      } catch { /* 这张坏了，试下一张 */ }
    }
    if (!picked) { toast('复制失败：图片解码不了', 'error'); return; }
    await navigator.clipboard.write([picked]);
    const notes = [];
    if (imgs.length > 1) notes.push(`共 ${imgs.length} 张，剪贴板一次只能放一张`);
    if (gifDown) notes.push('GIF 只复制首帧');
    const head = imgs.length > 1 ? '已复制第 1 张' : '已复制图片';
    toast(notes.length ? `${head}（${notes.join('；')}）` : head, 'ok');
  } catch (e) { toast(`复制失败：${errText(e)}`, 'error'); }
}

async function chatRecall(m) {
  try {
    const r = await api('/api/ledger/recall', {
      method: 'POST',
      body: JSON.stringify({
        scene: chat.kind,
        target: chat.current?.chatId,
        messageId: m?.msgId,
      }),
    });
    if (r?.ok) {
      m.recalled = true;
      chatMarkRecalled(m.msgId);
      chatPaintMsgs();
      toast('已撤回', 'ok');
    } else {
      toast(`撤回失败：${r?.error || '未知原因'}`, 'error');
    }
  } catch (e) {
    toast(`撤回失败：${errText(e)}`, 'error');
  }
}

async function chatFavoriteEmoji(m) {
  /** 账本 media 的字段是 `t`（不是 type），以前只认 type 导致永远「没有可收藏的图片」 */
  const first = (Array.isArray(m?.media) ? m.media : []).find((x) =>
    x?.url && String(x?.t || x?.type || '').includes('image'));
  if (!first) { toast('这条消息没有可收藏的图片', 'error'); return; }
  /**
   * 优先把 url 交给后端代拉（浏览器直连 QQ 直链会被 CORS/防盗链挡）；
   * 后端也拉不到（比如本地文件）再退回浏览器读成 dataURL。
   */
  const url = String(first.url || '');
  const post = (payload) => api('/api/ledger/emoji/favorite', {
    method: 'POST', body: JSON.stringify({ ...payload, fromMsgId: m?.msgId || '' }),
  });
  try {
    let r = null;
    /** 先让后端代拉 url（api() 非 2xx 会 throw，所以要单独接住） */
    try { r = await post({ url }); } catch { r = null; }
    /** 后端拉不到再退回浏览器读 dataURL（本地代理图通常能成功） */
    if (!r?.ok) {
      const blob = await fetch(url).then((x) => { if (!x.ok) throw new Error(String(x.status)); return x.blob(); });
      const dataUrl = await new Promise((resolve) => {
        const fr = new FileReader();
        fr.onload = () => resolve(fr.result);
        fr.readAsDataURL(blob);
      });
      r = await post({ dataUrl });
    }
    if (r?.ok) toast('已收藏到表情面板', 'ok');
    else toast(`收藏失败：${r?.error || '未知原因'}`, 'error');
  } catch (e) {
    toast(`收藏失败：${errText(e)}`, 'error');
  }
}

async function chatShowPerson(userId) {
  if (!userId) return;
  try {
    const d = await api(`/api/people/search?q=${encodeURIComponent(userId)}&limit=5`);
    const p = Array.isArray(d?.items) ? d.items[0] : null;
    if (!p) { toast('没找到这个人的档案', 'error'); return; }
    const rows = [
      ['名称', p.name || p.nickname || p.card || '(未绑)'],
      ['QQ号', p.uin || '(未绑)'],
      ['群名片', p.card || '-'],
      ['QQ昵称', p.nickname || '-'],
      ['状态', p.bound ? '已绑定' : '未绑定'],
      ['来源', Array.isArray(p.sources) ? p.sources.join(' / ') : '-'],
    ];
    const body = $('#chatPersonBody');
    const dlg = $('#chatPersonDlg');
    if (body) body.innerHTML = `<dl>${rows.map(([k, v]) => `<dt>${escapeHtml(k)}</dt><dd>${escapeHtml(String(v))}</dd>`).join('')}</dl>`;
    dlg?.showModal?.();
  } catch (e) { toast(`查档案失败：${errText(e)}`, 'error'); }
}

/**
 * Ark 模板：和锅巴同一套（官方模板占位符），空字段不发——
 * 官方对空 value 会直接报参数错误。模板 23 的 #LIST# 是 obj_kv 数组。
 *
 * 第 4 项 `'image'` 标记**图片类字段**。官方文档里 `#IMG#`（模板 24）的类型是
 * `string`，描述是「图片链接」——QQ 客户端会拿这个字符串自己去拉图，所以只能填
 * **公网可访问的 URL**。`qqbot-media://` 是服务端内部协议，客户端不认。
 *
 * ## 模板 37（大图卡片）为什么下线了
 *
 * 官方文档里它长这样：`app: com.tencent.imagetextbot`，`#METACOVER#` 是
 * 「大图，尺寸 975×540」。字段名我们都对得上、接口也返回成功，但**发出去
 * 对方客户端根本收不到**（自己这边看着像发出去了，对端什么都没有）。
 * 同一个机器人的 23 / 24 都正常，所以不是鉴权或报文格式的问题，
 * 最可能是这个 `app` 的渲染支持/准入还没铺开。
 *
 * 留在这里当记录：哪天官方修好了，把定义和 `#chatArkTpl` 的 option 一起加回来
 * 就行，图片字段的选图/粘贴链路（`chat.arkPick`）是通用的，不用改。
 */
const ARK_TEMPLATES = {
  23: { name: '列表卡片', fields: [['#DESC#', '描述', '描述文本'], ['#PROMPT#', '提示', '提示文本']], list: true },
  24: { name: '图文卡片', fields: [
    ['#DESC#', '描述', '描述文本'], ['#PROMPT#', '提示', '提示文本'],
    ['#TITLE#', '标题', '标题'], ['#METADESC#', '详情', '详情描述'],
    ['#IMG#', '图片', 'https://图片链接（缩略图位，建议方形）', 'image'], ['#LINK#', '链接', 'https://跳转链接'],
    ['#SUBTITLE#', '来源', '来源 / 子标题'],
  ] },
  /**
   * 图文卡片（`msg_type=8`）——**不是 Ark 模板**，但和它们放同一个下拉里。
   *
   * 用户要发的都是「一张卡片」，分两个入口反而要记哪个在哪；而且它和 Ark
   * 是互斥的（`msg_type` 单值），同一个下拉天然保证不会同时发两种。
   *
   * 好处是**不需要 Ark 权限**（Ark 要「向平台运营申请」），群聊/单聊都支持。
   * 字段是官方那四个：`{title, description, url, pic_url}`。
   */
  tuwen: { name: '图文卡片', kind: 'card', fields: [
    ['title', '标题', '标题'],
    ['description', '描述', '描述文本'],
    ['url', '链接', 'https://跳转链接'],
    ['pic_url', '图片', 'https://图片链接', 'image'],
  ] },
};
chat.arkValues = {};
chat.mediaFiles = [];
/** 正在给哪个 Ark 字段选图（空 = 普通插正文模式）；表情面板据此分流 */
chat.arkPick = '';
/** 为 Ark 字段上传过的素材 id：发完就删，别占官方那 100 张配额 */
chat.arkUploaded = [];

/** 切模板时重绘字段（沿用已填的值） */
function chatRenderArkFields() {
  /** 下拉的值可能是数字模板 id，也可能是 `tuwen`（图文卡片），统一按字符串取 */
  const raw = String($('#chatArkTpl')?.value || '23');
  const tpl = ARK_TEMPLATES[raw] || ARK_TEMPLATES[23];
  const box = $('#chatArkFields');
  if (!box) return;
  box.innerHTML = tpl.fields.map(([key, label, ph, kind]) => {
    const val = chat.arkValues[key] || '';
    /**
     * 图片字段：输入框 + 「选图」+ 缩略图。
     *
     * 仍然允许直接手填 URL（自己的图床 / 公网图），选图只是省掉「先上传到
     * 图床再复制链接」这一步：点选图 → 从收藏表情/素材库里挑，或者直接
     * Ctrl+V 粘贴，面板会传上素材库换一个公网地址回来。
     */
    if (kind === 'image') {
      return `<div class="chat-ark-field is-img" data-ark-row="${key}">
        <span class="chat-ark-key" title="${key}">${key}</span>
        <input data-ark-key="${key}" data-ark-image="1" placeholder="${escapeHtml(ph)}" value="${escapeHtml(val)}">
        <button type="button" class="btn small" data-ark-pick="${key}" title="从收藏表情 / 素材库选，或先点一下再 Ctrl+V 粘贴">选图</button>
        <img class="chat-ark-thumb" ${val ? `src="${escapeHtml(val)}"` : 'hidden'} alt="" loading="lazy">
      </div>`;
    }
    return `<div class="chat-ark-field"><span class="chat-ark-key" title="${key}">${key}</span><input data-ark-key="${key}" placeholder="${escapeHtml(ph)}" value="${escapeHtml(val)}"></div>`;
  }).join('') + (tpl.list
    ? `<div class="chat-ark-field is-block"><span class="chat-ark-key">#LIST#</span><textarea id="chatArkList" rows="2" placeholder="一行一条：描述|链接（链接可省），例如：官网|https://example.com">${escapeHtml(chat.arkValues['#LIST#'] || '')}</textarea></div>`
    : '');
  const paintThumb = (el) => {
    const row = el.closest('.chat-ark-field');
    const thumb = row?.querySelector('.chat-ark-thumb');
    if (!thumb) return;
    const v = String(el.value || '').trim();
    if (v) { thumb.src = v; thumb.hidden = false; } else { thumb.removeAttribute('src'); thumb.hidden = true; }
  };
  box.querySelectorAll('[data-ark-key]').forEach((el) => {
    el.addEventListener('input', () => {
      chat.arkValues[el.dataset.arkKey] = el.value;
      paintThumb(el);
    });
    /** 粘贴图片：官方要公网地址，本地剪贴板里的图得先传上去换一个 */
    if (el.dataset.arkImage) {
      el.addEventListener('paste', (e) => {
        const item = [...(e.clipboardData?.items || [])].find((i) => String(i.type || '').startsWith('image/'));
        if (!item) return;
        const file = item.getAsFile();
        if (!file) return;
        e.preventDefault();
        chatArkUploadFile(el.dataset.arkKey, file);
      });
    }
  });
  box.querySelectorAll('[data-ark-pick]').forEach((el) => el.addEventListener('click', () => {
    chat.arkPick = el.dataset.arkPick;
    const panel = $('#chatEmojiPanel');
    if (!panel) return;
    /** 默认落到「收藏表情」：右键消息图就能收藏，是最好找的入口 */
    chat.emojiTab = 'saved';
    $$('.chat-emoji-tabs [data-emoji-tab]').forEach((b) => b.classList.toggle('active', b.dataset.emojiTab === 'saved'));
    chatPaintEmoji();
    panel.hidden = false;
  }));
  $('#chatArkList')?.addEventListener('input', (e) => { chat.arkValues['#LIST#'] = e.target.value; });
}

/**
 * 把一张本地/面板里的图传成**公网可访问**的地址，回填到 Ark 字段。
 *
 * 为什么必须转一道：官方把 `#IMG#` 定义成「图片链接」字符串，QQ 客户端
 * 拿到后自己去拉。收藏表情存在本地账本（`/api/ledger/emoji/…`）、剪贴板图
 * 根本没地址，两者客户端都访问不到。
 *
 * 走素材库上传换 `previewUrl`（QQ CDN 的预签名 https 地址）。它是**短时效**的，
 * 卡片发出去后客户端会立刻拉走并缓存，够用；要长期有效还是得填自己的图床。
 */
async function chatArkFillImage(key, url, name = '') {
  try {
    const blob = await chatNodeBlob({ preview: url, src: url });
    const data = await blobToBase64(blob);
    const r = await api('/api/media-images/upload', {
      method: 'POST',
      body: JSON.stringify({ name: name || 'ark.png', data }),
    });
    const img = r?.image || {};
    if (!img.previewUrl) throw new Error('上传成功但没拿到可访问地址');
    chat.arkValues[key] = String(img.previewUrl);
    if (img.imageId) chat.arkUploaded.push(String(img.imageId));
    chatRenderArkFields();
    if (!chatArkSizeWarn(key, img)) toast('已填入图片地址（QQ 素材库临时链接，约 7 天有效）', 'ok');
  } catch (e) {
    toast(`选图失败：${errText(e)}`, 'error');
  }
}

/**
 * 图片尺寸提示。
 *
 * 官方没规定模板 24 的 `#IMG#` 尺寸，但那个位置在客户端里是**缩略图**
 * （模板 app 名就叫 `smallpic`），太扁的图会被裁成一个小方块。
 *
 * @returns {boolean} 是否已经用尺寸警告顶掉了「成功」提示
 */
function chatArkSizeWarn(key, img) {
  const w = Number(img?.width) || 0;
  const h = Number(img?.height) || 0;
  if (!w || !h) return false;
  if (key === '#IMG#') {
    /** 缩略图位是方的：比例差太多时客户端裁切，图上的人和字会被切掉 */
    if (Math.abs(w / h - 1) <= 0.35) return false;
    toast(`已填入，但这张是 ${w}×${h}；缩略图位是方的，太扁会被裁切`, 'error');
    return true;
  }
  return false;
}

/** 粘贴进来的 File 直接上传回填（不走 URL） */
async function chatArkUploadFile(key, file) {
  try {
    const data = await new Promise((resolve, reject) => {
      const fr = new FileReader();
      fr.onload = () => resolve(String(fr.result).split(',')[1] || '');
      fr.onerror = () => reject(new Error('读取剪贴板图片失败'));
      fr.readAsDataURL(file);
    });
    if (!data) throw new Error('剪贴板里没有可用的图片');
    const r = await api('/api/media-images/upload', {
      method: 'POST',
      body: JSON.stringify({ name: file.name || 'paste.png', data }),
    });
    const img = r?.image || {};
    if (!img.previewUrl) throw new Error('上传成功但没拿到可访问地址');
    chat.arkValues[key] = String(img.previewUrl);
    if (img.imageId) chat.arkUploaded.push(String(img.imageId));
    chatRenderArkFields();
    if (!chatArkSizeWarn(key, img)) toast('已粘贴并填入图片地址', 'ok');
  } catch (e) {
    toast(`粘贴失败：${errText(e)}`, 'error');
  }
}

/** 构造卡片 payload：Ark 模板只发非空字段（模板 23 的 #LIST# 用官方 obj_kv），图文卡片给扁平四字段 */
function chatBuildArk() {
  /**
   * `template_id` 必须和**实际用的字段表**一致。
   *
   * 以前是 `tplId` 直接取下拉的值、`tpl` 另做 fallback：浏览器缓存了旧 HTML
   * （下拉里还有已下线的 37）时会发出 `template_id: 37` 配模板 23 的字段，
   * 官方按 37 解析一堆对不上的 kv，卡片直接不出来。
   */
  const raw = String($('#chatArkTpl')?.value || '23');
  const key = ARK_TEMPLATES[raw] ? raw : '23';
  const tpl = ARK_TEMPLATES[key];

  /**
   * 图文卡片（msg_type=8）：官方要的是
   * `{type:'tuwen', content:{title, description, url, pic_url}}`。
   * 这里给扁平四字段，`buildSendPayload()` 会包成嵌套结构（两种写法都认）。
   */
  if (tpl.kind === 'card') {
    const content = {};
    for (const [k] of tpl.fields) content[k] = String(chat.arkValues[k] || '').trim();
    return { card: { type: 'tuwen', content } };
  }

  const tplId = Number(key);
  const kv = [];
  for (const [key] of tpl.fields) {
    const v = String(chat.arkValues[key] || '').trim();
    if (v) kv.push({ key, value: v });
  }
  if (tpl.list) {
    const items = String(chat.arkValues['#LIST#'] || '').split('\n').map((x) => x.trim()).filter(Boolean)
      .map((line) => {
        const [desc = '', link = ''] = line.split('|').map((s) => String(s || '').trim());
        const obj = [{ key: 'desc', value: desc }];
        if (link) obj.push({ key: 'link', value: link });
        return { obj_kv: obj };
      }).filter((o) => o.obj_kv[0].value);
    if (items.length) kv.push({ key: '#LIST#', obj: items });
  }
  return { template_id: tplId, kv };
}

/** 富媒体：按 MIME / 扩展名自动判定类型图标（对齐锅巴） */
function chatMediaIcon(file) {
  const type = String(file?.type || '');
  const ext = String(file?.name || '').split('.').pop()?.toLowerCase() || '';
  if (type.startsWith('image/') || ['jpg', 'jpeg', 'png', 'gif', 'bmp', 'webp'].includes(ext)) return '图';
  if (type.startsWith('video/') || ['mp4', 'mov', 'mkv', 'avi', 'webm'].includes(ext)) return '视';
  if (type.startsWith('audio/') || ['mp3', 'wav', 'flac', 'aac', 'ogg', 'm4a'].includes(ext)) return '音';
  return '文';
}
function chatFileType(file) {
  const icon = chatMediaIcon(file);
  return icon === '图' ? 1 : icon === '视' ? 2 : icon === '音' ? 3 : 4;
}
function chatRenderMediaList() {
  const box = $('#chatMediaList');
  if (!box) return;
  box.innerHTML = chat.mediaFiles.map((f, i) => {
    /** 图片文件给缩略图（本地 blob，选完立刻能看到内容）；其它类型还是文字图标 */
    const isImg = String(f?.type || '').startsWith('image/')
      || ['jpg', 'jpeg', 'png', 'gif', 'bmp', 'webp'].includes(String(f?.name || '').split('.').pop()?.toLowerCase() || '');
    let ico = `<span class="chat-media-ico">${chatMediaIcon(f)}</span>`;
    if (isImg) {
      try {
        const objUrl = URL.createObjectURL(f);
        chat.mediaThumbUrls = chat.mediaThumbUrls || new Map();
        const oldUrl = chat.mediaThumbUrls.get(f);
        if (oldUrl) URL.revokeObjectURL(oldUrl);
        chat.mediaThumbUrls.set(f, objUrl);
        ico = `<img class="chat-media-ico-img" src="${objUrl}" alt="">`;
      } catch { /* 生成失败就用文字图标 */ }
    }
    return `<div class="chat-media-chip">${ico}<span class="chat-media-name" title="${escapeHtml(f.name)}">${escapeHtml(f.name)}</span><button type="button" class="btn small" data-media-del="${i}" title="移除">×</button></div>`;
  }).join('');
  box.querySelectorAll('[data-media-del]').forEach((el) => el.addEventListener('click', () => {
    const i = Number(el.dataset.mediaDel);
    const removed = chat.mediaFiles[i];
    /** 释放缩略图的 blob URL，别一直占着内存 */
    const objUrl = removed && chat.mediaThumbUrls?.get(removed);
    if (objUrl) { try { URL.revokeObjectURL(objUrl); } catch { /* 忽略 */ } chat.mediaThumbUrls.delete(removed); }
    chat.mediaFiles.splice(i, 1);
    chatRenderMediaList();
  }));
}

/**
 * 直接发一段文本（复读用）：不走输入框，也不切档。
 * @param {string} text 正文；可含官方 `<qqbot-at-user id="…" />` 标签
 */
async function chatSendText(text) {
  if (!chat.current) { toast('先选一个会话', 'error'); return; }
  const body = {
    scene: chat.kind,
    target: chat.current.chatId,
    requestId: `chat-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
    markdown: { content: String(text || '') },
  };
  const replyId = chatPassiveMsgId();
  if (replyId) body.msgId = replyId;
  try {
    const r = await api('/api/send', { method: 'POST', body: JSON.stringify(body) });
    if (r?.ok) { toast('已复读', 'ok'); await chatLoadHistory({ reset: true }); }
    else toast(`复读失败：${r?.error || '未知原因'}`, 'error');
  } catch (e) { toast(`复读失败：${errText(e)}`, 'error'); }
}

/** 直接发一个图片文件（表情点选用）：不切富媒体档，点一下就发出去 */
async function chatSendOneMedia(file) {
  if (!chat.current) { toast('先选一个会话', 'error'); return false; }
  const dataUrl = await new Promise((resolve, reject) => {
    const fr = new FileReader();
    fr.onload = () => resolve(fr.result);
    fr.onerror = reject;
    fr.readAsDataURL(file);
  });
  const body = {
    scene: chat.kind,
    target: chat.current.chatId,
    requestId: `chat-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
    media: { fileType: chatFileType(file), fileData: String(dataUrl).split(',')[1], fileName: file.name },
  };
  const replyId = chat.current?.lastMsgId || '';
  if (replyId) body.msgId = replyId;
  try {
    const r = await api('/api/send', { method: 'POST', body: JSON.stringify(body) });
    if (r?.ok) { await chatLoadHistory({ reset: true }); return true; }
    toast(`发送失败：${r?.error || '未知原因'}`, 'error');
    return false;
  } catch (e) { toast(`发送失败：${errText(e)}`, 'error'); return false; }
}

/* ---------------- 发送：按内容形态自动选出口 ---------------- */

/**
 * 编辑器 → 有序节点流。
 *
 * 和框架 `ts-src/reply-auto.ts` 的 `parseReplyNodes()` 是同一套口径：
 * 图片是**节点**而不是正文里的语法，所以「图在开头 / 中间 / 末尾」这种位置
 * 关系能判出来——这正是选出口的唯一依据。
 *
 * @returns {Array<{type:'text',value:string}|{type:'image',src:string,preview:string,file:File|null,w:string,h:string}>}
 */
function chatRichNodes() {
  const root = $('#chatMd');
  if (!root) return [];
  const nodes = [];
  let out = '';
  const flush = () => { if (out) { nodes.push({ type: 'text', value: out }); out = ''; } };
  const walk = (node) => {
    if (node.nodeType === 3) { out += node.textContent; return; }
    if (node.nodeType !== 1) return;
    const el = node;
    if (el.tagName === 'IMG') {
      flush();
      const src = String(el.dataset.src || el.dataset.media || '');
      const id = src.startsWith('local:') ? src.slice('local:'.length) : '';
      nodes.push({
        type: 'image',
        src,
        preview: String(el.getAttribute('src') || ''),
        file: id ? (chat.imgFiles.get(id) || null) : null,
        w: String(el.dataset.w || ''),
        h: String(el.dataset.h || ''),
      });
      return;
    }
    if (el.classList.contains('chat-at-inline')) { out += `@${el.dataset.name || el.textContent.replace(/^@/, '')}`; return; }
    if (el.tagName === 'BR') { out += '\n'; return; }
    if (el.tagName === 'DIV' || el.tagName === 'P') {
      if (out && !out.endsWith('\n')) out += '\n';
      el.childNodes.forEach(walk);
      return;
    }
    el.childNodes.forEach(walk);
  };
  root.childNodes.forEach(walk);
  flush();
  return nodes;
}

/**
 * 这张图能不能读到字节。
 *
 * 本地 File 一定有；`qqbot-media://` 是个**伪协议**，浏览器 fetch 不了，
 * 只能靠节点上那个同源代理的预览地址（`/api/media-images/<id>/file`）。
 * 两个都没有 → 只能走 markdown（引用本来就有效），不能走富媒体。
 */
function chatNodeHasBytes(n) {
  if (n?.file) return true;
  return /^(https?:)?\//i.test(String(n?.preview || ''));
}

/** 节点流 → markdown 正文；图片地址按 `repl` 替换，没替换的原样用 */
function chatNodesToMarkdown(nodes, repl = new Map()) {
  return (Array.isArray(nodes) ? nodes : []).map((n) => {
    if (n.type === 'text') return n.value;
    const url = repl.get(n.src) || n.src;
    const suf = n.w && n.h ? `#${n.w}px #${n.h}px` : (n.w ? `#${n.w}px` : '');
    return `![${suf}](${url})`;
  }).join('');
}

/**
 * 判定这条内容该走哪个出口。
 *
 * 和框架 `msg.replyAuto()` 用的是**同一张判定表**（`reply-auto.ts` 的
 * `decideReplyMode()`）。面板以前没接上，所以「插了图就一律上传素材库 +
 * 发 markdown」——一条普通图文也要占掉官方 100 张素材配额里的一格，
 * 发完还不回收。
 *
 *   · 没图 + 没语法          → plain       纯文本（`msg_type=0`）
 *   · 没图 + 有语法 / 有 @    → markdown
 *   · 单图 + 纯文本，图在首/尾 → media-text  图直传富媒体 + 正文纯文本，**不碰素材库**
 *   · 多图 / 图夹在文字中间 / 有语法 / 有 @ / **指定了显示尺寸** → markdown
 *
 * 「图在中间」= 它前面和后面都还有文字。这是唯一必须图文混排的排列，
 * 也是唯一值得花一张素材配额的情况。
 *
 * **指定了显示尺寸也必须走 markdown**：`msg_type=7` 的报文只有
 * `media: { file_info }`，**没有任何尺寸字段**，图多大完全由客户端按原图决定。
 * 官方唯一能表达「显示成 120px」的语法是 markdown 里的
 * `![#120px #120px](qqbot-media://…)`。用户既然填了尺寸，就不能悄悄丢掉。
 */
function chatPlanSend() {
  const nodes = chatRichNodes();
  const images = nodes.filter((n) => n.type === 'image');
  const text = chatRichGetText();
  const needMd = chatNeedMarkdown(text);
  const base = { ok: true, nodes, images, text, needMd };

  if (!images.length) {
    return needMd
      ? { ...base, mode: 'markdown', markdown: chatApplyAtTags(chatNodesToMarkdown(nodes)) }
      : { ...base, mode: 'plain' };
  }

  const hasText = (list) => list.some((n) => n.type === 'text' && n.value.trim());
  const inMiddle = nodes.some((n, i) => n.type === 'image' && hasText(nodes.slice(0, i)) && hasText(nodes.slice(i + 1)));
  const canBytes = images.every(chatNodeHasBytes);
  /** 有图被指定了宽/高（插入时的「插入大小」或右键菜单设的） */
  const sized = images.some((n) => n.w || n.h);
  /** 预览地址拼一份 markdown，给「发送中」那条乐观气泡显示用 */
  const preview = new Map(images.map((n) => [n.src, n.preview || n.src]));

  if (images.length === 1 && !inMiddle && !needMd && canBytes && !sized) {
    const withText = Boolean(text.trim());
    return {
      ...base,
      mode: withText ? 'media-text' : 'media',
      previewMarkdown: chatNodesToMarkdown(nodes, preview),
    };
  }
  return {
    ...base,
    mode: 'markdown',
    markdown: chatApplyAtTags(chatNodesToMarkdown(nodes)),
    previewMarkdown: chatApplyAtTags(chatNodesToMarkdown(nodes, preview)),
  };
}

/** 取一张图的字节：本地 File 直接读，其余按预览地址拉（同源代理，带 cookie 鉴权） */
async function chatNodeBlob(n) {
  if (n?.file) return n.file;
  const url = String(n?.preview || '');
  if (!/^(https?:)?\//i.test(url)) throw new Error('这张图读不到字节');
  const r = await fetch(url);
  if (!r.ok) throw new Error(`图片读取失败（${r.status}）`);
  return await r.blob();
}

/** Blob → 裸 base64（不带 data: 前缀） */
function blobToBase64(blob) {
  return new Promise((resolve, reject) => {
    const fr = new FileReader();
    fr.onload = () => resolve(String(fr.result).split(',')[1] || '');
    fr.onerror = () => reject(new Error('读取图片失败'));
    fr.readAsDataURL(blob);
  });
}

/** content-type → 扩展名。官方按扩展名白名单校验，没后缀会被 40035001 拒 */
function chatExtOfType(ct) {
  const t = String(ct || '').toLowerCase();
  if (t.includes('gif')) return '.gif';
  if (t.includes('webp')) return '.webp';
  if (t.includes('jpeg') || t.includes('jpg')) return '.jpg';
  return '.png';
}

/**
 * Blob → 扩展名（含点）。
 *
 * **先按文件头判，判不出来才信 content-type**：剪贴板里的 JPEG 经常被
 * 报成 `image/png`，照抄就会撞上官方「扩展名与实际格式不符」（40035001）。
 * 后端 `withRealImageExt()` 还会再纠正一次，两边都拦着才稳。
 */
async function chatExtOfBlob(blob) {
  try {
    const head = new Uint8Array(await blob.slice(0, 16).arrayBuffer());
    const ext = sniffImageExt(head);
    if (ext) return `.${ext}`;
  } catch { /* 读不出头就用 content-type */ }
  return chatExtOfType(blob?.type);
}

/**
 * 发完即删：只删这次自己上传的 image_id。
 *
 * 官方素材图床是**机器人级 100 张**的硬配额，攒满之后所有预上传都会失败。
 * 框架自己的 `replyAuto()` 一直是这个策略（自产自销），面板这条链以前没跟上，
 * 于是「发一条图文 = 素材库里多一张永远不走的图」。
 */
async function chatDropMediaImages(ids) {
  const list = (Array.isArray(ids) ? ids : []).filter(Boolean);
  if (!list.length) return;
  try {
    await api('/api/media-images/delete', {
      method: 'POST',
      body: JSON.stringify({ imageIds: list, confirm: true, bot: CURRENT_BOT || undefined }),
    });
  } catch { /* 删不掉只影响配额，不影响这次发送 */ }
}

/**
 * 账本没存上图时，用本地预览兜一层。
 *
 * 出站图是靠 `/api/send` 把字节塞给账本、由 `saveMedia()` **异步**落盘的
 * （不 await，免得发一条消息等一次磁盘 IO）。那一步失败——图太大、格式认不出、
 * 账本没开图片留档——面板回显就是一条没有图的消息，而用户明明刚发出去、
 * 对方也收到了。浏览器手里还攥着 blob，先顶上。
 *
 * 刷新之后这张图会消失（账本里确实没有），但**当下看到的必须是对的**。
 *
 * @param {Array<object>} list 这次发的图（`{t:'image', url, w, h}`，url 是 blob）
 * @param {number} sentAt 发送时刻，用来认领「哪一条是我刚发的」
 */
function chatPatchLocalMedia(list, sentAt) {
  const imgs = (Array.isArray(list) ? list : []).filter((x) => x?.url);
  if (!imgs.length) return;
  /** 用不上就把 blob 释放掉，别让每发一次图都多占几 MB */
  const release = () => {
    for (const x of imgs) {
      try { URL.revokeObjectURL(x.url); } catch { /* 已释放 */ }
      chat.imgUrls.delete(x.url);
    }
  };
  for (let i = chat.msgs.length - 1; i >= 0; i--) {
    const m = chat.msgs[i];
    if (!m?.self) continue;
    /** 时间对不上就不是这次发的那条，别再往前找 */
    if (Math.abs((Number(m.at) || 0) - sentAt) > 20000) break;
    /** 账本已经存上了就别动：账本那份刷新之后还在，比 blob 权威 */
    if ((Array.isArray(m.media) ? m.media : []).length) { release(); return; }
    m.media = imgs;
    chatPaintMsgs();
    return;
  }
  release();
}

async function chatSend() {
  if (!chat.current) return;
  const btn = $('#chatSend');
  if (btn) btn.disabled = true;
  /** 上传成功但发送失败的素材：失败时**不删**，重试还要用 */
  let uploaded = [];
  /** 「发送中」那条气泡用预览地址拼的正文（qqbot-media:// 浏览器加载不了） */
  let bubbleMarkdown = '';
  /** 这次发的图的本地预览：账本没存上时用它兜底回显 */
  let bubbleMedia = [];
  /** 输入框快照的还原函数：异常（网络断、上传失败）时也要把内容放回去 */
  let restoreInput = null;
  /** 乐观气泡：异常时得把它从「发送中」改成失败，否则一直转圈 */
  let pendingTemp = null;
  try {
    const body = {
      scene: chat.kind,
      target: chat.current.chatId,
      requestId: `chat-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
    };
    if (chat.mode === 'ark') {
      /**
       * 同一个下拉里既有 Ark 模板（`{template_id, kv}`），也有图文卡片
       * （`msg_type=8` 的 `{type:'tuwen', content}`）——两者互斥，
       * 由 `chatBuildArk()` 按选中的模板决定给哪个字段。
       */
      const built = chatBuildArk();
      if (built?.card) {
        /** 官方没标必填，但一张没有标题也没有图的卡片等于空白消息 */
        const c = built.card.content || {};
        if (!c.title && !c.pic_url) { toast('图文卡片至少要填标题或图片', 'error'); return; }
        body.card = built.card;
      } else {
        body.ark = built;
      }
    } else if (chat.mode === 'media') {
      const files = chat.mediaFiles;
      if (!files.length) { toast('先选文件', 'error'); return; }
      /** 富媒体一次一个文件：后端 payload.media 是单对象，多文件逐个发（对齐锅巴的多文件语义） */
      let okCount = 0;
      for (const file of files) {
        const dataUrl = await new Promise((resolve, reject) => {
          const fr = new FileReader();
          fr.onload = () => resolve(fr.result);
          fr.onerror = reject;
          fr.readAsDataURL(file);
        });
        const one = {
          ...body,
          requestId: `${body.requestId}-${okCount}`,
          media: { fileType: chatFileType(file), fileData: String(dataUrl).split(',')[1], fileName: file.name },
        };
        delete one.content; delete one.markdown; delete one.ark;
        const r = await api('/api/send', { method: 'POST', body: JSON.stringify(one) });
        if (r?.ok) okCount += 1;
        else toast(`${file.name} 发送失败：${r?.error || '未知'}`, 'error');
      }
      if (okCount) {
        chat.mediaFiles = [];
        chatRenderMediaList();
        if ($('#chatMediaFile')) $('#chatMediaFile').value = '';
        toast(`已发送 ${okCount} 个文件`, 'ok');
        await chatLoadHistory({ reset: true });
      }
      return;
    } else {
      /**
       * 自动选出口：纯文本 / markdown / 富媒体（含图文）。
       * 判定表见 `chatPlanSend()`，和框架 `msg.replyAuto()` 一致。
       */
      const plan = chatPlanSend();
      /** 记下每张图的本地预览，账本万一没存上还能顶一下 */
      bubbleMedia = plan.images
        .map((n) => ({ t: 'image', url: String(n.preview || ''), w: Number(n.w) || 0, h: Number(n.h) || 0 }))
        .filter((x) => x.url);
      if (plan.mode === 'plain') {
        if (!plan.text.trim()) { toast('先输入内容', 'error'); return; }
        body.content = plan.text;
      } else if (plan.mode === 'markdown') {
        /**
         * markdown 是**唯一能图文混排**的出口，代价是本地图必须先换成
         * `qqbot-media://` 引用（要占一张素材配额，所以发完即删）。
         */
        const repl = new Map();
        const mediaSrc = [];
        /** 留档字节的总预算：/api/send 的 body 上限 20MB，留一半给别的字段 */
        let mediaSrcBytes = 0;
        const keepSrc = (data, ct) => {
          if (!data || data.length > 4 * 1024 * 1024) return;
          if (mediaSrc.length >= 6 || mediaSrcBytes + data.length > 10 * 1024 * 1024) return;
          mediaSrcBytes += data.length;
          mediaSrc.push({ data, ct });
        };
        for (const n of plan.images) {
          /** 素材库里本来就有的图：引用直接可用，不用再传一遍 */
          if (/^qqbot-media:\/\//i.test(n.src)) continue;
          const blob = await chatNodeBlob(n);
          const data = await blobToBase64(blob);
          const ct = String(blob.type || '');
          const r = await api('/api/media-images/upload', {
            method: 'POST',
            body: JSON.stringify({ name: `panel-${Date.now()}${await chatExtOfBlob(blob)}`, data }),
          });
          const url = String(r?.image?.url || '');
          if (!url) throw new Error('上传后没拿到 qqbot-media 地址');
          repl.set(n.src, url);
          if (r?.image?.imageId) uploaded.push(String(r.image.imageId));
          keepSrc(data, ct);
        }
        /** 已在素材库的图也留一份字节：素材被清掉之后回显才不会变成「未留存」 */
        for (const n of plan.images) {
          if (!/^qqbot-media:\/\//i.test(n.src) || !chatNodeHasBytes(n)) continue;
          if (mediaSrc.length >= 6) break;
          try {
            const blob = await chatNodeBlob(n);
            keepSrc(await blobToBase64(blob), String(blob.type || ''));
          } catch { /* 拿不到就算了，回显退回「未留存」 */ }
        }
        body.markdown = { content: chatApplyAtTags(chatNodesToMarkdown(plan.nodes, repl)) };
        bubbleMarkdown = plan.previewMarkdown || '';
        if (mediaSrc.length) body.mediaSrc = mediaSrc;
      } else {
        /** media / media-text：图**直传富媒体**，一张素材配额都不占 */
        const blob = await chatNodeBlob(plan.images[0]);
        const data = await blobToBase64(blob);
        body.media = {
          fileType: 1,
          fileData: data,
          fileName: `panel-${Date.now()}${await chatExtOfBlob(blob)}`,
        };
        if (plan.mode === 'media-text') body.content = plan.text;
      }
    }
    if (!body.content && !body.markdown && !body.ark && !body.card && !body.media) {
      toast('先输入内容', 'error');
      return;
    }
    /**
     * 自动被动回复（不用手动开关）：
     *   · 加了引用 → 用被引用那条官方 msgId 回（messageReference 也指它）
     *   · 没引用   → 用本会话最新一条官方 msgId 回
     * 后端 outbound 在超出被动窗口时会自动降级成主动消息，不用前端判断。
     */
    const replyId = chatPassiveMsgId();
    if (replyId) body.msgId = replyId;
    if (chat.quote?.msgId) {
      body.messageReference = { message_id: chat.quote.msgId };
      /**
       * 账本要的引用信息（`msgIdx` + 正文）。
       *
       * 官方报文里只有 `message_id`，解不出被引用那条的序号和内容，
       * 出站记账不写这两列的话，**自己发的引用回复在聊天记录里就没有引用条**
       * （别人发的是入站，从官方报文里能解出来，所以显示正常）。
       * 服务端会先拿 `msgId` 反查账本，查不到才用这里的正文兜底。
       */
      body.quote = { msgId: chat.quote.msgId, content: String(chat.quote.text || '').slice(0, 200) };
    }
    /**
     * 乐观发送：先插一条 pending 临时消息，用户立刻看到「发送中」，
     * 成功后被重拉的历史替换，失败则标红并可点重试。
     */
    const clientId = `tmp-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
    const temp = {
      clientId, pending: true, self: true, at: Date.now(),
      /**
       * 气泡用**预览地址**拼的正文：`qqbot-media://` 是伪协议，浏览器加载不了，
       * 拿它渲染会先闪一块「图片未留存」，正是用户报的那个现象。
       */
      content: body.markdown ? (bubbleMarkdown || body.markdown.content) : (body.content || ''),
      media: body.media ? [{ type: String(body.media.fileType || ''), filename: body.media.fileName }] : [],
      ark: body.ark || null,
      /**
       * 图文卡片（msg_type=8）：气泡要立刻显示出来，不能等拉历史。
       * **别叫 `card`**——那个名字在账本里是群名片，会被当成卡片渲染。
       */
      tuwenCard: body.card || null,
    };
    chat.msgs.push(temp);
    pendingTemp = temp;
    chatPaintMsgs();
    if (chat.follow) { const b = $('#chatMsgs'); if (b) b.scrollTop = b.scrollHeight; }
    /**
     * **先把输入框清掉再发请求。**
     *
     * 以前是 `await api()` 之后才清，一次网络往返 200ms–2s，用户按了发送
     * 却看着自己刚打的字还在框里，只能再按一次——观感就是「发送有延迟」。
     * 内容已经在 `body` 里了，留着它没有任何意义。失败再原样放回去。
     */
    const editorSnapshot = $('#chatMd') ? $('#chatMd').innerHTML : '';
    const quoteSnapshot = chat.quote;
    const atSnapshot = chat.atList.slice();
    if ($('#chatText')) $('#chatText').value = '';
    chatRichClear();
    chat.quote = null;
    chat.atList = [];
    if ($('#chatQuote')) $('#chatQuote').hidden = true;
    /** 失败要把输入框还回去：错误气泡虽然能重试，但用户想改一改再发 */
    restoreInput = () => {
      const root = $('#chatMd');
      if (root && editorSnapshot && !root.innerHTML.trim()) root.innerHTML = editorSnapshot;
      chat.quote = quoteSnapshot;
      chat.atList = atSnapshot;
      if ($('#chatQuote')) $('#chatQuote').hidden = !quoteSnapshot;
    };
    const r = await api('/api/send', { method: 'POST', body: JSON.stringify(body) });
    if (r?.ok) {
      const sentAt = Date.now();
      /** 发成功了才释放预览用的 objectURL / 内存里的字节（刚发的图先留着兜底） */
      chatRichClear({ dispose: true, keep: bubbleMedia.map((x) => x.url) });
      if ($('#chatMediaFile')) $('#chatMediaFile').value = '';
      chatPaintInputHl();
      /** 自产自销：这次为图文混排传上去的素材，发完就删，别占配额 */
      chatDropMediaImages(uploaded);
      /**
       * Ark 卡片的图传上去**只是为了换一个公网地址**给客户端拉，
       * 卡片发出去之后素材就没用了，同样要回收（官方只有 100 张配额）。
       */
      if (chat.arkUploaded.length) {
        chatDropMediaImages(chat.arkUploaded);
        chat.arkUploaded = [];
      }
      toast(r?.pending ? '已发出（审核中）' : '已发送', 'ok');
      await chatLoadHistory({ reset: true });
      /** 账本没存上图就用本地预览顶上，别让刚发的图凭空消失 */
      chatPatchLocalMedia(bubbleMedia, sentAt);
    } else {
      restoreInput();
      temp.pending = false;
      temp.failed = true;
      temp.err = String(r?.error || '未知原因');
      temp.retryBody = body;
      chatPaintMsgs();
      toast(`发送失败：${temp.err}`, 'error');
    }
  } catch (e) {
    /**
     * 抛错（网络断 / 上传失败 / 图片读不出）也要收尾：
     * 内容放回输入框、气泡从「发送中」改成失败，否则会一直转圈，
     * 而用户刚打的字已经没了。
     */
    try { restoreInput?.(); } catch { /* 还原失败不影响提示 */ }
    if (pendingTemp) {
      pendingTemp.pending = false;
      pendingTemp.failed = true;
      pendingTemp.err = String(errText(e) || '未知原因');
      chatPaintMsgs();
    }
    toast(`发送失败：${errText(e)}`, 'error');
  } finally {
    if (btn) btn.disabled = false;
  }
}

/** 消息模式切换：只显示对应输入区 */
/**
 * 切换输入区形态。
 *
 * `text` 和 `md` 现在是同一个输入框（用 Markdown 那个，能力更强）——
 * 发送时由 `chatNeedMarkdown()` 自动决定走 `content` 还是 `markdown`，
 * 用户不用先选模式。Ark / 富媒体有专属表单，仍单独切换。
 */
function chatSetMode(mode) {
  chat.mode = mode === 'md' ? 'text' : mode;
  const isText = chat.mode === 'text';
  $$('.chat-mode').forEach((b) => b.classList.toggle('active', b.dataset.mode === chat.mode));
  /** 普通档的输入框不再单独显示，统一用 Markdown 输入框 */
  $('#chatTextRow') && ($('#chatTextRow').hidden = true);
  $('#chatMdRow') && ($('#chatMdRow').hidden = !isText);
  $('#chatArkRow') && ($('#chatArkRow').hidden = chat.mode !== 'ark');
  if (chat.mode === 'ark') chatRenderArkFields();
  $('#chatMediaRow') && ($('#chatMediaRow').hidden = chat.mode !== 'media');
}

/**
 * 这段内容要不要走 Markdown 发送。
 *
 * 官方一条消息只能一种类型：`content` 是纯文本（不解析语法），
 * `markdown` 才认加粗/链接/图片/@。所以只有真用到这些特性时才发 md，
 * 其余保持纯文本——避免用户打个 `**` 就被当语法解析掉。
 */
function chatNeedMarkdown(text) {
  const t = String(text || '');
  if (!t.trim()) return false;
  /** 有 @ 目标：只有 markdown 能真 at */
  if ((chat.atList || []).length) return true;
  if (/!\[[^\]]*\]\([^)]+\)/.test(t)) return true;      // 图片
  if (/\[[^\]]+\]\([^)]+\)/.test(t)) return true;       // 链接
  if (/(\*\*|__)[^\n]+?\1/.test(t)) return true;         // 加粗
  if (/^#{1,6}\s/m.test(t)) return true;                   // 标题
  if (/^\s*[-*+]\s/m.test(t)) return true;                 // 无序列表
  if (/^\s*\d+\.\s/m.test(t)) return true;               // 有序列表
  if (/^\s*>\s/m.test(t)) return true;                     // 引用
  if (/```/.test(t)) return true;                           // 代码块
  if (/`[^`\n]+`/.test(t)) return true;                     // 行内代码
  return false;
}

/** 表情面板：QQ 自带表情（face id）+ 本地收藏图 */
/** 表情面板：收藏表情（本地）+ 素材库（官方 /media-images），不内置 QQ 表情 */
/** 预设尺寸按钮：只填宽，高留空，插入时按原图比例算高（不强制正方形） */
function chatBindEmojiSizePresets() {
  document.querySelectorAll('[data-size-preset]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const w = String(btn.dataset.sizePreset || '');
      const wEl = $('#chatEmojiW');
      const hEl = $('#chatEmojiH');
      if (wEl) wEl.value = w;
      if (hEl) hEl.value = '';
      document.querySelectorAll('[data-size-preset]').forEach((b) => b.classList.toggle('active', b === btn));
    });
  });
}

async function chatToggleEmoji() {
  const panel = $('#chatEmojiPanel');
  if (!panel) return;
  panel.hidden = !panel.hidden;
  /** 关面板就等于取消「给 Ark 字段选图」，否则下次点表情会莫名其妙回填 */
  if (panel.hidden) { chat.arkPick = ''; return; }
  /** 每次打开面板允许重新扫一遍死图 */
  mediaSweepDone = false;
  await chatPaintEmoji();
}
/**
 * 把「插入大小」写到图片节点上，序列化时变成官方 `#宽px #高px`。
 *
 *   · 两个都填 → 原样用
 *   · 只填宽   → 只写宽，高交给后端按原图比例补
 *   · 只填高   → 前端按原图比例反算宽（官方语法只有「宽 高」顺序）
 *   · 都不填   → 不写，后端按真实尺寸补
 *
 * 只有 markdown 出口用得上；走富媒体直发时尺寸由客户端决定，写了也不生效。
 */
function chatEmojiApplySize(img) {
  if (!img) return;
  const wantW = Math.max(0, Math.floor(Number($('#chatEmojiW')?.value || 0)));
  const wantH = Math.max(0, Math.floor(Number($('#chatEmojiH')?.value || 0)));
  if (!wantW && !wantH) return;
  const apply = (w, h) => {
    if (w) img.dataset.w = String(w);
    if (h) img.dataset.h = String(h);
    if (w) { img.style.width = `${w}px`; img.style.height = 'auto'; }
    else if (h) { img.style.width = 'auto'; img.style.height = `${h}px`; }
  };
  if (wantW && wantH) { apply(wantW, wantH); return; }
  /**
   * 只填了一边：**先把这一边同步记上**，另一边按原图比例反算。
   *
   * 同步记是为了让 `chatPlanSend()` 立刻知道「用户要控制尺寸」——
   * 否则图还没 load 完就点发送，判定会当成没填尺寸、走富媒体，尺寸白填。
   *
   * 反算是为了不依赖后端：官方语法只有「宽 高」顺序，缺一个就没法写，
   * 而 `#payload()` 的 `normalizeMarkdownImages()` 只在**这次上传**过
   * （有宽高表）时补得出来；素材库里本来就有的图它补不了。
   */
  const src = String(img.getAttribute('src') || '');
  if (wantW) { img.dataset.w = String(wantW); img.style.width = `${wantW}px`; img.style.height = 'auto'; }
  else { img.dataset.h = String(wantH); img.style.width = 'auto'; img.style.height = `${wantH}px`; }
  if (!src) return;
  const im = new Image();
  im.onload = () => {
    const nw = im.naturalWidth;
    const nh = im.naturalHeight;
    /** 读不到原始比例就只留用户填的那一边，交给后端（有宽高表时）补 */
    if (!nw || !nh) return;
    if (wantW) apply(wantW, Math.max(1, Math.round((nh * wantW) / nw)));
    else apply(Math.max(1, Math.round((nw * wantH) / nh)), wantH);
  };
  im.src = src;
}

/** 素材库死图清理：一次打开只扫一遍，删完重绘时不要再扫（会自激） */
let mediaSweepDone = false;

/**
 * 素材库里「图已经没了、条目还占着配额」的清理。
 *
 * 官方素材的 `previewUrl` 是短时效预签名，文件本身也可能在服务端被回收
 * （COS 上只剩 NoSuchKey）。这类条目在面板里永远是一块破图，却照样占着
 * 机器人级 100 张的配额——攒满之后所有预上传都报 40035007，而用户
 * 从「素材」页根本看不出是哪几张在占地方。
 *
 * 判定口径保守：**只删「缩略图加载失败 + 复核仍取不到字节」的**。
 * `<img>` 的 onerror 也可能只是一次网络抖动，所以删之前再 fetch 一次
 * 同源代理地址；还失败才动手。网络异常（fetch 抛错）一律当「不知道」，不删。
 *
 * @param {Array<object>} items   `/api/media-images` 返回的列表
 * @param {(x:object)=>string} proxyOf 列表项 → 同源预览地址
 */
function chatSweepDeadMedia(items, proxyOf) {
  const box = $('#chatEmojiList');
  if (mediaSweepDone || !box || !Array.isArray(items) || !items.length) return;
  mediaSweepDone = true;
  /** imageId → 预览地址：只收「缩略图确实没显示出来」的那些 */
  const suspect = new Map();
  box.querySelectorAll('.chat-emoji-item').forEach((btn) => {
    const id = String(btn.getAttribute('title') || '');
    const proxy = String(btn.dataset.show || '');
    const im = btn.querySelector('img');
    if (!id || !proxy || !im) return;
    const mark = () => { if (!suspect.has(id)) suspect.set(id, proxy); };
    /** 已经加载完但宽度为 0 = 破图；还在加载就等 error 事件 */
    if (im.complete && im.naturalWidth === 0) mark();
    else im.addEventListener('error', mark, { once: true });
  });
  if (!suspect.size) return;
  /** 给慢图留点时间再复核：3 秒还没出来的，基本就是真没了 */
  setTimeout(async () => {
    const dead = [];
    for (const [id, proxy] of suspect) {
      try {
        const r = await fetch(proxy, { cache: 'no-store' });
        if (!r.ok) dead.push(id);
      } catch { /* 网络异常 ≠ 死图，跳过 */ }
    }
    if (!dead.length) return;
    try {
      const r = await api('/api/media-images/delete', {
        method: 'POST',
        body: JSON.stringify({ imageIds: dead, confirm: true, bot: CURRENT_BOT || undefined }),
      });
      const n = Array.isArray(r?.deleted) ? r.deleted.length : 0;
      if (!n) return;
      toast(`已清理 ${n} 张失效素材`, 'ok');
      await chatPaintEmoji();
    } catch { /* 删不掉不影响用素材 */ }
  }, 3000);
}

async function chatPaintEmoji() {
  const box = $('#chatEmojiList');
  if (!box) return;
  /**
   * 点一张表情：**直接插进正文，不上传素材库**。
   *
   * 以前是「插入即上传」，于是随手插一张又删掉、或者只发一条图文，
   * 素材库里都会多一张永远不清理的图——攒满官方 100 张配额之后所有上传都会失败。
   * 现在只在节点上记地址（`data-src`），发送时由 `chatPlanSend()` 决定：
   *   · 单图 + 纯文本 → 直传富媒体（`msg_type=7`），一张配额都不占；
   *   · 真要图文混排   → 那时才上传换 `qqbot-media://` 引用，而且发完即删。
   *
   * @param {string} url     发送用的地址（`qqbot-media://…` 或同源图片地址）
   * @param {string} name    显示名（只用于「最近使用」）
   * @param {string} showUrl `<img>` 用的预览地址——素材库的原地址要票据、还跨域，
   *                         一律走同源代理，不然输入框里是破图
   */
  const insertImage = (url, name = '', showUrl = '') => {
    const panel = $('#chatEmojiPanel');
    if (!url) return;
    /**
     * Ark 字段选图模式：点这张图不是插进正文，而是换成公网地址回填字段。
     * `showUrl` 是同源代理，能 fetch 到字节；`url` 可能是 `qqbot-media://`。
     */
    if (chat.arkPick) {
      const key = chat.arkPick;
      chat.arkPick = '';
      if (panel) panel.hidden = true;
      chatArkFillImage(key, showUrl || url, name);
      return;
    }
    try {
      const img = chatRichInsertImage(url, showUrl || url);
      chatEmojiApplySize(img);
      chatSetMode('text');
      /**
       * 填了「插入大小」就提前说清楚：富媒体出口（`msg_type=7`）没有尺寸字段，
       * 要按指定大小显示只能走图文排版（会占一张素材配额，发完即删）。
       * 不说的话用户会以为尺寸白填了。
       */
      const sized = Boolean(img?.dataset.w || img?.dataset.h);
      toast(sized ? '已插入正文（按指定大小显示，这条走图文排版）' : '已插入正文，可以接着输入文字', 'ok');
    } catch (e) {
      toast(`表情插入失败：${errText(e)}`, 'error');
    }
    if (panel) panel.hidden = true;
  };
  /** 最近使用：localStorage 跨会话（对齐锅巴），存 {url, name, showUrl} */
  const RECENT_KEY = 'qqbot_chat_recent_emoji';
  const loadRecent = () => { try { return JSON.parse(localStorage.getItem(RECENT_KEY) || '[]'); } catch { return []; } };
  const saveRecent = (url, name, showUrl = '') => {
    if (!url) return;
    const list = loadRecent().filter((x) => x?.url !== url);
    list.unshift({ url, name: name || '', showUrl });
    try { localStorage.setItem(RECENT_KEY, JSON.stringify(list.slice(0, 24))); } catch { /* 存储满就算了 */ }
  };
  /** 点一张图：记入最近 + 插入正文（url 用于发送，showUrl 用于 <img> 显示） */
  const pick = (url, name, showUrl = '') => { saveRecent(url, name, showUrl); insertImage(url, name, showUrl); };
  try {
    if (chat.emojiTab === 'emoji') {
      /** Emoji：manifest 里的 emoji 表情组，点击插字符（机器人按文本发，不占图片额度） */
      const d = await fetch('/faces/manifest.json').then((r) => r.json()).catch(() => null);
      const grp = (d?.groups || []).find((g) => String(g?.name || '').toLowerCase().includes('emoji'));
      const items = (grp?.items || []).filter((x) => x?.text);
      box.innerHTML = items.length
        ? `<div class="hint">Emoji ${items.length} 个 · 点击插入（按文本发）</div>` +
          items.map((x, i) => `<button type="button" class="chat-emoji-item chat-emoji-char" data-emoji-idx="${i}" title="${escapeHtml(String(x.name || ''))}">${escapeHtml(String(x.text))}</button>`).join('')
        : '<span class="hint">Emoji 列表加载失败</span>';
      box.querySelectorAll('[data-emoji-idx]').forEach((el) => el.addEventListener('click', () => {
        const x = items[Number(el.dataset.emojiIdx)];
        /** 直接插字符到富文本编辑器，跟着正文一起发 */
        const node = document.createTextNode(String(x?.text || ''));
        chatRichInsert(node);
      }));
    } else if (chat.emojiTab === 'recent') {
      const items = loadRecent();
      box.innerHTML = items.length
        ? `<div class="hint">最近使用 ${items.length} 张 · 点击插入</div>` +
          items.map((x) => `<button type="button" class="chat-emoji-item" data-url="${escapeHtml(String(x.url || ''))}" data-show="${escapeHtml(String(x.showUrl || ''))}" title="${escapeHtml(String(x.name || ''))}"><img src="${escapeHtml(String(x.showUrl || x.url || ''))}" alt="表情"></button>`).join('')
        : '<span class="hint">还没有使用记录，点收藏或素材里的表情后会存到这里</span>';
      box.querySelectorAll('[data-url]').forEach((el) => el.addEventListener('click', () => pick(el.dataset.url, el.title, el.dataset.show)));
    } else if (chat.emojiTab === 'media') {
      /** 官方素材库：机器人级 100 张，跨会话复用 */
      const d = await api('/api/media-images');
      const items = Array.isArray(d?.images) ? d.images : [];
      const proxyOf = (x) => `/api/media-images/${encodeURIComponent(String(x.imageId || ''))}/file${CURRENT_BOT ? `?bot=${encodeURIComponent(CURRENT_BOT)}` : ''}`;
      box.innerHTML = items.length
        ? `<div class="hint">素材库 ${Number(d?.total) || items.length}/${Number(d?.quota) || 100} · 点击插入</div>` +
          items.map((x) => {
          const proxy = proxyOf(x);
          return `<button type="button" class="chat-emoji-item" data-url="${escapeHtml(String(x.url || ''))}" data-show="${escapeHtml(proxy)}" title="${escapeHtml(String(x.imageId || ''))}"><img src="${escapeHtml(proxy)}" alt="素材"></button>`;
        }).join('')
        : '<span class="hint">素材库还没有图片，到「素材」页上传</span>';
      box.querySelectorAll('[data-url]').forEach((el) => el.addEventListener('click', () => pick(el.dataset.url, el.title, el.dataset.show)));
      /** 打开这一页顺手清一次死图：预览地址已经取不到字节的，官方侧也不会再渲染 */
      chatSweepDeadMedia(items, proxyOf);
    } else {
      /** 本地收藏：右键消息图片收藏，永久保存，不占官方配额 */
      const d = await api('/api/ledger/emoji');
      const items = Array.isArray(d?.items) ? d.items : [];
      box.innerHTML = items.length
        ? `<div class="hint">收藏表情 ${items.length} 张 · 点击插入</div>` +
          items.map((x) => `<button type="button" class="chat-emoji-item" data-url="${escapeHtml(String(x.url || ''))}" title="收藏表情"><img src="${escapeHtml(String(x.url || ''))}" alt="表情"></button>`).join('')
        : '<span class="hint">还没有收藏，右键消息里的图片收藏</span>';
      box.querySelectorAll('[data-url]').forEach((el) => el.addEventListener('click', () => pick(el.dataset.url, el.title)));
    }
  } catch (e) { box.innerHTML = `<span class="hint">加载失败：${escapeHtml(errText(e))}</span>`; }
}

/* ---------------- QQ 内置小黄脸：名字 → 协议 faceId ---------------- */
/** 名字→id，来自框架 FACE_TABLE（含别名），异步加载，失败就显示文字 */
let qqFaceNames = null;
/**
 * 已下载的表情图 id 集合（`/api/faces/status` 的 `ids`）；null = 还没查。
 *
 * 表情图**不随安装包分发**（4MB，多数人根本不看聊天记录），用户点一次
 * 「下载」才落到 `data/faces/`。所以前端必须先问一遍「哪些图真的有」，
 * 没有的不能渲染成 `<img>`——否则就是一块破图。
 */
let qqFaceAvail = null;
/** 最近一次拿到的表情图状态，配置页和聊天页提示条共用 */
let facesStat = null;

/**
 * 名字表 + 表情图状态，一次并行加载。
 *
 * 两个必须一起到位：只加载名字的话，`chatFaceSrc()` 会给出一个不存在的
 * `/api/faces/<id>.png`，浏览器渲染出来就是一块破图。
 */
function chatLoadFaceNames() {
  if (qqFaceNames && qqFaceAvail) return Promise.resolve(qqFaceNames);
  return Promise.all([
    fetch('/faces/names.json').then((r) => r.json()).catch(() => null),
    api('/api/faces/status').catch(() => null),
  ]).then(([m, st]) => {
    qqFaceNames = m || {};
    facesStat = st || null;
    /**
     * 状态没拿到时**不能缓存成空集合**：那样整个页面生命周期内所有表情都会
     * 退成文字，非得刷新才恢复。置 null 表示「还不知道」，下次调用会重试，
     * 期间 `chatFaceSrc()` 照常给地址，真 404 了还有 error 兜底。
     */
    qqFaceAvail = st ? new Set((Array.isArray(st.ids) ? st.ids : []).map(String)) : null;
    /** 状态到手后刷一次 UI；聊天区已渲染过的话再画一遍，把文字表情换成图 */
    try { chatPaintFacesStatus(); } catch { /* 配置页可能还没渲染 */ }
    if (chat.msgs.length) { try { chatPaintMsgs(); } catch { /* 没选会话 */ } }
    /** 没拿到状态：过几秒重试，别让一次抖动变成「整页表情都没图」 */
    if (!st) scheduleFaceRetry();
    return qqFaceNames;
  }).catch(() => null);
}

/** 状态拉取失败的重试计数；只在自动重试里加，用户点刷新会清零 */
let faceRetry = 0;
function scheduleFaceRetry() {
  if (faceRetry >= 3) return;
  faceRetry += 1;
  setTimeout(() => {
    qqFaceNames = null;
    qqFaceAvail = null;
    chatLoadFaceNames();
  }, 4000 * faceRetry);
}

/**
 * 名字 → 图片地址；不认识 / 还没下载 / 状态未知都返回空串。
 *
 * 空串不是失败，是让调用方回退成文字：
 *   · QQ 有 60 多个表情（旧版闪电、足球…）任何公开资源库都拿不到图；
 *   · 状态还没到手时也不能硬给地址——那会一口气打出几十个必 404 的请求，
 *     重绘时才换成图，属于白折腾。
 */
function chatFaceSrc(name) {
  const id = qqFaceNames?.[String(name || '').trim()];
  if (id === undefined || id === null) return '';
  if (!qqFaceAvail) return '';
  if (!qqFaceAvail.has(String(id))) return '';
  return `/api/faces/${id}.png`;
}

/* ---------------- 表情图下载（配置页 + 聊天页提示条） ---------------- */

/** 把 `facesStat` 刷到配置页和聊天页提示条上 */
function chatPaintFacesStatus() {
  const st = facesStat;
  const msg = $('#facesStatusMsg');
  const prog = $('#facesProgress');
  const btn = $('#facesDownload');
  const bar = $('#chatFacesHint');
  if (!st) {
    if (msg) msg.textContent = '拿不到状态（面板接口异常）';
    if (bar) bar.hidden = true;
    return;
  }
  const mb = (Number(st.bytes) || 0) / 1048576;
  if (msg) {
    msg.textContent = st.running
      ? `正在下载… ${st.done}/${st.total}`
      : st.ready
        ? `已下载 ${st.downloaded} 张（${mb.toFixed(1)}MB）${st.at ? ` · ${new Date(st.at).toLocaleString('zh-CN')}` : ''}`
        : '还没下载：聊天记录里的表情会显示成 [微笑] 这样的文字';
  }
  if (prog) prog.textContent = st.running ? `${st.done}/${st.total}` : String(st.error || '');
  if (btn) {
    btn.disabled = Boolean(st.running);
    btn.textContent = st.running ? '下载中…' : (st.ready ? '重新下载' : '下载表情图');
  }
  /** 聊天页只在「还没下过」时提示，下过一次就不再打扰 */
  if (bar) bar.hidden = Boolean(st.ready);
}

/** 轮询下载进度；`running` 变 false 就停 */
let facesPollTimer = null;
function chatPollFaces() {
  clearTimeout(facesPollTimer);
  /** 连续失败上限：后端一直 500 时不能每 2 秒重试到天荒地老 */
  let fails = 0;
  const tick = async () => {
    try {
      const st = await api('/api/faces/status');
      fails = 0;
      facesStat = st || null;
      if (Array.isArray(st?.ids)) qqFaceAvail = new Set(st.ids.map(String));
      chatPaintFacesStatus();
      if (st?.running) { facesPollTimer = setTimeout(tick, 900); return; }
      if (st?.ready) {
        toast(`表情图已就绪：${st.downloaded} 张`, 'ok');
        /** 名字表已加载就重绘一次，让聊天记录里的文字表情变成图 */
        if (qqFaceNames && chat.msgs.length) chatPaintMsgs();
      } else if (st?.error) {
        toast(`表情图下载失败：${st.error}`, 'error');
      }
    } catch {
      if (++fails > 10) { chatPaintFacesStatus(); return; }
      facesPollTimer = setTimeout(tick, 2000);
    }
  };
  tick();
}

async function chatDownloadFaces() {
  const btn = $('#facesDownload');
  if (btn) btn.disabled = true;
  try {
    await api('/api/faces/download', { method: 'POST', body: JSON.stringify({}) });
    toast('开始下载表情图', 'ok');
    chatPollFaces();
  } catch (e) {
    toast(`下载启动失败：${errText(e)}`, 'error');
    if (btn) btn.disabled = false;
  }
}

/**
 * 把正文里的 `【表情: 名字】` 染成小黄脸缩略图。
 * 只在**没有 media 填这个位置**时调用；有 media 的占位符由图片流程处理。
 *
 * 拿不到图的退成 `[名字]` 而不是原样留着 `【表情: 名字】`——后者是账本里的
 * 内部标记，不该露给用户看。
 */
function chatRenderInlineFaces(escapedHtml) {
  /** 入参是**已 escape 过的** HTML（chatHighlightAt 的输出），这里不能再 escape，
   *  否则生成的 `<img>` 会被二次转义成 `&lt;img ...&gt;` 直接显示成文字。 */
  return String(escapedHtml || '').replace(/【表情[:：]\s*([^】]+)】/g, (full, name) => {
    const src = chatFaceSrc(String(name).trim());
    if (src) return `<img class="chat-inline-face" src="${src}" alt="${full}" title="${full}">`;
    /** `name` 已经是转义过的，直接包方括号是安全的 */
    return `<span class="chat-inline-face-text" title="${full}">[${name}]</span>`;
  });
}

/** 从已加载的消息里找这个人的头像（SSE 报文没带头像时兜底） */
function chatAvatarOf(userId) {
  if (!userId) return '';
  for (let i = chat.msgs.length - 1; i >= 0; i -= 1) {
    const m = chat.msgs[i];
    if (String(m?.userId || '') === userId && m?.avatar) return String(m.avatar);
  }
  return '';
}

/** 从已加载消息里找这个人的昵称（本条没带昵称时兜底，别显示 openid） */
function chatNameOf(userId) {
  if (!userId) return '';
  for (let i = chat.msgs.length - 1; i >= 0; i -= 1) {
    const m = chat.msgs[i];
    if (String(m?.userId || '') !== userId) continue;
    const n = String(m?.card || m?.nickname || m?.userName || '').trim();
    if (n) return n;
  }
  return '';
}

/**
 * SSE 实时增量：**复用全局 `/api/stream` 连接**，不再单独建一条。
 *
 * 以前这里和 `connectStream()` 各建一条 EventSource：浏览器 HTTP/1.1 同域
 * 只允许 6 个并发连接，两条 SSE 常驻 + 5 秒轮询就把连接池占满，
 * 其他请求排队 → 刷新页面一直转圈、SSE 互相挤断（用户反馈「一会在线一会断开」）。
 * 消息监听改由 `connectStream()` 统一挂到同一条连接上。
 */
function chatConnectStream() {
  chat.sseShared = true;
  /**
   * **不在这里建连接**：启动时 `activateTab('chat')` 早于 `loadBots()`，
   * 那会儿 CURRENT_BOT 还是空，建出来就是一条 `/api/stream?` 的野连接，
   * 和启动流程随后建的 `?bot=main` 一起常驻，把浏览器并发吃满。
   * 连接统一由启动流程的 `connectStream()` 建，断了它自己会重连。
   */
}

/**
 * 处理 SSE 推来的入站消息（由全局连接统一回调）。
 * @param {MessageEvent} ev
 */
function chatOnSseMessage(ev) {
  try {
    const m = JSON.parse(ev.data);
    if (!chat.current) return;
    const sameChat = String(m?.chatId || '') === chat.current.chatId && String(m?.kind || '') === chat.kind;
    if (!sameChat) {
      const key = `${m?.kind || chat.kind}:${m?.chatId}`;
      const n = (chat.unread.get(key) || 0) + 1;
      chat.unread.set(key, n);
      chatSaveMeta(key, { unread: n });
      chatPaintSessions();
      return;
    }
    /**
     * SSE 推的是入站事件（自己发的走发送后的历史重拉），self 保持 false。
     * 从会话缓存补 card/avatar（bus 源头没带），并透传 ark / mentioned 供渲染。
     */
    const sess = chat.sessions.find((x) => String(x?.chatId) === String(m?.chatId) && String(x?.kind || chat.kind) === String(m?.kind || chat.kind));
    const row = {
      /** SSE 消息没有账本 seq：用递减负数，避免 Math.min() 把它当最小 seq 污染翻页游标 */
      seq: -(++chat.liveSeq), self: false, msgId: String(m?.msgId || m?.id || ''), msgIdx: String(m?.msgIdx || ''),
      refMsgIdx: String(m?.refMsgIdx || ''), quoted: String(m?.quoted || ''),
      at: Number(m?.at) || Date.now(), content: String(m?.content || ''),
      userId: String(m?.userId || ''), userName: String(m?.userName || ''),
      /** 群昵称 / QQ 全局昵称分开存，气泡上「群名片 + 小字昵称」要用 */
      card: String(m?.card || m?.userName || ''),
      nickname: String(m?.nickname || ''),
      /**
       * 头像兜底顺序：本条报文 → 同一个人最近一条有头像的消息 → 会话头像。
       * SSE 以前拿不到 avatar，新消息全成了首字占位。
       */
      avatar: String(m?.avatar || chatAvatarOf(String(m?.userId || '')) || sess?.avatar || ''),
      mentioned: Boolean(m?.mentioned),
      attachments: Array.isArray(m?.attachments) ? m.attachments : [],
      elements: Array.isArray(m?.elements) ? m.elements : [],
      ark: m?.ark || null,
      /** SSE 也保留 subType/宽高/文件名——丢了这些表情包会被当大图、长图判断也失效 */
      media: (Array.isArray(m?.attachments) ? m.attachments : []).filter((a) => a?.url).map((a) => ({
        t: String(a?.type || ''), type: String(a?.type || ''), url: a.url,
        subType: a?.subType ?? a?.sub_type, w: a?.w ?? a?.width, h: a?.h ?? a?.height,
        filename: a?.filename || a?.file, size: a?.size,
      })),
    };
    chat.msgs = chatDedupe([...chat.msgs, row]);
    chatRefreshLastMsgId();
    chatPaintMsgs();
    const box = $('#chatMsgs');
    if (chat.follow && box) box.scrollTop = box.scrollHeight;
    else { chat.newCount += 1; chatPaintNewTip(); }
  } catch { /* 忽略脏数据 */ }
}

/** 绑定一次性事件（页签是常驻 DOM，多次初始化会重复绑，用 dataset 标记幂等） */
function chatBind() {
  const root = $('#tab-chat');
  if (!root || root.dataset.bound) return;
  root.dataset.bound = '1';
  /** 分界线（上次离开时最新消息的 seq）从本地恢复，刷新后也认这个断点 */
  chatLoadSeen();
  /**
   * 消息区事件委托：重绘只换 innerHTML，监听器挂在容器上绑一次长期有效。
   * 以前每渲染一屏要绑几百个监听器，占掉一次重绘 11ms 里的 8ms。
   * load/error 不冒泡，所以这两类用捕获阶段。
   */
  const chatMsgBox = $('#chatMsgs');
  if (chatMsgBox) {
    chatMsgBox.addEventListener('contextmenu', (e) => {
      const el = e.target?.closest?.('.chat-msg');
      const bubble = el?.querySelector('.chat-bubble');
      if (!bubble?.dataset.msg) return;
      e.preventDefault();
      chatContextMenu(e, bubble.dataset.msg);
    });
    chatMsgBox.addEventListener('click', (e) => {
      const moreBtn = e.target?.closest?.('#chatMore');
      if (moreBtn) {
        if (moreBtn.disabled) return;
        moreBtn.disabled = true;
        moreBtn.textContent = '加载中…';
        chatLoadHistory({ keepScroll: true })
          .finally(() => { moreBtn.disabled = false; moreBtn.textContent = '↑ 加载更早的消息'; });
        return;
      }
      const retryEl = e.target?.closest?.('[data-retry]');
      if (retryEl) { chatRetrySend(retryEl.dataset.retry); return; }
      const userEl = e.target?.closest?.('[data-user]');
      if (userEl) chatShowPerson(userEl.dataset.user);
    });
    chatMsgBox.addEventListener('load', (e) => {
      const img = e.target;
      if (img?.tagName !== 'IMG') return;
      img.closest('.chat-img-wrap')?.classList.remove('is-loading', 'is-error');
    }, true);
    chatMsgBox.addEventListener('error', (e) => {
      const img = e.target;
      if (img?.tagName !== 'IMG') return;
      /** 头像：官方头像 URL 签名会过期，换回首字按钮 */
      if (img.dataset.user && !img.classList.contains('chat-media-img')) {
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.className = 'chat-avatar';
        btn.dataset.user = img.dataset.user || '';
        btn.textContent = img.dataset.initial || '?';
        img.replaceWith(btn);
        return;
      }
      const wrap = img.closest('.chat-img-wrap');
      if (wrap) { wrap.classList.remove('is-loading'); wrap.classList.add('is-error'); }
      /** 转发图直链过期：按需缓存到本地代理再重试（每张只试一次） */
      const url = img.dataset.qqUrl || '';
      if (url && img.dataset.retried !== '1') {
        img.dataset.retried = '1';
        api('/api/ledger/media/cache', { method: 'POST', body: JSON.stringify({ url, bot: CURRENT_BOT }) })
          .then((r) => { if (r?.ok && r?.url) img.src = r.url; })
          .catch(() => { /* 拿不到就留破图，别无限重试 */ });
      }
    }, true);
  }
  /** 页面隐藏/关闭前记一次分界线，下次进来才知道从哪开始算新消息 */
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState !== 'hidden') return;
    try { chatMarkSeen(); } catch { /* 页面在卸载，失败无所谓 */ }
  });
  $$('.chat-kind').forEach((b) => b.addEventListener('click', () => {
    chat.kind = b.dataset.kind;
    $$('.chat-kind').forEach((x) => x.classList.toggle('active', x === b));
    chat.current = null;
    chat.msgs = [];
    /** 清标题但**不要**写「加载中」占位：并发请求被序号保护丢弃时会永久卡住 */
    if ($('#chatTitle')) $('#chatTitle').textContent = '';
    $('#chatComposer') && ($('#chatComposer').hidden = true);
    $('#chatHead') && ($('#chatHead').hidden = true);
    $('#chatEmpty') && ($('#chatEmpty').hidden = false);
    root.querySelector('.chat-body')?.classList.remove('chat-detail');
    chatLoadSessions();
  }));
  $('#chatSearch')?.addEventListener('input', () => chatLoadSessions());
  /** 输入框 @ 高亮：输入/滚动时同步叠层 */
  for (const id of ['chatText']) {
    const ta = document.getElementById(id);
    if (!ta) continue;
    ta.addEventListener('input', chatPaintInputHl);
    ta.addEventListener('scroll', chatPaintInputHl);
    /**
     * 删除 @昵称 作为一个整体：光标紧跟在 @昵称 后面按退格、或紧跟在前面按删除，
     * 直接吞掉整段（不能只删一个字符留下一个孤立 @）。
     */
    ta.addEventListener('keydown', (e) => {
      if (e.key !== 'Backspace' && e.key !== 'Delete') return;
      const v = ta.value;
      const pos = ta.selectionStart;
      if (pos !== ta.selectionEnd) return;
      /** 光标后的 @昵称（Delete）：pos 正指向 @ */
      if (e.key === 'Delete') {
        const m = v.slice(pos).match(/^@[\u4e00-\u9fa5A-Za-z0-9_]{1,20}/);
        if (m) { e.preventDefault(); ta.value = v.slice(0, pos) + v.slice(pos + m[0].length); ta.selectionStart = ta.selectionEnd = pos; chatPaintInputHl(); }
        return;
      }
      /** 光标前的 @昵称（Backspace）：pos 正好在昵称末尾 */
      const before = v.slice(0, pos);
      const m = before.match(/@[\u4e00-\u9fa5A-Za-z0-9_]{1,20}$/);
      if (m) {
        e.preventDefault();
        const start = pos - m[0].length;
        ta.value = before.slice(0, start) + v.slice(pos);
        ta.selectionStart = ta.selectionEnd = start;
        chatPaintInputHl();
      }
    });
  }
  chatPaintInputHl();
  $('#chatBack')?.addEventListener('click', () => {
    root.querySelector('.chat-body')?.classList.remove('chat-detail');
    chat.current = null;
    chatPaintSessions();
  });
  $('#chatReload')?.addEventListener('click', () => chatLoadHistory({ reset: true }));
  /**
   * 滚动跟随：用 grew 区分「内容长高」和「用户主动滚动」——
   * 图片 lazy 加载让 scrollHeight 变大时不能误把 follow 置 false。
   */
  let lastChatHeight = 0;
  $('#chatMsgs')?.addEventListener('scroll', () => {
    const box = $('#chatMsgs');
    if (!box) return;
    const grew = box.scrollHeight !== lastChatHeight;
    lastChatHeight = box.scrollHeight;
    /** 重绘自己触发的 scroll 事件：只更新高度基准，不要再调整窗口（否则自激抖动） */
    if (chat.painting) return;
    if (!grew) {
      chat.follow = box.scrollHeight - box.scrollTop - box.clientHeight < 60;
      if (chat.follow) chat.newCount = 0;
      chatPaintNewTip();
    }
    if (box.scrollTop < 40) {
      /** 靠近顶部：窗口往前推一屏（数据已在内存），推到 0 再向服务端要更早的 */
      if ((chat.renderStart || 0) > 0) {
        chat.vstart = Math.max(0, (chat.renderStart || 0) - CHAT_VWIN);
        /** chatPaintMsgs 内部已按锚点还原位置，这里不要再手动补偿（会补两次） */
        chatPaintMsgs();
      } else if (chat.hasMore) {
        chatLoadHistory({ keepScroll: true });
      }
    } else if (box.scrollTop + box.clientHeight > box.scrollHeight - 40) {
      /**
       * 靠近底部：直接切回「跟随最新」。
       * 以前是一屏一屏往后推窗口——每推一屏就整块重绘一次，滚到底时
       * 连续触发就成了「抽搐」。到底了只需一次 vstart=null。
       */
      if (chat.vstart != null) {
        chat.vstart = null;
        chatPaintMsgs();
      }
    }
  });
  /** 图片陆续加载/内容变高时，只要人还在底部就持续贴底（对齐锅巴 ResizeObserver） */
  const chatBoxEl = $('#chatMsgs');
  if (chatBoxEl && globalThis.ResizeObserver) {
    new ResizeObserver(() => {
      const box = $('#chatMsgs');
      if (!box) return;
      lastChatHeight = box.scrollHeight;
      if (chat.follow) box.scrollTop = box.scrollHeight;
    }).observe(chatBoxEl);
  }
  $('#chatNew')?.addEventListener('click', async () => {
    const act = $('#chatNew')?.dataset.act || 'latest';
    /** split = 跳到「上次离开时最新那条」的断点；latest = 直接回最新 */
    if (act === 'split') { await chatJumpToSplit(); return; }
    chatScrollToLatest();
  });
  $$('.chat-mode').forEach((b) => b.addEventListener('click', () => chatSetMode(b.dataset.mode)));
  chatBindEmojiSizePresets();
  chatLoadFaceNames();
  /** 表情图下载：配置页两个按钮 + 聊天页提示条里的链接 */
  $('#facesDownload')?.addEventListener('click', chatDownloadFaces);
  $('#facesRefresh')?.addEventListener('click', async () => {
    /** 清缓存重拉：名字表 + 状态一起，否则 status 首次失败后要刷新页面才恢复 */
    qqFaceNames = null;
    qqFaceAvail = null;
    faceRetry = 0;
    try {
      await chatLoadFaceNames();
      const st = facesStat;
      if (st?.running) chatPollFaces();
      toast('状态已刷新', 'ok');
    } catch (e) { toast(`刷新失败：${errText(e)}`, 'error'); }
  });
  $('#chatFacesDownload')?.addEventListener('click', (e) => { e.preventDefault(); chatDownloadFaces(); });
  /** 输入区默认形态：HTML 里 chatMdRow 带 hidden，不主动切一次输入框就是隐形的 */
  chatSetMode(chat.mode || 'text');
  $('#chatArkTpl')?.addEventListener('change', chatRenderArkFields);
  $('#chatMediaPick')?.addEventListener('click', () => $('#chatMediaFile')?.click());
  $('#chatMediaFile')?.addEventListener('change', (e) => {
    const picked = [...(e.target?.files || [])].slice(0, 9);
    chat.mediaFiles = picked;
    chatRenderMediaList();
    e.target.value = '';
  });
  $('#chatSend')?.addEventListener('click', chatSend);
  $('#chatText')?.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); chatSend(); }
  });
  /** 富文本输入框：Enter 发送，Shift+Enter 换行；中文输入法选词时的 Enter 不能当发送 */
  $('#chatMd')?.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) { e.preventDefault(); chatSend(); }
  });
  /**
   * 拖动输入框下边缘改高度。
   * 高度记在 localStorage，刷新后保持；范围 60–420px。
   */
  (() => {
    const handle = $('#chatResizeHandle');
    const box = $('#chatMd');
    if (!handle || !box) return;
    try {
      const saved = Number(localStorage.getItem('chatInputH') || 0);
      if (saved >= 60 && saved <= 420) box.style.height = `${saved}px`;
    } catch { /* 隐私模式忽略 */ }
    let dragging = false;
    let startY = 0;
    let startH = 0;
    const onMove = (e) => {
      if (!dragging) return;
      /** 手柄在上边缘：鼠标往上（clientY 变小）输入框变高 */
      const h = Math.min(420, Math.max(60, startH - (e.clientY - startY)));
      box.style.height = `${h}px`;
    };
    const onUp = () => {
      if (!dragging) return;
      dragging = false;
      document.body.style.userSelect = '';
      try { localStorage.setItem('chatInputH', String(Math.round(box.getBoundingClientRect().height))); } catch { /* 忽略 */ }
      window.removeEventListener('mousemove', onMove);
      window.removeEventListener('mouseup', onUp);
    };
    handle.addEventListener('mousedown', (e) => {
      dragging = true;
      startY = e.clientY;
      startH = box.getBoundingClientRect().height;
      document.body.style.userSelect = 'none';
      e.preventDefault();
      window.addEventListener('mousemove', onMove);
      window.addEventListener('mouseup', onUp);
    });
  })();
  /** 右键输入框里的图片：弹尺寸菜单（设宽高 / 删除） */
  $('#chatMd')?.addEventListener('contextmenu', (e) => {
    const img = e.target?.closest?.('img.chat-input-emoji');
    if (!img) return;
    e.preventDefault();
    chatRichImageMenu(img, e.clientX, e.clientY);
  });
  /**
   * 粘贴：图片插成真图片节点（字节留在内存，发送时才决定出口），
   * 其它一律当纯文本（避免把外部网页 HTML 连同样式一起带进编辑器）。
   */
  $('#chatMd')?.addEventListener('paste', async (e) => {
    const dt = e.clipboardData || window.clipboardData;
    /** 剪贴板里的图片项：截图 Ctrl+V、复制图片都走这里 */
    const imgs = [...(dt?.items || [])]
      .filter((it) => it.kind === 'file' && String(it.type || '').startsWith('image/'))
      .map((it) => it.getAsFile())
      .filter(Boolean);
    if (!imgs.length) {
      e.preventDefault();
      const txt = dt?.getData('text/plain') || '';
      document.execCommand('insertText', false, txt);
      return;
    }
    e.preventDefault();
    /**
     * 只把字节挂进输入框，**不上传**。
     *
     * 以前粘贴一张图就往素材库传一张，用户可能只是粘上来看一眼又删掉——
     * 图却永远留在官方 100 张配额里。现在发送时才按内容形态决定走哪条出口
     * （见 `chatPlanSend()`）。
     */
    for (const file of imgs) {
      try {
        chatRichInsertLocalFile(file);
        chatSetMode('text');
      } catch (err) {
        toast(`粘贴图片失败：${errText(err)}`, 'error');
      }
    }
  });
  $('#chatEmojiBtn')?.addEventListener('click', chatToggleEmoji);
  $$('[data-emoji-tab]').forEach((b) => b.addEventListener('click', () => {
    chat.emojiTab = b.dataset.emojiTab;
    $$('[data-emoji-tab]').forEach((x) => x.classList.toggle('active', x === b));
    /** 切到「素材库」时重新扫一遍死图 */
    if (chat.emojiTab === 'media') mediaSweepDone = false;
    chatPaintEmoji();
  }));
  $('#chatRawClose')?.addEventListener('click', () => $('#chatRawDlg')?.close?.());
  /** 图片点击放大：缩放 / 重置 / 下载（对齐锅巴的预览器） */
  let lbScale = 1;
  const lbImg = $('#chatLbImg');
  /** 用 width/height 缩放（配合 flex 居中），不用 transform——后者在可滚动容器里视觉中心会跑偏 */
  const lbStage = document.querySelector('.chat-lb-stage');
  const lbApply = () => {
    if (!lbImg) return;
    const w = Number(lbImg.dataset.w) || 0;
    const h = Number(lbImg.dataset.h) || 0;
    lbImg.style.width = w ? `${Math.round(w * lbScale)}px` : `${Math.round(lbScale * 100)}%`;
    lbImg.style.height = h ? `${Math.round(h * lbScale)}px` : 'auto';
    const pct = $('#chatLbZoomReset');
    if (pct) pct.textContent = `${Math.round(lbScale * 100)}%`;
  };

  /**
   * 打开时按「完整显示在页面内」定初始缩放（不放大超过 100%）。
   * 以前一打开就是原图尺寸，4K 截图直接超出屏幕只能看到一角。
   */
  const lbFit = () => {
    if (!lbImg || !lbStage) return;
    const w = Number(lbImg.dataset.w) || 0;
    const h = Number(lbImg.dataset.h) || 0;
    if (!w || !h) return;
    const sw = lbStage.clientWidth - 24;
    const sh = lbStage.clientHeight - 24;
    if (sw <= 0 || sh <= 0) return;
    lbScale = Math.min(1, sw / w, sh / h);
    lbApply();
  };

  /**
   * 滚轮平滑缩放：按指数因子连续变化（不是一档一档跳），
   * 缩放范围 10%–800%。同时禁掉页面滚动。
   */
  lbStage?.addEventListener('wheel', (e) => {
    /** 图片没 load 完（比如转发的过期 COS 链接）也能滚：lbApply 有百分比兜底 */
    if (!lbImg) return;
    e.preventDefault();
    /**
     * 滚轮步进：绝对 1% 每档（不是相对比例，也不是指数曲线）。
     * 不管当前是 100% 还是 400%，滚一下固定 ±1 个百分点。
     */
    lbScale = Math.min(8, Math.max(0.1, lbScale + (e.deltaY > 0 ? -0.01 : 0.01)));
    lbApply();
  }, { passive: false });

  /**
   * 拖拽平移：按住左键拖动代替滚动条。
   * 用 scrollLeft/scrollTop 而不是 transform —— 后者在可滚动容器里视觉中心会跑偏。
   */
  (() => {
    if (!lbStage) return;
    let drag = false;
    let sx = 0;
    let sy = 0;
    let sl = 0;
    let st = 0;
    lbStage.addEventListener('mousedown', (e) => {
      if (e.button !== 0 || !lbImg) return;
      /** 只有图比容器大（能滚）时才拖，否则保留点击关闭等行为 */
      if (lbStage.scrollWidth <= lbStage.clientWidth && lbStage.scrollHeight <= lbStage.clientHeight) return;
      drag = true;
      sx = e.clientX; sy = e.clientY;
      sl = lbStage.scrollLeft; st = lbStage.scrollTop;
      lbStage.style.cursor = 'grabbing';
      e.preventDefault();
    });
    window.addEventListener('mousemove', (e) => {
      if (!drag) return;
      lbStage.scrollLeft = sl - (e.clientX - sx);
      lbStage.scrollTop = st - (e.clientY - sy);
    });
    window.addEventListener('mouseup', () => {
      if (!drag) return;
      drag = false;
      lbStage.style.cursor = '';
    });
  })();
  $('#chatLbZoomIn')?.addEventListener('click', () => { lbScale = Math.min(4, lbScale + 0.25); lbApply(); });
  $('#chatLbZoomOut')?.addEventListener('click', () => { lbScale = Math.max(0.25, lbScale - 0.25); lbApply(); });
  /** 这个按钮改成「适应窗口」：先回到完整显示，再点才是 1:1 */
  $('#chatLbZoomReset')?.addEventListener('click', () => {
    const w = Number(lbImg?.dataset?.w) || 0;
    const h = Number(lbImg?.dataset?.h) || 0;
    const sw = (lbStage?.clientWidth || 0) - 24;
    const sh = (lbStage?.clientHeight || 0) - 24;
    const fit = (w && h && sw > 0 && sh > 0) ? Math.min(1, sw / w, sh / h) : 1;
    /** 已经在适应状态就切到 1:1，否则回到适应 */
    lbScale = Math.abs(lbScale - fit) < 0.02 ? 1 : fit;
    lbApply();
  });
  $('#chatLbClose')?.addEventListener('click', () => $('#chatLightbox')?.close?.());
  $('#chatLbDownload')?.addEventListener('click', () => {
    const url = lbImg?.dataset?.src;
    if (!url) return;
    /** 从 URL 取扩展名，别一律存成无后缀的 image */
    let ext = 'jpg';
    try {
      const p = new URL(url, location.href).pathname;
      const m = p.match(/\.(png|jpe?g|gif|webp|bmp|avif)$/i);
      if (m) ext = m[1].toLowerCase();
    } catch { /* 取不到就用 jpg */ }
    const a = document.createElement('a');
    a.href = url; a.download = `qq-image-${Date.now()}.${ext}`; a.target = '_blank'; a.click();
  });
  /** 旋转：预览里转 90°，看竖图/横图更方便 */
  let lbRotate = 0;
  $('#chatLbRotate')?.addEventListener('click', () => {
    if (!lbImg) return;
    lbRotate = (lbRotate + 90) % 360;
    lbImg.style.transform = lbRotate ? `rotate(${lbRotate}deg)` : '';
  });
  /**
   * 合并转发的展开/收起状态。
   *
   * `toggle` 不冒泡，只能在捕获阶段接。记到 `chat.forwardOpen` 之后，
   * 重绘（新消息到达、翻页、发送成功）时 `chatForwardHtml()` 会按 key 补回
   * `open`——不然新消息一来，刚点开的转发就自己收回去。
   */
  $('#chatMsgs')?.addEventListener('toggle', (e) => {
    const d = e.target;
    if (!d || d.tagName !== 'DETAILS') return;
    const key = String(d.dataset?.fwd || '');
    if (!key) return;
    if (d.open) chat.forwardOpen.add(key);
    else chat.forwardOpen.delete(key);
  }, true);
  /**
   * 小黄脸图万一加载失败（文件被删 / 传输损坏 / 老缓存），退成 `[名字]`。
   *
   * `available.json` 只能保证「打包时这张图在」，管不了运行时。`error` 不冒泡，
   * 只能在捕获阶段接；换掉节点后不会再次触发，不会死循环。
   */
  $('#chatMsgs')?.addEventListener('error', (e) => {
    const img = e.target;
    if (!img || img.tagName !== 'IMG' || !img.classList.contains('chat-inline-face')) return;
    const alt = String(img.getAttribute('alt') || '');
    const name = (alt.match(/【表情[:：]\s*([^】]+)】/) || [])[1] || alt;
    const span = document.createElement('span');
    span.className = 'chat-inline-face-text';
    span.title = alt;
    span.textContent = `[${name}]`;
    img.replaceWith(span);
  }, true);
  $('#chatMsgs')?.addEventListener('click', (e) => {
    /** 引用条：滚到被引用消息并高亮 */
    const ref = e.target?.closest?.('.chat-quote-ref');
    if (ref) {
      const id = String(ref.dataset.ref || '');
      if (!id) {
        /** SSE 刚推来、还没来得及补 `refMsgId`（或者被引用那条根本不在账本里） */
        toast('这条引用没有可跳转的原文', 'ok');
        return;
      }
      /**
       * 先在**内存**里定位，再找 DOM。
       *
       * 以前直接遍历已渲染的 `.chat-msg`——但大会话只渲染虚拟窗口里的 80 条
       * （`CHAT_VWIN`），被引用的那条明明已经加载、只是不在窗口里，也会被
       * 报成「不在已加载范围内」。先按 msgId 找到下标，必要时把窗口挪过去重绘。
       */
      const idx = chat.msgs.findIndex((m) => String(m?.msgId || '') === id);
      if (idx < 0) { toast('被引用的消息不在已加载范围内', 'ok'); return; }
      if (idx < chat.renderStart || idx >= chat.renderStart + CHAT_VWIN) {
        chat.follow = false;
        chat.vstart = Math.max(0, Math.min(idx - Math.floor(CHAT_VWIN / 3), Math.max(0, chat.msgs.length - CHAT_VWIN)));
        chatPaintMsgs();
      }
      const key = chatMsgKey(chat.msgs[idx]);
      const target = [...document.querySelectorAll('#chatMsgs .chat-msg')].find((el) => el.dataset.key === key);
      if (target) {
        target.scrollIntoView({ behavior: 'smooth', block: 'center' });
        target.classList.add('chat-hit');
        setTimeout(() => target.classList.remove('chat-hit'), 1800);
      } else toast('被引用的消息不在已加载范围内', 'ok');
      return;
    }
    const img = e.target?.closest?.('img[data-preview]');
    if (!img || !$('#chatLightbox')) return;
    const src = img.dataset.preview || img.src;
    if (lbImg) {
      /** 换图时重置旋转 */
      lbRotate = 0; lbImg.style.transform = '';
      lbImg.dataset.src = src;
      /** 记原图尺寸供缩放用；图片未 load 完时按 100% 容器宽度兜底 */
      lbImg.onload = () => {
        lbImg.dataset.w = String(lbImg.naturalWidth);
        lbImg.dataset.h = String(lbImg.naturalHeight);
        lbFit();
      };
      delete lbImg.dataset.w; delete lbImg.dataset.h;
      lbImg.src = src; lbScale = 1; lbApply();
    }
    $('#chatLightbox').showModal?.();
  });
  $('#chatPersonClose')?.addEventListener('click', () => $('#chatPersonDlg')?.close?.());
  chatConnectStream();
  chatLoadSessions();
}

