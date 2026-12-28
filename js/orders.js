// 揀貨單、訂單清單的規則（純函式，測試在 test/orders.test.mjs）：parseSheet 讀出來的商品 → 揀貨單（pickList）、一筆一張的訂單（orderList）、篩選、揀貨批次。
// 讀試算表在 js/sheet.js、訂單算什麼狀態在 js/order-state.js、給 AI agent 的在 js/agent.js、商品身分和勾選鍵在 js/keys.js、日期在 js/time.js。

import { isDate } from './time.js';
import { FIELDS } from './sheet.js';
import { itemKeys, infoOf, matchIssue, pickKeyOf, ownFields, keyLabel, lineKey, pickMark, packMark } from './keys.js';

/**
 * 蝦皮那邊的說明：規格、貨號（跟規格一樣就不寫）。name 有值（對到自己的商品）時大字寫自己的名稱，
 * 這裡寫「蝦皮：名稱（規格 · 貨號）」；沒對到就只寫「規格 · 貨號」（名稱已經是大字）
 */
export function shopeeSub({ product, variant, sku, name }) {
  const detail = [variant, sku && sku !== variant ? `貨號 ${sku}` : ''].filter(Boolean).join(' · ');
  return name ? `蝦皮：${product}${detail ? `（${detail}）` : ''}` : detail;
}

/** 蝦皮商品（pickList 的一列）的小字：規格 · 貨號（沒有貨號就用鍵） */
export const pickSub = (p) => [p.variant, p.sku || keyLabel(p.key)].filter(Boolean).join(' · ');

/**
 * 畫面上的賣場名稱：沒寫的叫「沒寫賣場」；蝦皮賣場名常常是「店名｜介紹｜介紹」，只留第一段
 * （「英倫風情小舖 Royal Windsor｜英國進口生活選品｜…」→「英倫風情小舖 Royal Windsor」）。篩選、比對還是用完整名稱
 */
export const shopLabel = (shop) => (shop ? shop.split(/[｜|]/)[0].trim() || shop : '沒寫賣場');
/**
 * 畫面上的賣場名（shopTag、賣場分頁）：使用者在設定頁取的簡稱（nicks：{ 完整名稱: 簡稱 }）優先；
 * 沒取的自動縮成第一個詞（「英倫風情小舖 Royal Windsor」→「英倫風情小舖」、「Rich Joyful Select」→「Rich」）。
 * 自動縮完跟別的賣場（names）一樣的就不縮（留 shopLabel），不然兩個分頁同一個字分不出來
 */
export function shopShort(shop, names = [], nicks = {}) {
  const nick = (s) => String(nicks[s] ?? '').trim();
  const auto = (s) => shopLabel(s).split(/\s+/)[0];
  if (nick(shop)) return nick(shop);
  const short = auto(shop);
  return names.some((n) => n !== shop && (nick(n) || auto(n)) === short) ? shopLabel(shop) : short;
}


/** 'A-2' < 'A-10'；空的排最後 */
const NATURAL = new Intl.Collator('zh-Hant', { numeric: true }); // 共用一個：localeCompare 帶選項每比一次就重建一個
const naturalCmp = (a, b) => (!a && b ? 1 : a && !b ? -1 : NATURAL.compare(String(a), String(b)));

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

/**
 * 揀貨中新進來的訂單（下一批）也要這批正在揀的商品：Map 揀貨單的列 key → { units, orders: [訂單編號] }。
 * 揀貨單那一列提示「新進來 N 筆也要這個」，讓人決定要不要整筆加進這批（人已經站在那個貨架前）。
 */
