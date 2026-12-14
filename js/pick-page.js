// 揀貨單（#pick）：清單上還要揀的商品、揀貨批次（js/batch.js）、列印。規則在 js/orders.js。

import * as db from './db.js';
import * as sync from './cloud/sync.js';
import * as batches from './batch.js';
import * as packing from './packing.js';
import { PICK_LOG_TAB } from './config.js';
import { pickList, shopeeSub, orderList, summary, dueBy, pickMark, shopLabel, batchStats, ordersToPick } from './orders.js';
import { $, esc, icon, toast, formModal, thumb, printDoc, guide } from './ui.js';
import { page, state, render, current, sourceMeta, staleNote, shopRuns, sourceProblem, refreshBtn, shopTabs, shopTag, bindShopTab, goneNote } from './view.js';

/** 揀貨單要看的：進行中的批次＝這批的商品；沒有批次＝還要揀的（預覽）。「今天要出」再只留到期的 */
const shownLines = (m) => (m.batch ? m.split.batch : m.split.next);
function scopeLines(m) {
  return state.pickScope === 'due' ? shownLines(m).filter((l) => dueBy(l, m.today)) : shownLines(m);
}
function emptyPick(m) {
  if (state.pickScope === 'due' && shownLines(m).length) return '今天沒有到期的訂單。切到「全部」看全部。';
  return m.batch ? '這批的訂單都包好或不在清單上了。按「結束這批」。' : '沒有要揀的：都揀好或包好了 🎉';
}


const rowOpts = (m) => ({ showShop: m.multiShop, shopNames: m.shopNames, flagUnmapped: db.count('catalog') > 0 });

let doneOpen = false; // 「已揀好」那段有沒有展開：打勾會重畫，展開了就一直開著

/** 分段的標題：地點；沒地點的分成「沒有庫存」（對到了但沒有可以出的批）和「還沒對應」（不知道放哪），放最後 */
const groupOf = (p) => (p.location ? { key: `loc:${p.location}`, label: p.location } : p.mapped ? { key: '~1', label: '沒有庫存（找不到放哪）' } : { key: '~2', label: '還沒對應（不知道放哪）' });

/**
 * 揀貨清單：還沒揀的照地點分段（「家裡 · 2 種 5 件」），揀好的收到最下面「已揀好」（點開看、可以取消）。
 * 這張單上都沒有照片就不留照片欄（不然每列一塊空白框）
 */
function pickSections(picks, active, opts, { done = true } = {}) {
  const o = { ...opts, noThumb: !picks.some((p) => p.image) };
  const todo = done ? picks.filter((p) => !p.picked) : picks;
  const groups = new Map();
  for (const p of todo) {
    const g = groupOf(p);
    if (!groups.has(g.key)) groups.set(g.key, { ...g, items: [] });
    groups.get(g.key).items.push(p);
  }
  // 有地點的照原本順序在前，沒地點的兩段在最後
  const sections = [...groups.values()].sort((a, b) => (a.key[0] === '~' ? a.key : '').localeCompare(b.key[0] === '~' ? b.key : '')).map((g) => `<div class="pick-group">
    <h4>${esc(g.label)}<small>${g.items.length} 種 · ${g.items.reduce((n, p) => n + p.qty, 0)} 件</small></h4>
    ${g.items.map((p) => pickRow(p, active, o)).join('')}</div>`).join('');
  const picked = done ? picks.filter((p) => p.picked) : [];
  const doneHtml = picked.length ? `<details class="pick-done" id="pick-done"${doneOpen ? ' open' : ''}><summary>${icon('tick')}已揀好 ${picked.length} 種 · ${picked.reduce((n, p) => n + p.qty, 0)} 件</summary>
    ${picked.map((p) => pickRow(p, active, { ...o, showLoc: true })).join('')}</details>` : '';
  return `<div class="pick-list ${active ? '' : 'preview'} ${o.noThumb ? 'no-thumb' : ''}">${sections || (picked.length ? '<div class="empty-state">都揀好了 🎉</div>' : '')}${doneHtml}</div>`;
}

