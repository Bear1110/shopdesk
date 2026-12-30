// 退回包裹（js/returns.js）：AI agent 寫的兩個分頁 → 畫面要的清單。資料都是假的。
import test from 'node:test';
import assert from 'node:assert/strict';
import { returnsList, lastChecks, countReturns, kindOf, sortable, shortWhen, matchShop, LIST_COLS, CHECK_COLS, orderLinks } from '../js/returns.js';

const HEAD = Object.values(LIST_COLS);
const row = (o) => HEAD.map((h) => o[h] ?? '');
const TODAY = '2027-01-10';

test('退回包裹：分成到門市待取回、要處理、留意、不用處理，期限快到、過了會標出來', () => {
  const list = returnsList([HEAD,
    row({ 最後檢查時間: '2027-01-10 09:00', 賣場: '甲店', 訂單編號: 'R1', 商品名稱: '杯墊', 需要賣家做什麼: '不需處理' }),
    row({ 最後檢查時間: '2027-01-10 09:00', 賣場: '甲店', 訂單編號: 'R2', 商品名稱: '湯匙', '最晚取件/處理期限': '2027-01-20（爭議期限）', 需要賣家做什麼: '暫不需處理，留意爭議期限' }),
    row({ 最後檢查時間: '2027-01-10 09:00', 賣場: '乙店', 訂單編號: 'R3', 商品名稱: '洗碗精', '最晚取件/處理期限': '2027-01-09', 需要賣家做什麼: '提出申訴' }),
    row({ 最後檢查時間: '2027-01-10 09:00', 賣場: '乙店', 訂單編號: 'R4', 商品名稱: '護唇膏', 已到門市待取回: '是', 取件門市: '測試門市', 取件驗證碼: '1234', '最晚取件/處理期限': '2027/1/12', 需要賣家做什麼: '到門市取回' }),
    ['', '', ''],
  ], TODAY);
  assert.deepEqual(list.map((r) => [r.orderNo, r.kind, r.due, r.urgency]), [
    ['R4', 'pickup', '2027-01-12', 'soon'],
    ['R3', 'action', '2027-01-09', 'late'],
    ['R2', 'watch', '2027-01-20', ''],
    ['R1', 'done', '', ''],
  ]);
  assert.deepEqual(countReturns(list), { pickup: 1, action: 1, watch: 1, done: 1, todo: 2, late: 1 });
});

test('退回包裹：同一筆只留最後檢查的；欄位順序換了也讀得到；不用處理的過期不算', () => {
  const head = [...HEAD].reverse();
  const r = (o) => head.map((h) => o[h] ?? '');
  const list = returnsList([head,
    r({ 最後檢查時間: '2027/01/09 10:00', 賣場: '甲店', 訂單編號: 'R1', 商品名稱: '杯墊', 需要賣家做什麼: '到門市取回', 已到門市待取回: '是' }),
    r({ 最後檢查時間: '2027/01/10 10:00', 賣場: '甲店', 訂單編號: 'R1', 商品名稱: '杯墊', 需要賣家做什麼: '不需處理', '最晚取件/處理期限': '2027-01-01（已逾期）' }),
  ], TODAY);
  assert.deepEqual(list.map((x) => [x.orderNo, x.kind, x.urgency]), [['R1', 'done', '']]);
  assert.equal(returnsList(undefined, TODAY).length, 0, '分頁還沒有：空的');
  assert.equal(kindOf({ atStore: '否', todo: '' }), 'done');
  for (const todo of ['無', '否', '-', 'N/A', '已處理完成', '完成']) assert.equal(kindOf({ todo }), 'done', todo);
  assert.equal(kindOf({ todo: '到門市取回' }), 'action');
});

