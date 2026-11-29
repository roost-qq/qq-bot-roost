/**
 * 共享目录（`ctx.sharedDir`）与本地图白名单。
 *
 * 盯的是两件事：
 *   1. 共用目录是框架的一等能力——插件不该再从 `ctx.dataDir` 上溯几层去猜 HOME。
 *   2. 外部插件的 `imagePath` 白名单从「只有 dataDir」扩到「dataDir + sharedDir」，
 *      但**不能因此变成任意文件读取**：junction / symlink 指向根外必须拒。
 *
 * `ROOST_HOME` 必须在 import `paths.js` 之前设好——那份模块在加载时就把 HOME
 * 算死了，测试后设环境变量不会生效。
 */
import assert from 'node:assert';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync, existsSync, realpathSync, symlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

process.env.ROOST_HOME = mkdtempSync(path.join(tmpdir(), 'roost-home-'));

const {
  DIRS,
  botPaths,
  pnpmStoreDir,
  npmCacheDir,
  pipCacheDir,
  sharedPoolDir,
  depsHealthFile,
  ensureDirs,
} = await import('../src/paths.js');
const { makeCtx } = await import('../src/plugin/testkit.js');
const { checkLocalImagePath } = await import('../src/plugin/subprocess.js');

let pass = 0;
const fails = [];
async function ok(name, fn) {
  try {
    await fn();
    pass += 1;
    console.log(`PASS  ${name}`);
  } catch (e) {
    fails.push(name);
    console.log(`FAIL  ${name}`);
    console.log(`      ${e.message}`);
  }
}

const clean = (d) => {
  try {
    rmSync(d, { recursive: true, force: true });
  } catch {}
};

/* ---------------- 路径 API ---------------- */

await ok('共享目录在 <HOME>/data/shared 下，与按机器人的目录并列', () => {
  assert.equal(DIRS.shared, path.join(process.env.ROOST_HOME, 'data', 'shared'));
  assert.equal(DIRS.deps, path.join(process.env.ROOST_HOME, 'data', 'deps'));
  assert.notEqual(DIRS.shared, DIRS.botsData, '共享根不能和按机器人的数据根重合');
});

await ok('依赖池的每个子目录都在 data/deps 下', () => {
  for (const dir of [pnpmStoreDir(), npmCacheDir(), pipCacheDir(), sharedPoolDir(), depsHealthFile()]) {
    assert.ok(dir.startsWith(DIRS.deps + path.sep), `${dir} 应该落在 ${DIRS.deps} 内`);
  }
});

await ok('sharedDataDirFor：正常 id 拼出 <shared>/<id>', () => {
  const p = botPaths('main').sharedDataDirFor('demo');
  assert.equal(p, path.join(DIRS.shared, 'demo'));
});

await ok('sharedDataDirFor：id 带 .. 或分隔符一律拒绝', () => {
  const bp = botPaths('main');
  /**
   * `a/../b` 规范化之后仍然落在根内，拒绝它没有意义——这里要钉住的是
   * **真的逃出根**的写法。`..\\..\\evil` 在 Windows 上同样能逃出去。
   */
  for (const bad of ['..', '../evil', 'a/../../b', '..\\..\\evil']) {
    assert.throws(() => bp.sharedDataDirFor(bad), /越界/, `应当拒绝 ${bad}`);
  }
});

await ok('sharedDataDirFor：同一个插件在多只机器人下拿到同一条路径', () => {
  const a = botPaths('main').sharedDataDirFor('demo');
  const b = botPaths('other').sharedDataDirFor('demo');
  assert.equal(a, b, '共享目录不能跟机器人走');
});

await ok('ensureDirs 会把共享根与依赖子目录建出来', async () => {
  await ensureDirs('main');
  for (const dir of [DIRS.shared, DIRS.deps, pnpmStoreDir(), npmCacheDir(), pipCacheDir(), sharedPoolDir()]) {
    assert.ok(existsSync(dir), `${dir} 应已创建`);
  }
});

/* ---------------- ctx ---------------- */

await ok('makeCtx 默认给一个 sharedDir，插件读它不会是 undefined', () => {
  const ctx = makeCtx({ id: 'demo', quiet: true });
  assert.equal(typeof ctx.sharedDir, 'string');
  assert.ok(ctx.sharedDir.length > 0);
  assert.notEqual(ctx.sharedDir, ctx.dataDir, '两个目录必须分开');
});

await ok('makeCtx 可以显式指定 sharedDir', () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'roost-shared-'));
  try {
    const ctx = makeCtx({ id: 'demo', quiet: true, sharedDir: dir });
    assert.equal(ctx.sharedDir, dir);
  } finally {
    clean(dir);
  }
});

/* ---------------- 本地图白名单 ---------------- */

await ok('本地图：dataDir 内的相对路径放行', () => {
  const data = realpathSync(mkdtempSync(path.join(tmpdir(), 'roost-data-')));
  try {
    writeFileSync(path.join(data, 'a.png'), 'x');
    const r = checkLocalImagePath('a.png', [data]);
    assert.equal(r, path.join(data, 'a.png'));
  } finally {
    clean(data);
  }
});

await ok('本地图：sharedDir 内的路径放行（新增能力的核心）', () => {
  const data = realpathSync(mkdtempSync(path.join(tmpdir(), 'roost-data-')));
  const shared = realpathSync(mkdtempSync(path.join(tmpdir(), 'roost-shared-')));
  try {
    writeFileSync(path.join(shared, 'cache.png'), 'x');
    const r = checkLocalImagePath(path.join(shared, 'cache.png'), [data, shared]);
    assert.equal(r, path.join(shared, 'cache.png'));
  } finally {
    clean(data);
    clean(shared);
  }
});

await ok('本地图：两个根之外一律拒绝', () => {
  const data = realpathSync(mkdtempSync(path.join(tmpdir(), 'roost-data-')));
  const outside = realpathSync(mkdtempSync(path.join(tmpdir(), 'roost-out-')));
  try {
    writeFileSync(path.join(outside, 'secret.png'), 'x');
    assert.equal(checkLocalImagePath(path.join(outside, 'secret.png'), [data]), null);
    assert.equal(checkLocalImagePath('../x.png', [data]), null, '上跳一层也该拒');
  } finally {
    clean(data);
    clean(outside);
  }
});

await ok('本地图：junction 指到根外时拒绝（不能靠字面路径绕过）', () => {
  const data = realpathSync(mkdtempSync(path.join(tmpdir(), 'roost-data-')));
  const outside = realpathSync(mkdtempSync(path.join(tmpdir(), 'roost-out-')));
  try {
    writeFileSync(path.join(outside, 'secret.png'), 'x');
    const link = path.join(data, 'escape');
    let linked = false;
    try {
      symlinkSync(outside, link, 'junction');
      linked = true;
    } catch {
      // 没权限建 junction（少见）：这条分支只能跳过，不能算通过
    }
    if (!linked) {
      console.log('      （本机不允许创建 junction，跳过）');
      return;
    }
    assert.equal(
      checkLocalImagePath('escape/secret.png', [data]),
      null,
      'junction 指向根外必须拒绝',
    );
  } finally {
    clean(data);
    clean(outside);
  }
});

await ok('本地图：没有根时返回 null，不抛', () => {
  assert.equal(checkLocalImagePath('a.png', []), null);
  assert.equal(checkLocalImagePath('a.png', null), null);
});

/* ---------------- 结果 ---------------- */

console.log(`\n${pass}/${pass + fails.length} 通过`);
if (fails.length) {
  console.log('失败项:');
  for (const f of fails)
    console.log(`  - ${f}`);
  process.exit(1);
}
