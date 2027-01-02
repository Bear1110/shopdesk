// js/inventory.js（商品、庫存批的規則）和 js/stock.js（改庫存都記原因）。資料全部是假的。
import test from 'node:test';
import assert from 'node:assert/strict';
import * as db from '../js/db.js';
import * as stock from '../js/stock.js';
import * as logs from '../js/logs.js';
import { priceChanges, needsPrice, sellPrice, expiryDate, expiryStatus, stockByProduct, stockOf, productRows, filterGroups, matchesFilters, shopeeIndex, parseList, daysLeft, stockValue, families, familyLabel, priceRange } from '../js/inventory.js';
import { STOCK_LOG_TAB } from '../js/config.js';

const T = '2026-12-15';

test('到期日：只寫月份當月底；認得好幾種寫法；過期／快到期', () => {
  assert.equal(expiryDate('2027-02'), '2027-02-28');
  assert.equal(expiryDate('2028/2'), '2028-02-29');
  assert.equal(expiryDate('2027年3月5日'), '2027-03-05');
  assert.equal(expiryDate('不知道'), '');
  assert.equal(expiryStatus('2026-11', T), 'expired');
  assert.equal(expiryStatus('2027-02', T), 'soon');
  assert.equal(expiryStatus('2028-01', T), '');
  assert.deepEqual(parseList('正常\n瑕疵, 正常、待查'), ['正常', '瑕疵', '待查']);
});

const P = [
  { id: 1, brand: 'Fairy', name: '洗碗精', spec: '檸檬 320ml', status: '在賣', tags: '洗碗,英國', shopee: 'opt:9' },
  { id: 2, brand: 'Finish', name: '洗碗粉', spec: '', status: '不賣了', tags: '', shopee: '' },
];
const LOTS = [
  { id: 11, product_id: 1, location: '家裡', qty: 5, expiry: '2028-01', condition: '正常', cost: 50, moved_at: '2026-12-01 01:00:00' },
  { id: 12, product_id: 1, location: 'A倉', qty: 20, expiry: '2027-01', condition: '正常', cost: 40, moved_at: '2026-11-01 01:00:00' },
  { id: 13, product_id: 1, location: '家裡', qty: 2, expiry: '2026-10', condition: '過期', cost: 40, moved_at: '' },
];

test('庫存摘要：各批相加、先到期的排前面、最近到期日、成本', () => {
  const s = stockOf(stockByProduct(LOTS, T), 1);
  assert.equal(s.qty, 27);
  assert.equal(stockValue({}, s).value, 5 * 50 + 22 * 40);
  assert.deepEqual(s.lots.map((l) => l.id), [13, 12, 11]);
  assert.equal(s.expiry, '2026-10-31');
  assert.equal(s.expiryStatus, 'expired');
  assert.deepEqual([...s.locations].sort(), ['A倉', '家裡']);
  assert.equal(stockOf(stockByProduct(LOTS, T), 2).qty, 0);
});

test('篩選：各組同時成立；數量是「這組改選這個」會剩幾個；搜尋也看地點', () => {
  const rows = productRows(P, stockByProduct(LOTS, T), T);
  const g = Object.fromEntries(filterGroups(rows, { status: '在賣' }).map((x) => [x.key, x.options.map((o) => `${o.value}:${o.count}`)]));
  assert.deepEqual(g.status.sort(), ['不賣了:1', '在賣:1']); // 狀態組自己不受「在賣」限制
  assert.deepEqual(g.brand, ['Fairy:1']);
  assert.ok(g.alert.includes('有過期的:1'));
  assert.ok(g.condition.includes('過期:1'));
  assert.ok(matchesFilters(rows[0], { tag: '英國', location: 'A倉' }));
  assert.ok(!matchesFilters(rows[0], { brand: 'Finish' }));
  assert.ok(matchesFilters(rows[0], {}, 'fairy a倉'));
  assert.ok(!matchesFilters(rows[1], {}, 'fairy'));
  assert.deepEqual(filterGroups(rows, {}, 'fairy').find((x) => x.key === 'status').options.map((o) => o.value), ['在賣']); // 搜尋也影響數量
  assert.ok(filterGroups(rows, { brand: '不存在' }).find((x) => x.key === 'brand').options.some((o) => o.value === '不存在' && o.count === 0)); // 選中的還在
});

