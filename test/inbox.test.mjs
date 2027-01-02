// js/inbox.js：「訂單紀錄」最後一段存在這台電腦；貼上的清單照分頁的標題接在最下面。資料全部是假的。
import test from 'node:test';
import assert from 'node:assert/strict';
import * as db from '../js/db.js';
import * as inbox from '../js/inbox.js';
import { parseSheet } from '../js/sheet.js';

const H = ['撈取時間', '賣場', '訂單編號', '商品名稱'];
const SHEET = [H, ['2026-12-14 09:00', '甲店', 'M1', '洗碗精']];

/** 同步讀到 sheet 之後：回傳 afterRead 的結果、接上去的列、改過的標題 */
async function sync(sheet) {
  const appended = [];
  let header = null;
  const r = await inbox.afterRead(sheet, async (rows) => { appended.push(...rows); }, async (h) => { header = h; });
  return { ...r, appended, header };
}

test('讀到的存起來；沒變就不用重畫', async () => {
  db._reset({});
  const a = await sync(SHEET);
  assert.equal(a.changed, true);
  assert.deepEqual(inbox.current().values, SHEET);
  assert.equal(inbox.current().pending, 0);
  assert.equal((await sync(SHEET)).changed, false);
  assert.equal((await sync([...SHEET, ['2026-12-14 21:00', '甲店', 'M2', '杯子']])).changed, true);
});

test('貼上的：畫面馬上看得到；同步時照分頁的標題順序接在最下面（分頁沒有的欄位加在標題最右邊），撈取時間是貼上的時間、賣場照選的', async () => {
  db._reset({});
  await sync(SHEET);
  const n = inbox.paste([['商品名稱', '訂單編號', '數量'], ['杯墊', 'P1', '2']], '甲店', new Date(Date.UTC(2026, 11, 14, 14, 5)) /* 台灣 22:05 */);
  assert.equal(n, 1);
  const cur = inbox.current();
  assert.equal(cur.pending, 1);
  const p = parseSheet(cur.values, { today: '2026-12-14' });
  assert.deepEqual(p.lines.map((l) => l.order_no), ['P1']); // 貼上的就是甲店最新的一次：M1 不在了
  assert.deepEqual(p.past.map((x) => x.order_no), ['M1']);
  const r = await sync(SHEET);
  assert.deepEqual(r.header, [...H, '數量']); // 分頁沒有「數量」：加在最右邊
  assert.deepEqual(r.appended, [['2026-12-14 22:05', '甲店', 'P1', '杯墊', '2']]);
  assert.equal(inbox.current().pending, 0); // 寫上去了
  assert.equal(inbox.current().values.length, 3);
});

test('分頁是空的（新的表）：貼上的照標準標題寫，連標題一起', async () => {
  db._reset({});
  inbox.paste([['訂單編號', '商品名稱'], ['P1', '杯墊']]);
  const r = await sync([]);
  assert.equal(r.header[1], '訂單編號');
  assert.equal(r.appended[0][1], 'P1');
});

test('解開過的清單會留著；從別處清掉本機資料不會拿到舊的', async () => {
  db._reset({});
  await sync(SHEET);
  assert.ok(inbox.current());
  db._reset({});
  assert.equal(inbox.current(), null);
});

test('舊版貼上、還沒寫上去的清單：更新後照樣接在訂單紀錄下面（撈取時間＝當時貼上的時間）；沒變就不重寫', async () => {
  db._reset({ inbox: [{ id: 1, json: JSON.stringify({ source: 'paste', readAt: '2026-12-14T06:00:00Z', values: [['撈取時間', '訂單編號', '商品名稱'], ['', 'OLD1', '杯子']] }) }] });
  assert.equal(inbox.current().pending, 1);
  const r = await sync(SHEET);
  assert.equal(r.appended.length, 1);
  assert.equal(r.appended[0][H.indexOf('訂單編號')], 'OLD1');
  assert.match(r.appended[0][0], /^2026-12-14 \d\d:00$/);
  const sheet = inbox.current().values; // 下次同步讀回來：分頁多了剛接上去的那列
  assert.equal((await sync(sheet)).changed, false); // 畫面上的一樣（貼上的那列換成分頁讀回來的）
  const before = db.get('inbox', 1).json;
  assert.equal((await sync(sheet)).changed, false);
  assert.equal(db.get('inbox', 1).json, before); // 分頁沒變：不重寫
});

test('舊版存的（讀到的最後一段原樣存著）讀得進來；下次同步壓縮、跟新讀到的接起來，算出來的跟整份一樣', async () => {
  const { fakeLog } = await import('./helpers/fake-orders.mjs');
  const { values, runs } = fakeLog({ days: 6, seed: 3 });
  const cut = runs[30].to + 1;
  const end = runs[50].to + 1;
  db._reset({ inbox: [{ id: 1, json: JSON.stringify({ values: values.slice(0, cut), hash: '1', readAt: '2026-12-04T00:00:00Z', pending: [] }) }] });
  const today = values[end - 1][0].slice(0, 10);
  assert.deepEqual(parseSheet(inbox.current().values, { today }), parseSheet(values.slice(0, cut), { today })); // 更新完還沒同步：照樣看得到
  const tail = [values[0], ...values.slice(cut - 50, end)]; // 這次只讀到最後一段（從舊的最後 50 列開始）
  const r = await inbox.afterRead(tail, async () => {}, async () => {}, { today });
  assert.equal(r.changed, true);
  const all = values.slice(0, end);
  const { rows, ...got } = parseSheet(inbox.current().values, { today });
  const { rows: n, ...want } = parseSheet(all, { today });
  assert.deepEqual(got, want); // 接上了：比這次讀到的更早的訂單也在
  assert.ok(rows < n / 2);
});
