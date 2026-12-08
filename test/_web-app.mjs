// Phase 0-A 辅助：前端产物由 web-src/*.ts 拆成多个 ESM 模块（web/*.js）。
// 契约测试原本读单文件 web/app.js；现在改读源码 web-src/*.ts：
//   - 源码保留了拆分前的原始排版，格式敏感的断言不用逐条放宽；
//   - 产物与源码的一致性由 `npm run check:ts-sync` 门禁保证。
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const SRC = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../web-src');

export function readWebApp() {
  return fs.readdirSync(SRC)
    .filter((f) => f.endsWith('.ts'))
    .sort()
    .map((f) => fs.readFileSync(path.join(SRC, f), 'utf8'))
    .join('\n');
}
