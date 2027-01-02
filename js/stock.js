// 改庫存的唯一入口：每個動作都要有原因，順便排一列「庫存異動」紀錄（js/logs.js，同步時寫進試算表）。
// 畫面不要直接 db.update('lots')，一律走這裡，紀錄才不會漏。規則（摘要、篩選）在 js/inventory.js。

import * as db from './db.js';
import * as logs from './logs.js';
import * as auth from './cloud/auth.js';
import { STOCK_LOG_TAB } from './config.js';
import { stockLogRow, stockByProduct, stockOf, goodLots } from './inventory.js';
import { localTime } from './time.js';
import { firstOf } from './lists.js';

const now = () => localTime(db.nowSQL());

function log(product, lot, delta, after, reason, note) {
  logs.queue(STOCK_LOG_TAB, [stockLogRow({ time: now(), product, lot, delta, after, reason, note, who: auth.getEmail() ?? '' })]);
}

const LOT_FIELDS = ['location', 'expiry', 'received', 'cost', 'condition', 'note'];
const LABELS = { location: '地點', expiry: '到期日', received: '進貨日', cost: '進價', condition: '狀況', note: '備註' };
const pickLot = (v) => Object.fromEntries(LOT_FIELDS.filter((k) => k in v).map((k) => [k, v[k] ?? '']));
// 狀況不能是空的：沒填就用清單的第一個（預設「正常」）。normal 可以先算好傳進來（整批匯入時）
const newLot = (v, normal = firstOf('condition')) => ({ ...pickLot(v), condition: v.condition || normal });
const qtyOf = (n) => {
  const q = Number(n);
  if (!Number.isFinite(q) || q < 0) throw new Error('數量要是 0 以上的數字');
  return q;
};

/** 一個商品的庫存摘要（js/inventory.js 的 stockByProduct，只算這個商品的批） */
export const productStock = (id, today = db.today()) => stockOf(stockByProduct(db.where('lots', (l) => l.product_id === id), today), id);

/** 把 n 件加到 target 這批（有的話），沒有就照 like 的樣子（location 可以換）新建一批。記一列 */
function addBack(product, target, like, n, reason, note) {
  if (target) {
    db.update('lots', target.id, { qty: target.qty + n });
    log(product, target, n, target.qty + n, reason, note);
  } else {
    const fresh = db.insert('lots', { ...pickLot(like), product_id: product.id, qty: n, moved_at: like.moved_at });
    log(product, fresh, n, n, reason, note);
  }
}

/** 進貨（或第一次建立一批）：新增一批 */
export function addLot(product, v, { reason = '進貨', note = '' } = {}) {
  const qty = qtyOf(v.qty);
  if (!qty) throw new Error('數量要大於 0');
  const lot = db.insert('lots', { ...newLot(v), product_id: product.id, qty, moved_at: db.nowSQL() });
  log(product, lot, qty, qty, reason, note || v.note || '');
  return lot;
}

/** 改數量（盤點、出貨、報廢…）：記下差多少、原因。變成 0 的批會刪掉 */
export function setQty(product, lot, newQty, { reason, note = '' }) {
  const qty = qtyOf(newQty);
  const delta = qty - lot.qty;
  if (!delta) return;
  if (!reason) throw new Error('請選原因');
  log(product, lot, delta, qty, reason, note);
  if (!qty) { db.remove('lots', lot.id); return; }
  db.update('lots', lot.id, { qty, ...(delta < 0 ? { moved_at: db.nowSQL() } : {}) });
}

/** 改這一批的資料（地點、到期日、狀況、進價、備註）：數量不變。換狀況或地點也記一列（變動 0） */
export function editLot(product, lot, v, { note = '' } = {}) {
  const patch = pickLot(v);
  if ('condition' in patch && !patch.condition) patch.condition = firstOf('condition');
  const changes = Object.entries(patch).filter(([k, val]) => String(lot[k] ?? '') !== String(val ?? ''))
    .map(([k, val]) => `${LABELS[k]}：${lot[k] || '（空）'} → ${val || '（空）'}`);
  if (!changes.length) return;
  db.update('lots', lot.id, patch);
  log(product, { ...lot, ...patch }, 0, lot.qty, '修改', [changes.join('；'), note].filter(Boolean).join('；'));
}
/**
 * 補地點（一次好幾個商品）：entries [{ product, location }]，把每個商品有庫存、沒寫地點的批填上 location（已經寫了的不動、空白的不填）。
 * 每批照 editLot 記一列「修改」。回傳填了幾批
 */
