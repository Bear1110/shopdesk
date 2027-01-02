// 「訂單紀錄」分頁 → 一列一個商品（純函式，測試在 test/orders.test.mjs）。
//
// 彈性的地方：
// - 欄位依「標題名稱」對應，不看順序；每個欄位認得好幾種寫法（ALIASES），使用者也可以在設定頁加自己的寫法。
// - 認不得的欄位不會丟掉，留在 line.extra（之後要做新功能時拿得到）。
// - AI agent 一直往下加：每個賣場只看最新一次撈取，以前撈到過、現在不在的放 past（js/order-state.js 決定它們算什麼）。

import { normDate, normRun, runTime, RUN_GAP_MS } from './time.js';
import { lineKey } from './keys.js';

/**
 * 認得的欄位，順序就是分頁第一列的標題（照 AI agent 實際給的欄位排，2026-12-14 的樣本）。
 * label：標題；aliases：其他認得的寫法（比對時忽略大小寫、全半形、空白、標點）。
 * 單價、小計、付款方式、買家實付這些目前只顯示或保留，沒有計算規則：放在這裡是為了建表時有標題、AI agent 照著寫。
 * order: true 是「整筆訂單共用」的欄位（每列都一樣），訂單卡取第一個有值的。
 * 新欄位一律加在最後（見「賣場」）。
 */
export const FIELDS = [
  { key: 'fetched_at', label: '撈取時間', aliases: ['更新時間', '抓取時間', '時間戳記', 'timestamp', 'fetchedat'] },
  { key: 'order_no', label: '訂單編號', required: true, aliases: ['訂單號碼', '訂單號', '訂單', 'ordersn', 'orderno', 'orderid'] },
  { key: 'ordered_at', order: true, label: '下單時間', aliases: ['訂單成立時間', '成立時間', '下單日期', 'createtime', 'orderedat'] },
  { key: 'ship_by', label: '最晚出貨日', aliases: ['出貨期限', '最晚出貨日期', '出貨截止', '出貨截止日', 'shipby', 'deadline'] },
  { key: 'buyer', order: true, label: '買家帳號', aliases: ['買家', '買家名稱', '收件人', '收件者', 'buyer'] },
  { key: 'carrier', order: true, label: '物流方式', aliases: ['物流', '寄送方式', '運送方式', '物流公司', 'carrier', 'shipping'] },
  { key: 'tracking', order: true, label: '物流單號', aliases: ['包裹查詢號碼', '寄件編號', '運單號', 'trackingno', 'tracking'] },
  { key: 'product', label: '商品名稱', required: true, aliases: ['商品', '品名', '商品名', 'product', 'item', 'itemname'] },
  { key: 'variant', label: '規格', aliases: ['選項', '商品選項', '規格名稱', '款式', 'variation', 'variant', 'option'] },
  { key: 'qty', label: '數量', aliases: ['件數', '購買數量', 'qty', 'quantity'] },
  { key: 'price', label: '單價', aliases: ['售價', '商品單價', 'price'] },
  { key: 'subtotal', label: '小計', aliases: ['商品小計', 'subtotal'] },
  { key: 'product_id', label: '商品ID', aliases: ['商品編號', 'itemid', 'productid'] },
  { key: 'option_id', label: '選項ID', aliases: ['規格ID', '選項編號', 'modelid', 'optionid', 'variationid'] },
  { key: 'sku', label: '商品貨號', aliases: ['貨號', '主商品貨號', '料號', 'sku'] },
  { key: 'option_sku', label: '選項貨號', aliases: ['規格貨號', 'optionsku', 'modelsku'] },
  { key: 'image', label: '商品圖片', aliases: ['圖片', '圖片網址', '商品圖', '商品圖片網址', 'image', 'imageurl', 'img', 'photo'] },
  { key: 'seller_note', order: true, label: '賣家備註', aliases: ['賣家筆記', 'sellernote'] },
  { key: 'note', order: true, label: '買家備註', aliases: ['備註', '訂單備註', '買家留言', 'note', 'remark'] },
  { key: 'payment', order: true, label: '付款方式', aliases: ['付款', 'payment', 'paymentmethod'] },
  { key: 'paid', order: true, label: '買家實付', aliases: ['實付金額', '訂單金額', '訂單總金額', 'total', 'paid'] },
  // 有好幾個賣場時，這筆訂單是哪個賣場的。放最後：「訂單紀錄」是一直往下加的，新欄位接在右邊，舊的列才不會錯位
  { key: 'shop', order: true, label: '賣場', aliases: ['賣場名稱', '商店', '店名', '商店名稱', '店鋪', 'shop', 'shopname', 'store'] },
  // 這筆訂單在蝦皮「待出貨」裡是「待處理」還是「已處理」（按了安排出貨、印了寄件單）
  { key: 'status', order: true, label: '狀態', aliases: ['訂單狀態', '處理狀態', 'status'] },
  // 蝦皮賣家中心這筆訂單的網址（AI agent 打開訂單時的網址）：訂單卡上「在蝦皮開啟」
  { key: 'link', order: true, label: '訂單連結', aliases: ['連結', '訂單網址', '網址', 'url', 'link'] },
];

