// 待出貨清單的規則（js/orders.js）。資料全部是假的。
import test from 'node:test';
import assert from 'node:assert/strict';
import { shopLabel, normImage, mapHeaders, parseSheet, pickList, orderList, summary, shippedOrders, parseMark, localTime, parseDelimited, normDate, normQty, urgency,
  itemKey, lineKey, pickMark, packMark, HEADER_ROW, agentPrompt } from '../js/orders.js';

const H = HEADER_ROW; // 撈取時間 訂單編號 下單時間 最晚出貨日 買家帳號 物流方式 物流單號 商品名稱 規格 數量 …
const row = (o) => H.map((h) => o[h] ?? '');
const T = '2026-12-15';

test('標題：依名稱對應、順序無關、認得別的寫法；認不得的列出來', () => {
  const { cols, unknown, missing } = mapHeaders(['數量', ' 訂單號碼 ', '商品', '選項', '自訂欄']);
  assert.deepEqual(cols, { qty: 0, order_no: 1, product: 2, variant: 3 });
  assert.deepEqual(unknown, ['自訂欄']);
  assert.deepEqual(missing, []);
  assert.deepEqual(mapHeaders(['ＳＫＵ', 'Order_SN']).cols, { order_no: 1, sku: 0 }); // 全形、大小寫、底線
  assert.deepEqual(mapHeaders(['單號', '品項']).missing, ['訂單編號', '商品名稱']);
  // 使用者加的寫法優先
  assert.deepEqual(mapHeaders(['單號', '品項'], { order_no: ['單號'], product: ['品項'] }).cols, { order_no: 0, product: 1 });
});

test('日期、數量寬鬆轉換', () => {
  assert.equal(normDate('2026/12/5 09:00', T), '2026-12-05');
  assert.equal(normDate('2026年12月5日', T), '2026-12-05');
  assert.equal(normDate('12/16', T), '2026-12-16');
  assert.equal(normDate('明天', T), '明天'); // 認不得就原樣
  assert.equal(normQty(''), 1);
  assert.equal(normQty('x2'), 2);
  assert.equal(normQty('1,200'), 1200);
  assert.equal(urgency('2026-12-14', T), 'late');
  assert.equal(urgency(T, T), 'today');
  assert.equal(urgency('2026-12-16', T), '');
  assert.equal(urgency('明天', T), '');
});

test('讀分頁：一列一個商品、多的欄位留在 extra、重複寫的只算一次', () => {
  const values = [[...H, '包裝'],
    [...row({ 撈取時間: '2026-12-15 09:00', 訂單編號: 'A1', 商品名稱: '杯子', 規格: '白', 數量: '2', 最晚出貨日: '2026/12/16' }), '氣泡紙'],
    [...row({ 撈取時間: '2026-12-15 09:00', 訂單編號: 'A1', 商品名稱: '杯子', 規格: '白', 數量: '2' }), ''], // AI agent 重複寫
    row({ 撈取時間: '2026-12-15 09:00', 訂單編號: 'A2', 商品名稱: '杯墊', 商品貨號: 'CS-1' }),
    ['', '', ''], // 空白列
  ];
  const p = parseSheet(values, { today: T });
  assert.equal(p.rows, 3);
  assert.equal(p.lines.length, 2);
  assert.equal(p.fetchedAt, '2026-12-15 09:00');
  assert.deepEqual(p.unknown, ['包裝']);
  const a1 = p.lines.find((l) => l.order_no === 'A1');
  assert.equal(a1.qty, 2);
  assert.equal(a1.ship_by, ''); // 後面那列蓋掉前面的
  assert.equal(p.lines.find((l) => l.order_no === 'A2').qty, 1); // 沒寫數量＝1
});

test('AI agent 一直往下加：只看最新那一天；只有撈取時間的列代表那天沒訂單', () => {
  const values = [H,
    row({ 撈取時間: '2026-12-14 09:00', 訂單編號: 'OLD', 商品名稱: '舊的' }),
    row({ 撈取時間: '2026-12-15 09:01', 訂單編號: 'NEW', 商品名稱: '新的' }),
    row({ 訂單編號: 'HAND', 商品名稱: '自己加的' }),
  ];
  const p = parseSheet(values, { today: T });
  assert.deepEqual(p.lines.map((l) => l.order_no).sort(), ['HAND', 'NEW']);
  const none = parseSheet([H, row({ 撈取時間: '2026-12-15 09:00' })], { today: T });
  assert.equal(none.lines.length, 0);
  assert.equal(none.fetchedAt, '2026-12-15 09:00');
  assert.deepEqual(parseSheet([['隨便']], {}).missing, ['訂單編號', '商品名稱']);
});

