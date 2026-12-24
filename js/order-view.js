// 訂單的顯示片段（訂單頁的卡片／清單、出貨區的包貨共用）和「包好一筆」（扣庫存、提示、可以復原）。

import * as db from './db.js';
import * as packing from './packing.js';
import { shopeeSub } from './orders.js';
import { itemKey, itemKeys } from './keys.js';
import { productLabel } from './inventory.js';
import { orderRevenue } from './stats.js';
import { esc, fmt, icon, toast } from './ui.js';
import { render, current, shopTag, goneTag, nameWithMark } from './view.js';

export const URGENCY_TAG = { late: '<span class="tag tag-bad">過期</span>', today: '<span class="tag tag-warn">今天出</span>' };

// 寄出了、取消了是在這裡記的（本站的紀錄），不是去蝦皮查的：寫「本站記」，跟「蝦皮：已安排出貨」（蝦皮清單上的狀態）分得出來
export const STATE_TAG = {
  shipped: '<span class="tag" title="在這裡按的「寄出了」，不是蝦皮的狀態">本站記：寄出了</span>', cancelled: '<span class="tag tag-plain" title="在這裡按的「取消了」，不是蝦皮的狀態">本站記：取消了</span>',
};
/** 賣場自己一行（好幾個賣場才有）：放在訂單編號和標籤中間，名稱長短不會讓標籤有的換行、有的沒有 */
export const shopLine = (o, showShop) => (showShop && o.shop ? `<div class="order-shop">${shopTag(o.shop, null, showShop)}</div>` : '');
export const orderTags = (o) => `<div class="order-head">${o.state === 'gone' ? goneTag(o.last) : STATE_TAG[o.state] ?? ''}${o.state === 'open' && o.status === '已處理' ? '<span class="tag tag-plain">蝦皮：已安排出貨</span>' : ''}${URGENCY_TAG[o.urgency] ?? ''}${o.packed && o.state === 'open' ? '<span class="tag">包好了</span>' : ''}</div>`;
/** 這筆多少錢：買家實付，沒有的話商品小計加起來（stats.orderRevenue，跟統計的營業額同一個算法）；都沒有不寫 */
export function orderTotal(o) {
  const n = orderRevenue(o);
  return n == null ? '' : `<b class="order-total" title="${o.paid ? '買家實付' : '商品小計加起來（沒有買家實付）'}">$${fmt(n, 0)}</b>`;
}
/** 訂單卡、包貨視窗最上面：訂單編號＋賣場短名同一行（短名不會長到換行），這筆總額靠右 */
export const orderTop = (o, showShop, cls = '') => `<div class="order-top ${cls}">${copyBtn(o.order_no, '訂單編號')}${showShop && o.shop ? shopTag(o.shop, null, showShop) : ''}${orderTotal(o)}</div>`;
export const copyBtn = (text, label, cls = 'order-no') => `<button type="button" class="${cls}" data-action="copy" data-text="${esc(text)}" title="複製${label}">${esc(text)}</button>`;
/**
 * 清單上的訂單：還沒包的「去包這筆」到包貨頁逐項勾（跟包貨一樣的檢查，不在這裡一鍵包好）；包好的「取消包好」（會先確認、加回庫存）
 */
export const packBtn = (o) => (o.packed
  ? `<button type="button" class="btn btn-sm btn-outline" data-action="unpack-order" data-order="${esc(o.order_no)}">取消包好</button>`
  : `<button type="button" class="btn btn-sm btn-primary" data-action="pack-open" data-order="${esc(o.order_no)}">${icon('box')}去包這筆</button>`);
