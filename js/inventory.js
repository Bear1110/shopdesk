// 商品與庫存的規則（純函式、不碰畫面和資料庫，測試在 test/inventory.test.mjs）。
//
// 模型（照業務、不做會計帳本）：
// - 商品：自己的商品集合（品牌、名稱、規格、狀態、標籤、拍賣價／商城價、預設成本、對到哪些蝦皮商品）
// - 庫存批（lot）：同一個商品可以有很多批：地點、數量、到期日、進貨日、進價、狀況、備註。總數＝各批相加
// - 每次改數量都有原因，另外記一列到試算表「庫存異動」（js/stock.js）；現在的數字不靠紀錄去算
// 狀況、原因、商品狀態、地點都是使用者可以自己加的清單（settings list.*，見 LIST_DEFAULTS）
import { daysBetween } from './time.js';
import { normBrand } from './keys.js';

/** 中文排序（建一次重複用） */
export const collator = new Intl.Collator('zh-Hant');

/** 可以自己加的清單和預設值（settings 的 list.<名稱>，一行一個） */
export const LIST_DEFAULTS = {
  status: ['在賣', '暫停', '不賣了'],
  condition: ['正常', '瑕疵', '過期', '待查'],
  reason: ['進貨', '盤點調整', '出貨', '報廢', '退貨', '移地點', '其他'],
  location: [],
};

/** 清單文字（一行一個或逗號分隔）→ 陣列，去重、去空白 */
export function parseList(text) {
  return [...new Set(String(text ?? '').split(/[\n,，、]/).map((s) => s.trim()).filter(Boolean))];
}

/** 標籤欄（逗號分隔）→ 陣列 */
export const tagsOf = (p) => parseList(p.tags);
/**
 * 對到的蝦皮商品鍵（keys.itemKeys）→ 陣列。一行一個（joinKeys）：名稱｜規格裡常常有逗號、頓號（「米色,45x30」），不能用 parseList 切。
 * 以前用逗號分隔：只在逗號後面像是下一個鍵（opt:、sku:、或含「｜」的名稱）時才切
 */
export const shopeeOf = (p) => [...new Set(String(p.shopee ?? '').split(/\n|,(?=\s*(?:opt:|sku:|[^,\n｜]*｜))/).map((s) => s.trim()).filter(Boolean))];
/** 蝦皮商品鍵 → 存的文字（一行一個） */
export const joinKeys = (keys) => [...new Set(keys)].join('\n');

/** 商品顯示名稱：品牌 名稱 規格 */
export const productLabel = (p) => [p.brand, p.name, p.spec].filter(Boolean).join(' ');
/** 不分規格的名稱：品牌 名稱 */
export const familyLabel = (p) => productLabel({ ...p, spec: '' });

const keyText = (s) => String(s ?? '').normalize('NFKC').toLowerCase().replace(/\s+/g, '');
/** 同一個商品的所有規格：品牌＋名稱一樣（不分大小寫、全半形、空白） */
export const familyKey = (p) => `${keyText(p.brand)}|${keyText(p.name)}`;
/** familyKey → 那些規格（照 products 的順序） */
export function families(products) {
  const out = new Map();
  for (const p of products) {
    const k = familyKey(p);
    if (!out.has(k)) out.set(k, []);
    out.get(k).push(p);
  }
  return out;
}

/** 要記歷史的價格欄位（db 的 prices 表）→ 畫面上的名稱 */
/**
 * 價格欄位：label 紀錄、商品詳細用；short 商品列表用；form 編輯視窗的標題；hint 編輯視窗的說明。
 * sell：賣價（拍賣、商城兩邊都在賣，一樣大、一樣顏色）；不是賣價的（成本）是自己看的，小一點、灰一點
 */