const LINES = parseSheet([H,
  row({ 訂單編號: 'A1', 商品名稱: '杯子', 規格: '白', 數量: 2, 最晚出貨日: '2026-12-15' }),
  row({ 訂單編號: 'A1', 商品名稱: '杯墊', 商品貨號: 'CS-1', 數量: 1, 最晚出貨日: '2026-12-15' }),
  row({ 訂單編號: 'A2', 商品名稱: '杯子', 規格: '白', 數量: 1, 最晚出貨日: '2026-12-14' }),
  row({ 訂單編號: 'A3', 商品名稱: '杯墊（新版）', 商品貨號: 'CS-1', 數量: 3, 最晚出貨日: '2026-12-17' }),
], { today: T }).lines;

test('揀貨單：同一個商品合併（貨號優先），照儲位排（A-2 在 A-10 前、沒儲位的最後）', () => {
  const products = { [`杯子｜白`]: { location: 'A-10' }, 'sku:CS-1': { location: 'A-2', note: '下層' } };
  const marks = new Set([pickMark(lineKey(LINES[0]))]);
  const picks = pickList(LINES, { products, marks });
  assert.deepEqual(picks.map((p) => [p.location, p.product, p.qty, p.orders]), [['A-2', '杯墊', 4, 2], ['A-10', '杯子', 3, 2]]);
  assert.equal(picks[0].productNote, '下層');
  assert.equal(picks[1].picked, false); // A2 的杯子還沒勾
  assert.equal(picks[1].pickedQty, 2);
  assert.equal(pickList(LINES).at(-1).location, '');
});

test('訂單：沒包的在前、照期限排；包好、揀好、到期都算得出來', () => {
  const marks = new Set([packMark('A2'), ...LINES.filter((l) => l.order_no === 'A1').map((l) => pickMark(lineKey(l)))]);
  const orders = orderList(LINES, { marks, today: T });
  assert.deepEqual(orders.map((o) => o.order_no), ['A1', 'A3', 'A2']);
  assert.equal(orders[0].urgency, 'today');
  assert.equal(orders[0].picked, true);
  assert.equal(orders[0].units, 3);
  assert.equal(orders[2].packed, true);
  assert.equal(orders[2].urgency, 'late');
  const s = summary(pickList(LINES, { marks }), orders);
  assert.deepEqual([s.orders, s.items, s.units, s.packed], [3, 2, 7, 1]);
});

test('出貨了的訂單：不在清單上、最後打勾超過 3 天 → 包好時間要寫進包貨紀錄、勾選全部刪；清單是空的時候不動', () => {
  const marks = [
    { key: packMark('GONE'), at: '2026-12-10 01:00:00' },
    { key: pickMark('GONE#sku:X'), at: '2026-12-09 01:00:00' },
    { key: pickMark('NOPACK#sku:X'), at: '2026-12-01 01:00:00' }, // 沒包就出貨了（或取消）：只刪不記
    { key: packMark('RECENT'), at: '2026-12-14 01:00:00' }, // 才 1 天：先別動（AI agent 可能漏撈）
    { key: packMark('A1'), at: '2026-11-01 01:00:00' }, // 還在清單上
  ];
  const r = shippedOrders(marks, LINES, T);
  assert.deepEqual(r.log, [{ order_no: 'GONE', at: '2026-12-10 01:00:00' }]);
  assert.deepEqual(r.remove.sort(), [packMark('GONE'), pickMark('GONE#sku:X'), pickMark('NOPACK#sku:X')].sort());
  assert.deepEqual(shippedOrders(marks, [], T), { log: [], remove: [] });
  assert.deepEqual(parseMark(pickMark('B1#opt:9')), { kind: 'pick', order: 'B1' });
  assert.deepEqual(parseMark(packMark('B1')), { kind: 'pack', order: 'B1' });
  assert.equal(localTime('2026-12-14 23:30:00'), '2026-12-15 07:30'); // UTC → 台灣
});

test('貼上：tab 分隔（從試算表複製）或 CSV（含雙引號）', () => {
  assert.deepEqual(parseDelimited('訂單編號\t商品名稱\nA1\t杯子\n'), [['訂單編號', '商品名稱'], ['A1', '杯子']]);
  assert.deepEqual(parseDelimited('a,b\n"1,2","說""好"""\r\n3,4'), [['a', 'b'], ['1,2', '說"好"'], ['3', '4']]);
  assert.deepEqual(parseDelimited('  '), []);
});

