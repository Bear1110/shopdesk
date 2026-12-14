// js/batch.js：揀貨批次存在 marks／settings、結束後同步時寫進揀貨紀錄、揀貨中新進來的訂單。資料全部是假的。
import test from 'node:test';
import assert from 'node:assert/strict';
import * as db from '../js/db.js';
import * as batch from '../js/batch.js';
import { PICK_LOG_TAB } from '../js/config.js';
import { pickMark, lineKey } from '../js/orders.js';

const L = (order_no, product, qty = 1) => ({ order_no, product, variant: '', sku: '', option_id: '', qty, ship_by: '' });
const marksOf = () => new Set(db.all('marks').map((m) => m.key));
const today = db.today();

test('開始：這一刻還要揀的訂單變成這批；兩台同時開始會合在一起；結束後揀貨紀錄同步時寫上去、成功才刪', async () => {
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

  await assert.rejects(batch.afterRead(lines, async () => { throw new Error('斷線'); }));
  const sent = [];
  const res = await batch.afterRead(lines, async (tab, rows) => { sent.push([tab, rows]); });
  assert.equal(res.changed, true);
  assert.equal(sent.length, 1);
  assert.equal(sent[0][0], PICK_LOG_TAB);
  assert.deepEqual(sent[0][1][0].slice(3, 7), [2, 3, 2, 'A2']); // 2 筆、3 件、揀好 2、A2 沒揀完
  assert.equal((await batch.afterRead(lines, async () => sent.push('again'))).changed, false); // 寫過就刪了
  assert.equal(batch.start(lines, marksOf(), { today }).no, `${today} 第 2 批`); // 沒揀完的 A2 進下一批
});

test('揀貨中新進來的訂單：開網頁後第一次只記下來，之後新增的才算', async () => {
  db._reset({});
  const lines = [L('A1', '杯子')];
  batch.start(lines, marksOf(), { today });
  assert.equal((await batch.afterRead([...lines, L('N1', '杯墊')], async () => {})).arrived, 0);
  assert.equal((await batch.afterRead([...lines, L('N1', '杯墊'), L('N2', '碗')], async () => {})).arrived, 1);
});
