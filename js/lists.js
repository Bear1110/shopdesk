// 使用者可以自己加的清單（settings list.<名稱>，一行一個）：商品狀態、批的狀況、異動原因、常用地點。
// 預設值在 js/inventory.js 的 LIST_DEFAULTS。資料層（js/stock.js、js/catalog.js）和畫面都從這裡拿，不要把選項寫死。

import * as db from './db.js';
import { LIST_DEFAULTS, parseList, collator } from './inventory.js';

/** 存的清單（沒存過就是預設）：設定頁編輯的就是這份 */
export function savedList(name) {
  const saved = parseList(db.getSetting(`list.${name}`));
  return saved.length ? saved : LIST_DEFAULTS[name] ?? [];
}

/** 選項：存的清單；地點另外加上庫存批用過的地點 */
export function listOf(name) {
  const base = savedList(name);
  if (name !== 'location') return base;
  return [...new Set([...base, ...db.all('lots').map((l) => l.location).filter(Boolean)])].sort(collator.compare);
}

/** 第一個是預設（新商品的狀態、新進貨的狀況） */
export const firstOf = (name) => listOf(name)[0] ?? '';

/** 存清單（文字，一行一個） */
export function saveList(name, text) {
  db.setSetting(`list.${name}`, parseList(text).join('\n'));
}
