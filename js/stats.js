// 統計頁的規則（純函式，測試在 test/stats.test.mjs）：從訂單總覽（order-state.allOrders，要給 products，商品才有 productId）
// 算一段期間的訂單數、件數、營業額、每天、各賣場、星期幾、熱賣商品。畫面在 js/stats-page.js。
//
// 訂單是哪天的：stats.orderDay（下單時間，沒有用撈取時間）。取消的另外算，不算進其他數字。
// 營業額：每筆用「買家實付」，沒有的話用各商品的「小計」（沒有小計用 單價×數量）；都沒有的訂單不算錢，另外記幾筆沒價格。

import { unitsOf } from './orders.js';
import { itemKey } from './keys.js';
import { normDate, shiftDay, daysBetween } from './time.js';

/** 這筆訂單是哪天的（'YYYY-MM-DD'）：下單時間，沒有的話撈取時間（清單上的是最新一次撈到的那天，只是大概）。都沒有回傳 '' */
export const orderDay = (o) => o.items.map((i) => normDate(i.ordered_at) || normDate(i.fetched_at)).find(Boolean) ?? '';

/**
 * 每個商品賣了多少：Map 商品 id → { recent: 最近 days 天的件數, recentOrders, total: 讀到的訂單裡全部的件數, totalOrders, since: 讀到的最早一天 }。
 * 從訂單總覽（allOrders，要給 products，商品才有 productId）算，取消的不算。一筆訂單照它的下單時間算哪天賣的，
 * 沒有下單時間用撈取時間（清單上的是最新一次撈到的那天，只是大概）。訂單紀錄只讀最後一段（約一個半月），total 只到那裡。
 * 商品列表的「快賣完」和商品詳細都用這個，兩邊才會一樣
 */
export function salesByProduct(orders, { today, days = 30 } = {}) {
  const from = shiftDay(today, -days);
  const out = new Map();
  for (const o of orders) {
    if (o.state === 'cancelled') continue;
    const day = orderDay(o);
    const byProduct = new Map();
    for (const i of o.items) if (i.productId) byProduct.set(i.productId, (byProduct.get(i.productId) ?? 0) + i.qty);
    for (const [id, units] of byProduct) {
      const x = out.get(id) ?? { recent: 0, recentOrders: 0, total: 0, totalOrders: 0, since: '' };
      x.total += units;
      x.totalOrders++;
      if (day && (!x.since || day < x.since)) x.since = day;
      if (day >= from) { x.recent += units; x.recentOrders++; }
      out.set(id, x);
    }
  }
  return out;
}

/** 「賣不動」可以選的天數（統計頁的庫存健康） */
export const IDLE_DAYS = [7, 14, 30, 60, 90];

/**
 * 「賣不動」看幾天沒賣：能選的只到訂單紀錄涵蓋的天數（since：ordersSince）：更早的沒撈到，選了會把沒撈到的都算成沒賣。
 * want：使用者選的；不能選的往下找最接近的 → { days, options, covered, idleFrom, ready, readyOn }。
 * 最少的 7 天也還沒涵蓋到（紀錄才幾天）時 ready false：不判斷賣不動（沒撈到的會全被算成沒賣），readyOn 是哪天之後可以
 */
export function idleWindow(since, today, want) {
  const covered = since ? daysBetween(since, today) : 0;
  const options = IDLE_DAYS.filter((d, i) => i === 0 || d <= covered);
  const days = options.includes(want) ? want : options.filter((d) => d <= want).at(-1) ?? options[0];
  return { days, options, covered, idleFrom: shiftDay(today, -days), ready: !!since && covered >= days, readyOn: since ? shiftDay(since, days) : '' };
}

/**
 * 統計頁看哪一段：period '7'／'30'（最近幾天）、'all'（讀到的全部，從 start 開始）、'custom'（from～to，顛倒對調、超過今天拉回、比 start 早的拉到 start）。
 * → { from, to, len（幾天；「全部」null）, prevFrom, prevTo（前一段一樣長的）, comparable（讀到的訂單整段涵蓋前一段才比，不然會比出 ▲500% 這種假的） }
 */
export function statsRange({ period, from, to }, today, start) {
  let len = null;
  if (period === 'custom') {
    if (!to) to = today;
    if (!from) from = shiftDay(to, -29);
    if (from > to) [from, to] = [to, from];
    if (to > today) to = today;
    const floor = start || shiftDay(to, -365); // 比訂單紀錄早的看不到；打年份打到一半（0002-…）也不會畫幾十萬天
    if (from < floor) from = floor;
    if (from > to) from = to;
    len = daysBetween(from, to) + 1;
  } else if (period === 'all') {
    [from, to] = [start || today, today];
  } else {
    len = Number(period);
    [from, to] = [shiftDay(today, 1 - len), today];
  }
  const prevTo = shiftDay(from, -1);
  const prevFrom = len ? shiftDay(prevTo, 1 - len) : '';
  return { from, to, len, prevFrom, prevTo, comparable: !!(len && start && start <= prevFrom) };
}

