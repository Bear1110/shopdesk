// AI 匯入商品和庫存（純函式，測試在 test/stock-import.test.mjs）：任何資料（報價單、截圖、別人的表格）丟給 AI，照 IMPORT_PROMPT 回 JSON，
// 變成「匯入計畫」。（舊盤點表 CSV 的專用轉換用過一次就拿掉了；之後搬資料用設定頁的匯出／匯入。）
// 匯入計畫：[{ product: {...catalog 欄位}, lots: [{ location, qty, expiry, condition, cost, note }] }]
// 真正寫進資料庫在 js/products-page.js（走 js/stock.js，會記「匯入」的庫存異動）。

import { buildPrompt, extractJSON, str, num } from './aiimport.js';

/** 給 AI 的提示詞：把任何資料整理成商品＋庫存批 */
export const IMPORT_PROMPT = buildPrompt({
  intro: '你是資料整理工具。請把我給你的資料（文字、表格、PDF 或截圖）整理成商品和庫存。同一個商品如果放在不同地點、或有不同到期日，就是不同的「批」。',
  kinds: {
    products: '一個商品一個物件：{ "brand": "品牌", "name": "商品名稱", "spec": "規格（口味、容量、顏色）", "barcode": "條碼", '
      + '"status": "在賣／暫停／不賣了", "tags": "標籤，逗號分隔", "price_auction": 拍賣價, "price_mall": 商城價, "cost": 成本, '
      + '"lots": [{ "location": "地點", "qty": 數量, "expiry": "到期日 YYYY-MM 或 YYYY-MM-DD", "condition": "正常／瑕疵／過期／待查", "cost": 這批進價, "note": "備註" }] }',
  },
  rules: ['不知道的欄位留空字串或 null，不要猜', '數量、價格只寫數字'],
});

/** AI 回覆 → 匯入計畫 */
export function planFromAI(text) {
  const data = extractJSON(text);
  const list = Array.isArray(data) ? data : data.products;
  if (!Array.isArray(list) || !list.length) throw new Error('JSON 裡沒有 products');
  return list.map((x) => ({
    product: {
      brand: str(x.brand), name: str(x.name), spec: str(x.spec), barcode: str(x.barcode), status: str(x.status) || '在賣', tags: str(x.tags),
      price_auction: num(x.price_auction), price_mall: num(x.price_mall), cost: num(x.cost), note: str(x.note),
    },
    lots: (Array.isArray(x.lots) ? x.lots : []).map((l) => ({
      location: str(l.location), qty: num(l.qty) ?? 0, expiry: str(l.expiry), condition: str(l.condition), cost: num(l.cost), note: str(l.note),
    })).filter((l) => l.qty > 0),
  })).filter((x) => x.product.name);
}

/** 同一個商品：品牌＋名稱＋規格（不分大小寫、空白） */
export const sameKey = (p) => [p.brand, p.name, p.spec].map((s) => String(s ?? '').toLowerCase().replace(/\s+/g, '')).join('|');

/** 匯入前的摘要：幾個新的、幾個已經有（只更新價格、狀態，不動庫存）、幾批庫存、有到期日的幾批 */
export function planSummary(plan, existing) {
  const have = new Set(existing.map(sameKey));
  const fresh = plan.filter((x) => !have.has(sameKey(x.product)));
  return {
    total: plan.length,
    fresh: fresh.length,
    update: plan.length - fresh.length,
    lots: fresh.reduce((n, x) => n + x.lots.length, 0),
    units: fresh.reduce((n, x) => n + x.lots.reduce((m, l) => m + l.qty, 0), 0),
    withExpiry: fresh.reduce((n, x) => n + x.lots.filter((l) => l.expiry).length, 0),
    statuses: plan.reduce((o, x) => ({ ...o, [x.product.status]: (o[x.product.status] ?? 0) + 1 }), {}),
  };
}
