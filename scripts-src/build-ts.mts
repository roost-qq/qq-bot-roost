/**
 * TS 构建：把 ts-src/**\/*.ts 编译成 src/**\/*.js，把 web-src/**\/*.ts 编译成 web/**\/*.js。
 *
 * 源码与产物分离：
 *   - ts-src/   仅源码 .ts，入库但不发布（不在 npm files、不在 CODE_ENTRIES）
 *   - src/      仅产物 .js，用户实际拿到并运行的
 *   - web-src/  前端源码 .ts，入库但不发布（npm files 里只有 web）
 *   - web/      前端产物 .js，浏览器实际加载的
 * 这样用户侧完全看不到 .ts，但仓库里保留源码。
 *
 * 为什么可以把 import './x.js' 正确解析到 ./x.ts：
 *   NodeNext 下 .js 扩展名会映射到同目录的 .ts 源。ts-src 里没有 .js，
 *   所以不会出现「优先命中已存在的 .js、类型退化成 {}」的问题——
 *   这正是源码与产物同目录时必须用临时目录隔离的原因，分离后不再需要。
 *
 * 为什么用 tsc 而非 esbuild：
 *   tsc 只做类型擦除，保留单引号与字符串字面量写法；esbuild 统一成双引号，
 *   撞上若干「读源码文本做断言」的契约测试。
 *
 * 前端（web）额外两点：
 *   - 用 tsconfig.web.json（module ESNext / moduleResolution Bundler / lib DOM），
 *     产物保留 './x.js' 说明符，浏览器原生 ESM 直接加载，不打包。
 *   - 在仓库根目录直接跑 tsc：rootDir=web-src、outDir=web，两者不同目录，
 *     不会出现「.ts 与 .js 同目录导致类型退化成 {}」的假错。
 *
 * --check  只检查产物是否与源码同步（CI 门禁，不需要 tsc/devDependencies）：
 *   比对 ts-src / web-src 下所有 .ts 的内容哈希与构建时生成的 .build-manifest.json。
 *   改了源码忘了跑 build:ts → 哈希不一致 → 退出 1。
 *
 * 用法：node scripts/build-ts.mjs [--check]
 */
import { execFileSync } from 'node:child_process';
import { readdirSync, statSync, readFileSync, writeFileSync, existsSync, symlinkSync, rmSync, mkdtempSync, cpSync } from 'node:fs';
import { tmpdir } from 'node:os';
import crypto from 'node:crypto';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const TS_SRC = path.join(ROOT, 'ts-src');
const OUT = path.join(ROOT, 'src');
const TSC = path.join(ROOT, 'node_modules', 'typescript', 'bin', 'tsc');
const MANIFEST = path.join(TS_SRC, '.build-manifest.json');
// 前端根：源码 web-src/*.ts → 产物 web/*.js（浏览器原生 ESM，不打包）
const WEB_SRC = path.join(ROOT, 'web-src');
const WEB_OUT = path.join(ROOT, 'web');
const WEB_MANIFEST = path.join(WEB_SRC, '.build-manifest.json');
const WEB_TSCONFIG = path.join(ROOT, 'tsconfig.web.json');
const checkOnly = process.argv.includes('--check');

function walk(dir, ext, out = [], base = TS_SRC) {
  for (const name of readdirSync(dir)) {
    const p = path.join(dir, name);
    if (statSync(p).isDirectory()) walk(p, ext, out, base);
    // 统一用正斜杠：清单要跨平台可比（Windows 生成、Linux CI 校验）。
    else if (p.endsWith(ext)) out.push(path.relative(base, p).split(path.sep).join('/'));
  }
  return out;
}

const sources = walk(TS_SRC, '.ts').filter(f => !f.endsWith('.d.ts')).sort();
const webSources = existsSync(WEB_SRC)
  ? walk(WEB_SRC, '.ts', [], WEB_SRC).filter(f => !f.endsWith('.d.ts')).sort()
  : [];

/** 纯 JS 哈希，和 manifest 一致 */
const sha = (f) => crypto.createHash('sha256').update(readFileSync(f)).digest('hex');

/** 通用清单校验：源码哈希与构建时清单一致，且产物存在 */
function checkManifest(srcDir, outDir, manifestPath, list, label) {
  let fail = 0;
  if (!existsSync(manifestPath)) {
    console.error(`[build-ts] --check 失败：缺少 ${label}/.build-manifest.json，请先跑 npm run build:ts`);
    return 1;
  }
  const manifest = JSON.parse(readFileSync(manifestPath, 'utf8'));
  const recorded = manifest.sources || {};
  for (const rel of list) {
    const actual = sha(path.join(srcDir, rel));
    if (recorded[rel] !== actual) {
      console.error(`[build-ts] 源码已改但产物未重编译：${rel}`);
      fail++;
    }
    const outRel = rel.replace(/\.ts$/, '.js');
    if (!existsSync(path.join(outDir, outRel))) {
      console.error(`[build-ts] 缺少产物：${path.relative(ROOT, path.join(outDir, outRel)).split(path.sep).join('/')}`);
      fail++;
    }
  }
  for (const rel of Object.keys(recorded)) {
    if (!list.includes(rel)) {
      console.error(`[build-ts] 源文件已删除但清单未更新：${label}/${rel}`);
      fail++;
    }
  }
  return fail;
}

