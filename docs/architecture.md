# 架構

純前端、沒有後端、沒有 build。瀏覽器直接載入 ES modules。

```
index.html            導覽列、CSP、#page（畫面）、#modal（共用的 <dialog>）、#toast-container
css/style.css         全部樣式
js/                   每個檔案做什麼、誰可以用誰、要改什麼去哪裡：見 modules.md
test/                 node --test（規則層每個檔案一份）
```

## 原則

- **畫面和規則分開**：計算、商業規則放獨立模組（例如 color-picker 的 `calc.js`、`ledger.js`），有單元測試；`app.js` 只負責畫面。
- **寫入集中**：會影響正確性的寫入（帳務、鎖定）包在一個模組裡（color-picker 的 `shipping.js`），畫面不直接 `db.update` 那些表。
- **存四捨五入後的值、存快照**：單據的金額在產生當下算好存起來，之後規則改了、價格變了，舊單據重印還是一樣。
- **本機優先**：所有操作同步寫進 localStorage，雲端同步在背景。網路斷了照常用。一張表一個 key（`<APP_ID>.t.<表>.v1`）：只重寫改到的表，某張表大到存不進去也不會拖累別張。
- **一個 id 規則**：`db.insert` 用時間產生遞增 id，多台裝置同時新增不會撞號。跨裝置辨識列用 `SCHEMA[t].key`（預設 `id`）。
- **事件委派**：所有按鈕 `data-action`，`document` 上一個 click handler 查 `ACTIONS`。CSP 擋 inline script，也讓重畫畫面後不用重新綁事件。
- **路由**：`location.hash`（`#items`、`#customer=12`），`render()` 依 hash 畫頁面。

## 資料流

```
使用者操作 → db.insert/update/remove → localStorage ＋ 記成待同步 → db.onChange → 重畫提醒條、sync-pill
                                                     ↓ 2 秒後
                              sync.syncNow → 讀試算表 → mergeTable → 寫回 → sync.onRemoteChange 的監聽重畫
```

## 本機執行

`start.bat`（雙擊）＝ `python -m http.server 8020 --bind 127.0.0.1`。直接雙擊 `index.html` 是空白頁（瀏覽器不允許從 file:// 載入模組）。
資料綁定網址：一直用同一個網址（`localhost:8020`）打開，換 port 等於換一個空的資料庫。

為什麼是現在這樣（訂單來源、庫存、對應、試算表）見 [decisions.md](decisions.md)。