test('圖片：只收網址（可以從 =IMAGE() 裡抓出來），不收大段 base64 以外的東西', () => {
  assert.equal(normImage('https://example.com/a.jpg'), 'https://example.com/a.jpg');
  assert.equal(normImage('=IMAGE("https://example.com/b.jpg")'), 'https://example.com/b.jpg');
  assert.equal(normImage('data:image/png;base64,AAAA'), 'data:image/png;base64,AAAA');
  assert.equal(normImage('沒有圖'), '');
  const p = parseSheet([[...H], row({ 訂單編號: 'A1', 商品名稱: '杯子', 商品圖片: 'https://example.com/c.jpg' }), row({ 訂單編號: 'A2', 商品名稱: '杯子' })], { today: T });
  assert.equal(pickList(p.lines)[0].image, 'https://example.com/c.jpg'); // 同一個商品有一列有圖就用
});

test('AI agent 實際給的欄位：選項ID 當商品鍵、貨到付款、物流單號，看不懂的欄位留在 extra', () => {
  const headers = ['訂單編號', '下單時間', '最晚出貨日', '買家帳號', '物流方式', '物流單號', '商品名稱', '規格', '數量', '單價', '小計', '商品ID', '選項ID', '商品貨號', '選項貨號', '商品圖片', '賣家備註', '付款方式', '買家實付', '新欄位'];
  const r = (o) => headers.map((h) => o[h] ?? '');
  const p = parseSheet([headers,
    r({ 訂單編號: 'B1', 最晚出貨日: '2026/12/16', 商品名稱: '洗碗精', 規格: '檸檬', 數量: 2, 選項ID: 111000000001, 物流單號: 'TW0001', 付款方式: '貨到付款', 買家實付: 186, 新欄位: 'x' }),
    r({ 訂單編號: 'B2', 最晚出貨日: '2026/12/16', 商品名稱: '洗碗精（改名了）', 規格: '檸檬', 數量: 1, 選項ID: 111000000001, 付款方式: '信用卡' }),
  ], { today: T });
  assert.deepEqual(p.unknown, ['新欄位']);
  assert.equal(p.lines[0].extra.新欄位, 'x');
  assert.equal(p.lines[0].ship_by, '2026-12-16');
  const picks = pickList(p.lines);
  assert.equal(picks.length, 1); // 同一個選項ID 合在一起，名稱改了也一樣
  assert.equal(picks[0].key, 'opt:111000000001');
  assert.equal(picks[0].qty, 3);
  const [b1, b2] = orderList(p.lines, { today: T });
  assert.deepEqual([b1.cod, b1.tracking, b1.paid, b2.cod], [true, 'TW0001', '186', false]);
});

test('商品鍵、給 AI agent 的指令', () => {
  assert.equal(itemKey({ option_id: '9', sku: 'X', product: 'p', variant: '' }), 'opt:9');
  assert.equal(itemKey({ sku: 'X', option_sku: 'X-L', product: 'p', variant: '' }), 'sku:X-L');
  assert.equal(itemKey({ sku: 'X', product: 'p', variant: '' }), 'sku:X');
  assert.equal(itemKey({ sku: '', product: 'p', variant: 'v' }), 'p｜v');
  const p = agentPrompt({ sheetUrl: 'https://example.com/s', archiveTab: '訂單紀錄' });
  assert.match(p, /https:\/\/example\.com\/s/);
  assert.match(p, /「訂單紀錄」分頁/);
  for (const h of HEADER_ROW) assert.match(p, new RegExp(h)); // 每個欄位都有說明
});

test('訂單快速篩選：筆數、沒有的不列（選中的例外）、物流照筆數排、認不得的當全部', async () => {
  const { quickFilters, applyFilter } = await import('../js/orders.js');
  const o = (x) => ({ urgency: '', cod: false, units: 1, note: '', seller_note: '', carrier: '', ...x });
  const orders = [
    o({ order_no: '1', urgency: 'late', carrier: '7-ELEVEN' }),
    o({ order_no: '2', urgency: 'today', cod: true, carrier: '蝦皮店到店' }),
    o({ order_no: '3', units: 3, carrier: '蝦皮店到店', note: '快一點' }),
  ];
  const chips = Object.fromEntries(quickFilters(orders).map((f) => [f.id, f.count]));
  assert.deepEqual(chips, { due: 2, late: 1, cod: 1, multi: 1, note: 1, 'carrier:蝦皮店到店': 2, 'carrier:7-ELEVEN': 1 });
  assert.deepEqual(quickFilters(orders).slice(-2).map((f) => f.id), ['carrier:蝦皮店到店', 'carrier:7-ELEVEN']);
  assert.ok(!quickFilters([orders[2]]).some((f) => f.id === 'late')); // 沒有就不列
  assert.equal(quickFilters([orders[2]], 'late').find((f) => f.id === 'late').count, 0); // 選中的變 0 還在
  assert.deepEqual(applyFilter(orders, 'due').map((x) => x.order_no), ['1', '2']);
  assert.deepEqual(applyFilter(orders, 'carrier:蝦皮店到店').map((x) => x.order_no), ['2', '3']);
  assert.equal(applyFilter(orders, '不存在').length, 3);
});

