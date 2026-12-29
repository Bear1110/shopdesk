// 改用 reze-helper 共用的資料層（db.js、cloud/*）之後，舊版 shopdesk 留下的東西照樣能用：
//   1. 這台電腦的 localStorage（一表一個鍵、待同步、舊的兩大包、sheetId）
//   2. 舊版建的 Google 試算表（分頁名稱＝表名、sheetId、欄位順序、使用者加的欄位、停用的分頁、訂單紀錄等紀錄分頁、標記）
//   3. 舊版匯出的備份檔
// 用真的 shopdesk 模組（config.js、archive-sync.js…）＋假的 Google API（test/helpers/fake-google.mjs）。資料全部是假的。
import test from 'node:test';
import assert from 'node:assert/strict';
import { fakeGoogle } from './helpers/fake-google.mjs';
import { memoryStorage, installStorage } from './helpers/fake-site.mjs';

const ls = memoryStorage();
installStorage(ls);
const gis = { accounts: { oauth2: { initTokenClient: () => ({ requestAccessToken() {} }), hasGrantedAllScopes: () => true } } };
globalThis.window.google = gis;
globalThis.google = gis;

const config = await import('../js/config.js');
const db = await import('../js/db.js');
const sheets = await import('../js/cloud/sheets.js');
const sync = await import('../js/cloud/sync.js');
const { initArchiveSync, TAIL_ROWS } = await import('../js/archive-sync.js');
const inbox = await import('../js/inbox.js');
const logs = await import('../js/logs.js');
const { HEADER_ROW } = await import('../js/sheet.js');
const { packMark } = await import('../js/keys.js');
sheets.RETRY_DELAYS.fill(0);
initArchiveSync();

const { ARCHIVE_TAB, PACK_LOG_TAB, PICK_LOG_TAB, STOCK_LOG_TAB, TABLES } = config;
const TOKEN = JSON.stringify({ token: 'tok', expiresAt: Date.now() + 3600_000 });
const EMAIL = 'tester@example.com';
const cols = (t) => Object.keys(TABLES[t].columns);

/** 這台電腦：清空 localStorage，放 init，重新登入、重新載入 */
async function device(init = {}) {
  sync.signOut(); // 忘掉上一個測試打開的表
  ls.map.clear();
  for (const [k, v] of Object.entries({ 'shopdesk.token': TOKEN, 'shopdesk.email': EMAIL, ...init })) ls.map.set(k, v);
  await sync.auth.initAuth();
  db.load();
}
test.after(() => { sync.auth.invalidateToken(); sync.signOut(); delete globalThis.fetch; });

// ---------------------------------------------------------------- 舊版的資料（假的）

const archiveRow = (o) => HEADER_ROW.map((h) => o[h] ?? '');
const ORDERS = [
  archiveRow({ 撈取時間: '2027-01-04 09:00', 訂單編號: 'A1', 最晚出貨日: '2027-01-06', 買家帳號: 'buyer_a', 商品名稱: '洗碗精', 規格: '檸檬', 數量: 2, 選項ID: 111, 賣場: '拍賣' }),
  archiveRow({ 撈取時間: '2027-01-04 09:00', 訂單編號: 'A2', 最晚出貨日: '2027-01-06', 買家帳號: 'buyer_b', 商品名稱: '海綿', 規格: '', 數量: 1, 選項ID: 222, 賣場: '拍賣' }),
];

