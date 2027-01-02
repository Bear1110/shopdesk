// 出貨區的揀貨單（#pick；包貨在 js/pack-page.js）：清單上還要揀的商品、揀貨批次（js/batch.js，開始時選這批要哪幾筆）、列印。
// 規則在 js/orders.js、js/keys.js。

import * as db from './db.js';
import * as sync from './cloud/sync.js';
import * as batches from './batch.js';
import * as packing from './packing.js';
import { PICK_LOG_TAB } from './config.js';
import { pickList, pickGroups, unitsOf, shopeeSub, orderList, summary, batchStats, ordersToPick, sameItemsInNext } from './orders.js';
import { pickMark } from './keys.js';
import { $, modal, esc, icon, toast, formModal, confirmModal, thumb, printDoc, info, filterChip, openModal, modalHeader, closeModal } from './ui.js';
import { page, state, render, current, sourceMeta, dataStatus, sourceProblem, noPending, refreshBtn, headerBtn, shopTag, shopName, useShopPicker, goneNote, GONE_TAG, nameWithMark, alertRow, alertsOf, shipTabs, shipOverview, zoomThumb, dueReminder, go, scrollAfterRender, shownLines, dueLines, DUE_LABEL } from './view.js';
import { URGENCY_TAG, itemsBrief } from './order-view.js';
import { shortAt } from './time.js';
import { fillLocationsModal } from './location-ui.js';

/** 揀貨單要看的（js/view.js 的 shownLines）；「今天要出」再只留到期的 */
const scopeLines = (m) => (state.pickDue ? dueLines(m) : shownLines(m));
/** 「今天要出」膠囊：跟訂單頁的快速篩選同一種（再點一次取消）。沒有今天要出的、也沒選著就不放 */
function dueChip(m) {
  const n = new Set(dueLines(m).map((l) => l.order_no)).size;
  return n || state.pickDue ? `<div class="filter-chips pick-due" role="group" aria-label="快速篩選">${filterChip({ action: 'pick-due', label: DUE_LABEL, count: n, on: state.pickDue })}</div>` : '';
}

function emptyPick(m) {
  if (state.pickDue && shownLines(m).length) return `今天沒有到期的訂單。再點一次「${DUE_LABEL}」看全部。`;
  if (m.batch) return '這批的訂單都包好了，或未出現在最近一次待出貨清單。按「結束這批」。';
  return m.lines.length ? '沒有要揀的：都揀好或包好了 🎉' : noPending(m);
}


const rowOpts = (m) => ({ showShop: m.multiShop, shopNames: m.shopNames, issues: m.batch ? batches.issues() : {}, more: new Map() });

let doneOpen = false; // 「已揀好」那段有沒有展開：打勾會重畫，展開了就一直開著

/**
 * 揀貨清單：還沒揀的照地點分段（orders.pickGroups：「家裡 · 2 種 5 件」），揀好的收到最下面「已揀好」（點開看、可以取消）。
 * 這張單上都沒有照片就不留照片欄（不然每列一塊空白框）。split：false 的話不分已揀好（下一批的預覽）；
 * quiet：都揀好時不寫「都揀好了」（上面已經有「這批揀完了」那塊）
 */
function pickSections(picks, active, opts, { split = true, quiet = false } = {}) {
  const o = { ...opts, noThumb: !picks.some((p) => p.image) };
  const waiting = (p) => !p.picked || o.more.has(p.key); // 揀好了、但新進來的訂單也要這個：留在上面等人決定要不要加進來，不收進「已揀好」
  const todo = split ? picks.filter(waiting) : picks;
  const picked = split ? picks.filter((p) => !waiting(p)) : [];
  // 沒在用商品（一個都沒建）：都不知道放哪，不分段、不寫地點（不然整張單頂著一個「還沒對應」）
  const grouped = db.count('catalog') > 0;
  const sections = !grouped ? todo.map((p) => pickRow(p, active, o)).join('') : pickGroups(todo).map((g) => `<div class="pick-group">
    <h4>${esc(g.label)}<small>${g.items.length} 種 · ${g.units} 件</small>${g.key === 'no-loc' ? `<button type="button" class="btn btn-ghost btn-sm pick-fill-loc" data-action="pick-fill-loc" data-ids="${esc(g.items.map((p) => p.productId).filter(Boolean).join(' '))}">${icon('pencil')}填地點…</button>` : ''}</h4>
    ${g.items.map((p) => pickRow(p, active, o)).join('')}</div>`).join('');
  const doneHtml = picked.length ? `<details class="pick-done" id="pick-done"${doneOpen ? ' open' : ''}><summary>${icon('tick')}已揀好 ${picked.length} 種 · ${unitsOf(picked)} 件</summary>
    ${picked.map((p) => pickRow(p, active, { ...o, showLoc: grouped })).join('')}</details>` : '';
  return `<div class="pick-list ${active ? '' : 'preview'} ${o.noThumb ? 'no-thumb' : ''}">${sections || (picked.length && !quiet ? '<div class="empty-state">都揀好了 🎉</div>' : '')}${doneHtml}</div>`;
}

