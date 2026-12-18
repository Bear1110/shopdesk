// 蝦皮賣家中心「大量更新」匯出的商品檔（csv 或 xlsx）：讀檔、算每個商品的蝦皮庫存、列出價格差異。
// 純函式（不碰 db、不碰畫面，測試在 test/shopee-file.test.mjs）。寫進資料庫走 js/shopee.js。
//
// 檔案長這樣：前面幾列是蝦皮的說明（英文欄位代號、必填、說明文字），標題列有「商品選項ID」，資料從標題下面開始。
// 一列一個規格（選項）。選項ID 全平台唯一，商品的蝦皮鍵 opt:<選項ID> 直接對得到。

import { parseDelimited, normHeader } from './sheet.js';
import { optionIds } from './inventory.js';
import { num } from './aiimport.js';
import { isZip, readXlsx } from './xlsx.js';

/** 標題 → 欄位（照名稱找，蝦皮改欄位順序也沒關係）。同一個欄位可能有好幾種寫法 */
const COLUMNS = {
  item: ['商品ID', 'et_title_product_id'],
  name: ['商品名稱', 'et_title_product_name'],
  vid: ['商品選項ID', 'et_title_variation_id'],
  spec: ['商品規格名稱', '規格名稱', 'et_title_variation_name'],
  sku: ['商品選項貨號', 'et_title_variation_sku'],
  parent_sku: ['主商品貨號', 'et_title_parent_sku'],
  price: ['價格', 'et_title_variation_price'],
  stock: ['庫存', 'et_title_variation_stock'],
};
const HEADERS = Object.fromEntries(Object.entries(COLUMNS).map(([k, names]) => [k, names.map(normHeader)]));
/** 這一列有沒有 key 這欄的標題 */
const hasColumn = (row, key) => row.some((c) => HEADERS[key].includes(normHeader(c)));
/** Excel 存過的 ID 會變成 5.001E+11 */
const SCI = /^\d(\.\d+)?E\+?\d+$/i;

/**
 * 二維陣列（csv 或 xlsx 讀出來的）→ { items: [{ item, name, vid, spec, sku, price, stock }], skipped }。
 * 找不到標題列丟錯。沒有選項ID 的列跳過（算在 skipped）。數字欄位空白當 0
 */
export function parseShopeeRows(rows) {
  const at = rows.findIndex((r) => hasColumn(r, 'vid') && hasColumn(r, 'stock'));
  if (at < 0) throw new Error('看不出是蝦皮的商品檔：找不到「商品選項ID」和「庫存」欄。請用賣家中心「大量更新」下載的檔案。');
  // 英文代號那列也有 et_title_variation_id：用最後一列找得到的當標題（中文那列在下面），兩種都能對
  let head = at;
  for (let i = at + 1; i < Math.min(rows.length, at + 4); i++) if (hasColumn(rows[i], 'vid')) head = i;
  const header = rows[head].map(normHeader);
  const col = Object.fromEntries(Object.entries(HEADERS).map(([k, names]) => [k, header.findIndex((h) => names.includes(h))]));
  const get = (r, k) => (col[k] >= 0 ? String(r[col[k]] ?? '').trim() : '');
  const items = [];
  let skipped = 0;
  const seen = new Set();
  for (const r of rows.slice(head + 1)) {
    const vid = get(r, 'vid');
    const item = get(r, 'item');
    if (SCI.test(vid) || SCI.test(item)) throw new Error('商品ID 變成科學記號了（例如 5.001E+11）：檔案用 Excel 打開又存過。請用賣家中心下載的原始檔。');
    if (!/^\d+$/.test(item)) continue; // 說明列（必填、說明文字）
    if (!/^[1-9]\d*$/.test(vid) || seen.has(vid)) { skipped++; continue; } // 沒有選項ID（或 0）、重複的跳過
    seen.add(vid);
    items.push({ item, name: get(r, 'name'), vid, spec: get(r, 'spec'), sku: get(r, 'sku') || get(r, 'parent_sku'), price: num(get(r, 'price')) ?? 0, stock: num(get(r, 'stock')) ?? 0 });
  }
  if (!items.length) throw new Error('檔案裡沒有商品。');
  return { items, skipped };
}

/** csv 文字 → 同上 */
export const parseShopeeCSV = (text) => parseShopeeRows(parseDelimited(String(text).replace(/^﻿/, '')));

/** 檔案內容（ArrayBuffer）→ parseShopeeRows 的結果。xlsx 和 csv 都可以（看內容，不看副檔名）；xlsx 用第一個有標題的工作表 */
export async function parseShopeeFile(buf) {
  const bytes = new Uint8Array(buf);
  if (isZip(bytes)) { // 第一個有標題的工作表（有的範本第一頁是說明）
    const sheets = await readXlsx(bytes);
    let error;
    for (const rows of sheets) { try { return parseShopeeRows(rows); } catch (e) { error ??= e; if (!/找不到/.test(e.message)) throw e; } }
    throw error;
  }
  return parseShopeeCSV(new TextDecoder().decode(bytes));
}

// ---------------------------------------------------------------- 對到商品

/** 盒損、即期、出清、有效期這種規格：價格是特價，不拿來改商品的價格 */
const SPECIAL = /盒損|瑕|即期|出清|到期|效期|20\d\d\s*[/.-]\s*\d{1,2}|(?<![A-Za-z])NG(?![A-Za-z])|福利/; // NG 前後不能是英文字母（SAMSUNG、MANGO 不算）
export const isSpecial = (x) => SPECIAL.test(`${x.name} ${x.spec}`);

/** 選項ID → 蝦皮商品（items 是 shopee_items 表的列，或 parseShopeeRows 的 items） */
export const byVid = (items) => new Map(items.map((x) => [String(x.vid), x]));

/** 商品對到的蝦皮規格（只看 opt:<選項ID>，有在 index 裡的） */
export const itemsOf = (p, index) => optionIds(p).map((id) => index.get(id)).filter(Boolean);

/**
 * 每個商品的蝦皮庫存：商品 id → { qty（對到的規格庫存相加）, at（最早的匯入日期：好幾個賣場時看最舊的那份） }。
 * 沒對到、或對到的都不在匯入的檔裡的商品不列（＝不知道，不是 0）
 */
export function shopeeStock(products, items) {
  const index = byVid(items);
  const out = new Map();
  for (const p of products) {
    const mine = itemsOf(p, index);
    if (!mine.length) continue;
    out.set(p.id, { qty: mine.reduce((n, x) => n + (Number(x.stock) || 0), 0), at: mine.map((x) => x.at).filter(Boolean).sort()[0] ?? '' });
  }
  return out;
}

/**
 * 價格差異：這份檔（某個賣場的）跟商品的價格（field：price_auction 或 price_mall）不一樣的。
 * 特殊規格（isSpecial）不算。回傳 [{ p, old, prices, items }]：prices 是蝦皮上的價格（小到大），
 * 只有一種可以直接套用，好幾種要使用者自己選。跟其中一個一樣的不列
 */
export function priceDiffs(products, items, field) {
  const index = byVid(items);
  const out = [];
  for (const p of products) {
    const mine = itemsOf(p, index).filter((x) => !isSpecial(x) && x.price > 0);
    if (!mine.length) continue;
    const prices = [...new Set(mine.map((x) => x.price))].sort((a, b) => a - b);
    const old = Number(p[field]) || 0;
    if (prices.includes(old)) continue; // 跟其中一個一樣就不列：好幾種價格的選過一次就不會一直出現
    out.push({ p, old, prices, items: mine });
  }
  return out;
}
