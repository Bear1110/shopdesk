// js/history.js：同步讀到清單後記商品集合、把出貨了的包好時間搬去包貨紀錄。資料全部是假的。
import test from 'node:test';
import assert from 'node:assert/strict';
import * as db from '../js/db.js';
import { afterRead } from '../js/history.js';
import { HEADER_ROW } from '../js/sheet.js';
import { packMark, pickMark } from '../js/keys.js';
import { PACK_LOG_TAB } from '../js/config.js';

const row = (o) => HEADER_ROW.map((h) => o[h] ?? '');
const values = [HEADER_ROW, row({ 訂單編號: 'NEW1', 商品名稱: '洗碗精', 規格: '檸檬', 選項ID: '111' })];
const old = (d) => `${d} 01:00:00`;

test('讀到清單：出貨了的包好時間接到包貨紀錄、勾選刪掉', async () => {
  db._reset({ marks: [
    { id: 1, key: packMark('OLD1'), at: old('2020-01-01') },
    { id: 2, key: pickMark('OLD1#opt:9'), at: old('2020-01-01') },
    { id: 3, key: packMark('NEW1'), at: old('2020-01-01') }, // 還在清單上：不動
  ] });
  const appended = [];
  const changed = await afterRead(values, async (tab, rows) => { appended.push([tab, rows]); });
  assert.equal(changed, true);
  assert.equal(appended.length, 1);
  assert.equal(appended[0][0], PACK_LOG_TAB);
  assert.deepEqual(appended[0][1][0].slice(0, 2), ['OLD1', '2020-01-01 09:00']); // 轉成台灣時間
  assert.deepEqual(db.all('marks').map((m) => m.key), [packMark('NEW1')]);
});

test('寫包貨紀錄失敗：勾選不刪（下次同步再試）；分頁不見或是空的：什麼都不做', async () => {
  db._reset({ marks: [{ id: 1, key: packMark('OLD1'), at: old('2020-01-01') }] });
  await assert.rejects(afterRead(values, async () => { throw new Error('網路斷了'); }));
  assert.equal(db.count('marks'), 1);
  assert.equal(await afterRead(null, async () => {}), false);
  assert.equal(await afterRead([HEADER_ROW], async () => {}), false);
});

test('撈取時間：沒排過是 09:00；提醒照上次複製給 AI agent 的時間（剛加的還沒貼給 agent 不會誤報）', async () => {
  const { agentTimes, remindTimes } = await import('../js/history.js');
  db._reset({});
  assert.deepEqual(agentTimes(), ['09:00']);
  assert.deepEqual(remindTimes(), ['09:00']);
  db.setSetting('agent.times', '09:00,15:00');
  assert.deepEqual(remindTimes(), ['09:00', '15:00']); // 沒複製過：照排的
  db.setSetting('agent.copiedTimes', '09:00');
  assert.deepEqual(remindTimes(), ['09:00']); // 15:00 還沒貼給 AI agent
});

test('指令更新了：複製過、但記的版本不是現在的才提醒；沒複製過（還沒設定 AI agent）不提醒', async () => {
  const { promptOutdated, markPromptCopied } = await import('../js/history.js');
  db._reset({});
  assert.equal(promptOutdated(), false); // 從來沒複製過
  db.setSetting('agent.copiedTimes', '09:00');
  assert.equal(promptOutdated(), true); // 有版本號之前複製的：算舊版
  markPromptCopied();
  assert.equal(promptOutdated(), false);
  db.setSetting('agent.copiedPrompt', '1');
  assert.equal(promptOutdated(), true); // 指令的步驟改過（版本加一）
});
