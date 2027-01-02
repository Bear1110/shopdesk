# shopdesk（賣場小星星）— 給 Claude 的工作準則

用 reze-helper 範本做的純前端工具。骨架的規則照 `docs/`（UI 準則、同步、危險區…）。

**reze-helper 的共用檔不要在這裡改**：清單在 `reze.lock.json`（`css/style.css`、`js/db.js`、`js/ui.js`、`js/lists.js`、`js/logs.js`、`js/update.js`、`js/strings.js`、`js/cloud/*`、`tools/build.mjs`、`tools/shot.mjs`、共用測試…），用 `node ../reze-helper/tools/sync.mjs .` 從範本同步，`--check` 檢查有沒有被改過；要改就去 reze-helper 改再同步。這個網站自己的東西放 `js/config.js`（資料表、紀錄分頁、清單）、`css/site.css`（樣式）和自己的模組。
這是「管理賣東西」的起點，**需求還在長**：新功能優先做成讀同一份訂單清單（訂單紀錄）的新頁面或新規則，不要把現有的寫死。

**改資料流、訂單來源、庫存、蝦皮對應、試算表結構之前，先讀 [docs/decisions.md](docs/decisions.md)**：那裡記著為什麼是現在這樣、哪些「簡化」以前出過事。要推翻其中一條先問使用者，改完一起更新。

## 資料流

```
AI agent（任何第三方排程 agent，例如 Muse；每天在設定頁排的時間撈，settings agent.times，預設 09:00；用使用者授權的 Google 存取）
  └→ 撈蝦皮「待出貨」（訂單狀態：全部＝待處理＋已處理），接在試算表「訂單紀錄」分頁最下面（sheetId 901，ARCHIVE_TAB），從來不清
        └→ 網站同步時讀最後一段（sheets.readTail，TAIL_ROWS 列；js/archive-sync.js 掛在 sync.addSyncStep → js/inbox.js）
              └→ 壓縮、跟上次存的接起來，存在這台電腦（js/order-log.js：重複撈到的列只留算畫面要的，最多 KEEP_DAYS 天、MAX_CHARS 字）
              └→ js/orders.js 算出每個賣場最新一次撈到的（揀貨單、訂單）＋以前撈到過、現在不在的（past，訂單總覽）
```

- 試算表是網站建立的（`SHEET_MODE: 'pick'`，shopdesk 自己的 Cloud 專案 shopdesk-518906，同意畫面正式版）。
  網站只有 `drive.file` 權限，**讀不到 AI agent 自己建的試算表**，所以一定是網站先建、再把網址給 AI agent。
- **資料不丟**（使用者要累積下來做統計、管理）：
  - 「訂單紀錄」分頁（`ARCHIVE_TAB`，sheetId 901）：**唯一的訂單來源**。AI agent 每次撈完接在最下面、永遠不清；網站每次同步只讀最後 `TAIL_ROWS` 列，不會越讀越慢；存進瀏覽器前壓縮、跟上次存的接起來（`js/order-log.js`，見下面 inbox），所以看得到的天數不會跟著單量變短（最多 `KEEP_DAYS` 天）。
    同一筆訂單每次撈都會出現：第一次≈進單、狀態從待處理變已處理≈安排出貨、最後一次≈出貨或取消。統計頁之後要看更久的，打開時再多讀。
    舊的「蝦皮待出貨」分頁（sheetId 900，AI agent 每次清掉重寫）停用了：清掉重寫會讓下午撈到、晚上沒撈到的訂單直接不見。不再建、不再讀，編號在 `RETIRED_SHEET_IDS` 留著認得舊表。
  - 「包貨紀錄」分頁（`PACK_LOG_TAB`，sheetId 902）：訂單出貨（不在清單上、最後打勾超過 `LIFE.forgetDays` 天）後，網站把「包好了」的時間轉成台灣時間接在最下面，再刪掉那筆訂單的所有勾選（`history.afterRead` ＋ `order-state.shippedOrders`）。`marks` 只留清單上的訂單：它每次同步整份上下傳、也存在瀏覽器（約 5MB 上限），不能拿來當永久紀錄。兩台裝置同時處理可能寫兩次，統計時用訂單編號去重。
  - 包貨紀錄在同步裡、讀完「訂單紀錄」之後、拿待同步修改之前做（`js/archive-sync.js` → `js/history.js`），用試算表讀到的原始內容：貼上的清單不參與。
  - **時區**：`marks.at` 是 UTC（骨架的 `db.nowSQL`），寫進包貨紀錄時才轉台灣時間（`time.localTime`）；其他日期都是台灣時間。
