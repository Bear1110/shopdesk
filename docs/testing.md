# 測試

## 單元測試

```sh
npm ci               # 第一次：裝 esbuild（只有建置要用，版本寫死在 package-lock.json）
node --test          # 在專案資料夾裡（Node 22+）；含 test/build.test.mjs（發布的檔案齊不齊、版本對不對）
node --experimental-websocket tools/flows.mjs   # 主要流程的瀏覽器測試（自己開伺服器、塞假資料、真的點），全部 ✓ 才算；失敗截圖在 tools/.flows/
npm run build && SITE=dist node tools/flows.mjs  # 同一套流程測發布的網站（合併壓縮過的）
PLAYWRIGHT=<playwright-core/index.js> BROWSER=<chrome> node tools/updates.mjs  # 打開先用裝置上的版本、有新版換過去（sw.js、update.js、boot.js、build.mjs 改了要跑）
```

- `test/core.test.mjs`：骨架（型別整理、待同步、同步合併、備份、分頁編號）。保留。
- `test/orders.test.mjs`：待出貨清單的規則。
- `test/ui.test.mjs`：UI 規則（見 [ui-guidelines.md](ui-guidelines.md)）。新增畫面檔案要加進它的 `FILES`。
- 你的規則（計算、帳務、匯入配對）每條都要有測試，**只用假資料**。改計算一定補測試再跑。
- 測試裡要用 `db` 時先 `db._reset({ 表: [...] })`，不會碰到 localStorage。
- `test/ui.test.mjs` 也擋「表單送出沒經過 `guardSubmit`」（連點儲存會存成兩筆）。`formModal`、`confirmTyped` 已經用了，自己寫 `form.onsubmit` 時包一層：`await guardSubmit(form, async () => { … })`，丟錯誤會自動寫「還沒存：…」在表單的 `.form-error`；搜尋這種不存東西的表單，在那一行註明「不存東西」。

## 畫面截圖（UI 改完一定跑）

```sh
python -m http.server 8765 --bind 127.0.0.1                 # 另開一個視窗，在專案資料夾裡
node tools/shot.mjs shots http://localhost:8765/ "#items" "#settings"
```

- 用無頭 Edge（Windows）／Chrome，每頁截電腦 1280 寬（`d-*.png`）和手機 390 寬（`m-*.png`）。
- 手機上檢查整頁要左右捲、或有東西超出螢幕被切掉（表格放進 `.table-wrap` 這種自己會左右滑的框就不算）。和畫面上的 console error 最後一起印出來，有就 exit code 1。
- **自己打開截圖看**。
- 要點按鈕、填表單：複製 `tools/shot.mjs`，在 ★ 那段用 `evalJS()` 操作，例如：

```js
await evalJS(`document.querySelector('[data-action=new-item]').click()`);
await evalJS(`(() => { const f = document.querySelector('#modal form'); f.elements.name.value = '測試'; f.requestSubmit(); })()`);
await shot('d-after-add', false);
console.log(await evalJS(`(async () => (await import('/js/db.js')).count('items'))()`));
```

- 列印版面：CDP 的 `Page.printToPDF` 可以輸出 PDF 檢查（color-picker 用來核對單據）。
- 截圖資料夾不要 commit（裡面可能有資料）。
