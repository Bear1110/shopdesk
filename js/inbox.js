// 訂單清單：試算表「訂單紀錄」分頁的最後一段（js/cloud/sheets.js 的 readTail），在這台電腦存一份（db 的 inbox 表，不同步）。
//
// 分頁是 AI agent 每次撈完接在最下面、從來不清的；網站同步時讀最後一段（js/cloud/sync.js 呼叫 afterRead），
// 自己算出每個賣場最新一次撈到的訂單（js/orders.js 的 parseSheet）。
// 使用者貼上的清單：先存在這台電腦（pending），畫面馬上看得到；下次同步時照分頁的標題順序接在最下面，跟 AI agent 寫的一樣。
// 貼上的就當作那個賣場最新的一次撈取（撈取時間＝貼上的時間）。

import * as db from './db.js';
import { HEADER_ROW, FIELDS, mapHeaders, toStandardRows } from './orders.js';
import { aliasSettings } from './history.js';

const ID = 1;

/** 字串的簡單雜湊（只用來判斷內容有沒有變） */
function hash(s) {
  let h = 5381;
  for (let i = 0; i < s.length; i++) h = ((h << 5) + h + s.charCodeAt(i)) | 0;
  return String(h >>> 0);
}

// 解開過的清單留著：存的文字沒變就不再 JSON.parse（畫面每次重畫、每次同步都會讀）。
// 用存的文字本身當對照，清除本機資料、匯入之類從別處改到 db 也不會拿到舊的
let cache = { json: null, box: null };

function read() {
  const r = db.get('inbox', ID);
  if (!r) return null;
  if (r.json !== cache.json) {
    let box = null;
    try { box = JSON.parse(r.json); } catch { /* 壞掉的就當沒有 */ }
    if (box?.source === 'paste' && box.values) box = fromOldPaste(box);
    cache = { json: r.json, box };
  }
  return cache.box;
}

/**
 * 舊版（「蝦皮待出貨」分頁整份換掉的做法）貼上、還沒寫上去的清單：換成要接在訂單紀錄下面的列（撈取時間＝當時貼上的時間）。
 * 舊版貼上的已經是標準欄位（HEADER_ROW 的前面幾欄），順序一樣
 */
function fromOldPaste(box) {
  const iFetched = FIELDS.findIndex((f) => f.key === 'fetched_at');
  const at = nowLocal(new Date(box.readAt ?? Date.now()));
  const pending = box.values.slice(1).map((r) => { const row = r.slice(0, FIELDS.length); row[iFetched] ||= at; return row; });
  return { pending };
}

function write(box) {
  const json = JSON.stringify(box);
  db.upsert('inbox', { id: ID, json });
  cache = { json, box };
}

/**
 * 貼上的列（照 HEADER_ROW 的順序）排到分頁的標題順序。分頁少了某個有資料的欄位，就加在標題最右邊。
 * 回傳 { header, rows }
 */
export function alignRows(pending, header) {
  const head = header?.length ? [...header] : [...HEADER_ROW];
  const { cols } = mapHeaders(head, aliasSettings());
  const at = {};
  FIELDS.forEach((f, i) => {
    if (f.key in cols) at[i] = cols[f.key];
    else if (pending.some((r) => String(r[i] ?? '') !== '')) { head.push(f.label); at[i] = head.length - 1; }
  });
  const rows = pending.map((r) => {
    const out = Array(head.length).fill('');
    for (const [i, c] of Object.entries(at)) out[c] = r[i] ?? '';
    return out;
  });
  return { header: head, rows };
}

/**
 * 目前的清單：{ values: 二維陣列（分頁讀到的＋還沒寫上去的貼上清單）, pending: 還沒寫上去的列數, readAt: ISO 時間 }，沒有就 null
 */
export function current() {
  const box = read();
  if (!box?.values && !box?.pending?.length) return null;
  if (!box.pending?.length) return { ...box, pending: 0 };
  const { header, rows } = alignRows(box.pending, box.values?.[0]);
  return { ...box, values: [header, ...(box.values ?? []).slice(1), ...rows], pending: box.pending.length };
}

/** 現在的當地時間 'YYYY-MM-DD HH:MM'（撈取時間的格式） */
function nowLocal(d = new Date()) {
  const p = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`;
}

/**
 * 使用者貼上的清單（第一列是標題）：換成標準欄位，撈取時間填貼上的時間、賣場填 shop（有給的話），
 * 先存這台電腦，等同步接到「訂單紀錄」最下面。回傳貼了幾列
 */
export function paste(values, shop = '', now = new Date()) {
  const box = read() ?? {};
  const at = nowLocal(now);
  const iFetched = FIELDS.findIndex((f) => f.key === 'fetched_at');
  const iShop = FIELDS.findIndex((f) => f.key === 'shop');
  const rows = toStandardRows(values, aliasSettings()).slice(1).map((r) => {
    const row = r.slice(0, FIELDS.length);
    row[iFetched] = at;
    if (shop) row[iShop] = shop;
    return row;
  });
  write({ ...box, pending: [...(box.pending ?? []), ...rows] });
  return rows.length;
}

/**
 * 同步讀到分頁最後一段之後呼叫（sheetValues：第一列標題＋最後幾列；null 表示分頁不見了）。
 * 有貼上的清單 → 照分頁的標題排好，append(rows) 接在最下面（標題要加欄位的話先 writeHeader(header)）。
 * 回傳 { values: 分頁現在的內容（含剛寫上去的）, changed: 畫面要重畫 }
 */
export async function afterRead(sheetValues, append, writeHeader) {
  let values = sheetValues ?? [];
  const box = read() ?? {};
  const pending = box.pending ?? [];
  if (pending.length) {
    const { header, rows } = alignRows(pending, values[0]);
    if (header.length > (values[0]?.length ?? 0)) await writeHeader(header);
    await append(rows);
    values = [header, ...values.slice(1), ...rows];
  }
  const h = hash(JSON.stringify(values));
  const changed = pending.length > 0 || h !== box.hash;
  if (changed) write({ values, hash: h, readAt: new Date().toISOString(), pending: [] }); // 沒變就不重寫（一千多列，每次同步都寫太浪費）
  return { values, changed };
}