- 紀錄分頁（`config.js` 的 `LOG_TABS`：訂單紀錄、包貨紀錄、揀貨紀錄、庫存異動）不在 `TABLES` 裡：只會被接在最下面或讀最後一段，不走資料表的同步。建表時寫好第一列標題（訂單紀錄用 `sheet.HEADER_ROW`），之後共用 sheets.js 會補回被刪掉的分頁。
- 同步時要多做的事（讀訂單紀錄、貼上的清單接上去、包貨紀錄、學蝦皮商品的鍵、揀貨中新進來的訂單）都在 `js/archive-sync.js` 的 `archiveStep`，`app.js` 開機時 `initArchiveSync()` 用 `sync.addSyncStep` 掛上去：在共用同步拿待同步修改之前跑，寫的東西跟這一輪一起送。
- **退回包裹**：另一個 AI agent 檢查蝦皮的退貨、退回包裹，自己建、自己更新「退回包裹清單」「退回包裹檢查紀錄」兩個分頁（sheetId 是 agent 建的、不固定，網站用名稱找、欄位用標題找）。網站**只讀不寫**：同步時讀進來存在這台（`js/returns-sync.js`，`returns` 表），`#returns` 頁顯示。
- `js/inbox.js`：訂單紀錄存在這台電腦（`inbox` 表，不同步）。同步讀到的最後一段先交給 `order-log.mergeTail`：用上次記的分頁最後 `SEAM_ROWS` 列（`seam`）找接縫，接上就把新的列接在存的後面再壓縮（`compact`）；接不上（兩次同步中間多了超過一段、分頁被改過、欄位對應變了）就只用這次讀到的，跟以前一樣。
  壓縮只留各賣場最新一次、每筆訂單最後一次的整列，第一次撈到、狀態改變、賣場第一次出現的列只留認得出是誰的欄位；**parseSheet 算出來的跟整份一樣**（`test/order-log.test.mjs` 逐項比揀貨單、訂單、待確認、包貨紀錄、統計）。改 `parseSheet` 用到哪些列（例如開始用「第一次撈到」的其他欄位）要一起改 `compact` 留的列。
  舊版存的（讀到的原樣，沒有 seam）讀得進來，下次同步照樣接。使用者「貼上清單」先存本機（畫面馬上看得到），下次同步照分頁的標題順序接在最下面（`inbox.afterRead`，分頁少的欄位加在標題右邊）；
  撈取時間＝貼上的時間、賣場照選的，所以貼上的就是那個賣場最新的一次撈取。剛寫上去的貼上列記在 `sent`（存的最後幾列），下次接之前先拿掉（分頁讀回來會再出現）。`inbox.json` 可能上百萬字：不同步的表不套共用 db.js 的「一格最多 MAX_CELL 字」。
- **訂單不會默默不見**：最新一次沒撈到、還沒包好、`LIFE.goneHours` 內（時間門檻都在 `js/order-state.js` 的 `LIFE`，文件不寫數字）的訂單是「待確認」（`order-state.allOrders` 的 state 'gone'，卡片標「待確認：訂單未出現在最近一次待出貨清單」，`view.goneTag`），請使用者按「寄出了」（＝包好了，扣庫存）或「取消了」（都要先確認）（`void:<訂單>` 勾選，不扣，留 `LIFE.voidDays` 天）。
  超過 `LIFE.goneHours` 沒確認的當作寄出了。勾選清理（`shippedOrders`）用「最後一次撈到」算離開清單多久，不是打勾的時間。

## 檔案怎麼分

