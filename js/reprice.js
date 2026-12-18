// 調價申請（price_requests、price_request_items 表）：申請、執行的人逐項打勾、完成時把有調的改進商品價格（走 catalog.savePrices，記價格紀錄）。
// 誰申請、誰完成都記帳號。規則（單號、整理項目、給 AI agent 的指令）在 js/reprice-rules.js。

import * as db from './db.js';
import * as catalog from './catalog.js';
import * as auth from './cloud/auth.js';
import { localTime, twTime } from './time.js';
import { requestNo, draftItems, priceNote } from './reprice-rules.js';

const me = () => auth.getEmail() ?? '';

/** 這張申請的項目（照申請時的順序） */
export const itemsOf = (requestId) => db.where('price_request_items', (i) => i.request_id === requestId).sort((a, b) => a.id - b.id);

/** 全部申請的項目，照申請分好：申請 id → [項目]（畫面一次拿，不用每張掃一次） */
export function itemsByRequest() {
  const out = new Map();
  for (const it of db.all('price_request_items').sort((a, b) => a.id - b.id)) {
    if (!out.has(it.request_id)) out.set(it.request_id, []);
    out.get(it.request_id).push(it);
  }
  return out;
}

/** 全部申請，新的在前面 */
export const requests = () => db.all('price_requests').sort((a, b) => b.at.localeCompare(a.at));

export const openCount = () => db.where('price_requests', (r) => r.status === 'open').length;

/** 送出申請（drafts 見 reprice-rules.draftItems）。回傳申請那一列 */
export function create(drafts, note = '') {
  const items = draftItems(drafts);
  const utc = db.nowSQL();
  const at = localTime(utc);
  const req = db.insert('price_requests', { no: requestNo(at, utc.slice(17, 19), new Set(db.all('price_requests').map((r) => r.no))), note: note.trim(), status: 'open', by: me(), at });
  for (const it of items) db.insert('price_request_items', { ...it, request_id: req.id, result: '' });
  return req;
}

/** 還沒處理的申請（別台裝置已經完成或取消的丟錯：畫面可能還沒更新） */
function openRequest(requestId) {
  const req = db.get('price_requests', requestId);
  if (!req || req.status !== 'open') throw new Error('這張申請已經處理過了（可能在別台裝置）');
  return req;
}

/** 執行的人打勾：有調了（done）／取消勾（''） */
export function setResult(itemId, done) {
  const it = db.get('price_request_items', itemId);
  if (!it) return;
  openRequest(it.request_id);
  db.update('price_request_items', itemId, { result: done ? 'done' : '' });
}

/**
 * 完成：有勾的改商品價格（備註「調價申請 <單號>：原因」），沒勾的記成沒調（skip）。
 * 有勾、但商品已經被刪掉的照樣記「有調」（蝦皮上真的改了），只是沒有價格可以改。
 * 回傳 { applied: 改了幾項, skipped: 沒調幾項, gone: 有調但商品刪掉了幾項 }
 */
export function complete(requestId) {
  const req = openRequest(requestId);
  let applied = 0;
  let skipped = 0;
  let gone = 0;
  for (const it of itemsOf(requestId)) {
    if (it.result !== 'done') {
      db.update('price_request_items', it.id, { result: 'skip' });
      skipped++;
    } else if (db.get('catalog', it.product_id)) {
      catalog.savePrices(it.product_id, { [it.field]: it.target }, priceNote(req.no, it.reason));
      applied++;
    } else gone++;
  }
  db.update('price_requests', requestId, { status: 'done', done_by: me(), done_at: twTime() });
  return { applied, skipped, gone };
}

/** 取消的申請拿回來（取消後的「復原」） */
export function reopen(requestId) {
  if (db.get('price_requests', requestId)?.status !== 'cancelled') return;
  db.update('price_requests', requestId, { status: 'open', done_by: '', done_at: '' });
}

/** 取消申請（不改任何價格），記誰取消的 */
export function cancel(requestId) {
  openRequest(requestId);
  db.update('price_requests', requestId, { status: 'cancelled', done_by: me(), done_at: twTime() });
}