test('揀貨單的儲位：蝦皮商品鍵 → 正常狀況的地點', () => {
  const idx = shopeeIndex(P, stockByProduct(LOTS, T));
  assert.equal(idx['opt:9'].location, 'A倉、家裡');
});

test('改庫存都記原因：進貨、盤點調整、移地點、修改、變 0 的批刪掉', () => {
  db._reset({ catalog: [P[0]] });
  const p = db.get('catalog', 1);
  const lot = stock.addLot(p, { location: '家裡', qty: 10, expiry: '2027-05', condition: '正常', cost: 40 });
  assert.throws(() => stock.addLot(p, { qty: 0 }), /大於 0/);
  stock.setQty(p, db.get('lots', lot.id), 8, { reason: '盤點調整', note: '少 2' });
  assert.throws(() => stock.setQty(p, db.get('lots', lot.id), 7, { reason: '' }), /原因/);
  stock.moveQty(p, db.get('lots', lot.id), 3, 'A倉');
  stock.editLot(p, db.get('lots', lot.id), { condition: '瑕疵' });
  const lots = db.all('lots');
  assert.deepEqual(lots.map((l) => [l.location, l.qty, l.condition]).sort(), [['A倉', 3, '正常'], ['家裡', 5, '瑕疵']]);
  stock.setQty(p, lots.find((l) => l.location === '家裡'), 0, { reason: '報廢' });
  assert.equal(db.count('lots'), 1);
  const rows = db.all('pending_log').flatMap((r) => (r.tab === STOCK_LOG_TAB.sheetId ? JSON.parse(r.rows) : []));
  assert.deepEqual(rows.map((r) => [r[7], r[8], r[9]]), [[10, 10, '進貨'], [-2, 8, '盤點調整'], [-3, 5, '移地點'], [3, 3, '移地點'], [0, 5, '修改'], [-5, 0, '報廢']]);
  assert.match(rows[4][10], /狀況：正常 → 瑕疵/);
});

test('排隊的紀錄：同步時寫上去，失敗的留著', async () => {
  db._reset({});
  logs.queue(STOCK_LOG_TAB, [['a']]);
  logs.queue(STOCK_LOG_TAB, []);
  await assert.rejects(logs.flush(async () => { throw new Error('x'); }));
  assert.equal(db.count('pending_log'), 1);
  assert.equal(await logs.flush(async () => {}), true);
  assert.equal(db.count('pending_log'), 0);
});

test('快賣完：庫存 ÷ 每月賣幾件', () => {
  assert.equal(daysLeft({ monthly_out: 30 }, { qty: 15 }), 15);
  assert.equal(daysLeft({ monthly_out: 0 }, { qty: 15 }), null);
  const st = stockByProduct([{ id: 1, product_id: 9, qty: 10, location: 'A', condition: '正常', moved_at: '2026-12-10 00:00:00' }], T);
  assert.ok(matchesFilters(productRows([{ id: 9, monthly_out: 60, shopee: 'x' }], st, T)[0], { alert: '快賣完' }));
  assert.ok(matchesFilters(productRows([{ id: 9, shopee: 'x' }], st, T, new Map([[9, 60]]))[0], { alert: '快賣完' })); // 最近 30 天賣 60 件：一樣快賣完
  assert.ok(!matchesFilters(productRows([{ id: 9, monthly_out: 60, shopee: 'x' }], st, T, new Map([[9, 1]]))[0], { alert: '快賣完' })); // 訂單算的優先
});