const OLD = {
  settings: [{ id: 1, key: 'agent.times', value: '09:00' }, { id: 2, key: 'list.location', value: 'A 倉\nB 倉' }],
  marks: [{ id: 3, key: packMark('A1'), at: '2027-01-04 02:00:00' }, { id: 4, key: 'pick:A2#opt:222', at: '2027-01-04 02:10:00' }],
  catalog: [
    { id: 10, brand: '品牌甲', name: '洗碗精', spec: '檸檬', barcode: '', status: '在賣', tags: '', price_auction: 99, price_mall: 109, cost: 50, shopee: 'opt:111', image: '', note: '', created_at: '2026-12-01 00:00:00', monthly_out: 3 },
    { id: 11, brand: '', name: '海綿', spec: '', barcode: '', status: '暫停', tags: '廚房', price_auction: 0, price_mall: 0, cost: 0, shopee: '', image: '', note: '', created_at: '2026-12-02 00:00:00', monthly_out: 0 },
  ],
  lots: [{ id: 20, product_id: 10, location: 'A 倉', qty: 5, expiry: '2027-06-30', received: '2026-12-01', cost: 50, condition: '正常', note: '', moved_at: '', created_at: '2026-12-01 00:00:00' }],
  photos: [{ id: 30, product_id: 10, data: 'data:image/jpeg;base64,AAAA', created_at: '2026-12-01 00:00:00' }],
  prices: [{ id: 40, product_id: 10, field: 'price_auction', old: 89, new: 99, at: '2026-12-10 10:00', who: EMAIL, note: '' }],
  shopee_items: [{ vid: '111', item: '9001', name: '洗碗精', spec: '檸檬', sku: '', price: 99, stock: 7, shop: '拍賣', at: '2026-12-20' }],
  price_requests: [{ id: 50, no: '1218-143205', note: '', status: 'open', by: EMAIL, at: '2026-12-18 14:32', done_by: '', done_at: '' }],
  price_request_items: [{ id: 60, request_id: 50, product_id: 10, field: 'price_auction', old: 99, target: 95, result: '', reason: '' }],
  pending_log: [],
};

/** 舊版建的試算表：分頁名稱是表名、第一列照 SCHEMA 的欄位順序；加上使用者自己動過的地方 */
function oldSpreadsheet(g) {
  const tab = (t, rows = OLD[t], header = cols(t)) => ({ sheetId: TABLES[t].sheetId, title: t, rows: [header, ...rows.map((r) => header.map((h) => r[h] ?? ''))] });
  const catalog = tab('catalog', OLD.catalog, [...cols('catalog'), '我的備註']); // 使用者在右邊加了自己的欄位
  catalog.rows[1].push('進貨找小林');
  const lotsHeader = [...cols('lots')].reverse(); // 使用者調過欄位順序
  return g.addFile({
    name: '賣場小星星 資料',
    appProperties: { shopdesk: '1' },
    sheets: [
      { sheetId: ARCHIVE_TAB.sheetId, title: '訂單紀錄', rows: [HEADER_ROW, ...ORDERS] },
      { sheetId: PACK_LOG_TAB.sheetId, title: '包貨紀錄', rows: [PACK_LOG_TAB.header, ['Z9', '2026-12-30 10:00', '2027-01-01 08:00']] },
      { sheetId: PICK_LOG_TAB.sheetId, title: '揀貨紀錄', rows: [PICK_LOG_TAB.header] },
      { sheetId: STOCK_LOG_TAB.sheetId, title: '庫存異動', rows: [STOCK_LOG_TAB.header] },
      { sheetId: 900, title: '蝦皮待出貨', rows: [['訂單編號', '商品名稱'], ['OLD-1', '舊的東西']] }, // 停用的分頁：不讀、不動
      { sheetId: 905, title: '盤點歷史', rows: [['品牌', '名稱'], ['品牌甲', '洗碗精', 3, 4]] },
      { sheetId: 3, title: 'products', rows: [['id', 'name'], [1, '第一版的商品']] },
      tab('settings'), tab('marks'), tab('lots', OLD.lots, lotsHeader), tab('pending_log'), catalog, tab('photos'), tab('prices'),
      tab('shopee_items'), tab('price_requests'), tab('price_request_items'),
    ],
  });
}

/** 舊版存在這台電腦的樣子：一表一個鍵（跟試算表一樣，上次同步的結果） */
const oldStorage = (id, extra = {}) => ({
  'shopdesk.sheetId': id,
  ...Object.fromEntries(Object.entries(OLD).map(([t, rows]) => [`shopdesk.t.${t}.v1`, JSON.stringify(rows)])),
  ...extra,
});

const ids = (rows) => rows.map((r) => r.id ?? r.key ?? r.vid);

// ---------------------------------------------------------------- 1. localStorage

test('舊版的 localStorage（一表一個鍵、待同步、sheetId）：載入後資料一樣，待同步的修改還在', async () => {
  const pending = { catalog: { up: ['11'], del: [] }, marks: { up: [], del: ['pick:A9#opt:9'] } };
  await device(oldStorage('SHEET-OLD', { 'shopdesk.pending.v1': JSON.stringify(pending) }));
  for (const t of Object.keys(OLD)) assert.deepEqual(db.all(t), OLD[t].map((r) => db.normalizeRow(t, r)), t);
  assert.equal(db.pendingCount(), 2);
  assert.deepEqual(sync.sheetState(), { row: 'using', ownerId: 'SHEET-OLD' }); // 還認得這台的資料是哪一份
  assert.equal(db.getSetting('list.location'), 'A 倉\nB 倉');
});

