// 訂單（#orders）：清單上的訂單＋以前撈到過的（訂單總覽，js/order-state.js 的 allOrders）、包好了（js/packing.js 扣庫存）、
// 「要確認」的訂單（最新一次沒撈到）確認寄出了還是取消了。

import * as db from './db.js';
import * as sync from './cloud/sync.js';
import * as packing from './packing.js';
import { ARCHIVE_TAB } from './config.js';
import { quickFilters, applyFilter, unitsOf, ORDER_SORTS, sortOrders } from './orders.js';
import { voidMark, sentMark } from './keys.js';
import { $, esc, icon, toast, toastUndo, matches, thumb, filterChip, applyIcons, local, info, confirmModal, confirmTyped, optionsOf } from './ui.js';
import { page, state, render, current, dataStatus, sourceProblem, noPending, shopTabs, bindShopTab, goneCount, goneNote, GONE_LABEL, alertRow, alertsOf, isTodo, dueReminder } from './view.js';
import { currentReturns } from './returns-sync.js';
import { shopLine, orderTags, orderTotal, orderTop, copyBtn, orderActions, finished, itemLabel, orderNotes, metaLine, countLine, trackingBtn, packMessage } from './order-view.js';


/** 要確認的超過這麼多筆，「全部當作寄出了」才直接擺出來；少的收在說明裡（剛開始用、舊訂單不多時還是找得到，不用按會扣庫存的「寄出了」） */
const BULK_SENT_MIN = 5;
/** 手機寬度（跟 css 的 599px 斷點、tabbar 的 mobile 一樣；tabbar.js 跟 reze-helper 共用，不從那裡匯出） */
const MOBILE = matchMedia('(max-width: 599px)');
const isMobile = () => MOBILE.matches;
MOBILE.addEventListener('change', () => { if (state.tab === 'orders') render(); }); // 轉成直的：清單換回卡片（手機沒有切換、也沒有清單的樣式）

/** 「全部當作寄出了（不扣庫存）」：多的直接擺出來，少的收在說明裡 */
/**
 * 「全部當作寄出了」是高風險的一次性操作（剛開始用時清掉以前的貨）：放在清單最下面自己一塊、紅框，按了要打字確認。
 * 不跟「寄出了／取消了」這些每天按的放在一起
 */
function bulkSentRow(gone) {
  return `<details class="danger-box"${gone >= BULK_SENT_MIN ? ' open' : ''}><summary>${icon('alert')}剛開始用？以前就出過的貨一次清掉（${gone} 筆）</summary>
    <p class="form-hint">只有「這些都是開始用這個網站之前就寄出的」才用：全部標成寄出了、<b>不扣庫存</b>，之後不能一筆一筆分開復原。不確定的請一筆一筆按上面的「寄出了／取消了」。</p>
    <button type="button" class="btn btn-danger btn-sm" data-action="gone-all-sent">全部當作寄出了（不扣庫存）…</button></details>`;
}

const SCOPES = {
  todo: { label: '還沒包', test: isTodo },
  gone: { label: GONE_LABEL, test: (o) => o.state === 'gone' },
  all: { label: '全部', test: () => true },
};

/**
 * 這次畫面的訂單，一次算好往下傳：all 總覽（清單上的＋以前撈到的）→ scoped 照範圍（篩選膠囊的筆數照這個算）→ filtered 套用篩選
 */
