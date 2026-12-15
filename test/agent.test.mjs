// 給 AI agent 的東西（js/agent.js）：指令、撈取時間、哪一次沒進來。
import test from 'node:test';
import assert from 'node:assert/strict';
import { agentPrompt, parseTimes, missedRun, AGENT_PROMPT_VERSION } from '../js/agent.js';
import { HEADER_ROW } from '../js/sheet.js';
import { runTime } from '../js/time.js';

test('給 AI agent 的指令：兩個分頁都寫，訂單紀錄只能往下加', async () => {
  const p = agentPrompt({ sheetUrl: 'https://example.com/s', archiveTab: '訂單紀錄' });
  assert.match(p, /接在「訂單紀錄」的最下面/);
  assert.match(p, /不要清掉、不要改、不要刪/);
  assert.match(p, /「訂單狀態」選「全部」/); // 已處理（按了安排出貨）的也要撈，不然會不見
  assert.doesNotMatch(p, /待出貨」分頁/); // 舊的清掉重寫分頁不用了
  // 「全部」清單會漏顯示：先對筆數、從分組補，還對不上整批不寫（少寫的會被當成「不在清單上了」）
  assert.match(p, /核對筆數/);
  assert.match(p, /建議明天內出貨/);
  assert.match(p, /整批都不要寫/);
  assert.match(p, /看不到筆數就跳過核對/); // 不然看不到筆數的賣場會永遠不寫
  // 指令的步驟改了：AGENT_PROMPT_VERSION 要加一（history.promptOutdated 照這個提醒重新複製給 AI agent），再把這裡換成新的版本和指紋
  const { createHash } = await import('node:crypto');
  const fingerprint = createHash('sha1').update(p).digest('hex').slice(0, 12);
  assert.deepEqual([AGENT_PROMPT_VERSION, fingerprint], [2, '00caef67b1f6'], '指令改了：AGENT_PROMPT_VERSION 加一，再更新這裡的版本和指紋');
});

test('撈取時間：認得好幾種寫法、排好去重；指令照排的時間寫', async () => {
  assert.deepEqual(parseTimes('21:00, 9:00 15：30 25:00 9:00'), ['09:00', '15:30', '21:00']);
  assert.match(agentPrompt({ archiveTab: '訂單紀錄', times: ['09:00', '15:00'] }), /^每天 09:00、15:00 幫我做這件事（每個時間各做一次/);
  assert.match(agentPrompt({ archiveTab: '訂單紀錄' }), /^每天 09:00 幫我做這件事：/);
});

test('排定的那次還沒進來：過了一小時、最新一次比它早才算（同一次撈取差幾分鐘不算）；可能是昨天的', async () => {
  const at = (tw) => new Date(runTime(tw));
  const times = ['09:00', '15:00'];
  assert.equal(missedRun('2026-12-14 09:02', times, at('2026-12-14 16:30')), '2026-12-14 15:00');
  assert.equal(missedRun('2026-12-14 09:02', times, at('2026-12-14 15:40')), ''); // 15:00 那次還沒過一小時
  assert.equal(missedRun('2026-12-14 14:45', times, at('2026-12-14 16:30')), ''); // 提早幾分鐘跑的也算那一次
  assert.equal(missedRun('2026-12-13 15:01', times, at('2026-12-14 08:00')), ''); // 今天 09:00 還沒到：看昨天 15:00，有進來
  assert.equal(missedRun('2026-12-13 09:00', times, at('2026-12-14 08:00')), '2026-12-13 15:00');
});

test('給 AI agent 的指令：試算表網址、分頁名稱、每個欄位、賣場都有寫', () => {
  const p = agentPrompt({ sheetUrl: 'https://example.com/s', archiveTab: '訂單紀錄' });
  assert.match(p, /https:\/\/example\.com\/s/);
  assert.match(p, /「訂單紀錄」分頁/);
  for (const h of HEADER_ROW) assert.match(p, new RegExp(h)); // 每個欄位都有說明
  assert.match(p, /賣場/);
});
