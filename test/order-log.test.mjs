// js/order-log.js：存在瀏覽器的訂單紀錄壓縮、一次一次接起來。壓過的算出來的揀貨單、訂單、待確認、包貨紀錄、統計要跟整份一樣。資料全部是假的。
import test from 'node:test';
import assert from 'node:assert/strict';
import { compact, mergeTail, findSeam, KEEP_DAYS, MAX_CHARS, SEAM_ROWS } from '../js/order-log.js';
import { parseSheet, HEADER_ROW } from '../js/sheet.js';
import { pickList, orderList, batchSplit } from '../js/orders.js';
import { allOrders, shippedOrders, LIFE } from '../js/order-state.js';
import { periodStats, salesByProduct, ordersSince, firstDay } from '../js/stats.js';
import { packMark, pickMark, voidMark, lineKey } from '../js/keys.js';
import { fakeLog } from './helpers/fake-orders.mjs';

const chars = (v) => JSON.stringify(v).length;
const NO_LIMIT = { keepDays: 100000, maxChars: Infinity };
const C = Object.fromEntries(HEADER_ROW.map((h, i) => [h, i]));

/** 畫面會用到的全部結果（揀貨單、訂單、待確認、包貨紀錄、統計），拿來逐項比 */
function screens(values, today, now) {
  const p = parseSheet(values, { today });
  const { lines, past } = p;
  // 假的勾選：清單上一半揀好、三分之一包好；不在清單上的一些包好、一些取消了
  const marks = new Set();
  const rows = [];
  lines.forEach((l, i) => { if (i % 2) marks.add(pickMark(lineKey(l))); if (i % 3 === 0) marks.add(packMark(l.order_no)); });
  past.forEach((o, i) => { if (i % 4 === 0) marks.add(packMark(o.order_no)); if (i % 7 === 1) marks.add(voidMark(o.order_no)); });
  for (const key of marks) rows.push({ key, at: '2026-12-20 01:00:00' });
  const products = Object.fromEntries(lines.concat(past.flatMap((o) => o.lines)).filter((l, i) => i % 2).map((l) => [`opt:${l.option_id}`, { productId: Number(l.product_id) % 50, location: `A-${Number(l.product_id) % 9}`, available: 3 }]));
  const orders = allOrders({ lines, past }, { marks, today, now }).map((o) => ({ ...o, items: o.items.map((i) => ({ ...i, productId: products[`opt:${i.option_id}`]?.productId ?? null })) }));
  const from = firstDay(orders) || today;
  return {
    parsed: { lines, past, shops: p.shops, fetchedAt: p.fetchedAt },
    pick: pickList(lines, { marks, products }),
    orderCards: orderList(lines, { marks, today }),
    batch: batchSplit(lines, marks, new Set(lines.slice(0, 5).map((l) => l.order_no))),
    allOrders: orders,
    gone: orders.filter((o) => o.state === 'gone').map((o) => o.order_no),
    packLog: shippedOrders(rows, { lines, past }, today),
    stats: periodStats(orders, { from, to: today }),
    sales: [...salesByProduct(orders, { today })],
    since: ordersSince(orders),
  };
}

const lastDay = (values) => values.at(-1)[C['撈取時間']].slice(0, 10);
const nowOf = (values) => new Date(Date.parse(`${values.at(-1)[C['撈取時間']].replace(' ', 'T')}+08:00`) + 3600000);
function sameScreens(a, b, today, now, msg) {
  const x = screens(a, today, now);
  const y = screens(b, today, now);
  for (const k of Object.keys(x)) assert.deepEqual(x[k], y[k], `${msg ?? ''} ${k}`);
}

