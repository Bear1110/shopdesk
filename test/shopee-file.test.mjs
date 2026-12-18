import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readXlsx } from '../js/xlsx.js';
import { parseShopeeCSV, parseShopeeRows, parseShopeeFile, shopeeStock, priceDiffs, isSpecial } from '../js/shopee-file.js';
import { shopeeAlert, productRows } from '../js/inventory.js';

// 賣家中心「大量更新」匯出檔的樣子（假資料）：前面是英文代號、說明，第 3 列是中文標題
const CSV = [
  'et_title_product_id,et_title_product_name,et_title_variation_id,et_title_variation_name,et_title_parent_sku,et_title_variation_sku,et_title_variation_price,ps_gtin_code,et_title_variation_stock,ps_minimum_purchase_quantity,et_title_reason',
  'sales_info,abc,0,111,"{""search_condition"":{}}",,,,,,',
  '商品ID,商品名稱,商品選項ID,商品規格名稱,主商品貨號,商品選項貨號,價格,國際條碼 (GTIN),庫存,最低購買數量,失敗原因',
  ',,,,,,必填,,必填,,',
  ',,,,,,,,,,',
  ',,,,,,"請為商品價格輸入 1 - 499999 的數字",,,,',
  '1001,洗碗錠 A,5001,原味,,,199,,4,1,',
  '1001,洗碗錠 A,5002,盒損,,,150,,0,,',
  '1002,"清潔劑, 檸檬",5003,,,SKU9,"1,250",,0,,',
  '1003,沒選項,,,,,99,,3,,',
].join('\n');

test('讀 csv：跳過說明列、標題照名稱找、價格有千分位、沒選項ID 的跳過', () => {
  const { items, skipped } = parseShopeeCSV(`﻿${CSV}`);
  assert.equal(items.length, 3);
  assert.equal(skipped, 1);
  assert.deepEqual(items[0], { item: '1001', name: '洗碗錠 A', vid: '5001', spec: '原味', sku: '', price: 199, stock: 4 });
  assert.equal(items[2].name, '清潔劑, 檸檬');
  assert.equal(items[2].price, 1250);
  assert.equal(items[2].sku, 'SKU9');
});

test('不是蝦皮的檔：說清楚', () => {
  assert.throws(() => parseShopeeRows([['名稱', '價格'], ['a', '1']]), /商品選項ID/);
});

// 做一個最小的 xlsx（zip：deflate 壓縮），測讀檔
async function zip(files) {
  const enc = new TextEncoder();
  const parts = [];
  const central = [];
  let offset = 0;
  for (const [name, text] of Object.entries(files)) {
    const raw = enc.encode(text);
    const data = new Uint8Array(await new Response(new Blob([raw]).stream().pipeThrough(new CompressionStream('deflate-raw'))).arrayBuffer());
    const n = enc.encode(name);
    const local = new Uint8Array(30 + n.length);
    const lv = new DataView(local.buffer);
    lv.setUint32(0, 0x04034b50, true); lv.setUint16(8, 8, true); lv.setUint32(18, data.length, true); lv.setUint32(22, raw.length, true); lv.setUint16(26, n.length, true);
    local.set(n, 30);
    const c = new Uint8Array(46 + n.length);
    const cv = new DataView(c.buffer);
    cv.setUint32(0, 0x02014b50, true); cv.setUint16(10, 8, true); cv.setUint32(20, data.length, true); cv.setUint32(24, raw.length, true); cv.setUint16(28, n.length, true); cv.setUint32(42, offset, true);
    c.set(n, 46);
    parts.push(local, data);
    central.push(c);
    offset += local.length + data.length;
  }
  const size = central.reduce((s, c) => s + c.length, 0);
  const end = new Uint8Array(22);
  const ev = new DataView(end.buffer);
  ev.setUint32(0, 0x06054b50, true); ev.setUint16(8, central.length, true); ev.setUint16(10, central.length, true); ev.setUint32(12, size, true); ev.setUint32(16, offset, true);
  return new Uint8Array(await new Blob([...parts, ...central, end]).arrayBuffer());
}

const XLSX = {
  'xl/workbook.xml': '<workbook><sheets><sheet name="s" sheetId="1" r:id="rId1"/></sheets></workbook>',
  'xl/_rels/workbook.xml.rels': '<Relationships><Relationship Id="rId1" Type="x" Target="worksheets/sheet1.xml"/></Relationships>',
  'xl/sharedStrings.xml': '<sst><si><t>商品ID</t></si><si><t>商品選項ID</t></si><si><r><t>商品</t></r><r><t>規格名稱</t></r></si><si><t>價格</t></si><si><t>庫存</t></si><si><t>原味 &amp; 檸檬</t></si></sst>',
  'xl/worksheets/sheet1.xml': `<worksheet><sheetData>
    <row r="3"><c r="A3" t="s"><v>0</v></c><c r="C3" t="s"><v>1</v></c><c r="D3" t="s"><v>2</v></c><c r="G3" t="s"><v>3</v></c><c r="I3" t="s"><v>4</v></c></row>
    <row r="7"><c r="A7" t="inlineStr"><is><t>1001</t></is></c><c r="C7"><v>500100000001</v></c><c r="D7" t="s"><v>5</v></c><c r="G7"><v>199</v></c><c r="I7"><v>0</v></c></row>
  </sheetData></worksheet>`,
};

test('讀 xlsx：共用字串（含多段文字、跳脫字元）、跳過的欄、12 位數選項ID', async () => {
  const [rows] = await readXlsx(await zip(XLSX));
  assert.equal(rows[2][3], '商品規格名稱');
  assert.equal(rows[6][8], '0');
  const { items } = await parseShopeeFile((await zip(XLSX)).buffer);
  assert.deepEqual(items, [{ item: '1001', name: '', vid: '500100000001', spec: '原味 & 檸檬', sku: '', price: 199, stock: 0 }]);
});

