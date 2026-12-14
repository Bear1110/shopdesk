// 賣場小幫手：AI agent 每天把蝦皮的待出貨清單寫進試算表的「待出貨」分頁，這裡讀出來整理成揀貨單、訂單、商品儲位。
// 規則在 js/orders.js（有測試），原始資料在 js/inbox.js；這個檔案只負責畫面。UI 規則見 docs/ui-guidelines.md。

import * as db from './db.js';
import * as sync from './cloud/sync.js';
import * as inbox from './inbox.js';
import { APP_ID, APP_NAME, CLIENT_ID, INBOX_TAB, ARCHIVE_TAB, PACK_LOG_TAB, PICK_LOG_TAB } from './config.js';
import * as outbox from './outbox.js';
import { aliasSettings } from './history.js';
import { FIELDS, mapHeaders, parseSheet, pickList, orderList, quickFilters, applyFilter, keyLabel, summary, dueBy, splitAliases, parseDelimited, agentPrompt,
  pickMark, packMark, itemKey, lineKey, normDate, openLines, ordersToPick, batchSplit, nextBatchNo, batchLogRow, localTime } from './orders.js';
import { $, modal, esc, fmt, matches, toast, info, icon, rowBtn, formModal, confirmTyped, openModal, closeModal, modalHeader,
  applyIcons, initSegmented, initTapTips, downloadFile, guide, printDoc } from './ui.js';
import { watchForUpdate } from './update.js';
import { installCard, install, onInstallChange } from './install.js';

const page = $('#page');
// 訂單的顯示方式（卡片／清單）每台裝置自己記：手機跟電腦習慣可能不一樣，不用同步
const local = {
  get: (k, def) => { try { return localStorage.getItem(`${APP_ID}.${k}`) ?? def; } catch { return def; } },
  set: (k, v) => { try { localStorage.setItem(`${APP_ID}.${k}`, v); } catch { /* 無痕模式之類：這次有效就好 */ } },
};
const state = { tab: 'pick', pickScope: 'all', orderScope: 'todo', orderFilter: 'all', orderView: local.get('orderView') === 'list' ? 'list' : 'card', q: { orders: '', products: '' } };
let updateReady = false; // 網站有新版本

// ---------------------------------------------------------------- 資料（每次重畫從清單＋打勾記錄算出來）


function model() {
  const box = inbox.current();
  const today = db.today();
  const parsed = box ? parseSheet(box.values, { extra: aliasSettings(), today }) : null;
  const lines = parsed?.lines ?? [];
  const marks = new Set(db.all('marks').map((m) => m.key));
  const batch = currentBatch();
  let split = null;
  return {
    box, parsed, today, lines, marks, batch,
    // 揀貨單用：batch 這批的、next 新進來的（下一批）、missing 這批但不在清單上的；沒有進行中的批次時 batch 是全部還要揀的。用到才算
    get split() {
      return (split ??= batch ? batchSplit(lines, marks, batch.orderSet)
        : { batch: [], next: openLines(lines, marks).filter(((o) => (l) => o.has(l.order_no))(ordersToPick(lines, marks))), missing: [] });
    },
    products: Object.fromEntries(db.all('products').map((p) => [p.key, p])),
  };
}

/** 進行中的揀貨批次：{ no, started_at, orders: [訂單編號], orderSet }，沒有就 null */
function currentBatch() {
  const r = db.findBy('batches', 'key', 'current');
  if (!r) return null;
  let orders = [];
  try { orders = JSON.parse(r.orders); } catch { /* 壞掉的當空的 */ }
  return { ...r, orders, orderSet: new Set(orders) };
}

