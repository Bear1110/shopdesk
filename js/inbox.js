// 待出貨清單：試算表「待出貨」分頁的內容，在這台電腦存一份（db 的 inbox 表，不同步）。
//
// 分頁平常是 Muse 每天清掉重寫的；同步時讀（js/cloud/sync.js 呼叫 afterRead）。
// 使用者貼上的清單（source 'paste'）：先存在這台電腦，下次同步時整份寫進那個分頁，之後就跟 Muse 寫的一樣
// （其他裝置看得到、記商品集合、包貨紀錄）。但只在分頁從貼上之後都沒變過時才寫：
// 那之間 Muse 寫了新的，就以分頁為準，貼上的作廢（不蓋掉 Muse 的），afterRead 回報 dropped 讓畫面告訴使用者。

import * as db from './db.js';
import { hasData, toStandardRows } from './orders.js';
import { aliasSettings } from './history.js';

const ID = 1;

/** 字串的簡單雜湊（只用來判斷分頁內容有沒有變） */
function hash(s) {
  let h = 5381;
  for (let i = 0; i < s.length; i++) h = ((h << 5) + h + s.charCodeAt(i)) | 0;
  return String(h >>> 0);
}
/** 比內容用：試算表讀回來會去掉每列尾巴的空格子、最後的空列，寫上去前的版本也照這樣比 */
function trimmed(values) {
  const rows = (values ?? []).map((r) => { const a = [...(r ?? [])]; while (a.length && String(a.at(-1) ?? '') === '') a.pop(); return a; });
  while (rows.length && !rows.at(-1).length) rows.pop();
  return rows;
}
const hashOf = (values) => hash(JSON.stringify(trimmed(values)));

function read() {
  const r = db.get('inbox', ID);
  if (!r) return null;
  try { return JSON.parse(r.json); } catch { return null; }
}

function write(box) {
  db.upsert('inbox', { id: ID, json: JSON.stringify(box) });
}

/** 目前的清單：{ values: 二維陣列, source: 'sheet' | 'paste'（還沒寫進試算表）, readAt: ISO 時間 }，沒有就 null */
export function current() {
  const box = read();
  return box?.values ? box : null;
}

/**
 * 使用者貼上的清單（第一列是標題）：換成標準欄位（寫進分頁時不會換掉 Muse 照著寫的第一列），先存這台電腦，等同步寫上去。
 * sheetHash 記著貼上當時分頁的樣子，用來判斷那之後 Muse 有沒有寫新的。
 */
export function paste(values) {
  const box = read();
  write({ values: toStandardRows(values, aliasSettings()), source: 'paste', sheetHash: box?.sheetHash ?? null, readAt: new Date().toISOString() });
}

/**
 * 同步讀到分頁內容之後呼叫。有貼上的清單、而且分頁從貼上之後沒變過（或一直是空的）→ 先 replace(貼上的, 分頁現在的) 寫上去。
 * 回傳 { values: 分頁現在的內容, changed: 畫面要重畫, dropped: 貼上的被 Muse 的新內容取代了 }。sheetValues 是 null 表示分頁不見了。
 */
export async function afterRead(sheetValues, replace) {
  let values = sheetValues ?? [];
  const box = read();
  const pending = box?.source === 'paste';
  const untouched = pending && (box.sheetHash === hashOf(values) || (box.sheetHash == null && !values.slice(1).some(hasData)));
  if (untouched) { await replace(box.values, values); values = box.values; }
  const h = hashOf(values);
  if (box?.sheetHash === h) {
    if (box.source === 'sheet') write({ ...box, readAt: new Date().toISOString() });
    return { values, changed: false, dropped: false };
  }
  write({ values, source: 'sheet', sheetHash: h, readAt: new Date().toISOString() });
  return { values, changed: true, dropped: pending && !untouched };
}
