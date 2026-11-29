/**
 * TS 迁移阶段 3：把 src/**\/*.ts 编译回同名 .js（源码 .ts 入库，产物 .js 入库）。
 *
 * 为什么在临时目录编译：
 *   src 里 .ts 与 .js 同目录时，TypeScript 在 NodeNext 下解析 `import './x.js'`
 *   会优先命中已存在的 .js，把类型退化成 `{}`，产生大量虚假的 TS2339。
 *   先把 src 复制到临时目录、删掉里面的 .js，再编译，就能正确解析 .ts 源。
 *
 * 为什么用 tsc 而非 esbuild：
 *   tsc 只做类型擦除，保留原代码的单引号与字符串字面量写法；
 *   esbuild 会统一成双引号，撞上若干「读源码文本做断言」的契约测试。
 *   产物必须与手工维护的源码尽量同形。
 *
 * noEmitOnError:false —— 类型债（目前集中在 api.ts）不阻断产物生成；
 * 类型检查是独立的门禁（scripts/check-types.mjs），两件事分开。
 *
 * 用法：node scripts/build-ts.mjs [--check]
 *   --check  只打印将要编译的文件数，不写盘
 */
import { execFileSync } from 'node:child_process';
import { cpSync, rmSync, readdirSync, statSync, readFileSync, writeFileSync, mkdtempSync, existsSync, symlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const SRC = path.join(ROOT, 'src');
const TSC = path.join(ROOT, 'node_modules', 'typescript', 'bin', 'tsc');
const checkOnly = process.argv.includes('--check');

function walkTs(dir, out = []) {
  for (const name of readdirSync(dir)) {
    const p = path.join(dir, name);
    if (statSync(p).isDirectory()) walkTs(p, out);
    else if (p.endsWith('.ts') && !p.endsWith('.d.ts')) out.push(path.relative(SRC, p));
  }
  return out;
}

const sources = walkTs(SRC).sort();
console.log(`[build-ts] 找到 ${sources.length} 个 .ts 源文件`);
if (checkOnly) {
  console.log('[build-ts] --check 模式，不写盘');
  process.exit(0);
}
if (!existsSync(TSC)) {
  console.error('[build-ts] 找不到 tsc，请先 npm install --no-package-lock');
  process.exit(1);
}

const tmp = mkdtempSync(path.join(tmpdir(), 'roost-build-ts-'));
const tmpSrc = path.join(tmp, 'src');
try {
  // 1) 复制 src 到临时目录，删掉里面所有 .js —— 避免解析时优先命中产物
  cpSync(SRC, tmpSrc, { recursive: true });
  for (const f of walkJs(tmpSrc)) rmSync(f);
  cpSync(path.join(ROOT, 'package.json'), path.join(tmp, 'package.json'));
  writeFileSync(path.join(tmp, 'tsconfig.json'), JSON.stringify({
    compilerOptions: {
      target: 'ES2022', module: 'NodeNext', moduleResolution: 'NodeNext',
      allowJs: false, strict: false, noImplicitAny: false, strictNullChecks: false,
      // 刻意不设 types:["node"]（会让 this.xxx 推断退化成 {}，产生 3357 假错误）
      skipLibCheck: true, lib: ['ES2022'],
      noEmitOnError: false, sourceMap: false, declaration: false,
    },
    include: ['src/**/*.ts'], exclude: [],
  }, null, 2));
  if (existsSync(path.join(ROOT, 'node_modules'))) {
    // TypeScript 需要 @types/node；Windows 下用 junction 链接，避免整目录复制
    symlinkSync(path.join(ROOT, 'node_modules'), path.join(tmp, 'node_modules'), 'junction');
  }

  // 2) 编译（输出 .js 到临时 src）
  const result = execFileSync(process.execPath, [TSC, '-p', path.join(tmp, 'tsconfig.json'), '--pretty', 'false'], {
    cwd: tmp, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'],
  });
  void result;
} catch (e) {
  // tsc 有类型错误时仍会 emit，stdout/stderr 都要保留诊断但不中断
  if (e.status !== undefined && e.stdout) {
    const errs = (e.stdout + (e.stderr || '')).split('\n').filter(l => l.includes('error TS'));
    console.log(`[build-ts] tsc 报告 ${errs.length} 个类型诊断（不阻断产物生成）`);
    if (errs.length) console.log('  ' + errs.slice(0, 3).join('\n  '));
  } else throw e;
}

// 3) 把编译产物复制回原 src 路径
let n = 0;
for (const rel of sources) {
  const outRel = rel.replace(/\.ts$/, '.js');
  const from = path.join(tmpSrc, outRel);
  if (!existsSync(from)) throw new Error(`编译产物缺失：${outRel}`);
  writeFileSync(path.join(SRC, outRel), readFileSync(from));
  n++;
}
rmSync(tmp, { recursive: true, force: true });
console.log(`[build-ts] 已生成 ${n} 个 .js 产物到 src/`);

function walkJs(dir, out = []) {
  for (const name of readdirSync(dir)) {
    const p = path.join(dir, name);
    if (statSync(p).isDirectory()) walkJs(p, out);
    else if (p.endsWith('.js')) out.push(p);
  }
  return out;
}
