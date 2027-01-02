// 訂單的狀態（純函式，測試在 test/order-state.test.mjs）：清單上的、不在清單上之後算什麼、什麼時候把勾選清掉。
// 狀態不存起來，每次從「訂單紀錄」＋勾選（marks）算；時間門檻全部在這個檔案的 LIFE。
//
// 一筆訂單不在最新一次撈取裡之後（「不見」從最後一次撈到算）：
//   按了「取消了」（void:）                          → cancelled
//   包好了（pack:）、按了「寄出了」（sent:）            → shipped
//   都沒有：不見 ≤ LIFE.goneHours                     → gone（要確認，可能是 AI agent 漏撈）
//           不見 > LIFE.goneHours                     → shipped（當作寄出了）
// 勾選的清理（shippedOrders，同步時 history.afterRead 跑）：不見而且最後一次打勾都超過 LIFE.forgetDays 天（取消了的 LIFE.voidDays 天）
//   → 包好的寫進「包貨紀錄」、這筆訂單的勾選全部刪掉。marks 每次同步整份上下傳，只能留短期的。
//   清掉之後狀態只能從撈取紀錄算：沒有勾選、不見超過 goneHours → shipped。所以：
//   - 清理照「日期」比：23:59 離開的，(forgetDays - 1) 天後就會清。這段時間要涵蓋 goneHours，要確認的訂單才不會先被清掉揀貨勾選，測試有擋
//     （按「寄出了」「取消了」會加一個新勾選、從那時重算，不受影響）
//   - 取消了的清掉之後會變成 shipped：voidDays 要比存在瀏覽器的訂單紀錄（order-log.js 的 KEEP_DAYS）長，存著的都還看得出是取消的

import { shiftDay, runTime, isDate, localTime } from './time.js';
import { parseMark, voidMark, sentMark } from './keys.js';
import { orderList } from './orders.js';

/** 時間門檻：見最上面的說明 */
export const LIFE = {
  goneHours: 48, // 不在清單上多久以內算「不見了、要確認」；超過就當作已經寄出
  forgetDays: 3, // 不見、最後一次打勾都超過這麼多天：清掉勾選（AI agent 偶爾漏撈一筆時不會誤判）
  // 按了「取消了」的留這麼多天，訂單總覽才看得出是取消的。要比存在瀏覽器的訂單紀錄（js/order-log.js 的 KEEP_DAYS，test/order-log.test.mjs 有擋）長：
  // 不然讀得到、勾選卻清掉了的取消訂單會變成 shipped、算進銷量和統計
  voidDays: 60,
};

const ORDER_STATE_RANK = { open: 0, gone: 1, shipped: 2, cancelled: 2 };

/** 不在清單上的訂單算什麼（o：orderList 的一筆；hoursGone：離最後一次撈到幾小時） */
export function goneState(o, marks, hoursGone) {
  if (marks.has(voidMark(o.order_no))) return 'cancelled';
  if (o.packed || marks.has(sentMark(o.order_no)) || hoursGone > LIFE.goneHours) return 'shipped';
  return 'gone';
}

/**
 * 訂單總覽：清單上的（state 'open'）＋以前撈到過、現在不在的（past，狀態照 goneState）。
 * 清單上的照 orderList 排在前面，再來要確認的、其他照最後一次撈到的時間新到舊
 */
export function allOrders({ lines, past }, { marks = new Set(), today = '', now = new Date() } = {}) {
  const open = orderList(lines, { marks, today }).map((o) => ({ ...o, state: 'open' }));
  const lastOf = new Map(past.map((p) => [p.order_no, p.last]));
  const gone = orderList(past.flatMap((p) => p.lines), { marks }).map((o) => {
    const last = lastOf.get(o.order_no);
    return { ...o, state: goneState(o, marks, (now - runTime(last)) / 3600000), last, urgency: '' };
  }).sort((a, b) => ORDER_STATE_RANK[a.state] - ORDER_STATE_RANK[b.state] || b.last.localeCompare(a.last));
  return [...open, ...gone];
}

/**
 * 要清掉勾選的訂單：不在清單上、而且離開清單（最後一次撈到，parseSheet 的 past）和最後一次打勾都超過
 * LIFE.forgetDays 天（取消了的 LIFE.voidDays 天）。
 * 回傳 { log: [{ order_no, at }] 有「包好了」的（要寫進包貨紀錄）, remove: [這些訂單的所有勾選鍵] }。
 * 清單是空的時候什麼都不做（可能只是還沒讀到）。
 */
export function shippedOrders(marks, { lines, past = [] }, today) {
  if (!lines.length || !isDate(today)) return { log: [], remove: [] };
  // 離開清單多久用「最後一次撈到」算（不是打勾的時間）：包好很久、物流才收走的訂單，勾選不會一離開清單就被清掉
  const lastSeen = Object.fromEntries(past.map((p) => [p.order_no, p.last]));
  const live = new Set(lines.map((l) => l.order_no));
  const byOrder = new Map();
  for (const m of marks) {
    const { kind, order } = parseMark(m.key);
    if (live.has(order)) continue;
    const g = byOrder.get(order) ?? { keys: [], pack: null, void: false, last: String(lastSeen[order] ?? '') };
    g.keys.push(m.key);
    if (kind === 'pack') g.pack = m.at;
    if (kind === 'void') g.void = true;
    const at = localTime(m.at); // 勾選的時間是 UTC，lastSeen 是台灣時間：換成一樣的再比
    if (at > g.last) g.last = at;
    byOrder.set(order, g);
  }
  const done = [...byOrder].filter(([, g]) => g.last.slice(0, 10) < shiftDay(today, -(g.void ? LIFE.voidDays : LIFE.forgetDays)));
  return {
    log: done.filter(([, g]) => g.pack).map(([order_no, g]) => ({ order_no, at: g.pack })),
    remove: done.flatMap(([, g]) => g.keys),
  };
}
