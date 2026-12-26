// ★ 開新專案時要改的設定都在這裡。

// 專案代號：英文小寫、不重複。用在 localStorage 的鍵、備份檔格式、AI 匯入格式、找回試算表的標記。
// 同一台電腦的不同專案靠它分開資料，所以每個專案都要不一樣。
export const APP_ID = 'shopdesk';

// 顯示名稱：標題、試算表檔名
export const APP_NAME = '賣場小星星';
// 名稱改了的話，manifest.webmanifest 的 name／short_name 也要一起改（安裝成 App 時顯示的名字，那個檔案程式改不到）。
// 主題色在 css/style.css 的 --accent（一行，其他深淺跟著算）
export const SPREADSHEET_TITLE = `${APP_NAME} 資料`;

// Google 雲端同步（選用）。留空時網站照樣能用，資料只存在這台電腦的瀏覽器。
// 設定方式見 docs/cloud-sync.md。用戶端 ID 本來就會出現在前端，不是機密；
// 真正的保護是 Google Cloud「已授權的 JavaScript 來源」只允許你的網址。
// shopdesk 自己的 Google Cloud 專案（2026-12-26 從共用的 only-for-me 換過來，同意畫面是正式版；隱私權政策 privacy.html）
export const CLIENT_ID = '284206758804-lvdfl78dt0l8j2qdf3o4msa92pjf81n8.apps.googleusercontent.com';

// drive.file：只能存取本網站建立的試算表、和使用者用檔案選擇器選過的試算表（非敏感權限）；openid email：顯示目前登入的帳號
export const SCOPES = 'https://www.googleapis.com/auth/drive.file openid email';

// ★ 同步到哪一份試算表（開新專案時決定，見 docs/cloud-sync.md）：
//   'own'  固定一份：網站自己建立、自己找回，使用者不用選
//   'pick' 自己選：這個網站建立過的表、用檔案選擇器選別份（要 PICKER_API_KEY），或建立新的；
//          一個 Google 帳號可以有好幾份（例如家裡一份、公司一份），每台電腦記住自己選的
export const SHEET_MODE = 'pick';

// Google 檔案選擇器（SHEET_MODE 'pick' 選別份、開別人分享的表）用的 API 金鑰。留空就不顯示「選別份」。
// 跟用戶端 ID 一樣會出現在前端，不是機密；保護靠 Google Cloud 裡的限制：只允許自己的網址、只能呼叫 Google Picker API
export const PICKER_API_KEY = 'AIzaSyBSSW7E07rp1LgJJTTiyIOrdCe0DX_uR2s';

// 標記在試算表的 Drive appProperties 上，用來找回網站建立的那份檔案
export const APP_PROPERTY = { key: APP_ID, value: '1' };

// 試算表裡 SCHEMA 以外的分頁：網站建立試算表時一起建（第一列寫好標題），只會被接在最下面、不整份重寫。
// 靠 sheetId 找（使用者改分頁名稱網站還是找得到，但 AI agent 是照名稱找的，改了要跟 AI agent 說）。
// sheetId 跟 db.js 的 SCHEMA 共用同一組編號：只能新增、不能改號。
//   ARCHIVE_TAB 訂單紀錄：AI agent 每次撈完「待出貨」就接在最下面、永遠不清。網站同步時讀最後一段（TAIL_ROWS 列），
//               自己算出每個賣場最新一次撈到的訂單（揀貨、訂單都從這裡來）；貼上的清單也接在這裡
//   INBOX_TAB   蝦皮待出貨：舊做法（AI agent 每次清掉重寫，會讓沒處理的訂單一起不見）。不再建、不再讀，編號留著認得舊的表
//   PACK_LOG_TAB 包貨紀錄：網站寫的（js/history.js），訂單出貨後把「包好了」的時間（台灣時間）接在最下面。網站也不讀它
// header：第一列的標題（沒寫的是待出貨的標題 sheet.HEADER_ROW）
export const INBOX_TAB = { sheetId: 900, title: '蝦皮待出貨' };
export const ARCHIVE_TAB = { sheetId: 901, title: '訂單紀錄' };
export const PACK_LOG_TAB = { sheetId: 902, title: '包貨紀錄', header: ['訂單編號', '包好時間', '記錄時間'] };
//   PICK_LOG_TAB 揀貨紀錄：網站寫的，每結束一批揀貨接一列（js/batch.js → js/logs.js 排隊、同步時寫上去）
export const PICK_LOG_TAB = { sheetId: 903, title: '揀貨紀錄', header: ['批號', '開始', '結束', '訂單數', '件數', '揀好件數', '沒揀完的訂單', '不在清單上的訂單', '這批的訂單'] };
//   STOCK_LOG_TAB 庫存異動：網站寫的，每次改庫存（進貨、盤點、出貨、報廢、移地點…）接一列，含原因（js/stock.js）
export const STOCK_LOG_TAB = { sheetId: 904, title: '庫存異動', header: ['時間', '商品', '品牌', '規格', '地點', '到期日', '狀況', '變動', '變動後', '原因', '備註', '誰'] };
//   HISTORY_TAB 盤點歷史：匯入舊盤點表時寫過一次（每個商品每個月底的庫存）。匯入功能已經拿掉，分頁和編號留著
export const HISTORY_TAB = { sheetId: 905, title: '盤點歷史', header: ['品牌', '名稱', '條碼', '（右邊是每個月底的庫存，月份見下一列）'] };
export const EXTRA_TABS = [ARCHIVE_TAB, PACK_LOG_TAB, PICK_LOG_TAB, STOCK_LOG_TAB];
/** 認得的分頁（紀錄排隊 js/logs.js、判斷是不是這個網站的表）：EXTRA_TABS 加上不再建立的舊分頁 */
export const LOG_TABS = [...EXTRA_TABS, INBOX_TAB, HISTORY_TAB];
