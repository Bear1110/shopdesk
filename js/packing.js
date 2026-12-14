// 訂單的勾選（marks）從畫面寫的都走這裡：揀好了、包好了／取消包好（＋自動扣庫存，js/stock.js 的 ship，記「出貨」）、不在清單上的訂單確認寄出／取消。
// （揀貨批次的 batch: 在 js/batch.js、出貨後清掉勾選在 js/history.js）
// 扣了哪幾批記在 settings shipped.<訂單編號>（會同步，換台裝置取消也加得回去），取消包好時原樣加回去；
// 訂單出貨、離開清單後（js/history.js）一起清掉。還沒對到商品的蝦皮商品不扣，回報件數讓畫面提醒。

import * as db from './db.js';
import * as stock from './stock.js';
import { packMark, pickMark, lineKey, infoOf } from './orders.js';
import { lotPlace } from './inventory.js';

const shippedKey = (orderNo) => `shipped.${orderNo}`;

/**
 * 包好：lines 是清單的列（會挑出這筆訂單的；不在清單上的訂單給它最後一次撈到的列），products 蝦皮商品鍵 → 商品（js/model.js），marks 現在的勾選。
 * 回傳 { shipped: [{ product, n, places }], short: [{ product, n }], unmapped: 沒對到商品的件數 }
 */
export function pack(orderNo, { lines: all, products, marks }) {
  const lines = all.filter((l) => l.order_no === orderNo);
  const at = db.nowSQL();
  db.insert('marks', { key: packMark(orderNo), at });
  for (const l of lines) { // 包好了就是都揀好了
    const k = pickMark(lineKey(l));
    if (!marks.has(k)) db.insert('marks', { key: k, at });
  }
  const need = new Map(); // 商品 id → 件數
  let unmapped = 0;
  for (const l of lines) {
    const id = infoOf(l, products)?.productId;
    if (id) need.set(id, (need.get(id) ?? 0) + l.qty);
    else unmapped += l.qty;
  }
  const record = [];
  const shipped = [];
  const short = [];
  for (const [id, n] of need) {
    const product = db.get('catalog', id);
    if (!product) { unmapped += n; continue; }
    const r = stock.ship(product, n, { note: `訂單 ${orderNo}` });
    if (r.taken.length) {
      record.push({ id, taken: r.taken });
      shipped.push({ product, n: n - r.short, places: [...new Set(r.taken.map((t) => lotPlace(t.lot)))] });
    }
    if (r.short) short.push({ product, n: r.short });
  }
  if (record.length) db.setSetting(shippedKey(orderNo), JSON.stringify(record));
  return { shipped, short, unmapped };
}

/** 取消包好：拿掉包好的勾（揀貨的勾留著），扣掉的庫存原樣加回去。回傳加回去幾件 */
export function unpack(orderNo) {
  db.removeWhere('marks', (r) => r.key === packMark(orderNo));
  let record = [];
  try { record = JSON.parse(db.getSetting(shippedKey(orderNo)) || '[]'); } catch { /* 壞掉的當沒扣過 */ }
  let back = 0;
  for (const { id, taken } of record) {
    const product = db.get('catalog', id);
    if (!product) continue; // 商品刪掉了：沒地方加回去
    stock.unship(product, taken, { note: `訂單 ${orderNo} 取消包好` });
    back += taken.reduce((n, t) => n + t.n, 0);
  }
  forget(orderNo);
  return back;
}

/** 不用再記這筆訂單扣了什麼（出貨離開清單了） */
export const forget = (orderNo) => db.removeWhere('settings', (r) => r.key === shippedKey(orderNo));

/** 拿掉勾選 */
export const removeMarks = (keys) => { const drop = new Set(keys); db.removeWhere('marks', (r) => drop.has(r.key)); };

/** 加勾選（揀好了 pick:、取消了 void:、早就寄出 sent: 這類，js/orders.js）：已經有的不重複加。回傳復原用的函式（拿掉這次加的） */
export function addMarks(keys) {
  const have = new Set(db.all('marks').map((m) => m.key));
  const added = [...new Set(keys)].filter((k) => !have.has(k));
  const at = db.nowSQL();
  for (const key of added) db.insert('marks', { key, at });
  return () => removeMarks(added);
}
