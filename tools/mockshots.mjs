// 改版前後對照用的截圖：塞一份假資料（兩個賣場、一個過期、待確認訂單、對應有疑慮、沒地點、快過期…），
// 每一頁在 360／390／768／1440 寬各截一張整頁的。資料全部是假的，不連網路、不登入。
//
//   node tools/mockshots.mjs <網站資料夾> <輸出資料夾> [頁面 #pick #pack …]
//   例：node tools/mockshots.mjs . /tmp/after        （改版前：git worktree add /tmp/before main 後對 /tmp/before 跑一次）
//
// 瀏覽器自動找（同 tools/flows.mjs），找不到就設 BROWSER=<瀏覽器執行檔路徑>。

import { spawn } from 'node:child_process';
import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { writeFileSync, mkdirSync, statSync, readdirSync, rmSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { resolve, extname, join } from 'node:path';

const [ROOT_ARG = '.', OUT_ARG = 'tools/.mockshots', ...PAGES_ARG] = process.argv.slice(2);
const ROOT = resolve(ROOT_ARG);
const OUT = resolve(OUT_ARG);
const PAGES = PAGES_ARG.length ? PAGES_ARG : ['#pick', '#pack', '#orders', '#products', '#stats', '#settings'];
const WIDTHS = [[360, 740], [390, 844], [768, 1024], [1440, 900]];
const MAX_H = 2600; // 整頁截圖最高這麼高（太長的清單截上面就好）
mkdirSync(OUT, { recursive: true });
if (typeof WebSocket === 'undefined') { console.error('Node 20 要加 --experimental-websocket（或換 Node 22 以上）'); process.exit(1); }

// ---------------------------------------------------------------- 伺服器、瀏覽器（同 tools/flows.mjs）

const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.json': 'application/json', '.webmanifest': 'application/manifest+json', '.png': 'image/png', '.svg': 'image/svg+xml' };
const server = createServer(async (req, res) => {
  const path = decodeURIComponent(new URL(req.url, 'http://x').pathname);
  try {
    const body = await readFile(join(ROOT, path.endsWith('/') ? `${path}index.html` : path));
    res.writeHead(200, { 'content-type': TYPES[extname(path)] ?? (path.endsWith('/') ? 'text/html' : 'application/octet-stream') });
    res.end(body);
  } catch { res.writeHead(404); res.end(); }
});
await new Promise((r) => server.listen(0, '127.0.0.1', r));
const BASE = `http://127.0.0.1:${server.address().port}/`;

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
const isFile = (p) => { try { return statSync(p).isFile(); } catch { return false; } };
const BROWSER = process.env.BROWSER ?? candidates().find(isFile);
if (!BROWSER) { console.error('找不到瀏覽器：設 BROWSER=<瀏覽器執行檔路徑>'); process.exit(1); }
const PROFILE = join(tmpdir(), `mockshots-${process.pid}`);
const PORT = 9800 + Math.floor(Math.random() * 500);
const browser = spawn(BROWSER, ['--headless=new', '--no-sandbox', `--remote-debugging-port=${PORT}`, `--user-data-dir=${PROFILE}`, '--no-first-run', 'about:blank'], { stdio: 'ignore' });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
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
});
const send = (method, params = {}) => new Promise((res) => { const id = ++seq; waiting.set(id, res); ws.send(JSON.stringify({ id, method, params })); });
const js = async (expr) => (await send('Runtime.evaluate', { expression: expr, awaitPromise: true, returnByValue: true })).result?.result?.value;

// ---------------------------------------------------------------- 假資料

