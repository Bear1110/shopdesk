// ★ 開新專案時要改的設定都在這裡。

import { HEADER_ROW } from './sheet.js'; // 訂單紀錄分頁的標題

// 專案代號：英文小寫、不重複。用在 localStorage 的鍵、備份檔格式、AI 匯入格式、找回試算表的標記。
// 同一台電腦的不同專案靠它分開資料，所以每個專案都要不一樣。
export const APP_ID = 'shopdesk';

// 顯示名稱：標題、試算表檔名
export const APP_NAME = '賣場小星星';
// 名稱改了的話，manifest.webmanifest 的 name／short_name 也要一起改（安裝成 App 時顯示的名字，那個檔案程式改不到）。
// 主題色在 css/site.css 的 --accent（一行，其他深淺跟著算）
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

// 試算表裡 SCHEMA 以外、只往下加的分頁（js/logs.js 排隊；網站建立試算表時一起建、第一列寫好標題，之後 ensureTabs 補回被刪掉的）。
// 靠 sheetId 找（使用者改分頁名稱網站還是找得到，但 AI agent 是照名稱找的，改了要跟 AI agent 說）。
// sheetId 跟 TABLES 共用同一組編號：只能新增、不能改號。header：第一列的標題，新欄位只能加在最右邊。
//   ARCHIVE_TAB 訂單紀錄：AI agent 每次撈完「待出貨」就接在最下面、永遠不清。網站同步時讀最後一段（js/archive-sync.js 的 TAIL_ROWS 列），
//               自己算出每個賣場最新一次撈到的訂單（揀貨、訂單都從這裡來）；貼上的清單也接在這裡
//   PACK_LOG_TAB 包貨紀錄：網站寫的（js/history.js），訂單出貨後把「包好了」的時間（台灣時間）接在最下面。網站也不讀它
//   PICK_LOG_TAB 揀貨紀錄：網站寫的，每結束一批揀貨接一列（js/batch.js → js/logs.js 排隊、同步時寫上去）
//   STOCK_LOG_TAB 庫存異動：網站寫的，每次改庫存（進貨、盤點、出貨、報廢、移地點…）接一列，含原因（js/stock.js）
// 停用的（編號在 RETIRED_SHEET_IDS，舊的表裡可能還有那個分頁）：
//   900 蝦皮待出貨：舊做法（AI agent 每次清掉重寫，會讓沒處理的訂單一起不見）。不再建、不再讀
//   905 盤點歷史：匯入舊盤點表時寫過一次（每個商品每個月底的庫存）。匯入功能已經拿掉
export const ARCHIVE_TAB = { sheetId: 901, title: '訂單紀錄', header: HEADER_ROW };
export const PACK_LOG_TAB = { sheetId: 902, title: '包貨紀錄', header: ['訂單編號', '包好時間', '記錄時間'] };
export const PICK_LOG_TAB = { sheetId: 903, title: '揀貨紀錄', header: ['批號', '開始', '結束', '訂單數', '件數', '揀好件數', '沒揀完的訂單', '不在清單上的訂單', '這批的訂單'] };
export const STOCK_LOG_TAB = { sheetId: 904, title: '庫存異動', header: ['時間', '商品', '品牌', '規格', '地點', '到期日', '狀況', '變動', '變動後', '原因', '備註', '誰'] };
export const LOG_TABS = [ARCHIVE_TAB, PACK_LOG_TAB, PICK_LOG_TAB, STOCK_LOG_TAB];

// 跟同事共用同一份試算表：放版本號的隱藏分頁，兩個人同時同步時不會整頁蓋掉對方剛寫的（見 docs/cloud-sync.md）
export const SYNC_META_TAB = { sheetId: 91, title: '_sync' };

