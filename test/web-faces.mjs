/**
 * 表情图下载器 / 状态接口的单元测试
 * ================================
 *
 * 钉三件事：
 *   1. `readFaceImage()` 的 id 校验**挡得住路径遍历**——这是新增的对外路由，
 *      `/api/faces/<id>.png` 直接拼路径，校验松一格就是任意文件读取；
 *   2. `facesStatus()` 在清单损坏 / 目录缺失 / meta 丢失时都能给出**磁盘真相**，
 *      不能因为一个缓存文件坏了就谎报「一张都没下」；
 *   3. `migrateBundledFaces()` 对空目录、重复调用都不出错。
 *
 * 跑法：node --test test/web-faces.mjs
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import {
  facesDirOf,
  wantedFaceIds,
  facesStatus,
  readFaceImage,
  migrateBundledFaces,
} from '../src/web/faces.js';

const ROOT = path.resolve(import.meta.dirname, '..');
const NAMES = path.join(ROOT, 'web', 'faces', 'names.json');

/** 最小的合法 PNG 头（内容不重要，校验只看 magic 和长度） */
const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13, 0, 0, 0, 1, 0, 0, 0, 1, 8, 6, 0, 0, 0, 0, 0, 0, 0]);

function tmpHome(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'roost-faces-'));
  t.after(() => {
    try { fs.rmSync(dir, { recursive: true, force: true, maxRetries: 6, retryDelay: 60 }); } catch { /* 已删 */ }
  });
  return dir;
}

test('readFaceImage：id 校验挡得住路径遍历', async (t) => {
  const home = tmpHome(t);
  const dir = facesDirOf(home);
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, '0.png'), PNG);
  /** 放在 faces 目录**外面**的诱饵：任何一次穿越都会把它读出来 */
  fs.writeFileSync(path.join(home, 'secret.txt'), 'TOP-SECRET');

  const bad = [
    '../../secret.txt', '..%2f..%2fsecret.txt', '0/../../secret.txt', '0/../secret.txt',
    '/etc/passwd', 'C:/Windows/win.ini', '..\\..\\secret.txt', 'secret', 'secret.txt',
    '-1', '1.5', '0x10', '0 0', '0\n', '0%00', '０', '٤٢',
    '9'.repeat(200), '1e5', '+1', '', '.', '..',
  ];
  for (const id of bad) {
    const got = await readFaceImage(home, id);
    assert.equal(got, null, `id=${JSON.stringify(id)} 不该读到任何文件`);
  }

  /** 正常 id 要能读到 */
  const ok = await readFaceImage(home, '0');
  assert.ok(Buffer.isBuffer(ok) && ok.equals(PNG), '正常 id 能读到字节');
  /** 数字型入参也认（HTTP 层传进来是字符串，但别的地方可能传 number） */
  assert.ok(Buffer.isBuffer(await readFaceImage(home, 0)), 'number 型 id 也认');
});

test('readFaceImage：文件不存在返回 null，不抛', async (t) => {
  const home = tmpHome(t);
  assert.equal(await readFaceImage(home, '1'), null, '目录都没有也不许抛');
  fs.mkdirSync(facesDirOf(home), { recursive: true });
  assert.equal(await readFaceImage(home, '1'), null, '目录在但文件不在');
});

