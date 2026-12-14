// 骨架的測試：資料層、備份、同步合併。開新專案後保留，再加你自己的規則測試。
import test from 'node:test';
import assert from 'node:assert/strict';
import * as db from '../js/db.js';
import { SHEET_IDS } from '../js/cloud/sheets.js';

test('型別整理：文字的空白保留、選填 id 不是正整數就是 null、缺值套預設', () => {
  assert.equal(db.coerce('text', '', 'kg'), ''); // 空白是真的空白
  assert.equal(db.coerce('text', undefined, 'kg'), 'kg'); // 欄位不存在才套預設
  assert.equal(db.coerce('nint', '', undefined), null);
  assert.equal(db.coerce('nint', 0, undefined), null);
  assert.equal(db.coerce('nint', '12', undefined), 12);
  assert.equal(db.coerce('real', '3.5', undefined), 3.5);
  assert.equal(db.coerce('int', true, undefined), 1);
});

test('新增、修改、刪除都記進待同步；id 用時間產生不會撞號', () => {
  db._reset({});
  const a = db.insert('products', { key: 'A', name: 'A' });
  const b = db.insert('products', { key: 'B', name: 'B' });
  assert.ok(b.id > a.id);
  assert.equal(a.location, ''); // 缺值的文字欄位是空白
  db.update('products', a.id, { location: 'A-1' });
  db.remove('products', b.id);
  assert.equal(db.count('products'), 1);
  assert.equal(db.pendingCount(), 2); // a 改過、b 刪了
});

test('同步合併：試算表的內容＋這台裝置的修改（以列為單位，最後寫入者勝）', () => {
  db._reset({ products: [{ id: 1, key: 'a', name: '本機改過' }, { id: 3, key: 'c', name: '本機新增' }] });
  const taken = { products: { up: new Set(['a', 'c']), del: new Set(['d']) } };
  const remote = [{ id: 1, key: 'a', name: '舊的' }, { id: 2, key: 'b', name: '別台新增' }, { id: 4, key: 'd', name: '本機刪掉的' }];
  const m = db.mergeTable('products', remote, taken.products);
  const names = db.all('products').map((r) => r.name).sort();
  assert.deepEqual(names, ['別台新增', '本機改過', '本機新增']);
  assert.ok(m.remoteDirty); // 要寫回試算表
  assert.ok(m.localChanged); // 本機多了「別台新增」
});

test('備份：匯出再匯入整個取代，格式不對拒絕', () => {
  db._reset({ products: [{ id: 1, key: 'a', name: 'A' }] });
  const backup = JSON.parse(JSON.stringify(db.exportAll()));
  db._reset({ products: [{ id: 9, key: 'x', name: 'X' }, { id: 10, key: 'y', name: 'Y' }] });
  db.replaceAll(backup);
  assert.deepEqual(db.all('products').map((r) => r.name), ['A']);
  assert.throws(() => db.replaceAll({ format: 'other', tables: {} }), /備份/);
});

test('分頁編號：每張 synced 的表都有，而且不重複', () => {
  const ids = Object.values(SHEET_IDS);
  assert.ok(ids.length >= 1);
  assert.equal(new Set(ids).size, ids.length);
});

test('欄位規則：showIf、hideIf 決定要不要出現，labelIf 換標題', async () => {
  const { fieldVisible, fieldLabel } = await import('../js/fields.js');
  const f = { label: '價值', showIf: { kind: ['car', 'house'] }, hideIf: { owner: ['other'] }, labelIf: { kind: { debt: '還欠多少' } } };
  assert.equal(fieldVisible(f, { kind: 'car' }), true);
  assert.equal(fieldVisible(f, {}), false); // 沒選＝''
  assert.equal(fieldVisible(f, { kind: 'car', owner: 'other' }), false);
  assert.equal(fieldVisible({ label: 'x' }, {}), true);
  assert.equal(fieldLabel(f, { kind: 'debt' }), '還欠多少');
  assert.equal(fieldLabel(f, { kind: 'car' }), '價值');
});
