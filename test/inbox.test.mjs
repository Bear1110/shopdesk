// js/inbox.js：貼上的清單什麼時候寫進試算表、什麼時候以 AI agent 的為準。資料全部是假的。
import test from 'node:test';
import assert from 'node:assert/strict';
import * as db from '../js/db.js';
import * as inbox from '../js/inbox.js';
import { HEADER_ROW } from '../js/orders.js';

const H = ['訂單編號', '商品名稱'];
const AGENT = [H, ['M1', '洗碗精']];
const AGENT_NEW = [H, ['M2', '杯子']];
const PASTED = [H, ['P1', '杯墊']];

/** 同步讀到 sheet 之後：回傳 afterRead 的結果和有沒有寫上去 */
async function sync(sheet) {
  const writes = [];
  const r = await inbox.afterRead(sheet, async (v) => { writes.push(v); });
  return { ...r, wrote: writes[0] ?? null };
}

test('貼上的換成標準欄位；分頁沒變過就寫上去，寫完就是試算表的內容、不算作廢', async () => {
  db._reset({});
  await sync(AGENT);
  inbox.paste(PASTED);
  const box = inbox.current();
  assert.equal(box.source, 'paste');
  assert.deepEqual(box.values[0], HEADER_ROW); // 標準欄位：AI agent 照著寫的第一列不會被換掉
  const r = await sync(AGENT);
  assert.deepEqual(r.wrote, box.values);
  assert.deepEqual([r.changed, r.dropped], [true, false]);
  assert.equal(inbox.current().source, 'sheet');
  assert.equal((await sync(box.values)).wrote, null); // 寫過了，不再寫
});

test('貼上之後 AI agent 寫了新的：以分頁為準，貼上的作廢並回報', async () => {
  db._reset({});
  await sync(AGENT);
  inbox.paste(PASTED);
  const r = await sync(AGENT_NEW);
  assert.equal(r.wrote, null);
  assert.equal(r.dropped, true);
  assert.deepEqual(inbox.current().values, AGENT_NEW);
});

test('沒登入時貼的（從來沒讀過分頁）：分頁是空的才寫，有東西就以分頁為準', async () => {
  db._reset({});
  inbox.paste(PASTED);
  assert.notEqual((await sync([HEADER_ROW])).wrote, null);
  db._reset({});
  inbox.paste(PASTED);
  assert.equal((await sync(AGENT)).dropped, true);
});

test('尾巴的空格子不算內容不同', async () => {
  db._reset({});
  await sync([['a', 'b', ''], ['1', '', ''], []]);
  assert.equal((await sync([['a', 'b'], ['1']])).changed, false); // 試算表讀回來的樣子：同一份
});

test('解開過的清單會留著；從別處清掉本機資料不會拿到舊的', async () => {
  db._reset({});
  await sync(AGENT);
  assert.equal(inbox.current(), inbox.current()); // 同一份，沒有再解一次
  db._reset({});
  assert.equal(inbox.current(), null);
});
