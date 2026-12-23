/**
 * Docker 部署的登录密码环境变量（批27 P0-1）：行为 + 模板/文档一致性。
 *
 * 守的是：容器里监听 0.0.0.0 需要两把钥匙（accessKey + loginPassword），
 * 以前只有 ROOST_WEBUI_KEY 的环境变量覆盖，按 README 走 Docker 必起不来。
 * 这里用真实 loadGlobalConfig + 临时 ROOST_HOME，绝不碰仓库真实 config/。
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = (p) => fs.readFileSync(path.join(ROOT, p), 'utf8').replace(/\r\n/g, '\n');

// 必须在导入 src/paths.js（进而 src/config.js）之前设置 ROOST_HOME：
// HOME 在模块求值时确定，之后再改就晚了。
const HOME = fs.mkdtempSync(path.join(os.tmpdir(), 'roost-webui-login-env-'));
process.env.ROOST_HOME = HOME;
process.on('exit', () => {
  try {
    fs.rmSync(HOME, { recursive: true, force: true });
  } catch {
    /* 临时目录清理失败不影响断言 */
  }
});

const { loadGlobalConfig } = await import('../src/config.js');

const ENV_KEYS = [
  'ROOST_WEBUI_HOST',
  'ROOST_WEBUI_PORT',
  'ROOST_WEBUI_KEY',
  'ROOST_WEBUI_LOGIN_PASSWORD',
  'ROOST_WEBUI_TRUST_PROXY',
  'ROOST_WEBUI_TRUST_PROXY_HOPS',
];
function clearEnv() {
  for (const k of ENV_KEYS) delete process.env[k];
}
function writeConfig(obj) {
  fs.mkdirSync(path.join(HOME, 'config'), { recursive: true });
  fs.writeFileSync(path.join(HOME, 'config', 'bot.json'), JSON.stringify(obj), 'utf8');
}

test('环境变量 ROOST_WEBUI_LOGIN_PASSWORD 覆盖 cfg.webui.loginPassword', async () => {
  clearEnv();
  writeConfig({ webui: { loginPassword: 'test-file-login-pass-1' } });
  process.env.ROOST_WEBUI_LOGIN_PASSWORD = 'test-env-login-pass-2';
  const cfg = await loadGlobalConfig();
  assert.equal(cfg.webui.loginPassword, 'test-env-login-pass-2');
});

test('未设环境变量时配置文件里的 loginPassword 原样保留（缺省为空串）', async () => {
  clearEnv();
  writeConfig({ webui: { loginPassword: 'test-file-login-pass-1' } });
  const cfg = await loadGlobalConfig();
  assert.equal(cfg.webui.loginPassword, 'test-file-login-pass-1');

  writeConfig({});
  const cfg2 = await loadGlobalConfig();
  assert.equal(cfg2.webui.loginPassword, '');
});

test('ROOST_WEBUI_KEY / TRUST_PROXY / TRUST_PROXY_HOPS 既有覆盖行为保持', async () => {
  clearEnv();
  writeConfig({
    webui: {
      accessKey: 'test-file-access-key-1234567890',
      loginPassword: 'test-file-login-pass-1',
      trustProxy: false,
      trustProxyHops: 1,
    },
  });
  process.env.ROOST_WEBUI_KEY = 'test-env-access-key-1234567890';
  process.env.ROOST_WEBUI_TRUST_PROXY = 'true';
  process.env.ROOST_WEBUI_TRUST_PROXY_HOPS = '2';
  const cfg = await loadGlobalConfig();
  assert.equal(cfg.webui.accessKey, 'test-env-access-key-1234567890');
  assert.equal(cfg.webui.trustProxy, true);
  assert.equal(cfg.webui.trustProxyHops, 2);
  assert.equal(cfg.webui.loginPassword, 'test-file-login-pass-1', '未设登录密码变量时不应被动过');

  // 非法层数不覆盖（既有校验保持）
  process.env.ROOST_WEBUI_TRUST_PROXY_HOPS = '0';
  const cfg2 = await loadGlobalConfig();
  assert.equal(cfg2.webui.trustProxyHops, 1);
});

test('源码接线：ts-src/config.ts 与产物 src/config.js 都含新环境变量覆盖', () => {
  const src = read('ts-src/config.ts');
  const out = read('src/config.js');
  assert.match(src, /if \(env\.ROOST_WEBUI_LOGIN_PASSWORD\) cfg\.webui\.loginPassword = env\.ROOST_WEBUI_LOGIN_PASSWORD;/);
  assert.match(out, /if \(env\.ROOST_WEBUI_LOGIN_PASSWORD\)\s*cfg\.webui\.loginPassword = env\.ROOST_WEBUI_LOGIN_PASSWORD;/);
  // 强度/缺失校验仍在服务端启动期做，不在这里放宽
  const server = read('src/web/server.js');
  assert.match(server, /exposed && !loginPassword/);
  assert.match(server, /exposed && !loginStrength\.ok/);
});

test('docker-compose.yml 两个必需变量 + .env.example 两行齐全', () => {
  const compose = read('docker-compose.yml');
  assert.match(compose, /ROOST_WEBUI_KEY:\s*\$\{ROOST_WEBUI_KEY:\?/);
  assert.match(compose, /ROOST_WEBUI_LOGIN_PASSWORD:\s*\$\{ROOST_WEBUI_LOGIN_PASSWORD:\?/);

  const env = read('.env.example');
  assert.match(env, /^ROOST_WEBUI_KEY=$/m);
  assert.match(env, /^ROOST_WEBUI_LOGIN_PASSWORD=$/m);
});

test('README 环境变量表与 SECURITY 两钥匙口径一致', () => {
  const readme = read('README.md');
  assert.match(readme, /\| `ROOST_WEBUI_LOGIN_PASSWORD` \|/);
  assert.match(readme, /\| `ROOST_WEBUI_TRUST_PROXY` \/ `ROOST_WEBUI_TRUST_PROXY_HOPS` \|/);
  assert.match(readme, /`ROOST_WEBUI_KEY`.*`webui\.accessKey`/);
  assert.match(readme, /cp \.env\.example \.env/);

  const sec = read('SECURITY.md');
  assert.match(sec, /webui\.loginPassword/);
  assert.match(sec, /webui\.accessKey/);
  assert.match(sec, /401 登录页/);
  assert.match(sec, /loginPassword \|\| accessKey/);
  assert.doesNotMatch(sec, /必须同时设置 `webui\.accessKey`/);
});

test('README 无旧五组导航句与旧登录口径', () => {
  const readme = read('README.md');
  for (const old of [
    '侧栏分五组',
    '运行（概览 / 统计 / 日志）',
    '诊断（事件 / 可达性 / 投递 / 账本 / 消息 / 查询）',
    '扩展（插件管理）',
    '没有传统用户名密码登录',
    '只能带 key 打开一次',
  ]) {
    assert.ok(!readme.includes(old), `README 仍残留旧口径：${old}`);
  }
  assert.match(readme, /插件（插件管理）/);
  assert.match(readme, /排查（事件 \/ 可达性 \/ 投递 \/ 沙盒 \/ 外接）/);
  assert.match(readme, /\| \*\*吸底\*\* \| 关于 \|/);
});
