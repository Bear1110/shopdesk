// 存在這台電腦的訂單紀錄：壓縮＋一次一次接起來（純函式，測試在 test/order-log.test.mjs）。
//
// AI agent 每次撈都把還沒出貨的訂單整份再寫一遍，同一筆訂單同一個商品會重複幾十列。網站每次同步照樣讀分頁最後 TAIL_ROWS 列，
// 但存進瀏覽器之前只留算畫面要的列（compact），再跟上次存的接起來（mergeTail）：單量變大時，看得到的天數不會跟著 TAIL_ROWS 縮短。
//
// 留哪些列（其他的丟掉，parseSheet 算出來的揀貨單、訂單、待確認、統計跟沒壓縮一樣，測試逐項比對）：
//   - 每個賣場最新一次撈取的每一列（包括「撈過、沒有待出貨」只有撈取時間和賣場的那種列）
//   - 每筆訂單最後一次撈到的那次的每一列（past 用它）
//   - 每筆訂單、每個商品第一次撈到的那列（≈進單；也讓訂單的先後順序跟原本一樣）、狀態改變的那列（≈安排出貨）：
//     只留認得出是哪筆、哪個商品、什麼時候、什麼狀態的欄位（SLIM），其他欄位畫面用的是最後一次那列
//   - 每個賣場第一次出現的那列，只留撈取時間和賣場（賣場分頁的先後照這個）
//   - 沒寫撈取時間的列（自己手動加的，一律算清單上的）
// 只留 KEEP_DAYS 天內還撈得到的訂單（各賣場最新一次不受限制），全部加起來也不超過 MAX_CHARS 字（太多時從最舊的訂單丟）。
// 這些是「最後一次」「最新一次」算的：之後再接新的列，丟掉的列也不會再被用到，所以壓過的再接再壓，結果跟整份一次算一樣。

import { readLines, mapHeaders, sameRun } from './sheet.js';
import { lineKey } from './keys.js';
import { shiftDay } from './time.js';

/**
 * 只留這麼多天內還撈得到的訂單。要比 order-state.js 的 LIFE.voidDays 短（測試有擋）：
 * 按了「取消了」的勾選 voidDays 天後清掉，存得比它久的取消訂單會被算成寄出了、算進統計
 */
export const KEEP_DAYS = 45;
/** 存在瀏覽器的訂單紀錄最多幾個字（JSON）：跟以前原樣存 4000 列差不多（整個網站約 5MB，還要放照片、庫存） */
export const MAX_CHARS = 1_500_000;
/** 記住分頁最後幾列（原樣），下次讀到的最後一段從這裡接：找不到（中間漏讀、分頁被改過）就不接，只用新讀到的 */
export const SEAM_ROWS = 20;

const size = (rows) => JSON.stringify(rows).length;

/** 賣場第一次出現的列（不是要留的訂單）只留這兩欄 */
const SHOP_KEYS = ['fetched_at', 'shop'];
/** 只記「第一次、狀態改變」的列留的欄位：認得是哪筆訂單、哪個商品、什麼時候、什麼狀態就好（其他欄位畫面用的是最後一次那列） */
const SLIM = ['fetched_at', 'order_no', 'product', 'variant', 'qty', 'product_id', 'option_id', 'sku', 'option_sku', 'shop', 'status'];

/** 一列只留 keys 這些欄位（其他清成空白，結尾的空白拿掉） */
function slimRow(row, cols, keys) {
  const out = Array(row.length).fill('');
  for (const k of keys) if (cols[k] !== undefined) out[cols[k]] = row[cols[k]] ?? '';
  while (out.length && out.at(-1) === '') out.pop();
  return out;
}

/**
 * values（第一列標題＋列，照分頁的順序）→ 只留要的列，順序不變。認不得欄位（缺必要欄位）時原樣回傳。
 * today：'YYYY-MM-DD'（台灣）；extra：使用者加的標題寫法（跟 parseSheet 一樣）
 */