/** 每個商品最後一次賣出（下單）是哪天：Map 商品 id → 'YYYY-MM-DD'。取消的不算 */
export function lastSold(orders) {
  const out = new Map();
  for (const o of orders) {
    if (o.state === 'cancelled') continue;
    const day = orderDay(o);
    if (!day) continue;
    for (const i of o.items) if (i.productId && !(out.get(i.productId) >= day)) out.set(i.productId, day);
  }
  return out;
}

/**
 * 訂單紀錄從哪天開始看得到：最早一次撈取（沒有撈取時間用下單時間）。比這天早就出貨的訂單沒撈到，
 * 所以「N 天沒賣」的 N 不能比這段長，不然沒撈到的都會被算成沒賣
 */
export function ordersSince(orders) {
  const days = orders.flatMap((o) => o.items.map((i) => normDate(i.fetched_at))).filter(Boolean);
  return days.length ? days.reduce((a, b) => (b < a ? b : a)) : firstDay(orders);
}

/** 每個商品最近 30 天賣了幾件：Map 商品 id → 件數（商品列表、統計頁的「快賣完」「賣不動」，給 inventory.productRows） */
export const recentSold = (orders, today) => new Map([...salesByProduct(orders, { today })].map(([id, x]) => [id, x.recent]));

/** 錢：「$1,280」「1280 元」都認得；不是正數的當沒有（0） */
export function parseMoney(v) {
  const n = Number(String(v ?? '').replace(/[^\d.-]/g, ''));
  return Number.isFinite(n) && n > 0 ? n : 0;
}

/** 一個商品這筆賣了多少錢：小計，沒有的話 單價×數量；都沒有是 0 */
export const itemRevenue = (i) => parseMoney(i.subtotal) || parseMoney(i.price) * (i.qty || 0);

/** 一筆訂單多少錢：買家實付，沒有的話各商品加起來；都沒有回傳 null（不知道） */
export function orderRevenue(o) {
  const paid = parseMoney(o.paid);
  if (paid) return paid;
  const sum = o.items.reduce((t, i) => t + itemRevenue(i), 0);
  return sum || null;
}

/** 星期幾（0 是星期日） */
export const weekdayOf = (day) => new Date(`${day}T00:00:00Z`).getUTCDay();

const blank = () => ({ orders: 0, units: 0, revenue: 0 });
const add = (acc, units, revenue) => { acc.orders++; acc.units += units; acc.revenue += revenue ?? 0; };
/** Map 裡的累計（沒有就建一個 blank()＋extra） */
const acc = (map, key, extra = {}) => { if (!map.has(key)) map.set(key, { ...extra, ...blank() }); return map.get(key); };

/** 下單時間的幾點（'2026/12/14 09:05' → 9、'下午 9:05' → 21、'2026-12-14T21:05' → 21）；沒寫時間回傳 null */
export function orderHour(o) {
  for (const i of o.items) {
    const t = String(i.ordered_at ?? '');
    const m = t.match(/[\sT](?:(上午|下午|AM|PM)\s*)?(\d{1,2}):\d{2}/i);
    if (!m) continue;
    let h = Number(m[2]);
    if (/下午|PM/i.test(t) && h < 12) h += 12; // 試算表照中文格式顯示：「2026/12/14 下午 9:05:00」
    if (/上午|AM/i.test(t) && h === 12) h = 0;
    return h;
  }
  return null;
}

/**
 * 每個商品這筆分到多少錢：照小計（或單價×數量）的比例分這筆的營業額（買家實付含運費、折扣，加起來才會等於營業額）；
 * 商品都沒價格的照件數分。這筆不知道多少錢（revenue null）的都是 0
 */
function itemShares(o, revenue) {
  if (!revenue) return o.items.map(() => 0);
  const base = o.items.map(itemRevenue);
  const sum = base.reduce((a, b) => a + b, 0);
  const units = o.items.reduce((n, i) => n + (i.qty || 1), 0); // 沒寫數量的當 1 件，分子分母一樣算
  return o.items.map((i, n) => (sum ? (base[n] / sum) * revenue : ((i.qty || 1) / units) * revenue));
}