test('壓縮：同一份紀錄，揀貨單、訂單、待確認、包貨紀錄、統計都跟沒壓縮一樣，列數少很多', () => {
  for (const seed of [1, 2, 3]) {
    const { values } = fakeLog({ days: 20, seed });
    const today = lastDay(values);
    const small = compact(values, { today, ...NO_LIMIT });
    sameScreens(small, values, today, nowOf(values), `seed ${seed}`);
    assert.ok(chars(small) < chars(values) / 3, `${chars(small)} / ${chars(values)}`); // 字數（存在瀏覽器的大小）剩不到三分之一
    assert.deepEqual(compact(small, { today, ...NO_LIMIT }), small); // 壓過的再壓不變
  }
});

test('壓縮留下的：各賣場最新一次的每一列（含撈過沒有的空列）、每個商品第一次撈到和狀態改變的那列、每個賣場第一次出現的那列', () => {
  const H = HEADER_ROW;
  const row = (o) => { const r = Array(H.length).fill(''); for (const [k, v] of Object.entries(o)) r[C[k]] = v; return r; };
  const values = [H,
    row({ 撈取時間: '2026-12-01 09:00', 訂單編號: 'A1', 商品名稱: '杯子', 選項ID: '1', 賣場: '甲店', 狀態: '待處理' }), // 第一次
    row({ 撈取時間: '2026-12-01 12:00', 訂單編號: 'A1', 商品名稱: '杯子', 選項ID: '1', 賣場: '甲店', 狀態: '待處理' }), // 丟
    row({ 撈取時間: '2026-12-01 15:00', 訂單編號: 'A1', 商品名稱: '杯子', 選項ID: '1', 賣場: '甲店', 狀態: '已處理' }), // 狀態改變
    row({ 撈取時間: '2026-12-01 18:00', 訂單編號: 'A1', 商品名稱: '杯子', 選項ID: '1', 賣場: '甲店', 狀態: '已處理' }), // 丟
    row({ 撈取時間: '2026-12-01 21:00', 訂單編號: 'A1', 商品名稱: '杯子', 選項ID: '1', 賣場: '甲店', 狀態: '已處理' }), // 最後一次
    row({ 撈取時間: '2026-12-02 09:00', 賣場: '甲店' }), // 甲店最新一次：撈過、沒有
    row({ 撈取時間: '2026-12-01 09:00', 賣場: '乙店' }), // 乙店第一次出現：留（賣場分頁的先後照這個）
    row({ 撈取時間: '2026-12-02 09:00', 訂單編號: 'B1', 商品名稱: '碗', 賣場: '乙店', 狀態: '待處理' }),
    row({ 訂單編號: 'M1', 商品名稱: '手動加的' }), // 沒寫撈取時間：一律留
  ];
  const kept = compact(values, { today: '2026-12-02', ...NO_LIMIT }).slice(1).map((r) => `${r[C['撈取時間']]}|${r[C['訂單編號']]}|${r[C['賣場']]}`);
  assert.deepEqual(kept, ['2026-12-01 09:00|A1|甲店', '2026-12-01 15:00|A1|甲店', '2026-12-01 21:00|A1|甲店', '2026-12-02 09:00||甲店', '2026-12-01 09:00||乙店', '2026-12-02 09:00|B1|乙店', '|M1|']);
  sameScreens(compact(values, { today: '2026-12-02', ...NO_LIMIT }), values, '2026-12-02', new Date('2026-12-02T02:00:00Z'));
});

/** 模擬每 every 次撈取同步一次、每次讀最後 tailRows 列，回傳最後存的 box 和當時讀到的最後一段 */
function syncEvery({ values, runs }, { every, tailRows, opts = NO_LIMIT, upto = runs.length }) {
  let box = null;
  let tail = null;
  let joins = 0;
  for (let k = every - 1; k < upto; k += every) {
    const end = runs[k].to + 1; // values 的列（含標題）
    tail = [values[0], ...values.slice(Math.max(1, end - tailRows), end)];
    const today = tail.at(-1)[C['撈取時間']].slice(0, 10);
    const m = mergeTail(box, tail, { today, ...opts });
    joins += m.joined ? 1 : 0;
    box = { values: m.values, seam: m.seam, cols: m.cols };
  }
  return { box, tail, joins };
}