export function renderPick() {
  const m = current();
  const opts = rowOpts(m);
  const lines = scopeLines(m);
  const picks = pickList(lines, { products: m.products, marks: m.marks });
  const s = summary(picks, orderList(lines, { marks: m.marks, today: m.today }));
  const problem = sourceProblem(m);
  const pct = s.units ? Math.round((s.pickedUnits / s.units) * 100) : 0;
  const active = !!m.batch;
  const next = active ? m.split.next : [];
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
      ${shopRuns(m)}
      ${staleNote(m)}
      ${problem ? '' : guide('怎麼用', hint)}
      ${problem ? '' : goneNote(m)}
      ${active && m.split.missing.length ? `<p class="form-hint card-hint"><span class="tag tag-warn">不在清單上</span> 這批有 ${m.split.missing.length} 筆訂單已經不在待出貨清單上（可能被取消了），它們的商品不用拿：${esc(m.split.missing.join('、'))}</p>` : ''}
      ${problem || `
      <p class="pick-summary"><span><b>${s.items - s.pickedItems}</b> 種還沒揀</span><span>共 <b>${s.units}</b> 件（${s.items} 種）</span><span><b>${s.orders}</b> 筆訂單</span></p>
      <div class="progress" role="progressbar" aria-valuenow="${pct}" aria-valuemin="0" aria-valuemax="100" aria-label="揀貨進度"><span class="progress-bar" data-pct="${pct}"></span></div>
      ${!active && picks.length ? `<button type="button" class="btn btn-primary batch-cta" data-action="start-batch">${icon('box')}開始揀貨<small>${state.pickScope === 'due' ? '今天要出的 ' : ''}${ordersToPick(lines, m.marks).size} 筆訂單 · ${s.units - s.pickedUnits} 件</small></button>` : ''}
      ${picks.length ? pickSections(picks, active, opts) : `<div class="empty-state">${emptyPick(m)}</div>`}
      ${active ? `<button type="button" class="btn btn-primary batch-cta batch-cta-sticky" data-action="end-batch">${icon('tick')}結束這批<small>揀好 ${s.pickedUnits}／${s.units} 件</small></button>` : ''}
      ${nextOrders ? nextBatchSection(next, nextOrders, m) : ''}`}
    </section>`;
  // CSP 不允許 inline style 屬性以外的寫法也沒問題，但進度條寬度用 JS 設，避免在 HTML 裡寫 style
  for (const el of page.querySelectorAll('.progress-bar')) el.style.width = `${el.dataset.pct}%`;
  const doneBox = $('#pick-done');
  if (doneBox) doneBox.ontoggle = () => { doneOpen = doneBox.open; };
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
    ${pickSections(picks, false, opts, { done: false })}
  </details>`;
}

/** 開始揀貨：這一刻還要揀的訂單就是這一批（選了「今天要出」就只有到期的） */
function startBatch() {
  const m = current();
  const due = state.pickScope === 'due';
  const r = batches.start(m.lines, m.marks, { due, today: m.today }); // 選了賣場：這批只有那個賣場的
  if (r) toast(`開始揀貨：${r.no}，${due ? '今天要出的 ' : ''}${r.count} 筆訂單`);
  render();
}

/** 結束這批：揀貨紀錄那一列同步時寫上去；沒揀完的訂單留到下一批 */
function endBatch() {
  const m = current();
  if (!m.batch) return;
  const st = batchStats(m.batch.orders, m.allLines, m.marks);
  formModal({
    title: '結束這批',
    fields: [],
    extra: `<p>${esc(m.batch.no)}：揀好 <b>${st.picked}</b>／${st.units} 件。</p>
      ${st.unfinished.length ? `<p class="form-hint">還有 ${st.unfinished.length} 筆訂單沒揀完，會留到下一批（已經揀好的那幾件照樣打勾）。</p>` : '<p class="form-hint">這批都揀完了。</p>'}
      <p class="form-hint">會在試算表的「${esc(sync.tabTitle(PICK_LOG_TAB))}」分頁記一列（開始、結束、件數）。</p>`,
    submitLabel: '結束這批',
    onSave() {
      const now = current(); // 開著視窗時別台裝置可能又勾了：用按下去當下的
      if (now.batch) batches.end(now.batch, now.allLines, now.marks);
    },
    afterSave() { sync.syncNow(); toast(`${m.batch.no} 結束`); render(); },
  });
}

/**
 * active：可以打勾；false 是預覽（還沒開始揀貨、或下一批），只能看。
 * showLoc：列上寫地點（「已揀好」那段；還沒揀的地點寫在分段標題）；noThumb：這張單都沒照片，不留照片欄
 * showShop：有好幾個賣場時標出各賣場各幾件（例：共 8 件＝甲店 6＋乙店 2）
 * flagUnmapped：有建商品的話，還沒對到商品的標「未對應」（揀貨單不知道它放哪、包好了也不會扣庫存）
 */
