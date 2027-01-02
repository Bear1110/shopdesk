# 模組地圖（js/ 每個檔案做什麼、誰可以用誰、要改什麼去哪裡）

原始檔瀏覽器直接載入 ES modules（發布時 `tools/build.mjs` 才包成一檔）。檔案分五層，**只能往下呼叫**（上層 import 下層，不能反過來）：

```
畫面   app.js → *-page.js、sync-ui.js → view.js
         │
資料   model.js（畫面要的資料，只讀）
         │
寫入   archive-sync.js、stock.js、catalog.js、shopee.js、reprice.js、packing.js、photos.js、batch.js、history.js、inbox.js、returns-sync.js（＋共用的 lists.js、logs.js）
         │
規則   orders.js、order-state.js、order-log.js、returns.js、sheet.js、agent.js、keys.js、time.js、inventory.js、match.js、stats.js、stock-import.js、shopee-file.js、reprice-rules.js、xlsx.js（純函式：不碰 db、不碰畫面，都有測試）
         │
骨架   config.js（這個網站的）＋ reze-helper 共用檔：db.js、ui.js、strings.js、fields.js、cloud/*
```

**reze-helper 共用檔不要在這裡改**（清單在 `reze.lock.json`：`css/style.css`、`js/db.js`、`ui.js`、`lists.js`、`logs.js`、`update.js`、`strings.js`、`fields.js`、`tabbar.js`、`fontsize.js`、`install.js`、`aiimport.js`、`cloud/*`、`tools/build.mjs`、`tools/shot.mjs`、`tools/icon.mjs` 和共用測試）。從範本同步：`node ../reze-helper/tools/sync.mjs .`（`--check` 看有沒有被改過）。要改就去 reze-helper 改再同步回來。網站自己的設定在 `config.js`、樣式在 `css/site.css`。

- `cloud/sheet-choice.js` 是選表時這台資料怎麼辦的規則表，純函式、有測試，sync.js 和 sync-ui.js 都照它。
- **畫面**不直接 `db.insert/update` 業務資料：改庫存走 `stock.js`、改商品走 `catalog.js`、勾選（揀好、包好、確認寄出／取消）走 `packing.js`。
  例外只有設定頁自己的設定（欄位對應、AI agent 什麼時候撈，`db.setSetting`）和危險區（整個刪掉）。
- 規則層裡也分上下，只能往下 import：`time.js`、`keys.js` 最底 → `sheet.js` → `orders.js`、`agent.js`、`order-log.js` → `order-state.js`、`stats.js`（例如 `orders.js` 不能 import `order-state.js`，會繞成一圈）。
- **規則**不能 import `db.js`、`ui.js`：要資料的話由呼叫的人傳進來。這樣才能用 `node --test` 測。
- `ui.js` 一載入就會碰 DOM（`document.getElementById`）：會被 `node --test` 載入的檔案（寫入、規則層）不能 import 它。

## 畫面層