test('csv 也走 parseShopeeFile（看內容不看副檔名）', async () => {
  const { items } = await parseShopeeFile(new TextEncoder().encode(CSV).buffer);
  assert.equal(items.length, 3);
});

const items = [
  { vid: '5001', name: '洗碗錠 A', spec: '原味', price: 199, stock: 4, at: '2026-12-18' },
  { vid: '5002', name: '洗碗錠 A', spec: '盒損', price: 150, stock: 0, at: '2026-12-18' },
  { vid: '5003', name: '清潔劑', spec: '', price: 120, stock: 0, at: '2026-12-17' },
  { vid: '5004', name: '清潔劑', spec: '大', price: 130, stock: 0, at: '2026-12-18' },
];
const products = [
  { id: 1, status: '在賣', price_auction: 180, shopee: 'opt:5001\nopt:5002\nsku:X' },
  { id: 2, status: '在賣', price_auction: 0, shopee: 'opt:5003\nopt:5004' },
  { id: 3, status: '在賣', price_auction: 99, shopee: 'opt:9999' }, // 對到的不在檔裡：不知道
  { id: 4, status: '不賣了', price_auction: 199, shopee: 'opt:5001' },
];

test('蝦皮庫存：對到的規格相加；對到的都不在檔裡就不列（不是 0）；日期取最舊', () => {
  const m = shopeeStock(products, items);
  assert.equal(m.get(1).qty, 4);
  assert.equal(m.get(2).qty, 0);
  assert.equal(m.get(2).at, '2026-12-17');
  assert.equal(m.has(3), false);
});

test('提醒：在賣但蝦皮 0、不賣了但蝦皮還有；不知道的不提醒', () => {
  const m = shopeeStock(products, items);
  assert.equal(shopeeAlert(products[1], m.get(2), '在賣'), '蝦皮：售完');
  assert.equal(shopeeAlert(products[3], m.get(4), '在賣'), '蝦皮：還有貨');
  assert.equal(shopeeAlert(products[0], m.get(1), '在賣'), '');
  assert.equal(shopeeAlert(products[2], undefined, '在賣'), '');
  assert.equal(shopeeAlert({ status: '' }, { qty: 0 }, '在賣'), '蝦皮：售完'); // 沒寫狀態算在賣
});

test('商品列表的「提醒」篩選有蝦皮的', () => {
  const rows = productRows(products, new Map(), '2026-12-18', new Map(), { shopee: shopeeStock(products, items), selling: '在賣' });
  assert.ok(rows[1].facets.alert.includes('蝦皮：售完'));
  assert.ok(rows[3].facets.alert.includes('蝦皮：還有貨'));
  assert.ok(!rows[0].facets.alert.includes('蝦皮：售完'));
});

test('價格差異：盒損不算；一種價格可以直接套；好幾種要自己選；一樣的不列', () => {
  assert.equal(isSpecial(items[1]), true);
  assert.equal(isSpecial({ name: 'Cyclax 乳霜', spec: '綠茶｜2026/03' }), true);
  const d = priceDiffs(products, items, 'price_auction');
  assert.deepEqual(d.map((x) => [x.p.id, x.old, x.prices]), [[1, 180, [199]], [2, 0, [120, 130]]]);
});

test('選項ID：Excel 存過變科學記號要說；0 當沒有選項ID', () => {
  const head = '商品ID,商品名稱,商品選項ID,商品規格名稱,價格,庫存';
  assert.throws(() => parseShopeeCSV(`${head}\n1001,a,5.001E+11,,1,1`), /科學記號/);
  const { items: got, skipped } = parseShopeeCSV(`${head}\n1001,a,0,,1,1\n1002,b,7,,1,1`);
  assert.deepEqual(got.map((x) => x.vid), ['7']);
  assert.equal(skipped, 1);
});

test('特殊規格：NG 要單獨出現（SAMSUNG、MANGO 不算）', () => {
  assert.equal(isSpecial({ name: 'SAMSUNG 充電線', spec: '黑' }), false);
  assert.equal(isSpecial({ name: '芒果 MANGO', spec: '' }), false);
  assert.equal(isSpecial({ name: '杯子', spec: 'NG品' }), true);
});

test('價格差異：好幾種價格、其中一個跟記的一樣就不列（選過就不會一直出現）', () => {
  const d = priceDiffs([{ id: 9, price_auction: 120, shopee: 'opt:5003\nopt:5004' }], items, 'price_auction');
  assert.deepEqual(d, []);
});

test('xlsx：第一頁是說明、資料在第二頁也讀得到', async () => {
  const files = { ...XLSX,
    'xl/workbook.xml': '<workbook><sheets><sheet name="說明" sheetId="1" r:id="rId2"/><sheet name="s" sheetId="2" r:id="rId1"/></sheets></workbook>',
    'xl/_rels/workbook.xml.rels': '<Relationships><Relationship Id="rId1" Type="x" Target="worksheets/sheet1.xml"/><Relationship Id="rId2" Type="x" Target="/xl/worksheets/sheet2.xml"/></Relationships>',
    'xl/worksheets/sheet2.xml': '<worksheet><sheetData><row r="1"><c r="A1" t="inlineStr"><is><t>請先閱讀</t></is></c></row></sheetData></worksheet>' };
  const sheets = await readXlsx(await zip(files));
  assert.equal(sheets[0][0][0], '請先閱讀');
  const { items: got } = await parseShopeeFile((await zip(files)).buffer);
  assert.equal(got[0].vid, '500100000001');
});
