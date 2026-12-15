// 待出貨清單的規則：把試算表分頁（AI agent 每天寫進來的）讀成「一列一個商品」，再整理成揀貨單、訂單清單。
// 純函式、不碰畫面，測試在 test/orders.test.mjs。
//
// 彈性的地方：
// - 欄位依「標題名稱」對應，不看順序；每個欄位認得好幾種寫法（ALIASES），使用者也可以在設定頁加自己的寫法。
// - 認不得的欄位不會丟掉，留在 line.extra（之後要做新功能時拿得到）。
// - AI agent 可以每天「清掉重寫」，也可以「一直往下加」：有「撈取時間」欄的話只看最新那一天的。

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

const pad = (n) => String(n).padStart(2, '0');

/**
 * 日期 → 'YYYY-MM-DD'。認得 2026-12-15、2026/12/15、2026年12月15日、12/15（今年）、後面接時間的也可以。
 * 認不得就原樣回傳（不丟掉）。
 */
export function normDate(s, today = '') {
  const t = String(s ?? '').trim();
  if (!t) return '';
  let m = t.match(/^(\d{4})\s*[-/.年]\s*(\d{1,2})\s*[-/.月]\s*(\d{1,2})/);
  if (m) return `${m[1]}-${pad(m[2])}-${pad(m[3])}`;
  m = t.match(/^(\d{1,2})\s*[/月]\s*(\d{1,2})(?!\d)/);
  if (m && today) return `${today.slice(0, 4)}-${pad(m[1])}-${pad(m[2])}`;
  return t;
}

const isDate = (s) => /^\d{4}-\d{2}-\d{2}$/.test(s);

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

/**
 * 同一個商品（揀貨合併、記儲位用的鍵）：蝦皮的選項ID 最穩（每個規格一個、不會因為改名變掉）；
 * 沒有的話用貨號（選項貨號優先），都沒有就用「名稱＋規格」。之後自己的商品集合也用這個鍵對。
 */
export const itemKey = (line) => itemKeys(line)[0];

/**
 * 一列能認的所有身分：選項ID、貨號、名稱｜規格（照這個順序，第一個就是 itemKey）。
 * 對應商品時全部記下來、比對時任何一個對上就算：AI agent 寫的有選項ID、自己貼的蝦皮匯出檔沒有，兩種都對得到
 */
/** 這一列對到的商品資訊（index：蝦皮商品鍵 → 資訊，例如 shopeeIndex）：任何一個身分對上就算 */
export const infoOf = (line, index) => itemKeys(line).map((k) => index[k] ?? (index.get ? index.get(k) : undefined)).find(Boolean);

/** 揀貨單上這一列是哪一個（pickList 的 key）：對到商品的用商品（兩個賣場、好幾個身分合成一列），沒對到的用 itemKey */
export const pickKeyOf = (line, products, info = infoOf(line, products)) => (info?.productId ? `prod:${info.productId}` : itemKey(line));

/**
 * 對到自己的商品時，畫面要的欄位（揀貨單、訂單頁共用，見 docs/decisions.md 9b）：
 * name 自己的商品名稱（大字寫這個）、productId、image 自己的照片優先，沒有才用蝦皮的（fallback）
 */
export const ownFields = (info, fallbackImage = '') => ({ name: info?.label ?? '', productId: info?.productId ?? null, image: info?.image || fallbackImage });

/**
 * 蝦皮那邊的說明：規格、貨號（跟規格一樣就不寫）。name 有值（對到自己的商品）時大字寫自己的名稱，
 * 這裡寫「蝦皮：名稱（規格 · 貨號）」；沒對到就只寫「規格 · 貨號」（名稱已經是大字）
 */
export function shopeeSub({ product, variant, sku, name }) {
  const detail = [variant, sku && sku !== variant ? `貨號 ${sku}` : ''].filter(Boolean).join(' · ');
  return name ? `蝦皮：${product}${detail ? `（${detail}）` : ''}` : detail;
}

export function itemKeys(line) {
  const sku = line.option_sku || line.sku;
  return [line.option_id && `opt:${line.option_id}`, sku && `sku:${sku}`, `${line.product}｜${line.variant}`].filter(Boolean);
}