完整的模組地圖（每個檔案做什麼、分層、只能往下呼叫、要改什麼去哪裡）在 [docs/modules.md](docs/modules.md)；**加檔案、搬函式之後要更新它**。
一頁一個檔案（`js/pick-page.js`、`pack-page.js`、`orders-page.js`、`products-page.js`、`settings-page.js`），各自 `export` 畫面函式和 `ACTIONS`，`app.js` 只有路由、事件分派、開機。
各頁要的資料從 `view.js` 的 `current()` 拿（= `js/model.js` 的 `model({ shop })`，已經照選的賣場篩好；`allLines` 是全部賣場的），不要自己 parse 清單。
規則（純函式）放 `sheet.js`／`orders.js`／`order-state.js`／`agent.js`／`inventory.js`／`match.js` 這些有測試的模組；改資料的放 `stock.js`／`catalog.js`／`packing.js`。新頁面照這個切法加一個檔案。

## 規則（js/sheet.js、orders.js、keys.js、order-state.js，改了一定補 test/ 底下同名的測試；sheet、keys 的在 test/orders.test.mjs）

- 欄位依標題名稱對應（`FIELDS` 的 label＋aliases，忽略大小寫、全半形、空白標點）；使用者可在設定頁加寫法（settings `alias.<欄位>`）。
  認不得的欄位留在 `line.extra`，**不要丟**：之後的功能（例如金額、地址）可以直接用。
- 每個賣場只看它**最新一次**撈取（`normRun`：撈取時間到分鐘；同一次寫的撈取時間差 `time.RUN_GAP_MS` 內算同一次），同一天撈好幾次也分得開；同一筆訂單同一個商品重複只算一次，用最新的那列。
  沒寫撈取時間的列（自己手動加的）一律算清單上的。
- 商品圖片只收網址（`normImage`，=IMAGE() 裡的也抓得出來）：一格最多 5 萬字，base64 圖片塞不下也拖慢同步。CSP 的 img-src 開了 https:。
- 欄位照 AI agent 實際給的排（2026-12-14 樣本，`REALDATA/` 有一份，不進 git）。
  **新欄位只能加在 `FIELDS` 最後**：「訂單紀錄」是 AI agent 一直往下加的，中間插欄位舊的列會錯位。
- 好幾個賣場：每列有「賣場」（`shop`），`parseSheet` 回傳 `shops`（每個賣場最新一次，撈取時間、提醒哪個賣場今天還沒進來）。很久沒撈的賣場照樣在（不會默默不見，「不是今天的」提醒會一直在）；
  沒寫賣場的舊資料，有寫賣場的撈得比它新就是被取代了。導覽列上的目前賣場（`state.shop`，每台裝置記，分賣場的頁面才出現）選賣場，`model()` 過濾；看全部而且有好幾個賣場時（`multiShop`）每筆標賣場。
- 「狀態」（待處理／已處理）：已處理的訂單標「蝦皮：已安排出貨」。**用詞規則**：蝦皮那邊的狀態一律加「蝦皮：」前綴、只當參考；在這裡按的寄出了／取消了標「本站記：」（不是去蝦皮查的）；包好了是使用者自己的工作，不加前綴。網站自己比對出來的（例如最新一次沒撈到）不能寫成「蝦皮：…」，寫「待確認：…」並附那次清單的時間（2026-12-24 使用者指定「待確認：訂單未出現在最近一次待出貨清單」）。試算表的欄位標題是資料，不改。「待確認」的訂單也可能是漏撈，用詞不要說死成「已經離開」。「訂單連結」有的話訂單卡上「在蝦皮開啟」。
  訂單編號、選項ID 在蝦皮是全平台唯一的，不會跨賣場撞號，所以打勾、商品鍵不用加賣場。同一個東西在兩個賣場的選項ID 不同：揀貨單靠「對到同一個商品」（`productId`）合成一列，打勾用那一列的 `lineKeys`。
