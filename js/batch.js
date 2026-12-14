// 揀貨批次：按「開始揀貨」那一刻還要揀的訂單就是這一批，之後新進來的放下一批（見 CLAUDE.md）。
//
// 存法（都跟著同步，換台裝置也接得下去）：
// - 這批有哪些訂單：marks 裡的 batch:<訂單編號>，跟打勾一樣一筆一列：兩台裝置同時按開始，訂單會合在一起、不會互相蓋掉
// - 批號、開始時間：settings batch.current（JSON）
// - 結束了、還沒寫進「揀貨紀錄」分頁的那一列：settings batch.closed.<批號>。同步時寫上去，成功了才刪（跟包貨紀錄一樣）
// 計算規則在 js/orders.js（有測試），這裡只管存取。

import * as db from './db.js';
import { PICK_LOG_TAB } from './config.js';
import { batchMark, parseMark, nextBatchNo, ordersToPick, batchSplit, batchStats, batchLogRow, localTime, dueBy } from './orders.js';

const META = 'batch.current';
const CLOSED = 'batch.closed.';

const parse = (s) => { try { return s ? JSON.parse(s) : null; } catch { return null; } };

/** 進行中的批次：{ no, started_at, orders: Set(訂單編號) }，沒有就 null。marks：model 的 Set */
export function current(marks) {
  const meta = parse(db.getSetting(META));
  if (!meta) return null;
  const orders = new Set();
  for (const k of marks) if (k.startsWith('batch:')) orders.add(parseMark(k).order);
  return { ...meta, orders };
}

/** 開始揀貨：這一刻還要揀的訂單（due：只要到期的）。回傳 { no, count }，沒東西可揀回傳 null */
export function start(lines, marks, { due = false, today }) {
  const orders = ordersToPick(due ? lines.filter((l) => dueBy(l, today)) : lines, marks);
  if (!orders.size) return null;
  const { no, seq } = nextBatchNo(db.getSetting('batch.seq'), today);
  db.setSetting('batch.seq', seq);
  db.setSetting(META, JSON.stringify({ no, started_at: localTime(db.nowSQL()) }));
  for (const o of orders) if (!marks.has(batchMark(o))) db.insert('marks', { key: batchMark(o), at: db.nowSQL() });
  return { no, count: orders.size };
}

/** 結束這批：記下揀貨紀錄那一列（等同步寫上去），清掉批次。沒揀完的訂單沒有 batch: 標記，自然進下一批 */
export function end(b, lines, marks) {
  db.setSetting(CLOSED + b.no, JSON.stringify(batchLogRow(b, batchStats(b.orders, lines, marks), localTime(db.nowSQL()))));
  db.removeWhere('settings', (r) => r.key === META);
  db.removeWhere('marks', (r) => r.key.startsWith('batch:'));
}

let seenNext = null; // 上次同步時「下一批」有哪些訂單：比出新進來的

/**
 * 同步時（讀完待出貨之後）呼叫：結束了的批次寫進揀貨紀錄；揀貨中的話，算出這次新進來幾筆訂單。
 * append(tab, rows)：接在分頁最下面。回傳 { changed: 本機資料有變, arrived: 新進來的訂單數 }
 */
export async function afterRead(lines, append) {
  let changed = false;
  for (const r of db.all('settings').filter((x) => x.key.startsWith(CLOSED))) {
    const row = parse(r.value);
    if (row) await append(PICK_LOG_TAB, [row]); // 失敗會丟錯：這列留著下次再試
    db.removeWhere('settings', (x) => x.key === r.key);
    changed = true;
  }
  const marks = new Set(db.all('marks').map((m) => m.key));
  const b = current(marks);
  let arrived = 0;
  if (b) {
    const next = new Set(batchSplit(lines, marks, b.orders).next.map((l) => l.order_no));
    if (seenNext) for (const o of next) if (!seenNext.has(o)) arrived++; // 開網頁後第一次只記下來
    seenNext = next;
  } else {
    seenNext = null;
  }
  return { changed, arrived };
}
