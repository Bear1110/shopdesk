// js/outbox.js：排隊中的紀錄，同步時寫上去；失敗的留著下次再試。
import test from 'node:test';
import assert from 'node:assert/strict';
import * as db from '../js/db.js';
import * as outbox from '../js/outbox.js';
import { PICK_LOG_TAB } from '../js/config.js';

test('排隊的紀錄同步時寫上去，寫完就刪；失敗的留著', async () => {
  db._reset({});
  outbox.queue(PICK_LOG_TAB, [['B1']]);
  outbox.queue(PICK_LOG_TAB, [['B2']]);
  outbox.queue(PICK_LOG_TAB, []); // 空的不排
  await assert.rejects(outbox.flush(async () => { throw new Error('斷線'); }));
  assert.equal(db.count('outbox'), 2);
  const sent = [];
  assert.equal(await outbox.flush(async (tab, rows) => { sent.push([tab.title, rows]); }), 2);
  assert.deepEqual(sent, [['揀貨紀錄', [['B1']]], ['揀貨紀錄', [['B2']]]]);
  assert.equal(db.count('outbox'), 0);
});
