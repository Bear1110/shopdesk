// 訂單商品的身分和勾選鍵（純函式）：同一個商品怎麼認（itemKey／itemKeys）、打勾存在 marks 表的鍵（pick:／pack:／void:／sent:／batch:）。
// 試算表解析、揀貨單、訂單狀態都靠這裡，所以獨立一個檔案、不 import 別的規則。

/**
 * 同一個商品（揀貨合併、記儲位用的鍵）：蝦皮的選項ID 最穩（每個規格一個、不會因為改名變掉）；
 * 沒有的話用貨號（選項貨號優先），都沒有就用「名稱＋規格」。之後自己的商品集合也用這個鍵對。
 */
export const itemKey = (line) => itemKeys(line)[0];

/**
 * 一列能認的所有身分：選項ID、貨號、名稱｜規格（照這個順序，第一個就是 itemKey）。
 * 對應商品時全部記下來、比對時任何一個對上就算：AI agent 寫的有選項ID、自己貼的蝦皮匯出檔沒有，兩種都對得到
 */
export function itemKeys(line) {
  const sku = line.option_sku || line.sku;
  return [line.option_id && `opt:${line.option_id}`, sku && `sku:${sku}`, `${line.product}｜${line.variant}`].filter(Boolean);
}

/** 這一列對到的商品資訊（index：蝦皮商品鍵 → 資訊，例如 shopeeIndex）：任何一個身分對上就算 */
export const infoOf = (line, index) => itemKeys(line).map((k) => index[k] ?? (index.get ? index.get(k) : undefined)).find(Boolean);

/** 品牌比對用：小寫、只留英數字和中文（Arm & Hammer → armhammer，跟商品的 ArmHam 比得起來） */
export const normBrand = (s) => String(s ?? '').toLowerCase().replace(/[^a-z0-9\u4e00-\u9fff]/g, '');

/**
 * 這一列對到的商品能不能直接用（包好時扣它的庫存）。index：shopeeIndex。沒問題（或沒對到）回傳 null；
 * 有疑慮回傳 { multi, why }，畫面標「待確認對應」、包好時不扣這一項、learnKeys 不學：
 * - multi：這一列的任何一個身分同時記在好幾個商品上（index 的 owners，shopeeIndex 算的）：不知道該扣哪個，只能到商品頁拿掉錯的
 * - 蝦皮標題沒有對到的商品的品牌、卻寫了別的商品的品牌（brands：所有商品的品牌，normBrand 過；4 個字以上才算，太短容易誤判）。
 *   例：蝦皮「Zestor 洗碗機清潔劑 原味經典」對到「Sparko 洗碗機清潔劑 原味」。使用者確認過沒錯的身分（ok）不再擋
 * 名稱、規格只當輔助：選項ID 一樣但品牌不一樣，一樣要確認
 */
export function matchIssue(line, index, keys = itemKeys(line)) {
  const hits = keys.map((k) => index[k]).filter(Boolean);
  const info = hits[0];
  if (!info) return null;
  const owners = Math.max(...hits.map((h) => h.owners ?? 1));
  if (owners > 1) return { multi: true, why: `這個蝦皮商品同時對到 ${owners} 個商品，不知道該扣哪個` };
  if (keys.some((k) => info.ok?.has(k))) return null;
  const title = normBrand(line.product);
  if (!info.nbrand || title.includes(info.nbrand)) return null;
  const other = info.brands.some((b) => b !== info.nbrand && b.length >= 4 && title.includes(b));
  return other ? { multi: false, why: `蝦皮標題的品牌看起來不是「${info.brand}」` } : null;
}

/** 揀貨單上這一列是哪一個（pickList 的 key）：對到商品的用商品（兩個賣場、好幾個身分合成一列），沒對到的用 itemKey */
export const pickKeyOf = (line, products, info = infoOf(line, products)) => (info?.productId ? `prod:${info.productId}` : itemKey(line));

/**
 * 對到自己的商品時，畫面要的欄位（揀貨單、訂單頁共用，見 docs/decisions.md 9b）：
 * name 自己的商品名稱（大字寫這個）、productId、image 自己的照片優先，沒有才用蝦皮的（fallback）
 */
export const ownFields = (info, fallbackImage = '') => ({ name: info?.label ?? '', productId: info?.productId ?? null, image: info?.image || fallbackImage });

/** 商品鍵 → 給人看的「貨號／ID」：sku:X → X、opt:X → 選項 X、名稱＋規格的 → 空白 */
export function keyLabel(key) {
  if (key.startsWith('sku:')) return key.slice(4);
  if (key.startsWith('opt:')) return `選項 ${key.slice(4)}`;
  return '';
}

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

/** marks 的鍵 → { kind: 'pick' | 'pack' | 'batch', order: 訂單編號 }（格式見 pickMark／packMark／batchMark） */
export function parseMark(key) {
  const i = key.indexOf(':');
  const [kind, rest] = [key.slice(0, i), key.slice(i + 1)];
  return { kind, order: kind === 'pick' ? rest.split('#')[0] : rest };
}
