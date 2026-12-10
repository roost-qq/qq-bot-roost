/**
 * 镜像取回的「主源优先 + 快超时并发后备」。
 *
 * 国内 GitHub raw 的典型症状是「能连上、就是很慢」，而不是「连不上」：
 * 串行模式下插件市场要等主源超时才换镜像，用户看到的是「市场一直在转」
 * 「检查更新卡住」。这组测试守的是：
 *
 *   T1 主源快 → **只请求主源**，后备一次都没被调用
 *   T2 主源 hang → 后备胜出，不等主源
 *   T3 主源慢 → 用后备，且主源请求被 abort（连接不许挂着）
 *   T4 主源 404、`retry4xx:false` → 原样返回 404，不试后备
 *   T5 主源 404、`retry4xx:true` → 试后备
 *   T6 所有候选都失败 → 抛最后一个错误（语义不变）
 *   T7 **不传 `race`** → 请求顺序、4xx 语义与改前逐次一致（依赖下载走这条路）
 *
 * 网络用 `globalThis.fetch` 桩，不起真网络。
 * 跑法：node --test test/mirror-race.test.mjs
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

/** paths.js 在模块加载时就算好 DIRS，ROOST_HOME 必须在 import 之前设 */
const HOME = await fs.mkdtemp(path.join(os.tmpdir(), 'roost-mirror-race-'));
process.env.ROOST_HOME = HOME;

const { configureProxy } = await import('../src/proxy.js');
/** 关代理：用例把 globalThis.fetch 换成桩，走代理隧道就绕过去了 */
configureProxy({ network: { proxy: 'off' } });

const { configureMirror, fetchViaMirror, mirrorCandidates } = await import('../src/mirror.js');

test.after(async () => {
  await fs.rm(HOME, { recursive: true, force: true });
});

/** 主源（GitHub raw）与镜像（Gitee）的真实地址，由 `mirrorCandidates` 给出，别手拼 */
const PRIMARY = 'https://raw.githubusercontent.com/roost-qq/qq-bot-roost-plugins/main/index.json';

function candidatesOf() {
  configureMirror({ network: { mirror: 'auto' } });
  return mirrorCandidates(PRIMARY);
}

/**
 * 把 `globalThis.fetch` 换成桩。`handler(url, init)` 返回：
 *   · `{ status, body?, delayMs? }` —— 延迟后给响应
 *   · 一个 Promise<Response> —— 自己控制何时 settle
 * 每次调用都记进 `calls`（含 init，方便断言 abort signal）。
 */
function stubFetch(handler) {
  const orig = globalThis.fetch;
  const calls = [];
  globalThis.fetch = async (input, init) => {
    const url = typeof input === 'string' ? input : input.url;
    calls.push({ url, init });
    const out = await handler(url, init);
    if (out instanceof Response) return out;
    if (out?.delayMs) await new Promise((r) => setTimeout(r, out.delayMs));
    return new Response(out?.body ?? null, { status: out?.status ?? 500 });
  };
  return {
    calls,
    restore: () => { globalThis.fetch = orig; },
    urls: () => calls.map((c) => c.url),
  };
}

/* ------------------------------------------------------------------ T1 */

test('T1 主源快：只请求主源，后备一次都没被调用', async () => {
  const [P, M] = candidatesOf();
  assert.equal(P, PRIMARY, '主源该是直连地址');
  assert.match(M, /gitee\.com/, '后备该是 Gitee 镜像');

  const s = stubFetch((url) => (url === P ? { status: 200, body: '{"plugins":[]}', delayMs: 10 } : { status: 500 }));
  try {
    const res = await fetchViaMirror(P, {}, { race: true, raceMs: 100 });
    assert.equal(res.status, 200);
    assert.deepEqual(s.urls(), [P], '主源正常时不许额外打镜像（省流量、也避免用到旧镜像）');
  } finally {
    s.restore();
  }
});

/* ------------------------------------------------------------------ T2 */

test('T2 主源 hang：后备胜出，200ms 内返回', async () => {
  const [P, M] = candidatesOf();
  const started = Date.now();
  const s = stubFetch((url, init) => {
    if (url === P) {
      /**
       * 「hang」= 远晚于 race 窗口。给个 600ms 上限只是为了让**基线**能跑完
       * （串行模式下永不 resolve 会把整个 runner 挂死，后面的用例全被误判成红）。
       * 对被 abort 的路径没有影响：abort 一到就 reject。
       */
      return new Promise((resolve, reject) => {
        const t = setTimeout(() => resolve(new Response('{"from":"primary"}', { status: 200 })), 600);
        init?.signal?.addEventListener('abort', () => {
          clearTimeout(t);
          reject(init.signal.reason ?? new Error('aborted'));
        }, { once: true });
      });
    }
    return { status: 200, body: '{"from":"mirror"}', delayMs: 10 };
  });
  try {
    const res = await fetchViaMirror(P, {}, { race: true, raceMs: 30 });
    const cost = Date.now() - started;
    assert.equal(res.status, 200);
    assert.equal(await res.text(), '{"from":"mirror"}');
    assert.ok(cost < 200, `该在 200ms 内返回，实际 ${cost}ms`);
    assert.deepEqual(s.urls(), [P, M], '主源先发、超时后才发后备');
  } finally {
    s.restore();
  }
});