test('排隊的紀錄很多時切成好幾筆，一筆一格放得下（試算表一格 5 萬字）', async () => {
  db._reset({});
  const rows = Array.from({ length: 600 }, (_, i) => ['品牌', `商品 ${i}`, ...Array(66).fill(123)]);
  logs.queue(STOCK_LOG_TAB, rows);
  const chunks = db.all('pending_log');
  assert.ok(chunks.length > 1);
  assert.ok(chunks.every((c) => c.rows.length < 49000));
  const sent = [];
  await logs.flush(async (tab, r) => { sent.push(...r); });
  assert.equal(sent.length, 600);
  assert.equal(sent[599][1], '商品 599');
});

test('庫存分段篩選照大小排；先到期排序不算已經過期的；蝦皮選項ID 欄位跟其他鍵分開存', async () => {
  const { qtyBucket, SORTS, optionIds, withOptionIds } = await import('../js/inventory.js');
  assert.deepEqual([0, 5, 10, 120, 500].map(qtyBucket), ['沒庫存', '1–9', '10–49', '50–199', '200 以上']);
  const st = stockByProduct(LOTS, T);
  const g = filterGroups(productRows(P, st, T), {}).find((x) => x.key === 'qty');
  assert.deepEqual(g.options.map((o) => o.value), ['沒庫存', '10–49']); // 照大小、不照數量
  assert.equal(stockOf(st, 1).nextExpiry, '2027-01-31'); // 2026-10 那批過期了，不算
  const rows = [{ p: P[0], s: stockOf(st, 1) }, { p: { id: 3 }, s: { nextExpiry: '2026-12-31' } }];
  assert.deepEqual(rows.sort(SORTS.expiry.cmp).map((r) => r.p.id), [3, 1]);
  const p = { shopee: 'opt:9,sku:CS-1,杯子｜白' };
  assert.deepEqual(optionIds(p), ['9']);
  assert.equal(withOptionIds(p, '9, 206911746946、 abc'), 'sku:CS-1\n杯子｜白\nopt:9\nopt:206911746946');
});

test('刪掉商品：批、照片一起刪，有庫存的記一列', () => {
  db._reset({ catalog: [P[0]], photos: [{ id: 1, product_id: 1, data: 'data:image/jpeg;base64,AA' }] });
  const p = db.get('catalog', 1);
  stock.addLot(p, { location: 'A', qty: 3 });
  stock.removeProduct(p);
  assert.deepEqual([db.count('catalog'), db.count('lots'), db.count('photos')], [0, 0, 0]);
});

test('壓的錢：這批進價 → 商品預設成本 → 售價估', async () => {
  const { stockValue } = await import('../js/inventory.js');
  const s = { lots: [{ qty: 2, cost: 40 }, { qty: 3, cost: 0 }, { qty: 1, cost: 0 }] };
  assert.deepEqual(stockValue({ cost: 30, price_auction: 99 }, s), { value: 80 + 90 + 30, estimated: 0 });
  assert.deepEqual(stockValue({ price_auction: 99 }, s), { value: 80 + 4 * 99, estimated: 4 * 99 });
  assert.deepEqual(stockValue({ price_mall: 120 }, { lots: [{ qty: 1, cost: 0 }] }), { value: 120, estimated: 120 });
  assert.deepEqual(stockValue({}, { lots: [{ qty: 5, cost: 0 }] }), { value: 0, estimated: 0 });
});

test('照片：一個商品最多 10 張、全部有總量上限', async () => {
  const photos = await import('../js/photos.js');
  db._reset({});
  const big = 'x'.repeat(30000);
  for (let i = 0; i < 10; i++) photos.add(1, big);
  assert.throws(() => photos.add(1, big), /最多 10 張/);
  for (let i = 0; i < 40; i++) photos.add(100 + i, big);
  assert.throws(() => photos.add(999, big), /空間滿了/);
  assert.ok(photos.usage().used <= photos.MAX_TOTAL_CHARS);
});

