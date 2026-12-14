// js/inbox.js：貼上的清單什麼時候寫進試算表、什麼時候以 Muse 的為準。資料全部是假的。
import test from 'node:test';
import assert from 'node:assert/strict';
import * as db from '../js/db.js';
import * as inbox from '../js/inbox.js';

const H = ['訂單編號', '商品名稱'];
const MUSE = [H, ['M1', '洗碗精']];
const MUSE_NEW = [H, ['M2', '杯子']];
const PASTED = [H, ['P1', '杯墊']];

test('貼上之後分頁沒變過：寫上去，寫完就是試算表的內容', () => {
  db._reset({});
  inbox.receive(MUSE);
  inbox.paste(PASTED);
  assert.equal(inbox.current().push, true);
  assert.deepEqual(inbox.toPush(MUSE), PASTED);
  assert.equal(inbox.receive(PASTED), true);
  assert.equal(inbox.current().source, 'sheet');
  assert.equal(inbox.toPush(PASTED), null); // 寫過了，不再寫
});

test('貼上之後 Muse 寫了新的：以分頁為準，貼上的作廢', () => {
  db._reset({});
  inbox.receive(MUSE);
  inbox.paste(PASTED);
  assert.equal(inbox.toPush(MUSE_NEW), null);
  inbox.receive(MUSE_NEW);
  assert.deepEqual(inbox.current().values, MUSE_NEW);
});

test('沒登入時貼的（從來沒讀過分頁）：分頁是空的才寫，有東西就以分頁為準', () => {
  db._reset({});
  inbox.paste(PASTED);
  assert.deepEqual(inbox.toPush([H]), PASTED);
  assert.deepEqual(inbox.toPush([]), PASTED);
  assert.equal(inbox.toPush(MUSE), null);
});
