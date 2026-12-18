// 訂單（#orders）：清單上的訂單＋以前撈到過的（訂單總覽，js/order-state.js 的 allOrders）、包好了（js/packing.js 扣庫存）、
// 「要確認」的訂單（最新一次沒撈到）確認寄出了還是取消了。

import * as db from './db.js';
import * as sync from './cloud/sync.js';
import * as packing from './packing.js';
import { ARCHIVE_TAB } from './config.js';
import { pickList, shopeeSub, quickFilters, applyFilter } from './orders.js';
import { packMark, voidMark, sentMark, pickKeyOf, itemKey } from './keys.js';
import { productLabel } from './inventory.js';
import { orderRevenue } from './stats.js';
import { $, modal, esc, fmt, icon, toast, matches, thumb, filterChip, applyIcons, local, guide, info, openModal, modalHeader } from './ui.js';
import { page, state, render, current, fetchLine, sourceProblem, noPending, shopTabs, shopTag, bindShopTab, goneCount, goneNote, GONE_LABEL, GONE_TAG, nameWithMark, alertRow, alertsOf } from './view.js';


const URGENCY_TAG = { late: '<span class="tag tag-bad">過期</span>', today: '<span class="tag tag-warn">今天出</span>' };

/** 要確認的超過這麼多筆，「全部當作寄出了」才直接擺出來；少的收在說明裡（剛開始用、舊訂單不多時還是找得到，不用按會扣庫存的「寄出了」） */
const BULK_SENT_MIN = 5;
/** 手機寬度（跟 css 的 599px 斷點、tabbar 的 mobile 一樣；tabbar.js 跟 reze-helper 共用，不從那裡匯出） */
const MOBILE = matchMedia('(max-width: 599px)');
const isMobile = () => MOBILE.matches;
MOBILE.addEventListener('change', () => { if (state.tab === 'orders') render(); }); // 轉成直的：清單換回卡片（手機沒有切換、也沒有清單的樣式）

/** 「全部當作寄出了（不扣庫存）」：多的直接擺出來，少的收在說明裡 */
function bulkSentRow(gone) {
  const html = `<div><p class="form-hint">剛開始用、這些是以前就出過的貨（庫存早就算過了）：一次清掉、不扣庫存。</p></div>
    <button type="button" class="btn btn-outline btn-sm" data-action="gone-all-sent">全部當作寄出了（不扣庫存）</button>`;
  return gone >= BULK_SENT_MIN ? `<div class="settings-row">${html}</div>` : guide('剛開始用？以前就出過的貨一次清掉', html);
}

const SCOPES = {
  todo: { label: '還沒包', test: (o) => o.state === 'open' && !o.packed },
  gone: { label: GONE_LABEL, test: (o) => o.state === 'gone' },
  all: { label: '全部', test: () => true },
};

/**
 * 這次畫面的訂單，一次算好往下傳：every 總覽（清單上的＋以前撈到的）→ 只看某個商品的（#orders=<key>）→ scoped 照範圍
 * （篩選膠囊的筆數照這個算）→ filtered 套用篩選
 */
function ordersFor(m, scope) {
  const every = m.orders;
  const item = state.orderItem;
  const all = item ? every.filter((o) => o.items.some((i) => pickKeyOf(i, m.products, i.productId ? i : null) === item)) : every; // 對到的商品已經帶 productId（allOrders），不用再查一次
  const scoped = all.filter(SCOPES[scope].test);
  return { all, scoped, filtered: applyFilter(scoped, state.orderFilter) };
}

/** 搜尋：打字時只重跑這一步 */
const searched = (orders) => orders.filter((o) =>
  matches(state.q.orders, o.order_no, o.shop, o.buyer, o.note, o.carrier, o.tracking, ...o.items.map((i) => `${i.name ?? ''} ${i.product} ${i.variant}`)));

