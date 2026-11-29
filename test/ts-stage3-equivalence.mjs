/**
 * 阶段 3：迁移后编译产物与原 JS 的行为对照测试
 * ================================================
 *
 * 背景：阶段 2 用影子编译证明了 tsc 产物与原 JS 行为一致。阶段 3 把
 * repo / skipdirs / search-query / markdown 四个叶子模块真正改名成 .ts，
 * 编译产物落回原 src/*.js 路径，调用方 import 路径不变。
 *
 * 编译器会重排缩进、去掉注释、展开可选链——逐字节 diff 不适合做验收。
 * 这里改为对同一组输入（含错误路径）逐字节对比两边输出：
 *   - typecheck/baseline/*.js  迁移前的原手写 JS（快照，只读，不入发布包）
 *   - src/*.js                 由 .ts 编译出的产物（用户实际拿到的）
 *
 * 只 import 两个 JS 文件，不调用 tsc——CI 干净环境（无 node_modules）也能跑。
 * 如果这里挂了，说明"编译 ≡ 原码"不成立，阶段 3 必须停并回滚该批。
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const load = (rel) => import(pathToFileURL(path.join(ROOT, rel)).href);

/** 对每个模块的每组参数，调用同名函数并 deepEqual 两边结果 */
async function compareFn(before, after, name, argsList) {
  assert.equal(typeof before[name], 'function', `baseline 缺少函数 ${name}`);
  assert.equal(typeof after[name], 'function', `产物缺少函数 ${name}`);
  for (const args of argsList) {
    const a = before[name](...args);
    const b = after[name](...args);
    assert.deepEqual(b, a, `${name}(${JSON.stringify(args)}) 行为不一致`);
  }
}

/** 对比常量导出（含 Set / 引用相等语义） */
function compareConsts(before, after, names) {
  for (const n of names) {
    assert.deepEqual(after[n], before[n], `常量 ${n} 不一致`);
  }
}

test('repo：仓库归属常量与 Gitee 换算一致', async () => {
  const before = await load('typecheck/baseline/repo.js');
  const after = await load('src/repo.js');
  compareConsts(before, after, ['GH_OWNER', 'GITEE_OWNER', 'FW_REPO', 'MARKET_REPO']);
  await compareFn(before, after, 'giteeRepoOf', [
    ['roost-qq/qq-bot-roost'],
    ['roost-qq/qq-bot-roost-plugins'],
    ['tdcq9594/qq-bot-roost'],
    ['other/repo'],
    ['roost-qq/'],
    [''],
    [null],
    [undefined],
    [123],
    [{ toString: () => 'roost-qq/x' }],
  ]);
});

test('skipdirs：跳过目录集合与引用关系一致', async () => {
  const before = await load('typecheck/baseline/skipdirs.js');
  const after = await load('src/skipdirs.js');
  compareConsts(before, after, ['CORE_SKIP', 'HASH_SKIP', 'WATCH_SKIP']);
  // HASH_SKIP 必须与 CORE_SKIP 同一个引用（不是拷贝），否则改集合会漏一边
  assert.equal(after.HASH_SKIP, after.CORE_SKIP, 'HASH_SKIP 不再复用 CORE_SKIP 引用');
});

test('search-query：查询词归一化一致', async () => {
  const before = await load('typecheck/baseline/search-query.js');
  const after = await load('src/search-query.js');
  const inputs = [
    ['魂骨怎么获得'],
    ['我住在杭州'],
    ['什么时候 什么样 为什么 怎么样'],
    ['请问如何获得魂骨呢'],
    ['帮我看看这个 how to do it'],
    ['帮我查一下哪里有魂骨'],
    ['我的世界'],
    ['a b c d e f g h'],
    ['中文，标点；分隔：测试！'],
    ['\u3000全角空格\u3000测试'],
    ['重复 重复 重复 词'],
    [''],
    ['   '],
    [null],
    [undefined],
    [123],
    [{ toString: () => '对象输入' }],
    ['魂骨怎么获得', 1],
    ['魂骨怎么获得', 2],
    ['魂骨怎么获得', 0],
    ['魂骨怎么获得', -1],
  ];
  await compareFn(before, after, 'splitQuery', inputs);
});

test('markdown：转义、标签、降级与菜单渲染一致', async () => {
  const before = await load('typecheck/baseline/markdown.js');
  const after = await load('src/markdown.js');

  await compareFn(before, after, 'escMd', [
    ['普通文本'],
    ['a*b_c~d`e'],
    ['[链接] <标签> 都保留'],
    [''],
    [null],
    [undefined],
    [123],
  ]);

  await compareFn(before, after, 'mdToPlain', [
    ['# 标题\n\n**加粗**和_斜体_和~~删除线~~'],
    ['<qqbot-cmd-input text="%2F%E7%AD%BE%E5%88%B0" show="%E7%AD%BE%E5%88%B0" />'],
    ['<qqbot-cmd-enter text="%2F%E5%B8%AE%E6%88%91%E6%9F%A5" />'],
    ['<qqbot-at-user id="12345" /> 你好'],
    ['[文档](https://example.com) 和 [同名](https://example.com)'],
    ['***\n\n> 引用\n\n1. 列表'],
    ['`代码` 和 ```多行```'],
    ['转义 \\* 不被误剥'],
    ['\n\n\n多余空行\n\n'],
    [''],
    [null],
    [123],
    [{ content: '来自对象的正文 **加粗**' }],
    [{}],
  ]);

  // md 对象上的方法（群聊 cmd-input / 单聊 cmd-enter / @ / 分割线 / 引用 / esc）
  for (const method of ['cmdInput', 'cmdEnter', 'at', 'hr', 'quote', 'esc']) {
    assert.equal(typeof after.md[method], 'function', `md.${method} 缺失`);
  }
  const mdCases = {
    cmdInput: [
      ['/签到'],
      ['/签到', '签到'],
      ['/很长的命令'.repeat(30)],
      [null],
      [123],
    ],
    cmdEnter: [['/查询'], ['/很长的命令'.repeat(30)], [null], [123]],
    at: [['12345'], [null], [123]],
    hr: [[]],
    quote: [['第一行\n第二行'], [''], [null]],
    esc: [['a*b'], [null]],
  };
  for (const [method, argsList] of Object.entries(mdCases)) {
    for (const args of argsList) {
      assert.deepEqual(after.md[method](...args), before.md[method](...args), `md.${method}(${JSON.stringify(args)}) 不一致`);
    }
  }

  const groups = [
    {
      title: '日常',
      items: [
        { text: '签到', desc: '每天一次' },
        { text: '查询', cmd: '/query' },
        { text: '被动玩法', cmd: null },
      ],
    },
    { title: '空组', items: [] },
  ];
  await compareFn(before, after, 'renderMenuMd', [
    ['菜单', groups],
    ['菜单', groups, { kind: 'c2c' }],
    ['菜单', groups, { kind: 'guild', perLine: 1 }],
    ['菜单', groups, { perLine: 0 }],
    ['菜单', []],
    ['菜单', null],
    ['菜单', [{ title: '多项', items: Array.from({ length: 10 }, (_, i) => ({ text: `项${i}` })) }], { perLine: 3 }],
  ]);
});