| 檔案 | 做什麼 |
| --- | --- |
| `app.js` | 骨架：路由（換頁時每頁記住捲到哪，回列表捲回原位；`PAGES`，`#pick`、`#pack`、`#pack=<揀貨單的 key>`、`#orders`、`#returns`、`#products`、`#product=<id>`、`#stats`、`#settings`）、事件分派（各頁的 `ACTIONS` 併在一起，`data-action` 找對應的函式）、同步狀態有變時重畫、開機 |
| `update.js`（共用）、`boot.js`、`/sw.js` | 換新版：發布的網站打開先用裝置上存好的（`sw.js`），新版在背景裝好，沒碰畫面就自己換、正在用就放提醒條；`boot.js` 是一般 script，主程式沒啟動起來時給「重新整理」（先丟掉存好的檔案）。發布時 `tools/build.mjs` 把 JS 包成一檔，見 `docs/deploy.md` |
| `tabbar.js` | 手機底部分頁列：往下滑縮成左下角一顆小圓，往上滑、點它、換頁、回到最上面展開。只切 `<html>` 的 `tabbar-collapsed`，樣式在 CSS（毛玻璃膠囊）。reze-helper 共用檔 |
| `view.js` | 各頁共用：畫面狀態 `state`（選的賣場、訂單的範圍和篩選…）、`current()`（這次畫面的資料）、`render()`、清單來源說明（`sourceMeta`、每個賣場和試算表的資料狀態 `dataStatus`／`drawDataSync`、沒有清單）、對應標示（`nameWithMark`：›／未對應／待確認對應）、導覽列上的目前賣場和賣場選單（`drawShopCtx`：分賣場的頁面畫完呼叫 `useShopPicker(m)` 才顯示；選單每個賣場寫哪時更新和狀態，開關、鍵盤在 `initShopMenu`；賣場只在這裡切，卡片裡沒有分頁）和賣場標籤（`shopTag`：色點照賣場順序、寫短名 `orders.shopShort`）、「還沒進來」那行（`fetchLine`，只列沒進來的賣場）、「要確認」的提醒、蝦皮商品旁的「›」「未對應」（`nameWithMark`，揀貨單和訂單共用）、點商品照片放大（`zoomThumb`／`zoomPhoto`，揀貨和包貨共用；`goto-product`、`zoom-photo` 的動作在 `app.js`）、沒填賣價的「沒填價格 ›」（`priceMark`，商品列表和統計共用）、提醒列（`alertRow`／`alertsOf`）、手機換短字的按鈕字（`labels`）、清單下面的「再顯示」（`moreBtn`，商品頁和統計頁共用）、數字卡（`tile`，傳 press 變成可以點的切換鈕）和卡上的大錢（`bigMoney`）、換頁或重畫（`go`）、出貨總覽三張卡（`shipOverview`）、揀貨單看哪些列（`shownLines`／`dueLines`）和「今天要出」的提醒（`dueReminder`，出貨、訂單頁；按鈕是 `pick-page.js` 的 `pick-due-start`）、新手三步驟（`onboarding`） |
| `pick-page.js` | 出貨區的揀貨單：還要揀的商品（開始批次後上面只有一行進度 `progressLine`，不放數字卡）、開始揀貨（選這批要哪幾筆；從「今天要出」的提醒直接開，`pick-due-start`）／結束批次、打勾、列印、揀完了（複製訂單編號、開賣家中心、開始包這批） |
| `pack-page.js` | 出貨區的包貨：一次一筆、每個商品打勾才能包好、跳過、打訂單編號找那一筆（即時篩、Enter 跳）；還沒揀的標出來、寫去哪裡拿，也能開只有這筆的揀貨單；有訂單連結就能在蝦皮開啟；這批的排前面 |
| `order-view.js` | 訂單的顯示片段（訂單卡、包貨共用：編號＋總額、標籤、備註、商品名稱、`itemsBrief`）和包好一筆（`packOne`：扣庫存、提示、復原） |
| `returns-page.js` | 退回包裹（`#returns`，在訂單底下）：每個賣場最後一次檢查、照要做的事分段的包裹卡（到門市待取回、要處理、留意、不用處理收起來），訂單紀錄裡有連結的能在蝦皮開啟。只看不改 |
| `orders-page.js` | 訂單：總覽（還沒包／待確認／全部）、取消包好（先確認）、待確認的訂單（寄出了／取消了先確認；全部當作寄出了在危險區、打字確認）。包貨在出貨區（`pack-page.js`） |
| `products-page.js` | 商品列表與詳細：篩選、庫存批（進貨、調整、移地點）、照片、蝦皮對應（猜對應）、AI 匯入、自訂清單卡 |
| `location-ui.js` | 一次填好幾個商品的地點（`fillLocationsModal`：商品列表「一次填地點」、揀貨單「沒寫地點」那組的「填地點…」共用），寫入走 `stock.fillLocations` |
| `reprice-ui.js` | 調價申請（`#reprice`）：新增申請（搜尋商品、「全部 N 款」加成一組、填價格和原因）、處理（複製給 AI agent、逐項打勾、完成／取消）、商品頁的「還沒處理」提醒。`ACTIONS` 併進 app.js |
| `shopee-ui.js` | 商品頁的蝦皮部分：匯入蝦皮商品檔、價格差異（勾選套用）、列表的「蝦皮售完」標籤和上面那行（匯入日期、幾個要看）、商品詳細的蝦皮規格。`ACTIONS` 併進 products-page 的 |
| `stats-page.js` | 統計（`#stats=<分頁>`：總覽／商品／買家／庫存，上面的賣場、期間各分頁共用；總覽放重點，點「看全部 ›」進分頁）：一段期間（7 天／30 天／全部／自訂日期）的數字卡（營業額、訂單、件數、平均一筆、買家、取消，跟前一段比）、每天（換看訂單／營業額／件數，照賣場分顏色）、各賣場、星期幾、幾點下單、商品排行（全部、換排序、再顯示；沒填賣價的標「沒填價格」，點了直接改價格）、買家與物流、庫存健康（五張數字卡就是切換鈕：快賣完、賣完了、快過期、賣不動〔可以選天數〕、壓的錢，下面一張全寬的表）。圖是 CSS 長條 |
| `settings-page.js` | 設定：給 AI agent 的指令、欄位對應、貼上清單、Google 同步、匯出／匯入、危險區 |
| `sync-ui.js` | 右上角同步狀態、登入（過期後點一下重新連線）、選試算表、頁面最上面的提醒條 |
| `fontsize.js`、`install.js` | 設定頁的「字體大小」「下載 App」卡（reze-helper 共用檔） |