export const HEADER_ROW = FIELDS.map((f) => f.label);

const cell = (row, i) => (i === undefined ? '' : String(row[i] ?? '').trim());

/** 標題比對用：全形轉半形、拿掉空白和標點、英文小寫 */
export function normHeader(s) {
  return String(s ?? '')
    .replace(/[！-～]/g, (c) => String.fromCharCode(c.charCodeAt(0) - 0xfee0))
    .toLowerCase()
    .replace(/[\s_\-:：/()（）[\]【】.,，。]+/g, '');
}

/** 使用者在設定頁加的寫法：「訂單,單號」這種逗號（或頓號、換行）分隔的字串 → 陣列 */
export const splitAliases = (s) => String(s ?? '').split(/[,，、\n]/).map((x) => x.trim()).filter(Boolean);

/**
 * 第一列的標題 → 每個欄位在第幾欄。extra：{ 欄位 key: [使用者加的寫法] }，優先於內建的。
 * 回傳 { cols: { key: index }, unknown: [認不得的標題], missing: [缺少的必要欄位名稱] }
 */
export function mapHeaders(headers, extra = {}) {
  const norm = headers.map(normHeader);
  const cols = {};
  const taken = new Set();
  const find = (names) => norm.findIndex((h, i) => h && !taken.has(i) && names.some((n) => normHeader(n) === h));
  for (const pass of ['extra', 'builtin']) {
    for (const f of FIELDS) {
      if (f.key in cols) continue;
      const names = pass === 'extra' ? (extra[f.key] ?? []) : [f.label, f.key, ...f.aliases];
      const i = names.length ? find(names) : -1;
      if (i >= 0) { cols[f.key] = i; taken.add(i); }
    }
  }
  const extraCols = headers.map((h, i) => i).filter((i) => !taken.has(i) && String(headers[i] ?? '').trim());
  const unknown = extraCols.map((i) => String(headers[i]).trim());
  const missing = FIELDS.filter((f) => f.required && !(f.key in cols)).map((f) => f.label);
  return { cols, extraCols, unknown, missing };
}

/** 這一列有沒有資料（不是整列空白） */
export const hasData = (row) => !!row?.some((c) => String(c ?? '').trim());

/**
 * 貼上的表格 → 標準欄位（HEADER_ROW 的順序，認不得的欄位接在右邊）。寫進「待出貨」分頁前用：
 * 分頁第一列是 AI agent 照著寫的標題，不能被貼上的匯出檔換掉。extra：使用者加的標題寫法
 */
export function toStandardRows(values, extra = {}) {
  const [headers = [], ...body] = values ?? [];
  const { cols, extraCols, unknown } = mapHeaders(headers, extra);
  const idx = [...FIELDS.map((f) => cols[f.key]), ...extraCols];
  return [[...HEADER_ROW, ...unknown], ...body.map((r) => idx.map((i) => cell(r, i)))];
}

/**
 * 貼上的列（照 HEADER_ROW 的順序）排到分頁的標題順序。分頁少了某個有資料的欄位，就加在標題最右邊。
 * 回傳 { header, rows }
 */