export function renderPick() {
  const m = current();
  const opts = rowOpts(m);
  const lines = scopeLines(m);
  const picks = pickList(lines, { products: m.products, marks: m.marks });
  if (m.batch) opts.more = sameItemsInNext(picks, m.split.next, m.products); // 新進來的訂單也要這批正在揀的商品：那一列問要不要加進來
  const s = summary(picks, orderList(lines, { marks: m.marks, today: m.today }));
  const problem = sourceProblem(m);
  const toPick = ordersToPick(lines, m.marks).size; // 還有商品沒揀的訂單（這個賣場、今天要出的範圍）
  const pct = s.units ? Math.round((s.pickedUnits / s.units) * 100) : 0;
  const active = !!m.batch;
  // 整批（不管選了哪個賣場、今天要出）都揀好了，「結束這批」才浮在畫面底部
  const allPicked = active && ![...m.batch.orders].some((o) => m.split.toPick.has(o)); // m.split 是全部賣場算的
  const next = active ? m.split.next : [];
  const nextOrders = new Set(next.map((l) => l.order_no)).size;
  const hint = active
    ? `這批的訂單在按「開始揀貨」時就定了，之後新進來的放到下一批。拿好了點一下打勾，揀完按「結束這批」。`
    : '還沒開始揀貨：下面是現在要揀的（只能看）。按「開始揀貨」，這一刻的訂單就是這一批，之後新進來的放到下一批。';
  const missing = new Set(m.split.missing);
  const batchOrders = active ? [...m.batch.orders].filter((o) => !missing.has(o)) : [];
  page.innerHTML = `
    ${shipOverview(m)}
    ${shipTabs(m, 'pick')}
    <section class="card">
      <div class="card-header">
        <h3>${icon('box')}揀貨單${problem ? '' : info(hint)}<small class="card-meta">${esc(active ? `${m.batch.no} · ${hhmm(m.batch.started_at)} 開始 · 這批共 ${m.batch.orders.size} 筆訂單` : sourceMeta(m))}</small></h3>
        <div class="header-actions">
          ${headerBtn({ action: 'print-pick', ic: 'printer', label: '列印', cls: 'btn-outline', disabled: !picks.length })}
          ${refreshBtn('btn-outline')}
        </div>
      </div>
      ${dataStatus(m)}
      ${alertsOf([
        dueReminder(m),
        active && batches.isStale(m.batch, m.today) && alertRow({ title: `${esc(m.batch.no)} 是 ${esc(shortAt(String(m.batch.started_at).slice(0, 10)))} 開始的，還沒結束`, sub: '揀完、包完了就按「結束這批」；開錯或試按的可以「取消這批」（不記紀錄）', link: '<button type="button" class="btn btn-outline btn-sm" data-action="end-batch">處理…</button>' }),
        !problem && goneNote(m),
        active && m.split.missing.length && alertRow({ title: `${GONE_TAG}這批有 ${m.split.missing.length} 筆訂單未出現在最近一次待出貨清單，商品先不用拿`, sub: `可能被取消了：${esc(m.split.missing.join('、'))}` }),
      ])}
      ${problem || `${active && picks.length ? progressLine(s, toPick, pct) : ''}
      ${dueChip(m)}
      ${!active && picks.length ? `<button type="button" class="btn btn-primary batch-cta" data-action="start-batch">${icon('box')}開始揀貨<small>${state.pickDue ? `${DUE_LABEL}的 ` : ''}${toPick} 筆訂單 · ${s.units - s.pickedUnits} 件</small></button>` : ''}
      ${active && allPicked ? pickedCard(batchOrders, s.units) : ''}
      ${picks.length ? pickSections(picks, active, opts, { quiet: allPicked }) : `<div class="empty-state">${emptyPick(m)}</div>`}
      ${active ? batchOps(s, allPicked, opts.issues) : ''}
      ${nextOrders ? nextBatchSection(next, nextOrders, m) : ''}`}
    </section>`;
  // CSP 不允許 inline style 屬性以外的寫法也沒問題，但進度條寬度用 JS 設，避免在 HTML 裡寫 style
  for (const el of page.querySelectorAll('.progress-bar')) el.style.width = `${el.dataset.pct}%`;
  const doneBox = $('#pick-done');
  if (doneBox) doneBox.ontoggle = () => { doneOpen = doneBox.open; };
  useShopPicker(m);
}