test('退回包裹的時間：時沒補零也比得對，畫面寫短的', () => {
  assert.ok(sortable('2027/1/10 10:00:00') > sortable('2027/1/10 9:00:00'));
  assert.equal(sortable('2027-01-10T09:05:00+08:00'), '2027-01-10 09:05');
  assert.equal(shortWhen('2027/1/5 9:00'), '01/05 09:00');
  const list = returnsList([HEAD,
    row({ 最後檢查時間: '2027/1/10 10:00:00', 賣場: '甲店', 訂單編號: 'R1', 商品名稱: '杯墊', 需要賣家做什麼: '不需處理' }),
    row({ 最後檢查時間: '2027/1/10 9:00:00', 賣場: '甲店', 訂單編號: 'R1', 商品名稱: '杯墊', 已到門市待取回: '是' }),
  ], TODAY);
  assert.deepEqual(list.map((r) => r.kind), ['done'], '10 點那次比 9 點新');
});

test('退回包裹的賣場名對到訂單紀錄的全名（顏色、簡稱才一樣）', () => {
  const names = ['Happy Shop Select｜美妝・生活', '小熊雜貨 Bear Mart｜日用品'];
  assert.equal(matchShop('Happy Shop（拍賣）', names), names[0]);
  assert.equal(matchShop('小熊雜貨（商城）', names), names[1]);
  assert.equal(matchShop(names[1], names), names[1], '一模一樣的直接用');
  assert.equal(matchShop('別家（拍賣）', names), '別家（拍賣）', '對不到：原名（灰色）');
  assert.equal(matchShop('（拍賣）', names), '（拍賣）', '只有括號不亂對');
});

test('退回包裹檢查紀錄：每個賣場只留最後一次', () => {
  const H = Object.values(CHECK_COLS);
  const checks = lastChecks([H,
    ['2027-01-09 10:00', '甲店', 'a', '0', '1', '0', '舊的'],
    ['2027-01-09 10:00', '乙店', 'b', '0', '0', '0', '乙'],
    ['2027-01-10 10:00', '甲店', 'a', '1', '0', '2', '新的'],
  ]);
  assert.deepEqual(checks.map((c) => [c.shop, c.note, c.returning]), [['甲店', '新的', '2'], ['乙店', '乙', '0']]);
});

test('同步讀退回包裹：讀得到就存、讀不到只跳過（不讓同步失敗）、分頁都不在了就清掉', async () => {
  const db = await import('../js/db.js');
  const { readReturns, currentReturns } = await import('../js/returns-sync.js');
  db._reset({});
  const H = Object.values(CHECK_COLS);
  const tabs = { 1: '退回包裹清單', 2: '退回包裹檢查紀錄' };
  const sheet = {
    titles: { ...tabs },
    hasTab(t) { return Object.values(this.titles).includes(t); },
    readTab: async () => [HEAD, row({ 賣場: '甲店', 訂單編號: 'R1', 商品名稱: '杯墊', 已到門市待取回: '是' })],
    readTail: async () => [H, ['2027-01-10 09:00', '甲店', 'a', '1', '0', '0', '']],
  };
  assert.equal(await readReturns({ sheet, token: 't' }), true);
  assert.equal(currentReturns(TODAY).count.pickup, 1);
  assert.equal(await readReturns({ sheet, token: 't' }), false, '沒變不用重存');
  const broken = { ...sheet, titles: { ...tabs }, readTab: async () => { throw new Error('400'); } };
  assert.equal(await readReturns({ sheet: broken, token: 't' }), false, '讀不到：跳過，不丟錯');
  assert.equal(currentReturns(TODAY).count.pickup, 1, '存的還在');
  const gone = { ...sheet, titles: {}, readTab: async () => null };
  assert.equal(await readReturns({ sheet: gone, token: 't' }), true);
  assert.equal(currentReturns(TODAY).has, false, '分頁都不在了：清掉');
});

test('退回包裹：訂單編號對到訂單紀錄的連結，現在清單上的和以前的都找，沒連結的沒有', () => {
  const links = orderLinks({
    lines: [{ order_no: 'A1', link: 'https://x/1' }, { order_no: 'A2', link: '' }],
    past: [{ order_no: 'R1', lines: [{ order_no: 'R1', link: 'https://x/9' }, { order_no: 'R1', link: '' }] }],
  });
  assert.deepEqual([...links].sort(), [['A1', 'https://x/1'], ['R1', 'https://x/9']]);
  assert.equal(orderLinks().size, 0);
});
