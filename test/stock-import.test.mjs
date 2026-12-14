// js/stock-import.js：舊盤點表、AI 回覆 → 匯入計畫。資料全部是假的（照舊表的版面）。
import test from 'node:test';
import assert from 'node:assert/strict';
import { planFromStockSheet, planFromAI, planSummary, qtyCell, money, sameKey } from '../js/stock-import.js';
import { FORMAT } from '../js/aiimport.js';

const CSV = [
  ',,,賣價($),賣價($),,,,,,',
  ',條碼,品牌,所有拍賣,所有商城,,拍賣價(參考用  ) ,2026-8月,2026-9月,使用期,2026-10月,2026-11月',
  '方程式,,,沒開發票,有開發票,,,,,,,',
  '舉例,XXXX,Kimcco,,,美麗的文具,,,,2023-05,,',
  ',111,Woody,賣價不變,賣價不變,軟木杯墊,99,50,40,2027-03,35,30',
  ',,Woody,目前沒賣,目前沒賣,"木湯匙 (大, 胡桃木)",,5,5,,5,5',
  ',,Kiln,$390,$420,馬克杯 霧白,,10,8,,8,68部分過期',
  ',,Kiln,目前沒賣,目前沒賣,停產杯,,3,0,,0,0',
  ',,Kiln,上架通知,上架通知,壞掉的,,1,1,,1,外盒瑕疵',
].join('\n');

test('數量格、價格格', () => {
  assert.deepEqual(qtyCell('68部分過期'), { qty: 68, note: '部分過期' });
  assert.deepEqual(qtyCell('外盒瑕疵'), { qty: null, note: '外盒瑕疵' });
  assert.equal(qtyCell(''), null);
  assert.equal(money('$1,250'), 1250);
  assert.equal(money('賣價不變'), null);
});

test('舊盤點表：範例列跳過、最後一個月是庫存、使用期變到期日、價格和狀態、寫了字的標待查、推估銷量', () => {
  const { plan, months, skipped } = planFromStockSheet('﻿' + CSV);
  assert.deepEqual(months, ['2026-08', '2026-09', '2026-10', '2026-11']);
  assert.deepEqual(plan.map((x) => x.product.name), ['軟木杯墊', '木湯匙 (大, 胡桃木)', '馬克杯 霧白', '停產杯', '壞掉的']);
  const [cork, spoon, mug, gone] = plan;
  assert.deepEqual([cork.product.price_auction, cork.product.barcode, cork.product.status], [99, '111', '在賣']); // 賣價不變 → 參考價
  assert.deepEqual(cork.lots, [{ location: '', qty: 30, expiry: '2027-03', condition: '', cost: null, note: '' }]);
  assert.equal(cork.movedAt.slice(0, 7), '2026-11');
  assert.equal(cork.monthlyOut, Math.round((20 / 6) * 10) / 10);
  assert.equal(spoon.product.status, '暫停'); // 目前沒賣、還有庫存
  assert.equal(gone.product.status, '不賣了'); // 目前沒賣、沒庫存
  assert.deepEqual(gone.lots, []);
  assert.deepEqual([mug.product.price_auction, mug.product.price_mall], [390, 420]);
  assert.deepEqual([mug.lots[0].qty, mug.lots[0].condition, mug.lots[0].note], [68, '待查', '舊表：部分過期']);
  assert.equal(skipped.length, 1);
  assert.match(skipped[0], /壞掉的.*外盒瑕疵/);
  assert.throws(() => planFromStockSheet('a,b\n1,2'), /標題列/);
});

test('AI 回覆：容許說明文字、數量 0 的批不收、沒名稱的跳過；摘要分出新的和已經有的', () => {
  const plan = planFromAI(`好的：\n\`\`\`json\n${JSON.stringify({ format: FORMAT, products: [
    { brand: 'Kiln', name: '馬克杯', spec: '霧白', price_auction: '390', lots: [{ location: 'A倉', qty: 5, expiry: '2027-01' }, { location: '家裡', qty: 0 }] },
    { brand: 'X', name: '' },
  ] })}\n\`\`\``);
  assert.equal(plan.length, 1);
  assert.equal(plan[0].product.price_auction, 390);
  assert.deepEqual(plan[0].lots.map((l) => l.location), ['A倉']);
  const s = planSummary(plan, [{ brand: 'kiln', name: '馬克杯 ', spec: '霧白' }]);
  assert.deepEqual([s.fresh, s.update], [0, 1]);
  assert.equal(sameKey({ brand: 'A', name: 'B c', spec: '' }), sameKey({ brand: 'a', name: 'bc', spec: '' }));
});
