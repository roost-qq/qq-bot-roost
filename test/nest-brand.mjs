/**
 * 品牌图标与口号更新的静态契约测试
 * ==================================
 *
 * 钉五件事：
 *   1. `web/` 下的新品牌资源（favicon / touch icon / app icon / roost.svg / 横版字标）
 *      存在、非空，PNG 尺寸与 ICO 头合法；
 *   2. `web/index.html` 的 `<head>` 挂了 favicon 与 apple-touch-icon 等图标 link；
 *   3. 顶栏与关于页用 `<img class="logo" src="/roost.svg">` 取代旧的文字方块 logo；
 *   4. `README.md` 页首引用新 logo 且目标文件存在；
 *   5. 整句旧口号已从面板与 README 删除，`.logo` 样式已按图片适配。
 *
 * 跑法：node --test test/nest-brand.mjs
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

const ROOT = path.resolve(import.meta.dirname, '..');
const WEB = path.join(ROOT, 'web');
const HTML = fs.readFileSync(path.join(WEB, 'index.html'), 'utf8');
const CSS = fs.readFileSync(path.join(WEB, 'style.css'), 'utf8');
const README = fs.readFileSync(path.join(ROOT, 'README.md'), 'utf8');
const SLOGAN = '倦飞之鸟，终有一栖';

const ASSETS = [
  'favicon.svg',
  'favicon.ico',
  'apple-touch-icon.png',
  'icon-192.png',
  'icon-512.png',
  'maskable-512.png',
  'roost.svg',
  'roost-horizontal.svg',
];

test('web/ 新品牌资源存在且非空', () => {
  for (const name of ASSETS) {
    const file = path.join(WEB, name);
    assert.ok(fs.existsSync(file), `缺少 web/${name}`);
    assert.ok(fs.statSync(file).size > 0, `web/${name} 为空`);
  }
});

test('PNG 图标尺寸正确（读 IHDR）', () => {
  const expected = {
    'apple-touch-icon.png': 180,
    'icon-192.png': 192,
    'icon-512.png': 512,
    'maskable-512.png': 512,
  };
  for (const [name, size] of Object.entries(expected)) {
    const buf = fs.readFileSync(path.join(WEB, name));
    assert.deepEqual([...buf.subarray(0, 8)], [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a], `${name} PNG 魔数不对`);
    assert.equal(buf.subarray(12, 16).toString('ascii'), 'IHDR', `${name} 首块不是 IHDR`);
    assert.equal(buf.readUInt32BE(16), size, `${name} 宽应为 ${size}`);
    assert.equal(buf.readUInt32BE(20), size, `${name} 高应为 ${size}`);
  }
});

test('favicon.ico 头合法且含图标项', () => {
  const buf = fs.readFileSync(path.join(WEB, 'favicon.ico'));
  assert.equal(buf.readUInt16LE(0), 0, 'ICO reserved 应为 0');
  assert.equal(buf.readUInt16LE(2), 1, 'ICO type 应为 1（图标）');
  assert.ok(buf.readUInt16LE(4) >= 1, 'ICO 至少含 1 个图像项');
});

test('SVG 资源为合法矢量文本', () => {
  for (const name of ['roost.svg', 'roost-horizontal.svg', 'favicon.svg']) {
    const svg = fs.readFileSync(path.join(WEB, name), 'utf8');
    assert.ok(svg.includes('<svg'), `${name} 应含 <svg`);
    assert.ok(svg.includes('</svg>'), `${name} 应闭合 </svg>`);
  }
  const roost = fs.readFileSync(path.join(WEB, 'roost.svg'), 'utf8');
  assert.ok(/viewBox=/.test(roost), 'roost.svg 应带 viewBox');
});

test('index.html 的 head 挂好图标 link', () => {
  const head = HTML.slice(0, HTML.indexOf('</head>'));
  assert.ok(/<link rel="icon" type="image\/svg\+xml" href="\/favicon\.svg">/.test(head), '缺 svg favicon link');
  assert.ok(/<link rel="alternate icon" href="\/favicon\.ico" sizes="any">/.test(head), '缺 ico alternate icon link');
  assert.ok(/<link rel="apple-touch-icon" href="\/apple-touch-icon\.png">/.test(head), '缺 apple-touch-icon link');
  assert.ok(/<link rel="icon" type="image\/png" sizes="192x192" href="\/icon-192\.png">/.test(head), '缺 192 png icon link');
});

test('顶栏与关于页改用 roost.svg 图片 logo，旧文字方块已移除', () => {
  assert.ok(HTML.includes('<img class="logo" src="/roost.svg" alt="" width="34" height="34">'), '顶栏缺图片 logo');
  assert.ok(HTML.includes('<img class="logo about-logo" src="/roost.svg" alt="" width="52" height="52">'), '关于页缺图片 logo');
  assert.ok(!/<span class="logo[^"]*"[^>]*>\s*栖\s*<\/span>/.test(HTML), '仍残留旧 <span class="logo">栖</span>');
  assert.ok(HTML.includes('<div class="brand" title="栖 Roost">'), '顶栏 brand title 应去掉口号');
  assert.ok(HTML.includes('<div class="hint">零依赖的 QQ 官方机器人框架</div>'), '关于页 hint 应保留框架说明');
  assert.ok(HTML.includes('<title>栖 Roost · 控制台</title>'), '页面标题不应改动');
});

test('面板与 README 不再出现整句旧口号', () => {
  assert.ok(!HTML.includes(SLOGAN), 'web/index.html 仍含旧口号整句');
  assert.ok(!README.includes(SLOGAN), 'README.md 仍含旧口号整句');
});

test('README 页首引用新 logo 且目标存在', () => {
  const m = README.match(/<img\s+src="(web\/[^"]+)"\s+alt="栖 Roost"/);
  assert.ok(m, 'README 页首缺新 logo 图片');
  assert.ok(fs.existsSync(path.join(ROOT, m[1])), `README 引用的 ${m[1]} 不存在`);
  assert.ok(README.includes('# 栖 Roost'), 'README 应保留一级标题');
});

test('style.css 的 .logo 已按图片适配', () => {
  const block = CSS.match(/\.logo\s*\{[^}]*\}/);
  assert.ok(block, '找不到 .logo 规则');
  assert.ok(/object-fit:\s*contain/.test(block[0]), '.logo 缺 object-fit: contain');
  assert.ok(/display:\s*block/.test(block[0]), '.logo 缺 display: block');
  assert.ok(!/background\s*:/.test(block[0]), '.logo 不应保留文字方块背景色');
  assert.ok(!/font-family\s*:/.test(block[0]), '.logo 不应保留文字方块字体');
  assert.ok(!/box-shadow\s*:/.test(block[0]), '.logo 不应保留文字方块阴影');
  const about = CSS.match(/\.about-logo\s*\{[^}]*\}/);
  assert.ok(about, '找不到 .about-logo 规则');
  assert.ok(/width:\s*52px/.test(about[0]) && /height:\s*52px/.test(about[0]), '关于页 logo 应保持 52px');
});
