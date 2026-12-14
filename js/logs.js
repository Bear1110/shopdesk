// 要接在試算表紀錄分頁最下面的列（揀貨紀錄、庫存異動…）：先存在 pending_log 表（會同步，換台裝置也送得出去），
// 同步時寫上去（js/cloud/sync.js 呼叫 flush），寫成功一批刪一批，失敗的留著下次再試。
// 兩台裝置剛好同時送同一批，紀錄分頁可能多一列重複的：統計時用內容去重。

import * as db from './db.js';
import { EXTRA_TABS } from './config.js';

// 一格最多 5 萬字：pending_log 也會同步到試算表，一筆太大會被截斷。切成一筆一筆不超過這麼多字
const CHUNK = 40000;

/** 排一批要接在 tab 最下面的列（rows：二維陣列）。很多列（例如匯入盤點歷史）會切成好幾筆，一筆一格放得下 */
export function queue(tab, rows) {
  let chunk = [];
  let size = 2;
  const put = () => { if (chunk.length) db.insert('pending_log', { tab: tab.sheetId, rows: JSON.stringify(chunk) }); chunk = []; size = 2; };
  for (const r of rows) {
    const n = JSON.stringify(r).length + 1;
    if (size + n > CHUNK && chunk.length) put();
    chunk.push(r);
    size += n;
  }
  put();
}

/** append(tab, rows)：真的寫上去。回傳有沒有寫（本機資料有變） */
export async function flush(append) {
  let sent = false;
  for (const item of db.all('pending_log')) {
    let rows = null;
    try { rows = JSON.parse(item.rows); } catch { /* 壞掉的丟掉 */ }
    const tab = EXTRA_TABS.find((t) => t.sheetId === item.tab);
    if (tab && rows?.length) await append(tab, rows); // 失敗會丟錯：這筆跟後面的都留著
    db.remove('pending_log', item.id);
    sent = true;
  }
  return sent;
}