test('一次一次接起來：每次只讀最後一段，接起來的跟整份一次算的一樣（看得到比最後一段更早的訂單）', () => {
  const log = fakeLog({ days: 30, seed: 11 });
  const upto = log.runs.length;
  const { box, tail, joins } = syncEvery(log, { every: 3, tailRows: 400, upto });
  assert.ok(joins > 80);
  const all = log.values.slice(0, log.runs[upto - 1].to + 1);
  const today = lastDay(all);
  sameScreens(box.values, all, today, nowOf(all));
  // 以前的做法只看最後 400 列：看得到的訂單少很多
  const onlyTail = parseSheet(tail, { today });
  const joined = parseSheet(box.values, { today });
  assert.ok(joined.past.length > onlyTail.past.length * 3, `${joined.past.length} vs ${onlyTail.past.length}`);
  assert.ok(chars(box.values) < chars(all) / 3);
});

test('兩次同步中間多了超過一段（接不上）：不接舊的，只用這次讀到的（跟以前一樣），不會拼出缺一段的紀錄', () => {
  const log = fakeLog({ days: 10, seed: 5 });
  const a = syncEvery(log, { every: 10, tailRows: 2000, upto: 20 });
  const end = log.runs[60].to + 1;
  const tail = [log.values[0], ...log.values.slice(end - 300, end)];
  const today = lastDay(tail);
  const m = mergeTail(a.box, tail, { today, ...NO_LIMIT });
  assert.equal(m.joined, false);
  sameScreens(m.values, tail, today, nowOf(tail));
});

test('接縫：這次讀到的開頭落在上次的最後幾列中間也接得上；分頁被改過（最後幾列不一樣）就接不上', () => {
  const r = (n) => [`2026-12-01 09:${String(n).padStart(2, '0')}`, `A${n}`];
  const seam = [r(1), r(2), r(3), r(4)];
  assert.equal(findSeam([r(1), r(2), r(3), r(4), r(5)], seam), 3);
  assert.equal(findSeam([r(3), r(4), r(5), r(6)], seam), 1); // 開頭在接縫中間
  assert.equal(findSeam([r(0), r(2), r(3), r(4), r(5)], seam), -1); // 上面那列不一樣：分頁被改過
  assert.equal(findSeam([r(5)], seam), -1);
  assert.equal(findSeam([r(1)], []), -1);
});

test('舊版存的（原樣的最後一段、沒有接縫）讀得進來：下次同步照樣接得上', () => {
  const log = fakeLog({ days: 8, seed: 9 });
  const cut = log.runs[40].to + 1;
  const oldTail = log.values.slice(0, cut); // 舊版 inbox 存的就是讀到的原樣
  const end = log.runs[60].to + 1;
  const tail = [log.values[0], ...log.values.slice(cut - 100, end)];
  const today = lastDay(tail);
  const m = mergeTail({ values: oldTail, hash: 'x' }, tail, { today, ...NO_LIMIT });
  assert.equal(m.joined, true);
  const all = log.values.slice(0, end);
  sameScreens(m.values, all, today, nowOf(all));
});

test('貼上、剛寫上去的列（sent）：接之前先拿掉，分頁讀回來的才算，不會重複', () => {
  const log = fakeLog({ days: 5, seed: 4 });
  const end = log.runs[20].to + 1;
  const first = mergeTail(null, log.values.slice(0, end), { today: lastDay(log.values.slice(0, end)), ...NO_LIMIT });
  const pasted = [...log.values[end]]; // 假裝是貼上的：存的時候接在最後
  const box = { values: [...first.values, pasted], seam: first.seam, cols: first.cols, sent: 1 };
  const next = log.values.slice(0, end + 30); // 分頁讀回來：那列已經在上面了
  const m = mergeTail(box, next, { today: lastDay(next), ...NO_LIMIT });
  assert.equal(m.joined, true);
  const without = mergeTail({ ...box, values: first.values, sent: 0 }, next, { today: lastDay(next), ...NO_LIMIT });
  assert.deepEqual(m.values, without.values); // 跟沒貼過一樣：那列只算分頁讀回來的一次
  sameScreens(m.values, next, lastDay(next), nowOf(next));
});

