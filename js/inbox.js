// 訂單清單：試算表「訂單紀錄」分頁的最後一段（js/cloud/sheets.js 的 readTail），在這台電腦存一份（db 的 inbox 表，不同步）。
// 存之前壓縮、跟上次存的接起來（js/order-log.js）：同一筆訂單重複撈到的列只留算畫面要的，看得到的天數不會隨單量縮短。
//
// 分頁是 AI agent 每次撈完接在最下面、從來不清的；網站同步時讀最後一段（js/cloud/sync.js 呼叫 afterRead），
// 自己算出每個賣場最新一次撈到的訂單（js/sheet.js 的 parseSheet）。
// 使用者貼上的清單：先存在這台電腦（pending），畫面馬上看得到；下次同步時照分頁的標題順序接在最下面，跟 AI agent 寫的一樣。
// 貼上的就當作那個賣場最新的一次撈取（撈取時間＝貼上的時間）。

import * as db from './db.js';
import { FIELDS, toStandardRows, alignRows } from './sheet.js';
import { twTime } from './time.js';
import { aliasSettings } from './history.js';
import { mergeTail } from './order-log.js';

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
    cache = { json: r.json, box, current: null };
  }
  return cache.box;
}

const COL = Object.fromEntries(FIELDS.map((f, i) => [f.key, i])); // 欄位 → 在標準列（HEADER_ROW 順序）的位置
/** 標準列：只留 FIELDS 的欄，填上撈取時間（沒寫的話）、賣場（有給的話） */
function stamp(r, at, shop = '') {
  const row = r.slice(0, FIELDS.length);
  row[COL.fetched_at] ||= at;
  if (shop) row[COL.shop] = shop;
  return row;
}

/**
 * 舊版（「蝦皮待出貨」分頁整份換掉的做法）貼上、還沒寫上去的清單：換成要接在訂單紀錄下面的列（撈取時間＝當時貼上的時間）。
 * 舊版貼上的已經是標準欄位（HEADER_ROW 的前面幾欄），順序一樣
 */
const fromOldPaste = (box) => ({ pending: box.values.slice(1).map((r) => stamp(r, twTime(new Date(box.readAt ?? Date.now())))) });

function write(box) {
  const json = JSON.stringify(box);
  db.upsert('inbox', { id: ID, json });
  cache = { json, box, current: null };
}

/**
 * 目前的清單：{ values: 二維陣列（分頁讀到的＋還沒寫上去的貼上清單）, pending: 還沒寫上去的列數, readAt: ISO 時間 }，沒有就 null
 */
export function current() {
  const box = read();
  if (!box?.values && !box?.pending?.length) return null;
  if (cache.current?.box !== box) { // 同一份存的資料只合一次：畫面每次重畫都會讀，model() 也靠這個物件不變來省掉重算
    let out = { ...box, pending: 0 };
    if (box.pending?.length) {
      const { header, rows } = alignRows(box.pending, box.values?.[0], aliasSettings());
      out = { ...box, values: [header, ...(box.values ?? []).slice(1), ...rows], pending: box.pending.length };
    }
    cache.current = { box, out };
  }
  return cache.current.out;
}

/**
 * 使用者貼上的清單（第一列是標題）：換成標準欄位，撈取時間填貼上的時間、賣場填 shop（有給的話），
 * 先存這台電腦，等同步接到「訂單紀錄」最下面。回傳貼了幾列
 */
export function paste(values, shop = '', now = new Date()) {
  const box = read() ?? {};
  const at = twTime(now);
  const rows = toStandardRows(values, aliasSettings()).slice(1).map((r) => stamp([...r.slice(0, COL.fetched_at), '', ...r.slice(COL.fetched_at + 1)], at, shop)); // 貼上的撈取時間一律是現在
  write({ ...box, pending: [...(box.pending ?? []), ...rows] });
  return rows.length;
}

/**
 * 同步讀到分頁最後一段之後呼叫（sheetValues：第一列標題＋最後幾列；null 表示分頁不見了）。
 * 讀到的跟上次存的接起來、壓縮（order-log.mergeTail）；有貼上的清單 → 照分頁的標題排好，append(rows) 接在最下面（標題要加欄位的話先 writeHeader(header)）。
 * 回傳 { values: 存的訂單紀錄（壓縮過，含剛寫上去的）, changed: 畫面要重畫 }。壓縮過的算出來的清單、訂單跟整份一樣（test/order-log.test.mjs）
 */
export async function afterRead(sheetValues, append, writeHeader, { today = db.today() } = {}) {
  const box = read() ?? {};
  const extra = aliasSettings();
  const merged = mergeTail(box, sheetValues ?? [], { extra, today });
  let values = merged.values;
  const pending = box.pending ?? [];
  let sent = 0;
  if (pending.length) {
    const { header, rows } = alignRows(pending, values[0], extra);
    if (header.length > (values[0]?.length ?? 0)) await writeHeader(header);
    await append(rows);
    values = [header, ...values.slice(1), ...rows];
    sent = rows.length; // 下次讀回來會在分頁裡：接之前先拿掉這幾列（order-log.mergeTail）
  }
  const viewHash = hash(JSON.stringify(values));
  const seamHash = hash(JSON.stringify(merged.seam));
  const changed = pending.length > 0 || viewHash !== box.hash;
  if (changed || seamHash !== box.seamHash) { // 都沒變就不重寫（上百萬字，每次同步都寫太浪費）
    write({ values, seam: merged.seam, cols: merged.cols, sent, hash: viewHash, seamHash, readAt: changed ? new Date().toISOString() : box.readAt, pending: [] });
  }
  return { values, changed };
}