## 資料層

| 檔案 | 做什麼 |
| --- | --- |
| `model.js` | `model({ shop })`：從訂單紀錄的本機副本＋打勾記錄算出畫面要的東西。同一份清單只解析一次（訂單紀錄一千多列）。`lines`／`past` 已經照選的賣場篩好，`allLines` 是全部賣場的（揀貨批次、包好用）；`split`（揀貨批次）、`orders`（訂單總覽）、`products`（蝦皮商品 → 儲位、照片）用到才算 |

## 寫入層

| 檔案 | 改什麼 |
| --- | --- |
| `stock.js` | 庫存批（進貨、改數量、移地點、出貨、取消出貨、一次補空白地點 `fillLocations`），每次都記一列「庫存異動」 |
| `catalog.js` | 商品（存商品＋價格紀錄 `priceHistory`（「改價格」走 `savePrices`，每筆可以有備註，用過的 `priceNotes`）、對／拿掉蝦皮商品、AI 匯入、同步時補蝦皮商品的其他身分 `learnKeys`（有疑慮的不學）、確認對應沒錯 `confirmMatch`／`matchOk`（settings `match.ok`）） |
| `shopee.js` | 蝦皮上的規格（`shopee_items`）：匯入一個賣場的檔（檔裡沒有的刪掉）、選錯賣場的檢查（`checkShop`）、商品頁一次要的（`overview`：蝦皮庫存、哪天匯入、價格差異）、套用價格（走 `catalog.savePrices`） |
| `reprice.js` | 調價申請（`price_requests`、`price_request_items`）：送出、打勾、完成（有勾的走 `catalog.savePrices`）、取消／復原 |
| `packing.js` | 畫面寫的勾選（marks）：揀好了、包好了／取消包好（＋扣庫存，扣了哪幾批記在 settings `shipped.*`；已經包好的不重扣 `isPacked`，取消前寫會加回幾件 `shippedUnits`；對應待確認的不扣）、加勾選＋復原（`addMarks`／`removeMarks`） |
| `photos.js` | 商品照片（壓縮、張數和總量上限） |
| `lists.js` | 使用者可以自己加的清單（reze-helper 共用檔；有哪些清單、名稱、說明、預設在 `config.js` 的 `LISTS`） |
| `batch.js` | 揀貨批次（開始、結束、取消 `cancel`、不是今天開的 `isStale`、揀貨中新進來的訂單）、揀貨例外（`issues`／`setIssue`／`issueText`，settings `batch.issues`） |
| `history.js` | 同步時：出貨了的訂單把包好時間寫進包貨紀錄、清掉勾選；欄位對應的設定 `aliasSettings` |
| `returns-sync.js` | 退回包裹兩個分頁（AI agent 寫的，網站只讀；用名稱找）同步時讀進來存在這台（`returns` 表，不同步）：清單整個讀、檢查紀錄只讀最後一段；讀不到只跳過、不讓同步失敗。自己一個同步步驟（`initReturnsSync`）；`currentReturns` 給畫面 |
| `inbox.js` | 訂單紀錄的本機副本（`inbox` 表，不同步；讀到的最後一段交給 `order-log.mergeTail` 壓縮、接起來）、貼上的清單（同步時接在訂單紀錄下面） |
| `logs.js` | 要接在紀錄分頁最下面的列（揀貨紀錄、庫存異動）先排隊，同步時寫上去（reze-helper 共用檔；分頁在 `config.js` 的 `LOG_TABS`） |
| `archive-sync.js` | 同步時多做的一步（`archiveStep`，`initArchiveSync` 用 `sync.addSyncStep` 掛上去）：讀訂單紀錄最後 `TAIL_ROWS` 列、貼上的清單接上去（`inbox.afterRead`）、包貨紀錄（`history.afterRead`）、學蝦皮商品的鍵（`catalog.learnKeys`）、揀貨中新進來的訂單（`batch.arrivals` → `sync.state.notice`） |