test('review 修正：選中的物流沒了還留著、訂單層欄位任一列有就用、QR code 不是貨到付款', async () => {
  const { quickFilters, applyFilter, isCOD } = await import('../js/orders.js');
  const chips = quickFilters([{ carrier: '蝦皮店到店', urgency: '', units: 1 }], 'carrier:7-ELEVEN');
  assert.deepEqual(chips.find((f) => f.id === 'carrier:7-ELEVEN'), { id: 'carrier:7-ELEVEN', label: '7-ELEVEN', count: 0 });
  assert.equal(applyFilter([{ carrier: '蝦皮店到店' }], 'carrier:7-ELEVEN').length, 0);
  const lines = parseSheet([H,
    row({ 訂單編號: 'C1', 商品名稱: 'a' }),
    [...row({ 訂單編號: 'C1', 商品名稱: 'b', 物流方式: '7-ELEVEN' })],
  ], { today: T }).lines.map((l, i) => (i === 1 ? { ...l, payment: '貨到付款', tracking: 'TW9' } : l));
  const [c1] = orderList(lines, { today: T });
  assert.deepEqual([c1.carrier, c1.tracking, c1.cod], ['7-ELEVEN', 'TW9', true]);
  assert.equal(isCOD('QR Code 支付'), false);
  assert.equal(isCOD('COD'), true);
});

test('商品鍵給人看的文字、篩選 id 解析', async () => {
  const { keyLabel, resolveFilter } = await import('../js/orders.js');
  assert.equal(keyLabel('sku:X-1'), 'X-1');
  assert.equal(keyLabel('opt:123'), '選項 123');
  assert.equal(keyLabel('杯子｜白'), '');
  assert.equal(resolveFilter('cod').id, 'cod');
  assert.equal(resolveFilter('carrier:全家').label, '全家');
  assert.equal(resolveFilter('不存在'), null);
});

test('給 AI agent 的指令：兩個分頁都寫，訂單紀錄只能往下加', async () => {
  const p = agentPrompt({ sheetUrl: 'https://example.com/s', archiveTab: '訂單紀錄' });
  assert.match(p, /接在「訂單紀錄」的最下面/);
  assert.match(p, /不要清掉、不要改、不要刪/);
  assert.match(p, /「訂單狀態」選「全部」/); // 已處理（按了安排出貨）的也要撈，不然會不見
  assert.doesNotMatch(p, /待出貨」分頁/); // 舊的清掉重寫分頁不用了
  // 「全部」清單會漏顯示：先對筆數、從分組補，還對不上整批不寫（少寫的會被當成「不在清單上了」）
  assert.match(p, /核對筆數/);
  assert.match(p, /建議明天內出貨/);
  assert.match(p, /整批都不要寫/);
  assert.match(p, /看不到筆數就跳過核對/); // 不然看不到筆數的賣場會永遠不寫
  // 指令的步驟改了：AGENT_PROMPT_VERSION 要加一（history.promptOutdated 照這個提醒重新複製給 AI agent），再把這裡換成新的版本和指紋
  const { AGENT_PROMPT_VERSION } = await import('../js/orders.js');
  const { createHash } = await import('node:crypto');
  const fingerprint = createHash('sha1').update(p).digest('hex').slice(0, 12);
  assert.deepEqual([AGENT_PROMPT_VERSION, fingerprint], [2, '00caef67b1f6'], '指令改了：AGENT_PROMPT_VERSION 加一，再更新這裡的版本和指紋');
});

test('揀貨只看還沒包的訂單', async () => {
  const { openLines } = await import('../js/orders.js');
  assert.deepEqual(openLines(LINES, new Set([packMark('A1')])).map((l) => l.order_no), ['A2', 'A3']);
});

