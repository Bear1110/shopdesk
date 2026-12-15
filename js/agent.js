// 給 AI agent 的東西（純函式）：每天什麼時候撈（parseTimes）、哪一次沒進來（missedRun）、給它的指令（agentPrompt）和指令的版本。
// 指令只有一份，改了步驟要把 AGENT_PROMPT_VERSION 加一（見 CLAUDE.md），測試在 test/agent.test.mjs。

import { pad, runTime, RUN_GAP_MS, twTime, shiftDay } from './time.js';
import { HEADER_ROW } from './sheet.js';

/** 撈取時間的預設（設定頁「AI agent 什麼時候撈」沒設過的話） */
export const DEFAULT_TIMES = ['09:00'];

/** 文字（09:00、9:30、21:00…，逗號、空白、換行分開）→ 排好、去重的 'HH:MM'。認不得的丟掉 */
export function parseTimes(text) {
  const out = new Set();
  for (const m of String(text ?? '').matchAll(/(\d{1,2})[:：](\d{2})/g)) {
    const [h, mi] = [Number(m[1]), Number(m[2])];
    if (h < 24 && mi < 60) out.add(`${pad(h)}:${pad(mi)}`);
  }
  return [...out].sort();
}

/** 排了撈取時間，那一次過了這麼久還沒進來才提醒（AI agent 跑一次要一點時間） */
const LATE_MS = 60 * 60000;

/**
 * 照排的撈取時間，最近一次「應該已經進來」的是哪一次：now 往前 LATE_MS 以前、最晚的那個排定時間（台灣時間，可能是昨天的）。
 * run（這個賣場最新一次撈取，'YYYY-MM-DD HH:MM'）比它早，就是那一次沒進來：回傳那一次 'YYYY-MM-DD HH:MM'；有進來或沒排時間回傳 ''
 */
export function missedRun(run, times, now = new Date()) {
  if (!times.length) return '';
  const due = now.getTime() - LATE_MS;
  const today = twTime(new Date(due)).slice(0, 10);
  const slot = [shiftDay(today, -1), today].flatMap((d) => times.map((t) => `${d} ${t}`)).filter((x) => runTime(x) <= due).at(-1);
  return slot && (!run || runTime(run) < runTime(slot) - RUN_GAP_MS) ? slot : '';
}

/** 給 AI agent 的指令的版本：指令的步驟改了就加一（只改時間、網址不用），網站會提醒還沒重新複製的人（history.promptOutdated） */
export const AGENT_PROMPT_VERSION = 2;

/** 給 AI agent 的指令（使用者複製貼到 AI agent 的排程任務裡）。只有格式說明，不含任何資料 */
export function agentPrompt({ sheetUrl = '<試算表網址>', archiveTab, times = DEFAULT_TIMES }) {
  return `每天 ${times.join('、')} 幫我做這件事${times.length > 1 ? '（每個時間各做一次，每次都照下面做）' : ''}：

1. 到蝦皮賣家中心「我的銷售 → 待出貨」，「訂單狀態」選「全部」（待處理和已處理都要），撈出所有訂單（每一頁都要看完）。
   撈完先核對筆數：「待處理」「已處理」旁邊寫的筆數，要跟你撈到的對得上（蝦皮的「全部」清單有時候會少顯示幾筆）。看不到筆數就跳過核對、照常寫。
   - 對不上：點進「待處理」底下的各個分組（例如「建議今天內出貨」「建議明天內出貨」），「已處理」有分組也一樣，用訂單編號一筆一筆跟你撈到的比，把少的補進來。
   - 補完還是對不上：這個賣場這次整批都不要寫（少寫一筆，網站會以為那筆寄出或取消了），回報差幾筆、是哪個分組。
   有好幾個賣場的話，每個賣場各做一次第 1～4 步。
2. 打開這份 Google 試算表：${sheetUrl}
   找到「${archiveTab}」分頁。第一列是標題，不要改。
3. 把這次撈到的資料接在「${archiveTab}」的最下面（從第一個空白列開始寫）：
   - **不要清掉、不要改、不要刪**上面任何一列（這是永久的紀錄，網站自己會看最新一次撈的是哪些）
   - 一筆訂單裡的「每一個商品規格」寫一列（同一筆訂單有 3 種規格就寫 3 列，訂單資料每列都重複填）
   - 欄位照第一列的標題填，拿不到的留空白。要填的欄位：
     ${HEADER_ROW.join('、')}
     第一列少了哪一欄，就把那一欄的標題加在第一列最右邊再填（不要改已經有的標題、不要調順序）
   - 撈取時間：這次撈取的時間，格式 2026-12-15 09:00，這次寫的每一列都填一樣的
   - 賣場：這個蝦皮賣場的名稱（賣家中心左上角），每一列都要填
   - 狀態：這筆訂單在「待出貨」裡是「待處理」還是「已處理」
   - 選項ID：一定要填（商品規格的 ID），照原樣寫，不要變成科學記號（例如 2.06912E+11）；商品ID、物流單號、訂單編號也一樣
   - 訂單連結：打開這筆訂單時瀏覽器網址列的網址（拿不到就留空白）
   - 日期用 2026/12/16 或 2026/12/16 20:52 這種格式
   - 商品圖片：選項的圖片網址（https:// 開頭那串），只要網址，不要貼圖片、不要用 =IMAGE()
4. 如果這次沒有待出貨的訂單，還是要寫一列：只填「撈取時間」和「賣場」，其他空白（讓我知道你撈過、清單是空的）。
5. 完成後回報：每個賣場撈到幾筆訂單、寫了幾列；有從分組補回來的，說補了哪幾筆。`;
}