test('排序比先算好的值：名稱（有庫存的先）、壓的錢多（沒成本用售價）', async () => {
  const { SORTS } = await import('../js/inventory.js');
  const rows = productRows([{ id: 1, name: 'b', price_auction: 10 }, { id: 2, name: 'a', cost: 1 }], stockByProduct([{ id: 1, product_id: 1, qty: 5 }, { id: 2, product_id: 2, qty: 5 }], T), T);
  assert.deepEqual([...rows].sort(SORTS.name.cmp).map((r) => r.p.id), [2, 1]);
  assert.deepEqual([...rows].sort(SORTS.value.cmp).map((r) => r.p.id), [1, 2]);
  // 照名稱：有庫存的先列（0 件的 a0 排在有貨的 b 後面）
  const mixed = productRows([{ id: 1, name: 'b' }, { id: 2, name: 'a' }, { id: 3, name: 'a0' }], stockByProduct([{ id: 1, product_id: 1, qty: 5 }, { id: 2, product_id: 2, qty: 1 }], T), T);
  assert.deepEqual([...mixed].sort(SORTS.name.cmp).map((r) => r.p.id), [2, 1, 3]);
});

test('資料層自己補預設、檢查規則：沒填狀況用清單第一個；蝦皮商品不能對到兩個商品；照片刪了可以復原', async () => {
  const catalog = await import('../js/catalog.js');
  const photos = await import('../js/photos.js');
  db._reset({});
  const a = catalog.saveProduct(null, { name: 'A', shopee: 'opt:1' });
  const b = catalog.saveProduct(null, { name: 'B' });
  assert.throws(() => catalog.linkShopee(b.id, ['opt:1']), /只能對到一個商品/);
  assert.throws(() => catalog.saveProduct(b.id, { shopee: 'opt:2,opt:1' }), /只能對到一個商品/);
  catalog.saveProduct(a.id, { shopee: 'opt:1,opt:3' }); // 自己的不算重複
  catalog.unlinkShopee(a.id, ['opt:1']);
  catalog.linkShopee(b.id, ['opt:1']);
  assert.equal(db.get('catalog', b.id).shopee, 'opt:1');
  const lot = stock.addLot(a, { qty: 2 });
  assert.equal(lot.condition, '正常');
  stock.editLot(a, lot, { condition: '' });
  assert.equal(db.get('lots', lot.id).condition, '正常'); // 不能清成空白
  assert.equal(catalog.importPlan([{ product: { name: 'C' }, lots: [{ qty: 3 }] }]).lots, 1);
  assert.ok(db.all('lots').every((l) => l.condition === '正常'));
  const ph = photos.add(a.id, 'data:x');
  photos.restore(photos.remove(ph.id));
  assert.equal(db.count('photos'), 1);
});

test('舊資料蝦皮鍵已經重複：還是能改別的欄位（只檢查新加的鍵）；AI 匯入沒給狀態用清單第一個', async () => {
  const catalog = await import('../js/catalog.js');
  db._reset({ catalog: [{ id: 1, name: 'A', shopee: 'sku:X' }, { id: 2, name: 'B', shopee: 'sku:X' }], settings: [{ id: 1, key: 'list.status', value: '待上架\n在賣' }] });
  catalog.saveProduct(1, { name: 'A2', shopee: 'sku:X' });
  assert.equal(db.get('catalog', 1).name, 'A2');
  assert.throws(() => catalog.saveProduct(1, { shopee: 'sku:X,opt:9' }) && catalog.saveProduct(2, { shopee: 'sku:X,opt:9' }), /只能對到一個商品/);
  catalog.importPlan([{ product: { name: 'C' }, lots: [] }]);
  assert.equal(db.all('catalog').find((p) => p.name === 'C').status, '待上架');
});