/** 有訂單連結就是「在蝦皮開啟」（訂單卡、包貨）。試算表來的：只收 https */
export const shopeeLink = (o, cls = 'btn-ghost') => (/^https:\/\//i.test(o.link ?? '') ? `<a class="btn ${cls} btn-sm" href="${esc(o.link)}" target="_blank" rel="noopener noreferrer">${icon('external')}在蝦皮開啟</a>` : '');
/** 訂單的按鈕：清單上的「去包這筆／取消包好」（packBtn）；要確認的「寄出了／取消了」；其他沒有。有訂單連結就加「在蝦皮開啟」 */
export const orderActions = (o) => [
  shopeeLink(o),
  o.state === 'open' ? packBtn(o) : '',
  o.state === 'gone' ? `<button type="button" class="btn btn-outline btn-sm" data-action="gone-cancel" data-order="${esc(o.order_no)}">取消了</button>
    <button type="button" class="btn btn-primary btn-sm" data-action="gone-shipped" data-order="${esc(o.order_no)}">${icon('tick')}寄出了</button>` : '',
].join('');
export const finished = (o) => o.packed || o.state === 'shipped' || o.state === 'cancelled';
/**
 * 商品名稱＋規格（揀好的前面有 ✓，css 的 .picked > .item-label）；對到自己的商品：大字寫自己的、下面小字寫蝦皮的（跟揀貨單一樣）。
 * 名稱旁的「›」「未對應」（view.nameWithMark）。包好了、寄出了、取消了的不標「未對應」（finished：已經沒事要做）。link false 只標不連（包貨視窗的品項本身是打勾按鈕）
 */
export const itemLabel = (i, o, link = true) => `<span class="item-label">${nameWithMark(i.name || i.product, { productId: i.productId, key: itemKey(i), keys: i.held && itemKeys(i), held: i.held, shopee: [i.product, i.variant].filter(Boolean).join(' · '), link, flag: !finished(o) })}${i.name
  ? `<span class="text-muted item-shopee">${esc(shopeeSub({ ...i, sku: i.option_sku || i.sku }))}</span>`
  : i.variant ? `<span class="text-muted"> · ${esc(i.variant)}</span>` : ''}</span>`;
/**
 * 包貨時最容易漏的：買家／賣家備註（「不要放發票」這種）。放大、有底色，不要只是小字。
 * 貨到付款不標：錢是物流代收、蝦皮撥款，包貨的人不用收
 */
export const orderNotes = (o) => [['買家備註', o.note], ['賣家備註', o.seller_note]].filter(([, v]) => v)
  .map(([k, v]) => `<p class="order-alert">${icon('message')}<span><b>${k}</b>：${esc(v)}</span></p>`).join('');
/** 買家、物流、期限（訂單卡、包貨模式）。標了「今天出」就不再寫期限；「過期」留著日期，看得出過了多久 */
export const metaLine = (o) => `<p class="text-muted">${[o.buyer, o.carrier, o.ship_by && o.urgency !== 'today' ? `期限 ${o.ship_by}` : ''].filter(Boolean).map(esc).join(' · ')}</p>`;
/** 一單好幾件：寫出來，包的時候數一下 */
export const countLine = (o) => (o.units > 1 ? `<p class="order-count">共 ${o.units} 件${o.items.length > 1 ? `（${o.items.length} 種）` : ''}</p>` : '');
/** 一行寫完這筆買什麼：「洗碗精 ×2、杯墊 ×1」（包貨的清單、開始揀貨選訂單） */
export const itemsBrief = (o) => o.items.map((i) => `${i.name || i.product} ×${i.qty}`).join('、');
export const trackingBtn = (o) => (o.tracking ? copyBtn(o.tracking, '物流單號', 'order-no order-sub') : '');

/** 包好一筆：扣庫存（js/packing.js），有在用商品的話提示扣了什麼、可以復原 */
export function packOne(orderNo, m = current()) {
  const r = packing.pack(orderNo, { lines: m.allLines, products: m.products, marks: m.marks });
  // 已經包好了（連點、別台裝置剛包好）：不給「復原」，不然會把別人的包好撤掉、庫存加回去
  if (r.already) { toast('這筆已經包好了，沒有重複扣庫存', 'info'); return; }
  if (!db.count('catalog')) return; // 沒在用商品／庫存：跟以前一樣，不提示
  const warn = r.short.length || r.unmapped || r.held;
  toast(packMessage(r), warn ? 'info' : 'success', { action: { label: '復原', run: () => { packing.unpack(orderNo); render(); } }, timeout: warn ? 10000 : 6000 });
}

/** 「已包好。扣庫存：Fairy 洗碗精 檸檬 −2（A倉）；庫存不夠：…；1 件還沒對應商品，沒扣」 */
export function packMessage(r, done = '已包好') {
  const parts = [
    r.shipped.length && `扣庫存：${r.shipped.map((s) => `${productLabel(s.product)} −${s.n}（${s.places.join('、')}）`).join('、')}`,
    r.short.length && `庫存不夠：${r.short.map((s) => `${productLabel(s.product)} 差 ${s.n}`).join('、')}`,
    r.unmapped && `${r.unmapped} 件還沒對到商品，沒扣（到「商品」對應）`,
    r.held && `${r.held} 件對應待確認，沒扣（確認後到「商品」自己扣）`,
  ].filter(Boolean);
  return `${done}。${parts.join('；') || '沒有要扣的庫存。'}`;
}