const tw = (hoursAgo) => new Date(Date.now() - hoursAgo * 3600000 + 8 * 3600000).toISOString().slice(0, 16).replace('T', ' ');
const today = tw(0).slice(0, 10);
const daysAgo = (n) => new Date(Date.now() - n * 86400000 + 8 * 3600000).toISOString().slice(0, 10);
const H = ['撈取時間', '賣場', '訂單編號', '買家帳號', '物流方式', '商品名稱', '規格', '數量', '選項ID', '商品貨號', '最晚出貨日', '狀態', '訂單連結', '買家備註', '付款方式', '買家實付', '下單時間'];
const row = (o) => H.map((h) => o[h] ?? '');
const A = '甲店';
const B = '乙店 Demo Select｜生活選品';
const A_RUN = tw(0.8); // 甲店：最新
const B_RUN = tw(7); // 乙店：排定的那次沒進來（過期）
const OLD = tw(30);
const history = [];
for (let d = 12; d >= 2; d--) { // 以前出過的貨（統計用）：每天一兩筆
  const run = `${daysAgo(d)} 10:00`;
  history.push(row({ 撈取時間: run, 賣場: d % 3 ? A : B, 訂單編號: `H${d}`, 買家帳號: `demo_${d}`, 物流方式: '7-ELEVEN', 商品名稱: 'Fresha 洗碗精 500ml', 規格: '檸檬', 數量: 1 + (d % 2), 選項ID: '1001', 買家實付: String(180 * (1 + (d % 2))) }));
}
const SHEET = [H, ...history,
  row({ 撈取時間: OLD, 賣場: A, 訂單編號: 'G1', 商品名稱: 'Woodo 軟木杯墊', 數量: 1, 商品貨號: 'CORK-1' }), // 之後沒撈到：待確認
  row({ 撈取時間: A_RUN, 賣場: A, 訂單編號: 'A1', 買家帳號: 'demo_buyer_1', 物流方式: '蝦皮店到店', 商品名稱: 'Fresha 洗碗精 500ml', 規格: '檸檬', 數量: 2, 選項ID: '1001', 最晚出貨日: today, 買家備註: '不要放發票', 買家實付: '360' }),
  row({ 撈取時間: A_RUN, 賣場: A, 訂單編號: 'A1', 買家帳號: 'demo_buyer_1', 物流方式: '蝦皮店到店', 商品名稱: 'Fresha 洗碗精 500ml', 規格: '薰衣草', 數量: 1, 選項ID: '1002', 最晚出貨日: today, 買家實付: '360' }),
  row({ 撈取時間: A_RUN, 賣場: A, 訂單編號: 'A2', 買家帳號: 'demo_buyer_2', 物流方式: '7-ELEVEN', 商品名稱: 'Woodo 軟木杯墊', 數量: 4, 商品貨號: 'CORK-1', 狀態: '已處理', 最晚出貨日: daysAgo(-1), 買家實付: '320' }),
  row({ 撈取時間: A_RUN, 賣場: A, 訂單編號: 'A3', 買家帳號: 'demo_buyer_3', 物流方式: '全家', 商品名稱: '英國進口 Zestor 洗碗機清潔劑 250ml', 規格: '原味經典', 數量: 1, 選項ID: '2001', 最晚出貨日: daysAgo(1) }), // 對應有疑慮（標題是 Zestor，對到 Sparko）
  row({ 撈取時間: A_RUN, 賣場: A, 訂單編號: 'A4', 買家帳號: 'demo_buyer_4', 物流方式: '7-ELEVEN', 商品名稱: '手作木湯匙', 規格: '大', 數量: 1, 選項ID: '3001', 最晚出貨日: daysAgo(-2) }), // 還沒對應
  row({ 撈取時間: B_RUN, 賣場: B, 訂單編號: 'B1', 買家帳號: 'demo_buyer_5', 物流方式: '蝦皮店到店', 商品名稱: 'Fresha 洗碗精 500ml（乙店）', 規格: '檸檬', 數量: 1, 選項ID: '1003', 最晚出貨日: today, 買家實付: '180' }),
  row({ 撈取時間: B_RUN, 賣場: B, 訂單編號: 'B2', 買家帳號: 'demo_buyer_6', 物流方式: '全家', 商品名稱: 'Lumo 香氛蠟燭 200g', 規格: '雪松', 數量: 2, 選項ID: '4001', 最晚出貨日: daysAgo(-1), 買家實付: '780' }),
];
const SEED = {
  inbox: [{ id: 1, json: JSON.stringify({ values: SHEET, hash: 'mock', readAt: new Date(Date.now() - 20 * 60000).toISOString() }) }],
  catalog: [
    { id: 1, brand: 'Fresha', name: '洗碗精 500ml', spec: '檸檬', status: '在賣', price_auction: 180, cost: 90, shopee: 'opt:1001\nopt:1003' },
    { id: 2, brand: 'Fresha', name: '洗碗精 500ml', spec: '薰衣草', status: '在賣', price_auction: 180, cost: 90, shopee: 'opt:1002' },
    { id: 3, brand: 'Woodo', name: '軟木杯墊', spec: '', status: '在賣', price_auction: 80, shopee: 'sku:CORK-1' },
    { id: 4, brand: 'Sparko', name: '洗碗機清潔劑 250ml', spec: '原味', status: '在賣', price_auction: 260, cost: 150, shopee: 'opt:2001' },
    { id: 5, brand: 'Zestor', name: '洗碗機清潔劑 250ml', spec: '原味經典', status: '在賣', price_auction: 280, shopee: 'opt:2101' },
    { id: 6, brand: 'Lumo', name: '香氛蠟燭 200g', spec: '雪松', status: '在賣', shopee: 'opt:4001' }, // 沒填價格
    { id: 7, brand: 'Woodo', name: '手作木湯匙', spec: '大', status: '在賣', price_auction: 120, shopee: '' },
  ],
  lots: [
    { id: 11, product_id: 1, location: 'A-1', qty: 12, expiry: '2099-01', condition: '正常', cost: 90, moved_at: '' },
    { id: 12, product_id: 2, location: 'A-1', qty: 2, expiry: daysAgo(-20).slice(0, 7), condition: '正常', cost: 90, moved_at: '' }, // 快到期、快賣完
    { id: 13, product_id: 3, location: '', qty: 6, expiry: '', condition: '正常', cost: 30, moved_at: '' }, // 沒寫地點
    { id: 14, product_id: 4, location: 'B-2', qty: 3, expiry: '2099-01', condition: '正常', cost: 150, moved_at: '' },
    { id: 15, product_id: 6, location: 'C-1', qty: 5, expiry: '', condition: '正常', cost: 200, moved_at: '' },
  ],
  marks: [
    { id: 1, key: 'batch:A1', at: '2000-01-01 00:00:00' }, { id: 2, key: 'batch:A2', at: '2000-01-01 00:00:00' },
    { id: 3, key: 'pick:A1#opt:1001', at: '2000-01-01 00:00:00' },
  ],
  settings: [
    { id: 1, key: 'agent.times', value: tw(3).slice(11) }, { id: 2, key: 'agent.copiedTimes', value: tw(3).slice(11) },
    { id: 3, key: 'batch.current', value: JSON.stringify({ no: `${today} 第 1 批`, started_at: tw(0.5) }) },
    { id: 4, key: 'onboarding.done', value: '1' },
  ],
  photos: [], pending_log: [],
};

