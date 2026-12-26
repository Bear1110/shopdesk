// 揀貨批次：按「開始揀貨」那一刻還要揀的訂單就是這一批，之後新進來的放下一批（見 CLAUDE.md）。
//
// 存法（都跟著同步，換台裝置也接得下去）：
// - 這批有哪些訂單：marks 裡的 batch:<訂單編號>，跟打勾一樣一筆一列：兩台裝置同時按開始，訂單會合在一起、不會互相蓋掉
// - 批號、開始時間：settings batch.current（JSON）
// - 結束時「揀貨紀錄」那一列排進 js/logs.js（會同步），同步時寫進試算表
// 計算規則在 js/orders.js、勾選鍵在 js/keys.js（有測試），這裡只管存取。

import * as db from './db.js';
import * as logs from './logs.js';
import { PICK_LOG_TAB } from './config.js';
import { batchMark, parseMark } from './keys.js';
import { nextBatchNo, ordersToPick, batchSplit, batchStats, batchLogRow } from './orders.js';
import { localTime } from './time.js';

const META = 'batch.current';
const ISSUES = 'batch.issues';

const parse = (s) => { try { return s ? JSON.parse(s) : null; } catch { return null; } };

/** 進行中的批次：{ no, started_at, orders: Set(訂單編號) }，沒有就 null。marks：model 的 Set */
export function current(marks) {
  const meta = parse(db.getSetting(META));
  if (!meta) return null;
  const orders = new Set();
  for (const k of marks) if (k.startsWith('batch:')) orders.add(parseMark(k).order);
  return { ...meta, orders };
}

/** 開始揀貨：這一刻還要揀的訂單（only：只要這幾筆，Set；揀貨單上選的）。回傳 { no, count }，沒東西可揀回傳 null */
export function start(lines, marks, { only = null, today }) {
  const orders = ordersToPick(only ? lines.filter((l) => only.has(l.order_no)) : lines, marks);
  if (!orders.size) return null;
  const { no, seq } = nextBatchNo(db.getSetting('batch.seq'), today);
  db.setSetting('batch.seq', seq);
  db.setSetting(META, JSON.stringify({ no, started_at: localTime(db.nowSQL()) }));
  addOrders(orders, marks);
  return { no, count: orders.size };
}

/** 揀貨中把新進來的訂單整筆加進這批（揀貨單「加進這批」）：跟開始時一樣記 batch: 標記。回傳加了幾筆 */
export function addOrders(orders, marks) {
  let n = 0;
  for (const o of orders) if (!marks.has(batchMark(o))) { db.insert('marks', { key: batchMark(o), at: db.nowSQL() }); n++; }
  return n;
}

/**
 * 揀貨的問題（這批才有意義）：settings batch.issues = { 揀貨單的列 key: { kind: 'missing'|'nostock'|'partial', got } }。
 * 找不到、架上沒貨、只拿到一部分（got 件）。不算揀好、不扣庫存，只是記著讓包貨、結束這批的人知道；結束、取消這批時清掉
 */
export const ISSUE_KINDS = { missing: '找不到', nostock: '架上沒貨', partial: '只拿到一部分' };
export const issues = () => parse(db.getSetting(ISSUES)) ?? {};
/** 問題寫成一句（揀貨單的標籤、結束這批的清單共用）：「只拿到 1／3」「找不到」 */
export const issueText = (issue, qty) => (issue.kind === 'partial' ? `只拿到 ${issue.got}／${qty ?? '?'}` : ISSUE_KINDS[issue.kind] ?? '有問題');
const clearBatch = () => db.removeWhere('settings', (r) => r.key === META || r.key === ISSUES);
export function setIssue(key, issue) {
  const all = issues();
  if (issue) all[key] = issue; else delete all[key];
  if (Object.keys(all).length) db.setSetting(ISSUES, JSON.stringify(all));
  else db.removeWhere('settings', (r) => r.key === ISSUES);
}

/** 結束這批：記下揀貨紀錄那一列（等同步寫上去），清掉批次。沒揀完的訂單沒有 batch: 標記，自然進下一批 */
export function end(b, lines, marks) {
  logs.queue(PICK_LOG_TAB, [batchLogRow(b, batchStats(b.orders, lines, marks), localTime(db.nowSQL()))]);
  clearBatch();
  db.removeWhere('marks', (r) => r.key.startsWith('batch:'));
}

/**
 * 取消這批（開錯、試按的）：不記揀貨紀錄、清掉批次，這批開始之後打的揀貨勾也拿掉（回到這批開始前的樣子）。
 * 這批開始前就揀好的（上一批沒揀完、結束時留著的勾）不動；已經包好的訂單不動（包好＝已經扣了庫存，要取消請在包貨／訂單頁取消包好）。
 * 批號不收回（跟紙本一樣跳號）。回傳拿掉幾個勾
 */
export function cancel(b, marks) {
  const keep = new Set([...marks].filter((k) => k.startsWith('pack:')).map((k) => parseMark(k).order));
  const mine = (r) => { // 這批開始後、這批還沒包好的訂單的揀貨勾（marks.at 是 UTC、started_at 是台灣時間）
    if (!r.key.startsWith('pick:')) return false;
    const { order } = parseMark(r.key);
    return b.orders.has(order) && !keep.has(order) && localTime(r.at) >= b.started_at;
  };
  clearBatch();
  db.removeWhere('marks', (r) => r.key.startsWith('batch:'));
  return db.removeWhere('marks', mine);
}

/** 這批是不是前幾天開始、到今天都還沒結束（遺留的批次要提醒）。started_at 是台灣時間 'YYYY-MM-DD HH:MM…' */
export const isStale = (b, today) => !!b && String(b.started_at).slice(0, 10) < today;

let seenNext = null; // 上次同步時「下一批」有哪些訂單：比出新進來的

/**
 * 同步讀完待出貨之後呼叫：揀貨中的話，算出這次新進來幾筆訂單（下一批）。開網頁後第一次只記下來
 */
export function arrivals(lines) {
  const marks = new Set(db.all('marks').map((m) => m.key));
  const b = current(marks);
  if (!b) { seenNext = null; return 0; }
  const next = new Set(batchSplit(lines, marks, b.orders).next.map((l) => l.order_no));
  let n = 0;
  if (seenNext) for (const o of next) if (!seenNext.has(o)) n++;
  seenNext = next;
  return n;
}