const STATE_TAG = {
  gone: GONE_TAG, shipped: '<span class="tag">寄出了</span>', cancelled: '<span class="tag tag-plain">取消了</span>',
};
/** 賣場自己一行（好幾個賣場才有）：放在訂單編號和標籤中間，名稱長短不會讓標籤有的換行、有的沒有 */
const shopLine = (o, showShop) => (showShop && o.shop ? `<div class="order-shop">${shopTag(o.shop, null, showShop)}</div>` : '');
const orderTags = (o) => `<div class="order-head">${STATE_TAG[o.state] ?? ''}${o.state === 'open' && o.status === '已處理' ? '<span class="tag tag-plain">蝦皮：已安排出貨</span>' : ''}${URGENCY_TAG[o.urgency] ?? ''}${o.packed && o.state === 'open' ? '<span class="tag">包好了</span>' : ''}</div>`;
/** 這筆多少錢：買家實付，沒有的話商品小計加起來（stats.orderRevenue，跟統計的營業額同一個算法）；都沒有不寫 */
function orderTotal(o) {
  const n = orderRevenue(o);
  return n == null ? '' : `<b class="order-total" title="${o.paid ? '買家實付' : '商品小計加起來（沒有買家實付）'}">$${fmt(n, 0)}</b>`;
}
/** 訂單卡、包貨視窗最上面：訂單編號＋賣場短名同一行（短名不會長到換行），這筆總額靠右 */
const orderTop = (o, showShop, cls = '') => `<div class="order-top ${cls}">${copyBtn(o.order_no, '訂單編號')}${showShop && o.shop ? shopTag(o.shop, null, showShop) : ''}${orderTotal(o)}</div>`;
const copyBtn = (text, label, cls = 'order-no') => `<button type="button" class="${cls}" data-action="copy" data-text="${esc(text)}" title="複製${label}">${esc(text)}</button>`;
const packBtn = (o) => `<button type="button" class="btn btn-sm ${o.packed ? 'btn-outline' : 'btn-primary'}" data-action="toggle-pack" data-order="${esc(o.order_no)}">${o.packed ? '取消' : `${icon('tick')}包好了`}</button>`;
/** 訂單的按鈕：清單上的「包好了」；要確認的「寄出了／取消了」；其他沒有。有訂單連結就加「在蝦皮開啟」 */
const orderActions = (o) => [
  /^https:\/\//i.test(o.link ?? '') ? `<a class="btn btn-ghost btn-sm" href="${esc(o.link)}" target="_blank" rel="noopener noreferrer">${icon('external')}在蝦皮開啟</a>` : '', // 試算表來的：只收 https
  o.state === 'open' ? packBtn(o) : '',
  o.state === 'gone' ? `<button type="button" class="btn btn-outline btn-sm" data-action="gone-cancel" data-order="${esc(o.order_no)}">取消了</button>
    <button type="button" class="btn btn-primary btn-sm" data-action="gone-shipped" data-order="${esc(o.order_no)}">${icon('tick')}寄出了</button>` : '',
].join('');
const PACK_TIP = '一次一筆：勾完商品按包好了，自動跳下一筆';
const finished = (o) => o.packed || o.state === 'shipped' || o.state === 'cancelled';
/**
 * 商品名稱＋規格（揀好的前面有 ✓，css 的 .picked > .item-label）；對到自己的商品：大字寫自己的、下面小字寫蝦皮的（跟揀貨單一樣）。
 * 名稱旁的「›」「未對應」（view.nameWithMark）。包好了、寄出了、取消了的不標「未對應」（finished：已經沒事要做）。link false 只標不連（包貨視窗的品項本身是打勾按鈕）
 */
const itemLabel = (i, o, link = true) => `<span class="item-label">${nameWithMark(i.name || i.product, { productId: i.productId, key: itemKey(i), link, flag: !finished(o) })}${i.name
  ? `<span class="text-muted item-shopee">${esc(shopeeSub({ ...i, sku: i.option_sku || i.sku }))}</span>`
  : i.variant ? `<span class="text-muted"> · ${esc(i.variant)}</span>` : ''}</span>`;
/**
 * 包貨時最容易漏的：買家／賣家備註（「不要放發票」這種）。放大、有底色，不要只是小字。
 * 貨到付款不標：錢是物流代收、蝦皮撥款，包貨的人不用收
 */
const orderNotes = (o) => [['買家備註', o.note], ['賣家備註', o.seller_note]].filter(([, v]) => v)
  .map(([k, v]) => `<p class="order-alert">${icon('message')}<span><b>${k}</b>：${esc(v)}</span></p>`).join('');