test('蝦皮商品記好幾個身分：選項ID 對到的，名稱｜規格也學起來；貼上的清單（沒有選項ID）照樣對得到', async () => {
  const catalog = await import('../js/catalog.js');
  const { itemKeys } = await import('../js/keys.js');
  const { pickList } = await import('../js/orders.js');
  db._reset({ catalog: [{ id: 1, name: 'Fairy', shopee: 'opt:111' }] });
  const agent = { option_id: '111', product: 'Fairy洗碗精', variant: '檸檬', qty: 1, order_no: 'A' };
  assert.deepEqual(itemKeys(agent), ['opt:111', 'Fairy洗碗精｜檸檬']);
  assert.equal(catalog.learnKeys([agent]), true);
  assert.equal(db.get('catalog', 1).shopee, 'opt:111\nFairy洗碗精｜檸檬');
  assert.equal(catalog.learnKeys([agent]), false); // 學過了
  const pasted = { product: 'Fairy洗碗精', variant: '檸檬', qty: 2, order_no: 'B' };
  const idx = shopeeIndex(db.all('catalog'), stockByProduct([], T));
  assert.equal(pickList([agent, pasted], { products: idx }).length, 1); // 同一個商品合成一列
  catalog.linkShopee(1, ['opt:222', 'X｜白']);
  catalog.unlinkShopee(1, ['opt:222', 'X｜白']);
  assert.equal(db.get('catalog', 1).shopee, 'opt:111\nFairy洗碗精｜檸檬');
});

test('包好了自動扣庫存：正常、沒過期、先到期的先扣；不夠回報；取消包好原樣加回去（扣光的批重建）；出貨後不再記', async () => {
  const packing = await import('../js/packing.js');
  const { packMark } = await import('../js/keys.js');
  db._reset({
    catalog: [{ id: 1, name: '杯子', shopee: 'opt:1' }],
    lots: [
      { id: 10, product_id: 1, location: 'A', qty: 2, expiry: '2027-01', condition: '正常' },
      { id: 11, product_id: 1, location: 'B', qty: 5, expiry: '2028-01', condition: '正常' },
      { id: 12, product_id: 1, location: 'C', qty: 9, expiry: '2026-01', condition: '正常' }, // 過期了：不扣
      { id: 13, product_id: 1, location: 'D', qty: 9, expiry: '', condition: '瑕疵' }, // 不是正常：不扣
    ],
  });
  const lines = [
    { order_no: 'O1', option_id: '1', product: '杯子', variant: '', qty: 3 },
    { order_no: 'O1', option_id: '9', product: '沒對應', variant: '', qty: 1 },
  ];
  const products = shopeeIndex(db.all('catalog'), stockByProduct(db.all('lots'), db.today()), { today: db.today() });
  const r = packing.pack('O1', { lines, products, marks: new Set() });
  assert.deepEqual([r.shipped[0].n, r.shipped[0].places, r.short, r.unmapped], [3, ['A', 'B'], [], 1]);
  assert.ok(!db.get('lots', 10)); // A 扣光刪掉
  assert.equal(db.get('lots', 11).qty, 4);
  assert.ok(db.all('marks').some((m) => m.key === packMark('O1')));
  assert.equal(packing.unpack('O1'), 3);
  assert.deepEqual(db.all('lots').filter((l) => l.location === 'A' || l.location === 'B').map((l) => [l.location, l.qty, l.expiry]).sort(), [['A', 2, '2027-01'], ['B', 5, '2028-01']]);
  assert.ok(!db.all('marks').some((m) => m.key === packMark('O1')));
  assert.equal(db.getSetting('shipped.O1'), '');
  const big = packing.pack('O2', { lines: [{ order_no: 'O2', option_id: '1', product: '杯子', variant: '', qty: 20 }], products, marks: new Set() });
  assert.deepEqual(big.short.map((s) => s.n), [13]); // 只有 7 件可以扣
  packing.forget('O2');
  assert.equal(packing.unpack('O2'), 0); // 出貨後清掉了：取消不會加回去
  const log = db.all('pending_log').flatMap((x) => JSON.parse(x.rows)).map((row) => row[9]);
  assert.ok(log.includes('出貨') && log.includes('取消出貨'));
});