- 同一個商品：`opt:<選項ID>` 優先，再來 `sku:<選項貨號或商品貨號>`，都沒有用 `名稱｜規格`（`itemKey`）。`products` 表用這個當 key 記儲位；之後的商品集合也對這個鍵。
- 讀分頁用 UNFORMATTED_VALUE＋日期 FORMATTED_STRING：12 位數的 ID 不會被顯示格式弄壞；代價是只靠顯示格式補出來的前導 0（貨號 00123）會不見（選項ID 優先，影響小）。
- 2026-12-14 商品鍵從 `sku:`／`名稱｜規格` 改成 `opt:<選項ID>` 優先：當時還沒人有資料，沒做轉換。之後再改鍵要把 products、marks 一起轉。
- **改了給 AI agent 的指令的步驟（`agent.agentPrompt`），`AGENT_PROMPT_VERSION` 要加一**：AI agent 排程裡的是當初貼的那份，不會自己更新。版本不同時最上面的提醒條和設定頁會提醒「指令更新了」（`history.promptOutdated`，複製時 `markPromptCopied` 記版本）。只改時間、網址不用加。忘了加的話 `test/agent.test.mjs` 的指令指紋會擋（改版本時一起換指紋）。
- AI agent 給的圖片網址約一半是 404（它自己拼的）：破圖換成空白框（app.js 的 error 捕捉）。
- 打勾記在 `marks`（`pick:<訂單>#<商品>`、`pack:<訂單>`），取消就刪列。
- **出貨區**（底部「出貨」）＝揀貨（`#pick`）＋包貨（`#pack`，`js/pack-page.js`）。兩種做法都要順（2026-12-20 使用者決定）：一批一批（揀完按「開始包這批」）、一筆一筆（直接到包貨，還沒揀的標「還沒揀」、寫去哪裡拿，包好時一起算揀好）。訂單頁只當總覽，不放「開始包」。
- **揀貨批次**（`js/batch.js`）：按「開始揀貨」先選這批要哪幾筆（預設全部，`start` 的 `only`），還要揀的訂單（還沒包、還有商品沒揀：`ordersToPick`）各記一筆 marks `batch:<訂單>`，
  批號／開始時間在 settings `batch.current`；之後不再加。存成一筆一筆的 marks，兩台裝置同時開始會合在一起、不會互相蓋掉。
  新進來的放「下一批」、這批有但清單上沒有的標「待確認」（`batchSplit`，標籤是 view.js 的 `GONE_TAG`）。沒開始時揀貨單只能看、不能勾。
  「結束這批」把揀貨紀錄那一列記在 settings `batch.closed.<批號>`、清掉 batch 標記；同步時寫進「揀貨紀錄」（`PICK_LOG_TAB` 903），成功才刪（跟包貨紀錄一樣）。
  揀貨中同步讀到新訂單：`batch.afterRead` 回報幾筆，走 `sync.state.notice` 提示。批號每天從 1 開始（settings `batch.seq`）。結束不會自動算包好（使用者決定的）。

## 名稱、顏色

名稱改 `js/config.js` 的 `APP_NAME`（安裝成 App 的名字另外在 `manifest.webmanifest`）；主題色改 `css/site.css` 的 `--accent` 一行。底色是奶油色亮色系（`css/site.css` 的 `:root`），主題色的深淺用 `color-mix` 跟著算。
顏色只能寫在 `:root` 的變數（`test/contrast.test.mjs` 會擋），主題色當底色用 `--accent-fill`／`--on-accent-fill`。共用樣式在 `css/style.css`（範本的，不要改），這個網站自己的規則都在 `css/site.css`。表格用範本的 `m-list`＋`data-m`（手機變卡片）、列印用 `print-table`。

## 商品與庫存（js/inventory.js 規則、js/stock.js 改庫存、js/catalog.js 改商品、js/lists.js 自訂清單、js/products-page.js 畫面）

- 不做會計帳本：`catalog`（商品）＋`lots`（庫存批：地點、數量、到期日、進貨日、進價、狀況、備註），現在的數量就存在批上。
- **改庫存一律走 `stock.js`**（addLot／setQty／moveQty／editLot／fillLocations／removeProduct）：每次都要原因，排一列「庫存異動」（`STOCK_LOG_TAB` 904）。
  畫面不要直接 `db.update('lots')`。數量變 0 的批會刪掉；`moved_at` 是最後一次減少的時間（算「多久沒動」）。沒填狀況 stock.js 自己補清單第一個。
- **改商品走 `catalog.js`**（saveProduct／linkShopee／unlinkShopee／importPlan）：「一個蝦皮商品只能對到一個商品」在這裡檢查，哪個畫面寫都一樣。照片走 `photos.js`（add／remove／restore）。
- 要寫進紀錄分頁的列都走 `js/logs.js`：存在 `pending_log` 表（會同步，哪台裝置都能送），同步時寫上去、成功才刪。揀貨紀錄也走這裡。
- 狀況、異動原因、商品狀態、地點都是可以自己加的清單（settings `list.<名稱>`，名稱、說明、預設在 `config.js` 的 `LISTS`，讀寫用共用 `lists.js` 的 listOf／firstOf／saveList）：不要把選項寫死在畫面裡。
- 篩選（`FILTER_GROUPS`）：每組選一個、組跟組是「而且」；數字是「這組改選這個」會剩幾個。要加新的篩選就加一組。
  商品頁每次重畫先 `productRows` 算好每個商品的篩選值、搜尋字、名稱、壓的錢，篩選、計數、排序、搜尋都用這份，不要在比較函式裡重算。