function pickRow(p, active = true, { showShop = false, shopNames = [], flagUnmapped = false, showLoc = false, noThumb = false } = {}) {
  const sub = [shopeeSub(p), p.productNote].filter(Boolean).join(' · '); // 對到自己的商品：大字寫自己的名稱，這裡寫「蝦皮：…」
  const orders = `<span class="pick-orders-slot">${p.orders} 單</span>`; // 位置留著，上面蓋一個連到訂單頁的連結（按鈕裡不能放連結）
  const img = noThumb ? '' : p.productId ? `<span class="pick-thumb" data-action="goto-product" data-id="${p.productId}" title="看這個商品">${thumb(p.image)}</span>` : thumb(p.image);
  return `<div class="pick-item"><button type="button" class="pick-row ${p.picked ? 'done' : ''} ${showLoc ? 'with-loc' : ''}" data-action="toggle-pick" data-key="${esc(p.key)}" aria-pressed="${p.picked}" ${active ? '' : 'aria-disabled="true"'}>
    <span class="pick-check">${icon('tick')}</span>
    ${showLoc ? `<span class="pick-loc ${p.location ? '' : 'none'}">${esc(p.location) || '—'}</span>` : ''}
    ${img}
    <span class="pick-main"><b>${esc(p.name || p.product)}${p.productId ? ` <span class="pick-go" data-action="goto-product" data-id="${p.productId}" title="看這個商品（庫存、地點）">${icon('chevron-right')}</span>` : ''}${shortTag(p)}${flagUnmapped && !p.mapped ? ` <span class="tag tag-warn tag-link" data-action="goto-unmapped" data-key="${esc(p.key)}" title="到商品頁對應">未對應 ›</span>` : ''}</b>${sub ? `<span class="text-muted">${esc(sub)}</span>` : ''}${showShop && p.shops.length
      ? `<span class="shop-split">${p.shops.map(([shop, n]) => shopTag(shop, n, shopNames)).join('')}</span>` : ''}</span>
    <span class="pick-qty">${p.pickedQty && p.pickedQty < p.qty // 揀了一部分（例如新進來一筆）：大字寫還差幾件
      ? `<b>差 ${p.qty - p.pickedQty}</b><small>共 ${p.qty} · ${orders}</small>`
      : `<b>×${p.qty}</b><small>${orders}</small>`}</span>
  </button>
    <a class="pick-orders" href="#orders=${encodeURIComponent(p.key)}" title="看是哪幾筆訂單">${p.orders} 單</a></div>`;
}

/** 庫存不夠：網站記的可以出的件數比這列要拿的少（0 件的已經在「沒有庫存」那段）。包好時才發現就太晚了 */
const shortTag = (p) => (p.available != null && p.available > 0 && p.available < p.qty
  ? ` <span class="tag tag-bad" title="網站記的庫存比要拿的少：先確認架上還有沒有">庫存只剩 ${p.available}</span>` : '');

/** 點一列：這個商品（這批、目前範圍內）的所有訂單一起打勾／取消 */
function togglePick(key) {
  const m = current();
  if (!m.batch) return;
  const p = pickList(scopeLines(m), { products: m.products }).find((x) => x.key === key); // 一列可能是好幾個蝦皮商品（對到同一個商品）
  if (!p) return;
  const lks = p.lineKeys.map(pickMark);
  const done = lks.every((k) => m.marks.has(k));
  if (done) packing.removeMarks(lks);
  else packing.addMarks(lks);
  render();
}

function printPick() {
  const m = current();
  const picks = pickList(scopeLines(m), { products: m.products, marks: m.marks });
  const shops = (p) => (m.multiShop && p.shops.length ? `<br>${p.shops.map(([s, n]) => `${esc(shopLabel(s))} ${n}`).join('　')}` : '');
  const rows = picks.map((p) => `<tr><td class="print-box">☐</td><td>${esc(p.location)}</td><td><b>${esc(p.name || p.product)}</b>${p.name ? `<br>蝦皮：${esc(p.product)}` : ''}${p.variant ? `<br>${esc(p.variant)}` : ''}${shops(p)}</td><td>${esc(p.sku)}</td><td class="num">${p.qty}</td><td class="num">${p.orders}</td></tr>`).join('');
  printDoc(`<div class="print-sheet"><h2>揀貨單 ${esc(m.batch?.no ?? m.today)}${state.pickScope === 'due' ? '（今天要出）' : ''}</h2>
    <p>${esc(sourceMeta(m))} · ${picks.length} 種 · ${picks.reduce((n, p) => n + p.qty, 0)} 件</p>
    <table><thead><tr><th></th><th>儲位</th><th>商品</th><th>貨號</th><th class="num">數量</th><th class="num">訂單</th></tr></thead><tbody>${rows}</tbody></table></div>`,
  `揀貨單-${m.today}`);
}


export const ACTIONS = {
  'toggle-pick': (el) => { if (el.getAttribute('aria-disabled') !== 'true') togglePick(el.dataset.key); }, // 預覽的列不能打勾，但裡面的「未對應」要能點
  'goto-product': (el) => { location.hash = `#product=${el.dataset.id}`; }, // 對到的商品：點照片或名稱旁的 › 看那個商品（點列的其他地方是打勾）
  'print-pick': () => printPick(),
  'start-batch': () => startBatch(),
  'end-batch': () => endBatch(),
};
