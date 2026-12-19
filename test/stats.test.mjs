// js/stats.js（統計頁的規則）。資料全部是假的。
import test from 'node:test';
import assert from 'node:assert/strict';
import { periodStats, orderRevenue, parseMoney, firstDay, change } from '../js/stats.js';
import { shiftDay } from '../js/time.js';

const o = (order_no, day, items, extra = {}) => ({ order_no, state: 'open', shop: '甲店', items: items.map((i) => ({ fetched_at: `${day} 09:00`, ...i })), ...extra });

test('錢：認得 $、逗號、元；不是正數當沒有', () => {
  assert.deepEqual([parseMoney('$1,280'), parseMoney('99 元'), parseMoney(''), parseMoney('-5'), parseMoney('abc')], [1280, 99, 0, 0, 0]);
  assert.equal(orderRevenue({ paid: '598', items: [{ subtotal: 1 }] }), 598); // 買家實付優先
  assert.equal(orderRevenue({ items: [{ subtotal: '100' }, { price: 30, qty: 2 }] }), 160); // 沒有實付：小計、單價×數量
  assert.equal(orderRevenue({ items: [{ product: 'x', qty: 1 }] }), null); // 都沒有：不知道
});

test('periodStats：期間內的筆數、件數、營業額、每天（沒單的天也有）、各賣場、星期幾、熱賣；取消的另外算', () => {
  const orders = [
    o('A', '2026-12-14', [{ productId: 1, name: 'Fairy 洗碗精', qty: 2, subtotal: 200 }]),
    o('B', '2026-12-14', [{ productId: 1, name: 'Fairy 洗碗精', qty: 1 }, { product: '木湯匙', variant: '大', qty: 3 }], { shop: '乙店', paid: '500' }),
    o('C', '2026-12-12', [{ product: '木湯匙', variant: '大', qty: 1 }]), // 沒價格
    o('D', '2026-12-13', [{ productId: 1, qty: 9 }], { state: 'cancelled' }),
    o('E', '2026-11-01', [{ productId: 1, qty: 1 }]), // 期間外
    { order_no: 'F', state: 'open', items: [{ qty: 1 }] }, // 沒日期
  ];
  const s = periodStats(orders, { from: '2026-12-12', to: '2026-12-14' });
  assert.deepEqual([s.orders, s.units, s.revenue, s.priced, s.cancelled, s.undated], [3, 7, 700, 2, 1, 1]);
  assert.deepEqual(s.days.map((d) => [d.day, d.orders]), [['2026-12-12', 1], ['2026-12-13', 0], ['2026-12-14', 2]]);
  assert.deepEqual(s.shops.map((x) => [x.shop, x.orders, x.revenue]), [['甲店', 2, 200], ['乙店', 1, 500]]);
  assert.equal(s.weekday[1], 2); // 2026-12-14 是星期一
  assert.deepEqual(s.top.map((t) => [t.name, t.units, t.orders]), [['木湯匙 · 大', 4, 2], ['Fairy 洗碗精', 3, 2]]);
  // 商品分到的錢：B 實付 500，Fairy 沒價格、木湯匙沒價格 → 照件數分（1:3）；A 的 Fairy 200
  assert.deepEqual(s.top.map((t) => Math.round(t.revenue)), [375, 325]);
  assert.equal(Math.round(s.top.reduce((n, t) => n + t.revenue, 0)), s.revenue); // 加起來等於營業額
  assert.equal(s.days[2].shops.get('乙店').revenue, 500);
  assert.equal(firstDay(orders), '2026-11-01');
});

test('日期、增減', () => {
  assert.equal(shiftDay('2026-12-01', -1), '2026-11-30');
  assert.equal(change(15, 10), 0.5);
  assert.equal(change(3, 0), null);
});

test('lastSold、ordersSince：最後一次賣出那天（取消的不算）、訂單紀錄從最早一次撈取開始', async () => {
  const { lastSold, ordersSince } = await import('../js/stats.js');
  const o = (day, fetched, ids, state = 'open') => ({ state, items: ids.map((id) => ({ productId: id, qty: 1, ordered_at: day, fetched_at: fetched })) });
  const orders = [o('2026-12-10', '2026-12-14 09:00', [1, 2]), o('2026-12-12', '2026-12-15 09:00', [1]), o('2026-12-16', '2026-12-16 09:00', [2], 'cancelled')];
  const last = lastSold(orders);
  assert.equal(last.get(1), '2026-12-12');
  assert.equal(last.get(2), '2026-12-10');
  assert.equal(ordersSince(orders), '2026-12-14'); // 不是最早的下單時間：12/14 以前出貨的沒撈到
  assert.equal(ordersSince([o('2026-12-03', '', [1])]), '2026-12-03'); // 沒撈取時間用下單時間
});