- 蝦皮商品記在商品的 `shopee`（逗號分隔），**一個蝦皮商品記好幾個身分**（`keys.itemKeys`：選項ID、貨號、名稱｜規格），比對時任何一個對上就算：
  AI agent 寫的有選項ID、貼上的蝦皮匯出檔沒有，兩種都對得到。同步時 `catalog.learnKeys` 把已經對到的蝦皮商品其他身分補上去。對應／拿掉都是一組鍵（`linkShopee`／`unlinkShopee`）。
- **包好了自動扣庫存**（`js/packing.js`）：從對到的商品狀況正常、沒過期、最早到期的批扣（`stock.ship`，記「出貨」），扣了哪幾批記在 settings `shipped.<訂單>`；
  取消包好原樣加回去（`stock.unship`，扣光被刪的批重建，記「取消出貨」）。訂單出貨離開清單後 `history.afterRead` 清掉那筆紀錄。沒對到商品、庫存不夠的不扣成負的，提示裡說。
  已知：包好之後買家取消、訂單從清單消失，會被當成出貨，庫存不會自己加回去（要手動調）。
- 揀貨單的儲位：對到的商品、正常狀況、最早到期那批的地點（`shopeeIndex`）。有建商品時，還沒對到的在揀貨單、訂單頁標「未對應」（`view.nameWithMark`）。
- **猜對應**（`js/match.js`，純函式有測試）：打分數不是搜尋。自己商品的名稱＋規格（中文兩字一組、英文一個字算兩倍、縮寫也算）被蝦皮標題蓋到多少，
  品牌另外加減分、容量一樣加分不一樣大扣、規格字加分、同一個蝦皮商品ID 的別的規格對到的同品牌同名稱加分；≥ `MIN_SCORE` 才列，只猜不自動對。
  調規則時拿 `REALDATA/` 的樣本和盤點表跑一次看前幾名（12/14 樣本 10 個全部第一名猜中）。
- 匯入只剩 AI 匯入（`js/stock-import.js` 的 `IMPORT_PROMPT`／`planFromAI`，純函式有測試）；寫進資料庫走 `catalog.importPlan` → `stock.importLots`（整批只排一次「匯入」異動）。
  舊盤點表 CSV 的專用轉換用過一次就拿掉了（舊表上的盤點歷史分頁 905 留著不動）；整份搬家用設定頁的匯出／匯入 JSON。
  `catalog.monthly_out`（推估每月賣幾件）是當時匯入算的，算「快賣完」（`daysLeft`）。
- 商品照片（`js/photos.js`）：`photos` 表（sheetId 8）一張一列，canvas 壓成 JPEG、一張 ≤ 38000 字（試算表一格 5 萬字），一個商品最多 10 張，全部加起來上限約 1.5MB（`MAX_TOTAL_CHARS`）：瀏覽器全部約 5MB，照片表雖然自己一個 key（存不進去不會拖累別張），塞滿了別張表一樣沒空間。
  揀貨單、商品列表用第一張；沒有的話用蝦皮的商品圖（`catalog.image`，從蝦皮商品建立時帶的）。