test('欄位對應變了（標題換了順序、加了寫法）：存的不接，只用這次讀到的', () => {
  const log = fakeLog({ days: 3, seed: 2 });
  const end = log.runs[10].to + 1;
  const first = mergeTail(null, log.values.slice(0, end), { today: '2026-12-03', ...NO_LIMIT });
  const swapped = log.values.slice(0, end + 20).map((r) => [r[1], r[0], ...r.slice(2)]);
  const m = mergeTail({ values: first.values, seam: first.seam, cols: first.cols }, swapped, { today: '2026-12-03', ...NO_LIMIT });
  assert.equal(m.joined, false);
});

test(`只留 KEEP_DAYS（${KEEP_DAYS}）天內還撈得到的訂單：比取消了的勾選留的天數（LIFE.voidDays）短`, () => {
  assert.ok(KEEP_DAYS < LIFE.voidDays - LIFE.forgetDays, '存得比取消勾選久：取消的訂單會被算成寄出了');
  const { values } = fakeLog({ days: 40, seed: 3 });
  const today = lastDay(values);
  const keepDays = 20;
  const small = compact(values, { today, keepDays, maxChars: Infinity });
  // 對照：整份裡拿掉「最後一次撈到在 keepDays 天前」的訂單（而且不在任何賣場最新一次裡）
  const full = parseSheet(values, { today });
  const cutoff = new Date(Date.parse(`${today}T00:00:00Z`) - keepDays * 86400000).toISOString().slice(0, 10);
  const old = new Set(full.past.filter((p) => p.last.slice(0, 10) < cutoff).map((p) => p.order_no));
  assert.ok(old.size > 50);
  // 賣場第一次出現的列不丟（賣場分頁的先後），訂單丟掉的只剩撈取時間和賣場
  const firstOfShop = new Set();
  const ref = values.flatMap((r, i) => {
    const shopFirst = i > 0 && !firstOfShop.has(r[C['賣場']]) && firstOfShop.add(r[C['賣場']]);
    if (i === 0 || !old.has(String(r[C['訂單編號']]))) return [r];
    return shopFirst ? [HEADER_ROW.map((h, j) => (j === C['撈取時間'] || j === C['賣場'] ? r[j] : ''))] : [];
  });
  sameScreens(small, ref, today, nowOf(values));
  const kept = parseSheet(small, { today });
  assert.ok(kept.past.every((p) => p.last.slice(0, 10) >= cutoff));
  assert.deepEqual(kept.lines, full.lines); // 清單上的一個都沒少
});

test(`太大時（超過 MAX_CHARS ${MAX_CHARS.toLocaleString()} 字）從最舊的訂單丟，清單上的、各賣場最新一次不丟`, () => {
  const { values } = fakeLog({ days: 30, perDay: 60, seed: 8 });
  const today = lastDay(values);
  const maxChars = 300000;
  const small = compact(values, { today, keepDays: 100000, maxChars });
  assert.ok(JSON.stringify(small.slice(1)).length <= maxChars);
  const full = parseSheet(values, { today });
  const kept = parseSheet(small, { today });
  assert.deepEqual(kept.lines, full.lines);
  assert.deepEqual(kept.shops, full.shops);
  assert.ok(kept.past.length < full.past.length);
  const newest = full.past.map((p) => p.last).sort().at(-1);
  assert.ok(kept.past.some((p) => p.last === newest)); // 丟的是舊的
});

test(`接縫留最後 ${SEAM_ROWS} 列（原樣）`, () => {
  const { values } = fakeLog({ days: 2, seed: 1 });
  const m = mergeTail(null, values, { today: '2026-12-02', ...NO_LIMIT });
  assert.deepEqual(m.seam, values.slice(-SEAM_ROWS));
});
