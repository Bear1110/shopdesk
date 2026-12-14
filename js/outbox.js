// 要接在試算表某個分頁最下面、但現在可能還連不上的紀錄（例如「揀貨紀錄」）：先排在這台電腦（outbox 表，不同步），
// 下次同步時寫上去（js/cloud/sync.js 呼叫 flush）。寫成功一筆刪一筆，失敗的留著下次再試。

import * as db from './db.js';
import { EXTRA_TABS } from './config.js';

/** 排一批要接在 tab 最下面的列（rows：二維陣列） */
export function queue(tab, rows) {
  if (rows.length) db.insert('outbox', { json: JSON.stringify({ sheetId: tab.sheetId, rows }) });
}

/** append(tab, rows)：真的寫上去。回傳寫了幾批 */
export async function flush(append) {
  let n = 0;
  for (const item of db.all('outbox')) {
    let job = null;
    try { job = JSON.parse(item.json); } catch { /* 壞掉的丟掉 */ }
    const tab = EXTRA_TABS.find((t) => t.sheetId === job?.sheetId);
    if (tab) { await append(tab, job.rows); n++; } // 失敗會丟錯：這筆跟後面的都留著
    db.remove('outbox', item.id);
  }
  return n;
}