/* ------------------------------------------------------------------ T3 */

test('T3 主源慢：用后备，且主源请求被 abort', async () => {
  const [P, M] = candidatesOf();
  const started = Date.now();
  const s = stubFetch((url, init) => {
    if (url === P) {
      /** 2 秒才回：远晚于 raceMs，必须被后备抢先 */
      return new Promise((resolve, reject) => {
        const t = setTimeout(() => resolve(new Response('{"from":"primary"}', { status: 200 })), 2000);
        init?.signal?.addEventListener('abort', () => {
          clearTimeout(t);
          reject(init.signal.reason ?? new Error('aborted'));
        }, { once: true });
      });
    }
    return { status: 200, body: '{"from":"mirror"}', delayMs: 10 };
  });
  try {
    const res = await fetchViaMirror(P, {}, { race: true, raceMs: 30 });
    assert.equal(await res.text(), '{"from":"mirror"}');
    assert.ok(Date.now() - started < 500, '不该等主源那 2 秒');

    const primaryCall = s.calls.find((c) => c.url === P);
    assert.ok(primaryCall?.init?.signal, '主源请求该带上 abort signal');
    assert.equal(primaryCall.init.signal.aborted, true, '后备胜出后主源必须被 abort，否则连接一直挂着');
  } finally {
    s.restore();
  }
});

/* ------------------------------------------------------------------ T4 */

test('T4 主源 404 且 retry4xx 未开：原样返回 404，不试后备', async () => {
  const [P] = candidatesOf();
  const s = stubFetch(() => ({ status: 404 }));
  try {
    const res = await fetchViaMirror(P, {}, { race: true, raceMs: 30 });
    assert.equal(res.status, 404);
    assert.equal(s.urls().length, 1, '地址问题换源也没用，老行为要保住');
  } finally {
    s.restore();
  }
});

/* ------------------------------------------------------------------ T5 */

test('T5 主源 404 且 retry4xx 开启：试后备并拿到内容', async () => {
  const [P, M] = candidatesOf();
  const s = stubFetch((url) => (url === M ? { status: 200, body: '{"from":"mirror"}' } : { status: 404 }));
  try {
    const res = await fetchViaMirror(P, {}, { race: true, retry4xx: true, raceMs: 30 });
    assert.equal(res.status, 200);
    assert.equal(await res.text(), '{"from":"mirror"}');
    assert.deepEqual(s.urls(), [P, M]);
  } finally {
    s.restore();
  }
});

/* ------------------------------------------------------------------ T6 */

test('T6 所有候选都失败：抛最后一个错误（语义不变）', async () => {
  const [P, M] = candidatesOf();
  const s = stubFetch((url) => {
    throw new Error(url === P ? 'primary-down' : 'mirror-down');
  });
  try {
    await assert.rejects(fetchViaMirror(P, {}), /mirror-down/, '串行路径该抛最后一个候选的错误');
  } finally {
    s.restore();
  }
});

/* ------------------------------------------------------------------ T7 */

test('T7 不传 race：请求顺序与改前逐次一致（依赖下载走这条）', async () => {
  const [P, M] = candidatesOf();
  const order = [];
  const s = stubFetch(async (url) => {
    order.push(url);
    if (url === P) {
      await new Promise((r) => setTimeout(r, 40));
      throw new Error('primary-down');
    }
    /** 走到这里时主源必须**已经结束**：串行不许有并发 */
    assert.equal(order.filter((u) => u === P).length, 1, '主源只该请求一次');
    return { status: 200, body: '{"from":"mirror"}' };
  });
  try {
    const res = await fetchViaMirror(P, {});
    assert.equal(await res.text(), '{"from":"mirror"}');
    assert.deepEqual(order, [P, M], '顺序必须是「先主源、后镜像」，不许一开始就并发');

    /** 4xx 语义同样不变 */
    s.restore();
    const s2 = stubFetch(() => ({ status: 404 }));
    try {
      const r2 = await fetchViaMirror(P, {});
      assert.equal(r2.status, 404);
      assert.equal(s2.urls().length, 1, '不传 race 时 404 仍不换源');
    } finally {
      s2.restore();
    }
  } finally {
    s.restore();
  }
});
