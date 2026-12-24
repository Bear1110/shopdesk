// 商品（catalog 表）的寫入都走這裡：存商品（價格有變記一筆 prices）、對／拿掉蝦皮商品、AI 匯入。規則（一個蝦皮選項只能對到一個商品）在這裡檢查，
// 哪個畫面寫都一樣。庫存批走 js/stock.js、照片走 js/photos.js。

import * as db from './db.js';
import * as stock from './stock.js';
import { shopeeOf, shopeeBrands, joinKeys, productLabel, priceChanges } from './inventory.js';
import * as auth from './cloud/auth.js';
import { sameKey } from './stock-import.js';
import { itemKeys, matchIssue } from './keys.js';
import { localTime } from './time.js';
import { firstOf } from './lists.js';

/** 這次新加的蝦皮鍵有沒有已經對到別的商品（id：自己，可以是 null）。有的話丟錯。原本就有的不檢查：舊資料重複了也還能改別的欄位 */
function checkShopee(id, keys) {
  const had = new Set(id ? shopeeOf(db.get('catalog', id) ?? {}) : []);
  const mine = new Set(keys.filter((k) => !had.has(k)));
  if (!mine.size) return;
  const clash = db.all('catalog').find((o) => o.id !== id && shopeeOf(o).some((k) => mine.has(k)));
  if (clash) throw new Error(`有蝦皮商品已經對到「${productLabel(clash)}」了：一個蝦皮商品只能對到一個商品`);
}

/** 存商品：id 是 null 就新增。v 裡的 shopee 是蝦皮鍵（joinKeys）。回傳存好的那一列 */
export function saveProduct(id, v) {
  checkShopee(id, shopeeOf(v));
  const old = id ? db.get('catalog', id) ?? {} : {};
  const row = id ? db.update('catalog', id, v) : db.insert('catalog', v);
  logPrices(row.id, old, v);
  return row;
}

/** 只改價格（「改價格」視窗）：note 為什麼改（一次改好幾個價格時共用）。回傳記了幾筆（0：價格沒改，備註也沒記） */
export function savePrices(id, prices, note = '') {
  const old = db.get('catalog', id);
  db.update('catalog', id, prices);
  return logPrices(id, old, prices, note);
}

/** 價格有變就記一筆（db 的 prices 表），商品頁看得到歷史。回傳記了幾筆 */
function logPrices(productId, old, next, note = '') {
  const at = localTime(db.nowSQL());
  const who = auth.getEmail() ?? '';
  const changes = priceChanges(old, next);
  for (const c of changes) db.insert('prices', { product_id: productId, ...c, at, who, note });
  return changes.length;
}

const newestFirst = (a, b) => b.at.localeCompare(a.at) || b.id - a.id;

/** 以前寫過的價格備註，新的在前面（改價格時跳出來選） */
export function priceNotes() {
  const rows = db.where('prices', (x) => x.note).sort(newestFirst);
  return [...new Set(rows.map((x) => x.note))].slice(0, 20);
}

/** 這個商品的價格歷史，新的在前面 */
export const priceHistory = (productId) => db.where('prices', (x) => x.product_id === productId).sort(newestFirst);

/** 對到蝦皮商品：keys 是那個蝦皮商品所有的身分（pickList 的 keys），全部記下來 */
export function linkShopee(id, keys) {
  checkShopee(id, keys);
  return addKeys(id, keys);
}
const addKeys = (id, keys) => db.update('catalog', id, { shopee: joinKeys([...shopeeOf(db.get('catalog', id)), ...keys]) });

/** 拿掉對應：keys 一起拿掉 */
export function unlinkShopee(id, keys) {
  const p = db.get('catalog', id);
  const drop = new Set(keys);
  return db.update('catalog', id, { shopee: joinKeys(shopeeOf(p).filter((k) => !drop.has(k))) });
}

/** 使用者確認過「對應沒錯」的蝦皮身分（settings match.ok，JSON 陣列）：keys.matchIssue 不再擋 */
export const matchOk = () => { try { return new Set(JSON.parse(db.getSetting('match.ok') || '[]')); } catch { return new Set(); } };

/** 確認對應沒錯（「待確認對應」點進去按的）：這一列的蝦皮身分都記下來，之後照扣庫存 */
export function confirmMatch(keys) {
  db.setSetting('match.ok', JSON.stringify([...new Set([...matchOk(), ...keys])]));
}

/**
 * 清單上的一列有任何一個身分已經對到商品，就把它其他的身分也記上去（同步時跑，js/cloud/sync.js）。
 * 例如以前只記了選項ID：之後貼上的清單（沒有選項ID）靠名稱｜規格也對得到。
 * 不猜的：對到兩個商品、有一個身分本來就記在好幾個商品上、對應待確認的（keys.matchIssue：例如 A 牌的標題對到 B 牌的商品）——
 * 錯的對應一學就擴散到其他身分，越錯越多。回傳有沒有改
 */
export function learnKeys(lines) {
  const products = db.all('catalog');
  const owner = new Map();
  const shared = new Set(); // 記在好幾個商品上的身分
  for (const p of products) for (const k of shopeeOf(p)) { if (owner.has(k)) shared.add(k); owner.set(k, p.id); }
  const brands = shopeeBrands(products);
  const ok = matchOk();
  const add = new Map(); // 商品 id → 要加的鍵
  for (const l of lines) {
    const keys = itemKeys(l);
    if (keys.some((k) => shared.has(k))) continue;
    const ids = new Set(keys.map((k) => owner.get(k)).filter(Boolean));
    if (ids.size !== 1) continue;
    const [id] = ids;
    if (matchIssue(l, { brand: db.get('catalog', id)?.brand, brands, ok })) continue;
    for (const k of keys) {
      if (owner.has(k)) continue;
      owner.set(k, id);
      if (!add.has(id)) add.set(id, []);
      add.get(id).push(k);
    }
  }
  for (const [id, keys] of add) addKeys(id, keys); // 沒對到別的商品的才加，不用再檢查
  return add.size > 0;
}

/**
 * AI 匯入（js/stock-import.js 的匯入計畫）：新的商品建立＋庫存批（記「匯入」異動）；
 * 匯入前就已經有的（品牌＋名稱＋規格一樣）只更新價格、狀態。同一份裡重複的不合併：可能是不同的東西，庫存不能丟
 */
export function importPlan(plan) {
  const byKey = new Map(db.all('catalog').map((p) => [sameKey(p), p]));
  const items = [];
  let update = 0;
  for (const x of plan) {
    const old = byKey.get(sameKey(x.product));
    const fields = Object.fromEntries(Object.entries(x.product).filter(([, v]) => v != null && v !== ''));
    fields.status ??= firstOf('status');
    if (old) {
      const next = { price_auction: fields.price_auction ?? old.price_auction, price_mall: fields.price_mall ?? old.price_mall };
      db.update('catalog', old.id, { ...next, ...(x.product.status ? { status: x.product.status } : {}) });
      logPrices(old.id, old, next);
      update++;
      continue;
    }
    const product = db.insert('catalog', fields);
    logPrices(product.id, {}, fields);
    items.push({ product, lots: x.lots });
  }
  const lots = stock.importLots(items, { reason: '匯入' });
  return { fresh: items.length, update, lots };
}