export const PRICE_FIELDS = {
  price_auction: { label: '拍賣價', short: '拍賣', form: '拍賣價（不開發票）', sell: true },
  price_mall: { label: '商城價', short: '商城', form: '商城價（開發票）', sell: true },
  cost: { label: '預設成本', form: '預設成本', hint: '進貨時自動帶入；每一批可以有自己的進價。', sell: false },
};
/** 賣價的欄位（拍賣價、商城價），照這個順序 */
export const SELL_FIELDS = Object.keys(PRICE_FIELDS).filter((f) => PRICE_FIELDS[f].sell);
/** 第一個有填的賣價（拍賣價、再來商城價）；都沒填回傳 0 */
export const sellPrice = (p) => SELL_FIELDS.map((f) => priceNum(p?.[f])).find(Boolean) ?? 0;

/** 該補賣價的商品：還在賣（狀態是清單第一個 selling，或沒寫），拍賣價、商城價都沒填。不賣了的沒填也沒關係 */
export const needsPrice = (p, selling) => isSelling(p, selling) && !sellPrice(p);
/** 在賣：狀態是 selling（狀態清單第一個），沒寫狀態也算 */
export const isSelling = (p, selling) => (p.status || selling) === selling;

/**
 * 蝦皮庫存的提醒（sh：shopee-file.shopeeStock 的一個，沒有＝不知道）：在賣（selling）但蝦皮全部 0 → '蝦皮：售完'
 * （買家看得到商品、買不了，以為還在賣）；不是在賣但蝦皮還有 → '蝦皮：還有貨'（可能還會被買走）。其他 ''
 */
export function shopeeAlert(p, sh, selling) {
  if (!sh) return '';
  const onSale = isSelling(p, selling);
  if (onSale && sh.qty <= 0) return SHOPEE_ALERTS.soldOut;
  if (!onSale && sh.qty > 0) return SHOPEE_ALERTS.stillListed;
  return '';
}
export const SHOPEE_ALERTS = { soldOut: '蝦皮：售完', stillListed: '蝦皮：還有貨' }; // 蝦皮那邊的狀態，照用詞規則加「蝦皮：」

/** 價格的輸入欄（改價格、編輯商品共用）；first：加在第一欄的（例如 section） */
export const priceInputs = (first = {}) => Object.entries(PRICE_FIELDS).map(([name, f], i) =>
  ({ name, label: f.form, type: 'number', step: 'any', ...(f.hint ? { hint: f.hint } : {}), ...(i ? {} : first) }));
export const priceNum = (v) => (Number(v) || null); // 空白、0、不是數字都當沒填（db 的 real 欄位存空白會變 0，畫面上 0 也是不顯示）
/** 好幾個商品的某個價格（field）最低、最高：{ lo, hi }；都沒填價格是 null */
export function priceRange(products, field) {
  const vals = products.map((p) => priceNum(p[field])).filter(Boolean);
  return vals.length ? { lo: Math.min(...vals), hi: Math.max(...vals) } : null;
}
/**
 * 存商品時哪些價格變了：[{ field, old, new }]（沒填是 null；存進 db 會變 0）。next 裡沒有的欄位不算（沒改到）。
 * 新商品 old 傳 {}：有填價格的記一筆「從空白改成 X」，以後看得出一開始賣多少
 */
export function priceChanges(old, next) {
  return Object.keys(PRICE_FIELDS).filter((f) => f in next && priceNum(old[f]) !== priceNum(next[f]))
    .map((f) => ({ field: f, old: priceNum(old[f]), new: priceNum(next[f]) }));
}

/** 批的地點（沒寫的顯示成「（沒寫地點）」） */
export const lotPlace = (l) => l.location || '（沒寫地點）';

/**
 * 到期日 → 比較用的 'YYYY-MM-DD'（只寫到月份的當成那個月最後一天）。認得 2027-03、2027/3、2027-03-15、2027年3月。
 * 認不得回傳 ''（當成沒寫）
 */
