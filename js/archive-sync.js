// shopdesk 每次同步要多做的事（掛在共用 js/cloud/sync.js 的 addSyncStep：在拿待同步的修改之前跑，本機的修改跟這一輪一起寫回去）：
//   1. 讀「訂單紀錄」分頁最後一段，有還沒寫上去的貼上清單就接在最下面（js/inbox.js）
//   2. 整理包貨紀錄：出貨的訂單把「包好了」的時間接在「包貨紀錄」、清掉勾選（js/history.js）
//   3. 已經對到商品的蝦皮商品：其他身分（名稱｜規格…）也記上去（js/catalog.js learnKeys）
//   4. 揀貨中新進來的訂單：用 sync.state.notice 提示一次（js/batch.js）
// 都用試算表讀到的原始內容：貼上的清單（還沒寫上去的）不參與包貨紀錄。排隊中的紀錄（揀貨紀錄、庫存異動）共用的 sync.js 接著送（js/logs.js）。

import * as sync from './cloud/sync.js';
import * as db from './db.js';
import * as inbox from './inbox.js';
import * as history from './history.js';
import * as batch from './batch.js';
import { learnKeys } from './catalog.js';
import { parseSheet } from './sheet.js';
import { ARCHIVE_TAB } from './config.js';

/** 「訂單紀錄」每次同步讀最後幾列（沒出貨的每次撈都會再寫一遍，2026-12 實際一天約 120 列，4000 列約 33 天）。
 * 讀到的壓縮後跟上次存的接起來（js/order-log.js），存多久看 KEEP_DAYS；這裡只決定一次讀多少（兩次同步中間超過這麼多列就接不上）。一列約 350 字，不要再調大 */
export const TAIL_ROWS = 4000;

/** 一次同步的網站步驟。回傳 true：本機資料變了（畫面要重畫） */
export async function archiveStep({ sheet, token }) {
  const { values, changed } = await inbox.afterRead(
    await sheet.readTail(token, ARCHIVE_TAB, TAIL_ROWS, { keep: true }), // 只讀上次之後新增的列
    (rows) => sheet.appendRows(token, ARCHIVE_TAB, rows),
    (header) => sheet.writeHeader(token, ARCHIVE_TAB, header),
  );
  let localChanged = changed;
  localChanged = (await history.afterRead(values, (tab, rows) => sheet.appendRows(token, tab, rows))) || localChanged;
  const sheetLines = parseSheet(values, { extra: history.aliasSettings(), today: db.today() }).lines;
  localChanged = learnKeys(sheetLines) || localChanged;
  const arrived = batch.arrivals(sheetLines);
  if (arrived) sync.state.notice = `新進來 ${arrived} 筆訂單，放在下一批（揀貨單最下面）。`;
  return localChanged;
}

/** 開機時呼叫一次（sync.initSync 之前） */
export const initArchiveSync = () => sync.addSyncStep(archiveStep);
