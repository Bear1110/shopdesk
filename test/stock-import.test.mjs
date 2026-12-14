// js/stock-import.js：AI 回覆 → 匯入計畫。資料全部是假的。
import test from 'node:test';
import assert from 'node:assert/strict';
import { planFromAI, planSummary, sameKey } from '../js/stock-import.js';
import { FORMAT } from '../js/aiimport.js';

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