/**
 * 揀貨中的進度：一行字（還要拿幾件、幾種、幾筆訂單）＋進度條。以前是三格大數字，手機上把第一個商品擠到第一個畫面外（2027-01 改）；
 * 還沒開始時不放：「開始揀貨」按鈕上已經寫幾筆、幾件，也還沒有進度
 */
const progressLine = (s, toPick, pct) => `<p class="pick-progress"><span>還要拿 <b>${s.units - s.pickedUnits}</b> 件 · ${s.items - s.pickedItems} 種 · ${toPick} 筆訂單沒揀完</span><span class="text-muted">${pct}%</span></p>
      <div class="progress" role="progressbar" aria-valuenow="${pct}" aria-valuemin="0" aria-valuemax="100" aria-label="揀貨進度"><span class="progress-bar" data-pct="${pct}"></span></div>`;

/**
 * 這批的其他操作：放在清單最下面、都是次要按鈕。沒揀完時不給醒目的「結束這批」（容易誤按、還沒揀的會被丟到下一批）；
 * 揀完了，主要的下一步是上面的「開始包這批」
 */
function batchOps(s, allPicked, issues) {
  const left = s.units - s.pickedUnits;
  const bad = Object.keys(issues).length;
  return `<div class="batch-ops">
    <span class="form-hint">${allPicked ? '這批都揀好了，包完再結束。' : `還有 <b>${left}</b> 件沒揀${bad ? `（${bad} 項有問題）` : ''}。`}</span>
    <button type="button" class="btn btn-outline btn-sm" data-action="end-batch">${icon('tick')}結束這批…</button>
    <button type="button" class="btn btn-ghost btn-sm" data-action="cancel-batch">取消這批…</button>
  </div>`;
}

/** '2026-12-15 15:00' 這類文字裡的時:分（試算表可能改過格式） */
const hhmm = (s) => String(s ?? '').match(/(\d{1,2}:\d{2})/)?.[1] ?? '';

/**
 * 揀貨中新進來的訂單（下一批）：跟這批隔開的一個區塊，標題列有底色、寫筆數和件數，預設收起來（點開只能看、不能勾）。
 * 新進來時同步會另外跳提示（js/batch.js）
 */
function nextBatchSection(next, orders, m) {
  const picks = pickList(next, { products: m.products, marks: m.marks });
  const units = unitsOf(picks);
  const opts = rowOpts(m);
  return `<details class="next-batch">
    <summary><span class="next-batch-title">${icon('inbox')}下一批</span>
      <span class="tag tag-warn">新進來 ${orders} 筆訂單 · ${units} 件</span>
      <span class="next-batch-note">這批結束後再揀 <span class="next-batch-arrow">${icon('chevron-right')}</span></span></summary>
    ${pickSections(picks, false, opts, { split: false })}
  </details>`;
}

/**
 * 這批揀完了：下一步是去賣家中心安排出貨、印出貨單（一次印一疊），再到「包貨」照那疊包。
 * 放在進度條下面（揀完第一眼就看到）；「結束這批」等包完再按（包貨頁包完也有）
 */
