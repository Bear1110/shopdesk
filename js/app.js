// 賣場小幫手：AI agent 每天把蝦皮的待出貨清單寫進試算表的「待出貨」分頁，這裡讀出來整理成揀貨單、訂單、商品儲位。
// 規則在 js/orders.js（有測試），原始資料在 js/inbox.js；這個檔案只負責畫面。UI 規則見 docs/ui-guidelines.md。

import * as db from './db.js';
import * as sync from './cloud/sync.js';
import * as inbox from './inbox.js';
import { APP_ID, APP_NAME, CLIENT_ID, ARCHIVE_TAB, PACK_LOG_TAB, PICK_LOG_TAB } from './config.js';
import * as batches from './batch.js';
import { aliasSettings } from './history.js';
import { FIELDS, mapHeaders, parseSheet, pickList, orderList, quickFilters, applyFilter, summary, dueBy, splitAliases, parseDelimited, agentPrompt,
  pickMark, packMark, voidMark, sentMark, shopLabel, batchSplit, batchStats, ordersToPick, allOrders, pickKeyOf } from './orders.js';
import { $, modal, esc, fmt, matches, toast, info, icon, rowBtn, formModal, confirmTyped, openModal, closeModal, modalHeader,
  applyIcons, initSegmented, initTapTips, downloadFile, guide, printDoc, thumb, filterChip, copyText, local } from './ui.js';
import { watchForUpdate } from './update.js';
import * as productsPage from './products-page.js';
import * as packing from './packing.js';
import { stockByProduct, shopeeIndex, productLabel } from './inventory.js';
import { firstOf } from './lists.js';
import * as photos from './photos.js';
import { installCard, install, onInstallChange } from './install.js';
import { fontSizeCard } from './fontsize.js';

const page = $('#page');
// 訂單的顯示方式（卡片／清單）每台裝置自己記（local）：手機跟電腦習慣可能不一樣
// shop：好幾個賣場時，頁面上面的小分頁選哪個（'' 全部），每台裝置自己記；orderItem：訂單頁只看含某個揀貨單商品的（#orders=<揀貨單的 key>）
const state = { tab: 'pick', pickScope: 'all', orderScope: 'todo', orderFilter: 'all', orderView: local.get('orderView') === 'list' ? 'list' : 'card', q: { orders: '' }, shop: local.get('shop', ''), orderItem: '' };
let updateReady = false; // 網站有新版本

// ---------------------------------------------------------------- 資料（每次重畫從清單＋打勾記錄算出來）


function model() {
  const box = inbox.current();
  const today = db.today();
  const parsed = box ? parseSheet(box.values, { extra: aliasSettings(), today }) : null;
  const lines = parsed?.lines ?? [];
  const marks = new Set(db.all('marks').map((m) => m.key));
  const batch = batches.current(marks);
  let split = null;
  let products = null;
  const shopNames = (parsed?.shops ?? []).map((s) => s.shop).filter(Boolean);
  const shop = shopNames.includes(state.shop) ? state.shop : ''; // 選的賣場不在清單上了：當作全部
  return {
    box, parsed, today, lines, marks, batch, shopNames, shop,
    inShop: (x) => !shop || x.shop === shop, // 頁面上面選了賣場：只看那個賣場的（列、訂單、past 都有 shop）
    multiShop: !shop && (parsed?.shops.length ?? 0) > 1, // 看全部而且有好幾個賣場：訂單、揀貨單、印出來的揀貨單標出賣場
    // 揀貨單用（用到才算）：batch 這批的、next 下一批（沒有進行中的批次時就是全部還要揀的）、missing 這批但不在清單上的
    get split() { return (split ??= batchSplit(lines, marks, batch?.orders ?? new Set())); },
    // 揀貨單用（用到才算）：蝦皮商品鍵 → { location, note, image }
    get products() { return (products ??= shopeeIndex(db.all('catalog'), stockByProduct(db.all('lots'), today), { photos: photos.firsts(), normal: firstOf('condition'), today })); },
  };
}