test('貼上的表格換成標準欄位：順序照 HEADER_ROW、別的寫法認得、多的欄位接在右邊', async () => {
  const { toStandardRows } = await import('../js/orders.js');
  const out = toStandardRows([['商品', '訂單號碼', '包裝'], ['杯子', 'A1', '氣泡紙']]);
  assert.deepEqual(out[0], [...HEADER_ROW, '包裝']);
  const r = Object.fromEntries(out[0].map((h, i) => [h, out[1][i]]));
  assert.equal(r.訂單編號, 'A1');
  assert.equal(r.商品名稱, '杯子');
  assert.equal(r.包裝, '氣泡紙');
  assert.equal(r.選項ID, '');
  assert.equal(parseSheet(out, { today: T }).lines[0].order_no, 'A1'); // 換完還讀得回來
});

test('揀貨批次：開始時還要揀的訂單（揀完沒包的不算）；之後新進來的放下一批；不在清單上的標出來', async () => {
  const { ordersToPick, batchSplit, nextBatchNo, batchStats, batchLogRow, parseMark, batchMark } = await import('../js/orders.js');
  // A1 兩個商品都揀好了（沒包）→ 不用再揀；A2 包好了；A3 還要揀
  const marks = new Set([...LINES.filter((l) => l.order_no === 'A1').map((l) => pickMark(lineKey(l))), packMark('A2')]);
  assert.deepEqual([...ordersToPick(LINES, marks)], ['A3']);
  const split = batchSplit(LINES, marks, new Set(['A3', 'GONE']));
  assert.deepEqual(split.batch.map((l) => l.order_no), ['A3']);
  assert.deepEqual(split.missing, ['GONE']);
  const NEW = [...LINES, { order_no: 'N1', product: '杯子', variant: '白', sku: '', qty: 3 }];
  assert.deepEqual(batchSplit(NEW, marks, new Set(['A3'])).next.map((l) => l.order_no), ['N1']); // 新進來的不混進這批
  // 批號每天從 1 開始
  assert.deepEqual(nextBatchNo('', T), { no: `${T} 第 1 批`, seq: `${T}:1` });
  assert.deepEqual(nextBatchNo(`${T}:2`, T).seq, `${T}:3`);
  assert.deepEqual(nextBatchNo('2026-12-14:5', T).seq, `${T}:1`);
  // 揀貨紀錄的一列
  const b = { no: 'B1', started_at: '2026-12-15 15:00', orders: new Set(['A1', 'A3', 'GONE']) };
  const st = batchStats(b.orders, LINES, marks);
  assert.deepEqual(st, { orders: 2, units: 6, picked: 3, unfinished: ['A3'], gone: ['GONE'] }); // 訂單數、件數只算還在清單上的
  assert.deepEqual(batchLogRow(b, st, '2026-12-15 15:40'), ['B1', '2026-12-15 15:00', '2026-12-15 15:40', 2, 6, 3, 'A3', 'GONE', 'A1 A3 GONE']);
  assert.deepEqual(parseMark(batchMark('A9')), { kind: 'batch', order: 'A9' });
});

test('好幾個賣場：每個賣場只看自己最新的一次；物流只有一種值不列；新欄位在最後', async () => {
  const { quickFilters } = await import('../js/orders.js');
  assert.deepEqual(HEADER_ROW.slice(-3), ['賣場', '狀態', '訂單連結']); // 訂單紀錄一直往下加，新欄位只能接在右邊
  const values = [H,
    row({ 賣場: '甲店', 撈取時間: '2026-12-14 09:00', 訂單編號: 'A-OLD', 商品名稱: '杯子' }),
    row({ 賣場: '甲店', 撈取時間: '2026-12-15 09:00', 訂單編號: 'A-NEW', 商品名稱: '杯子' }),
    row({ 賣場: '乙店', 撈取時間: '2026-12-14 09:05', 訂單編號: 'B-1', 商品名稱: '杯墊' }), // 乙店今天沒撈成：還是看得到昨天的
  ];
  const p = parseSheet(values, { today: T });
  assert.deepEqual(p.lines.map((l) => l.order_no).sort(), ['A-NEW', 'B-1']);
  assert.deepEqual(p.shops.map((x) => [x.shop, x.day]), [['甲店', '2026-12-15'], ['乙店', '2026-12-14']]);
  assert.deepEqual(p.past.map((x) => x.order_no), ['A-OLD']);
  const orders = orderList(p.lines, { today: T });
  assert.ok(!quickFilters(orders).some((f) => f.id.startsWith('shop:'))); // 賣場用頁面上面的小分頁切
  assert.match(agentPrompt({ archiveTab: '訂單紀錄' }), /賣場/);
});

