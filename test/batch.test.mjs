// js/batch.js：揀貨批次存在 marks／settings、結束後同步時寫進揀貨紀錄、揀貨中新進來的訂單。資料全部是假的。
import test from 'node:test';
import assert from 'node:assert/strict';
import * as db from '../js/db.js';
import * as batch from '../js/batch.js';
import * as logs from '../js/logs.js';
import { PICK_LOG_TAB } from '../js/config.js';
import { pickMark, lineKey } from '../js/keys.js';

const L = (order_no, product, qty = 1) => ({ order_no, product, variant: '', sku: '', option_id: '', qty, ship_by: '' });
const marksOf = () => new Set(db.all('marks').map((m) => m.key));
const today = db.today();

test('開始：這一刻還要揀的訂單變成這批；兩台同時開始會合在一起；結束後揀貨紀錄排隊、同步時寫上去、成功才刪', async () => {
  db._reset({});
  const lines = [L('A1', '杯子', 2), L('A2', '杯墊')];
  const r = batch.start(lines, marksOf(), { today });
  assert.deepEqual(r, { no: `${today} 第 1 批`, count: 2 });
  let b = batch.current(marksOf());
  assert.deepEqual([...b.orders].sort(), ['A1', 'A2']);
  db.insert('marks', { key: 'batch:B9', at: db.nowSQL() }); // 別台裝置同時開始、同步進來
  assert.ok(batch.current(marksOf()).orders.has('B9'));

  db.insert('marks', { key: pickMark(lineKey(lines[0])), at: db.nowSQL() }); // 揀好 A1
  b = batch.current(marksOf());
  batch.end(b, lines, marksOf());
  assert.equal(batch.current(marksOf()), null);
  assert.equal([...marksOf()].filter((k) => k.startsWith('batch:')).length, 0);

  await assert.rejects(logs.flush(async () => { throw new Error('斷線'); }));
  assert.equal(db.count('pending_log'), 1); // 失敗留著
  const sent = [];
  assert.equal(await logs.flush(async (tab, rows) => { sent.push([tab, rows]); }), true);
  assert.equal(sent.length, 1);
  assert.equal(sent[0][0], PICK_LOG_TAB);
  assert.deepEqual(sent[0][1][0].slice(3, 7), [2, 3, 2, 'A2']); // 2 筆、3 件、揀好 2、A2 沒揀完
  assert.equal(await logs.flush(async () => sent.push('again')), false); // 寫過就刪了
  assert.equal(batch.start(lines, marksOf(), { today }).no, `${today} 第 2 批`); // 沒揀完的 A2 進下一批
});

test('開始：只選幾筆（only）時這批只有那幾筆；已經包好、揀好的選了也不算', () => {
  db._reset({});
  const lines = [L('A1', '杯子'), L('A2', '杯墊'), L('A3', '碗')];
  db.insert('marks', { key: pickMark(lineKey(lines[2])), at: db.nowSQL() }); // A3 揀好了
  assert.equal(batch.start(lines, marksOf(), { today, only: new Set(['A1', 'A3']) }).count, 1);
  assert.deepEqual([...batch.current(marksOf()).orders], ['A1']);
  assert.equal(batch.start(lines, marksOf(), { today, only: new Set(['A3']) }), null); // 沒東西可揀
});

test('揀貨中新進來的訂單：開網頁後第一次只記下來，之後新增的才算', () => {
  db._reset({});
  const lines = [L('A1', '杯子')];
  batch.start(lines, marksOf(), { today });
  assert.equal(batch.arrivals([...lines, L('N1', '杯墊')]), 0);
  assert.equal(batch.arrivals([...lines, L('N1', '杯墊'), L('N2', '碗')]), 1);
});

test('取消這批：不記揀貨紀錄、清掉批次和這批沒包好的揀貨勾；包好的不動、別批的不動', () => {
  db._reset({});
  const lines = [L('A1', '杯子'), L('A2', '杯墊'), L('C3', '碗')];
  batch.start(lines.slice(0, 2), marksOf(), { today });
  for (const l of lines) db.insert('marks', { key: pickMark(lineKey(l)), at: db.nowSQL() });
  db.insert('marks', { key: 'pack:A2', at: db.nowSQL() });
  const before = db.all('pending_log').length;
  const n = batch.cancel(batch.current(marksOf()), marksOf());
  assert.equal(n, 1); // 只拿掉 A1 的（A2 包好了、C3 不在這批）
  assert.equal(batch.current(marksOf()), null);
  assert.deepEqual([...marksOf()].sort(), ['pack:A2', pickMark(lineKey(lines[1])), pickMark(lineKey(lines[2]))].sort());
  assert.equal(db.all('pending_log').length, before);
});

