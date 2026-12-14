// js/cloud/sheets.js 寫「待出貨」分頁的方式（不打真的 API：攔 fetch 看送出去的請求）。
import test from 'node:test';
import assert from 'node:assert/strict';
import { Spreadsheet } from '../js/cloud/sheets.js';
import { INBOX_TAB, PACK_LOG_TAB } from '../js/config.js';

function fakeFetch(oldValues) {
  const calls = [];
  globalThis.fetch = async (url, opt = {}) => {
    calls.push({ url: decodeURIComponent(url), method: opt.method ?? 'GET', body: opt.body ? JSON.parse(opt.body) : null });
    const json = (opt.method ?? 'GET') === 'GET' ? { values: oldValues } : {};
    return { ok: true, status: 200, json: async () => json };
  };
  return calls;
}

test('貼上的清單整份換掉待出貨分頁：先寫（舊的比較寬就補空白），再清掉多出來的列；不用先讀', async () => {
  const calls = fakeFetch([]);
  const s = new Spreadsheet('ID', { [INBOX_TAB.sheetId]: '蝦皮待出貨' });
  await s.replaceTab('T', INBOX_TAB, [['訂單編號', '商品名稱'], ['A1', '杯子']], [['a', 'b', 'c'], ['1', '2', '3'], ['4', '5', '6']]);
  const [write, clear] = calls;
  assert.equal(calls.length, 2);
  assert.match(write.url, /values:batchUpdate/);
  assert.equal(write.body.data[0].range, "'蝦皮待出貨'!A1");
  assert.deepEqual(write.body.data[0].values, [['訂單編號', '商品名稱', ''], ['A1', '杯子', '']]);
  assert.deepEqual(clear.body.ranges, ["'蝦皮待出貨'!3:3"]);
});

test('包貨紀錄接在最下面；沒有東西就不打 API', async () => {
  const calls = fakeFetch([]);
  const s = new Spreadsheet('ID', { [PACK_LOG_TAB.sheetId]: '包貨紀錄' });
  await s.appendRows('T', PACK_LOG_TAB, []);
  assert.equal(calls.length, 0);
  await s.appendRows('T', PACK_LOG_TAB, [['A1', '2026-12-15 10:00', '2026-12-18 09:00']]);
  assert.match(calls[0].url, /'包貨紀錄':append\?valueInputOption=RAW&insertDataOption=INSERT_ROWS/);
});
