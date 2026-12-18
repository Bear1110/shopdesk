// 蝦皮上的規格（shopee_items 表）：匯入賣家中心的商品檔、套用價格差異。規則（讀檔、算庫存、哪些價格不一樣）在 js/shopee-file.js。

import * as db from './db.js';
import * as catalog from './catalog.js';
import { PRICE_FIELDS, SELL_FIELDS } from './inventory.js';
import { shopeeStock, priceDiffs } from './shopee-file.js';

/** 賣場（拍賣、商城）→ 那個賣場的價格欄位。檔案是哪個賣場的，匯入時使用者選 */
export const SHOPS = Object.fromEntries(SELL_FIELDS.map((f) => [PRICE_FIELDS[f].short, f]));

export const items = () => db.all('shopee_items');

/**
 * 匯入一個賣場的檔（parseShopeeRows 的 items）：每個規格記價格、庫存、匯入日期（at，台灣日期）。
 * 同一個賣場上次有、這次檔裡沒有的規格刪掉（蝦皮上已經刪了）。回傳刪掉幾個。
 * 整批先刪再加（不一個一個 upsert：每個都要掃一次整張表）
 */
export function importItems(list, shop, at) {
  const now = new Set(list.map((x) => x.vid));
  let removed = 0;
  db.removeWhere('shopee_items', (x) => {
    if (now.has(x.vid)) return true;
    if (x.shop !== shop) return false;
    removed++;
    return true;
  });
  for (const x of list) db.insert('shopee_items', { ...x, shop, at });
  return removed;
}

/**
 * 選錯賣場的檢查：這份檔的選項ID 跟已經存的各賣場重疊幾個（overlap：{ 拍賣: n, … }）、
 * shop 存了幾個（stored）、這次匯入會刪掉幾個（removed：shop 存的、檔裡沒有的）
 */
export function checkShop(list, shop) {
  const now = new Set(list.map((x) => x.vid));
  const overlap = {};
  let removed = 0;
  let stored = 0;
  for (const x of items()) {
    if (x.shop === shop) stored++;
    if (now.has(x.vid)) overlap[x.shop] = (overlap[x.shop] ?? 0) + 1;
    else if (x.shop === shop) removed++;
  }
  return { overlap, removed, stored };
}

/**
 * 商品頁一次要的：每個商品的蝦皮庫存（stock）、每個賣場最後一次匯入的日期（at：{ 拍賣: '2026-12-18' }，沒匯入過的不列）、
 * 每個賣場的價格差異（diffs：{ 拍賣: [...] }）。products 傳畫面已經拿的，不用再複製一次
 */
export function overview(products = db.all('catalog')) {
  const all = items();
  const at = {};
  const byShop = {};
  for (const x of all) {
    if (x.at > (at[x.shop] ?? '')) at[x.shop] = x.at;
    (byShop[x.shop] ??= []).push(x);
  }
  const diffs = Object.fromEntries(Object.entries(byShop).filter(([s]) => SHOPS[s]).map(([s, list]) => [s, priceDiffs(products, list, SHOPS[s])]));
  return { stock: shopeeStock(products, all), at, diffs };
}

/** 套用勾選的價格：[{ id, price }] 改成 shop 那個賣場的價格欄位，每筆記價格紀錄（備註 note）。回傳改了幾個 */
export function applyPrices(list, shop, note) {
  const field = SHOPS[shop];
  let n = 0;
  for (const { id, price } of list) if (catalog.savePrices(id, { [field]: price }, note)) n++;
  return n;
}