/** 商品鍵 → 給人看的「貨號／ID」：sku:X → X、opt:X → 選項 X、名稱＋規格的 → 空白 */
export function keyLabel(key) {
  if (key.startsWith('sku:')) return key.slice(4);
  if (key.startsWith('opt:')) return `選項 ${key.slice(4)}`;
  return '';
}

/** 蝦皮商品（pickList 的一列）的小字：規格 · 貨號（沒有貨號就用鍵） */
export const pickSub = (p) => [p.variant, p.sku || keyLabel(p.key)].filter(Boolean).join(' · ');

/** 賣場名稱（舊資料沒有「賣場」欄的顯示成「沒寫賣場」） */
/**
 * 畫面上的賣場名稱：沒寫的叫「沒寫賣場」；蝦皮賣場名常常是「店名｜介紹｜介紹」，只留第一段
 * （「英倫風情小舖 Royal Windsor｜英國進口生活選品｜…」→「英倫風情小舖 Royal Windsor」）。篩選、比對還是用完整名稱
 */
export const shopLabel = (shop) => (shop ? shop.split(/[｜|]/)[0].trim() || shop : '沒寫賣場');

/** 貨到付款：包裹上要收錢，訂單卡標出來 */
export const isCOD = (payment) => /貨到付款|\bcod\b/i.test(payment ?? '');

/** 訂單裡的某個商品（揀貨打勾的單位） */
export const lineKey = (line) => `${line.order_no}#${itemKey(line)}`;

/** 存在 marks 表的鍵：揀好了 pick:<lineKey>、包好了 pack:<訂單編號> */
export const pickMark = (lk) => `pick:${lk}`;
export const packMark = (orderNo) => `pack:${orderNo}`;
/** 不在清單上的訂單，使用者確認「取消了」（不扣庫存） */
export const voidMark = (orderNo) => `void:${orderNo}`;
/** 不在清單上的訂單，使用者確認「早就寄出了」、不扣庫存（剛開始用、以前出的貨庫存早就算過了） */
export const sentMark = (orderNo) => `sent:${orderNo}`;
/** 這筆訂單在進行中的揀貨批次裡（js/batch.js） */
export const batchMark = (orderNo) => `batch:${orderNo}`;

/** 撈取時間 → 'YYYY-MM-DD HH:MM'（沒寫時間當 00:00）。認不得回傳 '' */
export function normRun(s, today = '') {
  const day = normDate(s, today);
  if (!isDate(day)) return '';
  const t = String(s).match(/(\d{1,2}):(\d{2})/);
  return `${day} ${t ? `${pad(t[1])}:${t[2]}` : '00:00'}`;
}
/** 撈取時間（'YYYY-MM-DD HH:MM'，台灣時間）→ 毫秒。照台灣時間算，不管瀏覽器在哪個時區 */
const runTime = (run) => Date.parse(`${run.replace(' ', 'T')}+08:00`);
/** 同一次撈取：AI agent 一頁一頁寫，撈取時間可能差幾分鐘。latest 往前這麼多分鐘內的 run 都算同一次 */
const RUN_GAP_MS = 30 * 60000;
const sameRun = (latest, run) => runTime(latest) - runTime(run) <= RUN_GAP_MS;

/**
 * 「訂單紀錄」分頁（二維陣列，第一列是標題；AI agent 每次撈完接在最下面）→ 現在要出的商品＋以前撈到過、現在不在的訂單。
 * 回傳 { lines, past, fetchedAt, shops, batches, rows, unknown, missing }：
 *   lines     每個賣場最新一次撈取的商品（同一筆訂單同一個商品寫兩次只算一次，後面的蓋前面的）
 *   past      以前撈到過、最新一次沒有的訂單：[{ order_no, shop, last: 最後一次撈到的時間, lines }]（出貨、取消，或被改了狀態）
 *   fetchedAt 最新一次的撈取時間（原樣）；shops 每個賣場最新一次 [{ shop（沒寫的是 ''）, day, run, fetchedAt }]
 *   rows      有資料的列數（不含標題）
 */