export function fillLocations(entries) {
  let n = 0;
  for (const { product, location } of entries) {
    const to = String(location ?? '').trim();
    if (!to) continue;
    for (const lot of db.where('lots', (l) => l.product_id === product.id && l.qty > 0 && !l.location)) {
      editLot(product, lot, { location: to }, { note: '補地點' });
      n++;
    }
  }
  return n;
}

/**
 * 把一批的一部分移到別的地點：從這批扣、加到目的地同樣到期日／狀況／進價的那一批（沒有就新開一批）。記兩列
 */
export function moveQty(product, lot, n, toLocation, { note = '' } = {}) {
  const qty = qtyOf(n);
  if (!qty || qty > lot.qty) throw new Error(`要移的數量要在 1 到 ${lot.qty} 之間`);
  const to = String(toLocation ?? '').trim();
  if (!to || to === lot.location) throw new Error('請填要移到哪個地點（跟現在不一樣的）');
  const same = (l) => l.product_id === lot.product_id && l.location === to && l.expiry === lot.expiry && l.condition === lot.condition && Number(l.cost) === Number(lot.cost);
  const target = db.all('lots').find(same);
  const msg = [`${lot.location || '（沒寫地點）'} → ${to}`, note].filter(Boolean).join('；');
  setQty(product, lot, lot.qty - qty, { reason: '移地點', note: msg });
  addBack(product, target, { ...lot, location: to }, qty, '移地點', msg);
}

/**
 * 整批匯入：items [{ product（已經存進 catalog 的列）, lots: [...], movedAt }]。每批記一列「匯入」，整批只排一次紀錄
 */
export function importLots(items, { reason = '匯入', note = '' } = {}) {
  const rows = [];
  const who = auth.getEmail() ?? '';
  const normal = firstOf('condition');
  for (const { product, lots, movedAt } of items) {
    for (const v of lots) {
      const qty = qtyOf(v.qty);
      if (!qty) continue;
      const lot = db.insert('lots', { ...newLot(v, normal), product_id: product.id, qty, moved_at: movedAt || db.nowSQL() });
      rows.push(stockLogRow({ time: now(), product, lot, delta: qty, after: qty, reason, note: [note, v.note].filter(Boolean).join('；'), who }));
    }
  }
  logs.queue(STOCK_LOG_TAB, rows);
  return rows.length;
}

/**
 * 出貨（包好了自動扣，js/packing.js）：從狀況正常（清單第一個）、還沒過期、最早到期的批開始扣 n 件，每批記一列「出貨」。
 * 不夠的不扣成負的，回報差幾件。回傳 { taken: [{ lot: 扣之前的那批, n }], short }：taken 給取消時原樣加回去
 */
export function ship(product, n, { note = '' } = {}) {
  const today = db.today();
  const lots = goodLots(productStock(product.id, today), firstOf('condition'), today);
  let left = qtyOf(n);
  const taken = [];
  for (const lot of lots) {
    if (!left) break;
    const k = Math.min(left, lot.qty);
    taken.push({ lot: { ...lot }, n: k });
    setQty(product, lot, lot.qty - k, { reason: '出貨', note });
    left -= k;
  }
  return { taken, short: left };
}

/** 取消出貨：ship 扣的原樣加回去（那批扣光被刪掉了就照原樣再建一批），每批記一列「取消出貨」 */
export function unship(product, taken, { note = '' } = {}) {
  for (const { lot, n } of taken) addBack(product, db.get('lots', lot.id), lot, n, '取消出貨', note);
}

/** 刪掉商品：連同它的批（有庫存的話每批記一列「刪除商品」） */
export function removeProduct(product, { note = '' } = {}) {
  for (const l of db.where('lots', (x) => x.product_id === product.id)) {
    if (l.qty) log(product, l, -l.qty, 0, '刪除商品', note);
    db.remove('lots', l.id);
  }
  db.removeWhere('photos', (x) => x.product_id === product.id);
  db.removeWhere('prices', (x) => x.product_id === product.id);
  db.remove('catalog', product.id);
}