## 規則層（純函式，測試在 `test/<同名>.test.mjs`）

| 檔案 | 規則 |
| --- | --- |
| `time.js` | 日期、時間（台灣時間）：日期寬鬆轉換、撈取時間、同一次撈取、UTC → 台灣、畫面上的短日期（`shortAt`）、差幾天（`daysBetween`） |
| `keys.js` | 蝦皮商品的身分（`itemKeys`）、對到自己的商品（`infoOf`、`ownFields`）、對應有沒有疑慮（`matchIssue`、`normBrand`）、勾選的鍵（pick:／pack:／void:／sent:／batch:） |
| `sheet.js` | 訂單紀錄怎麼讀：欄位（`FIELDS`）和對應、每個賣場最新一次、不在清單上的訂單（`past`）、貼上的表格、圖片網址（`normImage`；放大用的蝦皮原圖 `fullImage`） |
| `orders.js` | 揀貨單、訂單清單、快速篩選、揀貨批次 |
| `returns.js` | 退回包裹：分頁內容 → 清單（同一筆留最後檢查的、分四種、期限快到／過了）、每個賣場最後一次檢查 |
| `order-log.js` | 存在瀏覽器的訂單紀錄：壓縮（`compact`，只留算畫面要的列，parseSheet 結果跟整份一樣）、跟上次存的接起來（`mergeTail`，用分頁最後幾列找接縫）、留幾天（`KEEP_DAYS`）、最多幾個字（`MAX_CHARS`） |
| `order-state.js` | 訂單的狀態（open／gone／shipped／cancelled）和時間門檻 `LIFE`、什麼時候清掉勾選（`shippedOrders`） |
| `agent.js` | 給 AI agent 的：指令（`agentPrompt`、`AGENT_PROMPT_VERSION`）、撈取時間、哪一次沒進來（`missedRun`） |
| `inventory.js` | 商品和庫存：庫存摘要、到期、篩選分組、排序、壓了多少錢、可以出貨的批、揀貨單的儲位、同一個商品的所有規格（`families`，調價申請「全部 N 款」用）、好幾個商品的價格範圍（`priceRange`）、統計頁庫存的五張清單（`stockLists`：快賣完、賣完了、快過期、賣不動、壓最多錢） |
| `match.js` | 猜蝦皮商品對到哪個自己的商品（打分數） |
| `stats.js` | 統計：銷量（`salesByProduct`）、一段期間的筆數、件數、營業額（買家實付＞小計＞單價×數量）、每天、各賣場、星期幾、幾點、商品排行、買家、物流；期間（`statsRange`）、賣不動看幾天（`idleWindow`、`lastSold`） |
| `stock-import.js` | AI 匯入的提示詞和回覆解析 |
| `xlsx.js` | xlsx → 二維陣列（每個工作表一個，自己解 zip、不加套件），跟 `sheet.parseDelimited` 配成一對 |
| `reprice-rules.js` | 調價申請：單號（`requestNo`，申請的台灣時間）、價格紀錄備註（`priceNote`）、把填的價格整理成要改的項目（`draftItems`，一組好幾個規格用同一個價、空白不改、要大於 0）、給 AI agent 的指令（`agentPrompt`） |
| `shopee-file.js` | 蝦皮賣家中心商品檔：讀 csv／xlsx（`parseShopeeFile`，xlsx 用第一個有標題的工作表）、每個商品的蝦皮庫存（`shopeeStock`）、價格差異（`priceDiffs`，特殊規格 `SPECIAL` 不算）。提醒（`shopeeAlert`）在 inventory.js：篩選要用 |

