// 調價申請的規則（純函式，測試在 test/reprice-rules.test.mjs）：申請單號、把填的價格整理成要改的項目、給 AI agent 的指令。
// 寫入在 js/reprice.js，畫面在 js/reprice-ui.js。

import { PRICE_FIELDS, SELL_FIELDS, productLabel, optionIds } from './inventory.js';

/**
 * 申請單號：申請的台灣時間（local 'YYYY-MM-DD HH:MM'＋秒 sec）→ '1218-143205'（看得出哪天幾點申請的）。
 * 帶到秒：兩台裝置同一分鐘申請也不會撞號；這台已經有同一個號（taken）就加 -2、-3
 */
export function requestNo(local, sec = '00', taken = new Set()) {
  const m = String(local).match(/^\d{4}-(\d\d)-(\d\d) (\d\d):(\d\d)/);
  const base = m ? `${m[1]}${m[2]}-${m[3]}${m[4]}${String(sec).padStart(2, '0')}` : String(local);
  let no = base;
  for (let n = 2; taken.has(no); n++) no = `${base}-${n}`;
  return no;
}

const MONEY = new Intl.NumberFormat('zh-TW', { maximumFractionDigits: 2 }); // 共用一個：每次 toLocaleString 帶選項都要重建（統計頁一列一次）
const money = (n) => `$${MONEY.format(Number(n))}`;

/**
 * 申請表上填的 → 要改的項目。drafts：[{ products: [商品…], targets: { price_auction: '399', price_mall: '' }, reason }]，
 * 一組可以是好幾個規格（「所有款」用同一個價），空白的價格不改。
 * 一個商品一個賣場一項：{ product_id, field, old（申請時的價格）, target, reason（這組為什麼改，可以空白） }。
 * 跟現在一樣的價格也照樣列（申請的人可能知道蝦皮上不是這個價），只是標出來。價格不是正數丟錯
 */
export function draftItems(drafts) {
  const items = [];
  for (const { products, targets, reason } of drafts) {
    const why = String(reason ?? '').trim();
    for (const field of SELL_FIELDS) {
      const raw = String(targets?.[field] ?? '').trim().replace(/[$,，\s]/g, '');
      if (!raw) continue;
      const target = Number(raw);
      if (!Number.isFinite(target) || target <= 0) throw new Error(`「${products.map(productLabel).join('、')}」的${PRICE_FIELDS[field].label}要填大於 0 的數字`);
      for (const product of products) items.push({ product_id: product.id, field, old: Number(product[field]) || 0, target, reason: why });
    }
  }
  if (!items.length) throw new Error('至少填一個要改的價格');
  return items;
}

/** 價格紀錄的備註：「調價申請 單號：原因」 */
export const priceNote = (no, reason) => `調價申請 ${no}${reason ? `：${reason}` : ''}`;

/** 進度：幾項、勾了幾項有調 */
export const progress = (items) => ({ total: items.length, done: items.filter((i) => i.result === 'done').length });

/**
 * 給 AI agent 的指令：到蝦皮賣家中心改價格，改完逐項回報。products：id → 商品（被刪掉的商品也列，只是寫名稱不明）
 */
export function agentPrompt(req, items, products) {
  const lines = items.map((it, n) => {
    const p = products.get(it.product_id);
    const name = p ? productLabel(p) : '（這個商品已經刪掉了）';
    const ids = p ? optionIds(p) : [];
    return `${n + 1}. 【${PRICE_FIELDS[it.field].short}】${name}｜${ids.length ? `蝦皮選項ID ${ids.join('、')}` : '沒有選項ID，用名稱和規格找'}｜現在 ${it.old ? money(it.old) : '（我們沒記）'} → 改成 ${money(it.target)}${it.reason ? `（${it.reason}）` : ''}`;
  });
  return [
    `請到蝦皮賣家中心改價格（調價申請 ${req.no}）。`,
    ...(req.note ? [`申請的人說：${req.note}`] : []),
    '',
    '要改的（【賣場】商品｜蝦皮選項ID｜價格）：',
    ...lines,
    '',
    '規則：',
    '- 【拍賣】改拍賣賣場、【商城】改商城賣場；只改上面列的規格的價格，其他（庫存、名稱、別的規格）都不要動。',
    '- 有選項ID 的用選項ID 找規格；沒有的用名稱和規格找。找不到、或同一個商品有好幾個很像的規格（盒損、即期、出清…）分不清楚的，不要改，回報給我。',
    '- 改完逐項回報：編號、改好了或沒改（沒改寫原因）。',
  ].join('\n');
}
