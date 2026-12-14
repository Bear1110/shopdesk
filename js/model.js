// 畫面要的資料（不碰畫面）：訂單紀錄最後一段（js/inbox.js）＋打勾記錄（marks）算出來的清單、揀貨批次、訂單總覽、商品儲位。
// 規則都在 js/orders.js（有測試）；這裡只負責「每次重畫從哪裡拿、算一次就好」。

import * as db from './db.js';
import * as inbox from './inbox.js';
import * as batches from './batch.js';
import * as photos from './photos.js';
import { aliasSettings } from './history.js';
import { parseSheet, batchSplit, allOrders, infoOf } from './orders.js';
import { stockByProduct, shopeeIndex } from './inventory.js';
import { firstOf } from './lists.js';

// 解析過的清單留著：訂單紀錄一千多列，每點一下都會重畫。存的清單（inbox.current() 回傳同一個物件）、欄位對應、今天都沒變就不重算
let memo = { box: undefined, key: '', parsed: null };
function parsedOf(box, today) {
  const extra = aliasSettings();
  const key = `${today}|${JSON.stringify(extra)}`;
  if (memo.box !== box || memo.key !== key) memo = { box, key, parsed: box ? parseSheet(box.values, { extra, today }) : null };
  return memo.parsed;
}

/**
 * shop：頁面上面選的賣場（'' 全部；選的賣場不在清單上了也當作全部）。回傳：
 *   lines／past 只有選的賣場的（allLines 全部賣場：揀貨批次、包好時用）；shopNames 有寫名稱的賣場；
 *   split（用到才算）揀貨批次：batch 這批的、next 下一批、missing 這批但不在清單上的；
 *   orders（用到才算）訂單總覽（js/orders.js 的 allOrders，商品對到的帶上 name／productId／自己的照片）；products（用到才算）蝦皮商品鍵 → 商品儲位、照片
 */
export function model({ shop: wanted = '' } = {}) {
  const box = inbox.current();
  const today = db.today();
  const parsed = parsedOf(box, today);
  const allLines = parsed?.lines ?? [];
  const marks = new Set(db.all('marks').map((m) => m.key));
  const batch = batches.current(marks);
  const shopNames = (parsed?.shops ?? []).map((s) => s.shop).filter(Boolean);
  const shop = shopNames.includes(wanted) ? wanted : '';
  const inShop = (x) => !shop || x.shop === shop;
  const lines = shop ? allLines.filter(inShop) : allLines;
  const past = (parsed?.past ?? []).filter(inShop);
  let split = null;
  let orders = null;
  let products = null;
  return {
    box, parsed, today, allLines, lines, past, marks, batch, shopNames, shop, inShop,
    multiShop: !shop && (parsed?.shops.length ?? 0) > 1, // 看全部而且有好幾個賣場：訂單、揀貨單標出賣場
    get split() {
      if (!split) {
        const s = batchSplit(allLines, marks, batch?.orders ?? new Set()); // 用全部賣場算：別的賣場的訂單不會被當成「不在清單上」
        split = { ...s, batch: s.batch.filter(inShop), next: s.next.filter(inShop) };
      }
      return split;
    },
    get orders() { // 訂單裡的商品對到自己的商品的話，帶上自己的名稱、照片（跟揀貨單一樣：大字寫自己的、小字寫蝦皮的）
      return (orders ??= allOrders({ lines, past }, { marks, today }).map((o) => ({ ...o, items: o.items.map((i) => {
        const info = infoOf(i, this.products);
        return info ? { ...i, name: info.label, productId: info.productId, image: info.image || i.image } : i;
      }) })));
    },
    get products() { return (products ??= shopeeIndex(db.all('catalog'), stockByProduct(db.all('lots'), today), { photos: photos.firsts(), normal: firstOf('condition'), today })); },
  };
}