test('好幾個賣場：揀貨單記每個賣場各幾件、每個賣場最新的撈取時間', () => {
  const p = parseSheet([H,
    row({ 賣場: '甲店', 撈取時間: '2026-12-15 09:00', 訂單編號: 'A1', 商品名稱: '杯子', 數量: 2 }),
    row({ 賣場: '乙店', 撈取時間: '2026-12-15 09:10', 訂單編號: 'B1', 商品名稱: '杯子', 數量: 1 }),
  ], { today: T });
  assert.deepEqual(pickList(p.lines)[0].shops, [['甲店', 2], ['乙店', 1]]);
  assert.deepEqual(p.shops.map((x) => x.fetchedAt), ['2026-12-15 09:00', '2026-12-15 09:10']);
});

test('好幾個賣場：沒寫賣場的舊資料（有寫的更新了）被取代；很久沒撈的賣場還在（不會默默不見）；對到同一個商品的合成一列', () => {
  const p = parseSheet([H,
    row({ 撈取時間: '2026-12-13 09:00', 訂單編號: 'LEGACY', 商品名稱: '杯子' }), // 還沒有賣場欄時寫的，沒清掉
    row({ 賣場: '甲店', 撈取時間: '2026-12-15 09:00', 訂單編號: 'A1', 商品名稱: '杯子', 選項ID: '111', 數量: 2 }),
    row({ 賣場: '乙店', 撈取時間: '2026-12-15 09:10', 訂單編號: 'B1', 商品名稱: '杯子（乙店）', 選項ID: '222', 數量: 1 }),
    row({ 賣場: '丙店', 撈取時間: '2026-12-01 09:00', 訂單編號: 'C1', 商品名稱: '不撈了' }),
  ], { today: T });
  assert.deepEqual(p.lines.map((l) => l.order_no).sort(), ['A1', 'B1', 'C1']);
  assert.deepEqual(p.shops.map((x) => x.shop), ['甲店', '乙店', '丙店']);
  assert.deepEqual(p.past.map((x) => x.order_no), ['LEGACY']);
  const info = { location: 'A-2', productId: 5 };
  const picks = pickList(p.lines.filter((l) => l.order_no !== 'C1'), { products: { 'opt:111': info, 'opt:222': info } });
  assert.equal(picks.length, 1);
  assert.equal(picks[0].qty, 3);
  assert.equal(picks[0].location, 'A-2');
  assert.equal(picks[0].lineKeys.length, 2);
});

test('同一天撈好幾次：每次分開看（下午有、晚上沒有的就是不在清單上了）；同一次的撈取時間差幾分鐘算同一次', () => {
  const p = parseSheet([H,
    row({ 賣場: '甲店', 撈取時間: '2026-12-14 15:00', 訂單編號: 'NOON', 商品名稱: '杯子' }),
    row({ 賣場: '甲店', 撈取時間: '2026-12-14 15:00', 訂單編號: 'BOTH', 商品名稱: '杯墊', 狀態: '待處理' }),
    row({ 賣場: '甲店', 撈取時間: '2026-12-14 21:21', 訂單編號: 'BOTH', 商品名稱: '杯墊', 狀態: '已處理' }),
    row({ 賣場: '甲店', 撈取時間: '2026-12-14 21:24', 訂單編號: 'NIGHT', 商品名稱: '湯匙' }), // 同一次、晚了 3 分鐘寫的
  ], { today: '2026-12-14' });
  assert.deepEqual(p.lines.map((l) => l.order_no).sort(), ['BOTH', 'NIGHT']);
  assert.equal(p.lines.find((l) => l.order_no === 'BOTH').status, '已處理'); // 用最新一次的
  assert.deepEqual(p.past.map((x) => [x.order_no, x.last]), [['NOON', '2026-12-14 15:00']]);
  assert.equal(p.shops[0].run, '2026-12-14 21:24');
});

test('訂單總覽：清單上的、不見了要確認的、確認寄出／包好的、取消的、很久以前的當作寄出了', async () => {
  const { allOrders, voidMark } = await import('../js/orders.js');
  const line = (order_no) => ({ order_no, product: '杯子', variant: '', qty: 1, ship_by: '' });
  const parsed = {
    lines: [line('OPEN')],
    past: [
      { order_no: 'GONE', last: '2026-12-14 15:00', lines: [line('GONE')] },
      { order_no: 'PACKED', last: '2026-12-14 15:00', lines: [line('PACKED')] },
      { order_no: 'VOID', last: '2026-12-14 15:00', lines: [line('VOID')] },
      { order_no: 'OLD', last: '2026-12-01 09:00', lines: [line('OLD')] },
    ],
  };
  const marks = new Set([packMark('PACKED'), voidMark('VOID')]);
  const all = allOrders(parsed, { marks, today: '2026-12-14', now: new Date('2026-12-14T22:00') });
  assert.deepEqual(Object.fromEntries(all.map((o) => [o.order_no, o.state])), { OPEN: 'open', GONE: 'gone', PACKED: 'shipped', VOID: 'cancelled', OLD: 'shipped' });
  assert.deepEqual(all.slice(0, 2).map((o) => o.order_no), ['OPEN', 'GONE']); // 清單上的、要確認的排前面
});

