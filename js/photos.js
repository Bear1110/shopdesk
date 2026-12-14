// 商品照片：存成壓縮過的 base64 JPEG（photos 表，一張一列、會同步到試算表）。沒有另外的圖片空間，所以要小：
// 長邊縮到 480px、品質往下調，直到一張不超過 MAX_CHARS（試算表一格最多 5 萬字），一個商品最多 MAX_PER_PRODUCT 張。

import * as db from './db.js';

export const MAX_PER_PRODUCT = 10;
export const MAX_CHARS = 38000;
// 全部照片加起來的上限：所有同步的資料一起存在瀏覽器（約 5MB），照片塞滿的話其他資料（打勾、庫存）會存不進去
export const MAX_TOTAL_CHARS = 1_500_000;

/** 全部照片用了多少（字數）：{ used, max } */
export const usage = () => ({ used: db.all('photos').reduce((n, p) => n + String(p.data).length, 0), max: MAX_TOTAL_CHARS });

/** 商品id → [照片列]（照加的順序） */
export function byProduct() {
  const out = {};
  for (const p of db.all('photos')) (out[p.product_id] ??= []).push(p);
  for (const list of Object.values(out)) list.sort((a, b) => a.id - b.id);
  return out;
}

/** 商品id → 第一張的 data（列表、揀貨單用） */
export const firsts = () => Object.fromEntries(Object.entries(byProduct()).map(([id, list]) => [id, list[0].data]));

/** 圖片檔 → 壓縮過的 data URL（瀏覽器的 canvas）；壓不到上限以下就丟錯 */
export async function compress(file) {
  const img = await createImageBitmap(file);
  let max = 480;
  let q = 0.8;
  for (let tries = 0; tries < 12; tries++) {
    const scale = Math.min(1, max / Math.max(img.width, img.height));
    const canvas = document.createElement('canvas');
    canvas.width = Math.max(1, Math.round(img.width * scale));
    canvas.height = Math.max(1, Math.round(img.height * scale));
    canvas.getContext('2d').drawImage(img, 0, 0, canvas.width, canvas.height);
    const url = canvas.toDataURL('image/jpeg', q);
    if (url.length <= MAX_CHARS) return url;
    if (q > 0.5) q -= 0.1; else max = Math.round(max * 0.8);
  }
  throw new Error('這張圖太大、壓不下來，換一張試試');
}

/** 加照片（已經壓縮好的 data URL）。超過張數丟錯 */
export function add(productId, data) {
  if (db.where('photos', (p) => p.product_id === productId).length >= MAX_PER_PRODUCT) throw new Error(`一個商品最多 ${MAX_PER_PRODUCT} 張照片`);
  if (usage().used + data.length > MAX_TOTAL_CHARS) throw new Error('照片的空間滿了（全部商品加起來約 50 張）：先刪掉一些用不到的照片');
  return db.insert('photos', { product_id: productId, data });
}

/** 刪一張照片：回傳刪掉的那列（給「復原」用） */
export function remove(id) {
  const ph = db.get('photos', id);
  if (ph) db.remove('photos', id);
  return ph;
}

/** 復原剛刪的照片（同一個 id，同步時當成沒刪過） */
export const restore = (ph) => db.insert('photos', ph);
