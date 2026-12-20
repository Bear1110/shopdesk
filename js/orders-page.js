// 訂單（#orders）：清單上的訂單＋以前撈到過的（訂單總覽，js/order-state.js 的 allOrders）、包好了（js/packing.js 扣庫存）、
// 「要確認」的訂單（最新一次沒撈到）確認寄出了還是取消了。

import * as db from './db.js';
import * as sync from './cloud/sync.js';
import * as packing from './packing.js';
import { ARCHIVE_TAB } from './config.js';
import { pickList, quickFilters, applyFilter } from './orders.js';
import { packMark, voidMark, sentMark, pickKeyOf } from './keys.js';
import { $, esc, icon, toast, matches, thumb, filterChip, applyIcons, local, guide, info } from './ui.js';
import { page, state, render, current, fetchLine, sourceProblem, noPending, shopTabs, bindShopTab, goneCount, goneNote, GONE_LABEL, alertRow, alertsOf } from './view.js';
import { shopLine, orderTags, orderTotal, orderTop, copyBtn, orderActions, finished, itemLabel, orderNotes, metaLine, countLine, trackingBtn, packOne, packMessage } from './order-view.js';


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
  const packStart = todo && !problem; // 包貨在出貨區（#pack）：這裡只放一個連過去的按鈕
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
          ${packStart ? `<a class="btn btn-outline btn-sm" href="#pack">${icon('box')}去包貨</a>` : ''}
        </div>
      </div>
      ${fetchLine(m)}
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


export const ACTIONS = {
  'toggle-pack': (el) => togglePack(el.dataset.order),
  'gone-shipped': (el) => goneShipped(el.dataset.order),
  'gone-cancel': (el) => goneCancel(el.dataset.order),
  'gone-all-sent': () => goneAllSent(),
  'show-gone': () => { state.orderScope = 'gone'; location.hash = '#orders'; render(); },
  'order-filter': (el) => { state.orderFilter = el.dataset.filter === state.orderFilter ? 'all' : el.dataset.filter; render(); }, // 再點一次取消
};
