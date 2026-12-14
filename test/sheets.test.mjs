// js/cloud/sheets.js 讀寫 SCHEMA 以外分頁的方式（不打真的 API：攔 fetch 看送出去的請求）。
import test from 'node:test';
import assert from 'node:assert/strict';
import { Spreadsheet } from '../js/cloud/sheets.js';
import { ARCHIVE_TAB, PACK_LOG_TAB } from '../js/config.js';

function fakeFetch(oldValues) {
  const calls = [];
  globalThis.fetch = async (url, opt = {}) => {
    calls.push({ url: decodeURIComponent(url), method: opt.method ?? 'GET', body: opt.body ? JSON.parse(opt.body) : null });
    const json = (opt.method ?? 'GET') === 'GET' ? { values: oldValues } : {};
    return { ok: true, status: 200, json: async () => json };
  };
  return calls;
}

test('訂單紀錄只讀最後一段：先問有幾列，讀標題＋最後 n 列；那段資料不夠就往前再讀，讀到第 2 列為止', async () => {
  const calls = [];
  const pages = [
    { sheets: [{ properties: { sheetId: ARCHIVE_TAB.sheetId, gridProperties: { rowCount: 2500 } } }] },
    { valueRanges: [{ values: [['訂單編號']] }, { values: [['A9']] }] }, // 1501:2500 只有一列（下面是空的格子）
    { valueRanges: [{ values: [['A2'], ['A3']] }] }, // 501:1500
    { valueRanges: [{ values: [['A1']] }] }, // 2:500
  ];
  globalThis.fetch = async (url) => { calls.push(decodeURIComponent(url)); return { ok: true, status: 200, json: async () => pages.shift() }; };
  const s = new Spreadsheet('ID', { [ARCHIVE_TAB.sheetId]: '訂單紀錄' });
  const v = await s.readTail('T', ARCHIVE_TAB, 1000);
  assert.deepEqual(v, [['訂單編號'], ['A1'], ['A2'], ['A3'], ['A9']]);
  assert.match(calls[1], /'訂單紀錄'!1:1.*'訂單紀錄'!1501:2500/);
  assert.match(calls[2], /'訂單紀錄'!501:1500/);
  assert.doesNotMatch(calls[2], /!1:1/); // 標題只讀一次
  assert.match(calls[3], /'訂單紀錄'!2:500/);
  assert.equal(calls.length, 4);
});

test('包貨紀錄接在最下面；沒有東西就不打 API', async () => {
  const calls = fakeFetch([]);
  const s = new Spreadsheet('ID', { [PACK_LOG_TAB.sheetId]: '包貨紀錄' });
  await s.appendRows('T', PACK_LOG_TAB, []);
  assert.equal(calls.length, 0);
  await s.appendRows('T', PACK_LOG_TAB, [['A1', '2026-12-15 10:00', '2026-12-18 09:00']]);
  assert.match(calls[0].url, /'包貨紀錄':append\?valueInputOption=RAW&insertDataOption=INSERT_ROWS/);
});

test('訂單紀錄只有標題列：照樣讀到標題（不是「缺欄位」）', async () => {
  const pages = [
    { sheets: [{ properties: { sheetId: ARCHIVE_TAB.sheetId, gridProperties: { rowCount: 1 } } }] },
    { values: [['撈取時間', '訂單編號', '商品名稱']] },
  ];
  globalThis.fetch = async () => ({ ok: true, status: 200, json: async () => pages.shift() });
  const s = new Spreadsheet('ID', { [ARCHIVE_TAB.sheetId]: '訂單紀錄' });
  assert.deepEqual(await s.readTail('T', ARCHIVE_TAB), [['撈取時間', '訂單編號', '商品名稱']]);
});