// ---------------------------------------------------------------- 截圖

await send('Runtime.enable'); await send('Page.enable');
await send('Emulation.setDeviceMetricsOverride', { width: 1280, height: 900, deviceScaleFactor: 1, mobile: false });
await send('Page.navigate', { url: BASE });
await sleep(1200);
await js(`localStorage.clear(); ${Object.entries(SEED).map(([t, rows]) => `localStorage.setItem('shopdesk.t.${t}.v1', ${JSON.stringify(JSON.stringify(rows))});`).join(' ')}`);
for (const [w, h] of WIDTHS) {
  await send('Emulation.setDeviceMetricsOverride', { width: w, height: h, deviceScaleFactor: 2, mobile: w < 600 });
  await send('Emulation.setTouchEmulationEnabled', { enabled: w < 900, maxTouchPoints: 5 }); // 手機、平板是手指點（pointer: coarse）
  await send('Page.reload'); await sleep(1500);
  for (const hash of PAGES) {
    await js(`location.hash = ${JSON.stringify(hash)}`); await sleep(600);
    await js('window.scrollTo(0, 0)');
    const full = Math.min(MAX_H, await js('document.documentElement.scrollHeight'));
    const r = await send('Page.captureScreenshot', { format: 'png', captureBeyondViewport: true, clip: { x: 0, y: 0, width: w, height: full, scale: 1 } });
    writeFileSync(join(OUT, `${w}-${hash.slice(1) || 'home'}.png`), Buffer.from(r.result.data, 'base64'));
    const wide = await js('document.documentElement.scrollWidth > innerWidth + 1');
    if (wide) errors.push(`${w} ${hash}：左右會捲`);
  }
}
console.log(`截圖在 ${OUT}${errors.length ? `\n問題：\n${errors.join('\n')}` : '（沒有錯誤）'}`);
browser.kill();
server.close();
await sleep(500); try { rmSync(PROFILE, { recursive: true, force: true, maxRetries: 5 }); } catch { /* 瀏覽器還在寫：留著，系統暫存會清 */ }
process.exit(0);
