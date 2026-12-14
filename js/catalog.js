// 商品（catalog 表）的寫入都走這裡：存商品、對／拿掉蝦皮商品、AI 匯入。規則（一個蝦皮選項只能對到一個商品）在這裡檢查，
// 哪個畫面寫都一樣。庫存批走 js/stock.js、照片走 js/photos.js。

import * as db from './db.js';
import * as stock from './stock.js';
import { shopeeOf, productLabel } from './inventory.js';
import { sameKey } from './stock-import.js';
import { firstOf } from './lists.js';

/** 這次新加的蝦皮鍵有沒有已經對到別的商品（id：自己，可以是 null）。有的話丟錯。原本就有的不檢查：舊資料重複了也還能改別的欄位 */
function checkShopee(id, keys) {
  const had = new Set(id ? shopeeOf(db.get('catalog', id) ?? {}) : []);
  const mine = new Set(keys.filter((k) => !had.has(k)));
  if (!mine.size) return;
  const clash = db.all('catalog').find((o) => o.id !== id && shopeeOf(o).some((k) => mine.has(k)));
  if (clash) throw new Error(`有蝦皮商品已經對到「${productLabel(clash)}」了：一個蝦皮商品只能對到一個商品`);
}

/** 存商品：id 是 null 就新增。v 裡的 shopee 是逗號分隔的蝦皮鍵。回傳存好的那一列 */
export function saveProduct(id, v) {
  checkShopee(id, String(v.shopee ?? '').split(',').filter(Boolean));
  return id ? db.update('catalog', id, v) : db.insert('catalog', v);
}

export function linkShopee(id, key) {
  checkShopee(id, [key]);
  const p = db.get('catalog', id);
  return db.update('catalog', id, { shopee: [...shopeeOf(p), key].join(',') });
}

export function unlinkShopee(id, key) {
  const p = db.get('catalog', id);
  return db.update('catalog', id, { shopee: shopeeOf(p).filter((k) => k !== key).join(',') });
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
      db.update('catalog', old.id, { price_auction: fields.price_auction ?? old.price_auction, price_mall: fields.price_mall ?? old.price_mall, ...(x.product.status ? { status: x.product.status } : {}) });
      update++;
      continue;
    }
    items.push({ product: db.insert('catalog', fields), lots: x.lots });
  }
  const lots = stock.importLots(items, { reason: '匯入' });
  return { fresh: items.length, update, lots };
}
