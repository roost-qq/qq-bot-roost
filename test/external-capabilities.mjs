import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { ExternalBridge, normalizeCapabilities } from '../src/plugin/bridge.js';
import { SubprocessPlugin } from '../src/plugin/subprocess.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

function fakeCtx(overrides = {}) {
  const store = new Map();
  const pushed = [];
  return {
    store,
    pushed,
    state: {},
    config: { a: 1 },
    storage: {
      async get(k, f) { return store.has(k) ? store.get(k) : f; },
      async set(k, v) { store.set(k, v); },
      async delete(k) { store.delete(k); },
      async all() { return Object.fromEntries(store); },
      async flush() {},
    },
    async setConfig(patch) { Object.assign(this.config, patch); return this.config; },
    api: { async getSelfInfo() { return { id: 'self' }; } },
    md: { esc(s) { return String(s).replace(/[<>]/g, ''); } },
    async levelOf() { return 1; },
    async can() { return true; },
    isOwner() { return false; },
    scopeOf() { return 'group:g1'; },
    level(n) { return 10 + n; },
    defineLevels(map) { return map; },
    push(chatId, text, opts) { pushed.push({ chatId, text, opts }); return Promise.resolve({ ok: true }); },
    isSticky() { return false; },
    async quotaLeft() { return 5; },
    async prompt() { return null; },
    setDashboard(d) { return d; },
    registerPage(p) { return p.key; },
    registerRoute(m, p) { return `${m} ${p}`; },
    registerTool(spec) { this.tool = spec; return () => {}; },
    async callTool() { return 'tool-result'; },
    tools() { return []; },
    on(event, fn) { (this.listeners ??= []).push({ event, fn }); },
    schedule(name, ms, fn) { this.timer = { name, ms, fn }; return () => {}; },
    use(name, fn) { this.mw = { name, fn }; },
    ...overrides,
  };
}

test('capabilities 归一化：默认只开 core，all 全开', () => {
  assert.deepEqual(normalizeCapabilities(undefined), {});
  assert.deepEqual(normalizeCapabilities(['storage']), { storage: true });
  assert.equal(normalizeCapabilities(['all']).api, true);
  assert.equal(normalizeCapabilities(true).dev, true);
});

test('桥接：storage/config/api/权限/面板/工具都能走 call 帧', async () => {
  const ctx = fakeCtx();
  const sent = [];
  const bridge = new ExternalBridge({
    id: 'x', caps: { storage: true, config: true, api: true, pages: true, tools: true },
    ctx, dataDir: null, send: (o) => sent.push(o), log: { warn() {} },
    msgOf: (seq) => (seq === 1 ? { id: 'm1' } : null), seqOf: () => 1,
  });

  await bridge.call({ method: 'storage.set', args: ['k', { n: 1 }] });
  assert.deepEqual(await bridge.call({ method: 'storage.get', args: ['k'] }), { n: 1 });
  assert.deepEqual(await bridge.call({ method: 'config.set', args: [{ b: 2 }] }), { a: 1, b: 2 });
  assert.deepEqual(await bridge.call({ method: 'api', args: ['getSelfInfo'] }), { id: 'self' });
  assert.equal(await bridge.call({ method: 'permission.can', args: [], seq: 1 }), true);
  assert.equal(await bridge.call({ method: 'page.register', args: [{ key: 'p' }] }), 'p');
  assert.equal(await bridge.call({ method: 'tools.list', args: [] }).then(() => true), true);

  await bridge.call({
    method: 'tools.register',
    args: [{ name: 'echo_test', execute: 'cb:1', description: 'x' }],
  });
  assert.equal(typeof ctx.tool.execute, 'function');
  const invoking = bridge.invoke('cb:1', { kind: 'tool', args: { x: 1 } });
  assert.equal(sent[0].t, 'invoke');
  bridge.handleInvokeRes({ id: sent[0].id, ok: true, value: { echo: 1 } });
  assert.deepEqual(await invoking, { ok: true, value: { echo: 1 } });

  // 未声明的能力必须拒绝
  await assert.rejects(
    bridge.call({ method: 'dev.bots', args: [] }),
    (e) => e.code === 'CAP_DENIED',
  );
  bridge.dispose();
});

test('桥接：中间件 next 由插件显式放行', async () => {
  const ctx = fakeCtx();
  const sent = [];
  let passed = false;
  const bridge = new ExternalBridge({
    id: 'x', caps: { middleware: true }, ctx, dataDir: null,
    send: (o) => sent.push(o), log: { warn() {} },
    msgOf: () => null, seqOf: () => 0,
  });
  await bridge.call({ method: 'middleware.use', args: ['guard', 'cb:1'] });
  const running = ctx.mw.fn({ msg: { id: 'm1' } }, async () => { passed = true; });
  const frame = sent.find((x) => x.t === 'invoke');
  assert.ok(frame);
  assert.equal(passed, false);
  await bridge.call({ method: 'middleware.next', args: [frame.id] });
  bridge.handleInvokeRes({ id: frame.id, ok: true });
  await running;
  assert.equal(passed, true);
  bridge.dispose();
});

test('端到端：子进程用 SDK 走 storage / 本地图 / 图片 base64', async () => {
  const tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'roost-ext-cap-'));
  const dataDir = path.join(tmp, 'data');
  await fs.mkdir(dataDir, { recursive: true });
  const sdk = await fs.readFile(path.join(ROOT, 'sdk/node/roost.mjs'), 'utf8');
  await fs.writeFile(path.join(tmp, 'roost.mjs'), sdk);
  await fs.writeFile(path.join(tmp, 'main.mjs'), `
import { Plugin } from './roost.mjs';
const p = new Plugin({ id: 'test-ext', capabilities: ['storage', 'localImage', 'tools'] });
p.command('hi', {}, async (m) => {
  await m.ctx.storage.set('k', 'v');
  const v = await m.ctx.storage.get('k');
  m.reply('got:' + v);
  m.replyImagePath('card.png');
  m.replyImageBase64('aGVsbG8=');
});
p.command('bad', {}, (m) => { m.replyImagePath('../../outside.png'); });
p.run();
`);

  const ctx = fakeCtx();
  const host = new SubprocessPlugin({
    dir: tmp,
    manifest: { id: 'test-ext', runtime: 'node', entry: 'main.mjs', capabilities: ['storage', 'localImage', 'tools'] },
    dataDir, ctx,
    cfg: {}, roles: { effective: async () => 99 }, isOwner: () => false,
  });
  await host.start();

  const got = [];
  const msg = {
    id: 'm1', chatId: 'group:g1', kind: 'group', groupId: 'g1', userId: 'u1',
    content: 'hi', command: 'hi', args: [], isCommand: true,
    reply(text) { got.push(['text', text]); return Promise.resolve(); },
    replyImage(src, opts) { got.push(['image', src, opts]); return Promise.resolve(); },
    replyImageBuffer(buf) { got.push(['buffer', buf.toString()]); return Promise.resolve(); },
    push(text) { got.push(['push', text]); return Promise.resolve(); },
  };
  await host.handle(msg);

  assert.deepEqual(got[0], ['text', 'got:v']);
  assert.equal(got[1][1], path.resolve(dataDir, 'card.png'));
  assert.deepEqual(got[1][2], { local: true });
  assert.deepEqual(got[2], ['buffer', 'hello']);

  // dataDir 越界的 imagePath 必须被核心拦下
  const before = got.length;
  await host.handle({ ...msg, id: 'm2', content: 'bad', command: 'bad' });
  assert.equal(got.length, before);

  await host.stop();
  await fs.rm(tmp, { recursive: true, force: true });
});