test('更舊的兩大包（shopdesk.db.v1／cache.v1）：拆成一表一個鍵，舊的鍵寫成功才刪', async () => {
  const blob = { catalog: OLD.catalog, lots: OLD.lots };
  await device({ 'shopdesk.db.v1': JSON.stringify(blob), 'shopdesk.cache.v1': JSON.stringify({ inbox: [{ id: 1, json: '{"values":[]}' }] }) });
  assert.deepEqual(ids(db.all('catalog')), [10, 11]);
  assert.deepEqual(ids(db.all('lots')), [20]);
  assert.equal(db.count('inbox'), 1);
  assert.ok(!ls.map.has('shopdesk.db.v1') && !ls.map.has('shopdesk.cache.v1'));
  assert.ok(ls.map.has('shopdesk.t.catalog.v1'));
});

test('訂單清單（inbox，上百萬字）存得進去：一格最多 MAX_CELL 字只管會同步的文字欄', async () => {
  await device();
  const big = Array.from({ length: 4000 }, (_, i) => archiveRow({ 訂單編號: `B${i}`, 商品名稱: '很長的商品名稱'.repeat(10) }));
  assert.ok(JSON.stringify(big).length > db.MAX_CELL * 10);
  assert.equal(db.SCHEMA.inbox.columns.json, 'text'); // 是 text 欄：靠「不同步的表不擋長度」，不是靠型別閃掉
  inbox.paste([HEADER_ROW, ...big], '拍賣');
  assert.equal(inbox.current().pending, 4000);
  assert.ok(db.all('inbox').some((r) => r.json.length > db.MAX_CELL));
});

// ---------------------------------------------------------------- 2. 舊版建的試算表

test('舊版建的試算表：同步後每一列都在、不重複；停用的分頁不動；使用者的欄位留著；紀錄分頁照舊接', async () => {
  const g = fakeGoogle({ email: EMAIL });
  globalThis.fetch = g.fetch;
  const id = oldSpreadsheet(g);
  const before = (sid) => g.tab(id, sid).map((r) => [...r]);
  const retired = Object.fromEntries([900, 905, 3].map((sid) => [sid, before(sid)]));
  await device(oldStorage(id, { 'shopdesk.pending.v1': JSON.stringify({ catalog: { up: ['11'], del: [] } }) }));
  db.update('catalog', 11, { status: '在賣' }); // 這台改了一筆
  logs.queue(STOCK_LOG_TAB, [['2027-01-04 10:00', '海綿', '', '', 'A 倉', '', '正常', 1, 1, '盤點調整', '', EMAIL]]);
  inbox.paste([HEADER_ROW, archiveRow({ 訂單編號: 'P1', 商品名稱: '貼上的', 數量: 1 })], '拍賣');

  await sync.syncNow();
  assert.equal(sync.state.status, 'synced', sync.state.error);
  assert.equal(sync.currentSheet().id, id);
  assert.equal(g.files.size, 1); // 沒有另外建一份

  // 資料表：每一列都在、沒有重複，改的那筆寫上去了
  const remote = await sync.withSheet((s, token) => s.readAll(token));
  for (const t of Object.keys(OLD).filter((x) => x !== 'pending_log')) {
    assert.deepEqual(ids(remote[t]).sort(), ids(OLD[t]).sort(), t);
    assert.deepEqual(ids(db.all(t)).sort(), ids(OLD[t]).sort(), t);
  }
  assert.equal(remote.catalog.find((r) => r.id === 11).status, '在賣');
  assert.equal(remote.lots[0].qty, 5); // 調過順序的欄位照標題對
  assert.deepEqual(g.tab(id, TABLES.lots.sheetId)[0], [...cols('lots')].reverse()); // 欄位順序照使用者的
  const cat = g.tab(id, TABLES.catalog.sheetId);
  assert.equal(cat[0].at(-1), '我的備註');
  assert.equal(cat.find((r) => r[0] === 10).at(-1), '進貨找小林'); // 使用者的欄位整頁重寫時留著
  assert.equal(remote.pending_log.length, 0); // 排隊的紀錄送出去了

  // 分頁：停用的原封不動、名稱照舊；多了放版本號的隱藏分頁
  for (const [sid, rows] of Object.entries(retired)) assert.deepEqual(g.tab(id, Number(sid)), rows);
  assert.equal(g.titles(id)[TABLES.catalog.sheetId], 'catalog');
  assert.equal(g.titles(id)[91], '_sync');
  assert.ok(g.files.get(id).sheets.get(91).hidden);

  // 紀錄分頁：貼上的清單接在訂單紀錄最下面、庫存異動接一列，舊的列不動
  const archive = g.tab(id, ARCHIVE_TAB.sheetId);
  const trim = (r) => { const x = [...r]; while (x.at(-1) === '') x.pop(); return x; }; // 假的 API 跟真的一樣：讀的時候拿掉結尾的空白格
  assert.deepEqual(archive.slice(0, 3), [HEADER_ROW, ...ORDERS.map(trim)]);
  assert.equal(archive.length, 4);
  assert.equal(archive[3][HEADER_ROW.indexOf('訂單編號')], 'P1');
  assert.equal(g.tab(id, STOCK_LOG_TAB.sheetId).length, 2);
  assert.equal(g.tab(id, PACK_LOG_TAB.sheetId).length, 2); // A1 還在清單上：不寫包貨紀錄
  assert.equal(inbox.current().pending, 0);
  assert.ok(inbox.current().values.some((r) => r[HEADER_ROW.indexOf('訂單編號')] === 'A2')); // 讀的是訂單紀錄最後一段

  // 再同步一次：什麼都不變（不會越同步越多列）
  const snapshot = [...g.files.get(id).sheets].map(([sid, s]) => [sid, JSON.stringify(s.rows)]);
  await sync.syncNow();
  assert.deepEqual([...g.files.get(id).sheets].filter(([sid]) => sid !== 91).map(([sid, s]) => [sid, JSON.stringify(s.rows)]), snapshot.filter(([sid]) => sid !== 91));
  assert.ok(TAIL_ROWS > 0);
});