const shortTime = (iso) => (iso ? new Date(iso).toLocaleString('zh-TW', { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit', hour12: false }) : '');

/** 「12/15 09:00 撈取」或「貼上的清單」 */
function sourceMeta(m) {
  if (!m.box) return '還沒有清單';
  if (m.box.source === 'paste') return `貼上的清單 · ${shortTime(m.box.readAt)}`;
  return m.parsed?.fetchedAt ? `${m.parsed.fetchedAt} 撈取` : `${shortTime(m.box.readAt)} 讀取`;
}

/** 清單不是今天撈的：提醒（AI agent 可能沒跑） */
function staleNote(m) {
  const day = normDate(m.parsed?.fetchedAt ?? '', m.today).slice(0, 10);
  if (!day || day === m.today || m.box?.source === 'paste') return '';
  return `<p class="form-hint card-hint"><span class="tag tag-warn">不是今天的</span> 這份清單是 ${esc(day)} 撈的，今天的還沒進來。AI agent 跑完後按「重新讀取」。</p>`;
}

/** 沒有清單、欄位對不上時的說明。沒問題回傳 '' */
function sourceProblem(m) {
  if (!m.box) {
    const signedIn = !!sync.auth.getEmail();
    return `<div class="empty-state">還沒有待出貨清單。<br>${signedIn
      ? `AI agent 把資料寫進試算表的「${esc(sync.tabTitle(INBOX_TAB))}」分頁後，按「重新讀取」。`
      : '用 Google 登入後，網站會建立一份試算表給 AI agent 寫；也可以先貼上清單試試看。'}
      <div class="settings-actions empty-actions"><a class="btn btn-outline btn-sm" href="#settings">設定 AI agent</a>
      <button type="button" class="btn btn-outline btn-sm" data-action="paste-list">${icon('clipboard')}貼上清單</button></div></div>`;
  }
  if (m.parsed.missing.length) {
    return `<div class="empty-state">清單的第一列找不到「${esc(m.parsed.missing.join('、'))}」欄。<br>到「設定 → 欄位對應」告訴網站這些欄位在分頁裡叫什麼。
      <div class="settings-actions empty-actions"><button type="button" class="btn btn-outline btn-sm" data-action="edit-mapping">欄位對應</button></div></div>`;
  }
  if (!m.lines.length) {
    return `<div class="empty-state">${m.parsed.fetchedAt ? `${esc(m.parsed.fetchedAt)} 撈的時候沒有待出貨的訂單。` : '清單是空的。'}</div>`;
  }
  return '';
}

/** 卡片右上角的主要按鈕：有登入就是「重新讀取」，沒有就是「貼上清單」 */
const refreshBtn = (secondary = false) => {
  const cls = secondary ? 'btn-outline' : 'btn-primary';
  return sync.auth.getEmail()
    ? `<button type="button" class="btn ${cls} btn-sm" data-action="sync-now">${icon('refresh')}重新讀取</button>`
    : `<button type="button" class="btn ${cls} btn-sm" data-action="paste-list">${icon('clipboard')}貼上清單</button>`;
};

/** 揀貨單要看的：進行中的批次＝這批的商品；沒有批次＝還要揀的（預覽）。「今天要出」再只留到期的 */
function scopeLines(m) {
  const base = m.batch ? m.split.batch : m.split.next;
  return state.pickScope === 'due' ? base.filter((l) => dueBy(l, m.today)) : base;
}
function emptyPick(m) {
  if (state.pickScope === 'due' && (m.batch ? m.split.batch : m.split.next).length) return '今天沒有到期的訂單。切到「全部」看全部。';
  return m.batch ? '這批的訂單都包好或不在清單上了。按「結束這批」。' : '沒有要揀的：都揀好或包好了 🎉';
}

// ---------------------------------------------------------------- 揀貨單

function renderPick() {
  const m = model();
  const lines = scopeLines(m);
  const picks = pickList(lines, { products: m.products, marks: m.marks });
  const s = summary(picks, orderList(lines, { marks: m.marks, today: m.today }));
  const problem = sourceProblem(m);
  const pct = s.units ? Math.round((s.pickedUnits / s.units) * 100) : 0;
  const active = !!m.batch;
  const next = active ? m.split.next : [];
  const nextOrders = new Set(next.map((l) => l.order_no)).size;
  state.nextSeen = nextOrders;
  const hint = active
    ? `這批的訂單在按「開始揀貨」時就定了，之後新進來的放到下一批。拿好了點一下打勾，揀完按「結束這批」。`
    : '還沒開始揀貨：下面是現在要揀的（只能看）。按「開始揀貨」，這一刻的訂單就是這一批，之後新進來的放到下一批。';
  page.innerHTML = `
    <section class="card">
      <div class="card-header">
        <h3>${icon('box')}揀貨單<small class="card-meta">${esc(active ? `${m.batch.no} · ${m.batch.started_at.slice(11)} 開始 · ${m.batch.orders.length} 筆訂單` : sourceMeta(m))}</small></h3>
        <div class="header-actions">
          <select id="pick-scope" data-segmented aria-label="範圍"><option value="all" ${state.pickScope === 'all' ? 'selected' : ''}>全部</option><option value="due" ${state.pickScope === 'due' ? 'selected' : ''}>今天要出</option></select>
          <button type="button" class="btn btn-outline btn-sm" data-action="print-pick" ${picks.length ? '' : 'disabled'}>${icon('printer')}列印</button>
          ${refreshBtn(true)}
          ${active ? `<button type="button" class="btn btn-primary btn-sm" data-action="end-batch">${icon('tick')}結束這批</button>`
            : `<button type="button" class="btn btn-primary btn-sm" data-action="start-batch" ${m.split.next.length ? '' : 'disabled'}>${icon('box')}開始揀貨</button>`}
        </div>
      </div>
      ${staleNote(m) || (problem ? '' : `<p class="form-hint card-hint">${hint}</p>`)}
      ${active && m.split.missing.length ? `<p class="form-hint card-hint"><span class="tag tag-warn">不在清單上</span> 這批有 ${m.split.missing.length} 筆訂單已經不在待出貨清單上（可能被取消了），它們的商品不用拿：${esc(m.split.missing.join('、'))}</p>` : ''}
      ${problem || `
      <div class="stats">
        <div><b>${s.items - s.pickedItems}</b><span>種還沒揀</span></div>
        <div><b>${s.units}</b><span>件（${s.items} 種）</span></div>
        <div><b>${s.orders}</b><span>筆訂單</span></div>
      </div>
      <div class="progress" role="progressbar" aria-valuenow="${pct}" aria-valuemin="0" aria-valuemax="100" aria-label="揀貨進度"><span class="progress-bar" data-pct="${pct}"></span></div>
      ${picks.length ? `<div class="pick-list ${active ? '' : 'preview'}">${picks.map((p) => pickRow(p, active)).join('')}</div>` : `<div class="empty-state">${emptyPick(m)}</div>`}
      ${nextOrders ? guide(`新進來 ${nextOrders} 筆訂單（下一批）`, `<div class="pick-list preview">${pickList(next, { products: m.products, marks: m.marks }).map((p) => pickRow(p, false)).join('')}</div>`) : ''}`}
    </section>`;
  // CSP 不允許 inline style 屬性以外的寫法也沒問題，但進度條寬度用 JS 設，避免在 HTML 裡寫 style
  for (const el of page.querySelectorAll('.progress-bar')) el.style.width = `${el.dataset.pct}%`;
  const scope = $('#pick-scope');
  if (scope) scope.onchange = () => { state.pickScope = scope.value; render(); };
}

/** 開始揀貨：這一刻還要揀的訂單就是這一批 */
function startBatch() {
  const m = model();
  const orders = [...ordersToPick(m.lines, m.marks)];
  if (!orders.length) return;
  const { no, seq } = nextBatchNo(db.getSetting('batch.seq'), m.today);
  db.setSetting('batch.seq', seq);
  db.upsert('batches', { key: 'current', no, started_at: localTime(db.nowSQL()), orders: JSON.stringify(orders) });
  toast(`開始揀貨：${no}，${orders.length} 筆訂單`);
  render();
}

/** 結束這批：寫一列揀貨紀錄（排隊、同步時寫上去），沒揀完的訂單自然留到下一批 */
function endBatch() {
  const m = model();
  const b = m.batch;
  if (!b) return;
  const row = batchLogRow(b, m.lines, m.marks, localTime(db.nowSQL()));
  const [, , , , units, picked, unfinished] = row;
  const left = unfinished ? unfinished.split(' ').length : 0;
  openModal(`<div class="modal">
    ${modalHeader('結束這批')}
    <p>${esc(b.no)}：揀好 <b>${picked}</b>／${units} 件。</p>
    ${left ? `<p class="form-hint">還有 ${left} 筆訂單沒揀完，會留到下一批（已經揀好的那幾件照樣打勾）。</p>` : '<p class="form-hint">這批都揀完了。</p>'}
    <p class="form-hint">會在試算表的「${esc(sync.tabTitle(PICK_LOG_TAB))}」分頁記一列（開始、結束、件數）。</p>
    <div class="form-actions"><span class="spacer"></span>
      <button type="button" class="btn btn-outline" data-action="close-modal">取消</button>
      <button type="button" class="btn btn-primary" id="end-batch-ok">結束這批</button>
    </div></div>`);
  $('#end-batch-ok').onclick = () => {
    outbox.queue(PICK_LOG_TAB, [row]);
    db.removeWhere('batches', (r) => r.key === 'current');
    closeModal();
    sync.syncNow();
    toast(`${b.no} 結束`);
    render();
  };
}

/** 商品小圖（AI agent 寫的圖片網址）。沒有圖就放空格，讓每列對齊；title 是空框滑過時的說明 */
const thumb = (url, title = '') => (url
  ? `<img class="thumb" src="${esc(url)}" alt="" loading="lazy" referrerpolicy="no-referrer">`
  : `<span class="thumb thumb-empty"${title ? ` title="${esc(title)}"` : ''}></span>`);

/** active：可以打勾；false 是預覽（還沒開始揀貨、或下一批），只能看 */
function pickRow(p, active = true) {
  const sub = [p.variant, p.sku && p.sku !== p.variant ? `貨號 ${p.sku}` : '', p.productNote].filter(Boolean).join(' · ');
  const tag = active ? `button type="button" data-action="toggle-pick" data-key="${esc(p.key)}" aria-pressed="${p.picked}"` : 'div';
  return `<${tag} class="pick-row ${p.picked ? 'done' : ''}">
    <span class="pick-check">${icon('tick')}</span>
    <span class="pick-loc ${p.location ? "" : "none"}">${esc(p.location) || "—"}</span>
    ${thumb(p.image)}
    <span class="pick-main"><b>${esc(p.product)}</b>${sub ? `<span class="text-muted">${esc(sub)}</span>` : ''}</span>
    <span class="pick-qty">${p.pickedQty && p.pickedQty < p.qty // 揀了一部分（例如新進來一筆）：大字寫還差幾件
      ? `<b>差 ${p.qty - p.pickedQty}</b><small>共 ${p.qty} · ${p.orders} 單</small>`
      : `<b>×${p.qty}</b><small>${p.orders} 單</small>`}</span>
  </${active ? 'button' : 'div'}>`;
}

/** 點一列：這個商品（這批、目前範圍內）的所有訂單一起打勾／取消 */
function togglePick(key) {
  const m = model();
  if (!m.batch) return;
  const lks = scopeLines(m).filter((l) => itemKey(l) === key).map((l) => pickMark(lineKey(l)));
  const done = lks.every((k) => m.marks.has(k));
  if (done) db.removeWhere('marks', (r) => lks.includes(r.key));
  else for (const k of lks) if (!m.marks.has(k)) db.insert('marks', { key: k, at: db.nowSQL() });
  render();
}

function printPick() {
  const m = model();
  const picks = pickList(scopeLines(m), { products: m.products, marks: m.marks });
  const rows = picks.map((p) => `<tr><td class="print-box">☐</td><td>${esc(p.location)}</td><td><b>${esc(p.product)}</b>${p.variant ? `<br>${esc(p.variant)}` : ''}</td><td>${esc(p.sku)}</td><td class="num">${p.qty}</td><td class="num">${p.orders}</td></tr>`).join('');
  printDoc(`<div class="print-sheet"><h2>揀貨單 ${esc(m.batch?.no ?? m.today)}${state.pickScope === 'due' ? '（今天要出）' : ''}</h2>
    <p>${esc(sourceMeta(m))} · ${picks.length} 種 · ${picks.reduce((n, p) => n + p.qty, 0)} 件</p>
    <table><thead><tr><th></th><th>儲位</th><th>商品</th><th>貨號</th><th class="num">數量</th><th class="num">訂單</th></tr></thead><tbody>${rows}</tbody></table></div>`,
  `揀貨單-${m.today}`);
}

// ---------------------------------------------------------------- 訂單

const URGENCY_TAG = { late: '<span class="tag tag-bad">過期</span>', today: '<span class="tag tag-warn">今天出</span>' };

/** 這次畫面的訂單，一次算好往下傳：all 全部 → scoped「還沒包／全部」（篩選膠囊的筆數照這個算）→ filtered 套用篩選 */
function ordersFor(m) {
  const all = orderList(m.lines, { marks: m.marks, today: m.today });
  const scoped = all.filter((o) => state.orderScope === 'all' || !o.packed);
  return { all, scoped, filtered: applyFilter(scoped, state.orderFilter) };
}

/** 搜尋：打字時只重跑這一步 */
const searched = (orders) => orders.filter((o) =>
  matches(state.q.orders, o.order_no, o.buyer, o.note, o.carrier, o.tracking, ...o.items.map((i) => `${i.product} ${i.variant}`)));

const orderTags = (o) => `${URGENCY_TAG[o.urgency] ?? ''}${o.cod ? `<span class="tag tag-warn">貨到付款${o.paid ? ` $${esc(o.paid)}` : ''}</span>` : ''}${o.packed ? '<span class="tag">包好了</span>' : ''}`;
const copyBtn = (text, label, cls = 'order-no') => `<button type="button" class="${cls}" data-action="copy" data-text="${esc(text)}" title="複製${label}">${esc(text)}</button>`;
const packBtn = (o) => `<button type="button" class="btn btn-sm ${o.packed ? 'btn-outline' : 'btn-primary'}" data-action="toggle-pack" data-order="${esc(o.order_no)}">${o.packed ? '取消' : `${icon('tick')}包好了`}</button>`;
/** 商品名稱＋規格（揀好的前面有 ✓，css 的 .picked > .item-label） */
const itemLabel = (i) => `<span class="item-label">${esc(i.product)}${i.variant ? `<span class="text-muted"> · ${esc(i.variant)}</span>` : ''}</span>`;
const orderNotes = (o) => [['買家備註', o.note], ['賣家備註', o.seller_note]].filter(([, v]) => v)
  .map(([k, v]) => `<p class="order-note">${k}：${esc(v)}</p>`).join('');
const trackingBtn = (o) => (o.tracking ? copyBtn(o.tracking, '物流單號', 'order-no order-sub') : '');

function orderFilterChips(scoped) {
  return `<div class="filter-chips" role="group" aria-label="快速篩選">${quickFilters(scoped, state.orderFilter).map((f) =>
    `<button type="button" class="filter-chip ${f.id === state.orderFilter ? 'active' : ''}" data-action="order-filter" data-filter="${esc(f.id)}" aria-pressed="${f.id === state.orderFilter}">${esc(f.label)} ${f.count}</button>`).join('')}</div>`;
}

/** hasLines：清單上有沒有東西（空的時候說「全部包好了」還是「沒有訂單」） */
function orderListHTML(filtered, hasLines) {
  const orders = searched(filtered);
  if (!orders.length) {
    const narrowed = state.q.orders || state.orderFilter !== 'all';
    return `<div class="empty-state">${narrowed ? '沒有符合的訂單' : state.orderScope === 'todo' && hasLines ? '全部包好了 🎉' : '沒有訂單'}</div>`;
  }
  return state.orderView === 'list' ? orderTable(orders) : `<div class="order-grid">${orders.map(orderCard).join('')}</div>`;
}

/** 清單：一筆一列，一次看比較多筆。不包 .table-wrap：電腦上放得下，手機上每列改成上下兩三行（css 的 .order-table） */
function orderTable(orders) {
  return `<table class="order-table">
    <thead><tr><th>訂單</th><th>期限</th><th>商品</th><th class="num">件</th><th>物流</th><th></th></tr></thead>
    <tbody>${orders.map((o) => `<tr class="${o.packed ? 'row-skip done' : ''} ${o.urgency}">
      <td class="o-no">${copyBtn(o.order_no, '訂單編號')}<div class="order-head">${orderTags(o)}</div><div class="text-muted">${esc(o.buyer)}</div></td>
      <td class="o-date">${esc(o.ship_by)}</td>
      <td class="o-items">${o.items.map((i) => `<div class="${i.picked ? 'picked' : ''}">${itemLabel(i)} <b>×${i.qty}</b></div>`).join('')}${orderNotes(o)}</td>
      <td class="num o-units">${o.units}</td>
      <td class="o-carrier">${esc(o.carrier)}<br>${trackingBtn(o)}</td>
      <td class="o-act">${packBtn(o)}</td>
    </tr>`).join('')}</tbody></table>`;
}

function orderCard(o) {
  return `<article class="order-card ${o.packed ? 'done' : ''} ${o.urgency}">
    <div class="order-head">
      ${copyBtn(o.order_no, '訂單編號')}
      ${orderTags(o)}
    </div>
    <p class="text-muted">${[o.buyer, o.carrier, o.ship_by ? `期限 ${o.ship_by}` : ''].filter(Boolean).map(esc).join(' · ')}</p>
    ${o.tracking ? `<p class="text-muted">物流單號 ${trackingBtn(o)}</p>` : ''}
    <ul class="order-items">${o.items.map((i) => `<li class="${i.picked ? 'picked' : ''}">${i.image ? thumb(i.image) : ''}${itemLabel(i)}<b>×${i.qty}</b></li>`).join('')}</ul>
    ${orderNotes(o)}
    <div class="order-actions">${packBtn(o)}</div>
  </article>`;
}

function renderOrders() {
  const m = model();
  const { all, scoped, filtered } = ordersFor(m);
  const packed = all.filter((o) => o.packed).length;
  const problem = sourceProblem(m);
  page.innerHTML = `
    <section class="card">
      <div class="card-header">
        <h3>${icon('clipboard')}訂單<small class="card-meta">${all.length} 筆 · 包好 ${packed} 筆</small></h3>
        <div class="header-actions">
          <select id="order-view" data-segmented aria-label="顯示方式"><option value="card" ${state.orderView === 'card' ? 'selected' : ''}>卡片</option><option value="list" ${state.orderView === 'list' ? 'selected' : ''}>清單</option></select>
          <select id="order-scope" data-segmented aria-label="範圍"><option value="todo" ${state.orderScope === 'todo' ? 'selected' : ''}>還沒包</option><option value="all" ${state.orderScope === 'all' ? 'selected' : ''}>全部</option></select>
        </div>
      </div>
      ${staleNote(m) || (problem ? '' : '<p class="form-hint card-hint">照出貨期限排。包好一筆就按「包好了」；點訂單編號、物流單號可以複製。</p>')}
      ${problem || `${orderFilterChips(scoped)}
      <input class="search-input" id="search" type="search" placeholder="搜尋訂單編號、買家、商品、物流單號…" value="${esc(state.q.orders)}">
      <div id="order-list">${orderListHTML(filtered, m.lines.length > 0)}</div>`}
    </section>`;
  const scope = $('#order-scope');
  scope.onchange = () => { state.orderScope = scope.value; render(); };
  const view = $('#order-view');
  view.onchange = () => { state.orderView = view.value; local.set('orderView', view.value); render(); };
  const search = $('#search');
  if (search) search.oninput = (e) => { state.q.orders = e.target.value; $('#order-list').innerHTML = orderListHTML(filtered, m.lines.length > 0); applyIcons(page); };
}

/** 包好了：順便把這筆訂單的商品都算揀好；取消包好不動揀貨的勾 */
function togglePack(orderNo) {
  const m = model();
  const key = packMark(orderNo);
  if (m.marks.has(key)) {
    db.removeWhere('marks', (r) => r.key === key);
  } else {
    db.insert('marks', { key, at: db.nowSQL() });
    for (const l of m.lines) {
      const k = pickMark(lineKey(l));
      if (l.order_no === orderNo && !m.marks.has(k)) db.insert('marks', { key: k, at: db.nowSQL() });
    }
  }
  render();
}

// ---------------------------------------------------------------- 商品（儲位）

/** 清單上的商品＋記過儲位的商品（不在今天清單上的也列出來） */
function productRows(m) {
  const picks = pickList(m.lines, { products: m.products, marks: m.marks });
  const seen = new Set(picks.map((p) => p.key));
  const rows = [
    ...picks.map((p) => ({ key: p.key, name: p.product, variant: p.variant, sku: p.sku || keyLabel(p.key), location: p.location, note: p.productNote, qty: p.qty })),
    ...Object.values(m.products).filter((p) => !seen.has(p.key)).map((p) => ({ ...p, sku: keyLabel(p.key), qty: 0 })),
  ];
  return rows.filter((r) => matches(state.q.products, r.name, r.variant, r.sku, r.location, r.note));
}

function productTable(m) {
  const rows = productRows(m);
  return rows.map((r) => `<tr>
    <td>${r.location ? `<span class="tag">${esc(r.location)}</span>` : '<span class="text-muted">—</span>'}</td>
    <td><b>${esc(r.name)}</b>${r.variant ? `<br><span class="text-muted">${esc(r.variant)}</span>` : ''}</td>
    <td class="text-muted">${esc(r.sku)}</td>
    <td class="num">${r.qty || '<span class="text-muted">—</span>'}</td>
    <td class="text-muted">${esc(r.note)}</td>
    <td><div class="action-buttons">${rowBtn('edit', 'edit-product', { key: r.key })}</div></td>
  </tr>`).join('') || `<tr><td colspan="6" class="empty-state">${state.q.products ? '沒有符合的商品' : '清單上的商品會出現在這裡。'}</td></tr>`;
}

function renderProducts() {
  const m = model();
  const noLoc = pickList(m.lines, { products: m.products }).filter((p) => !p.location).length;
  page.innerHTML = `
    <section class="card">
      <div class="card-header">
        <h3>${icon('tag')}商品${info('同一個商品：有蝦皮的選項ID 就用它認（改名也認得），再來是貨號，都沒有才用「名稱＋規格」。')}<small class="card-meta">${noLoc ? `${noLoc} 種還沒填儲位` : '儲位都填好了'}</small></h3>
      </div>
      <p class="form-hint card-hint">清單上出現過的商品都會自動記在這裡（出貨後也留著）。填上儲位（例如 A-3、架子 2 上層），揀貨單就會照儲位排。</p>
      <input class="search-input" id="search" type="search" placeholder="搜尋名稱、規格、貨號、儲位…" value="${esc(state.q.products)}">
      <div class="table-wrap"><table>
        <thead><tr><th>儲位</th><th>商品</th><th>貨號／ID</th><th class="num">待出</th><th>備註</th><th></th></tr></thead>
        <tbody id="product-rows">${productTable(m)}</tbody>
      </table></div>
    </section>`;
  $('#search').oninput = (e) => { state.q.products = e.target.value; $('#product-rows').innerHTML = productTable(model()); };
}

function productModal(key) {
  const m = model();
  const row = productRows({ ...m, lines: m.lines }).find((r) => r.key === key) ?? m.products[key];
  if (!row) return;
  formModal({
    title: row.name || '商品',
    subtitle: [row.variant, row.sku ? `貨號 ${row.sku}` : ''].filter(Boolean).join(' · '),
    values: row,
    fields: [
      { name: 'location', label: '儲位', placeholder: '例：A-3', hint: '揀貨單照這個排（A-2 會排在 A-10 前面）。' },
      { name: 'note', label: '揀貨備註', type: 'textarea', rows: 2, placeholder: '例：在最下層、要加贈品', hint: '會顯示在揀貨單上。' },
    ],
    onSave(v) { db.upsert('products', { key, name: row.name, variant: row.variant, location: v.location.trim(), note: v.note.trim() }); },
    afterSave: render,
  });
}

// ---------------------------------------------------------------- 清單來源（設定頁的第一張卡）

const prompt = () => agentPrompt({
  sheetUrl: sync.sheetURL() ?? undefined,
  tab: sync.tabTitle(INBOX_TAB),
  archiveTab: sync.tabTitle(ARCHIVE_TAB),
});

function sourceCard() {
  const m = model();
  const tab = sync.sheetTab(INBOX_TAB);
  /** 一個分頁一列：名稱、說明、「開啟分頁」 */
  const tabRow = (t, label, hint) => {
    const link = sync.sheetTab(t);
    return `<div class="settings-row"><div><b>${label}「${esc(link.title)}」</b><p class="form-hint">${hint}</p></div>
      <a class="btn btn-outline btn-sm" href="${esc(link.url)}" target="_blank" rel="noopener">開啟分頁</a></div>`;
  };
  const headers = m.box?.values?.[0] ?? [];
  const mapped = headers.length ? mapHeaders(headers, aliasSettings()) : null;
  return `<section class="card">
    <div class="card-header"><h3>${icon('inbox')}蝦皮待出貨清單${info('AI agent 每天把蝦皮的待出貨訂單寫進試算表的一個分頁，網站同步時順便讀進來。網站只有在你「貼上清單」時會改那個分頁。')}<small class="card-meta">${esc(sourceMeta(m))}</small></h3></div>
    <p class="form-hint card-hint">每天 9 點 AI agent 撈蝦皮待出貨 → 寫進試算表的分頁 → 這裡整理成揀貨單和訂單。</p>
    ${tab ? [
      tabRow(INBOX_TAB, '待出貨', 'AI agent 每天清掉重寫。AI agent 要能編輯這份試算表：幫它接 Google 試算表時用跟這裡同一個帳號，或把這份試算表共用（編輯權限）給它用的帳號。'),
      tabRow(ARCHIVE_TAB, '訂單紀錄', 'AI agent 每天把同一批接在最下面、不會清掉：出貨後的訂單都留在這裡，之後做統計用。'),
      tabRow(PACK_LOG_TAB, '包貨紀錄', '訂單出貨後，網站把它「包好了」的時間接在這裡（台灣時間）。'),
    ].join('') : `<div class="settings-row"><div><b>還沒連上試算表</b><p class="form-hint">${CLIENT_ID ? '在下面用 Google 登入，網站會建立一份試算表，裡面有給 AI agent 寫的「' + esc(INBOX_TAB.title) + '」分頁。' : '沒有設定 Google 同步，只能用「貼上清單」。'}</p></div></div>`}
    <div class="settings-row">
      <div><b>給 AI agent 的指令</b><p class="form-hint">複製後貼到 AI agent 的排程任務（每天 9:00）。${tab ? '試算表網址已經填好了。' : '登入後再複製，才會帶試算表網址。'}</p></div>
      <button type="button" class="btn btn-outline btn-sm" data-action="copy-prompt">${icon('copy')}複製指令</button>
    </div>
    ${guide('看指令內容', `<pre class="prompt-text">${esc(prompt())}</pre>`)}
    <div class="settings-row">
      <div><b>欄位對應</b><p class="form-hint">${mapped
        ? `認得 ${Object.keys(mapped.cols).length} 欄${mapped.missing.length ? `，<span class="negative">缺少 ${esc(mapped.missing.join('、'))}</span>` : ''}。${mapped.unknown.length ? `沒用到的欄位：${esc(mapped.unknown.join('、'))}（資料會保留）。` : ''}`
        : '欄位依第一列的標題認，順序不重要。AI agent 寫的標題不一樣時在這裡加上寫法。'}</p></div>
      <button type="button" class="btn btn-outline btn-sm" data-action="edit-mapping">調整</button>
    </div>
    <div class="settings-row">
      <div><b>貼上清單</b><p class="form-hint">AI agent 那天沒跑時：從蝦皮匯出檔、試算表或 Excel 複製（含標題列）貼上，同步時會寫進「待出貨」分頁。</p></div>
      <button type="button" class="btn btn-outline btn-sm" data-action="paste-list">${icon('clipboard')}貼上…</button>
    </div>
  </section>`;
}

function mappingModal() {
  const headers = inbox.current()?.values?.[0] ?? [];
  const { cols } = mapHeaders(headers, aliasSettings());
  const values = Object.fromEntries(FIELDS.map((f) => [f.key, db.getSetting(`alias.${f.key}`)]));
  formModal({
    title: '欄位對應',
    subtitle: '分頁第一列的標題跟預設的不一樣時，在對應的欄位填上分頁裡的寫法（好幾個用逗號分開）。',
    values,
    fields: FIELDS.map((f, i) => ({
      name: f.key,
      label: `${f.label}${f.required ? '（必要）' : ''}`,
      placeholder: f.aliases.slice(0, 2).join('、'),
      hint: f.key in cols ? `目前對到「${headers[cols[f.key]]}」` : headers.length ? '目前沒對到' : '',
      section: i === 0 ? '欄位' : undefined,
    })),
    onSave(v) { for (const f of FIELDS) db.setSetting(`alias.${f.key}`, splitAliases(v[f.key]).join(',')); },
    afterSave: render,
  });
}

function pasteModal() {
  openModal(`<div class="modal modal-wide">
    ${modalHeader('貼上清單')}
    <p class="form-hint modal-subtitle">從試算表或 Excel 選取整個表格（含第一列標題）複製，貼在下面。CSV 也可以。</p>
    <p class="form-hint">先存在這台電腦，下次同步時寫進試算表的「${esc(sync.tabTitle(INBOX_TAB))}」分頁（<b>蓋掉</b>裡面的內容，跟 AI agent 每天做的一樣），之後其他裝置也看得到。在那之前 AI agent 如果寫了新的，就以 AI agent 的為準。</p>
    <textarea id="paste-text" class="mono" rows="9" placeholder="${esc(FIELDS.map((f) => f.label).join('\t'))}"></textarea>
    <p class="form-hint" id="paste-preview"></p>
    <p class="form-error"></p>
    <div class="form-actions"><span class="spacer"></span>
      <button type="button" class="btn btn-outline" data-action="close-modal">取消</button>
      <button type="button" class="btn btn-primary" id="paste-commit" disabled>使用這份清單</button>
    </div></div>`);
  let values = null;
  $('#paste-text').oninput = (e) => {
    values = parseDelimited(e.target.value);
    const p = values.length ? parseSheet(values, { extra: aliasSettings(), today: db.today() }) : null;
    const ok = p && !p.missing.length && p.lines.length;
    $('#paste-preview').textContent = !p ? '' : p.missing.length ? `找不到「${p.missing.join('、')}」欄：第一列要是標題。`
      : `${new Set(p.lines.map((l) => l.order_no)).size} 筆訂單、${p.lines.length} 個商品。`;
    $('#paste-commit').disabled = !ok;
  };
  $('#paste-commit').onclick = () => {
    inbox.paste(values);
    sync.syncNow(); // 有登入就馬上寫上去；沒登入的話等登入後的第一次同步
    toast(sync.auth.getEmail() ? '已換成貼上的清單，正在寫進試算表' : '已換成貼上的清單（登入後會寫進試算表）');
    closeModal();
    location.hash = '#pick';
    render();
  };
}

// ---------------------------------------------------------------- 名稱

// 名稱在 js/config.js 的 APP_NAME，改那裡就好（主題色在 css/style.css 的 --accent）
function applyName() {
  document.title = APP_NAME;
  $('#brand-name').textContent = APP_NAME;
  document.querySelector('meta[name="apple-mobile-web-app-title"]')?.setAttribute('content', APP_NAME);
}

// ---------------------------------------------------------------- 同步狀態（右上角）

const STATUS_TEXT = { local: '本機', idle: '本機', 'signed-out': '未登入', expired: '需要重新連線', syncing: '同步中…', synced: '已同步', pending: '待同步', error: '同步失敗', choose: '選擇資料表' };
const SYNC_ICON = { synced: 'cloud-check', pending: 'cloud-up', syncing: 'cloud-sync' }; // 其他：cloud-off

function renderSyncPill() {
  const { status } = sync.state;
  const pill = $('#sync-pill');
  const n = ['syncing', 'local', 'idle'].includes(status) ? 0 : db.pendingCount();
  const text = STATUS_TEXT[status] ?? '本機';
  pill.dataset.status = status;
  $('#sync-icon').setAttribute('href', `#i-${SYNC_ICON[status] || 'cloud-off'}`);
  $('#sync-count').textContent = n || '';
  $('#sync-pill-text').textContent = text + (n ? ` · ${n}` : '');
  pill.title = [
    `雲端同步：${text}`,
    n ? `${n} 筆修改還沒上傳` : '',
    status === 'error' && sync.state.error ? sync.state.error : '',
    ['expired', 'signed-out'].includes(status) ? '按一下登入 Google' : status === 'choose' ? '按一下選要同步的資料表' : '按一下看同步設定',
  ].filter(Boolean).join('\n');
}

/** 登入過期／未登入：直接登入（彈窗要在點擊裡同步打開）；要選表：選表；其他狀態：到設定頁 */
function onSyncPillClick() {
  if (['expired', 'signed-out'].includes(sync.state.status) && sync.auth.isAuthReady()) return signIn();
  if (sync.state.status === 'choose') return chooseSheet();
  location.hash = '#settings';
}

function signIn() {
  sync.signIn().then((email) => { toast(`已登入 ${email}`); render(); if (sync.state.status === 'choose') chooseSheet(); })
    .catch((e) => { if (!/popup_closed/.test(e.message)) toast(`登入失敗：${e.message}`, 'error'); });
}

// ---- 過期後點一下就重新連線（來源：color-picker）
// 權杖過期時，使用者下一次點畫面任何地方就順便重新連線（等同替他按「重新登入」）。
// 不能用程式呼叫 button.click()：沒有真的使用者手勢，Google 彈窗會被瀏覽器擋掉。
// 每次過期只自動試一次；被關掉或失敗就留給右上角的雲朵手動按，避免每點一下都跳彈窗。
let autoReconnectArmed = false;
let autoReconnectTried = false;

const needsReconnect = () => sync.state.status === 'expired' && sync.auth.isAuthReady();

function onAutoReconnectClick(e) {
  setAutoReconnect(false);
  if (!needsReconnect() || !navigator.onLine) return;
  // 這些按鈕自己會開登入彈窗：一次點擊只能開一個彈窗，這裡先開的話按鈕自己的會被擋
  if (e.target.closest?.('#sync-pill, [data-action="sign-in"]')) return;
  autoReconnectTried = true;
  sync.signIn().then(() => { render(); if (sync.state.status === 'choose') chooseSheet(); }).catch(() => {}); // 安靜地試；原本的點擊照常進行
}

function setAutoReconnect(on) {
  if (on === autoReconnectArmed) return;
  autoReconnectArmed = on;
  if (on) document.addEventListener('click', onAutoReconnectClick, true);
  else document.removeEventListener('click', onAutoReconnectClick, true);
}

function updateAutoReconnect() {
  if (sync.auth.hasValidToken()) autoReconnectTried = false; // 連上了：下次過期可以再自動試一次
  setAutoReconnect(needsReconnect() && !autoReconnectTried);
}

// ---- 選試算表（config.js SHEET_MODE 'pick'，來源：color-picker）

const CHOOSE_TEXT = {
  none: '還沒選要同步到哪一份試算表，修改目前只存在這台電腦。',
  many: '你的 Google 帳號裡有好幾份資料表，請選這台電腦要用哪一份。',
  lost: '打不開之前用的資料表（可能被刪掉或取消分享了），請重新選一份。',
};

const sheetOwner = (f) => (f.mine ? '我的' : `${f.owner} 分享的`);
/** 「名稱（某人分享的）」；自己的只有名稱 */
const sheetLabel = (s) => `${s?.name ?? ''}${s && s.mine === false ? `（${sheetOwner(s)}）` : ''}`;
const sheetSub = (f) => [sheetOwner(f), f.modifiedTime ? `${db.today(new Date(f.modifiedTime))} 更新` : ''].filter(Boolean).join(' · ');

/**
 * 選要同步的資料表：這個網站建立過的、用檔案選擇器選別份、或建立新的。
 * 主動換表時，這台電腦的資料換成新表的內容；第一次選（或打不開舊表時建立新的）則把這台的資料併進去。
 */
async function chooseSheet() {
  const switching = sync.state.status !== 'choose';
  const lost = sync.state.chooseReason === 'lost';
  let list;
  try {
    // 換表前先把修改送回原本的表
    [list] = await Promise.all([sync.listSheets(), switching && db.pendingCount() ? sync.syncNow() : null]);
  } catch (e) {
    toast(`讀不到資料表清單：${e.message}`, 'error');
    return;
  }
  const cur = sync.currentSheet();
  list = list.filter((f) => f.id !== cur?.id);
  const pending = db.pendingCount();
  const keepsLocal = !switching && !lost; // 選現有的表時，這台的修改要不要併進去
  const notes = [
    keepsLocal ? '' : `選現有的表：這台電腦上的資料會換成那份表的內容${pending ? `，還有 ${pending} 筆修改沒上傳，會不見` : ''}。`,
    lost ? '建立新的資料表：把這台電腦上的資料整份放進去（要保留這台的資料選這個）。' : '',
  ].filter(Boolean);
  openModal(`<div class="modal"><form novalidate>
    ${modalHeader(switching ? '換一份資料表' : '選擇資料表')}
    ${switching ? '' : `<p>${esc(CHOOSE_TEXT[sync.state.chooseReason] ?? CHOOSE_TEXT.none)}</p>`}
    ${notes.map((n) => `<p class="form-hint">${esc(n)}</p>`).join('')}
    <div class="sheet-list">${list.map((f) => `<button type="button" class="sheet-choice" data-sheet="${esc(f.id)}"><b>${esc(f.name)}</b><span class="text-muted">${esc(sheetSub(f))}</span></button>`).join('')
      || `<p class="form-hint">你的帳號裡沒有${cur ? '其他' : ''}這個網站的資料表。${sync.pickerAvailable() ? '用「選別份…」從雲端硬碟選一份，或' : ''}建立新的。</p>`}</div>
    <p class="form-error"></p>
    <div class="form-actions">
      ${sync.pickerAvailable() ? '<button type="button" class="btn btn-outline" data-sheet="__pick">選別份…</button>' : ''}
      <span class="spacer"></span>
      <button type="button" class="btn btn-outline" data-action="close-modal">取消</button>
      <button type="button" class="btn btn-primary" data-sheet="__new">建立新的資料表</button>
    </div></form></div>`);
  const form = $('form', modal);
  form.onsubmit = (e) => e.preventDefault();
  form.onclick = async (e) => {
    const b = e.target.closest('[data-sheet]');
    if (!b) return;
    const choice = b.dataset.sheet;
    const busy = (on) => { for (const x of form.querySelectorAll('button')) x.disabled = on; };
    busy(true);
    try {
      if (choice === '__new') {
        await sync.createSheet({ clearLocal: switching });
      } else {
        const id = choice === '__pick' ? await sync.pickSheet() : choice;
        if (!id) { busy(false); return; }
        await sync.useSheet(id, { clearLocal: !keepsLocal }, list.find((f) => f.id === id));
      }
      closeModal();
      toast(`改用資料表：${sheetLabel(sync.currentSheet())}`);
      render();
    } catch (err) {
      $('.form-error', form).textContent = err.message;
      busy(false);
    }
  };
}

// ---------------------------------------------------------------- 設定

function renderSettings() {
  const st = sync.state;
  const email = sync.auth.getEmail();
  const total = db.dataCount();
  const pending = db.pendingCount();
  page.innerHTML = `<div class="settings-page">
    ${sourceCard()}
    ${installCard()}
    <section class="card">
      <div class="card-header"><h3>${icon('cloud')}Google 試算表同步${info('網站用 drive.file 權限：只能讀寫它自己建立的那一份試算表。')}<small class="card-meta">${esc(STATUS_TEXT[sync.state.status])}</small></h3></div>
      <p class="form-hint card-hint">登入後資料會同步到你自己雲端硬碟裡的一份試算表。網站只能存取它自己建立的那一份，看不到你雲端硬碟的其他檔案。</p>
      ${!CLIENT_ID ? `<div class="settings-row"><div><b>還沒設定</b><p class="form-hint"><code>js/config.js</code> 的 <code>CLIENT_ID</code> 是空的。資料只存在這台電腦的瀏覽器，請定期匯出備份。</p></div></div>`
      : email ? `
        <div class="settings-row">
          <div><b>${esc(email)}</b>${sync.canChoose && sync.currentSheet()?.name ? `<p class="form-hint">資料表：${esc(sheetLabel(sync.currentSheet()))}</p>` : ''}<p class="form-hint">${pending ? `${pending} 筆修改還沒上傳。` : '所有修改都已上傳。'}${st.lastSync ? `上次同步 ${st.lastSync.toLocaleTimeString('zh-TW')}` : ''}</p>
            ${st.status === 'error' && st.error ? `<p class="form-hint negative">${esc(st.error)}</p>` : ''}</div>
          <div class="header-actions">
            ${sync.canChoose && sync.auth.hasValidToken() ? '<button type="button" class="btn btn-outline btn-sm" data-action="choose-sheet">換一份</button>' : ''}
            ${sync.sheetURL() ? `<a class="btn btn-outline btn-sm" href="${esc(sync.sheetURL())}" target="_blank" rel="noopener">開啟試算表</a>` : ''}
            <button type="button" class="btn btn-outline btn-sm" data-action="sign-out">登出</button>
            <button type="button" class="btn btn-primary btn-sm" data-action="sync-now">${icon('refresh')}立即同步</button>
          </div>
        </div>`
      : `<div class="settings-row"><div><b>未登入</b><p class="form-hint">資料目前只存在這台電腦。</p></div>
          <button type="button" class="btn btn-primary btn-sm" data-action="sign-in">用 Google 登入</button></div>`}
    </section>
    <section class="card">
      <div class="card-header"><h3>${icon('database')}匯出／匯入<small class="card-meta">約 ${fmt(db.storedBytes() / 1024, 0)} KB</small></h3></div>
      <p class="form-hint card-hint">檔案可能含個人資料，不要放進 GitHub。</p>
      <div class="settings-row">
        <div><b>匯出</b><p class="form-hint">把所有資料存成一個檔案，用來備份或搬到別台電腦。</p></div>
        <button type="button" class="btn btn-outline btn-sm" data-action="export">${icon('download')}匯出</button>
      </div>
      <div class="settings-row">
        <div><b>匯入</b><p class="form-hint">用匯出的檔案<b>整個取代</b>這裡的資料（有登入的話試算表也會跟著換）。匯入前會先顯示檔案內容讓你確認。</p></div>
        <label class="btn btn-outline btn-sm">${icon('upload')}匯入…<input type="file" id="import-file" accept=".json,application/json" hidden></label>
      </div>
    </section>
    <section class="card danger-zone">
      <div class="card-header"><h3>${icon('alert')}危險區</h3></div>
      <div class="settings-row">
        <div><b>清除這台電腦的資料</b><p class="form-hint">${email ? '試算表裡的資料不受影響，之後會重新下載。還沒同步的修改會不見。' : '你沒有登入，這些資料沒有備份，清掉就救不回來。建議先匯出。'}</p></div>
        <button type="button" class="btn btn-outline btn-sm" data-action="clear-local">清除</button>
      </div>
      <div class="settings-row">
        <div><b>刪除所有資料</b><p class="form-hint">刪除這台電腦${email ? '和你 Google 試算表' : ''}裡的 ${total} 筆資料（設定保留）。</p></div>
        <button type="button" class="btn btn-danger btn-sm" data-action="wipe-all" ${total ? '' : 'disabled'}>刪除</button>
      </div>
    </section></div>`;
  $('#import-file').onchange = (e) => importBackup(e.target.files[0]);
}

async function importBackup(file) {
  if (!file) return;
  try {
    const data = JSON.parse(await file.text());
    if (data?.format !== `${APP_ID}-backup` || !data.tables) throw new Error('不是這個網站匯出的檔案');
    const summary = Object.entries(data.tables).filter(([t]) => t !== 'settings').map(([t, rows]) => `${t} ${rows.length} 筆`).join('、');
    confirmTyped({
      title: '用這個檔案取代目前的資料？',
      body: `檔案是 ${esc(data.exported_at ?? '')} 匯出的：${esc(summary)}。<br>目前的資料（${db.DATA_TABLES.map((t) => `${t} ${db.count(t)} 筆`).join('、')}）會被整個取代${sync.auth.getEmail() ? '，試算表也會跟著換' : ''}。`,
      restore: '不確定的話，先按「匯出」留一份目前的資料。',
      word: '取代',
      confirmLabel: '取代',
      onConfirm() {
        db.replaceAll(data);
        toast('已匯入');
        render();
      },
    });
  } catch (err) {
    toast(`匯入失敗：${err.message}`, 'error');
  }
}

// ---- 危險區（兩級，見 docs/danger-zone.md）

/** 清除這台電腦：有登入的話之後從試算表重新下載；沒登入就是真的沒了 */
function clearLocal() {
  const signedIn = !!sync.auth.getEmail();
  const pending = db.pendingCount();
  confirmTyped({
    title: '清除這台電腦的資料？',
    body: signedIn
      ? `試算表裡的資料不受影響，清除後會重新下載。${pending ? `<b>還有 ${pending} 筆修改沒同步，會不見。</b>` : ''}`
      : '你沒有登入 Google，這些資料只存在這台電腦。',
    restore: signedIn ? '' : '清除後無法復原。建議先「匯出」一份。',
    confirmLabel: '清除',
    word: '清除',
    async onConfirm() {
      db.clearLocal();
      if (signedIn) await sync.syncNow();
      toast('已清除這台電腦的資料');
      render();
    },
  });
}

/** 刪除所有資料：連試算表一起刪（試算表檔案保留，可以用「版本記錄」救回） */
function wipeAll() {
  const signedIn = !!sync.auth.getEmail();
  const total = db.dataCount();
  confirmTyped({
    title: '刪除所有資料？',
    body: `會刪除 ${total} 筆資料${signedIn ? '，包括這台電腦和你 Google 試算表裡的。試算表檔案本身會保留' : '。你沒有登入，這些資料沒有備份'}。`,
    restore: signedIn ? '本網站無法復原。要救回的話：打開試算表 →「檔案 → 版本記錄」還原到先前的版本。' : '刪除後無法復原。建議先「匯出」一份。',
    async onConfirm() {
      for (const t of db.DATA_TABLES) db.removeWhere(t, () => true);
      if (signedIn) {
        await sync.syncNow();
        if (sync.state.status === 'error') throw new Error(`這台電腦已刪除，但試算表還沒同步成功：${sync.state.error}。請檢查網路後按「立即同步」。`);
      }
      toast('已刪除所有資料');
      render();
    },
  });
}

function signOut() {
  const pending = db.pendingCount();
  confirmTyped({
    title: '登出 Google？',
    body: `登出後這台電腦的資料會清掉（試算表裡的不受影響，下次登入會重新下載）。${pending ? `<b>還有 ${pending} 筆修改沒同步，會不見。</b>` : ''}`,
    word: '登出',
    confirmLabel: '登出',
    onConfirm() {
      sync.signOut({ clearData: true });
      toast('已登出');
      render();
    },
  });
}

// ---------------------------------------------------------------- 提醒條

/**
 * 頁面最上面的提醒條，一次只放一則：有新版本 > Google 登入過期 > 還沒登入 Google（有資料卻只存在這台電腦）。
 * 「用 Google 登入」要在點擊事件裡同步開彈窗，所以按鈕走 data-action="sign-in"。
 */
function drawBanner() {
  const el = $('#banner');
  const st = sync.state.status;
  let html = '';
  if (updateReady) html = '<span>網站有新版本。</span><button type="button" class="btn btn-sm btn-primary" data-action="reload">重新整理</button>';
  else if (st === 'choose') html = `<span>${esc(CHOOSE_TEXT[sync.state.chooseReason] ?? CHOOSE_TEXT.none)}</span><button type="button" class="btn btn-sm btn-primary" data-action="choose-sheet">選擇資料表</button>`;
  else if (st === 'expired') html = '<span>Google 登入過期了，最近的修改還沒同步到試算表。</span><button type="button" class="btn btn-sm btn-primary" data-action="sign-in">重新登入</button>';
  else if (st === 'signed-out' && db.dataCount()) html = '<span>資料目前只存在這台電腦的瀏覽器，清除瀏覽器資料就會不見。</span><button type="button" class="btn btn-sm btn-primary" data-action="sign-in">用 Google 登入同步</button>';
  if (el.innerHTML === html) return;
  el.innerHTML = html;
  el.hidden = !html;
}

function onSyncStatus() {
  if (sync.state.notice) { // 同步要告訴使用者的事：留著直到按掉
    toast(sync.state.notice, 'info', { id: 'sync-notice', action: { label: '知道了', run() {} }, timeout: 15000 });
    sync.state.notice = null;
  }
  renderSyncPill();
  drawBanner();
  updateAutoReconnect();
  refreshSettingsIfIdle();
}

/** 背景的變化（同步狀態、可以安裝了）要更新設定頁：使用者沒在操作（沒開視窗、焦點不在頁面裡）才重畫 */
function refreshSettingsIfIdle() {
  if (state.tab === 'settings' && !modal.open && !page.contains(document.activeElement)) render();
}

// ---------------------------------------------------------------- 路由與事件

const PAGES = { pick: renderPick, orders: renderOrders, products: renderProducts, settings: renderSettings };

function render() {
  const [t, arg] = location.hash.slice(1).split('=');
  state.tab = PAGES[t] ? t : 'pick';
  for (const a of document.querySelectorAll('.tab-btn')) a.classList.toggle('active', a.dataset.tab === state.tab);
  PAGES[state.tab](arg);
  applyIcons(page);
  initSegmented(page);
}

const copy = (text, done) => navigator.clipboard.writeText(text).then(() => toast(done), () => toast('無法複製，請手動選取', 'error'));

const ACTIONS = {
  'toggle-pick': (el) => togglePick(el.dataset.key),
  'toggle-pack': (el) => togglePack(el.dataset.order),
  'order-filter': (el) => { state.orderFilter = el.dataset.filter === state.orderFilter ? 'all' : el.dataset.filter; render(); }, // 再點一次取消
  'print-pick': () => printPick(),
  'start-batch': () => startBatch(),
  'end-batch': () => endBatch(),
  install: () => install(),
  'edit-product': (el) => productModal(el.dataset.key),
  'paste-list': () => pasteModal(),
  'edit-mapping': () => mappingModal(),
  'copy-prompt': () => copy(prompt(), '已複製給 AI agent 的指令'),
  copy: (el) => copy(el.dataset.text, `已複製 ${el.dataset.text}`),
  export: () => downloadFile(`${APP_ID}-backup-${db.today()}.json`, JSON.stringify(db.exportAll(), null, 1)),
  'clear-local': () => clearLocal(),
  'wipe-all': () => wipeAll(),
  'close-modal': () => closeModal(),
  'sync-pill': () => onSyncPillClick(),
  reload: () => location.reload(),
  'sign-in': () => signIn(), // 必須在點擊事件中同步呼叫（會開 Google 彈窗）
  'choose-sheet': () => chooseSheet(),
  'sign-out': () => signOut(),
  'sync-now': () => {
    if (!sync.auth.hasValidToken() && sync.auth.isAuthReady()) return signIn(); // 過期了：直接重新登入（同步打開彈窗）
    sync.syncNow().then(() => { if (sync.state.status === 'error') toast(`讀取失敗：${sync.state.error}`, 'error'); else toast('已重新讀取'); });
  },
};

document.addEventListener('click', (e) => {
  const el = e.target.closest('[data-action]');
  if (!el || !ACTIONS[el.dataset.action]) return;
  // 可點的列裡面的連結、按鈕：讓它自己處理，不觸發整列
  const inner = e.target.closest('a, button, input, select, textarea, label');
  if (inner && inner !== el && el.contains(inner)) return;
  if (el.tagName === 'A') e.preventDefault();
  ACTIONS[el.dataset.action](el);
});
// 商品圖片打不開（網址錯了、蝦皮下架）：換成空白框，不要顯示破圖。error 不會冒泡，要在捕捉階段聽
document.addEventListener('error', (e) => {
  if (e.target.matches?.('img.thumb')) e.target.outerHTML = thumb('', '圖片網址打不開');
}, true);
// 點視窗外面（暗色區域）關閉
document.addEventListener('click', (e) => { if (e.target.matches('dialog.modal-overlay[open]')) e.target.close(); });
window.addEventListener('hashchange', render);
window.appRefresh = () => { // 同步讀到新清單、別台裝置的勾選後重畫
  const m = model();
  if (m.batch) { // 揀貨中有新訂單進來：告訴使用者，放在下一批
    const n = new Set(m.split.next.map((l) => l.order_no)).size;
    if (n > (state.nextSeen ?? 0)) toast(`新進來 ${n - (state.nextSeen ?? 0)} 筆訂單，放在下一批`, 'info');
    state.nextSeen = n;
  }
  if (!modal.open) render();
};

applyName();
applyIcons();
initTapTips();
db.load();
render();
sync.onStatus(onSyncStatus);
sync.initSync();
watchForUpdate(() => { updateReady = true; drawBanner(); });
onInstallChange(refreshSettingsIfIdle);
db.onChange(() => { drawBanner(); renderSyncPill(); });