test('取消這批：這批開始前就揀好的（上一批沒揀完留下的勾）不動，只拿掉這批開始後打的', () => {
  db._reset({});
  const lines = [{ order_no: 'A1', product: 'x', variant: '1', qty: 1 }, { order_no: 'A1', product: 'y', variant: '1', qty: 1 }];
  db.insert('marks', { key: pickMark(lineKey(lines[0])), at: '2026-12-23 01:00:00' }); // 上一批（台灣 09:00）揀好的
  batch.start(lines, marksOf(), { today: db.today() });
  db.insert('marks', { key: pickMark(lineKey(lines[1])), at: db.nowSQL() });
  assert.equal(batch.cancel(batch.current(marksOf()), marksOf()), 1);
  assert.deepEqual([...marksOf()], [pickMark(lineKey(lines[0]))]);
});

test('遺留的批次：前幾天開始還沒結束的要提醒，今天開始的不用', () => {
  assert.equal(batch.isStale({ started_at: '2026-12-23 15:00' }, '2026-12-24'), true);
  assert.equal(batch.isStale({ started_at: '2026-12-24 09:00' }, '2026-12-24'), false);
  assert.equal(batch.isStale(null, '2026-12-24'), false);
});

test('揀貨的問題：記下來、改、清掉；結束或取消這批時一起清掉', () => {
  db._reset({});
  const lines = [L('A1', '杯子')];
  batch.start(lines, marksOf(), { today });
  batch.setIssue('杯子｜', { kind: 'partial', got: 1 });
  batch.setIssue('碗｜', { kind: 'missing' });
  assert.deepEqual(batch.issues(), { '杯子｜': { kind: 'partial', got: 1 }, '碗｜': { kind: 'missing' } });
  batch.setIssue('碗｜', null);
  assert.deepEqual(Object.keys(batch.issues()), ['杯子｜']);
  batch.cancel(batch.current(marksOf()), marksOf());
  assert.deepEqual(batch.issues(), {});
  batch.start(lines, marksOf(), { today });
  batch.setIssue('杯子｜', { kind: 'nostock' });
  batch.end(batch.current(marksOf()), lines, marksOf());
  assert.deepEqual(batch.issues(), {});
});

test('揀貨中新進來同一個商品：sameItemsInNext 找出來（沒在這批的商品不算），addOrders 整筆加進這批、重複加不會多記', async () => {
  const { pickList, sameItemsInNext, batchSplit } = await import('../js/orders.js');
  db._reset({});
  const lines = [L('A1', '杯子', 2), L('A2', '杯墊')];
  batch.start(lines, marksOf(), { today });
  // 開始之後才進來：B1 也要杯子（還有一個碗）、B2 只要碗
  const all = [...lines, L('B1', '杯子', 3), L('B1', '碗'), L('B2', '碗')];
  const split = () => batchSplit(all, marksOf(), batch.current(marksOf()).orders);
  const picks = pickList(split().batch);
  const more = sameItemsInNext(picks, split().next);
  assert.deepEqual([...more.keys()], [picks.find((p) => p.product === '杯子').key]);
  assert.deepEqual(more.get(picks.find((p) => p.product === '杯子').key), { units: 3, orders: ['B1'] });

  assert.equal(batch.addOrders(['B1'], marksOf()), 1);
  assert.equal(batch.addOrders(['B1'], marksOf()), 0, '已經在這批的不重複記');
  assert.deepEqual([...batch.current(marksOf()).orders].sort(), ['A1', 'A2', 'B1']);
  assert.deepEqual(split().next.map((l) => l.order_no), ['B2'], 'B1 整筆（含碗）進這批，只剩 B2 在下一批');
  assert.equal(pickList(split().batch).find((p) => p.product === '杯子').qty, 5);
  assert.equal(sameItemsInNext(pickList(split().batch), split().next).size, 1, '碗現在也在這批，B2 的碗會被問');
});