export function parseSheet(values, { extra = {}, today = '' } = {}) {
  const [headers = [], ...body] = values ?? [];
  const { cols, extraCols, unknown, missing } = mapHeaders(headers, extra);
  const rows = body.filter(hasData);
  const empty = { lines: [], past: [], fetchedAt: '', shops: [], rows: rows.length, unknown, missing };
  if (missing.length) return empty;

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

/** 'A-2' < 'A-10'；空的排最後 */
const naturalCmp = (a, b) => (!a && b ? 1 : a && !b ? -1 : String(a).localeCompare(String(b), 'zh-Hant', { numeric: true }));

/** 期限 → 'late' 已經過了、'today' 今天、'' 還有時間或沒寫 */
export function urgency(shipBy, today) {
  if (!isDate(shipBy) || !today) return '';
  return shipBy < today ? 'late' : shipBy === today ? 'today' : '';
}

/** 還沒包的訂單的商品（包好了就不用再揀） */
export const openLines = (lines, marks) => lines.filter((l) => !marks.has(packMark(l.order_no)));

/**
 * 揀貨批次把清單分成三份（一次走完）：batch 這批的商品（還沒包的）、next 新進來的（還要揀、但不在這批，等下一批）、
 * missing 這批有、但已經不在清單上的訂單編號（可能被取消了）；toPick 還要揀的訂單編號（還沒包、還有商品沒揀）。
 * 沒有進行中的批次時 batchOrders 給空的：next 就是全部還要揀的。batchOrders：Set
 */
export function batchSplit(lines, marks, batchOrders) {
  const batch = [];
  const rest = [];
  const present = new Set();
  const toPick = new Set();
  for (const l of lines) {
    present.add(l.order_no);
    if (marks.has(packMark(l.order_no))) continue;
    if (!marks.has(pickMark(lineKey(l)))) toPick.add(l.order_no);
    (batchOrders.has(l.order_no) ? batch : rest).push(l);
  }
  return {
    batch,
    next: rest.filter((l) => toPick.has(l.order_no)),
    missing: [...batchOrders].filter((o) => !present.has(o)),
    toPick,
  };
}

/** 還要揀的訂單編號：還沒包、而且還有商品沒揀（揀完沒包的在訂單頁等著包，不用再揀） */
export const ordersToPick = (lines, marks) => batchSplit(lines, marks, new Set()).toPick;

/** 下一個批號：每天從 1 開始。seq 是上一批記下的 'YYYY-MM-DD:N'（settings batch.seq） → { no: 'YYYY-MM-DD 第 N 批', seq } */
export function nextBatchNo(seq, today) {
  const [day, n] = String(seq ?? '').split(':');
  const next = day === today ? Number(n || 0) + 1 : 1;
  return { no: `${today} 第 ${next} 批`, seq: `${today}:${next}` };
}

/**
 * 一批的數字（結束視窗、揀貨紀錄共用）：訂單數、件數都只算還在清單上的；gone 是這批有但清單上沒有的。
 * batchOrders：Set；回傳 { orders, units, picked, unfinished: [訂單編號], gone: [訂單編號] }
 */
export function batchStats(batchOrders, lines, marks) {
  const mine = lines.filter((l) => batchOrders.has(l.order_no));
  const s = summary(pickList(mine, { marks }), []);
  const present = new Set(mine.map((l) => l.order_no));
  return { orders: present.size, units: s.units, picked: s.pickedUnits, unfinished: [...ordersToPick(mine, marks)], gone: [...batchOrders].filter((o) => !present.has(o)) };
}

/** 「揀貨紀錄」的一列（照 PICK_LOG_TAB.header）。b：{ no, started_at, orders: Set }；end：結束時間（台灣時間字串） */
export function batchLogRow(b, stats, end) {
  return [b.no, b.started_at, end, stats.orders, stats.units, stats.picked, stats.unfinished.join(' '), stats.gone.join(' '), [...b.orders].join(' ')];
}

/** 今天（含已經過期）要出的 */
export const dueBy = (line, today) => urgency(line.ship_by, today) !== '';

/**
 * 揀貨單：同一個商品合在一起，照儲位（再照名稱）排。對到同一個自己的商品的（例如兩個賣場各自的選項ID）也合成一列。
 * products：{ 蝦皮商品鍵: { location, note, image, productId } }（一列的任何一個身分對上就算）；marks：已經打勾的鍵（Set）。打勾用每列的 lineKeys。
 * 每列的 keys：這一列所有的身分（對應商品時全部記下來）
 */
export function pickList(lines, { products = {}, marks = new Set() } = {}) {
  const groups = new Map();
  for (const l of lines) {
    const keys = itemKeys(l);
    const info = infoOf(l, products);
    const gk = pickKeyOf(l, products, info);
    const g = groups.get(gk) ?? { key: gk, info, keys: new Set(), product: l.product, variant: l.variant, sku: l.option_sku || l.sku, product_id: '', image: '', qty: 0, orders: new Set(), shops: new Map(), lineKeys: [], pickedQty: 0 };
    if (!g.image) g.image = l.image;
    for (const x of keys) g.keys.add(x);
    if (!g.product_id) g.product_id = l.product_id ?? '';
    g.qty += l.qty;
    g.orders.add(l.order_no);
    if (l.shop) g.shops.set(l.shop, (g.shops.get(l.shop) ?? 0) + l.qty);
    g.lineKeys.push(lineKey(l));
    if (marks.has(pickMark(lineKey(l)))) g.pickedQty += l.qty;
    groups.set(gk, g);
  }
  return [...groups.values()].map(({ info, ...g }) => ({
    ...g,
    keys: [...g.keys],
    orders: g.orders.size,
    shops: [...g.shops], // [[賣場, 件數]]：好幾個賣場時揀貨單標出來
    mapped: !!info, // 有對到自己的商品
    ...ownFields(info, g.image),
    available: info?.available ?? null, // 可以出的件數（對到商品才有）
    lowStock: info?.available > 0 && info.available < g.qty, // 有庫存但比要拿的少（0 件的在 pickGroups 的「沒有庫存」那段）
    location: info?.location ?? '',
    productNote: info?.note ?? '',
    picked: g.lineKeys.every((lk) => marks.has(pickMark(lk))),
  })).sort((a, b) => naturalCmp(a.location, b.location) || naturalCmp(a.name || a.product, b.name || b.product) || naturalCmp(a.variant, b.variant)); // 照畫面上寫的名稱排
}

const ORDER_LEVEL = FIELDS.filter((f) => f.order).map((f) => f.key);

/** 訂單清單：一筆訂單一張卡。還沒包的在前，再照期限、訂單編號 */
export function orderList(lines, { marks = new Set(), today = '' } = {}) {
  const groups = new Map();
  for (const l of lines) {
    const o = groups.get(l.order_no) ?? { order_no: l.order_no, ship_by: l.ship_by, items: [], units: 0 };
    o.items.push({ ...l, picked: marks.has(pickMark(lineKey(l))) });
    o.units += l.qty;
    for (const k of ORDER_LEVEL) if (!o[k] && l[k]) o[k] = l[k]; // 訂單層的欄位：AI agent 每列都重複填，但只要有一列有就用
    if (isDate(l.ship_by) && (!isDate(o.ship_by) || l.ship_by < o.ship_by)) o.ship_by = l.ship_by;
    groups.set(l.order_no, o);
  }
  return [...groups.values()].map((o) => ({
    ...o,
    cod: isCOD(o.payment),
    packed: marks.has(packMark(o.order_no)),
    picked: o.items.every((i) => i.picked),
    urgency: urgency(o.ship_by, today),
  })).sort((a, b) => Number(a.packed) - Number(b.packed) || naturalCmp(isDate(a.ship_by) ? a.ship_by : '', isDate(b.ship_by) ? b.ship_by : '') || naturalCmp(a.order_no, b.order_no));
}

/**
 * 訂單的快速篩選。要加新的就在這裡加一筆（id 不要改，記在這台電腦上）。
 * 物流方式是依清單上出現的值自動長出來的（carrier:<名稱>）。
 */
export const ORDER_FILTERS = [
  { id: 'all', label: '全部', test: () => true },
  { id: 'due', label: '今天要出', test: (o) => o.urgency !== '' }, // 含已經過期的
  { id: 'late', label: '過期', test: (o) => o.urgency === 'late' },
  { id: 'cod', label: '貨到付款', test: (o) => o.cod },
  { id: 'multi', label: '多件', test: (o) => o.units > 1 },
  { id: 'note', label: '有備註', test: (o) => !!(o.note || o.seller_note) },
];

/** 依清單上出現的值自動長出來的篩選（id 是 前綴＋值）。之後要「依買家」「依付款方式」就在這裡加一筆 */
const DYNAMIC_FILTERS = [{ prefix: 'carrier:', field: 'carrier' }]; // 賣場用頁面最上面的小分頁切
const valueFilter = ({ prefix, field }, value) => ({ id: prefix + value, label: value, test: (o) => o[field] === value });

/** id → 篩選；認不得的回傳 null（當成全部） */
export function resolveFilter(id) {
  const fixed = ORDER_FILTERS.find((f) => f.id === id);
  if (fixed) return fixed;
  const d = DYNAMIC_FILTERS.find((x) => id?.startsWith(x.prefix));
  return d ? valueFilter(d, id.slice(d.prefix.length)) : null;
}

/**
 * 篩選膠囊：[{ id, label, count }]。固定的在前，動態的照筆數多到少排在後面（只有一種值的不列：跟不篩選一樣）。
 * 不列「全部」（訂單頁的範圍已經有「全部」，膠囊再點一次就取消）。沒有符合的不列；目前選的例外（選的那個變 0 筆、甚至值已經不在清單上，也要看得到才能取消）。
 */
export function quickFilters(orders, active = 'all') {
  const counted = (f) => ({ id: f.id, label: f.label, count: orders.filter(f.test).length });
  const dynamic = DYNAMIC_FILTERS.flatMap((d) => {
    const values = [...new Set(orders.map((o) => o[d.field]).filter(Boolean))];
    return values.length < 2 ? [] : values.map((v) => counted(valueFilter(d, v))).sort((x, y) => y.count - x.count);
  });
  const list = [...ORDER_FILTERS.map(counted), ...dynamic];
  const missing = !list.some((f) => f.id === active) && resolveFilter(active);
  if (missing) list.push(counted(missing));
  return list.filter((f) => f.id !== 'all' && (f.id === active || f.count > 0));
}

/** 套用篩選；認不得的 id 當成全部 */
export function applyFilter(orders, id) {
  const f = resolveFilter(id);
  return f ? orders.filter(f.test) : orders;
}

/** 這筆訂單是哪天的（'YYYY-MM-DD'）：下單時間，沒有的話撈取時間（清單上的是最新一次撈到的那天，只是大概）。都沒有回傳 '' */
export const orderDay = (o) => o.items.map((i) => normDate(i.ordered_at) || normDate(i.fetched_at)).find(Boolean) ?? '';

/** day（'YYYY-MM-DD'）加 n 天（負的往前） */
export const shiftDay = (day, n) => new Date(Date.parse(`${day}T00:00:00Z`) + n * 86400000).toISOString().slice(0, 10);

/**
 * 每個商品賣了多少：Map 商品 id → { recent: 最近 days 天的件數, recentOrders, total: 讀到的訂單裡全部的件數, totalOrders, since: 讀到的最早一天 }。
 * 從訂單總覽（allOrders，要給 products，商品才有 productId）算，取消的不算。一筆訂單照它的下單時間算哪天賣的，
 * 沒有下單時間用撈取時間（清單上的是最新一次撈到的那天，只是大概）。訂單紀錄只讀最後一段（約兩個月），total 只到那裡。
 * 商品列表的「快賣完」和商品詳細都用這個，兩邊才會一樣
 */
export function salesByProduct(orders, { today, days = 30 } = {}) {
  const from = shiftDay(today, -days);
  const out = new Map();
  for (const o of orders) {
    if (o.state === 'cancelled') continue;
    const day = orderDay(o);
    const byProduct = new Map();
    for (const i of o.items) if (i.productId) byProduct.set(i.productId, (byProduct.get(i.productId) ?? 0) + i.qty);
    for (const [id, units] of byProduct) {
      const x = out.get(id) ?? { recent: 0, recentOrders: 0, total: 0, totalOrders: 0, since: '' };
      x.total += units;
      x.totalOrders++;
      if (day && (!x.since || day < x.since)) x.since = day;
      if (day >= from) { x.recent += units; x.recentOrders++; }
      out.set(id, x);
    }
  }
  return out;
}

/** 每個商品最近 30 天賣了幾件：Map 商品 id → 件數（商品列表、統計頁的「快賣完」「賣不動」，給 inventory.productRows） */
export const recentSold = (orders, today) => new Map([...salesByProduct(orders, { today })].map(([id, x]) => [id, x.recent]));

/** 件數加總（揀貨單的列、分段、訂單的商品） */
export const unitsOf = (list) => list.reduce((n, x) => n + (x.qty || 0), 0);

/**
 * 揀貨單照地點分段（pickList 的列，已經照地點排好）：[{ key, label, items, units }]。
 * 有地點的照原本順序；沒地點的放最後兩段：「沒有庫存」（對到商品但沒有可以出的批）、「還沒對應」（不知道放哪）
 */
export function pickGroups(picks) {
  const byLoc = new Map();
  const noStock = [];
  const unmapped = [];
  for (const p of picks) {
    if (!p.location) (p.mapped ? noStock : unmapped).push(p);
    else if (byLoc.has(p.location)) byLoc.get(p.location).push(p);
    else byLoc.set(p.location, [p]);
  }
  return [
    ...[...byLoc].map(([loc, items]) => ({ key: `loc:${loc}`, label: loc, items })),
    { key: 'no-stock', label: '沒有庫存（找不到放哪）', items: noStock },
    { key: 'unmapped', label: '還沒對應（不知道放哪）', items: unmapped },
  ].filter((g) => g.items.length).map((g) => ({ ...g, units: unitsOf(g.items) }));
}

/** 數字摘要：幾筆訂單、幾種商品、幾件、揀好幾種、包好幾筆 */
export function summary(picks, orders) {
  return {
    orders: orders.length,
    items: picks.length,
    units: unitsOf(picks),
    pickedItems: picks.filter((p) => p.picked).length,
    pickedUnits: picks.reduce((n, p) => n + p.pickedQty, 0),
    packed: orders.filter((o) => o.packed).length,
  };
}

/** marks 的鍵 → { kind: 'pick' | 'pack' | 'batch', order: 訂單編號 }（格式見 pickMark／packMark／batchMark） */
export function parseMark(key) {
  const i = key.indexOf(':');
  const [kind, rest] = [key.slice(0, i), key.slice(i + 1)];
  return { kind, order: kind === 'pick' ? rest.split('#')[0] : rest };
}

/**
 * 出貨了的訂單：不在清單上、而且離開清單（lastSeen：訂單 → 最後一次撈到的時間，parseSheet 的 past）和最後一次打勾都超過 graceDays 天
 * （AI agent 偶爾漏撈一筆時不會誤判）。按了「取消了」的（void）留 VOID_DAYS 天，訂單總覽才看得出是取消的。
 * 回傳 { log: [{ order_no, at }] 有「包好了」的（要寫進包貨紀錄）, remove: [這些訂單的所有勾選鍵] }。
 * 清單是空的時候什麼都不做（可能只是還沒讀到）。
 */
const VOID_DAYS = 30;
export function shippedOrders(marks, lines, today, graceDays = 3, lastSeen = {}) {
  if (!lines.length || !isDate(today)) return { log: [], remove: [] };
  const live = new Set(lines.map((l) => l.order_no));
  const byOrder = new Map();
  for (const m of marks) {
    const { kind, order } = parseMark(m.key);
    if (live.has(order)) continue;
    const g = byOrder.get(order) ?? { keys: [], pack: null, void: false, last: String(lastSeen[order] ?? '') };
    g.keys.push(m.key);
    if (kind === 'pack') g.pack = m.at;
    if (kind === 'void') g.void = true;
    if (String(m.at) > g.last) g.last = String(m.at);
    byOrder.set(order, g);
  }
  const done = [...byOrder].filter(([, g]) => g.last.slice(0, 10) < shiftDay(today, -(g.void ? VOID_DAYS : graceDays)));
  return {
    log: done.filter(([, g]) => g.pack).map(([order_no, g]) => ({ order_no, at: g.pack })),
    remove: done.flatMap(([, g]) => g.keys),
  };
}

/** 'YYYY-MM-DD HH:MM:SS'（UTC，db.nowSQL）→ 'YYYY-MM-DD HH:MM' 當地時間（預設台灣 +8） */
export function localTime(utc, offsetMinutes = 480) {
  const t = Date.parse(`${String(utc).replace(' ', 'T')}Z`);
  if (Number.isNaN(t)) return String(utc ?? '');
  return new Date(t + offsetMinutes * 60000).toISOString().slice(0, 16).replace('T', ' ');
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

/** 給 AI agent 的指令（使用者複製貼到 AI agent 的排程任務裡）。只有格式說明，不含任何資料。 */
/** 撈取時間的預設（設定頁「AI agent 什麼時候撈」沒設過的話） */
export const DEFAULT_TIMES = ['09:00'];

/** 文字（09:00、9:30、21:00…，逗號、空白、換行分開）→ 排好、去重的 'HH:MM'。認不得的丟掉 */
export function parseTimes(text) {
  const out = new Set();
  for (const m of String(text ?? '').matchAll(/(\d{1,2})[:：](\d{2})/g)) {
    const [h, mi] = [Number(m[1]), Number(m[2])];
    if (h < 24 && mi < 60) out.add(`${pad(h)}:${pad(mi)}`);
  }
  return [...out].sort();
}

/** 排了撈取時間，那一次過了這麼久還沒進來才提醒（AI agent 跑一次要一點時間） */
const LATE_MS = 60 * 60000;

/**
 * 照排的撈取時間，最近一次「應該已經進來」的是哪一次：now 往前 LATE_MS 以前、最晚的那個排定時間（台灣時間，可能是昨天的）。
 * run（這個賣場最新一次撈取，'YYYY-MM-DD HH:MM'）比它早，就是那一次沒進來：回傳那一次 'YYYY-MM-DD HH:MM'；有進來或沒排時間回傳 ''
 */
export function missedRun(run, times, now = new Date()) {
  if (!times.length) return '';
  const due = now.getTime() - LATE_MS;
  const today = localTime(new Date(due).toISOString().slice(0, 19).replace('T', ' ')).slice(0, 10);
  const yesterday = localTime(new Date(due - 86400000).toISOString().slice(0, 19).replace('T', ' ')).slice(0, 10);
  const slot = [yesterday, today].flatMap((d) => times.map((t) => `${d} ${t}`)).filter((x) => runTime(x) <= due).at(-1);
  return slot && (!run || runTime(run) < runTime(slot) - RUN_GAP_MS) ? slot : '';
}

/** 給 AI agent 的指令的版本：指令的步驟改了就加一（只改時間、網址不用），網站會提醒還沒重新複製的人（history.promptOutdated） */
export const AGENT_PROMPT_VERSION = 2;

export function agentPrompt({ sheetUrl = '<試算表網址>', archiveTab, times = DEFAULT_TIMES }) {
  return `每天 ${times.join('、')} 幫我做這件事${times.length > 1 ? '（每個時間各做一次，每次都照下面做）' : ''}：

1. 到蝦皮賣家中心「我的銷售 → 待出貨」，「訂單狀態」選「全部」（待處理和已處理都要），撈出所有訂單（每一頁都要看完）。
   撈完先核對筆數：「待處理」「已處理」旁邊寫的筆數，要跟你撈到的對得上（蝦皮的「全部」清單有時候會少顯示幾筆）。看不到筆數就跳過核對、照常寫。
   - 對不上：點進「待處理」底下的各個分組（例如「建議今天內出貨」「建議明天內出貨」），「已處理」有分組也一樣，用訂單編號一筆一筆跟你撈到的比，把少的補進來。
   - 補完還是對不上：這個賣場這次整批都不要寫（少寫一筆，網站會以為那筆寄出或取消了），回報差幾筆、是哪個分組。
   有好幾個賣場的話，每個賣場各做一次第 1～4 步。
2. 打開這份 Google 試算表：${sheetUrl}
   找到「${archiveTab}」分頁。第一列是標題，不要改。
3. 把這次撈到的資料接在「${archiveTab}」的最下面（從第一個空白列開始寫）：
   - **不要清掉、不要改、不要刪**上面任何一列（這是永久的紀錄，網站自己會看最新一次撈的是哪些）
   - 一筆訂單裡的「每一個商品規格」寫一列（同一筆訂單有 3 種規格就寫 3 列，訂單資料每列都重複填）
   - 欄位照第一列的標題填，拿不到的留空白。要填的欄位：
     ${HEADER_ROW.join('、')}
     第一列少了哪一欄，就把那一欄的標題加在第一列最右邊再填（不要改已經有的標題、不要調順序）
   - 撈取時間：這次撈取的時間，格式 2026-12-15 09:00，這次寫的每一列都填一樣的
   - 賣場：這個蝦皮賣場的名稱（賣家中心左上角），每一列都要填
   - 狀態：這筆訂單在「待出貨」裡是「待處理」還是「已處理」
   - 選項ID：一定要填（商品規格的 ID），照原樣寫，不要變成科學記號（例如 2.06912E+11）；商品ID、物流單號、訂單編號也一樣
   - 訂單連結：打開這筆訂單時瀏覽器網址列的網址（拿不到就留空白）
   - 日期用 2026/12/16 或 2026/12/16 20:52 這種格式
   - 商品圖片：選項的圖片網址（https:// 開頭那串），只要網址，不要貼圖片、不要用 =IMAGE()
4. 如果這次沒有待出貨的訂單，還是要寫一列：只填「撈取時間」和「賣場」，其他空白（讓我知道你撈過、清單是空的）。
5. 完成後回報：每個賣場撈到幾筆訂單、寫了幾列；有從分組補回來的，說補了哪幾筆。`;
}

/** 不在清單上多久以內算「不見了、要確認」；超過就當作已經寄出 */
const GONE_HOURS = 48;
const ORDER_STATE_RANK = { open: 0, gone: 1, shipped: 2, cancelled: 2 };

/**
 * 訂單總覽：清單上的（state 'open'）＋以前撈到過、現在不在的（past）。不在的：
 *   'cancelled' 按了「取消了」、'shipped' 包好了（或按了「寄出了」、「全部當作寄出了」）或不見超過 GONE_HOURS、'gone' 其他（要使用者確認）。
 * 清單上的照 orderList 排在前面，再來要確認的、其他照最後一次撈到的時間新到舊
 */
export function allOrders({ lines, past }, { marks = new Set(), today = '', now = new Date(), products = null } = {}) {
  const own = (o) => (products ? { ...o, items: o.items.map((i) => { const info = infoOf(i, products); return info ? { ...i, ...ownFields(info, i.image) } : i; }) } : o);
  const open = orderList(lines, { marks, today }).map((o) => own({ ...o, state: 'open' }));
  const lastOf = new Map(past.map((p) => [p.order_no, p.last]));
  const hours = (run) => (now - runTime(run)) / 3600000;
  const gone = orderList(past.flatMap((p) => p.lines), { marks }).map((o) => {
    const last = lastOf.get(o.order_no);
    const state = marks.has(voidMark(o.order_no)) ? 'cancelled'
      : o.packed || marks.has(sentMark(o.order_no)) || hours(last) > GONE_HOURS ? 'shipped' : 'gone';
    return own({ ...o, state, last, urgency: '' });
  }).sort((a, b) => ORDER_STATE_RANK[a.state] - ORDER_STATE_RANK[b.state] || b.last.localeCompare(a.last));
  return [...open, ...gone];
}