test('蝦皮商品鍵一行一個：名稱｜規格裡的逗號、頓號不會被切開；以前逗號分隔的也讀得懂', async () => {
  const { shopeeOf, joinKeys } = await import('../js/inventory.js');
  const keys = ['opt:1', '亞麻餐墊｜米色,45x30', '杯子、碗｜白，大'];
  assert.deepEqual(shopeeOf({ shopee: joinKeys(keys) }), keys);
  assert.deepEqual(shopeeOf({ shopee: 'opt:1,sku:A,亞麻餐墊｜米色,45x30' }), ['opt:1', 'sku:A', '亞麻餐墊｜米色,45x30']); // 舊的
});

test('價格紀錄：有變的才記（空白當沒有）；新商品記一開始的價格；刪商品一起刪', async () => {
  assert.deepEqual(priceChanges({ price_auction: 300, price_mall: '' }, { price_auction: '350', price_mall: null, cost: 0 }),
    [{ field: 'price_auction', old: 300, new: 350 }]); // cost 0、price_mall 空白→null：都是沒填
  assert.deepEqual(priceChanges({ price_auction: 300 }, { name: '改名' }), []); // 沒改到價格欄位
  const catalog = await import('../js/catalog.js');
  db._reset({});
  const p = catalog.saveProduct(null, { name: '洗碗精', price_auction: 300 });
  catalog.saveProduct(p.id, { name: '洗碗精', price_auction: 350, price_mall: '' });
  catalog.saveProduct(p.id, { name: '洗碗精 檸檬' }); // 只改名稱：不記
  assert.deepEqual(catalog.priceHistory(p.id).map((h) => [h.field, h.old || null, h.new]), [['price_auction', 300, 350], ['price_auction', null, 300]]);
  stock.removeProduct(db.get('catalog', p.id));
  assert.equal(db.count('prices'), 0);
});

test('isLow／isIdle：快賣完（商品列表、統計頁）、賣不動（統計頁）', async () => {
  const { isLow, isIdle } = await import('../js/inventory.js');
  assert.equal(isLow({}, { qty: 5, sold30: 10 }), true); // 15 天賣完
  assert.equal(isLow({}, { qty: 50, sold30: 10 }), false);
  assert.equal(isLow({}, { qty: 0, sold30: 10 }), false); // 沒庫存不算快賣完
  assert.equal(isLow({ monthly_out: 30 }, { qty: 10, sold30: 0 }), true); // 沒訂單用以前的推估
  const from = '2026-12-01'; // 這天以後沒賣算賣不動
  assert.deepEqual([isIdle({ qty: 3 }, '', from), isIdle({ qty: 3 }, '2026-11-30', from), isIdle({ qty: 3 }, '2026-12-01', from), isIdle({ qty: 0 }, '', from)],
    [true, true, false, false]);
});