test('第二台裝置（新版、這台沒資料）選同一份舊表：全部讀下來，不會把試算表清掉', async () => {
  const g = fakeGoogle({ email: EMAIL });
  globalThis.fetch = g.fetch;
  const id = oldSpreadsheet(g);
  await device(); // 帳號裡只有一份：自動用它
  await sync.syncNow();
  assert.equal(sync.state.status, 'synced', sync.state.error);
  assert.equal(sync.currentSheet().id, id);
  for (const t of Object.keys(OLD)) assert.deepEqual(ids(db.all(t)).sort(), ids(OLD[t]).sort(), t);
  assert.equal(g.tab(id, TABLES.catalog.sheetId).length, OLD.catalog.length + 1);
});

// ---------------------------------------------------------------- 3. 備份檔

test('舊版匯出的備份檔：匯入後資料一樣、全部變成待同步；舊備份裡的 pending_log 不會再送一次', async () => {
  await device();
  logs.queue(PICK_LOG_TAB, [['1', '09:00', '10:00', 1, 1, 1, '', '', 'A1']]); // 這台還沒送出的紀錄：匯入不清
  const { pending_log: _skip, ...tables } = OLD;
  const backup = { format: 'shopdesk-backup', version: 1, exported_at: '2026-12-31 00:00:00', tables: { ...tables, pending_log: [{ id: 99, tab: 904, rows: '[["舊的"]]' }] } };
  db.replaceAll(JSON.parse(JSON.stringify(backup)));
  for (const t of Object.keys(tables)) assert.deepEqual(db.all(t), OLD[t].map((r) => db.normalizeRow(t, r)), t);
  assert.deepEqual(db.all('pending_log').map((r) => r.tab), [PICK_LOG_TAB.sheetId]);
  assert.ok(db.pendingCount() >= Object.values(tables).flat().length);
  // 新版匯出的格式跟舊版一樣（舊版網站也讀得懂）
  const out = db.exportAll();
  assert.equal(out.format, 'shopdesk-backup');
  assert.equal(out.version, 1);
  assert.deepEqual(Object.keys(out.tables).sort(), Object.keys(tables).sort());
  assert.throws(() => db.replaceAll({ format: 'other-backup', tables: {} }), /不是這個系統的備份檔/);
});