export function sameItemsInNext(batchPicks, nextLines, products = {}) {
  const keys = new Set(batchPicks.map((p) => p.key));
  return new Map(pickList(nextLines, { products }).filter((p) => keys.has(p.key)).map((p) => [p.key, { units: p.qty, orders: p.orderNos }]));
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
    const g = groups.get(gk) ?? { key: gk, info, held: null, keys: new Set(), product: l.product, variant: l.variant, sku: l.option_sku || l.sku, product_id: '', image: '', qty: 0, orders: new Set(), shops: new Map(), lineKeys: [], pickedQty: 0 };
    if (!g.image) g.image = l.image;
    g.held ??= matchIssue(l, products, keys);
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
    orderNos: [...g.orders], // 哪幾筆訂單（「加進這批」用）
    shops: [...g.shops], // [[賣場, 件數]]：好幾個賣場時揀貨單標出來
    mapped: !!info, // 有對到自己的商品
    // held：對應有疑慮（keys.matchIssue 的 { multi, why }；null＝沒問題）。畫面標「待確認對應」，包好時不扣這一項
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
  { id: 'multi', label: '多件', test: (o) => o.units > 1 },
  { id: 'note', label: '有備註', test: (o) => !!(o.note || o.seller_note) },
];

/** 依清單上出現的值自動長出來的篩選（id 是 前綴＋值）。之後要「依買家」「依付款方式」就在這裡加一筆 */
const DYNAMIC_FILTERS = [ // 賣場用頁面最上面的小分頁切
  { prefix: 'carrier:', field: 'carrier' },
  { prefix: 'status:', field: 'status', label: (v) => `蝦皮：${v}` }, // 蝦皮那邊的狀態（待處理／已處理），加前綴分得出來
];
const valueFilter = ({ prefix, field, label = (v) => v }, value) => ({ id: prefix + value, label: label(value), test: (o) => o[field] === value });

/**
 * 訂單的排序（訂單頁）。urgency：原本的順序（急的先：過期、今天要出，再照狀態，order-state.allOrders 排好的）；
 * 其他照欄位排，空的放最後，一樣的維持原本順序
 */
export const ORDER_SORTS = {
  urgency: { label: '急的先' },
  ship_by: { label: '期限早的先', key: (o) => (isDate(o.ship_by) ? o.ship_by : '') }, // 不是日期的（沒寫、亂寫）放最後
  shop: { label: '照賣場', key: (o) => o.shop },
  carrier: { label: '照物流', key: (o) => o.carrier },
  status: { label: '照蝦皮狀態', key: (o) => o.status },
};
export function sortOrders(orders, id) {
  const key = ORDER_SORTS[id]?.key;
  if (!key) return orders;
  return orders.slice().sort((a, b) => naturalCmp(key(a), key(b))); // sort 是穩定的：一樣的維持原本順序
}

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

/** 件數加總（揀貨單的列、分段、訂單的商品） */
export const unitsOf = (list) => list.reduce((n, x) => n + (x.qty || 0), 0);

/**
 * 揀貨單照地點分段（pickList 的列，已經照地點排好）：[{ key, label, items, units }]。
 * 有地點的照原本順序；沒地點的放最後三段：「沒寫地點」（有庫存、批沒寫地點）、「沒有庫存」（對到商品但沒有可以出的批）、「還沒對應」（不知道放哪）
 */
export function pickGroups(picks) {
  const byLoc = new Map();
  const noLoc = [];
  const noStock = [];
  const unmapped = [];
  for (const p of picks) {
    if (!p.location) (!p.mapped ? unmapped : p.available > 0 ? noLoc : noStock).push(p);
    else if (byLoc.has(p.location)) byLoc.get(p.location).push(p);
    else byLoc.set(p.location, [p]);
  }
  return [
    ...[...byLoc].map(([loc, items]) => ({ key: `loc:${loc}`, label: loc, items })),
    { key: 'no-loc', label: '沒寫地點', items: noLoc },
    { key: 'no-stock', label: '沒有庫存', items: noStock },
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

/** 訂單的商品對到自己的商品時，帶上自己的名稱、照片（ownFields，跟 pickList 一樣）；沒給 products 原樣回傳 */
export const withOwnItems = (orders, products) => (products
  ? orders.map((o) => ({ ...o, items: o.items.map((i) => { const info = infoOf(i, products); return info ? { ...i, ...ownFields(info, i.image), held: matchIssue(i, products) } : i; }) }))
  : orders);