test('stockLists：快賣完、賣完了（沒庫存但最近有人買）、快過期、賣不動（紀錄不夠長不判斷）、壓最多錢', async () => {
  const { stockLists } = await import('../js/inventory.js');
  const row = (id, s, worth = 0) => ({ p: { id }, s: { qty: 0, sold30: 0, expiry: '', expiryStatus: '', ...s }, worth: { value: worth } });
  const rows = [
    row(1, { qty: 5, sold30: 10 }, 100), // 15 天賣完
    row(2, { qty: 2, sold30: 30 }, 50), // 2 天賣完
    row(3, { qty: 0, sold30: 4 }), // 賣完了
    row(4, { qty: 0, sold30: 9 }),
    row(5, { qty: 0 }), // 沒庫存也沒人買：哪裡都不列
    { ...row(8, { qty: 0, sold30: 20 }), p: { id: 8, status: '不賣了' } }, // 不賣了：賣完也不用補
    row(6, { qty: 8, expiry: '2027-01-10', expiryStatus: 'soon' }, 300),
    row(7, { qty: 1, expiry: '2026-11-30', expiryStatus: 'expired' }, 10),
  ];
  const ids = (xs) => xs.map((x) => x.p.id);
  const l = stockLists(rows, { lastSold: new Map([[1, '2026-12-14'], [2, '2026-12-10'], [6, '2026-11-01']]), idleFrom: '2026-12-01' });
  assert.deepEqual(ids(l.low), [2, 1]);
  assert.equal(l.low[0].left, 2);
  assert.deepEqual(ids(l.out), [4, 3]);
  assert.deepEqual(ids(l.expiring), [7, 6]);
  assert.deepEqual(ids(l.idle), [6, 7]); // 有庫存、12/1 以後沒賣；壓的錢多的在前
  assert.equal(l.idle[0].last, '2026-11-01');
  assert.deepEqual(ids(l.worth), [6, 1, 2, 7]);
  assert.deepEqual(stockLists(rows).idle, []); // 紀錄不夠長：不判斷
});

test('sellPrice／needsPrice：第一個有填的賣價；還在賣（或沒寫狀態）又沒賣價才要補，只填成本的也算沒填', () => {
  assert.equal(sellPrice({ price_auction: 0, price_mall: '329' }), 329);
  assert.equal(sellPrice({ cost: 50 }), 0);
  assert.equal(needsPrice({ status: '在賣', cost: 50 }, '在賣'), true);
  assert.equal(needsPrice({ cost: 50 }, '在賣'), true);
  assert.equal(needsPrice({ status: '在賣', price_mall: 10 }, '在賣'), false);
  assert.equal(needsPrice({ status: '不賣了' }, '在賣'), false);
});

test('families：品牌＋名稱一樣的規格分在一起（不分大小寫、全半形、空白），照原本順序', () => {
  const ps = [
    { id: 1, brand: 'Fairy', name: '洗碗精', spec: '檸檬' },
    { id: 2, brand: 'Woody', name: '杯墊', spec: '' },
    { id: 3, brand: 'ＦＡＩＲＹ ', name: '洗碗 精', spec: '蘋果' },
    { id: 4, brand: 'Fairy', name: '洗碗精 白金', spec: '原味' },
  ];
  assert.deepEqual([...families(ps).values()].map((g) => g.map((p) => p.id)), [[1, 3], [2], [4]]);
  assert.equal(familyLabel(ps[0]), 'Fairy 洗碗精');
});

test('priceRange：最低、最高（沒填、0 不算）；都沒填是 null', () => {
  const ps = [{ price_auction: 120 }, { price_auction: 0 }, { price_auction: 150 }, { price_auction: '' }];
  assert.deepEqual(priceRange(ps, 'price_auction'), { lo: 120, hi: 150 });
  assert.deepEqual(priceRange([{ price_auction: 97 }], 'price_auction'), { lo: 97, hi: 97 });
  assert.equal(priceRange(ps, 'price_mall'), null);
});

test('篩選「沒寫地點」：有庫存、有一批沒寫地點的才算', () => {
  const P2 = [{ id: 1, name: 'a', shopee: 'opt:1' }, { id: 2, name: 'b', shopee: 'opt:2' }, { id: 3, name: 'c', shopee: 'opt:3' }];
  const L2 = [{ id: 1, product_id: 1, qty: 3, location: '' }, { id: 2, product_id: 2, qty: 3, location: 'A' }, { id: 3, product_id: 3, qty: 0, location: '' }];
  const rows = productRows(P2, stockByProduct(L2, '2026-12-24'), '2026-12-24');
  const alert = filterGroups(rows, {}).find((g) => g.key === 'alert');
  assert.equal(alert.options.find((o) => o.value === '沒寫地點')?.count, 1);
});
