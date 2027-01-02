// 主要流程的瀏覽器測試：自己開伺服器、自己塞假資料、真的點按鈕，檢查結果。改了畫面或流程跑一次。
//
//   node --experimental-websocket tools/flows.mjs        （Node 22 以上不用加 --experimental-websocket）
//   SITE=dist node tools/flows.mjs                       測發布的網站（先 npm run build）：原始檔和 dist/ 各跑一次
//
// 全部通過 exit 0；有失敗的印出哪一項、exit 1，截圖在 tools/.flows/（不進 git）。
// 瀏覽器自動找（同 tools/shot.mjs），找不到就設 BROWSER=<瀏覽器執行檔路徑>。資料全部是假的。
// node --test 測規則（純函式）；這支測「畫面接起來對不對」：按鈕有沒有反應、資料有沒有寫對、手機會不會左右捲、有沒有錯誤。

import { spawn } from 'node:child_process';
import { writeFileSync, mkdirSync, statSync, readdirSync, rmSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { homedir } from 'node:os';
import { resolve, join } from 'node:path';
import { serve } from './serve.mjs';

const ROOT = fileURLToPath(new URL('..', import.meta.url)); // import.meta.dirname 要 Node 20.11 以上
const OUT = join(ROOT, 'tools', '.flows');
const SITE = process.env.SITE ? resolve(process.env.SITE) : ROOT; // 要測的網站：原始檔，或 tools/build.mjs 產生的
rmSync(OUT, { recursive: true, force: true });
mkdirSync(OUT, { recursive: true });
if (typeof WebSocket === 'undefined') { console.error('Node 20 要加 --experimental-websocket（或換 Node 22 以上）'); process.exit(1); }

// ---------------------------------------------------------------- 伺服器、瀏覽器

const server = await serve(SITE);
const BASE = server.base;

function candidates() {
  if (process.platform === 'win32') return ['C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe', 'C:/Program Files/Google/Chrome/Application/chrome.exe'];
  if (process.platform !== 'darwin') return ['/usr/bin/google-chrome', '/usr/bin/chromium', '/usr/bin/chromium-browser'];
  const pw = `${homedir()}/Library/Caches/ms-playwright`;
  const ver = (n) => Number(n.split('-').pop());
  let shells = [];
  try {
    shells = readdirSync(pw).filter((n) => n.startsWith('chromium_headless_shell-')).sort((x, y) => ver(y) - ver(x))
      .map((d) => `${pw}/${d}/chrome-headless-shell-mac-${process.arch === 'arm64' ? 'arm64' : 'x64'}/chrome-headless-shell`);
  } catch { /* 沒有 Playwright */ }
  return [...shells, '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'];
}
const isFile = (p) => { try { return statSync(p).isFile(); } catch { return false; } }; // 要是執行檔，不是資料夾
const BROWSER = process.env.BROWSER ?? candidates().find(isFile);
if (!BROWSER) { console.error('找不到瀏覽器：設 BROWSER=<瀏覽器執行檔路徑>'); process.exit(1); }
const PORT = 9300 + Math.floor(Math.random() * 500);
const browser = spawn(BROWSER, ['--headless=new', '--no-sandbox', `--remote-debugging-port=${PORT}`, `--user-data-dir=${join(OUT, 'profile')}`, '--no-first-run', 'about:blank'], { stdio: 'ignore' });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
/** 等到頁面裡的 expr 成立（最多 ms），回傳最後一次的結果；不用猜要睡多久 */
const until = async (expr, ms = 5000) => { let v; for (const end = Date.now() + ms; !(v = await js(expr)) && Date.now() < end;) await sleep(100); return v; };
let target;
for (let i = 0; i < 150 && !target; i++) {
  try { target = (await (await fetch(`http://127.0.0.1:${PORT}/json/list`)).json()).find((t) => t.type === 'page'); } catch { /* 還沒起來 */ }
  if (!target) await sleep(200);
}
if (!target) { console.error('瀏覽器沒有啟動'); process.exit(1); }
const ws = new WebSocket(target.webSocketDebuggerUrl);
await new Promise((r) => ws.addEventListener('open', r));
let seq = 0;
const waiting = new Map();
const errors = [];
ws.addEventListener('message', (ev) => {
  const m = JSON.parse(ev.data);
  if (m.id && waiting.has(m.id)) { waiting.get(m.id)(m); waiting.delete(m.id); }
  if (m.method === 'Runtime.exceptionThrown') errors.push(m.params.exceptionDetails.exception?.description || m.params.exceptionDetails.text);
  if (m.method === 'Runtime.consoleAPICalled' && m.params.type === 'error') errors.push(m.params.args.map((a) => a.value ?? a.description).join(' '));
});
const send = (method, params = {}) => new Promise((res) => { const id = ++seq; waiting.set(id, res); ws.send(JSON.stringify({ id, method, params })); });
/** 在頁面裡執行 JS（可以 await），回傳結果；丟錯就記下來 */
const js = async (expr) => {
  const r = await send('Runtime.evaluate', { expression: expr, awaitPromise: true, returnByValue: true });
  if (r.result?.exceptionDetails) errors.push(`操作出錯：${r.result.exceptionDetails.exception?.description || r.result.exceptionDetails.text}`);
  return r.result?.result?.value;
};
const size = async (w, h) => { await send('Emulation.setDeviceMetricsOverride', { width: w, height: h, deviceScaleFactor: 1, mobile: w < 600 }); await send('Emulation.setTouchEmulationEnabled', { enabled: w < 600, maxTouchPoints: 5 }); }; // 手機是手指點（pointer: coarse）
const shot = async (name) => {
  const r = await send('Page.captureScreenshot', { format: 'png' });
  writeFileSync(join(OUT, `${name}.png`), Buffer.from(r.result.data, 'base64'));
};
const go = async (hash) => { await js(`location.hash = ${JSON.stringify(hash)}`); await sleep(350); };
/** 選下拉選單（觸發 change，跟手動選一樣） */
const choose = (sel, v) => js(`(() => { const el = document.querySelector(${JSON.stringify(sel)}); el.value = ${JSON.stringify(v)}; el.dispatchEvent(new Event('change')); })()`);
// 換賣場：點導覽列的目前賣場、再點選單裡那個（跟人一樣）
const pickShop = async (v) => { await click('#shop-ctx'); await click(`#shop-menu .shop-opt[data-shop="${v}"]`); };
/** 商品頁閃的那一列是 name，而且捲到畫面裡（不是停在最上面） */
const flashedInView = (name) => js(`(() => { const r = document.querySelector('[data-shopee].flash'); if (!r?.textContent.includes(${JSON.stringify(name)})) return false; const b = r.getBoundingClientRect(); return scrollY > 0 && b.top >= 0 && b.bottom <= innerHeight; })()`);
/** 某一列（rows 選得到、有 name 字樣）裡的「沒填價格」標籤（js 運算式字串） */
const priceTagOf = (rows, name) => `[...document.querySelectorAll('${rows}')].find((r) => r.textContent.includes('${name}'))?.querySelector('[data-action=edit-price]')`;
const click = async (selector) => { const ok = await js(`(() => { const el = document.querySelector(${JSON.stringify(selector)}); el?.click(); return !!el; })()`); await sleep(350); return ok; };
const table = (name) => js(`JSON.parse(localStorage.getItem('shopdesk.t.${name}.v1') || '[]')`);

// ---------------------------------------------------------------- 假資料

/** 台灣時間 'YYYY-MM-DD HH:MM'，hours 小時前 */
const tw = (hoursAgo) => new Date(Date.now() - hoursAgo * 3600000 + 8 * 3600000).toISOString().slice(0, 16).replace('T', ' ');
const today = tw(0).slice(0, 10);
const H = ['撈取時間', '賣場', '訂單編號', '買家帳號', '物流方式', '商品名稱', '規格', '數量', '選項ID', '商品貨號', '最晚出貨日', '狀態', '訂單連結', '買家備註', '付款方式', '買家實付', '下單時間'];
const row = (o) => H.map((h) => o[h] ?? '');
const NOW_RUN = tw(1);
const OLD_RUN = tw(5);
const B_RUN = tw(2); // 乙店撈的時間跟甲店不一樣：標題只寫最新的
const B_SHOP = '乙店 Royal Windsor｜英國進口生活選品｜日用品・清潔・香氛'; // 蝦皮賣場名常常很長：畫面只寫「｜」前面
const SHEET = [H,
  row({ 撈取時間: OLD_RUN, 賣場: '甲店', 訂單編號: 'A1', 商品名稱: '英國進口 Fairy洗碗精 320ml', 規格: '檸檬', 數量: 2, 選項ID: '111', 最晚出貨日: today }),
  row({ 撈取時間: OLD_RUN, 賣場: '甲店', 訂單編號: 'G1', 商品名稱: '軟木杯墊', 數量: 1, 商品貨號: 'CORK-1' }), // 之後沒撈到：不在清單上
  row({ 撈取時間: NOW_RUN, 賣場: '甲店', 訂單編號: 'A1', 商品名稱: '英國進口 Fairy洗碗精 320ml', 規格: '檸檬', 數量: 2, 選項ID: '111', 最晚出貨日: today, 買家備註: '不要放發票', 付款方式: '貨到付款', 買家實付: '598' }),
  row({ 撈取時間: NOW_RUN, 賣場: '甲店', 訂單編號: 'A2', 買家帳號: 'test_buyer_1', 物流方式: '蝦皮店到店', 下單時間: `${today.replace(/-/g, '/')} 21:10`, 商品名稱: '軟木杯墊', 數量: 1, 商品貨號: 'CORK-1', 狀態: '已處理', 訂單連結: 'https://seller.shopee.tw/portal/sale/order/1' }),
  row({ 撈取時間: NOW_RUN, 賣場: '甲店', 訂單編號: 'A3', 買家帳號: 'test_buyer_1', 物流方式: '7-ELEVEN', 下單時間: `${today.replace(/-/g, '/')} 09:30`, 商品名稱: '手作木湯匙', 規格: '大', 數量: 1, 選項ID: '444' }), // 還沒對應：猜對應
  row({ 撈取時間: B_RUN, 賣場: B_SHOP, 訂單編號: 'B2', 商品名稱: '【現貨】派克 PARKER Jotter 原子筆 經典系列 送禮自用（Jotter款: 藍色筆水 ; 規格: M）', 規格: 'Jotter款: 藍色筆水 ; 規格: M', 數量: 1, 選項ID: '555' }), // 蝦皮常見的長名稱、還沒對應
  row({ 撈取時間: B_RUN, 賣場: B_SHOP, 訂單編號: 'B1', 商品名稱: 'Fairy 洗碗精（乙店）', 規格: '檸檬', 數量: 1, 選項ID: '222' }),
];
// 退回包裹（AI agent 寫的兩個分頁，網站只讀；同步存在 returns 表）
const RET_HEAD = ['最後檢查時間', '賣場', '帳號', '訂單編號', '商品名稱', '數量', '退回類型/原因', '目前狀態', '已到門市待取回', '到達門市日期', '取件門市', '門市地址', '取件驗證碼', '最晚取件/處理期限', '需要賣家做什麼', '退貨物流編號', '備註'];
const retRow = (o) => RET_HEAD.map((h) => o[h] ?? '');
const RETURNS = {
  list: [RET_HEAD,
    retRow({ 最後檢查時間: NOW_RUN, 賣場: '甲店', 訂單編號: 'R1', 商品名稱: '軟木杯墊', 數量: '2', '退回類型/原因': '買家逾期未取件', 目前狀態: '已到門市', 已到門市待取回: '是', 取件門市: '測試門市', 門市地址: '測試路 1 號', 取件驗證碼: '9876', '最晚取件/處理期限': today, 需要賣家做什麼: '到門市取回' }),
    retRow({ 最後檢查時間: NOW_RUN, 賣場: '甲店', 訂單編號: 'A2', 商品名稱: '手作木湯匙', '退回類型/原因': '收到錯的商品', 目前狀態: '審核中', 需要賣家做什麼: '不需處理', 備註: '已送出申請' })],
  checks: [['檢查時間', '賣場', '帳號', '已到門市待取回筆數', '需要賣家處理筆數', '退回途中筆數', '結果/備註'], [NOW_RUN, '甲店', 'test', '1', '0', '0', '1 筆到門市']],
};
const SEED = {
  returns: [{ id: 1, json: JSON.stringify(RETURNS) }],
  inbox: [{ id: 1, json: JSON.stringify({ values: SHEET, hash: 'seed', readAt: new Date().toISOString() }) }],
  catalog: [
    { id: 1, brand: 'Fairy', name: '洗碗精', spec: '檸檬320ml', status: '在賣', price_auction: 299, note: '放下層', shopee: 'opt:111\nopt:222' },
    { id: 2, brand: 'Woody', name: '軟木杯墊', spec: '', status: '在賣', shopee: 'sku:CORK-1' },
    { id: 3, brand: 'Woody', name: '手作木湯匙', spec: '大', status: '在賣', shopee: '' },
    { id: 4, brand: 'Woody', name: '手作木湯匙', spec: '小', status: '在賣', price_auction: 120, shopee: '' },
    { id: 5, brand: 'Woody', name: '手作木湯匙', spec: '中', status: '在賣', price_auction: 130, shopee: '' },
    { id: 6, brand: 'Woody', name: '手作木湯匙', spec: '即期', status: '在賣', price_auction: 60, shopee: '' },
  ],
  lots: [
    { id: 11, product_id: 1, location: '家裡', qty: 10, expiry: '2099-01', condition: '正常', cost: 0, moved_at: '' },
    { id: 12, product_id: 2, location: 'A倉', qty: 5, expiry: '', condition: '正常', cost: 0, moved_at: '' },
  ],
  marks: [], settings: [], photos: [], pending_log: [],
};

// ---------------------------------------------------------------- 檢查

const results = [];
async function check(name, ok, detail = '') {
  results.push({ name, ok: !!ok });
  console.log(`${ok ? '✓' : '✗'} ${name}${ok ? '' : `  ${detail}`}`);
  if (!ok) await shot(`失敗-${results.length}`);
}

await send('Runtime.enable'); await send('Page.enable');
await size(1280, 900);
await send('Page.navigate', { url: BASE });
await sleep(1200);
await js(`localStorage.clear(); ${Object.entries(SEED).map(([t, rows]) => `localStorage.setItem('shopdesk.t.${t}.v1', ${JSON.stringify(JSON.stringify(rows))});`).join(' ')} window.print = () => {};`);
await send('Page.reload');
await sleep(1500);

// 揀貨單：兩個賣場的同一個商品合成一列、標各幾件
await go('#pick');
const fairy = await js(`[...document.querySelectorAll('.pick-row')].find((r) => r.textContent.includes('Fairy'))?.textContent.replace(/\\s+/g, ' ')`);
await check('揀貨單：兩個賣場的同一個商品合成一列，標出各幾件（甲店 2、乙店 1）', fairy?.includes('甲店 2') && fairy?.includes('乙店 1'), fairy);
await check('揀貨單：看全部賣場時，只有一個賣場的商品也寫來自哪個賣場', await js(`[...document.querySelectorAll('.pick-row')].every((r) => r.querySelector('.shop-split .shop-tag'))`));
await go('#settings');
await click('[data-action=edit-shop-nicks]');
await js(`(() => { const f = document.querySelector('dialog[open] #f-s1'); f.value = '乙'; })()`);
await click('dialog[open] button[type=submit]');
await go('#pick');
await check('設定賣場簡稱：賣場選單、揀貨單都寫簡稱（「乙」），滑過看全名', await js(`[...document.querySelectorAll('#shop-menu .shop-opt')].some((o) => o.querySelector('.shop-opt-short').textContent === '乙' && o.title === ${JSON.stringify(B_SHOP)}) && [...document.querySelectorAll('.shop-split .shop-tag')].some((t) => t.textContent.startsWith('乙 '))`));
await go('#settings');
await click('[data-action=edit-shop-nicks]');
await js(`(() => { document.querySelector('dialog[open] #f-s1').value = ''; })()`);
await click('dialog[open] button[type=submit]');
await check('賣場簡稱清空：回到自動（乙店）', (await js(`document.querySelector('[data-action=edit-shop-nicks]').closest('.settings-row').textContent`)).includes('→ 乙店'));
await go('#pick');
await check('揀貨單：對到的商品大字寫自己的商品名稱、小字寫蝦皮的', fairy?.includes('Fairy 洗碗精 檸檬320ml') && fairy?.includes('蝦皮：英國進口 Fairy洗碗精 320ml'), fairy);
await check('揀貨單：整張單都沒照片時，對到的商品名稱旁留著 ›（沒有照片可以點）', await js(`!!document.querySelector('#page .pick-go')`));
// 有照片時點照片放大：假資料沒照片，用一個跟揀貨列一樣的照片按鈕試（1×1 的 data 圖，不連網路）
await js(`document.querySelector('#page').insertAdjacentHTML('beforeend', '<span class="pick-thumb" id="zoom-test" data-action="zoom-photo" data-name="Fairy 洗碗精" data-loc="A倉" data-qty="2" data-id="1"><img class="thumb" src="data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==" alt=""></span>'); document.querySelector('#zoom-test').click()`); await sleep(350);
await check('揀貨單：點照片放大看（不跳頁），大字寫放哪、要拿幾件', (await js('location.hash')) === '#pick' && await js(`(() => { const d = document.querySelector('dialog[open] .photo-modal'); return !!d?.querySelector('.photo-big') && d.querySelector('.photo-facts')?.textContent.includes('要拿 ×2') && d.querySelector('.photo-facts').textContent.includes('A倉'); })()`));
await click('dialog[open] [data-action=goto-product]');
await check('放大的照片按「看商品詳細」：關掉視窗、跳到那個商品', (await js('location.hash')).startsWith('#product=') && await js(`!document.querySelector('dialog[open]')`));
await go('#pick');
await size(390, 600); // 手機：商品頁比畫面長，才看得出有沒有捲下去
await js(`[...document.querySelectorAll('[data-action=goto-unmapped]')].find((e) => e.closest('.pick-row').textContent.includes('手作木湯匙')).click()`);
await sleep(400);
await check('揀貨單點「未對應」：跳到商品頁、捲到那個蝦皮商品（看得到它，不是停在最上面）', (await js('location.hash')) === '#products' && await flashedInView('手作木湯匙'), await js(`JSON.stringify({ y: scrollY, top: document.querySelector('[data-shopee].flash')?.getBoundingClientRect().top })`));
// 訂單頁：選了篩選、排序、往下捲，點商品看完按上一頁，回來還是同一個篩選、排序和位置（新手最怕「剛剛看到哪」不見）
await go('#orders'); await choose('#order-sort', 'ship_by'); await sleep(300);
await js(`document.querySelector('[data-action=order-filter]')?.click()`); await sleep(300);
const filterBefore = await js(`document.querySelector('[data-action=order-filter].active, [data-action=order-filter][aria-pressed=true]')?.dataset.filter ?? ''`);
await js('scrollTo(0, 300)'); await sleep(300);
const yBefore = await js('scrollY');
await js(`document.querySelector('#page [data-action=goto-product]')?.click()`); await sleep(400);
const leftOrders = (await js('location.hash')).startsWith('#product=');
await js('history.back()'); await sleep(600);
await check('訂單：看完商品按上一頁，篩選、排序、捲動位置都還在', leftOrders && !!filterBefore && yBefore > 0 && (await js('location.hash')) === '#orders' && (await js(`document.querySelector('#order-sort').value`)) === 'ship_by'
  && (await js(`document.querySelector('[data-action=order-filter].active, [data-action=order-filter][aria-pressed=true]')?.dataset.filter ?? ''`)) === filterBefore && Math.abs((await js('scrollY')) - yBefore) < 5,
  await js(`JSON.stringify({ h: location.hash, y: scrollY, sort: document.querySelector('#order-sort')?.value })`) + ` before y=${yBefore} f=${filterBefore}`);
await choose('#order-sort', 'urgency'); await sleep(200);
if (filterBefore) { await js(`document.querySelector('[data-action=order-filter][data-filter="${filterBefore}"]')?.click()`); await sleep(200); }
// 訂單頁也有：對到的「›」看商品、還沒對到的「未對應 ›」跳到商品頁那一個；包貨頁只標不連（品項本身是打勾按鈕）
await go('#orders'); await js('scrollTo(0, 0)');
await check('訂單：對到的商品名稱旁有 › 看那個商品', await js(`[...document.querySelectorAll('#page .item-label')].some((e) => e.textContent.includes('洗碗精') && e.querySelector('[data-action=goto-product]'))`));
await js(`[...document.querySelectorAll('#page [data-action=goto-unmapped]')].find((e) => e.closest('.item-label').textContent.includes('手作木湯匙')).click()`);
await sleep(400);
await check('訂單點「未對應」：跳到商品頁、捲到那個蝦皮商品', (await js('location.hash')) === '#products' && await flashedInView('手作木湯匙'));
await go('#pack');
await js(`[...document.querySelectorAll('[data-action=pack-goto]')].find((e) => e.textContent.includes('手作木湯匙'))?.click()`); await sleep(350);
await check('包貨：還沒對到的標「未對應」、不連走（不會中途離開包貨）', await js(`(() => { const t = [...document.querySelectorAll('.pack-item .tag-warn')].find((e) => e.textContent.includes('未對應')); return !!t && !t.dataset.action; })()`));
await size(1280, 900);
await go('#pick');
await check('揀貨單：還沒對應的標「未對應」', await js(`[...document.querySelectorAll('.pick-row')].some((r) => r.textContent.includes('手作木湯匙') && r.textContent.includes('未對應'))`));
await check('揀貨單：最新一次沒撈到的訂單有提醒', await js(`document.querySelector('[data-action=show-gone]') != null`));
const hasSpoon = () => js(`[...document.querySelectorAll('.pick-row')].some((r) => r.textContent.includes('手作木湯匙'))`);
await click('[data-action=pick-due]');
await check('揀貨單「今天要出」膠囊：點了只剩今天要出的（湯匙不是）', !(await hasSpoon()) && await js(`document.querySelector('[data-action=pick-due]').classList.contains('active')`));
await click('[data-action=pick-due]');
await check('揀貨單「今天要出」再點一次：看全部', await hasSpoon());
// 「今天要出」的提醒：訂單頁、出貨頁最上面都有；點了到揀貨單、開「今天要出」、直接跳出開始揀貨（今天要出的選好）
await go('#orders');
await check('訂單頁：有「今天要出 N 筆訂單還沒揀」的提醒', await js(`/今天要出 \\d+ 筆訂單還沒揀/.test(document.querySelector('#page .alerts')?.textContent ?? '') && !!document.querySelector('[data-action=pick-due-start]')`));
await click('[data-action=pick-due-start]');
// 假資料今天要出的只有 A1：只有一筆就不用選，直接開這批（跟「開始揀貨」一樣）
const batchOrders = async () => (await table('marks')).filter((m) => m.key.startsWith('batch:')).map((m) => m.key.split(':')[1]).sort().join(',');
await check('點「揀今天要出的」：到揀貨單、直接開這批（只有今天要出的 A1）；開始後「今天要出」關掉（這批已經定了）',
  (await js('location.hash')) === '#pick' && (await batchOrders()) === 'A1' && !(await js(`document.querySelector('[data-action=pick-due]')?.classList.contains('active')`)), await batchOrders());
await check('揀貨中：不再放「今天要出」的提醒', await js(`!document.querySelector('#page [data-action=pick-due-start]')`));
await click('.batch-ops [data-action=cancel-batch]');
await click('dialog[open] button[type=submit]');
await check('揀貨單：沒在揀貨時也有「今天要出」的提醒', await js(`!!document.querySelector('#page [data-action=pick-due-start]')`));
await go('#pack');
await check('包貨頁：也有「今天要出」的提醒', await js(`!!document.querySelector('#page [data-action=pick-due-start]')`));
await go('#pick');

// 退回包裹：訂單頁有提醒，點了到退回包裹頁；照要做的事分段、不用處理的收起來、驗證碼點了複製
await go('#orders');
await check('訂單頁：退回包裹的提醒（1 筆到門市待取回）、標題列有「退回包裹」', await js(`/退回包裹：1 筆到門市待取回/.test(document.querySelector('#page .alerts')?.textContent ?? '') && !!document.querySelector('.header-actions a[href="#returns"]')`));
await click('#page .alerts a[href="#returns"]');
await check('退回包裹頁：底部分頁亮「訂單」，到門市待取回在最前面、標期限快到了，不用處理的收起來',
  (await js('location.hash')) === '#returns' && await js(`document.querySelector('.tab-btn.active')?.dataset.tab === 'orders' && document.querySelector('.ret-section h4')?.textContent.includes('到門市待取回') && document.querySelector('.ret-card.today')?.textContent.includes('期限快到了') && !document.querySelector('details.ret-done').open`));
await check('退回包裹頁：寫每個賣場最後一次檢查、驗證碼可以點了複製', await js(`document.querySelector('.ret-checks')?.textContent.includes('到門市 1') && document.querySelector('.ret-code')?.dataset.action === 'copy' && document.querySelector('.ret-code').dataset.text === '9876'`));
await check('退回包裹頁：訂單紀錄裡有連結的才有「在蝦皮開啟」', await js(`(() => { const a = [...document.querySelectorAll('.ret-card .ret-actions a')]; return a.length === 1 && a[0].href === 'https://seller.shopee.tw/portal/sale/order/1' && a[0].closest('.ret-card').textContent.includes('A2'); })()`));
await go('#pick');

// 換賣場（還沒開始揀貨：標題寫撈取時間）
const headerH = () => js(`document.querySelector('.card-header').getBoundingClientRect().height`);
const meta = () => js(`document.querySelector('.card-meta').textContent`);
const allH = await headerH(); const allMeta = await meta();
await check('賣場只在導覽列切：卡片裡沒有賣場分頁；賣場選單寫短名稱（「乙店」，後面小字全名、滑過看全名）', await js(`!document.querySelector('#page #shop-tab') && [...document.querySelectorAll('#shop-menu .shop-opt')].some((o) => o.querySelector('.shop-opt-short').textContent === '乙店' && o.title === ${JSON.stringify(B_SHOP)})`));
await pickShop('甲店');
await sleep(350);
await check('換賣場時標題列不會變高變矮、時間不變', (await headerH()) === allH && (await meta()) === allMeta, `${allH}/${await headerH()} ${allMeta}/${await meta()}`);
const ctx = () => js(`(() => { const b = document.querySelector('#shop-ctx'); return b.hidden ? 'hidden' : (b.classList.contains('on') ? 'on:' : '') + b.querySelector('.shop-ctx-v').textContent; })()`);
await check('導覽列的目前賣場：選了甲店就寫「甲店」、凸顯（換頁也看得到）', (await ctx()) === 'on:甲店', await ctx());
await go('#products');
await check('導覽列的目前賣場：商品頁不分賣場，不顯示', (await ctx()) === 'hidden', await ctx());
await go('#orders');
await check('導覽列的目前賣場：換到訂單頁還是寫「甲店」', (await ctx()) === 'on:甲店', await ctx());
await check('選了甲店：賣場選單還是列出每個賣場和更新時間，打勾的是甲店', await js(`(() => { const o = [...document.querySelectorAll('#shop-menu .shop-opt')]; return o.length === 3 && o.find((e) => e.getAttribute('aria-checked') === 'true')?.dataset.shop === '甲店'; })()`));
await pickShop(''); await sleep(350);
await check('導覽列的目前賣場：選回全部就寫「全部賣場」', (await ctx()) === '全部賣場', await ctx());
await go('#pick');

await check('各賣場更新時間：賣場選單每個賣場一列寫「更新 時間 · 狀態」；卡片的資料狀態都沒問題只寫一行「✓ 2 個賣場都是最新」、點了打開賣場選單', await js(`(() => { const o = [...document.querySelectorAll('#shop-menu .shop-opt')].filter((e) => e.dataset.shop); return o.length === 2 && o.every((e) => /更新 .*\\d\\d:\\d\\d · /.test(e.querySelector('.shop-opt-sub').textContent)) && !document.querySelector('#page .data-status .shop-tag') && document.querySelector('#page .data-status .ds-open')?.textContent.includes('2 個賣場都是最新'); })()`));
await click('#page .data-status .ds-open');
await check('資料狀態「各賣場時間 ›」：點了打開賣場選單，焦點在選著的那個', await js(`document.querySelector('#shop-menu').matches(':popover-open') && document.activeElement?.dataset.shop === ''`));
await js(`(() => { const a = document.activeElement; a.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true })); })()`);
await check('賣場選單：上下鍵換焦點', await js(`document.activeElement === document.querySelectorAll('#shop-menu .shop-opt')[1]`), await js(`document.activeElement?.dataset.shop ?? document.activeElement?.tagName`));
await js(`document.querySelector('#shop-menu').hidePopover()`); await sleep(200);
await check('賣場選單：關掉後導覽列那顆寫著沒展開', await js(`document.querySelector('#shop-ctx').getAttribute('aria-expanded') === 'false'`));
await check('揀貨單：「怎麼用」收成標題旁的 ⓘ，不佔一行', await js(`!!document.querySelector('.card-header h3 .info') && !document.querySelector('#page details.guide')`));

// 開始揀貨（先選這批要哪幾筆）、打勾
await click('[data-action=start-batch]');
await check('開始揀貨：先跳出來選這批要哪幾筆，預設全選', await js(`(() => { const b = [...document.querySelectorAll('dialog[open] .batch-orders input')]; return b.length >= 2 && b.every((e) => e.checked); })()`));
await click('dialog[open] [data-action=batch-set][data-set=none]');
await check('開始揀貨：都不選就不能開始', await js(`document.querySelector('#batch-go').disabled`));
await click('dialog[open] [data-action=batch-set][data-set=all]');
await click('#batch-go');
await check('開始揀貨：按了開始，這批是選的那幾筆', (await table('marks')).filter((m) => m.key.startsWith('batch:')).length >= 2 && !(await js(`!!document.querySelector('dialog[open]')`)));
await check('出貨區：上面有「揀貨｜包貨」兩個分頁，底部分頁叫「出貨」', await js(`(() => { const t = [...document.querySelectorAll('.ship-tabs a')].map((a) => a.textContent); return t.length === 2 && t[0].includes('揀貨') && t[1].includes('包貨'); })() && document.querySelector('.tab-btn[data-tab=pick]').textContent.includes('出貨')`));
await click('.pick-row:not([aria-disabled])');
await check('打勾：開始揀貨後點一列，那一列的訂單都打勾', (await table('marks')).some((m) => m.key.startsWith('pick:')));
await check('揀貨中：有「結束這批」，沒揀完時是次要按鈕（不是醒目的主按鈕）、旁邊寫還有幾件沒揀', await js(`(() => { const b = document.querySelector('.batch-ops [data-action=end-batch]'); return !!b && !b.classList.contains('btn-primary') && /還有 \\d+ 件沒揀/.test(document.querySelector('.batch-ops').textContent); })()`));
await click('.batch-ops [data-action=end-batch]');
await check('結束這批（沒揀完）：確認視窗寫還有幾件沒揀、會留到下一批，按鈕是「沒揀完也結束」', await js(`(() => { const d = document.querySelector('dialog[open]'); return !!d && /還有 \\d+ 件沒揀/.test(d.textContent) && d.textContent.includes('下一批') && d.querySelector('button[type=submit]').textContent.includes('沒揀完也結束'); })()`));
await click('dialog[open] [data-action=close-modal]');
await click('.batch-ops [data-action=cancel-batch]');
await check('取消這批：確認視窗寫不記揀貨紀錄、揀貨的勾會拿掉', await js(`(() => { const d = document.querySelector('dialog[open]'); return !!d && d.textContent.includes('不記') && d.textContent.includes('揀貨的勾拿掉'); })()`));
await click('dialog[open] [data-action=close-modal]');
await check('沒按確認：批次還在', (await table('marks')).some((m) => m.key.startsWith('batch:')));
await check('揀貨單：還沒揀的照地點分段（標題寫地點、幾種幾件）', await js(`[...document.querySelectorAll('.pick-group h4')].some((h) => /A倉\\s*1 種 · 1 件/.test(h.textContent))`), await js(`[...document.querySelectorAll('.pick-group h4')].map((h) => h.textContent).join('|')`));
await check('揀貨單：揀好的收到最下面「已揀好」', await js(`!!document.querySelector('#pick-done .pick-row.done') && !document.querySelector('.pick-group .pick-row.done')`));
await check('揀貨單：都沒有照片時不留照片欄', await js(`document.querySelector('.pick-list').classList.contains('no-thumb') && !document.querySelector('.pick-list .thumb')`));

// 「N 單」連到包貨：只包有這個商品的訂單
await click('.pick-item:has(.pick-row) .pick-orders');
await check('揀貨單的「N 單」：跳到包貨、只看有那個商品的訂單', (await js('location.hash')).startsWith('#pack=') && await js(`!!document.querySelector('.filter-chip.active') && !!document.querySelector('#pack-cur')`));

// 選賣場
await go('#pick');
await pickShop('甲店');
await sleep(350);
await check('選甲店就沒有乙店的件數', await js(`![...document.querySelectorAll('.pick-row')].some((r) => r.textContent.includes('乙店'))`));
await pickShop('');
await sleep(350);

// 價格：商品列表大字、改價格記紀錄
await go('#products');
await check('商品列表：搜尋在篩選上面、「目前篩選」寫選了哪些', await js(`!!(document.querySelector('#pf-search').compareDocumentPosition(document.querySelector('.pf-quick')) & Node.DOCUMENT_POSITION_FOLLOWING) && document.querySelector('.pf-current')?.textContent.includes('在賣')`));
await check('商品列表：狀態、提醒直接看得到，品牌等收在「篩選」裡', await js(`!!document.querySelector('.pf-quick [data-group=status]') && document.querySelector('#pf-more')?.hidden`));
await click('[data-action=pf-adv]');
await check('商品列表：按「篩選」打開品牌、地點', await js(`!document.querySelector('#pf-more').hidden && !!document.querySelector('#pf-more [data-group=brand]')`));
await click('[data-action=pf-adv]');
await check('商品列表：上面三個數字（種類、件數、價值）', await js(`document.querySelectorAll('#pf-stats .stat-tile').length === 3`));
await check('商品列表：品牌跟名稱同一行', await js(`[...document.querySelectorAll('.product-row b')].some((b) => b.textContent.trim() === 'Fairy 洗碗精')`));
await check('商品列表：價格用大字', await js(`[...document.querySelectorAll('.product-price')].some((e) => e.textContent.includes('299'))`));
await check('商品列表：沒填賣價的標「沒填價格」（有價格的洗碗精不標）', await js(`!!${priceTagOf('.product-row', '軟木杯墊')} && !${priceTagOf('.product-row', '洗碗精')}`));
await js(`${priceTagOf('.product-row', '軟木杯墊')}.click()`); await sleep(350);
await check('商品列表：點「沒填價格」開改價格、不會跟著進商品頁', (await js('location.hash')) === '#products' && await js(`!!document.querySelector('dialog[open] [name=price_auction]')`));
await click('dialog[open] [data-action=close-modal]');
await go('#product=1');
await click('[data-action=edit-price]');
await js(`(() => { const f = document.querySelector('dialog[open] form'); f.querySelector('[name=price_auction]').value = '349'; f.querySelector('[name=note]').value = ' 進貨成本漲 '; f.requestSubmit(); })()`);
await sleep(400);
await check('商品詳細：近 30 天賣了幾件（Fairy：A1 2 件＋B1 1 件）', await js(`document.querySelector('.sales-box')?.textContent.replace(/\\s+/g, ' ').includes('近 30 天賣了3 件')`), await js(`document.querySelector('.sales-box')?.textContent`));
await check('改價格：存了以後「價格紀錄」有一筆 $299 → $349', await js(`document.querySelector('.price-history')?.textContent.replace(/\\s+/g, ' ').includes('$299 → $349')`), await js(`document.querySelector('.price-history')?.textContent`));
await check('改價格：備註記在那一筆後面（前後空白拿掉）', await js(`document.querySelector('.price-history .price-note')?.textContent === '進貨成本漲'`), await js(`document.querySelector('.price-history')?.textContent`));
await click('[data-action=edit-price]');
await check('改價格：備註一開始是空的（不會帶出商品自己的備註「放下層」）', await js(`document.querySelector('dialog[open] [name=note]')?.value === ''`));
await check('改價格：以前寫過的備註跳出來可以選', await js(`[...document.querySelectorAll('dialog[open] datalist option')].some((o) => o.value === '進貨成本漲')`));
await click('dialog[open] [data-action=close-modal]');

// 包好了扣庫存、復原
await go('#orders');
await shot('訂單-有要確認');
await check('訂單頁：「要確認」的提醒是一行提醒列，搜尋和範圍切換在同一行', await js(`!!document.querySelector('.alert-row') && !!document.querySelector('.list-toolbar #search') && !!document.querySelector('.list-toolbar #order-scope')`));
await check('訂單頁：篩選膠囊沒有「全部」（範圍已經有）、要確認的提醒點得到「去確認」', await js(`!document.querySelector('.filter-chip[data-filter=all]') && !!document.querySelector('#order-list') && !!document.querySelector('[data-action=show-gone]')`));
await check('訂單卡：右上角寫這筆多少錢、貨到付款不標紅字、買家備註放大（有底色的一塊）、多件寫共幾件', await js(`(() => { const c = [...document.querySelectorAll('.order-card')].find((x) => x.textContent.includes('A1')); return !!c && c.querySelector('.order-top .order-total')?.textContent === '$598' && !c.textContent.includes('貨到付款') && [...c.querySelectorAll('.order-alert')].some((a) => a.textContent.includes('不要放發票')) && c.querySelector('.order-count')?.textContent.includes('共 2 件'); })()`));
await check('訂單頁：對到的商品大字寫自己的名稱、小字寫蝦皮的', await js(`[...document.querySelectorAll('.item-label')].some((e) => e.textContent.includes('Woody 軟木杯墊') && e.textContent.includes('蝦皮：軟木杯墊'))`));
await check('訂單頁：沒有一鍵「包好了」，是「去包這筆」（到包貨頁逐項勾）', await js(`!document.querySelector('#order-list [data-action=pack-done]') && !!document.querySelector('[data-action=pack-open][data-order="A1"]')`));
await click('[data-action=pack-open][data-order="A1"]');
await check('「去包這筆」：到包貨頁打開 A1，還沒勾完「包好了」不能按', await js(`location.hash === '#pack' && document.querySelector('#pack-cur')?.textContent.includes('A1') && document.querySelector('[data-action=pack-done]').disabled`), await js('location.hash'));
await js(`document.querySelector('#pack-cur [data-action=pack-done]').removeAttribute('disabled')`); await click('#pack-cur [data-action=pack-done]'); // 硬按（像是畫面沒更新）：還是不能包
await check('包貨：還沒勾完硬按「包好了」也不會包好', !(await table('marks')).some((m) => m.key === 'pack:A1'));
await js(`document.querySelectorAll('#pack-cur .pack-item').forEach((b) => b.click())`); await sleep(200);
await click('#pack-cur [data-action=pack-done]');
const lot = async () => (await table('lots')).find((l) => l.id === 11)?.qty;
const toastText = await js(`[...document.querySelectorAll('#toast-container .toast')].map((t) => t.textContent).join(' / ')`);
await check('包好了：扣庫存（10 → 8）、提示扣了什麼', (await lot()) === 8 && toastText.includes('扣庫存'), `qty=${await lot()} toast=${toastText}`);
await js(`[...document.querySelectorAll('#toast-container button')].find((b) => b.textContent.includes('復原'))?.click()`);
await sleep(350);
await check('包好了的「復原」：庫存加回去（8 → 10）', (await lot()) === 10, `qty=${await lot()}`);
await go('#orders');
await check('訂單卡：已處理標「蝦皮：已安排出貨」、有訂單連結就有「在蝦皮開啟」', await js(`(() => { const c = [...document.querySelectorAll('.order-card')].find((x) => x.textContent.includes('A2')); return !!c && c.textContent.includes('蝦皮：已安排出貨') && !!c.querySelector('a[target=_blank]'); })()`));

// 要確認：按「寄出了」（訂單頁的範圍選「要確認」）
await choose('#order-scope', 'gone');
await sleep(350);
await shot('訂單-要確認');
await check('待確認：最新一次沒撈到的 G1 在這裡、標「待確認：訂單未出現在最近一次待出貨清單」，滑過看最後一次出現的時間', await js(`[...document.querySelectorAll('.order-card')].some((c) => c.textContent.includes('G1') && c.querySelector('.tag-long')?.textContent === '待確認：訂單未出現在最近一次待出貨清單' && c.querySelector('.tag-long').title.includes('最後一次出現'))`));
await click('[data-action=gone-shipped][data-order="G1"]');
await check('要確認「寄出了」：先跳確認、寫會扣幾件，還沒按確認不會記', await js(`document.querySelector('dialog[open]')?.textContent.includes('件會從庫存扣掉')`) && !(await table('marks')).some((m) => m.key === 'pack:G1'));
await click('dialog[open] button[type=submit]');
await check('要確認「寄出了」：記成包好、扣庫存（杯墊 5 → 4）', (await table('marks')).some((m) => m.key === 'pack:G1') && (await table('lots')).find((l) => l.id === 12)?.qty === 4);

// 猜對應
await go('#products');
await check('猜對應：手作木湯匙列出「可能是」', await js(`[...document.querySelectorAll('[data-action=link-guess]')].some((b) => b.textContent.includes('手作木湯匙'))`));
await js(`[...document.querySelectorAll('[data-action=link-guess]')].find((b) => b.textContent.includes('手作木湯匙'))?.click()`);
await sleep(350);
await check('猜對應：點了就對上（記下選項ID 和名稱｜規格）', (await table('catalog')).find((p) => p.id === 3)?.shopee.includes('opt:444'));

// 匯入蝦皮商品檔：記蝦皮庫存、列表標「蝦皮售完」、價格差異勾選套用
const SHOPEE_CSV = ['商品ID,商品名稱,商品選項ID,商品規格名稱,主商品貨號,商品選項貨號,價格,國際條碼 (GTIN),庫存',
  ',,,,,,必填,,必填',
  '9001,Fairy 洗碗精,111,檸檬,,,399,,0', '9002,Fairy 洗碗精（乙店）,222,檸檬,,,399,,0', '9003,手作木湯匙,444,大,,,150,,5'].join('\n');
await go('#products');
await click('[data-action=import-shopee]');
await js(`(() => { const f = document.querySelector('#sh-file'); const dt = new DataTransfer(); dt.items.add(new File([${JSON.stringify(SHOPEE_CSV)}], 'x.csv', { type: 'text/csv' })); f.files = dt.files; f.dispatchEvent(new Event('change')); })()`);
await sleep(500);
await check('蝦皮商品檔：選了檔先預覽（幾個規格、對到幾個商品）', await js(`document.querySelector('#sh-preview')?.textContent.replace(/\\s+/g, '').includes('3個規格') && !document.querySelector('#sh-commit').disabled`), await js(`document.querySelector('#sh-preview')?.textContent`));
await click('#sh-commit');
await check('蝦皮商品檔：匯入後跳出價格差異，在賣的先勾好', await js(`[...document.querySelectorAll('dialog[open] tbody tr')].some((r) => r.textContent.includes('洗碗精') && r.querySelector('input[type=checkbox]')?.checked)`));
await click('#sh-apply');
await check('蝦皮商品檔：套用價格（Fairy 349 → 399）、記價格紀錄', (await table('catalog')).find((p) => p.id === 1)?.price_auction === 399 && (await table('prices')).some((x) => x.product_id === 1 && x.new === 399 && x.note.includes('蝦皮')));
await check('蝦皮商品檔：在賣但蝦皮全部 0 的標「蝦皮：售完」，上面寫匯入日期', await js(`[...document.querySelectorAll('.product-row')].some((r) => r.textContent.includes('洗碗精') && r.textContent.includes('蝦皮：售完')) && !![...document.querySelectorAll('.alert-row a[data-value]')].find((a) => a.textContent.includes('蝦皮售完 1 個'))`));
await js(`[...document.querySelectorAll('.alert-row a[data-value]')][0].click()`); await sleep(350);
await check('蝦皮商品檔：點「在賣但蝦皮售完」只列那幾個', await js(`document.querySelectorAll('#pf-list .product-row').length === 1 && document.querySelector('#pf-list .product-row').textContent.includes('洗碗精')`));
await go('#product=3');
await check('商品詳細：對到的蝦皮規格寫價格和庫存', await js(`document.querySelector('.shopee-items')?.textContent.replace(/\\s+/g, ' ').includes('$150 · 庫存 5')`), await js(`document.querySelector('.shopee-items')?.textContent`));

// 調價申請：申請（選商品、填價格、寫說明）→ 處理的人逐項勾 → 完成：有勾的改商品價格、記價格紀錄
await go('#products');
await click('a[href="#reprice"]');
await check('調價申請：商品頁點「調價申請」到申請頁、沒有的時候說怎麼新增', (await js('location.hash')) === '#reprice' && await js(`document.querySelector('.empty-state')?.textContent.includes('新增申請')`));
await click('[data-action=rp-new]');
await js(`(() => { const s = document.querySelector('#rp-search'); s.value = 'fairy'; s.dispatchEvent(new Event('input')); })()`);
await check('調價申請：搜尋商品列出來（寫現在的價格）', await js(`[...document.querySelectorAll('[data-rp-add]')].some((b) => b.textContent.includes('洗碗精') && b.textContent.includes('$399'))`));
await click('[data-rp-add]');
await click('#rp-submit');
await check('調價申請：沒填價格不能送出，錯誤寫在視窗裡', await js(`document.querySelector('dialog[open] .form-error')?.textContent.includes('至少填一個')`));
await js(`(() => { const t = document.querySelector('[data-rp-target=price_auction]'); t.value = '459'; t.dispatchEvent(new Event('input', { bubbles: true })); document.querySelector('#rp-note').value = '廠商漲價'; })()`);
await click('#rp-submit');
const rq = (await table('price_requests'))[0];
const rqItems = await table('price_request_items');
await check('調價申請：送出後記一張申請（單號、說明、還沒處理）和要改的項目（現在 399 → 459）', rq?.status === 'open' && rq.note === '廠商漲價' && /^\d{4}-\d{6}$/.test(rq.no) && rqItems.length === 1 && rqItems[0].old === 399 && rqItems[0].target === 459, JSON.stringify({ rq, rqItems }));
await go('#products');
await check('調價申請：商品頁有「還沒處理」的提醒', await js(`[...document.querySelectorAll('.alert-row')].some((a) => a.textContent.includes('1 張調價申請還沒處理'))`));
await go('#reprice');
await shot('調價申請');
await js(`navigator.clipboard.writeText = (t) => { window.__copied = t; return Promise.resolve(); }`); // 無頭瀏覽器沒有焦點時讀不到剪貼簿：直接接住要複製的字
await click('[data-action=rp-copy]');
const copied = String(await js('window.__copied'));
await check('調價申請：複製給 AI agent 的指令有單號、說明、賣場、選項ID、價格', copied.includes(`調價申請 ${rq.no}`) && copied.includes('廠商漲價') && copied.includes('【拍賣】Fairy 洗碗精') && copied.includes('→ 改成 $459'), copied.slice(0, 200));
await click('[data-action=rp-cancel]');
await check('調價申請：取消申請（記成取消了）', (await table('price_requests'))[0]?.status === 'cancelled');
await js(`[...document.querySelectorAll('#toast-container .toast')].find((t) => t.textContent.includes('已取消調價'))?.querySelector('button')?.click()`); await sleep(350);
await check('調價申請：取消的「復原」拿回來', (await table('price_requests'))[0]?.status === 'open' && await js(`!!document.querySelector('[data-rp-item]')`));
await click('[data-rp-item]');
await check('調價申請：打勾馬上記下來', (await table('price_request_items'))[0]?.result === 'done');
await click('[data-action=rp-done]');
await js(`document.querySelector('dialog[open] form').requestSubmit()`); await sleep(350);
await check('調價申請：完成後商品價格改成 459、價格紀錄寫單號', (await table('catalog')).find((p) => p.id === 1)?.price_auction === 459 && (await table('prices')).some((x) => x.product_id === 1 && x.new === 459 && x.note === `調價申請 ${rq.no}`) && (await table('price_requests'))[0]?.status === 'done');
await check('調價申請：處理過的移到下面「處理過的」，標「有調」', await js(`!document.querySelector('[data-rp-item]') && !!document.querySelector('.reprice-req .reprice-ok[aria-label="有調"]')`));
// 所有款：搜尋結果旁「全部 N 款」一次加進來、填一次價格、拿掉其中一款；原因記進項目和價格紀錄
await click('[data-action=rp-new]');
await js(`(() => { const s = document.querySelector('#rp-search'); s.value = '湯匙'; s.dispatchEvent(new Event('input')); })()`);
await check('調價申請：同一個商品有好幾個規格，搜尋結果旁有「全部 3 款」', await js(`document.querySelector('[data-rp-add-all]')?.textContent.includes('全部 3 款')`));
await click('[data-rp-add-all]');
await check('調價申請：「全部 N 款」加成一組（一次填價格、列出每一款、現在的價格寫範圍；即期這類特殊規格不算）', await js(`(() => { const li = document.querySelector('.rp-picked li'); return document.querySelectorAll('.rp-picked li').length === 1 && li.textContent.includes('3 款') && li.querySelectorAll('[data-rp-drop]').length === 3 && li.textContent.includes('$120–$150') && !li.textContent.includes('即期'); })()`));
await check('調價申請：每個賣場一行「現在的價格 → 改成」，價格對到自己的賣場', await js(`(() => { const g = [...document.querySelector('.rp-prices').children]; const row = (f) => document.querySelector('[data-rp-target=' + f + ']').closest('label'); const now = (f) => row(f).querySelector('.rp-now').textContent; return g[1].textContent === '現在' && now('price_auction') === '$120–$150' && now('price_mall') === '—' && g.indexOf(row('price_auction')) < g.indexOf(row('price_mall')); })()`));
await shot('調價申請-所有款');
await js(`[...document.querySelectorAll('.rp-specs .filter-chip')].find((c) => c.textContent.includes('中')).querySelector('[data-rp-drop]').click()`);
await js(`(() => { const set = (sel, v) => { const t = document.querySelector(sel); t.value = v; t.dispatchEvent(new Event('input', { bubbles: true })); }; set('[data-rp-target=price_auction]', '99'); set('[data-rp-reason]', '對手降到 $100'); })()`);
await click('#rp-submit');
const allItems = (await table('price_request_items')).filter((i) => i.target === 99);
await check('調價申請：拿掉一款後，剩下兩款各一項、同一個價、帶原因', allItems.length === 2 && allItems.every((i) => i.reason === '對手降到 $100') && allItems.map((i) => i.product_id).sort().join() === '3,4', JSON.stringify(allItems));
await check('調價申請：申請單上看得到原因', await js(`[...document.querySelectorAll('.reprice-req.open .reprice-why')].some((e) => e.textContent.includes('對手降到 $100'))`));
await js(`document.querySelectorAll('.reprice-req.open [data-rp-item]').forEach((b) => b.click())`); await sleep(200);
await click('.reprice-req.open [data-action=rp-done]');
await js(`document.querySelector('dialog[open] form').requestSubmit()`); await sleep(350);
await check('調價申請：完成後價格紀錄寫「調價申請 單號：原因」', (await table('prices')).filter((x) => x.new === 99 && /^調價申請 \d{4}-\d{6}(-\d+)?：對手降到 \$100$/.test(x.note)).length === 2 && (await table('catalog')).find((p) => p.id === 5)?.price_auction === 130);
await go('#product=3');
await check('商品詳細：「改本站價格」在前、「申請蝦皮調價」是主按鈕在後，下面一句說兩個不一樣', await js(`(() => { const b = [...document.querySelectorAll('.price-box .btn')]; return b.length === 2 && b[0].dataset.action === 'edit-price' && b[0].textContent.includes('改本站價格') && b[1].dataset.action === 'rp-new' && b[1].textContent.includes('申請蝦皮調價') && b[1].classList.contains('btn-primary') && !!document.querySelector('.price-box .price-hint'); })()`));
await click('[data-action=rp-new][data-id="3"]');
await check('調價申請：商品詳細按「申請調價」，那個商品已經放好', await js(`document.querySelector('.rp-picked')?.textContent.includes('手作木湯匙')`));
await js(`(() => { const t = document.querySelector('[data-rp-target=price_mall]'); t.value = '180'; t.dispatchEvent(new Event('input', { bubbles: true })); })()`);
await click('#rp-submit');
await check('調價申請：送出後跳到申請頁、新的這張還沒處理（留著給手機截圖）', (await js('location.hash')) === '#reprice' && (await table('price_requests')).filter((r) => r.status === 'open').length === 1);

// 包貨（出貨區）：一筆一筆、勾完才能按包好了、按了跳下一筆；還沒揀的標出來；打訂單編號跳到那筆
await go('#pack');
const packNo = () => js(`document.querySelector('#pack-cur .pack-head .order-no')?.textContent`);
const first = await packNo();
await shot('包貨');
await check('包貨：打開是一筆訂單、還沒勾完「包好了」不能按', !!first && await js(`document.querySelector('[data-action=pack-done]').disabled`), first);
await check('包貨：揀貨中，還沒揀的那筆也不能再開一筆的揀貨單', await js(`!!document.querySelector('#pack-cur .pack-unpicked') && !document.querySelector('[data-action=pack-pick-one]')`));
await check('包貨：有訂單連結的（A2）就有「在蝦皮開啟」', await (async () => { await js(`[...document.querySelectorAll('[data-action=pack-goto]')].find((e) => e.dataset.order === 'A2')?.click()`); await sleep(350); const ok = await js(`!!document.querySelector('#pack-cur a[target=_blank]')`); await js(`document.querySelector('[data-action=pack-goto]:not(.cur)') && [...document.querySelectorAll('[data-action=pack-goto]')].find((e) => e.dataset.order === ${JSON.stringify(first)})?.click()`); await sleep(350); return ok; })());
await check('包貨：還沒揀的訂單標「還沒揀」', await js(`[...document.querySelectorAll('#page .tag-warn')].some((e) => e.textContent === '還沒揀')`));
const ticks = await js(`document.querySelectorAll('#pack-cur [data-action=pack-tick]').length`);
for (let i = 0; i < ticks; i++) await click(`#pack-cur [data-action=pack-tick][data-i="${i}"]`);
await check('包貨：商品都勾了就能按', await js(`!document.querySelector('[data-action=pack-done]').disabled`));
await click('[data-action=pack-done]');
await check('包貨：按了包好了記成包好、跳下一筆、包好的收在「已包好」', (await table('marks')).some((m) => m.key === `pack:${first}`) && (await packNo()) !== first && await js(`[...document.querySelectorAll('.pack-row.done')].some((e) => e.textContent.includes(${JSON.stringify(first)}))`), await packNo());
const second = await packNo();
await click('[data-action=pack-skip]');
await check('包貨：跳過換下一筆、不記包好', !(await table('marks')).some((m) => m.key === `pack:${second}`) && (await packNo()) !== second);
await js(`(() => { const i = document.querySelector('#pack-q'); i.value = ${JSON.stringify(second)}; i.dispatchEvent(new Event('input')); })()`);
await check('包貨：打訂單編號，下面只留對得上的、對到的那幾碼亮起來，第一筆整列亮；沒有「找」按鈕', await js(`(() => { const shown = [...document.querySelectorAll('.pack-row[data-order]')].filter((r) => !r.hidden); return shown.length >= 1 && shown[0].classList.contains('hit') && shown[0].querySelector('mark')?.textContent === ${JSON.stringify(second)} && !document.querySelector('#pack-find button'); })()`));
await js(`document.querySelector('#pack-find').requestSubmit()`); await sleep(350);
await check('包貨：按 Enter 跳到那一筆，打的字清掉、換場有動畫', (await packNo()) === second && await js(`document.querySelector('#pack-q').value === '' && document.querySelector('#pack-cur').classList.contains('pack-enter')`), await packNo());
await click('#pack-cur [data-action=pack-tick][data-i="0"]');
await js(`[...document.querySelectorAll('.pack-row[data-order]')].find((e) => !e.classList.contains('cur'))?.click()`); await sleep(350);
await check('包貨：換到別筆，上一筆的勾不會帶過去', await js(`!document.querySelector('#pack-cur .pack-item.done') && document.querySelector('[data-action=pack-done]').disabled`));
await check('訂單頁：沒有「開始包」了，只有連到包貨的按鈕', await (async () => { await go('#orders'); return js(`!document.querySelector('[data-action=pack-start]') && !!document.querySelector('#page a[href="#pack"]')`); })());

// 統計
await go('#stats');
await check('統計：數字卡寫期間內的訂單數、每天一條長條（30 天）', await js(`[...document.querySelectorAll('.stat-tile')].find((t) => t.firstElementChild.textContent === '訂單')?.querySelector('b').textContent.trim().startsWith('6') && document.querySelectorAll('.chart .bar').length >= 30`), await js(`document.querySelector('.stat-tile')?.textContent + ' / ' + document.querySelectorAll('.chart .bar').length`));
await check('統計：營業額只算有價格的（A1 買家實付 598）、總覽的「賣最多」連到商品頁', await js(`[...document.querySelectorAll('.stat-tile')].some((t) => t.textContent.includes('$598')) && !!document.querySelector('.stat-list a[href^="#product="]')`));
await check('統計：六張數字卡（營業額、訂單、件數、平均一筆、買家、取消）', await js(`[...document.querySelectorAll('.stat-tiles.cols-6 .stat-tile > span')].map((e) => e.textContent).join(',') === '營業額,訂單,件數,平均一筆,買家,取消'`));
await check('統計：四個分頁（總覽／商品／買家／庫存），總覽有三塊重點各自「看全部 ›」', await js(`[...document.querySelectorAll('.sub-tabs a')].map((a) => a.textContent).join(',') === '總覽,商品,買家,庫存' && document.querySelectorAll('.stat-see-all').length === 3`));
await check('統計：好幾個賣場時長條照賣場分顏色、有圖例', await js(`!!document.querySelector('.seg.shop-c0') && !!document.querySelector('.chart-legend .shop-tag')`));
await check('統計：訂單紀錄開始前的日子畫成「沒有資料」（不是 0），標題寫資料從哪天開始、有圖例', await js(`document.querySelectorAll('.chart .bar-none').length > 0 && document.querySelector('.chart .bar-none .seg') === null && document.querySelector('.stats-head .card-meta').textContent.includes('資料從') && !!document.querySelector('.legend-none')`), await js(`document.querySelectorAll('.chart .bar-none').length + ' / ' + document.querySelector('.stats-head .card-meta')?.textContent`));
await click('.stat-list a[data-list="expiring"]');
await check('統計：總覽庫存欄點「快過期」直接到庫存分頁的那張清單', (await js('location.hash')) === '#stats=stock' && (await js(`document.querySelector('.stock-tiles .stat-tile.active')?.dataset.list`)) === 'expiring');
await check('統計：庫存「壓的錢」寫清楚成本和用售價估的各多少', await js(`(() => { const t = document.querySelector('.stock-tiles .stat-tile[data-list="worth"]')?.textContent ?? ''; return t.includes('成本') && (t.includes('售價估') || t.includes('都用成本算')); })()`), await js(`document.querySelector('.stock-tiles .stat-tile[data-list="worth"]')?.textContent`));
await click('.stock-tiles .stat-tile[data-list="low"]');
await go('#stats');
await click('.stat-see-all[href="#stats=products"]');
await check('統計：「看全部商品 ›」到商品分頁（網址 #stats=products、分頁亮起來）', (await js('location.hash')) === '#stats=products' && (await js(`document.querySelector('.sub-tabs .active')?.textContent`)) === '商品');
const priceTag = priceTagOf('.stat-table tr', '軟木杯墊');
await check('統計：賣最多的商品沒填價格的標「沒填價格」（有價格的洗碗精不標）', await js(`!!${priceTag} && !${priceTagOf('.stat-table tr', '洗碗精')}`));
await js(`${priceTag}.click()`); await sleep(350);
await js(`(() => { const f = document.querySelector('dialog[open] form'); f.querySelector('[name=price_auction]').value = '80'; f.requestSubmit(); })()`); await sleep(400);
await check('統計：點「沒填價格」直接開改價格，填好存了標籤就消失、還在統計的商品分頁', (await js('location.hash')) === '#stats=products' && !(await js(`!!${priceTag}`)));
await check('統計：商品排行列出全部商品，可以照營業額排', await js(`!!document.querySelector('#stats-sort') && document.querySelectorAll('.top-table tbody tr').length >= 4`));
await choose('#stats-sort', 'revenue'); await sleep(300);
await check('統計：照營業額排時第一名是有賣錢的（洗碗精 $598）', (await js(`document.querySelector('.top-table tbody tr')?.textContent`))?.includes('洗碗精'));
await choose('#stats-sort', 'orders'); await sleep(300);
await check('統計：照訂單排時最後一欄是「幾成訂單有買」，有寫百分比', await js(`document.querySelector('.top-table thead th:last-child')?.textContent === '幾成訂單有買' && /%$/.test(document.querySelector('.top-table tbody td:last-child')?.textContent.trim())`));
await choose('#stats-sort', 'units'); await sleep(300);
await go('#stats=buyers');
await check('統計：有下單時間的幾點，畫「幾點下單」（24 條）', await js(`(() => { const h = [...document.querySelectorAll('.stat-h')].find((e) => e.textContent === '幾點下單'); return !!h && h.parentElement.querySelectorAll('.bar').length === 24; })()`));
await check('統計：買家與物流（每個買家幾筆、物流方式佔幾成）', await js(`(() => { const c = [...document.querySelectorAll('#page .card')].find((e) => e.textContent.includes('買家與物流')); return !!c && c.querySelectorAll('tbody tr').length >= 2 && c.textContent.includes('物流方式'); })()`));
await go('#stats');
await choose('#stats-metric', 'revenue'); await sleep(300);
await check('統計：每天的圖換看營業額，刻度寫錢', (await js(`document.querySelector('.chart-max')?.textContent`))?.startsWith('$'));
await choose('#stats-metric', 'orders'); await sleep(300);
await choose('#stats-period', 'custom'); await sleep(300);
await check('統計：自訂日期出現起訖兩格', await js(`!!document.querySelector('#stats-from') && !!document.querySelector('#stats-to')`));
await js(`(() => { const t = new Date(Date.now() + 8 * 3600000).toISOString().slice(0, 10); const f = document.querySelector('#stats-from'); f.value = t; f.dispatchEvent(new Event('change')); })()`); await sleep(300);
await check('統計：自訂只看今天一天，長條只有一條', await js(`document.querySelectorAll('.chart')[0].querySelectorAll('.bar').length === 1`));
await choose('#stats-period', '30'); await sleep(300);

// 設定：撈取時間
await go('#settings');
await check('設定：撈取時間平常收起來（只寫每天幾點），按「編輯」才展開', !(await js(`!!document.querySelector('.hour-grid')`)) && await click('[data-action=time-edit]') && await js(`!!document.querySelector('.hour-grid')`));
await js(`document.querySelector('#time-new').value = '15:00'`);
await click('[data-action=time-add]');
await check('設定：加 15:00，指令跟著寫「每天 09:00、15:00」', await js(`document.querySelector('.prompt-text')?.textContent.startsWith('每天 09:00、15:00')`));
await click('.hour-chip[data-hour="18"]');
await check('設定：點 18 就排 18:00、那一格變成選中', await js(`document.querySelector('.prompt-text')?.textContent.startsWith('每天 09:00、15:00、18:00')`) && await js(`document.querySelector('.hour-chip[data-hour="18"]').classList.contains('on')`));
await click('.hour-chip[data-hour="18"]');
await check('設定：再點一下 18 點就拿掉', await js(`document.querySelector('.prompt-text')?.textContent.startsWith('每天 09:00、15:00 ')`));
await js(`document.querySelector('#time-new').value = '21:30'`);
await click('[data-action=time-add]');
await check('設定：自訂 21:30：列成自己的膠囊、21 那格只標虛線（不打勾）', await js(`[...document.querySelectorAll('.filter-chip')].some((c) => c.textContent.includes('21:30'))`) && await js(`document.querySelector('.hour-chip[data-hour="21"]').classList.contains('part')`));
await click('[data-action=time-remove][data-time="21:30"]');
await check('設定：21:30 的 × 只拿掉 21:30', await js(`document.querySelector('.prompt-text')?.textContent.startsWith('每天 09:00、15:00 ')`));
await click('[data-action=time-edit]');
await check('設定：按「完成」收起來，寫著每天 09:00、15:00', !(await js(`!!document.querySelector('.hour-grid')`)) && await js(`[...document.querySelectorAll('.settings-row')].some((r) => r.textContent.includes('每天 09:00、15:00（台灣時間）'))`));

// 每一頁：電腦、手機都沒有左右捲動
// 頁面裡用：這幾個元素在同一行（中線差不到 6px；連結和按鈕高度差一點點）
const SAME_ROW = 'const sameRow = (b) => { const mid = (e) => { const r = e.getBoundingClientRect(); return (r.top + r.bottom) / 2; }; return b.every((e) => Math.abs(mid(e) - mid(b[0])) < 6); };';
for (const [w, h, prefix] of [[1280, 900, '電腦'], [390, 844, '手機']]) {
  await size(w, h);
  for (const hash of ['#pick', '#pack', '#orders', '#returns', '#products', '#product=1', '#reprice', '#stats', '#stats=products', '#stats=buyers', '#stats=stock', '#settings']) {
    await go(hash);
    if (prefix === '手機') await check(`手機 ${hash}：沒有左右捲動`, !(await js('document.documentElement.scrollWidth > window.innerWidth')));
    if (prefix === '手機') {
      const overlap = await js(`[...document.querySelectorAll('#page .pick-item')].some((it) => { const o = it.querySelector('.pick-orders')?.getBoundingClientRect(), r = it.querySelector('.pick-row')?.getBoundingClientRect(); return o && r && o.bottom > r.bottom + 1; })`);
      await check(`手機 ${hash}：揀貨單「N 單」留在那一列裡（不會壓到下面的按鈕）`, !overlap);
      const small = await js(`[...document.querySelectorAll('#page .btn, #page .filter-chip, #page select:not([hidden]), #page .chart-type-btn, #page .pick-issue-btn')].filter((e) => e.offsetParent && e.getBoundingClientRect().height < 43.5).map((e) => (e.className || e.tagName) + ':' + Math.round(e.getBoundingClientRect().height)).slice(0, 5).join(' ')`);
      await check(`手機 ${hash}：按鈕、篩選、選單至少 44px 高（手指點得到）`, !small, small);
    }
    if (prefix === '手機' && hash === '#orders') {
      await check('手機訂單頁：沒有「卡片／清單」切換', await js(`!document.querySelector('#order-view')`));
      await check('手機訂單頁：包貨在出貨區，這裡沒有整條的「開始包」', await js(`!document.querySelector('#page .batch-cta')`));
      await check('手機訂單頁：訂單編號和賣場短名同一行', await js(`(() => { const t = document.querySelector('.order-card .order-top'); return !!t?.querySelector('.order-no') && !!t.querySelector('.shop-tag') && !t.textContent.includes('Royal'); })()`));
    }
    if (prefix === '手機' && hash === '#products') {
      const lots0 = await js(`localStorage.getItem('shopdesk.t.lots.v1')`);
      await js(`localStorage.setItem('shopdesk.t.lots.v1', JSON.stringify([...JSON.parse(localStorage.getItem('shopdesk.t.lots.v1')), { id: 78, product_id: 2, location: '', qty: 3, expiry: '', condition: '正常', cost: 0, moved_at: '' }])); location.reload()`); await sleep(1200);
      await go('#products');
      await click('[data-action=fill-locations]');
      await check('手機商品頁：「一次填地點」開出視窗，上面一格「都放在同一個地方」、下面每個沒寫地點的商品一格', await js(`(() => { const d = document.querySelector('dialog[open]'); return !!d?.querySelector('[name=all]') && d.querySelectorAll('[name=p2]').length === 1 && d.textContent.includes('3 件'); })()`), await js(`document.querySelector('dialog[open]')?.innerText.slice(0, 120) ?? '沒有視窗'`));
      await js(`(() => { const i = document.querySelector('dialog[open] [name=all]'); i.value = 'B倉'; i.dispatchEvent(new Event('input', { bubbles: true })); document.querySelector('dialog[open] form').requestSubmit(); })()`); await sleep(500);
      await check('手機商品頁：「一次填地點」存了，那批寫上地點、按鈕消失', await js(`JSON.parse(localStorage.getItem('shopdesk.t.lots.v1')).find((l) => l.id === 78)?.location === 'B倉' && !document.querySelector('[data-action=fill-locations]')`), await js(`JSON.stringify(JSON.parse(localStorage.getItem('shopdesk.t.lots.v1')).find((l) => l.id === 78))`));
      await js(`localStorage.setItem('shopdesk.t.lots.v1', ${JSON.stringify(lots0)}); location.reload()`); await sleep(1200); // 還原，後面的檢查不受影響
      await go('#products');
    }
    if (prefix === '手機' && hash === '#pack') {
      await check('手機包貨：正在包的那筆在清單上面，商品照片、數量大字，「包好了」按鈕在商品下面', await js(`(() => { const c = document.querySelector('#pack-cur'), q = document.querySelector('.pack-queue'), d = document.querySelector('.pack-dock'); return !!c && (!q || c.getBoundingClientRect().top < q.getBoundingClientRect().top) && !!d && c.contains(d) && !!c.querySelector('.pack-item .thumb'); })()`));
    }
    if (prefix === '手機' && hash === '#product=1') {
      await click('[data-action=edit-price]');
      await check('手機要打字的視窗（改價格）：「儲存」在右上角、下面沒有', await js(`(() => { const d = document.querySelector('dialog[open]'); const h = d?.querySelector('.modal-header-save'), f = d?.querySelector('.modal-footer-save'); return !!h && h.offsetParent !== null && !!f && f.offsetParent === null; })()`));
      await click('dialog[open] [data-action=close-modal]');
      await check('手機商品詳細：備註在最上面那張卡（不在蝦皮那張）', await js(`(() => { const dl = document.querySelector('#page .info-grid'); return !!dl && dl.closest('.card') === document.querySelector('#page .card') && dl.textContent.includes('放下層'); })()`));
      await check('手機商品詳細：價格紀錄的日期寫短的（12/18）', await js(`[...document.querySelectorAll('.price-history li > .text-muted:first-child')].every((e) => /^\\d\\d\\/\\d\\d \\d\\d:\\d\\d$/.test(e.textContent))`));
      await check('手機商品詳細：庫存標題只寫件數和批數', await js(`(() => { const m = [...document.querySelectorAll('#page .card-meta')].find((e) => e.innerText.includes('批')); return !!m && !m.innerText.includes('壓了'); })()`));
    }
    if (prefix === '手機' && hash === '#reprice') {
      await check('手機調價申請：取消、複製、完成三顆擠得進一行（取消在左邊、像連結）', await js(`(() => { ${SAME_ROW} const b = [...document.querySelectorAll('.reprice-req.open .reprice-actions .btn')]; return b.length === 3 && sameRow(b) && b[0].dataset.action === 'rp-cancel' && b[0].classList.contains('btn-ghost'); })()`));
      await click('.reprice-req.open [data-action=rp-done]');
      await check('手機確認視窗（沒有要打字）：「完成」在最下面跟「取消」並排，右上角沒有', await js(`(() => { const d = document.querySelector('dialog[open]'); const f = d?.querySelector('.modal-footer-save'); const h = d.querySelector('.modal-header-save'); return !!f && f.offsetParent !== null && (!h || h.offsetParent === null); })()`));
      await click('dialog[open] [data-action=close-modal]');
      await check('手機調價申請：時間寫 12/18（不是 12-18）', await js(`[...document.querySelectorAll('.reprice-when')].every((e) => /\\d\\d\\/\\d\\d \\d\\d:\\d\\d/.test(e.textContent) && !/\\d\\d-\\d\\d /.test(e.textContent))`));
    }
    if (prefix === '手機' && hash === '#stats') {
      await check('手機統計：圖例和賣場表用短名稱', await js(`(() => { const t = [...document.querySelectorAll('#page .chart-legend .shop-tag, #page td .shop-tag')].map((e) => e.textContent); return t.length > 0 && !t.some((x) => x.includes('Royal')); })()`));
    }
    if (prefix === '手機' && hash === '#stats=stock') {
      await check('手機統計庫存：五張數字卡（快賣完、賣完了、快過期、賣不動、壓的錢），手機排成 3＋2、壓的錢佔兩格', await js(`(() => { const t = [...document.querySelectorAll('.stock-tiles .stat-tile')]; const r = (e) => e.getBoundingClientRect(); return t.map((e) => e.querySelector('span').textContent).join(',') === '快賣完,賣完了,快過期,賣不動,壓的錢' && r(t[4]).width > r(t[0]).width * 1.8 && r(t[0]).top === r(t[2]).top; })()`));
      await click('.stock-tiles .stat-tile[data-list="idle"]');
      await check('手機統計庫存：點「賣不動」，訂單紀錄不夠長時不列名單、說哪天之後看得到', await js(`(() => { const c = document.querySelector('.stock-tiles .stat-tile[data-list="idle"]'); const t = document.querySelector('#page').textContent; return c.classList.contains('active') && t.includes('還看不出哪些賣不動') && t.includes('之後就看得到') && !document.querySelector('.stock-table'); })()`));
      await click('.stock-tiles .stat-tile[data-list="worth"]');
      await check('手機統計庫存：點「壓的錢」列出壓最多錢的商品，表格不用左右滑', await js(`(() => { const w = document.querySelector('.stock-table')?.closest('.table-wrap'); return document.querySelector('#page .stat-h').textContent.startsWith('壓最多錢') && document.querySelectorAll('.stock-table tbody tr').length > 0 && w.scrollWidth <= w.clientWidth; })()`));
      await click('.stock-tiles .stat-tile[data-list="low"]');
    }
    if (prefix === '手機' && hash === '#settings') {
      await check('手機設定：Google 試算表同步緊接在蝦皮訂單下面', await js(`(() => { const h = [...document.querySelectorAll('#page .card-header h3')].map((e) => e.textContent); return h[0].includes('蝦皮訂單') && h[1].includes('Google 試算表同步'); })()`));
      await check('手機設定：蝦皮訂單標題寫「更新」不寫「撈取」', await js(`(() => { const t = document.querySelector('#page .card-meta')?.textContent ?? ''; return !t.includes('撈'); })()`));
    }
    if (prefix === '手機' && hash === '#products') {
      await check('手機商品頁：標題列四顆按鈕擠得進一行（用短字）', await js(`(() => { ${SAME_ROW} const b = [...document.querySelectorAll('#page .card-header .header-actions > *')]; return b.length === 4 && sameRow(b) && b.at(-1).innerText.trim() === '新增'; })()`));
      await check('手機商品頁：提醒只留標題，小字只留有連結的', await js(`[...document.querySelectorAll('#page .alert-row > div > span')].every((e) => (getComputedStyle(e).display === 'none') === !e.querySelector('a'))`));
      await check('手機商品頁：沒有「90 天沒動」「賣不動」篩選（賣不動只在統計頁看）', await js(`(() => { const t = document.querySelector('#page').textContent; return !t.includes('天沒動') && !t.includes('賣不動'); })()`));
      await check('手機商品頁：快速篩選同一行', await js(`new Set([...document.querySelectorAll('.pf-quick .filter-chip')].map((e) => Math.round(e.getBoundingClientRect().top))).size === 1`));
    }
    if (prefix === '手機' && hash === '#pick') {
      await check('手機揀貨：進度收成一行（還要拿幾件、幾種、幾筆），第一個商品在第一個畫面裡', await js(`(() => { const p = document.querySelector('.pick-progress'); const first = document.querySelector('.pick-list .pick-row'); return !document.querySelector('.pick-stats') && (!p || /還要拿 \\d+ 件 · \\d+ 種 · \\d+ 筆訂單沒揀完/.test(p.textContent)) && first && first.getBoundingClientRect().top < innerHeight; })()`), await js(`(document.querySelector('.pick-progress')?.textContent ?? '沒有進度列') + ' / 第一個商品 top=' + Math.round(document.querySelector('.pick-list .pick-row')?.getBoundingClientRect().top)`));
      await check('手機揀貨：導覽列寫目前賣場（看得到、不超出）；卡片裡沒有賣場分頁；按鈕有寫字', await js(`(() => { const c = document.querySelector('#shop-ctx'); const btn = document.querySelector('#page .header-actions .btn-label'); return !c.hidden && c.getBoundingClientRect().right <= innerWidth && !document.querySelector('#page #shop-tab') && btn && getComputedStyle(btn).display !== 'none'; })()`));
      await click('#shop-ctx');
      await check('手機賣場選單：在畫面裡（不超出左右）、每列至少 44px 高、名稱和時間不擠出去', await js(`(() => { const m = document.querySelector('#shop-menu'); const r = m.getBoundingClientRect(); const o = [...m.querySelectorAll('.shop-opt')]; return m.matches(':popover-open') && r.left >= 0 && r.right <= innerWidth && o.every((e) => e.getBoundingClientRect().height >= 44 && e.scrollWidth <= e.clientWidth + 1); })()`));
      await shot(`${prefix}-賣場選單`);
      await js(`document.querySelector('#shop-menu').hidePopover()`); await sleep(200);
    }
    await shot(`${prefix}${hash.replace(/[#=]/g, '-')}`);
  }
}
// 手機底部分頁列：往下滑縮成小圓、點小圓展開（不換頁）、往上滑也展開
await size(390, 844);
await go('#stats');
await js(`document.body.insertAdjacentHTML('beforeend', '<div id="tall" style="height:2000px"></div>')`); // 頁面夠長才滑得動
const collapsed = () => js(`document.documentElement.classList.contains('tabbar-collapsed')`);
const pillW = () => js(`Math.round(document.querySelector('.nav-tabs').getBoundingClientRect().width)`);
await check('分頁列：一開始展開', !(await collapsed()) && (await pillW()) > 300, `寬 ${await pillW()}`);
await js('scrollTo(0, 400)'); await sleep(500);
await check('分頁列：往下滑縮成小圓', (await collapsed()) && (await pillW()) < 60, `寬 ${await pillW()}`);
await check('分頁列：小圓在左下角、圖示在正中間', await js(`(() => {
  const pill = document.querySelector('.nav-tabs').getBoundingClientRect();
  const icon = document.querySelector('.nav-tabs .tab-btn.active .tab-icon').getBoundingClientRect();
  return pill.left < 30 && Math.abs(icon.left + icon.width / 2 - (pill.left + pill.width / 2)) < 1.5 && Math.abs(icon.top + icon.height / 2 - (pill.top + pill.height / 2)) < 1.5;
})()`));
await shot('手機-分頁列縮起來');
await check('分頁列：縮起來時其他分頁真的藏起來（Tab 鍵、報讀器點不到）', await js(`[...document.querySelectorAll('.nav-tabs .tab-btn:not(.active)')].every((a) => getComputedStyle(a).visibility === 'hidden')`));
await js(`document.querySelector('.nav-tabs .tab-btn.active').click()`); await sleep(500);
await check('分頁列：點小圓展開、沒有換頁', !(await collapsed()) && (await js('location.hash')) === '#stats');
await js('scrollTo(0, 900)'); await sleep(300);
await check('分頁列：展開後再往下滑又縮起來', await collapsed());
await js('scrollTo(0, 600)'); await sleep(500);
await check('分頁列：往上滑展開', !(await collapsed()));
await shot('手機-分頁列展開');
await js('scrollTo(0, 900)'); await sleep(400);
await go('#settings'); await go('#stats'); await sleep(300); // 回到統計：捲回剛剛的位置，分頁列還是展開
await check('分頁列：換頁回來捲回原位，分頁列還是展開', !(await collapsed()) && (await js('scrollY')) > 500, `scrollY ${await js('scrollY')}`);
await size(1280, 900);
await js('scrollTo(0, 900)'); await sleep(500);
await check('分頁列：電腦版往下滑不縮', !(await collapsed()));
await js(`document.querySelector('.tab-btn[data-tab="orders"]').click()`); await sleep(400);
await check('分頁列：電腦版滑過之後點分頁一次就換頁', (await js('location.hash')) === '#orders');
await js(`document.querySelector('#tall')?.remove(); scrollTo(0, 0)`);
// 窄手機（360）＋特大字：每一頁都不能被撐寬（整頁變寬時，手機瀏覽器會縮小畫面、下面的分頁列跑掉）
await size(360, 800);
await js(`document.documentElement.dataset.font = 'xl'`);
for (const hash of ['#pick', '#orders', '#products', '#product=1', '#stats', '#settings']) {
  await go(hash);
  await check(`窄手機＋特大字 ${hash}：沒有被撐寬`, !(await js('document.documentElement.scrollWidth > 360')), await js(`[...document.querySelectorAll('#page *')].filter((e) => e.getBoundingClientRect().right > 360.5).slice(0, 3).map((e) => e.tagName + '.' + e.className).join(' ')`));
}
await js(`document.documentElement.dataset.font = 'm'`);
// 有照片的清單：點揀貨列、包貨品項裡的照片放大，不會順便打勾（照片是 1×1 的 data 圖，不連網路）
const PNG = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==';
const WITH_IMG = [[...H, '商品圖片'], ...SHEET.slice(1).map((r) => [...r, r[2] === 'A1' ? PNG : ''])];
await js(`localStorage.setItem('shopdesk.t.inbox.v1', ${JSON.stringify(JSON.stringify([{ id: 1, json: JSON.stringify({ values: WITH_IMG, hash: 'with-img', readAt: new Date().toISOString() }) }]))}); location.reload()`);
await sleep(1500); await go('#pick');
const pressed = () => js(`[...document.querySelectorAll('.pick-row')].find((r) => r.querySelector('img.thumb'))?.getAttribute('aria-pressed')`);
const before = await pressed();
await js(`[...document.querySelectorAll('.pick-row .pick-thumb')].find((e) => e.querySelector('img'))?.click()`); await sleep(350);
await check('揀貨列：點照片放大看，不會順便打勾、名稱旁沒有 ›', !!before && await js(`!!document.querySelector('dialog[open] .photo-big')`) && (await pressed()) === before && await js(`!document.querySelector('#page .pick-list .pick-go')`), before);
await click('dialog[open] [data-action=close-modal]');
await go('#pack');
await js(`[...document.querySelectorAll('[data-action=pack-goto]')].find((e) => e.dataset.order === 'A1')?.click()`); await sleep(350);
await js(`document.querySelector('#pack-cur .pack-item .pick-thumb')?.click()`); await sleep(350);
await check('包貨：點品項的照片放大看，不會順便打勾', await js(`!!document.querySelector('dialog[open] .photo-big') && !document.querySelector('#pack-cur .pack-item.done')`));
await click('dialog[open] [data-action=close-modal]');
// AI agent 那次沒進來：撈取那行標「還沒進來」（乙店 2 小時前撈、排在 1.2 小時前那次沒進來）
// 「指令更新了」的提醒條排在「只在這台電腦」後面，這裡沒登入 Google 看不到，交給 history 的單元測試
await size(1280, 900);
await js(`localStorage.setItem('shopdesk.t.settings.v1', ${JSON.stringify(JSON.stringify([{ id: 1, key: 'agent.times', value: tw(1.2).slice(11) }, { id: 2, key: 'agent.copiedTimes', value: tw(1.2).slice(11) }]))}); const k = 'shopdesk.t.marks.v1'; localStorage.setItem(k, JSON.stringify(JSON.parse(localStorage.getItem(k) ?? '[]').filter((m) => !m.key.startsWith('batch:')))); location.reload()`);
await sleep(1500); await go('#pick');
await check('揀貨單：AI agent 那次沒進來：導覽列那顆加 ⚠、賣場選單那個賣場寫黃色「⚠ 那次還沒進來」，資料狀態寫那個賣場「還沒進來，可能不是最新」', await js(`!document.querySelector('#shop-ctx-warn').hidden && [...document.querySelectorAll('#shop-menu .shop-opt')].some((o) => o.querySelector('.shop-opt-sub.late')?.textContent.includes('還沒進來')) && !!document.querySelector('#page .data-status li .shop-tag') && !!document.querySelector('#page .data-status .ds-late')?.textContent.includes('還沒進來')`));
// 選的賣場最新一次撈取沒有待出貨（只有撈取時間那列）：以前的訂單、這批揀貨、要確認的訂單都還看得到
const EMPTY_AT = tw(0.5);
const EMPTY_RUN = [...SHEET, row({ 撈取時間: EMPTY_AT, 賣場: B_SHOP })];
await js(`localStorage.setItem('shopdesk.t.inbox.v1', ${JSON.stringify(JSON.stringify([{ id: 1, json: JSON.stringify({ values: EMPTY_RUN, hash: 'empty-run', readAt: new Date().toISOString() }) }]))}); location.reload()`);
await sleep(1500); await go('#stats');
await pickShop(B_SHOP); await sleep(350);
const pageText = () => js(`document.querySelector('#page').textContent`);
await check('統計：選的賣場最新一次沒有待出貨，數字卡和長條圖還在', await js(`!!document.querySelector('.stat-tile') && !!document.querySelector('.chart .bar')`) && !(await pageText()).includes('沒有待出貨'), (await pageText()).slice(0, 200));
await go('#pick'); await pickShop(''); await sleep(350);
// 從包貨開一筆的揀貨（沒有進行中的批次時）：揀貨單就只有那一筆
await go('#pack');
if (!(await js(`!!document.querySelector('[data-action=pack-pick-one]')`))) { await js(`[...document.querySelectorAll('.pack-row[data-order]')].find((r) => r.textContent.includes('還沒揀'))?.click()`); await sleep(350); }
await click('#pack-cur [data-action=pack-pick-one]'); await sleep(350);
await check('包貨：還沒揀、沒在揀貨時可以「開揀貨單，只揀這筆」，揀貨單這批就只有那一筆', (await js('location.hash')) === '#pick' && await js(`document.querySelector('#page .card-meta')?.textContent.includes('這批共 1 筆訂單')`), await js(`location.hash + ' / ' + [...document.querySelectorAll('#page .card-meta')].map((e) => e.textContent).join(' | ')`));
await click('[data-action=end-batch]'); await js(`document.querySelector('dialog[open] form').requestSubmit()`); await sleep(400);
await click('[data-action=start-batch]'); // 上面改設定把揀貨批次清掉了：重新開一批（甲店的）
if (await js(`!!document.querySelector('#batch-go')`)) await click('#batch-go');
await pickShop(B_SHOP); await sleep(350);
await check('揀貨單：那個賣場最新一次沒有待出貨，還按得到「結束這批」', await js(`!!document.querySelector('[data-action=end-batch]')`), (await pageText()).slice(0, 300));
await go('#orders'); await choose('#order-scope', 'gone'); await sleep(350);
await check('訂單：那個賣場最新一次沒有待出貨，要確認的訂單一筆一筆列出來', await js(`[...document.querySelectorAll('[data-action=gone-cancel]')].length >= 2`), (await pageText()).slice(0, 200));
await choose('#order-scope', 'todo'); await sleep(350);
await check('訂單「還沒包」：寫那個賣場哪時撈的、沒有待出貨', (await pageText()).includes(`${EMPTY_AT} 撈的時候沒有待出貨的訂單`), (await pageText()).slice(0, 300));
// 資料狀態：每個賣場各自的狀態（乙店最新一次是空的 → 確認 0 單；甲店照常）、試算表讀取中／失敗（畫面留著上次的）
await go('#pick'); await pickShop(''); await sleep(350);
const ds = () => js(`[...document.querySelectorAll('#page .data-status li')].map((li) => li.textContent.replace(/\\s+/g, ' ').trim())`);
const dsRows = await ds();
await check('賣場選單：乙店最新一次沒有待出貨寫「確認 0 單」、甲店寫「最新」；資料狀態沒問題只寫一行，試算表另外一段', await js(`(() => { const sub = (n) => [...document.querySelectorAll('#shop-menu .shop-opt')].find((o) => o.dataset.shop.startsWith(n))?.querySelector('.shop-opt-sub').textContent ?? ''; return sub('乙店').includes('確認 0 單') && sub('甲店').includes('最新'); })()`) && dsRows.length === 2 && dsRows.some((t) => t.includes('試算表')), JSON.stringify(dsRows));
await pickShop('甲店'); await sleep(350);
await check('資料狀態：選了賣場只寫那個賣場（「✓ 最新」，別的賣場的狀態不混進來）', (await ds()).some((t) => t.startsWith('✓ 最新')) && (await ds()).every((t) => !t.includes('乙店')), JSON.stringify(await ds()));
await pickShop(''); await sleep(350);
if (!process.env.SITE) { // 直接改模組裡的同步狀態：發布的網站包成一檔，從外面拿不到（畫法兩邊一樣，測原始檔就夠）
  await js(`Promise.all([import('/js/cloud/sync.js'), import('/js/view.js')]).then(([s, v]) => { s.state.status = 'syncing'; v.drawDataSync(); })`); await sleep(200);
  await check('資料狀態：試算表讀取中', (await js(`document.querySelector('#data-sync')?.textContent`))?.includes('讀取中'));
  await js(`Promise.all([import('/js/cloud/sync.js'), import('/js/view.js')]).then(([s, v]) => { s.state.status = 'error'; s.state.error = '網路斷了'; v.drawDataSync(); })`); await sleep(200);
  await check('資料狀態：試算表讀取失敗，寫「畫面是 X 讀到的」，揀貨單還在（不清掉上次的資料）', (await js(`document.querySelector('#data-sync')?.textContent`))?.match(/讀取失敗，畫面是 .+ 讀到的/) && await js(`!!document.querySelector('#page .pick-row, #page .batch-ops, #page .batch-cta')`), await js(`document.querySelector('#data-sync')?.textContent`));
  await js(`import('/js/cloud/sync.js').then((s) => { s.state.status = 'local'; s.state.error = null; })`);
}
// 揀貨例外：只拿到一部分 → 列上標「只拿到 0／N」，不打勾；底下寫幾項有問題；清掉就沒了
await go('#pick'); await pickShop(''); await sleep(350);
if (!(await js(`!!document.querySelector('.pick-issue-btn')`))) { await click('[data-action=start-batch]'); if (await js(`!!document.querySelector('#batch-go')`)) await click('#batch-go'); }
const issueKey = await js(`document.querySelector('.pick-issue-btn')?.dataset.key`);
await click('.pick-issue-btn');
await choose('dialog[open] #f-kind', 'partial'); await js(`document.querySelector('dialog[open] #f-got').value = '0'`);
await js(`document.querySelector('dialog[open] form').requestSubmit()`); await sleep(400);
const issueRow = () => js(`[...document.querySelectorAll('.pick-item')].find((e) => e.querySelector('.pick-issue-btn')?.dataset.key === ${JSON.stringify(issueKey)})?.textContent.replace(/\\s+/g, ' ') ?? ''`);
await check('揀貨例外：回報只拿到一部分，列上標「只拿到 0／N」、沒有打勾，底下寫有問題', /只拿到 0／\d/.test(await issueRow()) && (await issueRow()).includes('改問題') && (await js(`document.querySelector('.batch-ops')?.textContent ?? ''`)).includes('1 項有問題'), await issueRow());
await js(`[...document.querySelectorAll('.pick-issue-btn')].find((e) => e.dataset.key === ${JSON.stringify(issueKey)}).click()`); await sleep(350);
await click('dialog[open] [data-role=delete]');
await check('揀貨例外：清掉問題，標籤不見', !(await issueRow()).includes('只拿到'));
// 回報了「找不到」，後來找到、打勾了：問題自動清掉（結束這批時不會再列成有問題）；取消打勾回來測別的
await js(`[...document.querySelectorAll('.pick-issue-btn')].find((e) => e.dataset.key === ${JSON.stringify(issueKey)}).click()`); await sleep(350);
await choose('dialog[open] #f-kind', 'missing'); await js(`document.querySelector('dialog[open] form').requestSubmit()`); await sleep(400);
await js(`document.querySelector('.pick-row[data-key=${JSON.stringify(issueKey)}]')?.click()`); await sleep(400);
await check('揀貨例外：回報找不到後又打勾，問題自動清掉', (await js(`JSON.parse((JSON.parse(localStorage.getItem('shopdesk.t.settings.v1')) ?? []).find((r) => r.key === 'batch.issues')?.value ?? '{}')[${JSON.stringify(issueKey)}] ?? null`)) === null && !(await js(`document.querySelector('.batch-ops')?.textContent ?? ''`)).includes('有問題'));
await js(`document.querySelector('.pick-row[data-key=${JSON.stringify(issueKey)}]')?.click()`); await sleep(400);
// 揀貨中新進來同一個商品：這批進行中，再撈到一筆 A9 也要 A1 的 Fairy 洗碗精 → 那一列提示「新進來 1 筆也要這個 +3 件」，「加進這批」確認後 A9 整筆進這批
{
  const inboxOf = (values, hash) => JSON.stringify(JSON.stringify([{ id: 1, json: JSON.stringify({ values, hash, readAt: new Date().toISOString() }) }]));
  const marks0 = await table('marks');
  const withA1 = [...marks0.filter((r) => r.key !== 'batch:A1'), { key: 'batch:A1', at: '2026-01-01 00:00:00' }]; // 確定 A1 在這批
  const NEW = [...SHEET, row({ 撈取時間: NOW_RUN, 賣場: '甲店', 訂單編號: 'A9', 商品名稱: '英國進口 Fairy洗碗精 320ml', 規格: '檸檬', 數量: 3, 選項ID: '111' })];
  await js(`localStorage.setItem('shopdesk.t.marks.v1', ${JSON.stringify(JSON.stringify(withA1))}); localStorage.setItem('shopdesk.t.inbox.v1', ${inboxOf(NEW, 'new-a9')}); location.reload()`); await sleep(1200);
  await go('#pick');
  const hintText = await js(`document.querySelector('.pick-more')?.textContent.replace(/\\s+/g, ' ') ?? ''`);
  await check('揀貨中新進來同一個商品：那一列寫「新進來 1 筆訂單也要這個 +3 件」，有「加進這批」', /新進來 1 筆訂單也要這個 \+3 件/.test(hintText) && await js(`!!document.querySelector('.pick-more [data-action=batch-add]')`), hintText);
  if (hintText) {
    await click('[data-action=batch-add]');
    await check('加進這批：確認視窗寫幾筆、幾件、不會打勾不扣庫存', await js(`(() => { const d = document.querySelector('dialog[open]'); return !!d && d.textContent.includes('把 1 筆新訂單加進這批') && d.textContent.includes('不會扣庫存'); })()`));
    await js(`document.querySelector('dialog[open] form').requestSubmit()`); await sleep(500);
    await check('加進這批：A9 進了這批、提示不見了', (await table('marks')).some((r) => r.key === 'batch:A9') && !(await js(`!!document.querySelector('.pick-more')`)));
  }
  await js(`localStorage.setItem('shopdesk.t.marks.v1', ${JSON.stringify(JSON.stringify(marks0))}); localStorage.setItem('shopdesk.t.inbox.v1', ${inboxOf(SHEET, 'seed')}); location.reload()`); await sleep(1200); // 回到原本的樣子，後面的檢查不受影響
}
// 對應安全：甲店的「Fairy 洗碗精」（opt:111）被記到別的品牌（Sparko）的商品上 → 標「待確認對應」、包好不扣；確認後照扣
{
  const cat = (await table('catalog')).map((p) => (p.id === 1 ? { ...p, shopee: 'opt:222' } : p));
  cat.push({ id: 7, brand: 'Sparko', name: '洗碗精', spec: '原味', status: '在賣', shopee: 'opt:111' });
  await js(`localStorage.setItem('shopdesk.t.catalog.v1', ${JSON.stringify(JSON.stringify(cat))}); localStorage.setItem('shopdesk.t.lots.v1', JSON.stringify([...JSON.parse(localStorage.getItem('shopdesk.t.lots.v1')), { id: 77, product_id: 7, location: 'C倉', qty: 4, expiry: '', condition: '正常', cost: 0, moved_at: '' }])); location.reload()`);
  await sleep(1500); await go('#orders'); await pickShop(''); await choose('#order-scope', 'todo'); await sleep(350);
  const tagged = () => js(`(() => { const t = document.querySelector('#page [data-action=check-match]'); return t ? t.closest('.item-label').textContent.replace(/\\s+/g, ' ') : ''; })()`);
  const a1 = await tagged();
  await check('對應安全：品牌對不上的標「待確認對應」，自己的名稱（Sparko）跟蝦皮的名稱（Fairy）都看得到', a1.includes('待確認對應') && a1.includes('Sparko') && a1.includes('Fairy'), a1);
  await click('#page [data-action=check-match]');
  await check('對應安全：點「待確認對應」看兩邊名稱、原因，按鈕是「對應沒錯」', await js(`(() => { const d = document.querySelector('dialog[open]'); return !!d?.querySelector('.match-compare') && d.textContent.includes('品牌看起來不是') && d.querySelector('button[type=submit]')?.textContent.includes('對應沒錯'); })()`));
  await click('dialog[open] [data-action=close-modal]');
  await go('#pack'); await js(`[...document.querySelectorAll('[data-action=pack-goto]')].find((e) => e.dataset.order === 'A1')?.click()`); await sleep(350);
  await check('對應安全：包貨的品項也標「待確認對應」（只標、不連：品項本身是打勾按鈕）', await js(`[...document.querySelectorAll('#pack-cur .pack-item .tag')].some((t) => t.textContent.includes('待確認對應') && !t.dataset.action)`));
  await go('#orders'); await click('#page [data-action=check-match]');
  await js(`document.querySelector('dialog[open] form').requestSubmit()`); await sleep(400);
  await check('對應安全：確認沒錯之後不再標，記在 match.ok', !(await tagged()) && (await table('settings')).some((r) => r.key === 'match.ok' && r.value.includes('opt:111')));
}
// 打不開之前用的資料表（刪掉、取消分享，或網站換了 Google 用戶端）：記下是哪一份；選回它時先顯示「同步中」和讀取中，失敗回到「選擇資料表」、這台的資料不動
// 假的 Google：userinfo 給假帳號、雲端硬碟清單有 OLD1；OLD1 慢慢回 404（打不開）
{
  await send('Page.addScriptToEvaluateOnNewDocument', { source: `if (localStorage.getItem('flows.fakeGoogle')) {
    const real = fetch;
    const json = (body, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
    window.fetch = async (url, opts) => {
      const u = String(url);
      if (!/googleapis\\.com/.test(u)) return real(url, opts);
      if (u.includes('userinfo')) return json({ email: 'flows@example.com' });
      if (u.includes('OLD1')) { await new Promise((r) => setTimeout(r, 1000)); return json({ error: { message: 'not found' } }, 404); }
      if (u.includes('/drive/v3/files?')) return json({ files: [{ id: 'OLD1', name: '舊的表', modifiedTime: new Date().toISOString(), ownedByMe: true }] });
      return json({ error: { message: 'not found' } }, 404);
    };
  }` });
  const cat0 = await table('catalog');
  await js(`localStorage.setItem('flows.fakeGoogle', '1'); localStorage.setItem('shopdesk.token', JSON.stringify({ token: 'fake', expiresAt: Date.now() + 3600000 })); localStorage.setItem('shopdesk.sheetId', 'OLD1'); location.reload()`);
  const pillIs = (t) => `document.querySelector('#sync-pill-text')?.textContent.startsWith('${t}')`;
  await check('打不開舊表：狀態「選擇資料表」、記著是哪一份（sheetId 留著 OLD1）', await until(`${pillIs('選擇資料表')} && localStorage.getItem('shopdesk.sheetLost') === '1' && localStorage.getItem('shopdesk.sheetId') === 'OLD1'`));
  await click('[data-action=choose-sheet]'); await until(`!!document.querySelector('dialog[open] [data-sheet=OLD1]')`);
  await check('打不開舊表：選表視窗說選回原本那份，這台的資料保留', await js(`document.querySelector('dialog[open]')?.textContent.includes('選回原本那份：這台電腦的資料保留')`));
  await js(`document.querySelector('dialog[open] [data-sheet=OLD1]').click()`);
  await check('選回舊表、讀取中：寫「正在打開資料表」，右上角是「同步中」不是「選擇資料表」', await until(`document.querySelector('dialog[open] .sheet-loading')?.hidden === false && ${pillIs('同步中')}`, 900));
  await check('還是打不開：視窗寫原因、讀取中收起來，狀態回到「選擇資料表」，這台的資料沒清掉', await until(`(() => { const d = document.querySelector('dialog[open]'); return !!d && d.querySelector('.form-error').textContent !== '' && d.querySelector('.sheet-loading').hidden && ${pillIs('選擇資料表')}; })()`) && (await table('catalog')).length === cat0.length);
  await click('dialog[open] [data-action=close-modal]');
  await js(`['flows.fakeGoogle', 'shopdesk.token', 'shopdesk.sheetId', 'shopdesk.sheetLost', 'shopdesk.email'].forEach((k) => localStorage.removeItem(k)); location.reload()`); await sleep(1200);
}
await check('整個過程沒有錯誤', !errors.length, errors.join(' / '));

const failed = results.filter((r) => !r.ok).length;
console.log(`\n${results.length - failed}／${results.length} 通過${failed ? `，${failed} 個失敗（截圖在 tools/.flows/）` : ''}`);
browser.kill();
server.close();
process.exit(failed ? 1 : 0);