export function alignRows(pending, header, extra = {}) {
  const head = header?.length ? [...header] : [...HEADER_ROW];
  const { cols } = mapHeaders(head, extra);
  const at = {};
  FIELDS.forEach((f, i) => {
    if (f.key in cols) at[i] = cols[f.key];
    else if (pending.some((r) => String(r[i] ?? '') !== '')) { head.push(f.label); at[i] = head.length - 1; }
  });
  const rows = pending.map((r) => {
    const out = Array(head.length).fill('');
    for (const [i, c] of Object.entries(at)) out[c] = r[i] ?? '';
    return out;
  });
  return { header: head, rows };
}

/** 數量：抓第一個整數；空白當 1（一般一列就是買一個） */
export function normQty(v) {
  const m = String(v ?? '').replace(/,/g, '').match(/\d+/);
  if (!m) return 1;
  return Math.max(0, Number(m[0]));
}

/**
 * 圖片：只收網址（https://…），文字裡夾著網址也抓得出來（例如 =IMAGE("https://…")）。
 * 試算表一格最多 5 萬字，圖片本身（base64）塞不下也拖慢同步，所以不收；小張的 data:image 例外。
 */
export function normImage(v) {
  const s = String(v ?? '').trim();
  if (/^data:image\/[a-z+]+;base64,/i.test(s)) return s;
  return s.match(/https?:\/\/[^\s"')]+/i)?.[0] ?? '';
}

/** 放大看的圖：蝦皮的圖片網址（susercontent.com、shopee.tw、shopeesz.com）結尾 _tn 是縮圖，拿掉就是原圖；其他的（自己拍的、別的網站）照原樣 */
export const fullImage = (url) => (/^https?:\/\/[^/]*(susercontent\.com|shopee\.tw|shopeesz\.com)\//.test(url) ? url.replace(/_tn(?=$|[?#])/, '') : url);

/** 同一次撈取：latest 往前 RUN_GAP_MS 內的 run */
export const sameRun = (latest, run) => runTime(latest) - runTime(run) <= RUN_GAP_MS;

/**
 * 分頁的每一列 → 一列一個物件（parseSheet 和 js/order-log.js 的壓縮共用，兩邊認的欄位、撈取時間才會一樣）。
 * 回傳 { cols, unknown, missing, rows: 有資料的列（原樣）, parsed: 跟 rows 一一對應（缺必要欄位時是 []） }
 */
export function readLines(values, { extra = {}, today = '' } = {}) {
  const [headers = [], ...body] = values ?? [];
  const { cols, extraCols, unknown, missing } = mapHeaders(headers, extra);
  const rows = body.filter(hasData);
  if (missing.length) return { cols, unknown, missing, rows, parsed: [] };
  const parsed = rows.map((r) => {
    const line = { fetched_at: cell(r, cols.fetched_at) };
    for (const f of FIELDS) if (f.key !== 'fetched_at') line[f.key] = cell(r, cols[f.key]);
    line.qty = normQty(line.qty);
    line.ship_by = normDate(line.ship_by, today);
    line.image = normImage(line.image);
    line.extra = {};
    extraCols.forEach((i, j) => { if (cell(r, i)) line.extra[unknown[j]] = cell(r, i); });
    line.run = line.fetched_at ? normRun(line.fetched_at, today) : '';
    return line;
  });
  return { cols, unknown, missing, rows, parsed };
}

/**
 * 「訂單紀錄」分頁（二維陣列，第一列是標題；AI agent 每次撈完接在最下面）→ 現在要出的商品＋以前撈到過、現在不在的訂單。
 * 回傳 { lines, past, fetchedAt, shops, batches, rows, unknown, missing }：
 *   lines     每個賣場最新一次撈取的商品（同一筆訂單同一個商品寫兩次只算一次，後面的蓋前面的）
 *   past      以前撈到過、最新一次沒有的訂單：[{ order_no, shop, last: 最後一次撈到的時間, lines }]（出貨、取消，或被改了狀態）
 *   fetchedAt 最新一次的撈取時間（原樣）；shops 每個賣場最新一次 [{ shop（沒寫的是 ''）, day, run, fetchedAt }]
 *   rows      有資料的列數（不含標題）
 */
export function parseSheet(values, { extra = {}, today = '' } = {}) {
  const { unknown, missing, rows, parsed } = readLines(values, { extra, today });
  const empty = { lines: [], past: [], fetchedAt: '', shops: [], rows: rows.length, unknown, missing };
  if (missing.length) return empty;

  // 每個賣場只看它最新的一次撈取（某個賣場今天沒撈成，還是看得到它上一次的；很久沒撈的「不是今天的」提醒會一直在）。
  // 還沒有「賣場」欄時的舊資料：有寫賣場的撈得比它新，就是被取代了。沒寫撈取時間的列（例如自己手動加的）一律算進去
  const byShop = new Map(); // 賣場 → { shop, run: 最新一次 }
  for (const l of parsed) {
    if (l.run && !(l.run <= (byShop.get(l.shop)?.run ?? ''))) byShop.set(l.shop, { shop: l.shop, run: l.run });
  }
  const named = [...byShop.values()].filter((s) => s.shop);
  for (const s of [...byShop.values()]) if (!s.shop && named.some((n) => n.run > s.run)) byShop.delete('');
  const inLatest = (l) => { const s = byShop.get(l.shop); return !!s && sameRun(s.run, l.run); };
  const isCurrent = (l) => !l.run || inLatest(l);
  const shops = [...byShop.values()].map((s) => ({ ...s, day: s.run.slice(0, 10), fetchedAt: '' }));
  const shopOf = new Map(shops.map((s) => [s.shop, s]));
  for (const l of parsed) { // 每個賣場最新一次裡最晚的撈取時間（原樣，顯示用）
    const s = l.run && inLatest(l) && shopOf.get(l.shop);
    if (s && l.fetched_at > s.fetchedAt) s.fetchedAt = l.fetched_at;
  }
  const fetchedAt = shops.reduce((m, s) => (s.fetchedAt > m ? s.fetchedAt : m), '');

  const dedupe = (list) => { // 同一筆訂單同一個商品只留一列（後面的蓋前面的）
    const byKey = new Map();
    for (const l of list) {
      if (!l.order_no || !l.product) continue; // 只有撈取時間的列：代表「撈過、沒有待出貨」
      const { run, ...line } = l;
      byKey.set(lineKey(line), line);
    }
    return [...byKey.values()];
  };
  const lines = dedupe(parsed.filter(isCurrent));

  // 以前撈到過、現在不在的訂單：每筆用它最後一次撈到的那幾列
  const open = new Set(lines.map((l) => l.order_no));
  const gone = new Map(); // 訂單 → 它所有的列（Map.groupBy 舊的 Safari 沒有）
  for (const l of parsed) {
    if (!l.order_no || !l.run || open.has(l.order_no)) continue;
    if (!gone.has(l.order_no)) gone.set(l.order_no, []);
    gone.get(l.order_no).push(l);
  }
  const past = [...gone].map(([order_no, list]) => {
    const last = list.reduce((m, l) => (l.run > m ? l.run : m), '');
    const mine = list.filter((l) => sameRun(last, l.run));
    return { order_no, shop: mine[0].shop, last, lines: dedupe(mine) };
  }).filter((p) => p.lines.length);
  return { lines, past, fetchedAt, shops, rows: rows.length, unknown, missing };
}

/**
 * 貼上的文字（從試算表、Excel 複製，或 CSV）→ 二維陣列。有 tab 就用 tab 切，不然當 CSV（支援雙引號）。
 */
export function parseDelimited(text) {
  const src = String(text ?? '').replace(/\r\n?/g, '\n').replace(/\n+$/, '');
  if (!src.trim()) return [];
  const sep = src.split('\n')[0].includes('\t') ? '\t' : ',';
  const rows = [];
  let row = [];
  let cur = '';
  let quoted = false;
  for (let i = 0; i < src.length; i++) {
    const c = src[i];
    if (quoted) {
      if (c === '"' && src[i + 1] === '"') { cur += '"'; i++; } else if (c === '"') quoted = false; else cur += c;
    } else if (c === '"' && cur === '') quoted = true;
    else if (c === sep) { row.push(cur); cur = ''; }
    else if (c === '\n') { row.push(cur); rows.push(row); row = []; cur = ''; }
    else cur += c;
  }
  row.push(cur);
  rows.push(row);
  return rows.map((r) => r.map((c) => c.trim()));
}