/** 買家、物流、期限（訂單卡、包貨模式）。標了「今天出」就不再寫期限；「過期」留著日期，看得出過了多久 */
const metaLine = (o) => `<p class="text-muted">${[o.buyer, o.carrier, o.ship_by && o.urgency !== 'today' ? `期限 ${o.ship_by}` : ''].filter(Boolean).map(esc).join(' · ')}</p>`;
/** 一單好幾件：寫出來，包的時候數一下 */
const countLine = (o) => (o.units > 1 ? `<p class="order-count">共 ${o.units} 件${o.items.length > 1 ? `（${o.items.length} 種）` : ''}</p>` : '');
const trackingBtn = (o) => (o.tracking ? copyBtn(o.tracking, '物流單號', 'order-no order-sub') : '');

function orderFilterChips(scoped) {
  const chips = quickFilters(scoped, state.orderFilter);
  return chips.length ? `<div class="filter-chips chips-scroll" role="group" aria-label="快速篩選">${chips.map((f) =>
    filterChip({ action: 'order-filter', label: f.label, count: f.count, on: f.id === state.orderFilter, data: { filter: f.id } })).join('')}</div>` : '';
}

/** showShop：有好幾個賣場時是賣場名稱清單（current().shopNames，標出賣場、配色用），不然 false */
/** noLines：最新一次沒有待出貨時「還沒包」空的那句話（有待出貨傳 ''） */
function orderListHTML(filtered, noLines, showShop, scope, view) {
  const orders = searched(filtered);
  if (!orders.length) {
    const narrowed = state.q.orders || state.orderFilter !== 'all';
    return `<div class="empty-state">${narrowed ? '沒有符合的訂單' : scope === 'gone' ? '沒有要確認的訂單' : scope === 'todo' ? noLines || '全部包好了 🎉' : '沒有訂單'}</div>`;
  }
  return view === 'list' ? orderTable(orders, showShop) : `<div class="order-grid">${orders.map((o) => orderCard(o, showShop)).join('')}</div>`;
}

/** 清單：一筆一列，一次看比較多筆。只在電腦上出現（手機一律卡片），放得下，不包 .table-wrap */
function orderTable(orders, showShop) {
  const carrier = orders.some((o) => o.carrier || o.tracking); // 都沒有物流資料：整欄不列
  return `<table class="order-table">
    <thead><tr><th>訂單</th><th>期限</th><th>商品</th>${carrier ? '<th>物流</th>' : ''}<th></th></tr></thead>
    <tbody>${orders.map((o) => `<tr class="${finished(o) ? 'row-skip done' : ''} ${o.urgency}">
      <td class="o-no">${copyBtn(o.order_no, '訂單編號')}${shopLine(o, showShop)}${orderTags(o)}<div class="text-muted">${esc(o.buyer)}</div>${orderTotal(o)}</td>
      <td>${esc(o.ship_by)}</td>
      <td class="o-items">${countLine(o)}${o.items.map((i) => `<div class="${i.picked ? 'picked' : ''}">${itemLabel(i, o)} <b>×${i.qty}</b></div>`).join('')}${orderNotes(o)}</td>
      ${carrier ? `<td class="o-carrier">${esc(o.carrier)}<br>${trackingBtn(o)}</td>` : ''}
      <td class="o-act">${orderActions(o)}</td>
    </tr>`).join('')}</tbody></table>`;
}

function orderCard(o, showShop) {
  return `<article class="order-card ${finished(o) ? 'done' : ''} ${o.urgency}">
    ${orderTop(o, showShop)}
    ${orderTags(o)}
    ${metaLine(o)}
    ${o.tracking ? `<p class="text-muted">物流單號 ${trackingBtn(o)}</p>` : ''}
    ${countLine(o)}
    <ul class="order-items">${o.items.map((i) => `<li class="${i.picked ? 'picked' : ''}">${i.image ? thumb(i.image) : ''}${itemLabel(i, o)}<b>×${i.qty}</b></li>`).join('')}</ul>
    ${orderNotes(o)}
    <div class="order-actions">${orderActions(o)}</div>
  </article>`;
}