export function expiryDate(s) {
  const t = String(s ?? '').trim();
  let m = t.match(/^(\d{4})\s*[-/.年]\s*(\d{1,2})(?:\s*[-/.月]\s*(\d{1,2}))?/);
  if (!m) return '';
  const [y, mo] = [Number(m[1]), Number(m[2])];
  if (mo < 1 || mo > 12) return '';
  const d = m[3] ? Number(m[3]) : new Date(Date.UTC(y, mo, 0)).getUTCDate(); // 月底
  return `${y}-${String(mo).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
}

/** 幾天內到期算「快到期」（商品頁的提醒、統計頁的快過期） */
export const EXPIRY_DAYS = 90;
/** 到期狀態：'expired' 過了、'soon' warnDays 天內、'' 還早或沒寫 */
export function expiryStatus(expiry, today, warnDays = EXPIRY_DAYS) {
  const d = expiryDate(expiry);
  if (!d || !today) return '';
  if (d < today) return 'expired';
  return daysBetween(today, d) <= warnDays ? 'soon' : '';
}

/**
 * 每個商品的庫存摘要：{ 商品id: { qty, lots: [排好的批], locations: Set, conditions: Set, expiry: 最近的到期日（含已過期）,
 *   nextExpiry: 還沒過期的裡面最早的, expiryStatus, movedAt } }。
 * lots 照到期日（早的在前、沒寫的最後）、再照地點排：先到期的先賣。壓了多少錢見 stockValue
 */
export function stockByProduct(lots, today = '') {
  const out = new Map();
  for (const l of lots) {
    const s = out.get(l.product_id) ?? { qty: 0, lots: [], locations: new Set(), conditions: new Set(), expiry: '', nextExpiry: '', movedAt: '' };
    s.qty += l.qty;
    s.lots.push(l);
    if (l.location) s.locations.add(l.location);
    if (l.condition) s.conditions.add(l.condition);
    const d = expiryDate(l.expiry);
    if (d && l.qty > 0 && (!s.expiry || d < s.expiry)) s.expiry = d;
    if (d && l.qty > 0 && d >= today && (!s.nextExpiry || d < s.nextExpiry)) s.nextExpiry = d; // 還沒過期的裡面最早的
    if (l.moved_at > s.movedAt) s.movedAt = l.moved_at;
    out.set(l.product_id, s);
  }
  for (const s of out.values()) {
    s.lots.sort((a, b) => (expiryDate(a.expiry) || '9999').localeCompare(expiryDate(b.expiry) || '9999') || collator.compare(String(a.location), String(b.location)));
    s.expiryStatus = expiryStatus(s.expiry, today);
  }
  return out;
}

const EMPTY = { qty: 0, lots: [], locations: new Set(), conditions: new Set(), expiry: '', nextExpiry: '', expiryStatus: '', movedAt: '' };
export const stockOf = (stock, id) => stock.get(id) ?? EMPTY;


/** 庫存數量分段（篩選用）：照這個順序顯示 */
export const QTY_BUCKETS = [['沒庫存', 0, 0], ['1–9', 1, 9], ['10–49', 10, 49], ['50–199', 50, 199], ['200 以上', 200, Infinity]];
export const qtyBucket = (q) => (QTY_BUCKETS.find(([, lo, hi]) => q >= lo && q <= hi) ?? QTY_BUCKETS[0])[0];

/**
 * 推估還能賣幾天：庫存 ÷ 每月賣幾件。每月賣幾件用 s.sold30（最近 30 天訂單紀錄裡賣的，stats.salesByProduct 的 recent），
 * 沒有的話用 monthly_out（以前匯入盤點表時推估的）。都沒有回傳 null
 */
export function daysLeft(p, s) {
  const monthly = s.sold30 > 0 ? s.sold30 : p.monthly_out;
  return monthly > 0 ? Math.round((s.qty / monthly) * 30) : null;
}
/** 還能賣幾天以內算「快賣完」 */
export const LOW_DAYS = 30;
/** 快賣完：有庫存，照賣的速度 LOW_DAYS 天內會賣完（商品列表的提醒、統計頁的庫存健康） */
export const isLow = (p, s) => s.qty > 0 && (daysLeft(p, s) ?? Infinity) <= LOW_DAYS;
/** 賣不動（統計頁的庫存健康）：有庫存，idleFrom（'YYYY-MM-DD'，今天往前 N 天）以後一件都沒賣。last：最後一次賣出那天（stats.lastSold） */
export const isIdle = (s, last, idleFrom) => s.qty > 0 && !(last && last >= idleFrom);

/**
 * 統計頁「庫存」的五張清單（rows：productRows；lastSold：商品 id → 最後一次賣出那天；idleFrom：'' 表示訂單紀錄還不夠長、不判斷賣不動）。
 * 每列多帶 last（上次賣）、left（約幾天賣完，daysLeft）：
 *   low 快賣完（快的在前）、out 賣完了（還在賣〔selling：狀態清單第一個，沒寫狀態也算〕、沒庫存但最近 30 天有人買，最該補貨；賣得多的在前）、
 *   expiring 快過期（有庫存、最早的批 EXPIRY_DAYS 天內到期或已過期；早的在前）、idle 賣不動（壓的錢多的在前）、worth 壓最多錢
 */
export function stockLists(rows, { lastSold = new Map(), idleFrom = '', selling = LIST_DEFAULTS.status[0] } = {}) {
  const all = rows.map((x) => ({ ...x, last: lastSold.get(x.p.id) ?? '', left: daysLeft(x.p, x.s) }));
  const inStock = all.filter((x) => x.s.qty > 0);
  return {
    low: inStock.filter((x) => isLow(x.p, x.s)).sort((a, b) => a.left - b.left),
    out: all.filter((x) => x.s.qty <= 0 && x.s.sold30 > 0 && (x.p.status || selling) === selling).sort((a, b) => b.s.sold30 - a.s.sold30),
    expiring: inStock.filter((x) => x.s.expiryStatus).sort((a, b) => a.s.expiry.localeCompare(b.s.expiry)),
    idle: idleFrom ? inStock.filter((x) => isIdle(x.s, x.last, idleFrom)).sort(SORTS.value.cmp) : [],
    worth: inStock.filter((x) => x.worth.value > 0).sort(SORTS.value.cmp),
  };
}

/**
 * 篩選分組（膠囊）。每組選一個，組跟組之間是「而且」。回傳 [{ key, label, options: [{ value, label, count }] }]，
 * 數量是「其他組照目前選的、這一組改選這個」會有幾個，看得出點下去剩多少。沒有東西的選項不列（選中的例外）
 */
/** quick：常用的，商品頁直接排出來；其他收在「篩選」裡 */
export const FILTER_GROUPS = [
  { key: 'status', label: '狀態', quick: true, values: (p) => [p.status || LIST_DEFAULTS.status[0]] },
  { key: 'alert', label: '提醒', quick: true, values: (p, s, today) => [
    s.expiryStatus === 'expired' && '有過期的', s.expiryStatus === 'soon' && '快到期',
    isLow(p, s) && '快賣完', !shopeeOf(p).length && '沒對到蝦皮', s.lots.some((l) => l.qty > 0 && !l.location) && '沒寫地點', s.shopeeAlert,
  ].filter(Boolean) },
  { key: 'qty', label: '庫存', values: (p, s) => [qtyBucket(s.qty)] },
  { key: 'brand', label: '品牌', values: (p) => (p.brand ? [p.brand] : []) },
  { key: 'location', label: '地點', values: (p, s) => [...s.locations] },
  { key: 'condition', label: '狀況', values: (p, s) => [...s.conditions] },
  { key: 'tag', label: '標籤', values: (p) => tagsOf(p) },
];

/**
 * 商品列表用的列：每個商品的篩選值、搜尋字、名稱、壓了多少錢先算好一次，篩選、分組計數、排序都直接用
 * → [{ p, s, facets: { 組: [值] }, hay, label, worth }]
 */
/**
 * sold：商品 id → 最近 30 天賣了幾件（stats.salesByProduct 的 recent），算「快賣完」。
 * shopee：商品 id → 蝦皮庫存（shopee-file.shopeeStock）；selling：「在賣」是哪個狀態（狀態清單第一個）
 */
export function productRows(products, stock, today, sold = new Map(), { shopee = new Map(), selling = LIST_DEFAULTS.status[0] } = {}) {
  return products.map((p) => {
    const sh = shopee.get(p.id) ?? null;
    const s = { ...stockOf(stock, p.id), sold30: sold.get(p.id) ?? 0, shopee: sh, shopeeAlert: shopeeAlert(p, sh, selling) };
    return {
      p, s,
      facets: Object.fromEntries(FILTER_GROUPS.map((g) => [g.key, g.values(p, s, today)])),
      hay: [p.brand, p.name, p.spec, p.barcode, p.tags, p.note, ...s.locations].join(' ').toLowerCase(),
      label: productLabel(p),
      worth: stockValue(p, s),
    };
  });
}

/** 搜尋字 → 每個字都要出現在 row.hay 裡（不分大小寫；hay 要先轉小寫） */
export const searcher = (query) => {
  const words = String(query ?? '').toLowerCase().split(/\s+/).filter(Boolean);
  return (row) => words.every((w) => row.hay.includes(w));
};
const inFilters = (row, filters) => FILTER_GROUPS.every((g) => !filters[g.key] || row.facets[g.key].includes(filters[g.key]));

/** 這一列符不符合目前的篩選（filters：{ 組: 值 }）和搜尋字 */
export const matchesFilters = (row, filters, query = '') => inFilters(row, filters) && searcher(query)(row);

/** 符合篩選和搜尋的列（搜尋字只拆一次） */
export function filterRows(rows, filters, query = '') {
  const hit = searcher(query);
  return rows.filter((r) => inFilters(r, filters) && hit(r));
}

/** 各組的選項和數量（rows：productRows） */
export function filterGroups(rows, filters, query = '') {
  const hits = filterRows(rows, {}, query);
  return FILTER_GROUPS.map((g) => {
    const others = { ...filters, [g.key]: '' };
    const counts = new Map();
    for (const r of hits) {
      if (!inFilters(r, others)) continue;
      for (const v of new Set(r.facets[g.key])) counts.set(v, (counts.get(v) ?? 0) + 1);
    }
    const order = g.key === 'qty' ? (v) => QTY_BUCKETS.findIndex(([name]) => name === v) : null; // 庫存分段照大小排
    const options = [...counts].map(([value, count]) => ({ value, label: value, count }))
      .sort((a, b) => (order ? order(a.value) - order(b.value) : b.count - a.count || collator.compare(a.value, b.value)));
    if (filters[g.key] && !counts.has(filters[g.key])) options.unshift({ value: filters[g.key], label: filters[g.key], count: 0 });
    return { key: g.key, label: g.label, quick: !!g.quick, options };
  }).filter((g) => g.options.length);
}

/**
 * 庫存壓了多少錢：每批用「這批進價 → 商品預設成本 → 售價（拍賣價、再來商城價）」第一個有的乘數量。
 * 回傳 { value, estimated }：estimated 是其中用售價估的部分（沒填成本時先用售價看大概，會比真的成本高）
 */
export function stockValue(p, s) {
  let value = 0;
  let estimated = 0;
  const price = sellPrice(p);
  for (const l of s.lots) {
    const cost = l.cost || p.cost;
    if (cost) value += cost * l.qty;
    else if (price) { value += price * l.qty; estimated += price * l.qty; }
  }
  return { value, estimated };
}

/** 排序方式（比的是 productRows 的列） */
export const SORTS = {
  name: { label: '名稱', cmp: (a, b) => collator.compare(a.label, b.label) },
  qty: { label: '庫存多', cmp: (a, b) => b.s.qty - a.s.qty },
  // 已經過期的不算（要看過期的用「提醒 → 有過期的」篩選）
  expiry: { label: '先到期', cmp: (a, b) => (a.s.nextExpiry || '9999').localeCompare(b.s.nextExpiry || '9999') },
  value: { label: '壓的錢多', cmp: (a, b) => b.worth.value - a.worth.value }, // 成本×數量（沒成本用售價估）：哪些商品壓了最多錢
};

/** 可以出貨的批：有數量、狀況正常（normal：清單第一個；沒寫的也算）、沒過期。先到期的在前（照 stockByProduct 排的順序）。揀貨地點和扣庫存都用這個 */
export const goodLots = (s, normal, today) =>
  s.lots.filter((l) => l.qty > 0 && (l.condition || normal) === normal && expiryStatus(l.expiry, today) !== 'expired');

/** 所有商品的品牌（normBrand 過、不重複）：keys.matchIssue 比對蝦皮標題用 */
export const shopeeBrands = (products) => [...new Set(products.map((p) => normBrand(p.brand)).filter(Boolean))];

/**
 * 揀貨單用：蝦皮商品鍵 → { location, note, image, productId }（image：自己拍的照片優先，photos：{ 商品id: 第一張 }；normal：正常的狀況，清單第一個）。地點取可以出貨的批（goodLots）裡最早到期的那一批（先到期先出），有好幾個地點就列前兩個
 * 也帶對應檢查要的（keys.matchIssue）：brand／nbrand 這個商品的品牌（原樣／normBrand 過）、brands 所有商品的品牌、ok 確認過沒錯的身分、owners 這個身分記在幾個商品上（只有好幾個時才有）。
 * stock 給空的 Map 也可以（只要對應、不要庫存時，例如 catalog.learnKeys）
 */
export function shopeeIndex(products, stock, { photos = {}, normal = LIST_DEFAULTS.condition[0], today = '', ok = new Set() } = {}) {
  const out = {};
  // 同一個身分記在幾個商品上：應該只有一個，有好幾個就標待確認（不知道該扣哪個）
  const owners = new Map();
  for (const p of products) for (const k of shopeeOf(p)) owners.set(k, (owners.get(k) ?? 0) + 1);
  const brands = shopeeBrands(products);
  for (const p of products) {
    const good = goodLots(stockOf(stock, p.id), normal, today);
    const locs = [...new Set(good.map((l) => l.location).filter(Boolean))];
    // available：可以出的件數（狀況正常、沒過期的批相加），揀貨單比要拿的少就提醒
    const info = { location: locs.slice(0, 2).join('、') + (locs.length > 2 ? '…' : ''), note: p.note ? String(p.note).split('\n')[0] : '', available: good.reduce((n, l) => n + (Number(l.qty) || 0), 0), productId: p.id, label: productLabel(p), image: photos[p.id] || p.image || '', brand: p.brand ?? '', nbrand: normBrand(p.brand), brands, ok }; // 照片：自己拍的 > 商品的圖片網址（揀貨單沒有才用蝦皮的）
    for (const k of shopeeOf(p)) out[k] = owners.get(k) > 1 ? { ...info, owners: owners.get(k) } : info;
  }
  return out;
}

/** 異動紀錄的一列（照 STOCK_LOG_TAB.header）：時間、商品、品牌、規格、地點、到期日、狀況、變動、變動後、原因、備註、誰 */
export function stockLogRow({ time, product, lot, delta, after, reason, note = '', who = '' }) {
  return [time, product.name, product.brand ?? '', product.spec ?? '', lot.location ?? '', lot.expiry ?? '', lot.condition ?? '', delta, after, reason, note, who];
}

/** 表單上的「蝦皮選項ID」：商品對到的 opt:<ID> 鍵（其他鍵，例如貨號、名稱｜規格，表單不顯示、保留） */
export const optionIds = (p) => shopeeOf(p).filter((k) => k.startsWith('opt:')).map((k) => k.slice(4));
/** 存回去：表單填的 ID ＋ 原本的其他鍵 */
export function withOptionIds(p, text) {
  const ids = parseList(text).map((x) => x.replace(/\D/g, '')).filter(Boolean);
  return joinKeys([...shopeeOf(p).filter((k) => !k.startsWith('opt:')), ...ids.map((x) => `opt:${x}`)]);
}
