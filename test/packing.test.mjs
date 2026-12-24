// js/packing.js：包好扣庫存、取消包好加回去，不能因為連點或兩台裝置重複扣、重複加。資料全部是假的。
import test from 'node:test';
import assert from 'node:assert/strict';
import * as db from '../js/db.js';
import * as stock from '../js/stock.js';
import * as packing from '../js/packing.js';
import { packMark } from '../js/keys.js';

const line = (o) => ({ order_no: 'A1', product: '洗碗精', variant: '檸檬', option_id: '111', qty: 2, ...o });

function setup() {
  db._reset({});
  const p = db.insert('catalog', { name: '洗碗精', spec: '檸檬', shopee: 'opt:111' });
  stock.addLot(p, { location: '家裡', qty: 10 });
  const products = { 'opt:111': { productId: p.id, label: '洗碗精' } };
  return { p, products };
}
const qty = (p) => db.where('lots', (l) => l.product_id === p.id).reduce((n, l) => n + l.qty, 0);
const marks = () => new Set(db.all('marks').map((m) => m.key));

test('包好扣庫存；同一筆再包一次（連點、別台裝置剛包好）不會再扣', () => {
  const { p, products } = setup();
  const lines = [line()];
  const r1 = packing.pack('A1', { lines, products, marks: marks() });
  assert.equal(qty(p), 8);
  assert.equal(r1.already, undefined);
  const r2 = packing.pack('A1', { lines, products, marks: new Set() }); // 畫面拿到的是舊的勾選：還是要擋
  assert.equal(r2.already, true);
  assert.equal(qty(p), 8);
  assert.equal(db.all('marks').filter((m) => m.key === packMark('A1')).length, 1);
});

test('取消包好加回去；再取消一次不會多加', () => {
  const { p, products } = setup();
  packing.pack('A1', { lines: [line()], products, marks: marks() });
  assert.equal(packing.unpack('A1'), 2);
  assert.equal(qty(p), 10);
  assert.equal(packing.unpack('A1'), 0);
  assert.equal(qty(p), 10);
});
