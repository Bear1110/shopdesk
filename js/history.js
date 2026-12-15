// 資料不丟：每次同步讀到「待出貨」分頁之後做的事（js/cloud/sync.js 呼叫）。
//
// - 出貨了（不在最新的清單上）的訂單：「包好了」的時間（台灣時間）接在試算表「包貨紀錄」分頁最下面，
//   再把這筆訂單的勾選從 marks 刪掉。marks 只留清單上還在的訂單，不會越來越大（它每次同步都整份上下傳、也存在瀏覽器裡）
//
// 跑在同步裡、用試算表讀到的原始內容：貼上的清單不會被拿來記商品或判斷誰出貨了。
// 這裡改的本機資料跟著同一輪同步寫回去。

import * as db from './db.js';
import { PACK_LOG_TAB } from './config.js';
import { FIELDS, splitAliases, parseSheet, shippedOrders, localTime, parseTimes, DEFAULT_TIMES, AGENT_PROMPT_VERSION } from './orders.js';
import { forget } from './packing.js';

/** 使用者在「欄位對應」加的標題寫法：{ 欄位 key: [寫法] } */
/** AI agent 每天什麼時候撈（設定頁排的，settings agent.times）：['09:00', '15:00']。沒排過是預設 */
export const agentTimes = () => { const t = parseTimes(db.getSetting('agent.times')); return t.length ? t : DEFAULT_TIMES; };
/**
 * 「還沒進來」的提醒照哪些時間看：上次複製給 AI agent 的（agent.copiedTimes，它實際照這個跑），沒複製過就照排的。
 * 剛加一個時間、還沒重新貼指令給 AI agent 時，不會先誤報
 */
export const remindTimes = () => { const t = parseTimes(db.getSetting('agent.copiedTimes')); return t.length ? t : agentTimes(); };
/**
 * AI agent 手上的指令是舊版：複製過指令（agent.copiedTimes 有值），但記的版本（agent.copiedPrompt）不是現在的 AGENT_PROMPT_VERSION。
 * 從來沒複製過的不算（還沒設定 AI agent）；有這個欄位之前複製的算舊版
 */
export const promptOutdated = () => !!db.getSetting('agent.copiedTimes') && db.getSetting('agent.copiedPrompt') !== String(AGENT_PROMPT_VERSION);
/** 複製指令成功：記下時間和版本（提醒照這個看） */
export function markPromptCopied() {
  db.setSetting('agent.copiedTimes', agentTimes().join(','));
  db.setSetting('agent.copiedPrompt', String(AGENT_PROMPT_VERSION));
}

export const aliasSettings = () => Object.fromEntries(FIELDS.map((f) => [f.key, splitAliases(db.getSetting(`alias.${f.key}`))]));

/**
 * values：「待出貨」分頁的內容（null＝分頁不見了）；append(tab, rows)：接在某個分頁最下面。
 * 回傳 true 表示本機資料有變。
 */
export async function afterRead(values, append) {
  if (!values) return false;
  const today = db.today();
  const { lines, past } = parseSheet(values, { extra: aliasSettings(), today });
  if (!lines.length) return false; // 空的（AI agent 還沒寫、或那天沒訂單）：不拿來判斷誰出貨了
  let changed = false;

  // 離開清單多久用「最後一次撈到」算（不是打勾的時間）：包好很久、物流才收走的訂單，勾選不會一離開清單就被清掉
  const lastSeen = Object.fromEntries(past.map((p) => [p.order_no, p.last]));
  const { log, remove } = shippedOrders(db.all('marks'), lines, today, 3, lastSeen);
  if (log.length) await append(PACK_LOG_TAB, log.map((r) => [r.order_no, localTime(r.at), localTime(db.nowSQL())]));
  if (remove.length) { // 先寫進包貨紀錄（失敗就丟錯、不刪），成功了才刪勾選
    const keys = new Set(remove);
    db.removeWhere('marks', (r) => keys.has(r.key));
    for (const r of log) forget(r.order_no); // 包好時扣了什麼：出貨了就不會再取消，不用記了
    changed = true;
  }
  return changed;
}