## 要改什麼去哪裡

| 想改 | 去 |
| --- | --- |
| 訂單紀錄的欄位、AI agent 的指令 | `sheet.js` 的 `FIELDS`（新欄位只能加最後）、`agent.js` 的 `agentPrompt` |
| AI agent 什麼時候撈、「還沒進來」的提醒 | 設定頁的 `scheduleRow`（`settings-page.js`）、`history.agentTimes`／`remindTimes`、`agent.missedRun`、`view.dataStatus`、`view.drawShopCtx`（導覽列那顆和選單上那個賣場加 ⚠） |
| 什麼算「現在要出的」「要確認」、多久當作寄出了 | `sheet.js` 的 `parseSheet`、`order-state.js`（狀態和時間門檻都在那裡）；parseSheet 開始用到別的列時一起改 `order-log.js` 的 `compact` |
| 瀏覽器存多少天的訂單、存多大 | `order-log.js` 的 `KEEP_DAYS`、`MAX_CHARS`（量單量變大時：`node tools/order-volume.mjs`） |
| 揀貨單怎麼合併、排序、分段 | `orders.js` 的 `pickList`、`pickGroups` |
| 包貨 | `pack-page.js`（包好走 `order-view.js` 的 `packOne`） |
| 訂單卡長怎樣、訂單頁的按鈕 | `order-view.js`（片段）、`orders-page.js`（排法） |
| 包好時怎麼扣庫存 | `packing.js`（流程）、`stock.js` 的 `ship`、`inventory.js` 的 `goodLots`（扣哪批） |
| 商品頁的篩選、排序 | `inventory.js` 的 `FILTER_GROUPS`、`SORTS`（照名稱排時有庫存的在前） |
| 銷量、快賣完 | `stats.js` 的 `salesByProduct`、`inventory.js` 的 `daysLeft` |
| 調價申請（申請、處理、給 AI agent 的指令） | `reprice-rules.js`；寫入 `reprice.js`、畫面 `reprice-ui.js` |
| 蝦皮商品檔怎麼讀、價格差異怎麼算 | `shopee-file.js`；畫面在 `shopee-ui.js` |
| 猜對應的規則 | `match.js`（改完拿 `REALDATA/` 跑一次） |
| 同步時多做一件事 | `archive-sync.js` 的 `archiveStep`（共用同步在拿待同步的修改之前跑它，寫的東西跟這一輪一起送）；要另外一步就再 `sync.addSyncStep` |
| 資料表、紀錄分頁、自訂清單 | `config.js` 的 `TABLES`（sheetId 只能新增）、`LOG_TABS`、`RETIRED_SHEET_IDS`、`LISTS`；改了跑 `test/compat.test.mjs` 確認舊資料還讀得進來 |
| 樣式、顏色 | `css/site.css`（顏色只寫在 `:root` 變數；`css/style.css` 是範本的不要改） |
| 統計頁的數字、圖 | `stats.js`（怎麼算）、`stats-page.js`（怎麼畫） |
| 新的一頁 | 新增 `xxx-page.js`：export 畫面函式和 `ACTIONS`，資料從 `view.current()` 拿；在 `app.js` 的 `PAGES`、`ACTIONS` 加上去，`index.html` 加分頁 |

為什麼這樣分、哪些做法是踩過坑才定的：見 [decisions.md](decisions.md)。
