import { test } from 'node:test';
import assert from 'node:assert/strict';
import { requestNo, draftItems, progress, agentPrompt } from '../js/reprice-rules.js';

const FAIRY = { id: 1, brand: 'Fairy', name: '洗碗精', spec: '檸檬320ml', price_auction: 349, price_mall: 359, shopee: 'opt:111,Fairy洗碗精｜檸檬' };
const CUP = { id: 2, brand: 'Woody', name: '軟木杯墊', spec: '', price_auction: 0, price_mall: 0, shopee: '' };

test('requestNo：申請的台灣時間 → 月日-時分秒；這台已經有同一個號加 -2、-3', () => {
  assert.equal(requestNo('2026-12-18 14:32', '05'), '1218-143205');
  assert.equal(requestNo('2026-12-18 14:32', '5'), '1218-143205');
  assert.equal(requestNo('2026-12-18 14:32', '05', new Set(['1218-143205'])), '1218-143205-2');
  assert.equal(requestNo('2026-12-18 14:32', '05', new Set(['1218-143205', '1218-143205-2'])), '1218-143205-3');
});

test('draftItems：空白的不改、一個賣場一項、記申請時的價格；$ 和逗號拿掉', () => {
  const items = draftItems([
    { product: FAIRY, targets: { price_auction: '$399', price_mall: '' } },
    { product: CUP, targets: { price_auction: '1,200', price_mall: '150' } },
  ]);
  assert.deepEqual(items, [
    { product_id: 1, field: 'price_auction', old: 349, target: 399 },
    { product_id: 2, field: 'price_auction', old: 0, target: 1200 },
    { product_id: 2, field: 'price_mall', old: 0, target: 150 },
  ]);
});

test('draftItems：都沒填、填 0 或不是數字的擋下來', () => {
  assert.throws(() => draftItems([{ product: FAIRY, targets: {} }]), /至少填一個/);
  assert.throws(() => draftItems([]), /至少填一個/);
  assert.throws(() => draftItems([{ product: FAIRY, targets: { price_mall: '0' } }]), /大於 0/);
  assert.throws(() => draftItems([{ product: FAIRY, targets: { price_auction: '三百' } }]), /大於 0/);
});

test('progress：勾了幾項', () => {
  assert.deepEqual(progress([{ result: 'done' }, { result: '' }, { result: 'skip' }]), { total: 3, done: 1 });
});

test('agentPrompt：單號、說明、每項寫賣場、選項ID、現在 → 改成；沒選項ID、刪掉的商品也寫清楚', () => {
  const items = [
    { product_id: 1, field: 'price_auction', old: 349, target: 399 },
    { product_id: 2, field: 'price_mall', old: 0, target: 150 },
    { product_id: 9, field: 'price_auction', old: 10, target: 20 },
  ];
  const text = agentPrompt({ no: '1218-1432', note: '廠商漲價' }, items, new Map([[1, FAIRY], [2, CUP]]));
  assert.match(text, /調價申請 1218-1432/);
  assert.match(text, /申請的人說：廠商漲價/);
  assert.match(text, /1\. 【拍賣】Fairy 洗碗精 檸檬320ml｜蝦皮選項ID 111｜現在 \$349 → 改成 \$399/);
  assert.match(text, /2\. 【商城】Woody 軟木杯墊｜沒有選項ID，用名稱和規格找｜現在 （我們沒記） → 改成 \$150/);
  assert.match(text, /3\. 【拍賣】（這個商品已經刪掉了）/);
  assert.doesNotMatch(text, /\n\n\n/);
  assert.doesNotMatch(agentPrompt({ no: 'x', note: '' }, items, new Map()), /申請的人說/);
});