function pickedCard(orders, units) {
  return `<div class="ship-picked">
    <p class="ship-picked-title">${icon('tick')}這批揀完了：${orders.length} 筆訂單、${units} 件</p>
    <p class="form-hint">去蝦皮賣家中心把這幾筆安排出貨、印出貨單，印好就照那疊開始包。</p>
    <div class="ship-picked-actions">
      ${orders.length ? `<button type="button" class="btn btn-outline btn-sm" data-action="copy" data-text="${esc(orders.join(' '))}">複製 ${orders.length} 個訂單編號</button>` : ''}
      <a class="btn btn-outline btn-sm" href="https://seller.shopee.tw/" target="_blank" rel="noopener noreferrer">${icon('external')}開賣家中心</a>
    </div>
    <a class="btn btn-primary batch-cta" href="#pack">${icon('box')}開始包這批<small>${orders.length} 筆</small></a>
  </div>`;
}

/**
 * 開始揀貨：先選這批要哪幾筆（預設全部還要揀的；「今天要出」、某種物流可以一鍵選），這批就只揀這幾筆的商品。
 * 只有一筆就不用選。選了賣場、「今天要出」：候選就只有那些
 */
function startBatch() {
  const m = current();
  const cand = ordersToPick(scopeLines(m), m.marks);
  const orders = m.orders.filter((o) => cand.has(o.order_no));
  if (orders.length <= 1) return startWith(cand);
  const carriers = [...new Set(orders.map((o) => o.carrier).filter(Boolean))];
  const due = orders.filter((o) => o.urgency).length; // 過期、今天出
  const chip = (set, label, count) => filterChip({ action: 'batch-set', label, count, data: { set } });
  openModal(`<div class="modal batch-modal">${modalHeader('開始揀貨：這批要哪幾筆')}
    <p class="form-hint">這批就只揀選的這幾筆的商品，揀完照這幾筆包。沒選的留到下一批，或在「包貨」一筆一筆包。</p>
    <div class="filter-chips" role="group" aria-label="一鍵選">
      ${chip('all', '全部', orders.length)}${due && due < orders.length ? chip('due', '今天要出', due) : ''}${carriers.length > 1 ? carriers.map((c) => chip(`carrier:${c}`, c, orders.filter((o) => o.carrier === c).length)).join('') : ''}${chip('none', '都不選')}
    </div>
    <div class="batch-orders">${orders.map((o) => `<label class="batch-order inline-check"><input type="checkbox" value="${esc(o.order_no)}" data-carrier="${esc(o.carrier ?? '')}" data-due="${o.urgency ? 1 : ''}" checked>
      <span><b>${esc(o.order_no)}</b>${m.multiShop && o.shop ? shopTag(o.shop, null, m.shopNames) : ''}${URGENCY_TAG[o.urgency] ?? ''}<small>${esc(itemsBrief(o))}</small></span></label>`).join('')}</div>
    <div class="form-actions"><button type="button" class="btn btn-outline" data-action="close-modal">取消</button><span class="spacer"></span>
      <button type="button" class="btn btn-primary" data-action="batch-go" id="batch-go">開始揀貨</button></div></div>`);
  const count = () => {
    const n = modal.querySelectorAll('.batch-orders input:checked').length;
    const btn = $('#batch-go');
    btn.disabled = !n;
    btn.textContent = n ? `開始揀貨（${n} 筆）` : '至少選一筆';
  };
  modal.querySelector('.batch-orders').onchange = count;
  count();
}

/** 開始這一批（only：選的訂單編號）。「今天要出」只是用來選這批的：開始後這批就定了，關掉（不然結束後下一批看起來沒訂單） */
function startWith(only) {
  const m = current();
  const r = batches.start(m.lines, m.marks, { only, today: m.today });
  if (r) state.pickDue = false;
  if (r) toast(`開始揀貨：${r.no}，${r.count} 筆訂單`);
  closeModal();
  render();
}