// ★ 資料表（js/db.js 讀這裡）。欄位型別、選項見 docs/cloud-sync.md「新增資料表或欄位」。
// sheetId：同步到試算表時的分頁編號，★ 只能新增、不能改號、不能重複用（使用者改分頁名稱也不會壞，靠的就是這個編號）。
// 分頁名稱是表名（例如 catalog）：舊的表已經用這些名稱，不要加 title（新建的表跟舊的才會一樣）。
export const TABLES = {
  settings: {
    synced: true, sheetId: 1, key: 'key',
    columns: { id: 'int', key: 'text', value: 'text' },
    defaults: {},
  },
  // 打勾記錄：pick:<訂單編號>#<商品> 揀好了、pack:<訂單編號> 包好了（js/keys.js 的 pickMark／packMark）。取消勾選就刪掉那一列
  marks: {
    synced: true, sheetId: 2, key: 'key',
    columns: { id: 'int', key: 'text', at: 'text' },
    defaults: {},
  },
  // 商品集合（js/inventory.js）：自己的商品。status／tags 是可以自己加的清單；shopee：對到的蝦皮商品鍵（keys.itemKey，逗號分隔）
  catalog: {
    synced: true, sheetId: 7,
    columns: { id: 'int', brand: 'text', name: 'text', spec: 'text', barcode: 'text', status: 'text', tags: 'text',
      price_auction: 'real', price_mall: 'real', cost: 'real', shopee: 'text', image: 'text', note: 'text', created_at: 'text',
      monthly_out: 'real' }, // monthly_out：推估每月賣幾件（匯入舊盤點表時算的），算「快賣完」
    defaults: { status: '在賣' },
  },
  // 庫存批：同一個商品可以有很多批（地點、到期日、狀況、進價不同）。改數量一律走 js/stock.js（會記異動原因）。
  // moved_at：最後一次數量減少（賣掉、報廢）的時間，用來算「多久沒動」
  lots: {
    synced: true, sheetId: 5,
    columns: { id: 'int', product_id: 'int', location: 'text', qty: 'real', expiry: 'text', received: 'text', cost: 'real',
      condition: 'text', note: 'text', moved_at: 'text', created_at: 'text' },
    defaults: { condition: '正常' },
  },
  // 商品照片（js/photos.js）：一張一列，data 是壓縮過的 JPEG（data:image/jpeg;base64,…，一格放得下：40KB 以內）。一個商品最多 10 張
  photos: {
    synced: true, sheetId: 8,
    columns: { id: 'int', product_id: 'int', data: 'text', created_at: 'text' },
    defaults: {},
  },
  // 價格紀錄（js/catalog.js 存商品時記）：哪個商品、哪個價格（inventory.PRICE_FIELDS）、從多少改成多少、什麼時候（台灣時間）、誰、備註（為什麼改，「改價格」視窗填的）。
  // 會同步：商品頁要看得到歷史（「庫存異動」那種只往試算表接、網站不讀的分頁看不到）。刪商品時一起刪
  prices: {
    synced: true, sheetId: 9,
    columns: { id: 'int', product_id: 'int', field: 'text', old: 'real', new: 'real', at: 'text', who: 'text', note: 'text' },
    defaults: {},
  },
  // 蝦皮上的規格（js/shopee.js，從賣家中心「大量更新」匯出的商品檔匯入）：選項ID、價格、庫存、哪個賣場、哪天匯入的（台灣日期）。
  // 一個選項一列（選項ID 全平台唯一）；同一個賣場重新匯入時，檔案裡沒有的規格刪掉。商品對到的 opt:<選項ID> 拿來算蝦皮庫存
  shopee_items: {
    synced: true, sheetId: 10, key: 'vid',
    columns: { vid: 'text', item: 'text', name: 'text', spec: 'text', sku: 'text', price: 'real', stock: 'real', shop: 'text', at: 'text' },
    defaults: {},
  },
  // 調價申請（js/reprice.js）：一張申請一列。no：單號（申請的台灣時間到秒，1218-143205）、note：申請的人的說明、status：open／done／cancelled、
  // by／at：誰、什麼時候申請（台灣時間）、done_by／done_at：誰、什麼時候完成或取消
  price_requests: {
    synced: true, sheetId: 11,
    columns: { id: 'int', no: 'text', note: 'text', status: 'text', by: 'text', at: 'text', done_by: 'text', done_at: 'text' },
    defaults: { status: 'open' },
  },
  // 調價申請的項目：哪個商品、哪個價格（拍賣價／商城價）、申請時的價格（old）、要改成多少（target）、執行的結果（''：還沒勾、done：有調、skip：沒調）、reason：為什麼改（申請時每組寫的，完成時寫進價格紀錄）
  price_request_items: {
    synced: true, sheetId: 12,
    columns: { id: 'int', request_id: 'int', product_id: 'int', field: 'text', old: 'real', target: 'real', result: 'text', reason: 'text' },
    defaults: {},
  },
  // 要接在試算表紀錄分頁（揀貨紀錄、庫存異動）最下面、還沒寫上去的列（js/logs.js）。會同步：哪台裝置都能送出去
  pending_log: {
    synced: true, sheetId: 6,
    columns: { id: 'int', tab: 'int', rows: 'text' },
    defaults: {},
  },
  // 待出貨清單的原始資料（js/inbox.js），只存在這台電腦。json 是「訂單紀錄」最後一段（可能上百萬字）：
  // 不同步的表不套共用 db.js 的「一格最多 MAX_CELL 字」（那是試算表一格的上限）
  inbox: {
    synced: false,
    columns: { id: 'int', json: 'text' },
    defaults: {},
  },
  // 退回包裹兩個分頁讀到的原始內容（js/returns-sync.js），只存在這台電腦：{ list, checks（二維陣列）, readAt }
  returns: {
    synced: false,
    columns: { id: 'int', json: 'text' },
    defaults: {},
  },
};