export function renderOrders(item) {
  state.orderItem = item ? decodeURIComponent(item) : ''; // #orders=<揀貨單的 key>：只看有那個商品的訂單
  const m = current();
  const gone = goneCount(m);
  const scope = state.orderScope === 'gone' && !gone ? 'todo' : state.orderScope; // 沒有要確認的了：看「還沒包」
  const { all, scoped, filtered } = ordersFor(m, scope);
  const count = (k) => all.filter(SCOPES[k].test).length;
  const problem = sourceProblem(m);
  const noLines = m.lines.length ? '' : noPending(m);
  const todo = count('todo');
  const mobile = isMobile();
  const packStart = todo && !problem; // 手機上是一整條大按鈕（跟揀貨頁的「開始揀貨」一樣），電腦放在標題列
  const confirming = scope === 'gone'; // 看「要確認」（沒有要確認的了 scope 會是 todo）
  const view = mobile ? 'card' : state.orderView; // 手機上清單排出來跟卡片差不多：一律卡片，不放切換
  const itemName = state.orderItem && (pickList(m.lines, { products: m.products }).find((p) => p.key === state.orderItem)?.product ?? '這個商品');
  page.innerHTML = `
    <section class="card">
      <div class="card-header">
        <h3>${icon('clipboard')}訂單${problem ? '' : info(`一筆訂單會這樣走：蝦皮進單 → 蝦皮安排出貨 → 你在這裡按「包好了」 → 從蝦皮的待出貨消失（寄出了）。
揀貨和「還沒包」只看你有沒有按「包好了」；標「蝦皮：」的只是蝦皮那邊的狀態，給你參考。
「全部」還有之前在蝦皮出現過的（最近約一個半月，更早的在試算表「${sync.tabTitle(ARCHIVE_TAB)}」）。
包好了會自動扣庫存（對到商品的）；點訂單編號、物流單號可以複製。`)}<small class="card-meta">還沒包 ${todo} 筆 · 總共 ${all.length} 筆</small></h3>
        <div class="header-actions">
          ${shopTabs(m)}
          ${packStart && !mobile ? `<button type="button" class="btn btn-primary btn-sm" data-action="pack-start" title="${PACK_TIP}">${icon('box')}開始包</button>` : ''}
        </div>
      </div>
      ${fetchLine(m)}
      ${packStart && mobile ? `<button type="button" class="btn btn-primary batch-cta" data-action="pack-start" title="${PACK_TIP}">${icon('box')}開始包<small>還沒包 ${todo} 筆</small></button>` : ''}
      ${alertsOf([
        !confirming && !problem && goneNote(m),
        confirming && alertRow({ tone: 'note', title: '一筆一筆確認後按「寄出了」或「取消了」', sub: '寄出了：對到商品的會扣庫存。不確定的先到蝦皮看：有「在蝦皮開啟」就點它，沒有的點訂單編號複製、到蝦皮搜尋。' }),
      ])}
      ${confirming ? bulkSentRow(gone) : ''}
      ${state.orderItem ? `<div class="filter-chips"><span class="filter-chip active">只看有「${esc(itemName)}」的訂單 <a class="chip-x" href="#orders" aria-label="看全部訂單">${icon('x')}</a></span></div>` : ''}
      <div class="list-toolbar">
        ${problem ? '' : `<input class="search-input" id="search" type="search" placeholder="搜尋訂單、買家、商品…" title="可以搜訂單編號、買家、商品、物流單號" value="${esc(state.q.orders)}">`}
        <select id="order-scope" data-segmented aria-label="範圍">${Object.entries(SCOPES).filter(([k]) => k !== 'gone' || gone).map(([k, v]) =>
          `<option value="${k}" ${scope === k ? 'selected' : ''}>${v.label}${k === 'gone' ? ` ${gone}` : ''}</option>`).join('')}</select>
        ${mobile || problem ? '' : `<select id="order-view" data-segmented aria-label="顯示方式"><option value="card" ${view === 'card' ? 'selected' : ''}>卡片</option><option value="list" ${view === 'list' ? 'selected' : ''}>清單</option></select>`}
      </div>
      ${problem || `${orderFilterChips(scoped)}
      <div id="order-list">${orderListHTML(filtered, noLines, m.multiShop && m.shopNames, scope, view)}</div>`}
    </section>`;
  bindShopTab();
  const scopeEl = $('#order-scope');
  scopeEl.onchange = () => { state.orderScope = scopeEl.value; render(); };
  const viewEl = $('#order-view');
  if (viewEl) viewEl.onchange = () => { state.orderView = viewEl.value; local.set('orderView', viewEl.value); render(); };
  const search = $('#search');
  if (search) search.oninput = (e) => { state.q.orders = e.target.value; $('#order-list').innerHTML = orderListHTML(filtered, noLines, m.multiShop && m.shopNames, scope, view); applyIcons(page); };
}

