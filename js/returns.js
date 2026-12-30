// 退回包裹：AI agent 檢查蝦皮的退貨／退回包裹後寫在試算表兩個分頁（網站只讀，不寫）：
//   「退回包裹清單」一筆包裹一列（agent 每次檢查更新）、「退回包裹檢查紀錄」每次檢查每個賣場一列（往下接）。
// 這裡把讀到的內容整理成畫面要的（純函式，測試在 test/returns.test.mjs）。分頁是 agent 建的，sheetId 不固定，用名稱找；欄位用標題找（順序變了也讀得到）。

import { shiftDay, normRun, shortAt } from './time.js';
import { normHeader, hasData } from './sheet.js';

export const RETURN_TABS = { list: '退回包裹清單', checks: '退回包裹檢查紀錄' };

export const LIST_COLS = {
  checkedAt: '最後檢查時間', shop: '賣場', account: '帳號', orderNo: '訂單編號', item: '商品名稱', qty: '數量', reason: '退回類型/原因', status: '目前狀態',
  atStore: '已到門市待取回', arrivedAt: '到達門市日期', store: '取件門市', address: '門市地址', code: '取件驗證碼', deadline: '最晚取件/處理期限',
  todo: '需要賣家做什麼', trackNo: '退貨物流編號', note: '備註',
};
export const CHECK_COLS = { at: '檢查時間', shop: '賣場', account: '帳號', atStore: '已到門市待取回筆數', action: '需要賣家處理筆數', returning: '退回途中筆數', note: '結果/備註' };

/** 二維陣列（第一列是標題）→ 物件陣列；全空的列跳過 */
function rowsOf(values, cols) {
  const [head = [], ...rows] = values ?? [];
  const heads = head.map(normHeader);
  const at = Object.fromEntries(Object.entries(cols).map(([k, title]) => [k, heads.indexOf(normHeader(title))]));
  return rows.filter(hasData)
    .map((r) => Object.fromEntries(Object.keys(cols).map((k) => [k, at[k] < 0 ? '' : String(r[at[k]] ?? '').trim()])));
}

/** 時間文字（2026/1/5 9:00:00、2026-12-30T11:00…）→ 可以比大小的 'YYYY-MM-DD HH:MM'；認不得原樣 */
export const sortable = (s) => normRun(s) || String(s ?? '').trim();
/** 畫面上短短的時間：'01/05 09:00' */
export const shortWhen = (s) => shortAt(sortable(s));

/**
 * 退回分頁的賣場名 → 訂單紀錄裡同一個賣場的名稱（names），對不到回傳原名。
 * agent 寫的是短名＋括號（「甲店（拍賣）」），訂單紀錄是蝦皮上的全名（「甲店 Select｜…」）：拿掉括號後，全名用它開頭的就是
 */
export function matchShop(name, names = []) {
  if (names.includes(name)) return name;
  const key = normHeader(String(name ?? '').replace(/[（(][^）)]*[）)]\s*$/, ''));
  return (key && names.find((n) => normHeader(n).startsWith(key))) || name;
}

/**
 * 訂單編號 → 蝦皮的訂單連結（訂單紀錄裡 agent 寫的；parseSheet 的 lines、past，全部賣場）。沒寫連結的、太舊讀不到的就沒有
 */
export function orderLinks({ lines = [], past = [] } = {}) {
  return new Map([...past.flatMap((p) => p.lines), ...lines].filter((l) => l.link).map((l) => [l.order_no, l.link]));
}

/** 分成四種：到門市待取回（要去拿）、要處理、留意（暫時不用做，但有期限）、不用處理 */
export const KINDS = { pickup: '到門市待取回', action: '要處理', watch: '留意', done: '不用處理' };
export function kindOf(r) {
  if (/^是/.test(r.atStore)) return 'pickup';
  if (!r.todo || /^(不需|無需|不用|無$|否$|-+$|N\/?A$|已處理|已完成|完成)/i.test(r.todo)) return 'done';
  if (/^暫/.test(r.todo) || /留意/.test(r.todo)) return 'watch';
  return 'action';
}

/** 期限欄裡的日期（後面常接說明，例如「2027-01-06（爭議期限）」）；沒有回傳 '' */
export const dueOf = (r) => normRun(r.deadline).slice(0, 10);

/** 期限快到了嗎：過了 'late'、兩天內 'soon'；不用處理的不算 */
export function urgencyOf(r, today) {
  const due = dueOf(r);
  if (!due || kindOf(r) === 'done') return '';
  if (due < today) return 'late';
  return due <= shiftDay(today, 2) ? 'soon' : '';
}

const ORDER = Object.keys(KINDS);
/** 同一個 key 只留時間最新的那列（一樣新留後面的），照 key 第一次出現的順序 */
function latestBy(rows, keyOf, timeOf) {
  const by = new Map();
  for (const r of rows) {
    const k = keyOf(r);
    if (!by.has(k) || sortable(timeOf(r)) >= sortable(timeOf(by.get(k)))) by.set(k, r);
  }
  return [...by.values()];
}
/**
 * 退回包裹清單 → [{ ...欄位, kind, due, urgency }]：同一筆（賣場＋訂單編號＋商品）只留最後檢查的那列，
 * 照種類（到門市待取回、要處理、留意、不用處理）、期限（早的先，沒寫的最後）、最後檢查時間（新的先）排
 */
export function returnsList(values, today) {
  return latestBy(rowsOf(values, LIST_COLS), (r) => `${r.shop}|${r.orderNo}|${r.item}`, (r) => r.checkedAt).map((r) => ({ ...r, kind: kindOf(r), due: dueOf(r), urgency: urgencyOf(r, today) }))
    .sort((a, b) => ORDER.indexOf(a.kind) - ORDER.indexOf(b.kind) || (a.due || '9').localeCompare(b.due || '9') || sortable(b.checkedAt).localeCompare(sortable(a.checkedAt)));
}

/** 每個賣場最後一次檢查（檢查紀錄分頁）：[{ at, shop, account, atStore, action, returning, note }]，照賣場出現的順序 */
export function lastChecks(values) {
  return latestBy(rowsOf(values, CHECK_COLS), (r) => r.shop || r.account, (r) => r.at);
}

/** 各種幾筆：{ pickup, action, watch, done, todo（到門市待取回＋要處理）, late（todo 裡面過了期限的） } */
export function countReturns(list) {
  const n = Object.fromEntries(ORDER.map((k) => [k, 0]));
  for (const r of list) n[r.kind]++;
  const todo = list.filter((r) => r.kind === 'pickup' || r.kind === 'action');
  return { ...n, todo: todo.length, late: todo.filter((r) => r.urgency === 'late').length };
}