// 停用的表用過的 sheetId：試算表裡可能還留著那個分頁當封存，新表不能再用這些編號
// 3：products（第一版的商品集合，改成 catalog＋lots）、4：batches（揀貨批次第一版，改存在 marks／settings）、
// 900：蝦皮待出貨、905：盤點歷史（上面 LOG_TABS 的說明）
export const RETIRED_SHEET_IDS = [3, 4, 900, 905];

// 設定還沒存過時的值（db.getSetting）
export const SETTING_DEFAULTS = {};

// 使用者可以自己加的清單（settings list.<名稱>，一行一個；js/lists.js）。第一個是預設，設定頁「自訂清單」照這個順序列
export const LISTS = {
  status: { label: '商品狀態', hint: '第一個是新商品的預設。', defaults: ['在賣', '暫停', '不賣了'] },
  condition: { label: '批的狀況', hint: '第一個是新進貨的預設。不是第一個的會在商品上標出來。', defaults: ['正常', '瑕疵', '過期', '待查'] },
  reason: { label: '異動原因', hint: '調整數量時選的原因。', defaults: ['進貨', '盤點調整', '出貨', '報廢', '退貨', '移地點', '其他'] },
  // 地點另外加上庫存批用過的地點，照中文排序
  location: { label: '常用地點', hint: '進貨、移地點時跳出來選。用過的地點會自動加進來，不用先填。', defaults: [], extra: (db) => db.all('lots').map((l) => l.location), sort: true },
};

// 共用檔的字換掉（js/strings.js）：同步出錯時右上角寫「同步失敗」（預設是「還沒存到雲端」）
export const t = { 'sync.st.error': '同步失敗' };

// 只有這個網站用的圖示（跟 js/ui.js 的共用圖示合併）
export const ICONS = {
  box: '<path d="m7.5 4.27 9 5.15"/><path d="M21 8a2 2 0 0 0-1-1.73l-7-4a2 2 0 0 0-2 0l-7 4A2 2 0 0 0 3 8v8a2 2 0 0 0 1 1.73l7 4a2 2 0 0 0 2 0l7-4A2 2 0 0 0 21 16Z"/><path d="m3.3 7 8.7 5 8.7-5"/><path d="M12 22V12"/>',
};

// ---------------------------------------------------------------- 共用資料層的選用設定（見 docs/cloud-sync.md）。都照預設：localStorage 的鍵一直是 shopdesk.*，沒有要搬的舊鍵
export const STORAGE_PREFIX = APP_ID;
export const LEGACY_KEYS = {};
export const LEGACY_OUTBOX = null;
export const SYNC_OPT_IN = false;
export const SPREADSHEET_LOCALE = 'zh_TW';
export const SPREADSHEET_TIME_ZONE = 'Asia/Taipei';
