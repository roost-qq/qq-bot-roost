/**
 * 插件配置：加载期的必填校验。
 *
 * 背景（2026-12-02 复核）：`validateConfig` 以前只在 `PluginConfig.set()`
 * （面板保存）时调，**加载路径完全不校验**。于是配置文件缺必填项、插件升级后
 * 新增了必填项、或作者把默认值写成空串时，插件照样进运行态，然后在 setup 里
 * 抛一个看不出所以然的错——用户只看到「加载失败」，不知道是哪一项。
 *
 * 这里锁三件事：
 *   1. `validate({ onlyRequired: true })` 只拦必填，不拦类型/正则（避免老插件成批变红）；
 *   2. 不传参时仍是全量校验（`set()` 的口径不能变）；
 *   3. loader 的两条加载路径都真的调了它（静态守门，防止以后被删掉）。
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { PluginConfig, schemaOf, validateConfig } from '../src/plugin/config.js';

const mk = (defaults) => new PluginConfig({
  id: 'demo',
  defaults,
  file: path.join(mkdtempSync(path.join(tmpdir(), 'roost-cfg-')), 'demo.json'),
});

test('validate：必填缺失报错，且说清是哪一项', async () => {
  const c = mk({
    模型: { type: 'text', required: true },
    温度: { type: 'number', default: 0.7 },
  });
  await c.load();
  const bad = c.validate({ onlyRequired: true });
  assert.ok(bad && bad.includes('模型'), `应指出缺的是「模型」，实际：${bad}`);

  c.data = { 模型: 'gpt-4o' };
  assert.equal(c.validate({ onlyRequired: true }), null);
});

test('validate：只判必填，不因类型/正则把老插件拦下来', async () => {
  const c = mk({
    /** 作者把默认值写错了：number 型给了字符串 */
    次数: { type: 'number', default: 'abc' },
    地址: { type: 'text', default: 'not-a-url', pattern: '^https://' },
    必填项: { type: 'text', required: true, default: '' },
  });
  await c.load();

  /** 全量校验会挑出类型/正则问题（这是 set() 的口径，不能变） */
  assert.ok(validateConfig(c.value, schemaOf({ 次数: { type: 'number', default: 'abc' } })));

  /** 加载期只看必填 */
  const only = c.validate({ onlyRequired: true });
  assert.ok(only && only.includes('必填项'));
});

test('set() 仍是全量校验（pattern 不合规照样抛）', async () => {
  const c = mk({ 地址: { type: 'text', default: 'https://ok', pattern: '^https://' } });
  await c.load();
  await assert.rejects(() => c.set({ 地址: 'ftp://bad' }), /格式不对/);
});

test('静态守门：loader 的两条加载路径都做了必填校验', () => {
  const src = readFileSync(new URL('../src/plugin/loader.js', import.meta.url), 'utf8');
  const hits = src.match(/configStore\.validate\(\{ onlyRequired: true \}\)/g) || [];
  assert.equal(hits.length, 2, '内建插件与外部插件各一处，少一处就有插件能带着空必填项跑起来');
  assert.match(src, /if \(missing\)\s*throw new Error/, '校验结果必须抛出去，才会进 this.errors 并被面板显示');
});

test('schemaOf：新类型不被降级成 json，多选只在有 options 时生效', () => {
  const s = schemaOf({
    日期: { type: 'date', default: '2026-12-02' },
    时间: { type: 'datetime', default: '2026-12-02T20:00:00Z' },
    入口: { type: 'url', default: 'https://example.com' },
    名单: { type: 'multiselect', default: ['a'], options: ['a', 'b'] },
    /**
     * 数组**不**推断成多选（2026-12-02 修正）：多选控件靠 options 渲染复选框，
     * 没有复选框的容器在保存时会被收成空数组 —— 用户点一下保存，这个键就没了。
     */
    自动: ['x'],
    /** 作者写了 multiselect 却忘了给 options，同样退回 JSON 文本框 */
    忘了选项: { type: 'multiselect', default: ['a'] },
  });
  assert.equal(s.日期.type, 'date');
  assert.equal(s.时间.type, 'datetime');
  assert.equal(s.入口.type, 'url');
  assert.equal(s.名单.type, 'multiselect');
  assert.deepEqual(s.名单.options, ['a', 'b']);
  assert.equal(s.自动.type, 'json', '数组没有可选项 → 用 JSON 文本框，别给一个存不住的多选');
  assert.equal(s.忘了选项.type, 'json', 'multiselect 没有 options 时退回 json');
});



test('面板：多选容器没有复选框时不提交（别把原值清成空数组）', () => {
  /**
   * 后端已把「multiselect 但没 options」退回 json，这里再守一道：
   * 万一面板拿到的是手写的 schema，保存时也不能提交 `[]` 把用户原有的值抹掉。
   */
  const app = readFileSync(new URL('../web/app.js', import.meta.url), 'utf8');
  const i = app.indexOf("$$('[data-multi]')");
  assert.ok(i > 0, '保存逻辑里找不到多选收集那段');
  const seg = app.slice(i, i + 700);
  assert.match(seg, /if \(!boxes\.length\) return;/, '没有复选框就必须跳过这个键');
  assert.doesNotMatch(seg.split('if (!boxes.length) return;')[0], /patch\[k\] = \[\]/);
});
