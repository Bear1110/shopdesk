// js/match.js：猜蝦皮商品對到哪個自己的商品。資料全部是假的（照蝦皮標題常見的寫法）。
import test from 'node:test';
import assert from 'node:assert/strict';
import { tokens, guess, score } from '../js/match.js';

const P = [
  { id: 1, brand: 'Fairy', name: '洗碗精', spec: '檸檬320ml', shopee: '' },
  { id: 2, brand: 'Fairy', name: '洗碗精', spec: '蘋果320ml', shopee: '' },
  { id: 3, brand: 'Fairy', name: '洗碗精 白金級Platinum', spec: '原味820ml', shopee: '' },
  { id: 4, brand: 'Finish', name: '洗碗機 清潔劑 250 ml (檸檬)', spec: '', shopee: '' },
  { id: 5, brand: 'Kiln', name: 'hydrating light Mois 保濕乳', spec: '', shopee: '' },
  { id: 6, brand: 'Kiln', name: 'Replenishing rich Moisturiser 保濕乳', spec: '', shopee: '' },
];
const top = (item, opts) => guess(item, P, opts).map((x) => x.product.id);

test('拆字：全形、大小寫、容量寫法統一；中文兩字一組', () => {
  const t = tokens('Ｆａｉｒｙ洗碗精 320 ML');
  assert.ok(t.sizes.has('320ml'));
  assert.ok(t.words.has('fairy') && t.words.has('洗碗') && t.words.has('碗精'));
});

test('猜：品牌、容量、規格字都對的排第一；容量不一樣的扣很多；都不像就不猜', () => {
  assert.equal(top({ product: '英國版 皇室御用 Fairy洗碗精 320 ml', variant: '蘋果 320ml' })[0], 2);
  assert.equal(top({ product: 'Fairy洗碗精 白金級Platinum 原味/萊姆820ml', variant: '白金款-原味' })[0], 3);
  assert.equal(top({ product: '【英國進口】Finish 洗碗專用 洗碗機 清潔劑 250ml', variant: '檸檬' })[0], 4);
  assert.equal(top({ product: '英國進口 Kiln Hydrating Light Moisturiser 保濕乳', variant: '' })[0], 5); // 英文字算兩倍、Mois 是縮寫
  assert.ok(score({ product: 'Fairy洗碗精 820ml', variant: '' }, P[0]) < score({ product: 'Fairy洗碗精 320ml', variant: '' }, P[0])); // 容量不一樣
  assert.deepEqual(top({ product: '手作木湯匙', variant: '大' }), []);
});

test('同一個蝦皮商品的別的規格已經對到：同品牌同名稱的優先', () => {
  const products = P.map((p) => (p.id === 1 ? { ...p, shopee: 'opt:11' } : p));
  const lines = [{ product_id: '900', option_id: '11', product: 'Fairy 320', variant: '檸檬' }];
  const item = { product: 'Fairy 320', variant: '', product_id: '900' }; // 標題很少字：靠同一個蝦皮商品
  const g = guess(item, products, { lines });
  assert.ok([1, 2].includes(g[0].product.id));
});
