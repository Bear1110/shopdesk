// 猜對應：還沒對到商品的蝦皮商品，最可能是哪幾個自己的商品（純函式，測試在 test/match.test.mjs）。只猜、不自動對：畫面列出來給人點。
//
// 不是搜尋（「有沒有出現這幾個字」），是打分數：
// - 文字先整理（全形轉半形、轉小寫），中文每兩個字一組、英文一個字一組（算兩倍、縮寫也算），看「自己商品的名稱」有多少出現在蝦皮的標題＋規格裡
//   （蝦皮標題常常很長、塞很多字，所以看自己的名稱被蓋到多少，不看兩邊多像）
// - 品牌出現在蝦皮標題裡加分、沒出現扣分；容量（320ml、800ml、10錠）一樣加分、不一樣扣很多分（通常就是不同的東西）
// - 蝦皮的規格字（檸檬、蘋果）出現在自己商品裡加分
// - 同一個蝦皮商品的別的規格已經對到某個商品：同品牌、同名稱的商品加分（例如 Fairy 檸檬對好了，蘋果就先猜 Fairy）

import { productLabel, shopeeOf } from './inventory.js';

const SIZE = /(\d+(?:\.\d+)?)\s*(ml|kg|g|l|cm|mm|錠|入|片|顆|包|罐|瓶|支|抽|捲)(?![a-z])/g;
const HAN = /\p{Script=Han}+/gu;

const clean = (s) => String(s ?? '').normalize('NFKC').toLowerCase();

/** 文字 → { words: 中文兩字一組＋英文字, sizes: 容量 } */
export function tokens(s) {
  const t = clean(s);
  const sizes = new Set([...t.matchAll(SIZE)].map((m) => `${Number(m[1])}${m[2]}`));
  const rest = t.replace(SIZE, ' ');
  const words = new Set((rest.match(/[a-z]{2,}/g) ?? []));
  for (const run of rest.match(HAN) ?? []) {
    if (run.length === 1) words.add(run);
    for (let i = 0; i + 1 < run.length; i++) words.add(run.slice(i, i + 2));
  }
  return { words, sizes };
}

const overlap = (a, b) => [...a].filter((x) => b.has(x)).length;
// 自己的字有沒有出現在蝦皮那邊：英文縮寫也算（Mois → moisturiser）
const found = (w, shop) => shop.has(w) || (/^[a-z]{3,}$/.test(w) && [...shop].some((x) => x.startsWith(w)));
// 英文字（品名、系列名：hydrating、platinum）比中文兩字一組更能分出是哪一個，算兩倍
const weight = (w) => (/^[a-z]/.test(w) ? 2 : 1);

/**
 * 一個蝦皮商品（{ product, variant, product_id }）對一個自己的商品的分數。
 * family：同一個蝦皮商品ID 的別的規格已經對到的商品（同品牌、同名稱的加分）
 */
// 自己商品的拆字結果：商品幾百個、每個蝦皮商品都要比一輪，存起來（商品改了是新的物件，自然重算）
const cache = new WeakMap();
const mineOf = (p) => {
  if (!cache.has(p)) cache.set(p, tokens(`${p.name ?? ''} ${p.spec ?? ''}`)); // 品牌另外算（下面），不重複扣
  return cache.get(p);
};

export function score(item, p, family = []) {
  const shop = tokens(`${item.product} ${item.variant ?? ''}`);
  const variant = tokens(item.variant);
  const mine = mineOf(p);
  if (!mine.words.size) return 0;
  const total = [...mine.words].reduce((n, w) => n + weight(w), 0);
  let s = [...mine.words].reduce((n, w) => n + (found(w, shop.words) ? weight(w) : 0), 0) / total;
  const brand = clean(p.brand).replace(/\s+/g, '');
  if (brand) s += clean(`${item.product} ${item.variant ?? ''}`).replace(/\s+/g, '').includes(brand) ? 0.3 : -0.3;
  if (mine.sizes.size && shop.sizes.size) s += overlap(mine.sizes, shop.sizes) ? 0.3 : -0.5;
  if (variant.words.size && overlap(variant.words, mine.words)) s += 0.15;
  // 同一個蝦皮商品（同一個商品ID）的別的規格對到的：很強的線索（標題很短、看不出來時靠這個）
  if (family.some((f) => f.id === p.id)) s += 0.15;
  else if (family.some((f) => clean(f.brand) === clean(p.brand) && clean(f.name) === clean(p.name))) s += 0.35;
  return s;
}

/** 分數到這裡以上才列出來 */
export const MIN_SCORE = 0.6;

/**
 * 猜：item 是 pickList 的一列（還沒對到的蝦皮商品），lines：清單上的列（找同一個蝦皮商品ID 的別的規格）。
 * 回傳最多 n 個 [{ product, score }]，分數高的在前；都太低回傳 []
 */
export function guess(item, products, { lines = [], n = 3 } = {}) {
  const owner = new Map();
  for (const p of products) for (const k of shopeeOf(p)) owner.set(k, p);
  const family = item.product_id
    ? [...new Set(lines.filter((l) => l.product_id === item.product_id).map((l) => owner.get(`opt:${l.option_id}`) ?? owner.get(`${l.product}｜${l.variant}`)).filter(Boolean))]
    : [];
  return products.map((p) => ({ product: p, score: score(item, p, family) }))
    .filter((x) => x.score >= MIN_SCORE)
    .sort((a, b) => b.score - a.score || productLabel(a.product).length - productLabel(b.product).length)
    .slice(0, n);
}