const shortTime = (iso) => (iso ? new Date(iso).toLocaleString('zh-TW', { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit', hour12: false }) : '');

/** 「12/15 09:00 撈取」或「貼上的清單」 */
function sourceMeta(m) {
  if (!m.box) return '還沒有清單';
  if (m.box.pending) return `貼上的 ${m.box.pending} 列還沒寫進試算表`;
  if (m.multiShop) return `${m.parsed.shops.map((s) => `${shopLabel(s.shop)} ${s.fetchedAt}`).join(' · ')} 撈取`;
  return m.parsed?.fetchedAt ? `${m.parsed.fetchedAt} 撈取` : `${shortTime(m.box.readAt)} 讀取`;
}

/** 清單不是今天撈的：提醒（AI agent 可能沒跑） */
function staleNote(m) {
  const late = (m.parsed?.shops ?? []).filter((s) => s.day !== m.today && m.inShop(s));
  if (!late.length) return '';
  const which = m.multiShop ? late.map((s) => `「${shopLabel(s.shop)}」是 ${s.day}`).join('、') : `這份清單是 ${late[0].day}`;
  return `<p class="form-hint card-hint"><span class="tag tag-warn">不是今天的</span> ${esc(which)} 撈的，今天的還沒進來。AI agent 跑完後按「重新讀取」。</p>`;
}

/** 沒有清單、欄位對不上時的說明。沒問題回傳 '' */
function sourceProblem(m) {
  if (!m.box) {
    const signedIn = !!sync.auth.getEmail();
    return `<div class="empty-state">還沒有待出貨清單。<br>${signedIn
      ? `AI agent 把資料接在試算表的「${esc(sync.tabTitle(ARCHIVE_TAB))}」分頁後，按「重新讀取」。`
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
const refreshBtn = (cls = 'btn-primary') => {
  return sync.auth.getEmail()
    ? `<button type="button" class="btn ${cls} btn-sm" data-action="sync-now">${icon('refresh')}重新讀取</button>`
    : `<button type="button" class="btn ${cls} btn-sm" data-action="paste-list">${icon('clipboard')}貼上清單</button>`;
};

/** 揀貨單要看的：進行中的批次＝這批的商品；沒有批次＝還要揀的（預覽）。「今天要出」再只留到期的 */
const shownLines = (m) => (m.batch ? m.split.batch : m.split.next).filter(m.inShop);
function scopeLines(m) {
  return state.pickScope === 'due' ? shownLines(m).filter((l) => dueBy(l, m.today)) : shownLines(m);
}
function emptyPick(m) {
  if (state.pickScope === 'due' && shownLines(m).length) return '今天沒有到期的訂單。切到「全部」看全部。';
  return m.batch ? '這批的訂單都包好或不在清單上了。按「結束這批」。' : '沒有要揀的：都揀好或包好了 🎉';
}

/** 好幾個賣場時，頁面上面的小分頁：全部／甲店／乙店（每台裝置自己記） */
function shopTabs(m) {
  if (m.shopNames.length < 2) return '';
  return `<select id="shop-tab" data-segmented aria-label="賣場"><option value="" ${m.shop ? '' : 'selected'}>全部賣場</option>${m.shopNames.map((n) =>
    `<option value="${esc(n)}" ${m.shop === n ? 'selected' : ''}>${esc(n)}</option>`).join('')}</select>`;
}
function bindShopTab() {
  const el = $('#shop-tab');
  if (el) el.onchange = () => { state.shop = el.value; local.set('shop', el.value); render(); };
}

/** 訂單總覽（js/orders.js 的 allOrders）：只看選的賣場 */
const everyOrder = (m) => allOrders({ lines: m.lines.filter(m.inShop), past: (m.parsed?.past ?? []).filter(m.inShop) }, { marks: m.marks, today: m.today });

/** 最新一次沒撈到、還沒確認的訂單：提醒到訂單頁確認（寄出了？取消了？） */
function goneNote(m) {
  const n = everyOrder(m).filter((o) => o.state === 'gone').length;
  return n ? `<p class="form-hint card-hint"><span class="tag tag-warn">不在清單上了</span> ${n} 筆訂單這次沒撈到，可能寄出了或取消了。<a href="#orders" data-action="show-gone">到訂單確認</a></p>` : '';
}

// ---------------------------------------------------------------- 揀貨單

const rowOpts = (m) => ({ showShop: m.multiShop, flagUnmapped: db.count('catalog') > 0 });

function renderPick() {
  const m = model();
  const opts = rowOpts(m);
  const lines = scopeLines(m);
  const picks = pickList(lines, { products: m.products, marks: m.marks });
  const s = summary(picks, orderList(lines, { marks: m.marks, today: m.today }));
  const problem = sourceProblem(m);
  const pct = s.units ? Math.round((s.pickedUnits / s.units) * 100) : 0;
  const active = !!m.batch;
  const next = active ? m.split.next.filter(m.inShop) : [];
  const nextOrders = new Set(next.map((l) => l.order_no)).size;
  const hint = active
    ? `這批的訂單在按「開始揀貨」時就定了，之後新進來的放到下一批。拿好了點一下打勾，揀完按「結束這批」。`
    : '還沒開始揀貨：下面是現在要揀的（只能看）。按「開始揀貨」，這一刻的訂單就是這一批，之後新進來的放到下一批。';
  page.innerHTML = `
    <section class="card">
      <div class="card-header">
        <h3>${icon('box')}揀貨單<small class="card-meta">${esc(active ? `${m.batch.no} · ${hhmm(m.batch.started_at)} 開始 · ${m.batch.orders.size} 筆訂單` : sourceMeta(m))}</small></h3>
        <div class="header-actions">
          ${shopTabs(m)}
          <select id="pick-scope" data-segmented aria-label="範圍"><option value="all" ${state.pickScope === 'all' ? 'selected' : ''}>全部</option><option value="due" ${state.pickScope === 'due' ? 'selected' : ''}>今天要出</option></select>
          <button type="button" class="btn btn-outline btn-sm" data-action="print-pick" ${picks.length ? '' : 'disabled'}>${icon('printer')}列印</button>
          ${refreshBtn('btn-outline')}
        </div>
      </div>
      ${staleNote(m) || (problem ? '' : `<p class="form-hint card-hint">${hint}</p>`)}
      ${problem ? '' : goneNote(m)}
      ${active && m.split.missing.length ? `<p class="form-hint card-hint"><span class="tag tag-warn">不在清單上</span> 這批有 ${m.split.missing.length} 筆訂單已經不在待出貨清單上（可能被取消了），它們的商品不用拿：${esc(m.split.missing.join('、'))}</p>` : ''}
      ${problem || `
      <div class="stats">
        <div><b>${s.items - s.pickedItems}</b><span>種還沒揀</span></div>
        <div><b>${s.units}</b><span>件（${s.items} 種）</span></div>
        <div><b>${s.orders}</b><span>筆訂單</span></div>
      </div>
      <div class="progress" role="progressbar" aria-valuenow="${pct}" aria-valuemin="0" aria-valuemax="100" aria-label="揀貨進度"><span class="progress-bar" data-pct="${pct}"></span></div>
      ${!active && picks.length ? `<button type="button" class="btn btn-primary batch-cta" data-action="start-batch">${icon('box')}開始揀貨<small>${state.pickScope === 'due' ? '今天要出的 ' : ''}${ordersToPick(lines, m.marks).size} 筆訂單 · ${s.units - s.pickedUnits} 件</small></button>` : ''}
      ${picks.length ? `<div class="pick-list ${active ? '' : 'preview'}">${picks.map((p) => pickRow(p, active, opts)).join('')}</div>` : `<div class="empty-state">${emptyPick(m)}</div>`}
      ${active ? `<button type="button" class="btn btn-primary batch-cta batch-cta-sticky" data-action="end-batch">${icon('tick')}結束這批<small>揀好 ${s.pickedUnits}／${s.units} 件</small></button>` : ''}
      ${nextOrders ? nextBatchSection(next, nextOrders, m) : ''}`}
    </section>`;
  // CSP 不允許 inline style 屬性以外的寫法也沒問題，但進度條寬度用 JS 設，避免在 HTML 裡寫 style
  for (const el of page.querySelectorAll('.progress-bar')) el.style.width = `${el.dataset.pct}%`;
  const scope = $('#pick-scope');
  if (scope) scope.onchange = () => { state.pickScope = scope.value; render(); };
  bindShopTab();
}

/** '2026-12-15 15:00' 這類文字裡的時:分（試算表可能改過格式） */
const hhmm = (s) => String(s ?? '').match(/(\d{1,2}:\d{2})/)?.[1] ?? '';

/**
 * 揀貨中新進來的訂單（下一批）：跟這批隔開的一個區塊，標題列有底色、寫筆數和件數，預設收起來（點開只能看、不能勾）。
 * 新進來時同步會另外跳提示（js/batch.js）
 */
function nextBatchSection(next, orders, m) {
  const picks = pickList(next, { products: m.products, marks: m.marks });
  const units = picks.reduce((n, p) => n + p.qty, 0);
  const opts = rowOpts(m);
  return `<details class="next-batch">
    <summary><span class="next-batch-title">${icon('inbox')}下一批</span>
      <span class="tag tag-warn">新進來 ${orders} 筆訂單 · ${units} 件</span>
      <span class="next-batch-note">這批結束後再揀 <span class="next-batch-arrow">${icon('chevron-right')}</span></span></summary>
    <div class="pick-list preview">${picks.map((p) => pickRow(p, false, opts)).join('')}</div>
  </details>`;
}

/** 開始揀貨：這一刻還要揀的訂單就是這一批（選了「今天要出」就只有到期的） */
function startBatch() {
  const m = model();
  const due = state.pickScope === 'due';
  const r = batches.start(m.lines.filter(m.inShop), m.marks, { due, today: m.today }); // 選了賣場：這批只有那個賣場的
  if (r) toast(`開始揀貨：${r.no}，${due ? '今天要出的 ' : ''}${r.count} 筆訂單`);
  render();
}

/** 結束這批：揀貨紀錄那一列同步時寫上去；沒揀完的訂單留到下一批 */
function endBatch() {
  const m = model();
  if (!m.batch) return;
  const st = batchStats(m.batch.orders, m.lines, m.marks);
  formModal({
    title: '結束這批',
    fields: [],
    extra: `<p>${esc(m.batch.no)}：揀好 <b>${st.picked}</b>／${st.units} 件。</p>
      ${st.unfinished.length ? `<p class="form-hint">還有 ${st.unfinished.length} 筆訂單沒揀完，會留到下一批（已經揀好的那幾件照樣打勾）。</p>` : '<p class="form-hint">這批都揀完了。</p>'}
      <p class="form-hint">會在試算表的「${esc(sync.tabTitle(PICK_LOG_TAB))}」分頁記一列（開始、結束、件數）。</p>`,
    submitLabel: '結束這批',
    onSave() {
      const now = model(); // 開著視窗時別台裝置可能又勾了：用按下去當下的
      if (now.batch) batches.end(now.batch, now.lines, now.marks);
    },
    afterSave() { sync.syncNow(); toast(`${m.batch.no} 結束`); render(); },
  });
}

/** active：可以打勾；false 是預覽（還沒開始揀貨、或下一批），只能看 */
/**
 * showShop：有好幾個賣場時標出這個商品是哪個賣場的（混的話標各幾件）
 * flagUnmapped：有建商品的話，還沒對到商品的標「未對應」（揀貨單不知道它放哪、包好了也不會扣庫存）
 */
function pickRow(p, active = true, { showShop = false, flagUnmapped = false } = {}) {
  const sub = [p.variant, p.sku && p.sku !== p.variant ? `貨號 ${p.sku}` : '', p.productNote].filter(Boolean).join(' · ');
  const orders = `<span class="pick-orders-slot">${p.orders} 單</span>`; // 位置留著，上面蓋一個連到訂單頁的連結（按鈕裡不能放連結）
  return `<div class="pick-item"><button type="button" class="pick-row ${p.picked ? 'done' : ''}" data-action="toggle-pick" data-key="${esc(p.key)}" aria-pressed="${p.picked}" ${active ? '' : 'disabled'}>
    <span class="pick-check">${icon('tick')}</span>
    <span class="pick-loc ${p.location ? "" : "none"}">${esc(p.location) || "—"}</span>
    ${thumb(p.image)}
    <span class="pick-main"><b>${esc(p.product)}${flagUnmapped && !p.mapped ? ' <span class="tag tag-warn">未對應</span>' : ''}</b>${sub ? `<span class="text-muted">${esc(sub)}</span>` : ''}${showShop && p.shops.length
      ? `<span class="product-tags">${p.shops.map(([shop, n]) => `<span class="tag tag-plain">${esc(shop)}${p.shops.length > 1 ? ` ×${n}` : ''}</span>`).join('')}</span>` : ''}</span>
    <span class="pick-qty">${p.pickedQty && p.pickedQty < p.qty // 揀了一部分（例如新進來一筆）：大字寫還差幾件
      ? `<b>差 ${p.qty - p.pickedQty}</b><small>共 ${p.qty} · ${orders}</small>`
      : `<b>×${p.qty}</b><small>${orders}</small>`}</span>
  </button>
    <a class="pick-orders" href="#orders=${encodeURIComponent(p.key)}" title="看是哪幾筆訂單">${p.orders} 單</a></div>`;
}

/** 點一列：這個商品（這批、目前範圍內）的所有訂單一起打勾／取消 */
function togglePick(key) {
  const m = model();
  if (!m.batch) return;
  const p = pickList(scopeLines(m), { products: m.products }).find((x) => x.key === key); // 一列可能是好幾個蝦皮商品（對到同一個商品）
  if (!p) return;
  const lks = p.lineKeys.map(pickMark);
  const done = lks.every((k) => m.marks.has(k));
  if (done) db.removeWhere('marks', (r) => lks.includes(r.key));
  else for (const k of lks) if (!m.marks.has(k)) db.insert('marks', { key: k, at: db.nowSQL() });
  render();
}

function printPick() {
  const m = model();
  const picks = pickList(scopeLines(m), { products: m.products, marks: m.marks });
  const shops = (p) => (m.multiShop && p.shops.length ? `<br>${p.shops.map(([s, n]) => `${esc(shopLabel(s))}${p.shops.length > 1 ? ` ×${n}` : ''}`).join('　')}` : '');
  const rows = picks.map((p) => `<tr><td class="print-box">☐</td><td>${esc(p.location)}</td><td><b>${esc(p.product)}</b>${p.variant ? `<br>${esc(p.variant)}` : ''}${shops(p)}</td><td>${esc(p.sku)}</td><td class="num">${p.qty}</td><td class="num">${p.orders}</td></tr>`).join('');
  printDoc(`<div class="print-sheet"><h2>揀貨單 ${esc(m.batch?.no ?? m.today)}${state.pickScope === 'due' ? '（今天要出）' : ''}</h2>
    <p>${esc(sourceMeta(m))} · ${picks.length} 種 · ${picks.reduce((n, p) => n + p.qty, 0)} 件</p>
    <table><thead><tr><th></th><th>儲位</th><th>商品</th><th>貨號</th><th class="num">數量</th><th class="num">訂單</th></tr></thead><tbody>${rows}</tbody></table></div>`,
  `揀貨單-${m.today}`);
}

// ---------------------------------------------------------------- 訂單

const URGENCY_TAG = { late: '<span class="tag tag-bad">過期</span>', today: '<span class="tag tag-warn">今天出</span>' };

const SCOPES = {
  todo: { label: '還沒包', test: (o) => o.state === 'open' && !o.packed },
  gone: { label: '不在清單上', test: (o) => o.state === 'gone' },
  all: { label: '全部', test: () => true },
};

/**
 * 這次畫面的訂單，一次算好往下傳：every 總覽（清單上的＋以前撈到的）→ 只看某個商品的（#orders=<key>）→ scoped 照範圍
 * （篩選膠囊的筆數照這個算）→ filtered 套用篩選
 */
function ordersFor(m) {
  const every = everyOrder(m);
  const item = state.orderItem;
  const all = item ? every.filter((o) => o.items.some((i) => pickKeyOf(i, m.products) === item)) : every;
  const scoped = all.filter(SCOPES[state.orderScope].test);
  return { all, scoped, filtered: applyFilter(scoped, state.orderFilter) };
}

/** 搜尋：打字時只重跑這一步 */
const searched = (orders) => orders.filter((o) =>
  matches(state.q.orders, o.order_no, o.shop, o.buyer, o.note, o.carrier, o.tracking, ...o.items.map((i) => `${i.product} ${i.variant}`)));

const STATE_TAG = {
  gone: '<span class="tag tag-warn">不在清單上了</span>', shipped: '<span class="tag">已寄出</span>', cancelled: '<span class="tag tag-plain">取消了</span>',
};
const orderTags = (o, showShop) => `${showShop && o.shop ? `<span class="tag tag-plain">${esc(o.shop)}</span>` : ''}${STATE_TAG[o.state] ?? ''}${o.state === 'open' && o.status === '已處理' ? '<span class="tag tag-plain">已安排出貨</span>' : ''}${URGENCY_TAG[o.urgency] ?? ''}${o.cod ? `<span class="tag tag-warn">貨到付款${o.paid ? ` $${esc(o.paid)}` : ''}</span>` : ''}${o.packed && o.state === 'open' ? '<span class="tag">包好了</span>' : ''}`;
const copyBtn = (text, label, cls = 'order-no') => `<button type="button" class="${cls}" data-action="copy" data-text="${esc(text)}" title="複製${label}">${esc(text)}</button>`;
const packBtn = (o) => `<button type="button" class="btn btn-sm ${o.packed ? 'btn-outline' : 'btn-primary'}" data-action="toggle-pack" data-order="${esc(o.order_no)}">${o.packed ? '取消' : `${icon('tick')}包好了`}</button>`;
/** 訂單的按鈕：清單上的「包好了」；不在清單上、還沒確認的「已寄出／取消了」；其他沒有。有訂單連結就加「在蝦皮開啟」 */
const orderActions = (o) => [
  /^https:\/\//i.test(o.link ?? '') ? `<a class="btn btn-ghost btn-sm" href="${esc(o.link)}" target="_blank" rel="noopener noreferrer">${icon('external')}在蝦皮開啟</a>` : '', // 試算表來的：只收 https
  o.state === 'open' ? packBtn(o) : '',
  o.state === 'gone' ? `<button type="button" class="btn btn-outline btn-sm" data-action="gone-cancel" data-order="${esc(o.order_no)}">取消了</button>
    <button type="button" class="btn btn-primary btn-sm" data-action="gone-shipped" data-order="${esc(o.order_no)}">${icon('tick')}已寄出</button>` : '',
].join('');
const finished = (o) => o.packed || o.state === 'shipped' || o.state === 'cancelled';
/** 商品名稱＋規格（揀好的前面有 ✓，css 的 .picked > .item-label） */
const itemLabel = (i) => `<span class="item-label">${esc(i.product)}${i.variant ? `<span class="text-muted"> · ${esc(i.variant)}</span>` : ''}</span>`;
const orderNotes = (o) => [['買家備註', o.note], ['賣家備註', o.seller_note]].filter(([, v]) => v)
  .map(([k, v]) => `<p class="order-note">${k}：${esc(v)}</p>`).join('');
const trackingBtn = (o) => (o.tracking ? copyBtn(o.tracking, '物流單號', 'order-no order-sub') : '');

function orderFilterChips(scoped) {
  return `<div class="filter-chips" role="group" aria-label="快速篩選">${quickFilters(scoped, state.orderFilter).map((f) =>
    filterChip({ action: 'order-filter', label: f.label, count: f.count, on: f.id === state.orderFilter, data: { filter: f.id } })).join('')}</div>`;
}

/** hasLines：清單上有沒有東西（空的時候說「全部包好了」還是「沒有訂單」） */
/** showShop：有好幾個賣場時訂單標出賣場（model().multiShop） */
function orderListHTML(filtered, hasLines, showShop) {
  const orders = searched(filtered);
  if (!orders.length) {
    const narrowed = state.q.orders || state.orderFilter !== 'all';
    return `<div class="empty-state">${narrowed ? '沒有符合的訂單' : state.orderScope === 'gone' ? '沒有要確認的訂單' : state.orderScope === 'todo' && hasLines ? '全部包好了 🎉' : '沒有訂單'}</div>`;
  }
  return state.orderView === 'list' ? orderTable(orders, showShop) : `<div class="order-grid">${orders.map((o) => orderCard(o, showShop)).join('')}</div>`;
}

/** 清單：一筆一列，一次看比較多筆。不包 .table-wrap：電腦上放得下，手機上每列改成上下兩三行（css 的 .order-table） */
function orderTable(orders, showShop) {
  return `<table class="order-table">
    <thead><tr><th>訂單</th><th>期限</th><th>商品</th><th class="num">件</th><th>物流</th><th></th></tr></thead>
    <tbody>${orders.map((o) => `<tr class="${finished(o) ? 'row-skip done' : ''} ${o.urgency}">
      <td class="o-no">${copyBtn(o.order_no, '訂單編號')}<div class="order-head">${orderTags(o, showShop)}</div><div class="text-muted">${esc(o.buyer)}</div></td>
      <td class="o-date">${esc(o.ship_by)}</td>
      <td class="o-items">${o.items.map((i) => `<div class="${i.picked ? 'picked' : ''}">${itemLabel(i)} <b>×${i.qty}</b></div>`).join('')}${orderNotes(o)}</td>
      <td class="num o-units">${o.units}</td>
      <td class="o-carrier">${esc(o.carrier)}<br>${trackingBtn(o)}</td>
      <td class="o-act">${orderActions(o)}</td>
    </tr>`).join('')}</tbody></table>`;
}

function orderCard(o, showShop) {
  return `<article class="order-card ${finished(o) ? 'done' : ''} ${o.urgency}">
    <div class="order-head">
      ${copyBtn(o.order_no, '訂單編號')}
      ${orderTags(o, showShop)}
    </div>
    <p class="text-muted">${[o.buyer, o.carrier, o.ship_by ? `期限 ${o.ship_by}` : ''].filter(Boolean).map(esc).join(' · ')}</p>
    ${o.tracking ? `<p class="text-muted">物流單號 ${trackingBtn(o)}</p>` : ''}
    <ul class="order-items">${o.items.map((i) => `<li class="${i.picked ? 'picked' : ''}">${i.image ? thumb(i.image) : ''}${itemLabel(i)}<b>×${i.qty}</b></li>`).join('')}</ul>
    ${orderNotes(o)}
    <div class="order-actions">${orderActions(o)}</div>
  </article>`;
}

function renderOrders() {
  const m = model();
  const { all, scoped, filtered } = ordersFor(m);
  const count = (scope) => all.filter(SCOPES[scope].test).length;
  const gone = count('gone');
  if (state.orderScope === 'gone' && !gone) state.orderScope = 'todo';
  const problem = sourceProblem(m);
  const itemName = state.orderItem && (pickList(m.lines.filter(m.inShop), { products: m.products }).find((p) => p.key === state.orderItem)?.product ?? '這個商品');
  page.innerHTML = `
    <section class="card">
      <div class="card-header">
        <h3>${icon('clipboard')}訂單<small class="card-meta">還沒包 ${count('todo')} 筆 · 總共 ${all.length} 筆</small></h3>
        <div class="header-actions">
          ${shopTabs(m)}
          <select id="order-view" data-segmented aria-label="顯示方式"><option value="card" ${state.orderView === 'card' ? 'selected' : ''}>卡片</option><option value="list" ${state.orderView === 'list' ? 'selected' : ''}>清單</option></select>
          <select id="order-scope" data-segmented aria-label="範圍">${Object.entries(SCOPES).filter(([k]) => k !== 'gone' || gone).map(([k, v]) =>
            `<option value="${k}" ${state.orderScope === k ? 'selected' : ''}>${v.label}${k === 'gone' ? ` ${gone}` : ''}</option>`).join('')}</select>
        </div>
      </div>
      ${staleNote(m) || (problem ? '' : `<p class="form-hint card-hint">「還沒包」是最新一次撈到、還沒按包好的；「全部」還有以前撈到過的（最近約兩個月，更早的在試算表「${esc(sync.tabTitle(ARCHIVE_TAB))}」）。包好一筆就按「包好了」，會自動扣庫存（對到商品的）；點訂單編號、物流單號可以複製。</p>`)}
      ${gone && state.orderScope !== 'gone' && !problem ? `<p class="form-hint card-hint"><span class="tag tag-warn">不在清單上了</span> ${gone} 筆訂單這次沒撈到，可能寄出了或取消了：切到「不在清單上」確認。</p>` : ''}
      ${state.orderScope === 'gone' && gone ? `<div class="settings-row"><div><p class="form-hint">一筆一筆按「已寄出」（對到商品的會扣庫存）或「取消了」。剛開始用、這些是以前就出過的貨（庫存早就算過了），按右邊一次清掉、不扣庫存。</p></div>
        <button type="button" class="btn btn-outline btn-sm" data-action="gone-all-sent">全部當作已寄出（不扣庫存）</button></div>` : ''}
      ${state.orderItem ? `<div class="filter-chips"><span class="filter-chip active">只看有「${esc(itemName)}」的訂單 <a class="chip-x" href="#orders" aria-label="看全部訂單">${icon('x')}</a></span></div>` : ''}
      ${problem || `${orderFilterChips(scoped)}
      <input class="search-input" id="search" type="search" placeholder="搜尋訂單編號、買家、商品、物流單號…" value="${esc(state.q.orders)}">
      <div id="order-list">${orderListHTML(filtered, m.lines.length > 0, m.multiShop)}</div>`}
    </section>`;
  bindShopTab();
  const scope = $('#order-scope');
  scope.onchange = () => { state.orderScope = scope.value; render(); };
  const view = $('#order-view');
  view.onchange = () => { state.orderView = view.value; local.set('orderView', view.value); render(); };
  const search = $('#search');
  if (search) search.oninput = (e) => { state.q.orders = e.target.value; $('#order-list').innerHTML = orderListHTML(filtered, m.lines.length > 0, m.multiShop); applyIcons(page); };
}

/** 包好了：順便把這筆訂單的商品都算揀好，自動扣庫存（js/packing.js），提示扣了什麼、可以復原。取消包好就加回去 */
function togglePack(orderNo) {
  const m = model();
  if (m.marks.has(packMark(orderNo))) {
    const back = packing.unpack(orderNo);
    if (back) toast(`已取消包好，${back} 件加回庫存`, 'info');
  } else {
    const r = packing.pack(orderNo, m);
    if (!db.count('catalog')) { render(); return; } // 沒在用商品／庫存：跟以前一樣，不提示
    const warn = r.short.length || r.unmapped;
    toast(packMessage(r), warn ? 'info' : 'success', { action: { label: '復原', run: () => { packing.unpack(orderNo); render(); } }, timeout: warn ? 10000 : 6000 });
  }
  render();
}

/** 不在清單上的訂單確認寄出了：跟包好了一樣（對到商品的扣庫存，可以復原） */
function goneShipped(orderNo) {
  const m = model();
  const lines = m.parsed?.past.find((p) => p.order_no === orderNo)?.lines ?? [];
  const r = packing.pack(orderNo, { ...m, lines });
  toast(db.count('catalog') ? packMessage(r, '已標成寄出') : '已標成寄出', 'success', { action: { label: '復原', run: () => { packing.unpack(orderNo); render(); } } });
  render();
}

/** 不在清單上的訂單全部當作早就寄出了（不扣庫存）：剛開始用時，以前出過的貨一次清掉 */
function goneAllSent() {
  const keys = everyOrder(model()).filter((o) => o.state === 'gone').map((o) => sentMark(o.order_no));
  for (const key of keys) db.insert('marks', { key, at: db.nowSQL() });
  const drop = new Set(keys);
  toast(`${keys.length} 筆標成已寄出（沒扣庫存）`, 'success', { action: { label: '復原', run: () => { db.removeWhere('marks', (r) => drop.has(r.key)); render(); } } });
  render();
}

/** 不在清單上的訂單確認取消了：不扣庫存 */
function goneCancel(orderNo) {
  const key = voidMark(orderNo);
  db.insert('marks', { key, at: db.nowSQL() });
  toast('已標成取消（不扣庫存）', 'success', { action: { label: '復原', run: () => { db.removeWhere('marks', (r) => r.key === key); render(); } } });
  render();
}

/** 「已包好。扣庫存：Fairy 洗碗精 檸檬 −2（A倉）；庫存不夠：…；1 件還沒對應商品，沒扣」 */
function packMessage(r, done = '已包好') {
  const parts = [
    r.shipped.length && `扣庫存：${r.shipped.map((s) => `${productLabel(s.product)} −${s.n}（${s.places.join('、')}）`).join('、')}`,
    r.short.length && `庫存不夠：${r.short.map((s) => `${productLabel(s.product)} 差 ${s.n}`).join('、')}`,
    r.unmapped && `${r.unmapped} 件還沒對到商品，沒扣（到「商品」對應）`,
  ].filter(Boolean);
  return `${done}。${parts.join('；') || '沒有要扣的庫存。'}`;
}

// ---------------------------------------------------------------- 清單來源（設定頁的第一張卡）

const prompt = () => agentPrompt({ sheetUrl: sync.sheetURL() ?? undefined, archiveTab: sync.tabTitle(ARCHIVE_TAB) });

function sourceCard() {
  const m = model();
  const tab = sync.sheetTab(ARCHIVE_TAB);
  /** 一個分頁一列：名稱、說明、「開啟分頁」 */
  const tabRow = (t, label, hint) => {
    const link = sync.sheetTab(t);
    return `<div class="settings-row"><div><b>${label}「${esc(link.title)}」</b><p class="form-hint">${hint}</p></div>
      <a class="btn btn-outline btn-sm" href="${esc(link.url)}" target="_blank" rel="noopener">開啟分頁</a></div>`;
  };
  const headers = m.box?.values?.[0] ?? [];
  const mapped = headers.length ? mapHeaders(headers, aliasSettings()) : null;
  return `<section class="card">
    <div class="card-header"><h3>${icon('inbox')}蝦皮訂單${info('AI agent 每次撈完蝦皮的待出貨，就把訂單接在試算表「訂單紀錄」分頁的最下面（從來不清）；網站同步時讀最後一段，自己算出每個賣場最新一次撈到哪些。')}<small class="card-meta">${esc(sourceMeta(m))}</small></h3></div>
    <p class="form-hint card-hint">AI agent 撈蝦皮待出貨 → 接在試算表的「訂單紀錄」最下面 → 這裡整理成揀貨單和訂單。最新一次沒撈到的訂單不會直接不見，會請你確認寄出了還是取消了。</p>
    ${tab ? [
      tabRow(ARCHIVE_TAB, '訂單紀錄', 'AI agent 每次撈完就接在最下面、不會清掉，網站看最後一段。AI agent 要能編輯這份試算表：幫它接 Google 試算表時用跟這裡同一個帳號，或把這份試算表共用（編輯權限）給它用的帳號。'),
      tabRow(PACK_LOG_TAB, '包貨紀錄', '訂單出貨後，網站把它「包好了」的時間接在這裡（台灣時間）。'),
    ].join('') : `<div class="settings-row"><div><b>還沒連上試算表</b><p class="form-hint">${CLIENT_ID ? '在下面用 Google 登入，網站會建立一份試算表，裡面有給 AI agent 寫的「' + esc(ARCHIVE_TAB.title) + '」分頁。' : '沒有設定 Google 同步，只能用「貼上清單」。'}</p></div></div>`}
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
      <div><b>貼上清單</b><p class="form-hint">AI agent 那天沒跑時：從蝦皮匯出檔、試算表或 Excel 複製（含標題列）貼上，同步時接在「訂單紀錄」最下面。</p></div>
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
  const shops = model().shopNames;
  openModal(`<div class="modal modal-wide">
    ${modalHeader('貼上清單')}
    <p class="form-hint modal-subtitle">從試算表或 Excel 選取整個表格（含第一列標題）複製，貼在下面。CSV 也可以。</p>
    <p class="form-hint">先存在這台電腦，下次同步時接在試算表「${esc(sync.tabTitle(ARCHIVE_TAB))}」的最下面（不會蓋掉任何東西），之後其他裝置也看得到。
      貼上的就當作這個賣場最新的一次撈取：這個賣場不在這份清單裡的訂單，會變成「不在清單上了」請你確認。</p>
    ${shops.length ? `<label class="form-group"><span>賣場</span><select id="paste-shop" data-segmented>${shops.map((n) => `<option value="${esc(n)}">${esc(n)}</option>`).join('')}</select></label>` : ''}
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
    inbox.paste(values, $('#paste-shop')?.value ?? '');
    sync.syncNow(); // 有登入就馬上寫上去；沒登入的話等登入後的第一次同步
    toast(sync.auth.getEmail() ? '已加上貼上的清單，正在寫進試算表' : '已加上貼上的清單（登入後會寫進試算表）');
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
      || `<p class="form-hint">你的帳號裡沒有${cur ? '其他' : ''}這個網站的資料表。${sync.pickerAvailable() ? '同事分享給你的，用「開啟別人分享給我的表…」選一次，之後就會列在這裡；或' : ''}建立新的。</p>`}</div>
    <p class="form-error"></p>
    <div class="form-actions">
      ${sync.pickerAvailable() ? '<button type="button" class="btn btn-outline" data-sheet="__pick">開啟別人分享給我的表…</button>' : ''}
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
        const id = choice === '__pick' ? await sync.pickSheet() : choice; // 選擇器開著時這個視窗會先收起來（js/cloud/picker.js）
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
    ${productsPage.listsCard()}
    ${fontSizeCard()}
    ${installCard()}
    <section class="card">
      <div class="card-header"><h3>${icon('cloud')}Google 試算表同步${info('網站用 drive.file 權限：只能讀寫它自己建立的那一份試算表。')}<small class="card-meta">${esc(STATUS_TEXT[sync.state.status])}</small></h3></div>
      <p class="form-hint card-hint">登入後資料會同步到雲端硬碟裡的一份試算表。網站只能存取它建立的、和你在這裡選過的試算表，看不到你雲端硬碟的其他檔案。</p>
      ${CLIENT_ID && sync.pickerAvailable() ? `<p class="form-hint card-hint">要跟同事一起用（不用共用帳號）：按「開啟試算表」，在右上角「共用」把對方加成編輯者；對方用自己的 Google 帳號登入這個網站，按「換一份 → 開啟別人分享給我的表…」選那一份。兩人同時改同一筆，以後存的為準；庫存異動會記是誰改的。</p>` : ''}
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

const PAGES = {
  pick: renderPick, settings: renderSettings,
  orders: (item) => { state.orderItem = item ? decodeURIComponent(item) : ''; renderOrders(); }, // #orders=<揀貨單的 key>：只看有那個商品的訂單
  products: () => productsPage.renderProducts(page),
  product: (id) => productsPage.renderProduct(page, Number(id)),
};
const TAB_OF = { product: 'products' }; // 子頁面亮哪個分頁

function render() {
  const [t, arg] = location.hash.slice(1).split('=');
  state.tab = PAGES[t] ? t : 'pick';
  for (const a of document.querySelectorAll('.tab-btn')) a.classList.toggle('active', a.dataset.tab === (TAB_OF[state.tab] ?? state.tab));
  PAGES[state.tab](arg);
  applyIcons(page);
  initSegmented(page);
}

const ACTIONS = {
  'toggle-pick': (el) => togglePick(el.dataset.key),
  'toggle-pack': (el) => togglePack(el.dataset.order),
  'gone-shipped': (el) => goneShipped(el.dataset.order),
  'gone-cancel': (el) => goneCancel(el.dataset.order),
  'gone-all-sent': () => goneAllSent(),
  'show-gone': () => { state.orderScope = 'gone'; location.hash = '#orders'; render(); },
  'order-filter': (el) => { state.orderFilter = el.dataset.filter === state.orderFilter ? 'all' : el.dataset.filter; render(); }, // 再點一次取消
  'print-pick': () => printPick(),
  'start-batch': () => startBatch(),
  'end-batch': () => endBatch(),
  install: () => install(),
  ...productsPage.ACTIONS,
  'paste-list': () => pasteModal(),
  'edit-mapping': () => mappingModal(),
  'copy-prompt': () => copyText(prompt(), '已複製給 AI agent 的指令'),
  copy: (el) => copyText(el.dataset.text, `已複製 ${el.dataset.text}`),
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
  if (el.tagName === 'A' && el.dataset.action !== 'imp-open-ai') e.preventDefault(); // AI 網站連結照常開新分頁
  ACTIONS[el.dataset.action](el);
});
// 商品圖片打不開（網址錯了、蝦皮下架）：換成空白框，不要顯示破圖。error 不會冒泡，要在捕捉階段聽
document.addEventListener('error', (e) => {
  if (e.target.matches?.('img.thumb')) e.target.outerHTML = thumb('', '圖片網址打不開', [...e.target.classList].filter((c) => c !== 'thumb').join(' '));
}, true);
// 點視窗外面（暗色區域）關閉
document.addEventListener('click', (e) => { if (e.target.matches('dialog.modal-overlay[open]')) e.target.close(); });
window.addEventListener('hashchange', render);
window.appRefresh = () => { if (!modal.open) render(); }; // 同步讀到新清單、別台裝置的勾選後重畫

productsPage.setup({ render: () => render(), model: () => model() });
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