test('facesStatus：清单损坏 / meta 丢失都按磁盘实况报', async (t) => {
  const home = tmpHome(t);
  const dir = facesDirOf(home);
  fs.mkdirSync(dir, { recursive: true });

  /** ① 正常：清单 + meta 都在 */
  for (const id of ['0', '5', '122']) fs.writeFileSync(path.join(dir, `${id}.png`), PNG);
  fs.writeFileSync(path.join(dir, 'available.json'), JSON.stringify(['0', '5', '122']));
  fs.writeFileSync(path.join(dir, '_meta.json'), JSON.stringify({ at: 1, total: 3 }));
  let st = facesStatus(home, NAMES);
  assert.equal(st.downloaded, 3);
  assert.equal(st.ready, true);
  assert.ok(st.bytes > 0, '字节数要算出来');

  /** ② meta 损坏：图还在就必须 ready（用户不该因此重下） */
  fs.writeFileSync(path.join(dir, '_meta.json'), '{坏掉的 json');
  st = facesStatus(home, NAMES);
  assert.equal(st.downloaded, 3, 'meta 坏了不影响图的数量');
  assert.equal(st.ready, true);

  /** ③ 清单损坏：扫目录兜回来 */
  fs.writeFileSync(path.join(dir, 'available.json'), 'not-json');
  st = facesStatus(home, NAMES);
  assert.equal(st.downloaded, 3, '清单坏了要按目录实况兜底');
  assert.equal(st.ready, true);

  /** ④ 清单里写了盘上没有的 id：不能算进 downloaded，也别给前端 */
  fs.writeFileSync(path.join(dir, 'available.json'), JSON.stringify(['0', '5', '122', '999']));
  st = facesStatus(home, NAMES);
  assert.equal(st.downloaded, 3, '幽灵 id 不算数');
  assert.ok(!st.ids.includes('999'), 'ids 里不能有盘上不存在的 id');

  /** ⑤ 空目录 / 目录不存在 */
  for (const f of fs.readdirSync(dir)) fs.unlinkSync(path.join(dir, f));
  st = facesStatus(home, NAMES);
  assert.equal(st.downloaded, 0);
  assert.equal(st.ready, false);
  st = facesStatus(tmpHome(t), NAMES);
  assert.equal(st.downloaded, 0, '目录不存在也不能抛');
  assert.equal(st.ready, false);
});

test('facesStatus：total 来自名字表，不是写死的数字', () => {
  const st = facesStatus(path.join(ROOT, 'data'), NAMES);
  assert.ok(st.total > 200, `total 应该来自 names.json，实际 ${st.total}`);
  assert.ok(Array.isArray(st.ids), 'ids 必须是数组');
  assert.equal(typeof st.running, 'boolean');
});

test('wantedFaceIds：去重、按数字排序、坏文件不抛', (t) => {
  const ids = wantedFaceIds(NAMES);
  assert.ok(ids.length > 200, '名字表里有几百个 id');
  assert.equal(new Set(ids).size, ids.length, '要去重');
  assert.ok(ids.every((x) => /^\d+$/.test(x)), 'id 必须是数字串');
  const nums = ids.map(Number);
  assert.deepEqual(nums, [...nums].sort((a, b) => a - b), '按数字序，不是字典序');

  const home = tmpHome(t);
  const bad = path.join(home, 'nope.json');
  assert.deepEqual(wantedFaceIds(bad), [], '文件不存在返回空数组');
  fs.writeFileSync(bad, '{{{');
  assert.deepEqual(wantedFaceIds(bad), [], 'JSON 坏了也返回空数组');
});

test('migrateBundledFaces：空目录返回 0，重复调用不重复写', async (t) => {
  const home = tmpHome(t);
  const webRoot = path.join(home, 'web');
  fs.mkdirSync(path.join(webRoot, 'faces'), { recursive: true });

  /** ① 没有 png（就是现在安装包的状态）→ 0，不建 data/faces */
  assert.equal(await migrateBundledFaces(webRoot, home), 0);
  assert.equal(fs.existsSync(facesDirOf(home)), false, '没东西可迁就不该建目录');

  /** ② 有 png → 搬过去并生成清单 */
  fs.writeFileSync(path.join(webRoot, 'faces', '0.png'), PNG);
  fs.writeFileSync(path.join(webRoot, 'faces', '5.png'), PNG);
  assert.equal(await migrateBundledFaces(webRoot, home), 2);
  assert.ok(fs.existsSync(path.join(facesDirOf(home), '0.png')));
  const list = JSON.parse(fs.readFileSync(path.join(facesDirOf(home), 'available.json'), 'utf8'));
  assert.deepEqual(list, ['0', '5']);
  const st = facesStatus(home, NAMES);
  assert.equal(st.ready, true, '迁移完就是 ready，用户不用再点下载');

  /** ③ 再调一次：目标已存在，不重复搬也不覆盖 */
  assert.equal(await migrateBundledFaces(webRoot, home), 0, '重复调用不重复搬');
  assert.deepEqual(
    JSON.parse(fs.readFileSync(path.join(facesDirOf(home), 'available.json'), 'utf8')),
    ['0', '5'],
    '清单不能被覆盖坏',
  );
});

test('facesDirOf：固定落在 data/faces', () => {
  assert.equal(facesDirOf('/x/y'), path.join('/x/y', 'faces'));
  assert.equal(facesDirOf('C:/a'), path.join('C:/a', 'faces'));
});
