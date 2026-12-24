// 對應安全（keys.matchIssue）：選項ID 是主要的身分，品牌、名稱只當輔助；品牌對不上、一個身分對到好幾個商品的標待確認、包好不扣。
// 資料全部是假的（品牌是編的）。
import test from 'node:test';
import assert from 'node:assert/strict';
import * as db from '../js/db.js';
import { matchIssue, normBrand } from '../js/keys.js';
import { shopeeIndex, stockByProduct } from '../js/inventory.js';
import { pickList, withOwnItems } from '../js/orders.js';

const P = [
  { id: 1, brand: 'Sparko', name: '洗碗機清潔劑', spec: '原味', shopee: 'opt:10\nZestor 洗碗機清潔劑 250ml｜原味經典' }, // 被對錯：標題是別的品牌
  { id: 2, brand: 'Zestor', name: '洗碗機清潔劑', spec: '原味', shopee: 'opt:20' },
  { id: 3, brand: 'Arm & Ham', name: '小蘇打', spec: '', shopee: 'opt:30' },
  { id: 4, brand: 'Arm & Ham', name: '小蘇打 大包', spec: '', shopee: 'opt:30' }, // 同一個選項ID 記在兩個商品上
  { id: 5, brand: 'Sparko', name: '洗碗精', spec: '', shopee: 'opt:50' },
];
const idx = (ok) => shopeeIndex(P, stockByProduct([], '2026-12-24'), { ok });
const line = (o) => ({ order_no: 'A', variant: '', qty: 1, ...o });

test('normBrand：大小寫、符號、空白都不管', () => {
  assert.equal(normBrand('Arm & Hammer'), 'armhammer');
  assert.ok(normBrand('Arm & Hammer').includes(normBrand('ArmHam')));
});

test('matchIssue：品牌對不上（標題寫的是別的商品的品牌）→ 待確認；品牌對得上、標題沒寫品牌 → 沒事', () => {
  const i = idx();
  const wrong = line({ option_id: '10', product: '英國進口 Zestor 洗碗機清潔劑 250ml', variant: '原味經典' });
  assert.match(matchIssue(wrong, i).why, /品牌看起來不是「Sparko」/);
  assert.equal(matchIssue(line({ option_id: '50', product: 'SPARKO 洗碗精' }), i), null);
  assert.equal(matchIssue(line({ option_id: '50', product: '洗碗精 大容量' }), i), null); // 標題沒寫品牌：不擋
  assert.equal(matchIssue(line({ option_id: '99', product: '洗碗精' }), i), null); // 沒對到：不是這裡管（未對應）
});

test('matchIssue：同一個選項ID 對到兩個商品 → 待確認，確認過也照樣擋（不知道該扣哪個）', () => {
  const l = line({ option_id: '30', product: 'Arm & Hammer 小蘇打' });
  assert.deepEqual(matchIssue(l, idx()), { multi: true, why: '這個蝦皮商品同時對到 2 個商品，不知道該扣哪個' });
  assert.ok(matchIssue(l, idx(new Set(['opt:30']))).multi);
  // 選項ID 只對到一個商品，但名稱｜規格記在兩個商品上：一樣要確認（任何一個身分有好幾個主人都算）
  const p2 = [{ id: 8, brand: 'Bo', name: 'a', shopee: 'opt:80\nX｜1' }, { id: 9, brand: 'Bo', name: 'b', shopee: 'X｜1' }];
  assert.ok(matchIssue(line({ option_id: '80', product: 'X', variant: '1' }), shopeeIndex(p2, new Map()))?.multi);
});

test('matchIssue：使用者確認過對應沒錯（match.ok）就不再擋', () => {
  const wrong = line({ option_id: '10', product: 'Zestor 洗碗機清潔劑', variant: '原味經典' });
  assert.equal(matchIssue(wrong, idx(new Set(['opt:10']))), null);
});

test('pickList、withOwnItems 帶 held；兩邊名稱都還在（自己的商品名、蝦皮的名稱）', () => {
  const lines = [line({ option_id: '10', product: 'Zestor 洗碗機清潔劑', variant: '原味經典' }), line({ order_no: 'B', option_id: '50', product: 'Sparko 洗碗精' })];
  const picks = pickList(lines, { products: idx() });
  const held = picks.find((p) => p.productId === 1);
  assert.ok(held.held && held.name.includes('Sparko') && held.product.includes('Zestor'));
  assert.equal(picks.find((p) => p.productId === 5).held, null);
  const [o] = withOwnItems([{ order_no: 'A', items: [lines[0]] }], idx());
  assert.ok(o.items[0].held);
});

test('包好：待確認的那一項不扣庫存，回報 held；其他照扣', async () => {
  const packing = await import('../js/packing.js');
  db._reset({ catalog: P, lots: [{ id: 1, product_id: 1, location: 'A', qty: 5, condition: '正常' }, { id: 2, product_id: 5, location: 'B', qty: 5, condition: '正常' }] });
  const lines = [line({ option_id: '10', product: 'Zestor 洗碗機清潔劑', variant: '原味經典', qty: 2 }), line({ option_id: '50', product: 'Sparko 洗碗精', qty: 1 })];
  const products = shopeeIndex(db.all('catalog'), stockByProduct(db.all('lots'), db.today()), { today: db.today() });
  const r = packing.pack('A', { lines, products, marks: new Set() });
  assert.deepEqual([r.held, r.unmapped, r.shipped.map((s) => s.product.id)], [2, 0, [5]]);
  assert.equal(db.get('lots', 1).qty, 5); // 沒扣
  assert.equal(db.get('lots', 2).qty, 4);
});

test('learnKeys：對應待確認、身分記在好幾個商品上的不學（錯的對應不會擴散到別的身分）；確認後照常學', async () => {
  const catalog = await import('../js/catalog.js');
  db._reset({ catalog: P });
  const wrong = line({ option_id: '10', product: 'Zestor 洗碗機清潔劑 新包裝', variant: '原味' });
  const shared = line({ option_id: '30', product: 'Arm & Hammer 小蘇打 新' });
  assert.equal(catalog.learnKeys([wrong, shared]), false);
  catalog.confirmMatch(['opt:10']);
  assert.deepEqual([...catalog.matchOk()], ['opt:10']);
  assert.equal(catalog.learnKeys([wrong]), true);
  assert.ok(db.get('catalog', 1).shopee.includes('Zestor 洗碗機清潔劑 新包裝｜原味'));
});
