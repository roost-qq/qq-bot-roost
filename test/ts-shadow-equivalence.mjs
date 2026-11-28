/**
 * 阶段 2：TS 影子编译行为对照测试
 * ================================
 *
 * 证明 tsc 编译产物与原手写 JS 行为一致——这是后续把所有叶子模块
 * 改名成 .ts 的前提假设。如果这条测试挂了，说明"编译 ≡ 原码"不成立，
 * 整个 TS 迁移方案必须重审。
 *
 * 只测纯函数模块 fsutil（无网络、无宿主依赖），覆盖：
 *   - 正常写入 / 读取
 *   - 嵌套目录自动创建
 *   - 文件不存在（ENOENT）
 *   - 坏 JSON → 留档 + 返回 null + 回调收到消息
 *   - 特殊字符 / emoji / 大整数（UTF-16 与序列化细节）
 *
 * 编译产物在 typecheck/shadow/out/，由 npm run typecheck:shadow 生成。
 * 若 out/ 不存在，测试会先自行调用 tsc 生成，保证单独跑也能过。
 */
import assert from 'node:assert/strict';
import fsSync from 'node:fs';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { spawnSync } from 'node:child_process';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const ORIGINAL = path.join(ROOT, 'src', 'fsutil.js');
const SHADOW_DIR = path.join(ROOT, 'typecheck', 'shadow');
const SHADOW_OUT = path.join(SHADOW_DIR, 'out', 'fsutil.js');

// 编译产物不存在就现编译（单独跑测试、CI 干净环境都要能过）
if (!fsSyncExists(SHADOW_OUT)) {
  const tsc = path.join(ROOT, 'node_modules', '.bin', 'tsc');
  const r = spawnSync(tsc, ['-p', path.join(SHADOW_DIR, 'tsconfig.json')], {
    cwd: SHADOW_DIR,
    encoding: 'utf8',
  });
  assert.equal(r.status, 0, `影子编译失败：${r.stderr || r.stdout}`);
}
function fsSyncExists(p) {
  try {
    fsSync.accessSync(p);
    return true;
  } catch {
    return false;
  }
}

const original = await import(pathToFileURL(ORIGINAL).href);
const compiled = await import(pathToFileURL(SHADOW_OUT).href);

/** 对每个实现跑同一组场景，返回可比较的结果 */
async function runScenario(mod, dir) {
  const results = {};

  // 1. 正常写入 + 读取
  const file = path.join(dir, 'sub', 'normal.json');
  await mod.writeJsonAtomic(file, { a: 1, b: '中文 😀', big: 9007199254740991 });
  results.normal = await mod.readJsonSafe(file);

  // 2. 写出的字节形状（序列化格式必须一致）
  results.raw = await fs.readFile(file, 'utf8');

  // 3. 文件不存在
  results.missing = await mod.readJsonSafe(path.join(dir, 'none.json'));

  // 4. 坏 JSON → 留档 + 回调
  const bad = path.join(dir, 'bad.json');
  await fs.writeFile(bad, '{not json', 'utf8');
  const errors = [];
  results.bad = await mod.readJsonSafe(bad, (m) => errors.push(m));
  // 备份文件名带时间戳，只比较"有没有留下备份 + 回调是否提到解析失败"
  results.badBackups = (await fs.readdir(dir)).filter((x) => x.startsWith('bad.json.corrupt-')).length;
  results.badErrorHasParse = errors.some((m) => m.includes('解析失败'));

  // 5. 写入目标不可写（错误路径：抛错必须穿透）
  try {
    await mod.writeJsonAtomic(path.join(dir, 'dir', 'x'), 'ok');
    results.writeOk = true;
  } catch (e) {
    results.writeError = String(e?.code || e?.message || e);
  }

  return results;
}

const dirA = await fs.mkdtemp(path.join(os.tmpdir(), 'ts-shadow-a-'));
const dirB = await fs.mkdtemp(path.join(os.tmpdir(), 'ts-shadow-b-'));

try {
  const a = await runScenario(original, dirA);
  const b = await runScenario(compiled, dirB);
  assert.deepEqual(a, b, '编译产物与原 JS 行为不一致');
} finally {
  await fs.rm(dirA, { recursive: true, force: true }).catch(() => {});
  await fs.rm(dirB, { recursive: true, force: true }).catch(() => {});
}