/**
 * from～to（含兩頭，'YYYY-MM-DD'）這段期間的統計。回傳：
 *   orders 筆數、units 件數、revenue 營業額（有價格的加起來）、priced 有價格的筆數、cancelled 取消的筆數、undated 沒日期（不算）的筆數
 *   days：每一天 [{ day, weekday, orders, units, revenue, shops: Map 賣場 → { orders, units, revenue } }]（沒單的天也有，畫圖不會跳過）
 *   shops：各賣場 [{ shop, orders, units, revenue }]（筆數多的在前）
 *   weekday：星期日～六各幾筆；hours：0～23 點各幾筆（hasHours：有沒有下單時間的幾點）
 *   top：全部商品 [{ key, name, productId, units, orders, revenue }]（件數多的在前；畫面可以換排序、一直往下看）
 *   buyers：買家 [{ buyer, orders, revenue, last }]（花最多的在前），returning：這段期間下單 2 次以上的買家數
 *   carriers：物流方式 [{ carrier, orders }]（多的在前），shipped：有寫物流的筆數（佔幾成照這個算）
 */
export function periodStats(orders, { from, to } = {}) {
  const total = { ...blank(), priced: 0, cancelled: 0, undated: 0 };
  const byDay = new Map();
  for (let d = from; d <= to; d = shiftDay(d, 1)) byDay.set(d, { day: d, weekday: weekdayOf(d), ...blank(), shops: new Map() });
  const byShop = new Map();
  const byItem = new Map();
  const byBuyer = new Map();
  const byCarrier = new Map();
  const hours = Array(24).fill(0);
  let hasHours = false;
  for (const o of orders) {
    const day = orderDay(o);
    if (!day) { total.undated++; continue; }
    if (day < from || day > to) continue;
    if (o.state === 'cancelled') { total.cancelled++; continue; }
    const units = unitsOf(o.items);
    const revenue = orderRevenue(o);
    add(total, units, revenue);
    if (revenue != null) total.priced++;
    const d = byDay.get(day);
    add(d, units, revenue);
    const shop = o.shop ?? '';
    add(acc(d.shops, shop), units, revenue);
    add(acc(byShop, shop, { shop }), units, revenue);
    const buyer = String(o.buyer ?? '').trim();
    if (buyer) {
      const b = acc(byBuyer, buyer, { buyer, last: '' });
      add(b, units, revenue);
      if (day > b.last) b.last = day;
    }
    if (o.carrier) acc(byCarrier, o.carrier, { carrier: o.carrier }).orders++;
    const hour = orderHour(o);
    if (hour != null && hour < 24) { hours[hour]++; hasHours = true; }
    const shares = itemShares(o, revenue);
    const seen = new Set(); // 一筆訂單同一個商品好幾列：筆數只算一次
    o.items.forEach((i, n) => {
      const key = i.productId ? `prod:${i.productId}` : itemKey(i);
      const t = acc(byItem, key, { key, name: i.name || [i.product, i.variant].filter(Boolean).join(' · '), productId: i.productId ?? null });
      t.units += i.qty || 0;
      t.revenue += shares[n];
      if (!seen.has(key)) { t.orders++; seen.add(key); }
    });
  }
  const days = [...byDay.values()];
  const weekday = [0, 0, 0, 0, 0, 0, 0];
  for (const d of days) weekday[d.weekday] += d.orders;
  const buyers = [...byBuyer.values()].sort((a, b) => b.revenue - a.revenue || b.orders - a.orders);
  return {
    from, to, ...total, days, weekday, hours, hasHours,
    shops: [...byShop.values()].sort((a, b) => b.orders - a.orders),
    top: [...byItem.values()].sort((a, b) => b.units - a.units || b.orders - a.orders),
    buyers, returning: buyers.filter((b) => b.orders > 1).length,
    carriers: [...byCarrier.values()].sort((a, b) => b.orders - a.orders),
    shipped: [...byCarrier.values()].reduce((n, c) => n + c.orders, 0),
  };
}

/** 商品排行換排序：by 是 top 的欄位（units／revenue／orders），一樣的照件數 */
export const sortTop = (top, by = 'units') => [...top].sort((a, b) => b[by] - a[by] || b.units - a.units);

/** 讀到的訂單最早是哪天（「全部」的起點；沒有回傳 ''） */
export const firstDay = (orders) => orders.reduce((m, o) => { const d = orderDay(o); return d && (!m || d < m) ? d : m; }, '');

/** 跟前一段一樣長的期間比：(現在 - 之前) / 之前，之前是 0 回傳 null（不顯示） */
export const change = (now, before) => (before ? (now - before) / before : null);
