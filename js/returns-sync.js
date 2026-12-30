// 退回包裹：同步時讀 AI agent 寫的兩個分頁（js/returns.js 的 RETURN_TABS），原樣存在這台電腦（returns 表，不同步）。網站不寫這兩個分頁。
// 分頁還沒建（agent 還沒跑過）就不讀：不為了它每次多查分頁清單。

import * as sync from './cloud/sync.js';
import * as db from './db.js';
import { RETURN_TABS, returnsList, lastChecks, countReturns } from './returns.js';

const ID = 1;
const CHECK_ROWS = 300; // 檢查紀錄只往下接：只讀最後這幾列（每個賣場最後一次就夠）
const LOOK_AGAIN_MS = 30 * 60 * 1000; // 分頁還沒建時，隔多久再查一次分頁清單（agent 可能在網站開著時才第一次建）
let lookedAt = 0;

/** 分頁是 agent 建的，sheetId 不固定：用名稱找 → { sheetId, title }，沒有 null */
function tabOf(sheet, title) {
  const id = Object.keys(sheet.titles).find((k) => sheet.titles[k] === title);
  return id == null ? null : { sheetId: Number(id), title };
}

/**
 * 同步的一步：兩個分頁都讀，內容變了才存；分頁都不在了（換了一份表、被刪了）就清掉存的。回傳 true：本機資料變了。
 * 讀不到（分頁剛被改名、刪掉…）只記一筆、這次跳過：這是額外的資料，不能讓整個同步失敗（待送的庫存異動、包貨紀錄會送不出去）
 */
export async function readReturns({ sheet, token }) {
  try {
    const found = () => [tabOf(sheet, RETURN_TABS.list), tabOf(sheet, RETURN_TABS.checks)];
    let [listTab, checksTab] = found();
    if (!listTab && !checksTab && Date.now() - lookedAt > LOOK_AGAIN_MS) {
      lookedAt = Date.now();
      await sheet.readTab(token, RETURN_TABS.list); // 找不到會重讀分頁清單
      [listTab, checksTab] = found();
    }
    if (!listTab && !checksTab) {
      if (!db.get('returns', ID)) return false;
      db.removeWhere('returns', () => true);
      return true;
    }
    const [list, checks] = await Promise.all([
      listTab ? sheet.readTab(token, listTab.title) : null,
      checksTab ? sheet.readTail(token, checksTab, CHECK_ROWS, { keep: true }) : null,
    ]);
    const json = JSON.stringify({ list, checks });
    if (db.get('returns', ID)?.json === json) return false;
    db.upsert('returns', { id: ID, json });
    return true;
  } catch (e) {
    console.warn('退回包裹讀不到，這次跳過', e);
    lookedAt = 0; // 分頁不見了的話，下次馬上重查分頁清單
    return false;
  }
}

export const initReturnsSync = () => sync.addSyncStep(readReturns);

/** 畫面要的：{ has（兩個分頁有沒有讀到過）, list（returnsList）, checks（lastChecks）, count（countReturns） }。同一份存的資料、同一天只算一次 */
let memo = { json: undefined, today: '', out: null };
export function currentReturns(today) {
  const json = db.get('returns', ID)?.json ?? null;
  if (memo.json !== json || memo.today !== today) {
    let box = null;
    try { box = json && JSON.parse(json); } catch { /* 壞掉的就當沒有 */ }
    const list = returnsList(box?.list, today);
    memo = { json, today, out: { has: !!(box?.list || box?.checks), list, checks: lastChecks(box?.checks), count: countReturns(list) } };
  }
  return memo.out;
}
