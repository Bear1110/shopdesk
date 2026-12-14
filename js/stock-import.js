// 匯入商品和庫存（純函式，測試在 test/stock-import.test.mjs）。兩種來源，最後都變成同一種「匯入計畫」：
//   1. 舊的盤點表（CSV）：一列一個商品，有品牌、條碼、拍賣價／商城價、每個月底的總庫存、使用期限
//   2. AI 匯入：任何資料（報價單、截圖、別人的表格）丟給 AI，照 IMPORT_PROMPT 回 JSON
// 匯入計畫：[{ product: {...catalog 欄位}, lots: [{ location, qty, expiry, condition, cost, note }], movedAt, history: [每月數量] }]
// 真正寫進資料庫在 js/products-page.js（走 js/stock.js，會記「匯入」的庫存異動）。

import { parseDelimited } from './orders.js';
import { productLabel } from './inventory.js';
import { buildPrompt, extractJSON, str, num } from './aiimport.js';

const MONTH = /^\s*(\d{4})\s*-\s*(\d{1,2})\s*月/; // 「2026-11月」「2021-2月底」

/** '$1,250'、'1250' → 1250；不是數字 → null */
export function money(v) {
  const m = String(v ?? '').replace(/[,\s]/g, '').match(/^\$?(\d+(?:\.\d+)?)$/);
  return m ? Number(m[1]) : null;
}

/**
 * 數量格：'68' → { qty: 68 }；'68部分過期'、'215待查' → { qty, note }（數字後面的字留成備註、狀況待查）；
 * '過期'、'j外盒瑕庛拍賣販售' 這種沒有數字的 → { qty: null, note }；空白 → null
 */
export function qtyCell(v) {
  const t = String(v ?? '').trim();
  if (!t) return null;
  const m = t.match(/^(-?\d+(?:\.\d+)?)\s*(.*)$/);
  if (m) return { qty: Number(m[1]), note: m[2].trim() };
  return { qty: null, note: t };
}

/** 舊表的「所有拍賣／所有商城」那格 → { price, status }：數字是價格；「目前沒賣」→ 不賣了、「上架通知」→ 暫停 */
function priceCell(v) {
  const t = String(v ?? '').trim();
  const price = money(t);
  if (price != null) return { price, status: '' };
  if (/目前沒賣|停賣|不賣/.test(t)) return { price: null, status: '不賣了' };
  if (/上架通知|暫停/.test(t)) return { price: null, status: '暫停' };
  return { price: null, status: '' }; // 賣價不變、沒庫存…：價格看參考價，狀態照在賣
}

/**
 * 舊盤點表 → 匯入計畫（「目前沒賣」：還有庫存算暫停、沒庫存算不賣了）。認欄位靠標題（條碼、品牌、所有拍賣、所有商城、使用期、拍賣價(參考用)、YYYY-M月），
 * 名稱是「所有商城」右邊那一欄（舊表沒有標題）。範例列（舉例、方程式）和沒有名稱的列跳過。
 * 庫存＝最後一個有填的月份（一批，地點空白：匯入後再分）；數字後面寫了字的（68部分過期）狀況標「待查」、字留在備註。
 * movedAt：最後一次數量變少的那個月底（算「多久沒動」）；monthlyOut：最近 6 個月平均每月少幾件（推估銷量）。
 */
export function planFromStockSheet(text) {
  const rows = parseDelimited(String(text ?? '').replace(/^﻿/, ''));
  const h = rows.findIndex((r) => r.some((c) => c.trim() === '品牌') && r.some((c) => /條碼/.test(c)));
  if (h < 0) throw new Error('找不到標題列（要有「品牌」和「條碼」）');
  const head = rows[h].map((c) => c.trim());
  const col = (re) => head.findIndex((c) => re.test(c));
  const c = { barcode: col(/條碼/), brand: col(/^品牌$/), auction: col(/所有拍賣/), mall: col(/所有商城/), ref: col(/參考/), expiry: col(/使用期/) };
  if (c.mall < 0) throw new Error('找不到「所有商城」欄');
  c.name = c.mall + 1;
  const months = head.map((t, i) => { const m = t.match(MONTH); return m ? { i, label: `${m[1]}-${m[2].padStart(2, '0')}` } : null; }).filter(Boolean);
  const plan = [];
  const skipped = [];
  for (const r of rows.slice(h + 1)) {
    const name = (r[c.name] ?? '').trim();
    const first = (r[0] ?? '').trim();
    if (!name || /舉例|方程式/.test(first)) continue;
    const a = priceCell(r[c.auction]);
    const mall = priceCell(r[c.mall]);
    const product = {
      brand: (r[c.brand] ?? '').trim(), name, spec: '', barcode: (r[c.barcode] ?? '').trim(),
      status: a.status || mall.status || '在賣',
      price_auction: a.price ?? (c.ref >= 0 ? money(r[c.ref]) : null), price_mall: mall.price, cost: null, tags: '', note: '',
    };
    const cells = months.map((m) => ({ ...m, v: qtyCell(r[m.i]) }));
    const history = cells.map((x) => x.v?.qty ?? null);
    const lastFilled = [...cells].reverse().find((x) => x.v);
    const lots = [];
    if (lastFilled?.v?.qty) {
      const odd = lastFilled.v.note;
      lots.push({ location: '', qty: lastFilled.v.qty, expiry: (r[c.expiry] ?? '').trim(), condition: odd ? '待查' : '', cost: null, note: odd ? `舊表：${odd}` : '' });
    } else if (lastFilled?.v?.note && lastFilled.v.qty == null) {
      skipped.push(`${productLabel(product)}：最後一個月寫「${lastFilled.v.note}」，沒有數量`);
    }
    // 最後一次變少的月份、最近 6 個月平均每月少幾件
    let movedAt = '';
    for (let k = cells.length - 1; k > 0; k--) {
      const [prev, cur] = [history[k - 1], history[k]];
      if (prev != null && cur != null && cur < prev) { movedAt = `${cells[k].label}-28 00:00:00`; break; }
    }
    const recent = history.slice(-7);
    let out = 0;
    for (let k = 1; k < recent.length; k++) if (recent[k - 1] != null && recent[k] != null && recent[k] < recent[k - 1]) out += recent[k - 1] - recent[k];
    // 「目前沒賣」但還有庫存：是沒上架、不是不賣了
    if (product.status === '不賣了' && lots.length) product.status = '暫停';
    plan.push({ product, lots, movedAt, monthlyOut: Math.round((out / 6) * 10) / 10, history });
  }
  return { plan, months: months.map((m) => m.label), skipped };
}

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
    movedAt: '', monthlyOut: null, history: [],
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
    odd: fresh.reduce((n, x) => n + x.lots.filter((l) => l.condition === '待查').length, 0),
    statuses: plan.reduce((o, x) => ({ ...o, [x.product.status]: (o[x.product.status] ?? 0) + 1 }), {}),
  };
}