/** 包好了：順便把這筆訂單的商品都算揀好，自動扣庫存（js/packing.js），提示扣了什麼、可以復原。取消包好就加回去 */
function togglePack(orderNo) {
  const m = current();
  if (m.marks.has(packMark(orderNo))) {
    const back = packing.unpack(orderNo);
    if (back) toast(`已取消包好，${back} 件加回庫存`, 'info');
  } else packOne(orderNo, m);
  render();
}

/** 包好一筆：扣庫存（js/packing.js），有在用商品的話提示扣了什麼、可以復原 */
function packOne(orderNo, m = current()) {
  const r = packing.pack(orderNo, { lines: m.allLines, products: m.products, marks: m.marks });
  if (!db.count('catalog')) return; // 沒在用商品／庫存：跟以前一樣，不提示
  const warn = r.short.length || r.unmapped;
  toast(packMessage(r), warn ? 'info' : 'success', { action: { label: '復原', run: () => { packing.unpack(orderNo); render(); if (pack) drawPack(); } }, timeout: warn ? 10000 : 6000 });
}

// ---------------------------------------------------------------- 包貨模式
// 一次只看一筆訂單：注意事項（貨到付款、備註）在最上面，每個商品放進箱子就點一下打勾，全部勾完才能按「包好了」，
// 按了自動跳下一筆。順序跟「還沒包」一樣（期限早的在前），照目前選的賣場、篩選、搜尋。勾選只在這個視窗裡，不存

let pack = null; // { orderNo, checked: Set<商品的位置>, skipped: Set<訂單編號>, done: 包了幾筆 }

const packQueue = (m) => searched(ordersFor(m, 'todo').filtered).filter((o) => !pack.skipped.has(o.order_no));

function startPack() {
  pack = { orderNo: '', checked: new Set(), skipped: new Set(), done: 0 };
  drawPack();
  modal.addEventListener('close', () => { pack = null; render(); }, { once: true });
}

/** fresh：重算佇列（包好、跳過、復原之後）；打勾只換畫面，用上次算的（不用每點一下就重算全部訂單） */
function drawPack(fresh = true) {
  if (fresh || !pack.view) { const m = current(); pack.view = { queue: packQueue(m), shops: m.multiShop && m.shopNames }; }
  const { queue, shops } = pack.view;
  const o = queue.find((x) => x.order_no === pack.orderNo) ?? queue[0];
  if (!o) {
    openModal(`<div class="modal pack-modal">${modalHeader('包貨')}
      <div class="empty-state">${pack.done ? `包好 ${pack.done} 筆，` : ''}${pack.skipped.size ? `跳過 ${pack.skipped.size} 筆。` : '都包好了 🎉'}</div>
      <div class="form-actions"><span class="spacer"></span>${pack.skipped.size ? '<button type="button" class="btn btn-outline" data-action="pack-again">回頭包跳過的</button>' : ''}<button type="button" class="btn btn-primary" data-action="close-modal">完成</button></div></div>`);
    return;
  }
  if (o.order_no !== pack.orderNo) { pack.orderNo = o.order_no; pack.checked = new Set(); }
  const left = o.items.length - pack.checked.size;
  const item = (i, n) => `<button type="button" class="pack-item ${pack.checked.has(n) ? 'done' : ''}" data-action="pack-tick" data-i="${n}" aria-pressed="${pack.checked.has(n)}">
      <span class="pick-check">${icon('tick')}</span>${i.image ? thumb(i.image) : ''}${itemLabel(i, o, false)}<b class="pack-qty">×${i.qty}</b></button>`;
  openModal(`<div class="modal pack-modal">
    ${modalHeader(`包貨 · 還有 ${queue.length} 筆`)}
    ${orderTop(o, shops, 'pack-head')}
    ${orderTags(o)}
    ${metaLine(o)}
    ${orderNotes(o)}
    ${countLine(o)}
    <div class="pack-items">${o.items.map(item).join('')}</div>
    <p class="form-hint">放進箱子就點一下打勾，全部勾完才能按「包好了」。</p>
    <div class="form-actions">
      <button type="button" class="btn btn-outline" data-action="pack-skip">跳過</button><span class="spacer"></span>
      <button type="button" class="btn btn-primary" data-action="pack-done" ${left ? 'disabled' : ''}>${left ? `還有 ${left} 項沒勾` : `${icon('tick')}包好了，下一筆`}</button>
    </div></div>`);
}

