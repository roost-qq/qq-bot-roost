/**
 * 手机 QQ 扫码一键建号/绑定的「服务端直接落盘并上线」接口逻辑（`/api/bots/qr/apply`）
 *
 * 与旧 `/api/bots/qr/poll` 的区别：旧接口在 `done` 时把 `appSecret` 明文返回给调用方；
 * AI 经手调旧接口会把密钥带进模型上下文。这里在服务端解密后直接保存配置、查 AppID 冲突并上线，
 * 返回对象**从结构上就不包含 `appSecret` 字段**（模型与 stdout 全程只见脱敏信息）。
 */

const BOT_ID_RE = /^[a-z0-9][a-z0-9_-]{0,31}$/;

export interface QrApplyDeps {
  qrTasks: Map<string, any>;
  pollBindResult: (arg: { taskId: string; bindKey: string }) => Promise<any>;
  runtimes: any[];
  onBotAdd?: ((id: string, patch: any) => Promise<any>) | null;
  listBotIds: () => Promise<string[]>;
  readBotFile: (id: string) => Promise<any>;
  saveBotConfig: (id: string, cfg: any) => Promise<void>;
}

/** 解析默认目标 botId（main 空闲/同 AppID 优先用 main，否则按 appId 尾号生成） */
function defaultTargetId(runtimes: any[], appId: string) {
  const mainRt = runtimes.find((x) => x.id === 'main');
  if (!mainRt || !mainRt.cfg?.appId || String(mainRt.cfg.appId) === appId) return 'main';
  return `bot_${appId.replace(/[^a-zA-Z0-9]/g, '').slice(-6).toLowerCase() || 'new'}`;
}

/** 检查 AppID 是否被别的机器人占用：返回冲突响应对应的 botId 列表；若冲突返回冲突信息 */
async function findConflictBot(deps: QrApplyDeps, allIds: string[], appId: string, wantId: string) {
  for (const other of allIds) {
    try {
      const oc = await deps.readBotFile(other);
      if (String(oc?.appId ?? '').trim() !== appId) continue;
      if (wantId && wantId === other) return '';
      return other;
    } catch { /* 读别的配置失败不阻塞 */ }
  }
  return '';
}

function applyExistingRuntime(target: any, body: any, appId: string, appSecret: string, saveBotConfig: QrApplyDeps['saveBotConfig']) {
  target.cfg.appId = appId;
  target.cfg.appSecret = appSecret;
  if (body?.name && String(body.name).trim()) target.cfg.name = String(body.name).trim();
  if (target.tokens) {
    target.tokens.appId = appId;
    target.tokens.appSecret = appSecret;
    target.tokens.token = '';
    target.tokens.expiresAt = 0;
  }
  return { saveBotConfig, target };
}

async function runExistingBot(deps: QrApplyDeps, target: any, body: any, appId: string, appSecret: string) {
  const { saveBotConfig: save } = applyExistingRuntime(target, body, appId, appSecret, deps.saveBotConfig);
  await save(target.id, target.cfg);
  let state = target.state || 'unknown';
  let online = Boolean(target.online);
  let errMsg = '';
  try {
    state = (await target.goOnline?.()) ?? target.state ?? state;
    online = Boolean(target.online);
  } catch (e: any) {
    errMsg = String(e?.message ?? e);
    state = target.state || 'error';
  }
  return {
    http: 200,
    body: {
      ok: !errMsg, status: online ? 'online' : 'saved_offline',
      botId: target.id, appId, name: target.name || target.cfg.name || target.id,
      state, online,
      ...(errMsg ? { error: `凭证已保存，但上线失败：${errMsg}` } : {}),
    },
  };
}

async function runNewBot(deps: QrApplyDeps, targetId: string, body: any, allIds: string[], appId: string, appSecret: string) {
  if (allIds.includes(targetId)) {
    return { http: 409, body: { ok: false, status: 'inactive_bot', error: `机器人 ${targetId} 的配置已存在但当前未运行（可能被禁用），请换一个 botId 或在面板启用它` } };
  }
  if (typeof deps.onBotAdd !== 'function') {
    return { http: 501, body: { ok: false, status: 'unsupported', error: '当前模式不支持新建机器人，请指定一个已存在的 botId' } };
  }
  try {
    const created = await deps.onBotAdd(targetId, {
      name: String(body?.name ?? '').trim() || `机器人${appId.slice(-4)}`,
      appId,
      appSecret,
    });
    return {
      http: 200,
      body: {
        ok: true, status: created?.online ? 'online' : 'created',
        botId: targetId, appId, name: created?.name || created?.cfg?.name || targetId,
        state: created?.state || 'created', online: Boolean(created?.online),
      },
    };
  } catch (e: any) {
    return { http: 400, body: { ok: false, status: 'create_failed', error: String(e?.message ?? e) } };
  }
}

export async function handleQrApply(deps: QrApplyDeps, body: any) {
  const taskId = String(body?.taskId ?? '').trim();
  const rec = deps.qrTasks.get(taskId);
  if (!taskId || !rec) return { http: 400, body: { ok: false, status: 'invalid_task', error: '这个二维码已经失效了，请重新生成一个' } };

  let r: any;
  try {
    r = await deps.pollBindResult({ taskId, bindKey: rec.bindKey });
  } catch (e: any) {
    return { http: 502, body: { ok: false, status: 'error', error: String(e?.message ?? e) } };
  }
  if (r?.status === 'pending') return { http: 200, body: { ok: true, status: 'pending' } };
  deps.qrTasks.delete(taskId);
  if (r?.status !== 'done') {
    return { http: 200, body: { ok: false, status: r?.status || 'error', error: r?.message || '扫码未完成' } };
  }

  const appId = String(r.appId ?? '').trim();
  const appSecret = String(r.appSecret ?? '').trim();
  if (!appId || !appSecret) return { http: 502, body: { ok: false, status: 'error', error: '官方返回的凭证不完整' } };

  const allIds = await deps.listBotIds().catch(() => [] as string[]);
  const conflictBot = await findConflictBot(deps, allIds, appId, String(body?.botId ?? '').trim());
  if (conflictBot) {
    return { http: 409, body: { ok: false, status: 'conflict', error: `AppID ${appId} 已经绑定在机器人 ${conflictBot} 上了。请指定 botId="${conflictBot}" 更新它，或换一个机器人` } };
  }

  const targetId = String(body?.botId ?? '').trim() || defaultTargetId(deps.runtimes, appId);
  if (!BOT_ID_RE.test(targetId)) {
    return { http: 400, body: { ok: false, status: 'bad_id', error: 'botId 只能用小写字母、数字、下划线、短横线（1–32 位，字母或数字开头）' } };
  }

  const target = deps.runtimes.find((x) => x.id === targetId);
  if (target) return runExistingBot(deps, target, body, appId, appSecret);
  return runNewBot(deps, targetId, body, allIds, appId, appSecret);
}