test('periodStats：買家（回頭客）、物流、幾點下單；商品排行換排序', async () => {
  const { sortTop } = await import('../js/stats.js');
  const at = (day, hh) => ({ ordered_at: `${day.replace(/-/g, '/')} ${hh}:05` });
  const orders = [
    o('A', '2026-12-14', [{ productId: 1, qty: 1, subtotal: 100, ...at('2026-12-14', '09') }], { buyer: 'amy', carrier: '7-ELEVEN' }),
    o('B', '2026-12-15', [{ productId: 2, qty: 5, subtotal: 50, ...at('2026-12-15', '21') }], { buyer: 'amy', carrier: '蝦皮店到店' }),
    o('C', '2026-12-15', [{ productId: 1, qty: 1, subtotal: 900, ...at('2026-12-15', '21') }], { buyer: 'bob', carrier: '蝦皮店到店' }),
  ];
  const s = periodStats(orders, { from: '2026-12-14', to: '2026-12-15' });
  assert.deepEqual(s.buyers.map((b) => [b.buyer, b.orders, b.revenue, b.last]), [['bob', 1, 900, '2026-12-15'], ['amy', 2, 150, '2026-12-15']]);
  assert.equal(s.returning, 1);
  assert.deepEqual(s.carriers.map((c) => [c.carrier, c.orders]), [['蝦皮店到店', 2], ['7-ELEVEN', 1]]);
  assert.deepEqual([s.hasHours, s.hours[9], s.hours[21]], [true, 1, 2]);
  assert.deepEqual(sortTop(s.top, 'revenue').map((t) => t.key), ['prod:1', 'prod:2']);
  assert.deepEqual(sortTop(s.top, 'units').map((t) => t.key), ['prod:2', 'prod:1']);
  assert.equal(periodStats([o('X', '2026-12-14', [{ qty: 1 }])], { from: '2026-12-14', to: '2026-12-14' }).hasHours, false);
});

test('statsRange：最近幾天、全部、自訂（超過今天拉回、顛倒對調）；前一段整段有資料才比', async () => {
  const { statsRange } = await import('../js/stats.js');
  const T = '2026-12-19';
  assert.deepEqual(statsRange({ period: '7' }, T, '2026-11-01'), { from: '2026-12-13', to: T, len: 7, prevFrom: '2026-12-06', prevTo: '2026-12-12', comparable: true });
  assert.equal(statsRange({ period: '7' }, T, '2026-12-10').comparable, false); // 前一段沒資料
  const all = statsRange({ period: 'all' }, T, '2026-12-01');
  assert.deepEqual([all.from, all.len, all.comparable], ['2026-12-01', null, false]);
  const c = statsRange({ period: 'custom', from: '2026-12-25', to: '2026-12-10' }, T, '2026-11-01');
  assert.deepEqual([c.from, c.to, c.len], ['2026-12-10', T, 10]); // 12/25 拉回今天、再對調
  assert.equal(statsRange({ period: 'custom' }, T, '').from, '2026-11-20'); // 沒設過：最近 30 天
  assert.equal(statsRange({ period: 'custom', from: '0002-12-01', to: T }, T, '2026-11-01').from, '2026-11-01'); // 打年份打到一半：拉到紀錄開始那天
  assert.equal(statsRange({ period: 'custom', from: '0002-12-01', to: T }, T, '').from, '2025-12-19'); // 沒紀錄：最多一年
});

test('idleWindow：只能選訂單紀錄涵蓋得到的天數（最少 7 天），選不到的往下找', async () => {
  const { idleWindow } = await import('../js/stats.js');
  const T = '2026-12-19';
  assert.deepEqual(idleWindow('2026-12-14', T, 30), { days: 7, options: [7], covered: 5, idleFrom: '2026-12-12', ready: false, readyOn: '2026-12-21' });
  assert.equal(idleWindow('2026-11-01', T, 30).ready, true);
  assert.deepEqual(idleWindow('2026-11-01', T, 30).options, [7, 14, 30]);
  assert.equal(idleWindow('2026-11-01', T, 60).days, 30);
  assert.equal(idleWindow('', T, 30).days, 7);
  assert.equal(idleWindow('', T, 30).ready, false);
});

test('orderHour：24 小時、上午／下午、AM／PM、ISO 的 T；沒時間 null', async () => {
  const { orderHour } = await import('../js/stats.js');
  const h = (at) => orderHour({ items: [{ ordered_at: at }] });
  assert.deepEqual([h('2026/12/14 09:05'), h('2026/12/14 下午 9:05:00'), h('2026/12/14 上午 12:30:00'), h('2026-12-14T21:05'), h('2026/12/14 9:05 PM'), h('2026/12/14')],
    [9, 21, 0, 21, 21, null]);
});

test('商品分到的錢：沒價格照件數分，沒寫數量的當 1 件，加起來等於這筆', () => {
  const s = periodStats([o('A', '2026-12-14', [{ productId: 1, qty: 2 }, { productId: 2 }], { paid: '90' })], { from: '2026-12-14', to: '2026-12-14' });
  assert.deepEqual(s.top.map((t) => Math.round(t.revenue)), [60, 30]);
});