/** --check：比对源码哈希与构建时清单，不调 tsc */
if (checkOnly) {
  let fail = checkManifest(TS_SRC, OUT, MANIFEST, sources, 'ts-src');
  if (webSources.length) fail += checkManifest(WEB_SRC, WEB_OUT, WEB_MANIFEST, webSources, 'web-src');
  if (fail) {
    console.error(`[build-ts] --check 失败：${fail} 处不同步，请跑 npm run build:ts`);
    process.exit(1);
  }
  console.log(`[build-ts] --check OK：${sources.length} 个服务端源码、${webSources.length} 个前端源码与产物同步`);
  process.exit(0);
}

if (!existsSync(TSC)) {
  console.error('[build-ts] 找不到 tsc，请先 npm install --no-package-lock');
  process.exit(1);
}

// tsc 需要 @types/node（NodeNext 下 node: 模块类型）。源码目录里没有 package.json，
// 在临时目录里放一份 package.json 保证 ESM 输出，再软链 node_modules 和 ts-src。
const tmp = mkdtempSync(path.join(tmpdir(), 'roost-build-ts-'));
try {
  cpSync(TS_SRC, path.join(tmp, 'ts-src'), { recursive: true, filter: (s) => !s.endsWith('.build-manifest.json') });
  cpSync(path.join(ROOT, 'package.json'), path.join(tmp, 'package.json'));
  writeFileSync(path.join(tmp, 'tsconfig.json'), JSON.stringify({
    compilerOptions: {
      target: 'ES2022', module: 'NodeNext', moduleResolution: 'NodeNext',
      rootDir: 'ts-src', outDir: 'src',
      allowJs: false, strict: false, noImplicitAny: false, strictNullChecks: false,
      skipLibCheck: true, lib: ['ES2022'], noEmitOnError: false,
      sourceMap: false, declaration: false,
    },
    include: ['ts-src/**/*.ts'], exclude: [],
  }, null, 2));
  if (existsSync(path.join(ROOT, 'node_modules'))) {
    symlinkSync(path.join(ROOT, 'node_modules'), path.join(tmp, 'node_modules'), 'junction');
  }
  try {
    execFileSync(process.execPath, [TSC, '-p', path.join(tmp, 'tsconfig.json'), '--pretty', 'false'], {
      cwd: tmp, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'],
    });
  } catch (e) {
    // tsc 有类型错误时仍会 emit（noEmitOnError:false），诊断不阻断产物
    if (e.status !== undefined && e.stdout) {
      const errs = (e.stdout + (e.stderr || '')).split('\n').filter(l => l.includes('error TS'));
      console.log(`[build-ts] tsc 报告 ${errs.length} 个类型诊断（不阻断产物生成）`);
      if (errs.length) console.log('  ' + errs.slice(0, 3).join('\n  '));
    } else throw e;
  }

  // 把临时目录编译出的 js 复制回 src/
  let n = 0;
  for (const rel of sources) {
    const outRel = rel.replace(/\.ts$/, '.js');
    const from = path.join(tmp, 'src', outRel);
    if (!existsSync(from)) throw new Error(`编译产物缺失：${outRel}`);
    writeFileSync(path.join(OUT, outRel), readFileSync(from));
    n++;
  }

  // 写同步清单（供 --check 用，不发布）
  const recorded = {};
  for (const rel of sources) recorded[rel] = sha(path.join(TS_SRC, rel));
  // 不写时间戳：清单要可复现，否则每次 build 都制造无意义的 git diff。
  writeFileSync(MANIFEST, JSON.stringify({ sources: recorded }, null, 2) + '\n');
  console.log(`[build-ts] 已生成 ${n} 个 .js 产物到 src/，清单 ${sources.length} 条`);
} finally {
  rmSync(tmp, { recursive: true, force: true });
}

// 前端：rootDir=web-src、outDir=web，直接在仓库根跑 tsc.web
if (webSources.length) {
  try {
    execFileSync(process.execPath, [TSC, '-p', WEB_TSCONFIG, '--pretty', 'false'], {
      cwd: ROOT, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'],
    });
  } catch (e) {
    // 同 ts-src：类型错误不阻断产物（CI 另有 check:ts-sync 与 tsc --noEmit 门禁）
    if (e.status !== undefined && e.stdout) {
      const errs = (e.stdout + (e.stderr || '')).split('\n').filter(l => l.includes('error TS'));
      console.log(`[build-ts] web tsc 报告 ${errs.length} 个类型诊断（不阻断产物生成）`);
      if (errs.length) console.log('  ' + errs.slice(0, 3).join('\n  '));
    } else throw e;
  }

  let n = 0;
  for (const rel of webSources) {
    const outRel = rel.replace(/\.ts$/, '.js');
    if (!existsSync(path.join(WEB_OUT, outRel))) throw new Error(`前端产物缺失：web/${outRel}`);
    n++;
  }
  const recorded = {};
  for (const rel of webSources) recorded[rel] = sha(path.join(WEB_SRC, rel));
  writeFileSync(WEB_MANIFEST, JSON.stringify({ sources: recorded }, null, 2) + '\n');
  console.log(`[build-ts] 已生成 ${n} 个前端 .js 产物到 web/，清单 ${webSources.length} 条`);
}