/** 一鍵選：全部、今天要出、某種物流、都不選 */
function batchSet(set) {
  for (const el of modal.querySelectorAll('.batch-orders input')) {
    el.checked = set === 'all' || (set === 'due' && !!el.dataset.due) || (set.startsWith('carrier:') && el.dataset.carrier === set.slice(8));
  }
  modal.querySelector('.batch-orders').onchange();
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
      ${st.unfinished.length ? alertRow({ title: `還有 ${st.units - st.picked} 件沒揀（${st.unfinished.length} 筆訂單）`, sub: '結束後這幾筆留到下一批；已經揀好的那幾件照樣打勾。結束不會算包好、不會扣庫存。' }) : '<p class="form-hint">這批都揀完了。結束不會算包好、不會扣庫存。</p>'}
      ${issueList()}
      <p class="form-hint">會在試算表的「${esc(sync.tabTitle(PICK_LOG_TAB))}」分頁記一列（開始、結束、件數）。</p>`,
    submitLabel: st.unfinished.length ? `沒揀完也結束` : '結束這批',
    onSave() {
      const now = current(); // 開著視窗時別台裝置可能又勾了：用按下去當下的
      if (now.batch) batches.end(now.batch, now.allLines, now.marks);
    },
    afterSave() { sync.syncNow(); toast(`${m.batch.no} 結束`); render(); },
  });
}

/** 取消這批（開錯、試按的）：不記揀貨紀錄，這批沒包好的訂單的揀貨勾選拿掉（batch.cancel） */
function cancelBatch() {
  const m = current();
  if (!m.batch) return;
  const st = batchStats(m.batch.orders, m.allLines, m.marks);
  confirmModal({
    title: '取消這批',
    body: `<p>${esc(m.batch.no)}（${m.batch.orders.size} 筆訂單）當作沒開始過：</p>
      <ul class="plain-list"><li><b>不記</b>揀貨紀錄（統計不會多一批）</li><li>這批還沒包好的訂單，揀貨的勾拿掉（目前揀好 ${st.picked} 件），回到還沒揀</li><li>已經包好的不動、庫存不動</li></ul>
      <p class="form-hint">開錯、試按的才用。真的揀完了請用「結束這批」。</p>`,
    label: '取消這批',
    run() { const now = current(); if (now.batch) batches.cancel(now.batch, now.marks); },
    after() { toast(`${m.batch.no} 已取消`); render(); },
  });
}

/**
 * active：可以打勾；false 是預覽（還沒開始揀貨、或下一批），只能看。
 * showLoc：列上寫地點（「已揀好」那段；還沒揀的地點寫在分段標題）；noThumb：這張單都沒照片，不留照片欄
 * showShop：看全部賣場、有好幾個賣場時，每列都寫來自哪個賣場、各幾件（例：共 8 件＝甲店 6＋乙店 2；只有一個賣場也寫「甲店 8」：揀的時候要分開放）
 */
function pickRow(p, active = true, { showShop = false, shopNames = [], showLoc = false, noThumb = false, issues = {}, more } = {}) {
  const issue = !p.picked && issues[p.key];
  const sub = shopeeSub(p); // 對到自己的商品：大字寫自己的名稱，這裡寫「蝦皮：…」（只留一行、滑鼠移上去看全部，.pick-shopee）
  const orders = `<span class="pick-orders-slot">${p.orders} 單</span>`; // 位置留著，上面蓋一個連到訂單頁的連結（按鈕裡不能放連結）
  const img = noThumb ? '' : zoomThumb(p, { sub, loc: p.location, qty: p.picked ? '' : p.qty - (p.pickedQty || 0) }) // 放大裡寫「還要拿」幾件：揀了一部分的寫差幾件，揀好的不寫; // 對到的商品點照片放大，裡面有「看商品詳細」：名稱旁就不再放 ›
  return `<div class="pick-item"><button type="button" class="pick-row ${p.picked ? 'done' : ''} ${showLoc ? 'with-loc' : ''}" data-action="toggle-pick" data-key="${esc(p.key)}" aria-pressed="${p.picked}" ${active ? '' : 'aria-disabled="true"'}>
    <span class="pick-check">${icon('tick')}</span>
    ${showLoc ? `<span class="pick-loc ${p.location ? '' : 'none'}">${esc(p.location) || '—'}</span>` : ''}
    ${img}
    <span class="pick-main"><b>${nameWithMark(p.name || p.product, { productId: p.productId, key: p.key, keys: p.keys, held: p.held, shopee: [p.product, p.variant].filter(Boolean).join(' · '), go: !img })}${shortTag(p)}${issueTag(issue, p.qty)}</b>${sub ? `<span class="text-muted ${p.name ? 'pick-shopee' : ''}" title="${esc(sub)}">${esc(sub)}</span>` : ''}${p.productNote ? `<span class="text-muted">${esc(p.productNote)}</span>` : ''}${showShop && p.shops.length
      ? `<span class="shop-split">${p.shops.map(([shop, n]) => shopTag(shop, n, shopNames)).join('')}</span>` : ''}</span>
    <span class="pick-qty">${p.pickedQty && p.pickedQty < p.qty // 揀了一部分（例如新進來一筆）：大字寫還差幾件
      ? `<b>差 ${p.qty - p.pickedQty}</b><small>共 ${p.qty} · ${orders}</small>`
      : `<b>×${p.qty}</b><small>${orders}</small>`}</span>
  </button>
    <a class="pick-orders" href="#pack=${encodeURIComponent(p.key)}" title="包有這個商品的訂單">${p.orders} 單</a>
    ${active ? moreHint(p.key, more.get(p.key)) : ''}
    ${active && !p.picked ? `<button type="button" class="pick-issue-btn" data-action="pick-issue" data-key="${esc(p.key)}" data-qty="${p.qty}">${issue ? '改問題…' : '找不到、不夠？'}</button>` : ''}</div>`;
}

/** 那一列下面：新進來的訂單也要這個（還在下一批），按「加進這批」整筆加進來 */
const moreHint = (key, x) => (x ? `<p class="pick-more">${icon('inbox')}<span>新進來 <b>${x.orders.length}</b> 筆訂單也要這個 <b>+${x.units}</b> 件</span>
  <button type="button" class="btn btn-outline btn-sm" data-action="batch-add" data-key="${esc(key)}">加進這批…</button></p>` : '');

/**
 * 加進這批：新進來、也要這個商品的訂單整筆加進這批（那筆的其他商品也一起），先確認寫清楚會多揀什麼。
 * 已經揀好的那一列會變回「差 N」（多的那幾件還沒拿）
 */
function addToBatch(key) {
  const m = current();
  if (!m.batch) return;
  const x = sameItemsInNext(pickList(scopeLines(m), { products: m.products, marks: m.marks }), m.split.next, m.products).get(key);
  if (!x) { render(); return; } // 畫面舊了（已經加了、或訂單不見了）
  const orders = new Set(x.orders);
  const added = pickList(m.split.next.filter((l) => orders.has(l.order_no)), { products: m.products, marks: m.marks });
  const others = added.filter((p) => p.key !== key);
  confirmModal({
    title: `把 ${orders.size} 筆新訂單加進這批？`,
    body: `<p>這 ${orders.size} 筆要這個商品 <b>${x.units}</b> 件，整筆加進來一共 <b>${unitsOf(added)}</b> 件。</p>
      ${others.length ? `<p>這幾筆還有別的商品，也會一起加進這批：</p><ul class="plain-list">${others.map((p) => `<li>${esc(p.name || p.product)} ×${p.qty}</li>`).join('')}</ul>` : ''}
      <p class="form-hint">只是排進這批一起揀，不會打勾、不會扣庫存。不加的話照樣留在下一批。</p>`,
    label: '加進這批',
    run() { batches.addOrders(orders, m.marks); },
    after() { toast(`已加進這批：${orders.size} 筆訂單`); render(); }, // 畫面舊了、有的已經在這批：addToBatch 一開始就重算過，這裡的筆數就是這次加的
  });
}

/** 結束這批時列出有問題的（找不到、沒貨、只拿到一部分）：結束後問題記錄就清掉了，先看一眼 */
function issueList() {
  const all = batches.issues();
  const keys = Object.keys(all);
  if (!keys.length) return '';
  const m = current();
  const picks = new Map(pickList(m.split.batch, { products: m.products }).map((p) => [p.key, p]));
  return `<p><b>回報有問題的 ${keys.length} 項</b>（結束後就不記了）：</p><ul class="plain-list">${keys.map((k) => {
    const p = picks.get(k);
    const i = all[k];
    return `<li>${esc(p ? p.name || p.product : k)}：${esc(batches.issueText(i, p?.qty))}</li>`;
  }).join('')}</ul>`;
}

/** 揀貨的問題（batch.issues）：列上標出來，不只靠顏色 */
const issueTag = (issue, qty) => (issue
  ? ` <span class="tag tag-bad">${icon('alert')}${esc(batches.issueText(issue, qty))}</span>` : '');

/** 回報揀貨的問題：找不到、架上沒貨、只拿到一部分。不打勾、不扣庫存，記著讓包貨和結束這批的人知道 */
function pickIssue(el) {
  const key = el.dataset.key;
  const qty = Number(el.dataset.qty);
  const cur = batches.issues()[key];
  formModal({
    title: '揀貨有問題',
    fields: [
      { name: 'kind', label: '怎麼了', type: 'select', required: true, options: Object.entries(batches.ISSUE_KINDS) },
      { name: 'got', label: `拿到幾件（要 ${qty} 件）`, type: 'number', step: '1', showIf: { kind: ['partial'] } },
    ],
    values: cur ?? {},
    extra: `<p class="form-hint">不會打勾、不會扣庫存，只是記下來：揀貨單、結束這批時看得到。找到了直接點那一列打勾就好。</p>`,
    submitLabel: '記下來',
    onDelete: cur ? () => { batches.setIssue(key, null); render(); } : undefined,
    onSave(v) {
      if (v.kind === 'partial') {
        const got = Number(v.got);
        if (!Number.isInteger(got) || got < 0 || got >= qty) throw new Error(`拿到幾件要填 0 到 ${qty - 1}`);
        batches.setIssue(key, { kind: 'partial', got });
      } else batches.setIssue(key, { kind: v.kind });
    },
    afterSave: render,
  });
}

/** 庫存不夠（orders.pickList 的 lowStock）：包好時才發現就太晚了 */
const shortTag = (p) => (p.lowStock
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
  else {
    packing.addMarks(lks);
    if (batches.issues()[key]) batches.setIssue(key, null); // 找到了、打勾了：問題就解決了（不然結束這批時還會列成「找不到」）
  }
  render();
}

function printPick() {
  const m = current();
  const picks = pickGroups(pickList(scopeLines(m), { products: m.products, marks: m.marks })).flatMap((g) => g.items); // 跟畫面一樣的順序（地點分段，沒地點的在最後）
  const shops = (p) => (m.multiShop && p.shops.length ? `<br>${p.shops.map(([s, n]) => `${esc(shopName(s, m.shopNames))} ${n}`).join('　')}` : '');
  const rows = picks.map((p) => `<tr><td class="print-box">☐</td><td>${esc(p.location)}</td><td><b>${esc(p.name || p.product)}</b>${p.name ? `<br>蝦皮：${esc(p.product)}` : ''}${p.variant ? `<br>${esc(p.variant)}` : ''}${shops(p)}</td><td>${esc(p.sku)}</td><td class="num">${p.qty}</td><td class="num">${p.orders}</td></tr>`).join('');
  printDoc(`<div class="print-sheet"><h2>揀貨單 ${esc(m.batch?.no ?? m.today)}${state.pickDue ? `（${DUE_LABEL}）` : ''}</h2>
    <p>${esc(sourceMeta(m))} · ${picks.length} 種 · ${unitsOf(picks)} 件</p>
    <table class="print-table"><thead><tr><th></th><th>儲位</th><th>商品</th><th>貨號</th><th class="num">數量</th><th class="num">訂單</th></tr></thead><tbody>${rows}</tbody></table></div>`,
  `揀貨單-${m.today}`);
}


export const ACTIONS = {
  'toggle-pick': (el) => { if (el.getAttribute('aria-disabled') !== 'true') togglePick(el.dataset.key); }, // 預覽的列不能打勾，但裡面的「未對應」要能點
  'print-pick': () => printPick(),
  'pick-fill-loc': (el) => fillLocationsModal([...new Set(el.dataset.ids.split(' ').map(Number).filter(Boolean))], { afterSave: render }), // 揀貨時順手補：填了這段就照地點分過去
  'start-batch': () => startBatch(),
  // 「今天要出」的提醒（view.dueReminder）：揀貨單畫好再跳出開始揀貨。別台裝置已經開了一批（畫面還沒更新）就只帶去揀貨單
  'pick-due-start': () => { if (!current().batch) { state.pickDue = true; scrollAfterRender(startBatch); } go('#pick'); },
  'batch-set': (el) => batchSet(el.dataset.set),
  'batch-go': () => startWith(new Set([...modal.querySelectorAll('.batch-orders input:checked')].map((el) => el.value))),
  'end-batch': () => endBatch(),
  'cancel-batch': () => cancelBatch(),
  'pick-issue': (el) => pickIssue(el),
  'batch-add': (el) => addToBatch(el.dataset.key),
  'pick-due': () => { state.pickDue = !state.pickDue; render(); }, // 再點一次取消
};
