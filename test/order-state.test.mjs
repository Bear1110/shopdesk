// 訂單的狀態（js/order-state.js）：不在清單上之後算什麼、什麼時候清掉勾選。
import test from 'node:test';
import assert from 'node:assert/strict';
import { allOrders, shippedOrders, goneState, LIFE } from '../js/order-state.js';
import { pickMark, packMark, voidMark, sentMark } from '../js/keys.js';
import { shiftDay } from '../js/time.js';

const T = '2026-12-15';
/** shippedOrders 要的：清單上的訂單編號＋離開清單的 { 訂單: 最後一次撈到 } */
const seen = (onList, lastSeen = {}) => ({ lines: onList.map((order_no) => ({ order_no })), past: Object.entries(lastSeen).map(([order_no, last]) => ({ order_no, last })) });
const line = (order_no) => ({ order_no, product: '杯子', variant: '', qty: 1, ship_by: '' });

test('出貨了的訂單：不在清單上、最後打勾超過 3 天 → 包好時間要寫進包貨紀錄、勾選全部刪；清單是空的時候不動', () => {
  const marks = [
    { key: packMark('GONE'), at: '2026-12-10 01:00:00' },
    { key: pickMark('GONE#sku:X'), at: '2026-12-09 01:00:00' },
    { key: pickMark('NOPACK#sku:X'), at: '2026-12-01 01:00:00' }, // 沒包就出貨了（或取消）：只刪不記
    { key: packMark('RECENT'), at: '2026-12-14 01:00:00' }, // 才 1 天：先別動（AI agent 可能漏撈）
    { key: packMark('A1'), at: '2026-11-01 01:00:00' }, // 還在清單上
  ];
  const r = shippedOrders(marks, seen(['A1']), T);
  assert.deepEqual(r.log, [{ order_no: 'GONE', at: '2026-12-10 01:00:00' }]);
  assert.deepEqual(r.remove.sort(), [packMark('GONE'), pickMark('GONE#sku:X'), pickMark('NOPACK#sku:X')].sort());
  assert.deepEqual(shippedOrders(marks, seen([]), T), { log: [], remove: [] });
});

test('訂單總覽：清單上的、不見了要確認的、確認寄出／包好的、取消的、很久以前的當作寄出了', async () => {
  const parsed = {
    lines: [line('OPEN')],
    past: [
      { order_no: 'GONE', last: '2026-12-14 15:00', lines: [line('GONE')] },
      { order_no: 'PACKED', last: '2026-12-14 15:00', lines: [line('PACKED')] },
      { order_no: 'VOID', last: '2026-12-14 15:00', lines: [line('VOID')] },
      { order_no: 'OLD', last: '2026-12-01 09:00', lines: [line('OLD')] },
    ],
  };
  const marks = new Set([packMark('PACKED'), voidMark('VOID')]);
  const all = allOrders(parsed, { marks, today: '2026-12-14', now: new Date('2026-12-14T22:00') });
  assert.deepEqual(Object.fromEntries(all.map((o) => [o.order_no, o.state])), { OPEN: 'open', GONE: 'gone', PACKED: 'shipped', VOID: 'cancelled', OLD: 'shipped' });
  assert.deepEqual(all.slice(0, 2).map((o) => o.order_no), ['OPEN', 'GONE']); // 清單上的、要確認的排前面
});

test('出貨了的訂單：離開清單多久用最後一次撈到的時間算（包好很久、物流才收走的，勾選不會一離開就被清掉）；取消的留 voidDays 天', () => {
  const marks = [{ key: packMark('X'), at: '2026-12-01 01:00:00' }, { key: 'void:Y', at: '2026-12-10 01:00:00' }];
  assert.deepEqual(shippedOrders(marks, seen(['OTHER'], { X: '2026-12-14 21:00' }), '2026-12-15').remove, []); // 昨天還在清單上
  assert.deepEqual(shippedOrders(marks, seen(['OTHER'], { X: '2026-12-14 21:00' }), '2026-12-20').remove, [packMark('X')]);
});

test('「全部當作寄出了」：要確認的變成寄出了（sent 勾選，不是包好、不扣庫存）', async () => {
  const parsed = { lines: [], past: [{ order_no: 'G', last: '2026-12-14 15:00', lines: [line('G')] }] };
  const now = new Date('2026-12-14T22:00');
  assert.equal(allOrders(parsed, { now })[0].state, 'gone');
  const o = allOrders(parsed, { marks: new Set([sentMark('G')]), now })[0];
  assert.deepEqual([o.state, o.packed], ['shipped', false]);
});

test('時間線：同一筆訂單不見之後，每個時間點算什麼、勾選什麼時候清掉', () => {
  const o = { order_no: 'X', packed: false };
  const none = new Set();
  assert.equal(goneState(o, none, 1), 'gone'); // 剛不見：可能是漏撈，要確認
  assert.equal(goneState(o, none, LIFE.goneHours), 'gone');
  assert.equal(goneState(o, none, LIFE.goneHours + 1), 'shipped'); // 超過沒確認：當作寄出了
  assert.equal(goneState({ ...o, packed: true }, none, 1), 'shipped');
  assert.equal(goneState(o, new Set([sentMark('X')]), 1), 'shipped');
  assert.equal(goneState(o, new Set([voidMark('X'), sentMark('X')]), 1), 'cancelled'); // 取消優先
  // 勾選清理：不見 forgetDays 天內不動，超過才清（取消了的 voidDays）
  const left = { X: '2026-12-10 21:00', Y: '2026-12-10 21:00' };
  const marks = [{ key: pickMark('X#sku:1'), at: '2026-12-10 01:00:00' }, { key: voidMark('Y'), at: '2026-12-10 01:00:00' }];
  const day = (n) => shiftDay('2026-12-10', n);
  assert.deepEqual(shippedOrders(marks, seen(['OTHER'], left), day(LIFE.forgetDays)).remove, []);
  assert.deepEqual(shippedOrders(marks, seen(['OTHER'], left), day(LIFE.forgetDays + 1)).remove, [pickMark('X#sku:1')]);
  assert.deepEqual(shippedOrders(marks, seen(['OTHER'], left), day(LIFE.voidDays + 1)).remove.sort(), [pickMark('X#sku:1'), voidMark('Y')].sort());
});

test('清理：勾選的時間（UTC）換成台灣時間再跟離開清單的時間比', () => {
  const marks = [{ key: packMark('Z'), at: '2026-12-11 17:00:00' }]; // 台灣 12/12 01:00
  assert.deepEqual(shippedOrders(marks, seen(['OTHER'], { Z: '2026-12-01 09:00' }), '2026-12-15').remove, []); // 照台灣時間是 12/12，還沒滿 3 天
  assert.deepEqual(shippedOrders(marks, seen(['OTHER'], { Z: '2026-12-01 09:00' }), '2026-12-16').remove, [packMark('Z')]);
});

test('門檻的先後：要確認的期間結束前不清勾選（清理照日期比，最短 forgetDays - 1 天）', () => {
  assert.ok((LIFE.forgetDays - 1) * 24 >= LIFE.goneHours);
  assert.ok(LIFE.voidDays >= LIFE.forgetDays);
  assert.ok(LIFE.voidDays >= 60); // 訂單紀錄每次讀約兩個月：讀得到的取消訂單都要還看得出是取消的
});