const PACK_ACTIONS = {
  'pack-start': () => startPack(),
  'pack-tick': (el) => { const n = Number(el.dataset.i); if (!pack.checked.delete(n)) pack.checked.add(n); drawPack(false); },
  'pack-skip': () => { pack.skipped.add(pack.orderNo); drawPack(); },
  'pack-again': () => { pack.skipped.clear(); drawPack(); },
  'pack-done': () => { packOne(pack.orderNo); pack.done++; drawPack(); },
};

/** 不在清單上的訂單確認寄出了：跟包好了一樣（對到商品的扣庫存，可以復原） */
function goneShipped(orderNo) {
  const m = current();
  const lines = m.parsed?.past.find((p) => p.order_no === orderNo)?.lines ?? []; // 不在清單上：用最後一次撈到的列
  const r = packing.pack(orderNo, { lines, products: m.products, marks: m.marks });
  toast(db.count('catalog') ? packMessage(r, '已標成寄出') : '已標成寄出', 'success', { action: { label: '復原', run: () => { packing.unpack(orderNo); render(); } } });
  render();
}

/** 加勾選（js/packing.js 的 addMarks），提示可以復原 */
function markOrders(keys, message) {
  const undo = packing.addMarks(keys);
  toast(message, 'success', { action: { label: '復原', run: () => { undo(); render(); } } });
  render();
}

/** 不在清單上的訂單全部當作早就寄出了（不扣庫存）：剛開始用時，以前出過的貨一次清掉 */
function goneAllSent() {
  const keys = current().orders.filter((o) => o.state === 'gone').map((o) => sentMark(o.order_no));
  markOrders(keys, `${keys.length} 筆標成寄出了（沒扣庫存）`);
}

/** 不在清單上的訂單確認取消了：不扣庫存 */
const goneCancel = (orderNo) => markOrders([voidMark(orderNo)], '已標成取消（不扣庫存）');

/** 「已包好。扣庫存：Fairy 洗碗精 檸檬 −2（A倉）；庫存不夠：…；1 件還沒對應商品，沒扣」 */
function packMessage(r, done = '已包好') {
  const parts = [
    r.shipped.length && `扣庫存：${r.shipped.map((s) => `${productLabel(s.product)} −${s.n}（${s.places.join('、')}）`).join('、')}`,
    r.short.length && `庫存不夠：${r.short.map((s) => `${productLabel(s.product)} 差 ${s.n}`).join('、')}`,
    r.unmapped && `${r.unmapped} 件還沒對到商品，沒扣（到「商品」對應）`,
  ].filter(Boolean);
  return `${done}。${parts.join('；') || '沒有要扣的庫存。'}`;
}


export const ACTIONS = {
  ...PACK_ACTIONS,
  'toggle-pack': (el) => togglePack(el.dataset.order),
  'gone-shipped': (el) => goneShipped(el.dataset.order),
  'gone-cancel': (el) => goneCancel(el.dataset.order),
  'gone-all-sent': () => goneAllSent(),
  'show-gone': () => { state.orderScope = 'gone'; location.hash = '#orders'; render(); },
  'order-filter': (el) => { state.orderFilter = el.dataset.filter === state.orderFilter ? 'all' : el.dataset.filter; render(); }, // 再點一次取消
};