export function compact(values, { extra = {}, today = '', keepDays = KEEP_DAYS, maxChars = MAX_CHARS } = {}) {
  const [header = [], ...rest] = values ?? [];
  const { cols, missing, rows, parsed } = readLines(values, { extra, today });
  if (missing.length) return [header, ...rest];

  const shopLast = new Map(); // 賣場 → 最新一次撈取
  const orderLast = new Map(); // 訂單 → 最後一次撈到
  for (const l of parsed) {
    if (!l.run) continue;
    if (!(l.run <= (shopLast.get(l.shop) ?? ''))) shopLast.set(l.shop, l.run);
    if (l.order_no && !(l.run <= (orderLast.get(l.order_no) ?? ''))) orderLast.set(l.order_no, l.run);
  }

  // 每一列：FULL 整列留（畫面要用）、PART 只留 SLIM 的欄位（第一次、狀態改變）；shopFirst 賣場第一次出現的列（至少留撈取時間和賣場）
  const FULL = 2; const PART = 1;
  const how = new Array(parsed.length).fill(0);
  const shopFirst = new Array(parsed.length).fill(false);
  const live = new Set(); // 還在某個賣場最新一次裡的訂單：不丟（之後離開清單時要看得到它第一次撈到的那列）
  const seenOrder = new Set();
  const seenShop = new Set();
  const lastStatus = new Map(); // 商品（lineKey）→ 上一列的狀態
  const mark = (i, level) => { if (level > how[i]) how[i] = level; };
  parsed.forEach((l, i) => {
    if (!l.run || sameRun(shopLast.get(l.shop), l.run)) { mark(i, FULL); if (l.order_no) live.add(l.order_no); }
    if (l.run && !seenShop.has(l.shop)) { seenShop.add(l.shop); shopFirst[i] = true; } // 賣場分頁的先後照第一次出現
    if (!l.order_no || !l.run) return;
    if (sameRun(orderLast.get(l.order_no), l.run)) mark(i, FULL);
    if (!seenOrder.has(l.order_no)) { seenOrder.add(l.order_no); mark(i, PART); } // 訂單的先後照第一次出現
    if (!l.product) return;
    const lk = lineKey(l);
    if (lastStatus.get(lk) !== l.status) mark(i, PART); // 第一次（還沒有）或狀態變了
    lastStatus.set(lk, l.status);
  });

  // 整筆訂單一起丟（只丟一部分，它的第一次、最後一次就對不上了）：超過 keepDays 沒撈到的，再來太大時從最舊的丟。
  // 賣場第一次出現的那列不丟，只拿掉訂單的欄位
  const drop = new Set();
  const cutoff = shiftDay(today, -keepDays);
  const byAge = [...orderLast].filter(([order]) => !live.has(order)).sort((a, b) => a[1].localeCompare(b[1]));
  for (const [order, last] of byAge) if (today && last.slice(0, 10) < cutoff) drop.add(order);
  const out = (r, i) => {
    if (drop.has(parsed[i].order_no)) return shopFirst[i] ? slimRow(r, cols, SHOP_KEYS) : null;
    if (how[i] === FULL) return r;
    if (how[i] === PART) return slimRow(r, cols, SLIM);
    return shopFirst[i] ? slimRow(r, cols, SHOP_KEYS) : null;
  };
  const kept = () => rows.map(out).filter(Boolean);
  let total = size(kept());
  if (total > maxChars) {
    const chars = new Map(); // 訂單 → 丟掉可以省幾個字
    rows.forEach((r, i) => { const x = out(r, i); if (x && !shopFirst[i]) chars.set(parsed[i].order_no, (chars.get(parsed[i].order_no) ?? 0) + size(x) + 1); });
    for (const [order] of byAge) {
      if (total <= maxChars) break;
      if (drop.has(order)) continue;
      drop.add(order);
      total -= chars.get(order) ?? 0;
    }
  }
  return [header, ...kept()];
}

/** 欄位對應的指紋：壓縮時認的欄位（訂單編號在第幾欄…）跟現在不一樣，存的就不能接 */
export const colsKey = (header, extra = {}) => JSON.stringify(mapHeaders(header ?? [], extra).cols);

/**
 * seam（上次讀到的最後幾列）在 tail（這次讀到的列，不含標題）裡接到哪：回傳 seam 最後一列在 tail 的位置，接不上回傳 -1。
 * 分頁只會往下接，所以 tail 裡 seam 之後的就是新的列。tail 開頭也可能落在 seam 中間（兩次同步之間多了快 TAIL_ROWS 列）
 */
export function findSeam(tail, seam) {
  if (!seam?.length) return -1;
  const want = seam.map((r) => JSON.stringify(r));
  const got = tail.map((r) => JSON.stringify(r));
  for (let p = got.length - 1; p >= 0; p--) {
    let ok = true;
    for (let k = 0; k < want.length && k <= p; k++) if (got[p - k] !== want[want.length - 1 - k]) { ok = false; break; }
    if (ok) return p;
  }
  return -1;
}

/**
 * 上次存的（box：{ values, seam, sent, cols }，沒有就 null）＋這次讀到的分頁最後一段（tail：標題＋列）→ 要存的。
 * 回傳 { values: 壓縮過的（標題用這次讀到的）, seam, cols, joined: 有沒有接上舊的（false：只用這次讀到的） }。
 * 舊版存的（原樣的最後一段，沒有 seam）：最後幾列就是當時分頁的最後幾列，一樣接得上。
 * box.sent：values 最後幾列是貼上、剛寫上去的（分頁讀回來會再出現一次），接之前先拿掉
 */
export function mergeTail(box, tail, { extra = {}, today = '', keepDays = KEEP_DAYS, maxChars = MAX_CHARS } = {}) {
  const [header = [], ...rows] = tail ?? [];
  const cols = colsKey(header, extra);
  const old = box?.values ? box.values.slice(1, box.values.length - (box.sent ?? 0)) : null;
  const seam = box?.seam ?? old?.slice(-SEAM_ROWS);
  const at = old && (box.cols ?? cols) === cols ? findSeam(rows, seam) : -1;
  const joined = at >= 0;
  const values = compact([header, ...(joined ? [...old, ...rows.slice(at + 1)] : rows)], { extra, today, keepDays, maxChars });
  return { values, seam: rows.slice(-SEAM_ROWS), cols, joined };
}