test('出貨了的訂單：離開清單多久用最後一次撈到的時間算（包好很久、物流才收走的，勾選不會一離開就被清掉）；取消的留 30 天', () => {
  const marks = [{ key: packMark('X'), at: '2026-12-01 01:00:00' }, { key: 'void:Y', at: '2026-12-10 01:00:00' }];
  const lines = [{ order_no: 'OTHER' }];
  assert.deepEqual(shippedOrders(marks, lines, '2026-12-15', 3, { X: '2026-12-14 21:00' }).remove, []); // 昨天還在清單上
  assert.deepEqual(shippedOrders(marks, lines, '2026-12-20', 3, { X: '2026-12-14 21:00' }).remove, [packMark('X')]);
});

test('「全部當作寄出了」：要確認的變成寄出了（sent 勾選，不是包好、不扣庫存）', async () => {
  const { allOrders, sentMark } = await import('../js/orders.js');
  const line = (order_no) => ({ order_no, product: '杯子', variant: '', qty: 1, ship_by: '' });
  const parsed = { lines: [], past: [{ order_no: 'G', last: '2026-12-14 15:00', lines: [line('G')] }] };
  const now = new Date('2026-12-14T22:00');
  assert.equal(allOrders(parsed, { now })[0].state, 'gone');
  const o = allOrders(parsed, { marks: new Set([sentMark('G')]), now })[0];
  assert.deepEqual([o.state, o.packed], ['shipped', false]);
});

test('撈取時間：認得好幾種寫法、排好去重；指令照排的時間寫', async () => {
  const { parseTimes, agentPrompt } = await import('../js/orders.js');
  assert.deepEqual(parseTimes('21:00, 9:00 15：30 25:00 9:00'), ['09:00', '15:30', '21:00']);
  assert.match(agentPrompt({ archiveTab: '訂單紀錄', times: ['09:00', '15:00'] }), /^每天 09:00、15:00 幫我做這件事（每個時間各做一次/);
  assert.match(agentPrompt({ archiveTab: '訂單紀錄' }), /^每天 09:00 幫我做這件事：/);
});

test('排定的那次還沒進來：過了一小時、最新一次比它早才算（同一次撈取差幾分鐘不算）；可能是昨天的', async () => {
  const { missedRun } = await import('../js/orders.js');
  const at = (tw) => new Date(`${tw.replace(' ', 'T')}+08:00`);
  const times = ['09:00', '15:00'];
  assert.equal(missedRun('2026-12-14 09:02', times, at('2026-12-14 16:30')), '2026-12-14 15:00');
  assert.equal(missedRun('2026-12-14 09:02', times, at('2026-12-14 15:40')), ''); // 15:00 那次還沒過一小時
  assert.equal(missedRun('2026-12-14 14:45', times, at('2026-12-14 16:30')), ''); // 提早幾分鐘跑的也算那一次
  assert.equal(missedRun('2026-12-13 15:01', times, at('2026-12-14 08:00')), ''); // 今天 09:00 還沒到：看昨天 15:00，有進來
  assert.equal(missedRun('2026-12-13 09:00', times, at('2026-12-14 08:00')), '2026-12-13 15:00');
});

test('shopLabel：沒寫的叫「沒寫賣場」；長的蝦皮賣場名只留「｜」前面', () => {
  assert.equal(shopLabel(''), '沒寫賣場');
  assert.equal(shopLabel('cc.chang'), 'cc.chang');
  assert.equal(shopLabel('英倫風情小舖 Royal Windsor｜英國進口生活選品｜日用品・清潔・香氛'), '英倫風情小舖 Royal Windsor');
  assert.equal(shopLabel('A店 | 介紹'), 'A店');
  assert.equal(shopLabel('｜只有介紹'), '｜只有介紹'); // 第一段是空的就寫全名
});

