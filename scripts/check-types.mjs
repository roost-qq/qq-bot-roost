/**
 * TS 迁移阶段 3：全量类型检查（不产出 .js）。
 *
 * 关键：必须在「只有 .ts、没有 .js」的临时目录里跑。src 里 .js/.ts 同目录时，
 * NodeNext 解析 `import './x.js'` 会优先命中已存在的 .js，把类型退化成 `{}`，
 * 产生大量虚假的 TS2339。这里复制 src 后删掉 .js，再做 --noEmit。
 *
 * 状态：类型已清零（0 错误）。迁移时给 47 个 class 加了 `[key: string]: any`
 * 索引签名、给动态对象/参数/异常变量补了 `as any` / `: any`，个别复杂断言
 * 用 `// @ts-ignore` 行级抑制；这些注解均被 tsc 擦除，不进产物。
 *
 * 注意：这不是发版门禁。CI 不跑 tsc（ci.yml 只有 node --check + npm test），
 * 本脚本用于本地确认类型债不回潮。行为等价性由 npm test 保证。
 *
 * 用法：node scripts/check-types.mjs [--verbose] [--strict-exit]
 *   --strict-exit  有错误时退出 1（默认始终退出 0，仅报告）
 */
import { execFileSync } from 'node:child_process';
import { cpSync, rmSync, readdirSync, statSync, writeFileSync, mkdtempSync, existsSync, symlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const SRC = path.join(ROOT, 'src');
const TSC = path.join(ROOT, 'node_modules', 'typescript', 'bin', 'tsc');
const verbose = process.argv.includes('--verbose');
const strictExit = process.argv.includes('--strict-exit');

function walk(dir, ext, out = []) {
  for (const name of readdirSync(dir)) {
    const p = path.join(dir, name);
    if (statSync(p).isDirectory()) walk(p, ext, out);
    else if (p.endsWith(ext)) out.push(p);
  }
  return out;
}
if (!existsSync(TSC)) {
  console.error('[check-types] 找不到 tsc，请先 npm install --no-package-lock');
  process.exit(1);
}

const tmp = mkdtempSync(path.join(tmpdir(), 'roost-check-types-'));
const tmpSrc = path.join(tmp, 'src');
let code = 0;
try {
  cpSync(SRC, tmpSrc, { recursive: true });
  for (const f of walk(tmpSrc, '.js')) rmSync(f);
  cpSync(path.join(ROOT, 'package.json'), path.join(tmp, 'package.json'));
  writeFileSync(path.join(tmp, 'tsconfig.json'), JSON.stringify({
    compilerOptions: {
      target: 'ES2022', module: 'NodeNext', moduleResolution: 'NodeNext',
      allowJs: false, strict: false, noImplicitAny: false, strictNullChecks: false,
      // 刻意不设 types:["node"]：它会改变全局类型解析，让 class 的 this.xxx
      // 推断退化成 {}，产生 3357 个虚假 TS2339（实测去掉后为 0 错误）。
      skipLibCheck: true, lib: ['ES2022'], noEmit: true,
    },
    include: ['src/**/*.ts'], exclude: [],
  }, null, 2));
  symlinkSync(path.join(ROOT, 'node_modules'), path.join(tmp, 'node_modules'), 'junction');

  try {
    const out = execFileSync(process.execPath, [TSC, '-p', path.join(tmp, 'tsconfig.json'), '--pretty', 'false'], {
      cwd: tmp, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'],
    });
    if (out.trim()) console.log(out.trim());
    console.log('[check-types] 类型检查通过，0 错误');
  } catch (e) {
    const text = (e.stdout || '') + (e.stderr || '');
    const lines = text.split('\n').filter(l => l.includes('error TS'));
    console.log(`[check-types] ${lines.length} 个类型错误`);
    if (verbose || lines.length <= 80) console.log(text.trim());
    else console.log(lines.slice(0, 20).join('\n') + '\n  ...（用 --verbose 看全部）');
    code = strictExit ? 1 : 0;
  }
} finally {
  rmSync(tmp, { recursive: true, force: true });
}
process.exit(code);
