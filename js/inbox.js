// 待出貨清單：試算表「待出貨」分頁的內容，在這台電腦存一份（db 的 inbox 表，不同步）。
//
// 分頁平常是 Muse 每天清掉重寫的；同步時讀（js/cloud/sync.js）。
// 使用者貼上的清單：先存在這台電腦（push），下次同步時整份寫進那個分頁，之後就跟 Muse 寫的一樣
// （其他裝置看得到、記商品集合、包貨紀錄）。但只在分頁從貼上之後都沒變過時才寫：
// 那之間 Muse 寫了新的，就以分頁為準，貼上的作廢（不蓋掉 Muse 的）。

import * as db from './db.js';

const ID = 1;

/** 字串的簡單雜湊（只用來判斷分頁內容有沒有變） */
function hash(s) {
  let h = 5381;
  for (let i = 0; i < s.length; i++) h = ((h << 5) + h + s.charCodeAt(i)) | 0;
  return String(h >>> 0);
}
const hashOf = (values) => hash(JSON.stringify(values ?? []));
const hasRows = (values) => (values ?? []).slice(1).some((r) => r?.some((c) => String(c ?? '').trim()));

function read() {
  const r = db.get('inbox', ID);
  if (!r) return null;
  try { return JSON.parse(r.json); } catch { return null; }
}

function write(box) {
  db.upsert('inbox', { id: ID, json: JSON.stringify(box) });
}

/** 目前的清單：{ values: 二維陣列, source: 'sheet' | 'paste', push: 還沒寫進試算表, readAt: ISO 時間 }，沒有就 null */
export function current() {
  const box = read();
  return box?.values ? box : null;
}

/** 使用者貼上的清單（第一列是標題）：先存這台電腦，等同步寫進試算表 */
export function paste(values) {
  const box = read();
  write({ values, source: 'paste', push: true, sheetHash: box?.sheetHash ?? null, readAt: new Date().toISOString() });
}

/**
 * 同步讀到分頁內容之後：有貼上的清單、而且分頁從貼上之後沒變過（或一直是空的）→ 回傳要寫進分頁的內容；不然 null。
 * 寫完要呼叫 receive(那份內容)。
 */
export function toPush(sheetValues) {
  const box = read();
  if (!box?.push) return null;
  const untouched = box.sheetHash === hashOf(sheetValues) || (box.sheetHash == null && !hasRows(sheetValues));
  return untouched ? box.values : null;
}

/**
 * 同步讀到（或剛寫進去）的分頁內容。跟上次一樣就不動（還沒寫上去的貼上清單繼續用）；變了就換成分頁的。
 * 回傳 true 表示畫面要重畫。values 是 null 表示分頁不見了，當成空的。
 */
export function receive(values) {
  const v = values ?? [];
  const h = hashOf(v);
  const box = read();
  if (box?.sheetHash === h) {
    if (box.source === 'sheet') write({ ...box, readAt: new Date().toISOString() });
    return false;
  }
  write({ values: v, source: 'sheet', sheetHash: h, readAt: new Date().toISOString() });
  return true;
}
