// 統計頁的規則（純函式，測試在 test/stats.test.mjs）：從訂單總覽（orders.allOrders，要給 products，商品才有 productId）
// 算一段期間的訂單數、件數、營業額、每天、各賣場、星期幾、熱賣商品。畫面在 js/stats-page.js。
//
// 訂單是哪天的：orders.orderDay（下單時間，沒有用撈取時間）。取消的另外算，不算進其他數字。
// 營業額：每筆用「買家實付」，沒有的話用各商品的「小計」（沒有小計用 單價×數量）；都沒有的訂單不算錢，另外記幾筆沒價格。

import { orderDay, itemKey } from './orders.js';

/** today 往前 n 天的日期（'YYYY-MM-DD'，n=0 是 today） */
export const shiftDay = (day, n) => new Date(Date.parse(`${day}T00:00:00Z`) + n * 86400000).toISOString().slice(0, 10);

/** 錢：「$1,280」「1280 元」都認得；不是正數的當沒有（0） */
export function money(v) {
  const n = Number(String(v ?? '').replace(/[^\d.-]/g, ''));
  return Number.isFinite(n) && n > 0 ? n : 0;
}

/** 一個商品這筆賣了多少錢：小計，沒有的話 單價×數量；都沒有是 0 */
export const itemRevenue = (i) => money(i.subtotal) || money(i.price) * (i.qty || 0);

/** 一筆訂單多少錢：買家實付，沒有的話各商品加起來；都沒有回傳 null（不知道） */
export function orderRevenue(o) {
  const paid = money(o.paid);
  if (paid) return paid;
  const sum = o.items.reduce((t, i) => t + itemRevenue(i), 0);
  return sum || null;
}

/**
 * from～to（含兩頭，'YYYY-MM-DD'）這段期間的統計。shopOf：訂單 → 賣場名稱（預設 o.shop）。回傳：
 *   orders 筆數、units 件數、revenue 營業額（有價格的加起來）、priced 有價格的筆數、cancelled 取消的筆數、undated 沒日期（不算）的筆數
 *   days：每一天 [{ day, orders, units, revenue, shops: Map 賣場 → 筆數 }]（沒單的天也有，畫圖不會跳過）
 *   shops：各賣場 [{ shop, orders, units, revenue }]（筆數多的在前）
 *   weekday：星期日～六各幾筆（Date.getUTCDay 的順序）
 *   top：賣最多的商品（件數）[{ key, name, productId, units, orders, revenue }]，最多 limit 個
 */
export function periodStats(orders, { from, to, limit = 10 } = {}) {
  const out = { from, to, orders: 0, units: 0, revenue: 0, priced: 0, cancelled: 0, undated: 0, days: [], shops: [], weekday: [0, 0, 0, 0, 0, 0, 0], top: [] };
  const byDay = new Map();
  for (let d = from; d <= to; d = shiftDay(d, 1)) byDay.set(d, { day: d, orders: 0, units: 0, revenue: 0, shops: new Map() });
  const byShop = new Map();
  const byItem = new Map();
  for (const o of orders) {
    const day = orderDay(o);
    if (!day) { out.undated++; continue; }
    if (day < from || day > to) continue;
    if (o.state === 'cancelled') { out.cancelled++; continue; }
    const units = o.items.reduce((n, i) => n + (i.qty || 0), 0);
    const revenue = orderRevenue(o);
    out.orders++;
    out.units += units;
    if (revenue != null) { out.revenue += revenue; out.priced++; }
    const d = byDay.get(day);
    d.orders++;
    d.units += units;
    d.revenue += revenue ?? 0;
    const shop = o.shop ?? '';
    d.shops.set(shop, (d.shops.get(shop) ?? 0) + 1);
    const s = byShop.get(shop) ?? { shop, orders: 0, units: 0, revenue: 0 };
    s.orders++;
    s.units += units;
    s.revenue += revenue ?? 0;
    byShop.set(shop, s);
    out.weekday[new Date(`${day}T00:00:00Z`).getUTCDay()]++;
    const seen = new Set(); // 一筆訂單同一個商品好幾列：筆數只算一次
    for (const i of o.items) {
      const key = i.productId ? `prod:${i.productId}` : itemKey(i);
      const t = byItem.get(key) ?? { key, name: i.name || [i.product, i.variant].filter(Boolean).join(' · '), productId: i.productId ?? null, units: 0, orders: 0, revenue: 0 };
      t.units += i.qty || 0;
      t.revenue += itemRevenue(i);
      if (!seen.has(key)) { t.orders++; seen.add(key); }
      byItem.set(key, t);
    }
  }
  out.days = [...byDay.values()];
  out.shops = [...byShop.values()].sort((a, b) => b.orders - a.orders);
  out.top = [...byItem.values()].sort((a, b) => b.units - a.units || b.orders - a.orders).slice(0, limit);
  return out;
}

/** 讀到的訂單最早是哪天（「全部」的起點；沒有回傳 ''） */
export const firstDay = (orders) => orders.reduce((m, o) => { const d = orderDay(o); return d && (!m || d < m) ? d : m; }, '');

/** 跟前一段一樣長的期間比：(現在 - 之前) / 之前，之前是 0 回傳 null（不顯示） */
export const change = (now, before) => (before ? (now - before) / before : null);