function ordersFor(m, scope) {
  const all = m.orders;
  const scoped = all.filter(SCOPES[scope].test);
  return { all, scoped, filtered: sortOrders(applyFilter(scoped, state.orderFilter), state.orderSort) };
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
  return `<table class="order-table m-list">
    <thead><tr><th data-m="top">訂單</th><th data-m="end">期限</th><th data-m="wide">商品</th>${carrier ? '<th>物流</th>' : ''}<th data-m="act"></th></tr></thead>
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

/** 退回包裹的提醒：有到門市待取回、要處理的才放，點了到退回包裹頁（js/returns-page.js） */
function returnsNote(returns) {
  const n = returns.count;
  if (!n.todo) return '';
  const parts = [n.pickup && `${n.pickup} 筆到門市待取回`, n.action && `${n.action} 筆要處理`, n.late && `${n.late} 筆過了期限`].filter(Boolean).join('・');
  return alertRow({ title: `退回包裹：${parts}`, sub: 'AI agent 檢查蝦皮退貨、退回包裹後寫在試算表', link: '<a href="#returns">看退回包裹 ›</a>' });
}

export function renderOrders() {
  const m = current();
  const returns = currentReturns(m.today);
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
  const flowInfo = problem ? '' : info(`一筆訂單會這樣走：蝦皮進單 → 蝦皮安排出貨 → 你在出貨區逐項勾完、按「包好了」 → 從蝦皮的待出貨消失（寄出了）。
揀貨和「還沒包」只看你有沒有按「包好了」；「本站記：」是在這裡按的紀錄；標「蝦皮：」的只是蝦皮那邊的狀態，給你參考。
「全部」還有之前在蝦皮出現過的（最近約一個半月，更早的在試算表「${sync.tabTitle(ARCHIVE_TAB)}」）。
包好了會自動扣庫存（對到商品的）；點訂單編號、物流單號可以複製。`); // 訂單怎麼走的說明（問號）
  page.innerHTML = `
    <section class="card">
      <div class="card-header">
        <h3>${icon('clipboard')}訂單${flowInfo}<small class="card-meta">還沒包 ${todo} 筆 · 總共 ${all.length} 筆</small></h3>
        <div class="header-actions">
          ${shopTabs(m, { runs: true })}
          ${packStart ? `<a class="btn btn-outline btn-sm" href="#pack">${icon('box')}去包貨</a>` : ''}
          ${returns.has ? `<a class="btn btn-outline btn-sm" href="#returns">${icon('inbox')}退回包裹</a>` : ''}
        </div>
      </div>
      ${dataStatus(m)}
      ${alertsOf([
        !confirming && dueReminder(m),
        !confirming && returnsNote(returns),
        !confirming && !problem && goneNote(m),
        confirming && alertRow({ tone: 'note', title: '一筆一筆確認後按「寄出了」或「取消了」', sub: '寄出了：對到商品的會扣庫存。不確定的先到蝦皮看：有「在蝦皮開啟」就點它，沒有的點訂單編號複製、到蝦皮搜尋。' }),
      ])}
      <div class="list-toolbar">
        ${problem ? '' : `<input class="search-input" id="search" type="search" placeholder="搜尋訂單、買家、商品…" title="可以搜訂單編號、買家、商品、物流單號" value="${esc(state.q.orders)}">`}
        <select id="order-scope" data-segmented aria-label="範圍">${Object.entries(SCOPES).filter(([k]) => k !== 'gone' || gone).map(([k, v]) =>
          `<option value="${k}" ${scope === k ? 'selected' : ''}>${v.label}${k === 'gone' ? ` ${gone}` : ''}</option>`).join('')}</select>
        ${problem ? '' : `<select id="order-sort" class="sort-select" aria-label="排序">${optionsOf(Object.entries(ORDER_SORTS).map(([k, v]) => [k, v.label]), state.orderSort)}</select>`}
        ${mobile || problem ? '' : `<select id="order-view" data-segmented aria-label="顯示方式"><option value="card" ${view === 'card' ? 'selected' : ''}>卡片</option><option value="list" ${view === 'list' ? 'selected' : ''}>清單</option></select>`}
      </div>
      ${problem || `${orderFilterChips(scoped)}
      <div id="order-list">${orderListHTML(filtered, noLines, m.multiShop && m.shopNames, scope, view)}</div>
      ${confirming ? bulkSentRow(gone) : ''}`}
    </section>`;
  bindShopTab();
  const scopeEl = $('#order-scope');
  scopeEl.onchange = () => { state.orderScope = scopeEl.value; render(); };
  const sortEl = $('#order-sort');
  if (sortEl) sortEl.onchange = () => { state.orderSort = sortEl.value; render(); };
  const viewEl = $('#order-view');
  if (viewEl) viewEl.onchange = () => { state.orderView = viewEl.value; local.set('orderView', viewEl.value); render(); };
  const search = $('#search');
  if (search) search.oninput = (e) => { state.q.orders = e.target.value; $('#order-list').innerHTML = orderListHTML(filtered, noLines, m.multiShop && m.shopNames, scope, view); applyIcons(page); };
}

/** 確認了才做（ui.confirmModal），做完重畫 */
const confirmDo = (title, body, label, run) => confirmModal({ title, body, label, run, after: render });

/** 這筆訂單裡對到商品、會扣庫存的件數（確認視窗寫影響） */
const stockUnits = (o) => unitsOf(o.items.filter((i) => i.productId && !i.held));

/** 取消包好：先確認（會加回庫存），再做；別台裝置已經取消的話不會重複加（packing.unpack 會擋） */
function unpackOrder(orderNo) {
  const n = packing.shippedUnits(orderNo);
  confirmDo('取消包好', `<p>${esc(orderNo)} 改回「還沒包」。${n ? `包好時扣的 <b>${n} 件</b>會加回庫存。` : '包好時沒有扣庫存。'}</p>`, '取消包好', () => {
    const back = packing.unpack(orderNo);
    toast(back ? `已取消包好，${back} 件加回庫存` : '已取消包好', 'info');
  });
}

/** 不在清單上的訂單確認寄出了：跟包好了一樣（對到商品的扣庫存，可以復原）。先確認，寫會扣幾件 */
function goneShipped(orderNo) {
  const o = current().orders.find((x) => x.order_no === orderNo);
  if (!o) return;
  const n = stockUnits(o);
  confirmDo('確認寄出了', `<p>${esc(orderNo)} 標成「寄出了」（這是網站裡的紀錄，不會改蝦皮）。</p>
    <p class="form-hint">${n ? `對到商品的 <b>${n} 件</b>會從庫存扣掉。` : '沒有對到商品的品項，不扣庫存。'}之後可以按「復原」。</p>`, '寄出了', () => {
    const m = current();
    const lines = m.parsed?.past.find((p) => p.order_no === orderNo)?.lines ?? []; // 不在清單上：用最後一次撈到的列
    const r = packing.pack(orderNo, { lines, products: m.products, marks: m.marks });
    if (r.already) { toast('這筆已經標成寄出了，沒有重複扣庫存', 'info'); return; }
    toastUndo(db.count('catalog') ? packMessage(r, '已標成寄出') : '已標成寄出', () => packing.unpack(orderNo), { render, type: 'success' });
  });
}

/** 加勾選（js/packing.js 的 addMarks），提示可以復原 */
function markOrders(keys, message) {
  const undo = packing.addMarks(keys);
  toastUndo(message, undo, { render, type: 'success' });
  render();
}

/** 不在清單上的訂單全部當作早就寄出了（不扣庫存）：剛開始用時，以前出過的貨一次清掉。高風險：要打字確認 */
function goneAllSent() {
  const n = current().orders.filter((o) => o.state === 'gone').length;
  confirmTyped({
    title: `全部當作寄出了（${n} 筆）`,
    body: `${n} 筆「待確認」的訂單全部標成寄出了，<b>不扣庫存</b>（當作開始用網站之前就寄出、庫存早就算過）。`,
    restore: '標錯的話要一筆一筆到「全部」裡找出來處理；不確定的請不要用這個。',
    word: '全部寄出',
    confirmLabel: '全部當作寄出了',
    onConfirm() {
      const keys = current().orders.filter((o) => o.state === 'gone').map((o) => sentMark(o.order_no)); // 按下去當下的（別台裝置可能剛處理掉幾筆）
      markOrders(keys, `${keys.length} 筆標成寄出了（沒扣庫存）`);
    },
  });
}

/** 不在清單上的訂單確認取消了：不扣庫存。先確認 */
const goneCancel = (orderNo) => confirmDo('確認取消了', `<p>${esc(orderNo)} 標成「取消了」（網站裡的紀錄，不會改蝦皮）。<b>不扣庫存</b>。</p><p class="form-hint">之後可以按「復原」。</p>`, '取消了',
  () => markOrders([voidMark(orderNo)], '已標成取消（不扣庫存）'));


export const ACTIONS = {
  'unpack-order': (el) => unpackOrder(el.dataset.order),
  'gone-shipped': (el) => goneShipped(el.dataset.order),
  'gone-cancel': (el) => goneCancel(el.dataset.order),
  'gone-all-sent': () => goneAllSent(),
  'show-gone': () => { state.orderScope = 'gone'; location.hash = '#orders'; render(); },
  'order-filter': (el) => { state.orderFilter = el.dataset.filter === state.orderFilter ? 'all' : el.dataset.filter; render(); }, // 再點一次取消
};