- 商品表單的「蝦皮選項ID」：存成 `shopee` 裡的 `opt:<ID>`（`optionIds`／`withOptionIds`），其他鍵（貨號、名稱｜規格）保留。
- 「壓的錢多」（`stockValue`）：進價 0 跟沒填分不出來（real 欄位空白存成 0），都當沒填。每批用這批進價 → 商品預設成本 → 售價估，`estimated` 是用售價估的部分，畫面要標出來。
- 篩選有「庫存」分段（`QTY_BUCKETS`）；「先到期」排序用 `nextExpiry`（不算已經過期的），要看過期的用「提醒 → 有過期的」。
- **蝦皮商品檔**（`js/shopee-file.js` 讀檔和規則、`js/shopee.js` 寫入、`js/shopee-ui.js` 畫面）：賣家中心「大量更新」下載的 csv／xlsx（xlsx 用 `js/xlsx.js` 自己解 zip，不加套件），標題照名稱找；Excel 存過、ID 變科學記號的直接擋。
  一個規格一列存在 `shopee_items` 表（sheetId 10，key 選項ID），記價格、庫存、哪個賣場（拍賣／商城，匯入時選）、匯入日期；同一個賣場重新匯入，檔案裡沒有的規格刪掉。
  商品的蝦皮庫存＝對到的 `opt:` 規格庫存相加（`shopeeStock`），對到的都不在檔裡＝不知道（不是 0）。「提醒」篩選多「蝦皮：售完」（在賣但全部 0）、「蝦皮：還有貨」（沒在賣但還有）。
  價格差異（`priceDiffs`）不算盒損／即期／出清的規格（`SPECIAL`）；好幾種價格的讓使用者選；預設只勾在賣的。套用走 `catalog.savePrices`（記價格紀錄）。
- **調價申請**（`js/reprice-rules.js` 規則、`js/reprice.js` 寫入、`js/reprice-ui.js` 畫面，`#reprice`）：要改蝦皮價格的人在網站申請（選商品、填拍賣／商城要改成多少、寫說明）。「所有款」：搜尋結果旁「全部 N 款」把品牌＋名稱一樣的規格（`inventory.families`）加成一組、填一次價格，可以拿掉其中幾款；每組可以寫原因（存在每一項的 `reason`），
  處理的人「複製給 AI agent」叫它去蝦皮改，回來逐項勾「有調了」（勾了馬上存，換裝置也看得到）、按「完成」：有勾的走 `catalog.savePrices`（價格紀錄備註「調價申請 <單號>：原因」，`priceNote`），沒勾的記成沒調。
  `price_requests` 一張一列（單號＝申請的台灣時間到秒 1218-143205、狀態 open／done／cancelled、申請和完成的帳號、時間），`price_request_items` 一項一列（商品、哪個價格、申請時的價格、要改成多少、結果）。
- 待做：包好時自動扣庫存（要先把蝦皮商品對好）；monthly_out 之後改用「庫存異動」裡的出貨算。

## 試算表分頁的 sheetId（都在 `js/config.js`）

`TABLES`：settings 1、marks 2、lots 5、pending_log 6、catalog 7、photos 8、prices 9、shopee_items 10、price_requests 11、price_request_items 12（`inbox`、`returns` 不同步）。`LOG_TABS`：訂單紀錄 901、包貨紀錄 902、揀貨紀錄 903、庫存異動 904。`SYNC_META_TAB`：隱藏的 `_sync` 91（共用同步記版本）。停用（`RETIRED_SHEET_IDS`，舊表上的不動也不重用）：3（第一版 products）、4（第一版 batches）、900（蝦皮待出貨）、905（盤點歷史）。只能新增、不能改號或重用。
舊資料怎麼還讀得進來（localStorage key、舊試算表、舊備份）由 `test/compat.test.mjs` 擋著：改資料表、分頁、備份格式時要一起過。

## 一定要遵守

- 用繁體中文、白話；UI 照 `docs/ui-guidelines.md`；改完 `node --test` 全過，**再跑 `node --experimental-websocket tools/flows.mjs`**（主要流程真的點一遍，全部 ✓ 才算；改到載入、建置的話 `npm run build` 後 `SITE=dist` 再跑一次，見 `docs/testing.md`），UI 改了另外跑 `tools/shot.mjs` 看電腦＋手機截圖。
  加了新流程（新按鈕、新頁面）就在 `tools/flows.mjs` 加一段檢查；載入、換新版（`sw.js`、`update.js`、`boot.js` 的重新整理）在 `tools/updates.mjs`。
- **真實資料不進 git**：訂單、買家帳號、地址、電話只放 `REALDATA/`（gitignore）。測試、截圖腳本只用假資料（buyer_a、A1…）。
- 這是公開 repo（GitHub Pages，push main 後 GitHub Actions 跑測試、建置才發布，見 `docs/deploy.md`）：commit 前掃 diff。
