// 待出貨清單的原始資料（試算表「待出貨」分頁的內容，或使用者貼上的），存在這台電腦（db 的 inbox 表，不同步）。
//
// 這個分頁是 Muse 寫的，網站只讀不寫（同步時順便讀，見 js/cloud/sync.js）。
// 貼上的清單會一直用到試算表那個分頁的內容有變為止：沒登入、或 Muse 那天沒跑時可以先貼上頂著。

import * as db from './db.js';

const ID = 1;

/** 字串的簡單雜湊（只用來判斷分頁內容有沒有變） */
function hash(s) {
  let h = 5381;
  for (let i = 0; i < s.length; i++) h = ((h << 5) + h + s.charCodeAt(i)) | 0;
  return String(h >>> 0);
}

function read() {
  const r = db.get('inbox', ID);
  if (!r) return null;
  try { return JSON.parse(r.json); } catch { return null; }
}

function write(box) {
  db.upsert('inbox', { id: ID, json: JSON.stringify(box) });
}

/** 目前的清單：{ values: 二維陣列, source: 'sheet' | 'paste', readAt: ISO 時間 }，沒有就 null */
export function current() {
  const box = read();
  return box?.values ? box : null;
}

/**
 * 同步讀到的分頁內容。分頁內容跟上次讀到的一樣就不動（貼上的清單繼續用）；變了就換成分頁的。
 * 回傳 true 表示畫面要重畫。values 是 null 表示分頁不見了，當成空的。
 */
export function receive(values) {
  const v = values ?? [];
  const h = hash(JSON.stringify(v));
  const box = read();
  if (box?.sheetHash === h) {
    if (box.source === 'sheet') write({ ...box, readAt: new Date().toISOString() });
    return false;
  }
  write({ values: v, source: 'sheet', sheetHash: h, readAt: new Date().toISOString() });
  return true;
}

/** 使用者貼上的清單（第一列是標題） */
export function paste(values) {
  const box = read();
  write({ values, source: 'paste', sheetHash: box?.sheetHash ?? null, readAt: new Date().toISOString() });
}