test('對到自己的商品：pickList 和 allOrders 都帶自己的名稱、照片（自己的優先），shopeeSub 寫「蝦皮：…」', async () => {
  const { allOrders, shopeeSub } = await import('../js/orders.js');
  const line = { order_no: 'A1', product: '英國進口 Fairy', variant: '檸檬', option_id: '111', qty: 2, image: 'https://shopee/x.jpg', ship_by: '' };
  const other = { order_no: 'A2', product: '木湯匙', variant: '大', option_id: '444', qty: 1, image: '', ship_by: '' };
  const products = { 'opt:111': { productId: 7, label: 'Fairy 洗碗精', image: 'data:image/png;base64,AA', location: '家裡' } };
  const [p] = pickList([line], { products });
  assert.deepEqual([p.name, p.productId, p.image], ['Fairy 洗碗精', 7, 'data:image/png;base64,AA']);
  const items = allOrders({ lines: [line, other], past: [] }, { products }).flatMap((o) => o.items);
  assert.deepEqual([items[0].name, items[0].productId, items[0].image], ['Fairy 洗碗精', 7, 'data:image/png;base64,AA']);
  assert.equal(items[1].name, undefined); // 沒對到的不動
  assert.equal(allOrders({ lines: [line], past: [] })[0].items[0].name, undefined); // 沒給 products 照舊
  assert.equal(shopeeSub({ product: '英國進口 Fairy', variant: '檸檬', sku: 'F1', name: 'Fairy 洗碗精' }), '蝦皮：英國進口 Fairy（檸檬 · 貨號 F1）');
  assert.equal(shopeeSub({ product: '木湯匙', variant: '大', sku: '大' }), '大');
});

test('揀貨單：帶可以出的件數（available），比要拿的少時畫面標「庫存只剩」', async () => {
  const { shopeeIndex } = await import('../js/inventory.js');
  const products = shopeeIndex([{ id: 1, name: '洗碗精', shopee: 'opt:111' }], new Map([[1, { lots: [
    { product_id: 1, qty: 1, condition: '正常', location: '家裡', expiry: '' },
    { product_id: 1, qty: 5, condition: '破損', location: '家裡', expiry: '' }, // 狀況不正常的不算
  ] }]]), { normal: '正常', today: '2026-12-15' });
  const [p] = pickList([{ order_no: 'A', product: 'x', option_id: '111', qty: 3 }], { products });
  assert.equal(p.available, 1);
  assert.equal(pickList([{ order_no: 'A', product: 'y', qty: 1 }])[0].available, null); // 沒對到：不知道
});

test('pickGroups：照地點分段（照原本順序），沒地點的分「沒有庫存」「還沒對應」放最後；lowStock 比要拿的少才標', async () => {
  const { pickGroups } = await import('../js/orders.js');
  const p = (product, location, mapped, qty = 1) => ({ product, location, mapped, qty });
  const groups = pickGroups([p('未對應', '', false), p('A1', 'A倉', true, 2), p('沒貨', '', true), p('家1', '家裡', true), p('A2', 'A倉', true)]);
  assert.deepEqual(groups.map((g) => [g.label, g.items.map((x) => x.product), g.units]),
    [['A倉', ['A1', 'A2'], 3], ['家裡', ['家1'], 1], ['沒有庫存（找不到放哪）', ['沒貨'], 1], ['還沒對應（不知道放哪）', ['未對應'], 1]]);
  const { shopeeIndex } = await import('../js/inventory.js');
  const lots = (qty) => new Map([[1, { lots: [{ product_id: 1, qty, condition: '正常', location: '家裡', expiry: '' }] }]]);
  const row = (qty) => pickList([{ order_no: 'A', product: 'x', option_id: '1', qty: 3 }], { products: shopeeIndex([{ id: 1, name: 'x', shopee: 'opt:1' }], lots(qty), { normal: '正常' }) })[0];
  assert.deepEqual([row(1).lowStock, row(3).lowStock, row(0).lowStock], [true, false, false]); // 0 件的在「沒有庫存」那段，不另外標
});

test('salesByProduct：最近 30 天賣了幾件（取消的不算；日期用下單時間，沒有用撈取時間）', async () => {
  const { salesByProduct } = await import('../js/orders.js');
  const o = (order_no, state, items) => ({ order_no, state, items });
  const orders = [
    o('A', 'open', [{ productId: 1, qty: 2, ordered_at: '2026-12-10 10:00' }, { productId: 2, qty: 5 }]),
    o('B', 'shipped', [{ productId: 1, qty: 1, fetched_at: '2026-10-01 09:00' }]), // 30 天以前
    o('C', 'cancelled', [{ productId: 1, qty: 9, ordered_at: '2026-12-12' }]),
  ];
  const sales = salesByProduct(orders, { today: '2026-12-15' });
  assert.deepEqual(sales.get(1), { recent: 2, recentOrders: 1, total: 3, totalOrders: 2, since: '2026-10-01' });
  assert.deepEqual(sales.get(2), { recent: 5, recentOrders: 1, total: 5, totalOrders: 1, since: '2026-12-10' }); // 同一筆訂單的日期
});
