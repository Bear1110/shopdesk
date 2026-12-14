// 統計頁的規則（純函式，測試在 test/stats.test.mjs）：從訂單總覽（orders.allOrders，要給 products，商品才有 productId）
// 算一段期間的訂單數、件數、營業額、每天、各賣場、星期幾、熱賣商品。畫面在 js/stats-page.js。
//
// 訂單是哪天的：orders.orderDay（下單時間，沒有用撈取時間）。取消的另外算，不算進其他數字。
// 營業額：每筆用「買家實付」，沒有的話用各商品的「小計」（沒有小計用 單價×數量）；都沒有的訂單不算錢，另外記幾筆沒價格。

import { orderDay, itemKey, unitsOf, shiftDay } from './orders.js';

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

/**
 * from～to（含兩頭，'YYYY-MM-DD'）這段期間的統計。回傳：
 *   orders 筆數、units 件數、revenue 營業額（有價格的加起來）、priced 有價格的筆數、cancelled 取消的筆數、undated 沒日期（不算）的筆數
 *   days：每一天 [{ day, weekday, orders, units, shops: Map 賣場 → 筆數 }]（沒單的天也有，畫圖不會跳過）
 *   shops：各賣場 [{ shop, orders, units, revenue }]（筆數多的在前）
 *   weekday：星期日～六各幾筆
 *   top：賣最多的商品（件數）[{ key, name, productId, units, orders }]，最多 limit 個
 */
export function periodStats(orders, { from, to, limit = 10 } = {}) {
  const total = { ...blank(), priced: 0, cancelled: 0, undated: 0 };
  const byDay = new Map();
  for (let d = from; d <= to; d = shiftDay(d, 1)) byDay.set(d, { day: d, weekday: weekdayOf(d), ...blank(), shops: new Map() });
  const byShop = new Map();
  const byItem = new Map();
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
    d.shops.set(shop, (d.shops.get(shop) ?? 0) + 1);
    if (!byShop.has(shop)) byShop.set(shop, { shop, ...blank() });
    add(byShop.get(shop), units, revenue);
    const seen = new Set(); // 一筆訂單同一個商品好幾列：筆數只算一次
    for (const i of o.items) {
      const key = i.productId ? `prod:${i.productId}` : itemKey(i);
      if (!byItem.has(key)) byItem.set(key, { key, name: i.name || [i.product, i.variant].filter(Boolean).join(' · '), productId: i.productId ?? null, units: 0, orders: 0 });
      const t = byItem.get(key);
      t.units += i.qty || 0;
      if (!seen.has(key)) { t.orders++; seen.add(key); }
    }
  }
  const days = [...byDay.values()];
  const weekday = [0, 0, 0, 0, 0, 0, 0];
  for (const d of days) weekday[d.weekday] += d.orders;
  return {
    from, to, ...total, days, weekday,
    shops: [...byShop.values()].sort((a, b) => b.orders - a.orders),
    top: [...byItem.values()].sort((a, b) => b.units - a.units || b.orders - a.orders).slice(0, limit),
  };
}

/** 讀到的訂單最早是哪天（「全部」的起點；沒有回傳 ''） */
export const firstDay = (orders) => orders.reduce((m, o) => { const d = orderDay(o); return d && (!m || d < m) ? d : m; }, '');

/** 跟前一段一樣長的期間比：(現在 - 之前) / 之前，之前是 0 回傳 null（不顯示） */
export const change = (now, before) => (before ? (now - before) / before : null);
