/**
 * TS 全量类型检查（不产出 .js）。
 *
 * 源码在 ts-src/（没有 .js），NodeNext 下 `import './x.js'` 会正确解析到
 * ./x.ts，不再需要「复制后删 .js」的临时目录隔离。
 *
 * 状态：类型已清零（0 错误）。迁移时给 class 补了索引签名、动态对象/参数/
 * 异常变量补了 `as any` / `: any`，这些注解均被 tsc 擦除，不进产物。
 *
 * 这不是发版门禁（CI 不装 devDependencies，不跑 tsc），仅用于本地确认
 * 类型债不回潮。行为等价性由 npm test 保证。
 *
 * 用法：node scripts/check-types.mjs [--verbose] [--strict-exit]
 *   --strict-exit  有错误时退出 1（默认始终退出 0，仅报告）
 */
import { execFileSync } from 'node:child_process';
import { readdirSync, statSync, writeFileSync, existsSync, symlinkSync, rmSync, mkdtempSync, cpSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const TS_SRC = path.join(ROOT, 'ts-src');
const TSC = path.join(ROOT, 'node_modules', 'typescript', 'bin', 'tsc');
const verbose = process.argv.includes('--verbose');
const strictExit = process.argv.includes('--strict-exit');
function walk(dir, ext, out = []) {
    for (const name of readdirSync(dir)) {
        const p = path.join(dir, name);
        if (statSync(p).isDirectory())
            walk(p, ext, out);
        else if (p.endsWith(ext))
            out.push(p);
    }
    return out;
}
if (!existsSync(TSC)) {
    console.error('[check-types] 找不到 tsc，请先 npm install --no-package-lock');
    process.exit(1);
}
const tmp = mkdtempSync(path.join(tmpdir(), 'roost-check-types-'));
let code = 0;
try {
    cpSync(TS_SRC, path.join(tmp, 'ts-src'), { recursive: true, filter: (s) => !s.endsWith('.build-manifest.json') });
    cpSync(path.join(ROOT, 'package.json'), path.join(tmp, 'package.json'));
    writeFileSync(path.join(tmp, 'tsconfig.json'), JSON.stringify({
        compilerOptions: {
            target: 'ES2022', module: 'NodeNext', moduleResolution: 'NodeNext',
            rootDir: 'ts-src', outDir: 'src',
            allowJs: false, strict: false, noImplicitAny: false, strictNullChecks: false,
            skipLibCheck: true, lib: ['ES2022'], noEmit: true,
        },
        include: ['ts-src/**/*.ts'], exclude: [],
    }, null, 2));
    symlinkSync(path.join(ROOT, 'node_modules'), path.join(tmp, 'node_modules'), 'junction');
    try {
        const out = execFileSync(process.execPath, [TSC, '-p', path.join(tmp, 'tsconfig.json'), '--pretty', 'false'], {
            cwd: tmp, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'],
        });
        if (out.trim())
            console.log(out.trim());
        console.log('[check-types] 类型检查通过，0 错误');
    }
    catch (e) {
        const text = (e.stdout || '') + (e.stderr || '');
        const lines = text.split('\n').filter(l => l.includes('error TS'));
        console.log(`[check-types] ${lines.length} 个类型错误`);
        if (verbose || lines.length <= 80)
            console.log(text.trim());
        else
            console.log(lines.slice(0, 20).join('\n') + '\n  ...（用 --verbose 看全部）');
        code = strictExit ? 1 : 0;
    }
}
finally {
    rmSync(tmp, { recursive: true, force: true });
}
process.exit(code);
