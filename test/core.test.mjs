// 骨架的測試：資料層、備份、同步合併。開新專案後保留，再加你自己的規則測試。
import test from 'node:test';
import assert from 'node:assert/strict';
import * as db from '../js/db.js';
import { APP_ID } from '../js/config.js';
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
  const a = db.insert('catalog', { name: 'A' });
  const b = db.insert('catalog', { name: 'B' });
  assert.ok(b.id > a.id);
  assert.equal(a.spec, ''); // 缺值的文字欄位是空白
  assert.equal(a.status, '在賣'); // 預設值
  db.update('catalog', a.id, { spec: '大' });
  db.remove('catalog', b.id);
  assert.equal(db.count('catalog'), 1);
  assert.equal(db.pendingCount(), 2); // a 改過、b 刪了
});

test('同步合併：試算表的內容＋這台裝置的修改（以列為單位，最後寫入者勝）', () => {
  db._reset({ marks: [{ id: 1, key: 'a', at: '本機改過' }, { id: 3, key: 'c', at: '本機新增' }] });
  const taken = { marks: { up: new Set(['a', 'c']), del: new Set(['d']) } };
  const remote = [{ id: 1, key: 'a', at: '舊的' }, { id: 2, key: 'b', at: '別台新增' }, { id: 4, key: 'd', at: '本機刪掉的' }];
  const m = db.mergeTable('marks', remote, taken.marks);
  const names = db.all('marks').map((r) => r.at).sort();
  assert.deepEqual(names, ['別台新增', '本機改過', '本機新增']);
  assert.ok(m.remoteDirty); // 要寫回試算表
  assert.ok(m.localChanged); // 本機多了「別台新增」
});

test('備份：匯出再匯入整個取代，格式不對拒絕', () => {
  db._reset({ catalog: [{ id: 1, name: 'A' }] });
  const backup = JSON.parse(JSON.stringify(db.exportAll()));
  db._reset({ catalog: [{ id: 9, name: 'X' }, { id: 10, name: 'Y' }] });
  db.replaceAll(backup);
  assert.deepEqual(db.all('catalog').map((r) => r.name), ['A']);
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

test('一張表一個 localStorage key：舊版的兩大包會搬過來；一張存不進去不拖累別張', () => {
  const store = new Map();
  let full = '';
  const ls = {
    getItem: (k) => (store.has(k) ? store.get(k) : null),
    setItem: (k, v) => { if (full && k.includes(`.t.${full}.`)) throw new Error('QuotaExceededError'); store.set(k, String(v)); },
    removeItem: (k) => store.delete(k),
  };
  globalThis.window = { localStorage: ls };
  try {
    store.set(`${APP_ID}.db.v1`, JSON.stringify({ catalog: [{ id: 1, name: 'A' }] }));
    store.set(`${APP_ID}.cache.v1`, JSON.stringify({ inbox: [{ id: 1 }] }));
    db.load();
    assert.equal(db.count('catalog'), 1);
    assert.ok(!store.has(`${APP_ID}.db.v1`) && !store.has(`${APP_ID}.cache.v1`)); // 舊的刪掉了
    assert.ok(store.has(`${APP_ID}.t.catalog.v1`) && store.has(`${APP_ID}.t.inbox.v1`));
    full = 'photos';
    db.insert('photos', { product_id: 1, data: 'x' });
    db.insert('catalog', { name: 'B' });
    db.saveNow();
    assert.equal(JSON.parse(store.get(`${APP_ID}.t.catalog.v1`)).length, 2); // 照片存不進去，商品照樣存
    db.load();
    assert.equal(db.count('catalog'), 2);
  } finally {
    delete globalThis.window;
    db._reset({});
  }
});

test('同步途中關掉頁面（或自動換新版）：拿走的修改還是待同步；寫完才清掉', () => {
  const store = new Map();
  globalThis.window = { localStorage: { getItem: (k) => store.get(k) ?? null, setItem: (k, v) => store.set(k, String(v)), removeItem: (k) => store.delete(k) } };
  try {
    db._reset({ catalog: [{ id: 1, name: 'A' }, { id: 2, name: 'B' }] });
    db.update('catalog', 1, { name: 'A2' });
    db.update('catalog', 2, { name: 'B2' });
    db.takePending();
    db.remove('catalog', 2); // 同步開始後才刪的
    db.saveNow();
    db.load(); // 試算表還沒寫完，頁面就重新打開
    const taken = db.takePending().catalog;
    assert.deepEqual([[...taken.up], [...taken.del]], [['1'], ['2']]);
    db.settlePending();
    db.saveNow();
    db.load();
    assert.equal(db.hasPending(), false);
  } finally {
    delete globalThis.window;
    db._reset({});
  }
});
