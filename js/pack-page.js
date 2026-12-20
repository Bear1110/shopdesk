// 出貨區的包貨（#pack，#pack=<揀貨單的 key> 只看有那個商品的訂單）：一次一筆，每個商品放進箱子就打勾，全部勾完才能按「包好了」，
// 按了跳下一筆（包好＝扣庫存，js/order-view.js 的 packOne）。兩種做法都走這裡：
// - 一批一批：揀貨單揀完按「開始包這批」，這批的訂單排在前面（已經揀好的，只是核對裝箱）
// - 一筆一筆：直接來這裡包；還沒揀的那筆標「還沒揀」、每個商品寫去哪裡拿，打勾＝拿了放進箱子（包好時一起算揀好，揀貨單跟著更新）
// 出貨單先印好一疊時，照那疊的順序包：在上面打訂單編號（末幾碼）跳到那一筆。勾選只在這頁記著，不存。

import { pickKeyOf, infoOf } from './keys.js';
import { $, esc, icon, info, thumb, matches } from './ui.js';
import { page, render, current, sourceProblem, noPending, shopTabs, shopTag, bindShopTab, shipTabs, isTodo, scrollAfterRender } from './view.js';
import { orderTop, orderTags, metaLine, orderNotes, countLine, itemLabel, packOne, itemsBrief, URGENCY_TAG } from './order-view.js';

const pk = { orderNo: '', checked: new Set(), skipped: new Set(), q: '' }; // 正在包哪一筆、勾了哪幾個商品、跳過的（排到最後）、找訂單打的字

/**
 * 清單上的訂單（照選的賣場、#pack=<key> 只看有那個商品的，keyItem 是對到的那個商品，篩選膠囊寫它的名字）。
 * todo 還沒包：這批的在前面，跳過的排到各自那段最後；scope 算進度的範圍（有批次＝這批）
 */
function packData(m, key) {
  let keyItem = null;
  const has = (o) => !key || o.items.some((i) => pickKeyOf(i, m.products, i.productId ? i : null) === key && (keyItem ??= i)); // 對到的商品已經帶 productId（allOrders）
  const open = m.orders.filter((o) => o.state === 'open' && has(o));
  const inBatch = (o) => !!m.batch?.orders.has(o.order_no);
  const later = (o) => (pk.skipped.has(o.order_no) ? 1 : 0);
  const todo = open.filter(isTodo).sort((a, b) => inBatch(b) - inBatch(a) || later(a) - later(b));
  return { todo, packed: open.filter((o) => o.packed), scope: m.batch ? open.filter(inBatch) : open, inBatch, keyItem };
}

export function renderPack(arg) {
  const key = arg ? decodeURIComponent(arg) : '';
  const m = current();
  const problem = sourceProblem(m);
  const { todo, packed, scope, inBatch, keyItem } = packData(m, key);
  const cur = todo.find((o) => o.order_no === pk.orderNo) ?? todo[0];
  if ((cur?.order_no ?? '') !== pk.orderNo) { pk.orderNo = cur?.order_no ?? ''; pk.checked = new Set(); }
  const shops = m.multiShop && m.shopNames;
  const done = scope.filter((o) => o.packed).length;
  const of = scope.length;
  const pct = of ? Math.round((done / of) * 100) : 0;
  page.innerHTML = `
    ${shipTabs(m, 'pack')}
    ${problem ? `<section class="card">${problem}</section>` : `<div class="pack-layout">
      <section class="card pack-top">
        <div class="card-header">
          <h3>${icon('box')}包貨${info('一次一筆：每個商品放進箱子就打勾，全部勾完才能按「包好了」，按了跳下一筆（包好會扣庫存）。\n出貨單先印好一疊的話，照那疊的順序：拿起一張，打它的訂單編號（末幾碼也行）按「找」就跳到那筆。\n還沒揀的訂單也可以直接包：照每個商品寫的位置去拿。')}<small class="card-meta">${m.batch ? `${esc(m.batch.no)} · ` : ''}包好 ${done}／${of} 筆</small></h3>
          <div class="header-actions">${shopTabs(m)}</div>
        </div>
        <div class="progress" role="progressbar" aria-valuenow="${pct}" aria-valuemin="0" aria-valuemax="100" aria-label="包貨進度"><span class="progress-bar" data-pct="${pct}"></span></div>
        ${key ? `<div class="filter-chips"><span class="filter-chip active">只看有「${esc(keyItem ? keyItem.name || keyItem.product : '這個商品')}」的 <a class="chip-x" href="#pack" aria-label="看全部">${icon('x')}</a></span></div>` : ''}
        ${todo.length > 1 ? `<form class="pack-find" id="pack-find" role="search">
          <input class="search-input" id="pack-q" type="search" inputmode="search" enterkeyhint="go" placeholder="出貨單上的訂單編號（打末幾碼）" value="${esc(pk.q)}" autocomplete="off">
          <button type="submit" class="btn btn-outline">找</button>
        </form>` : ''}
      </section>
      ${cur ? currentCard(cur, m, shops) : `<section class="card pack-cur">${emptyPack(m, packed.length, key)}</section>`}
      ${todo.length > 1 || packed.length ? `<section class="card pack-queue">${queueHTML(todo, packed, cur, inBatch, m, shops)}</section>` : ''}
    </div>`}`;
  for (const el of page.querySelectorAll('.progress-bar')) el.style.width = `${el.dataset.pct}%`; // CSP：寬度用 JS 設
  const form = $('#pack-find');
  if (form) {
    const input = $('#pack-q');
    const rows = page.querySelectorAll('.pack-row[data-order]');
    const filterRows = () => {
      pk.q = input.value;
      for (const r of rows) r.hidden = !found(r.dataset, pk.q);
    };
    input.oninput = filterRows;
    filterRows();
    form.onsubmit = (e) => {
      e.preventDefault();
      const hit = todo.find((o) => found({ order: o.order_no, buyer: o.buyer }, input.value));
      if (!hit) { input.select(); return; }
      pk.q = '';
      goto(hit.order_no);
    };
  }
  bindShopTab();
}

/** 找訂單：訂單編號（末幾碼也行）、買家（清單那列的 data-order、data-buyer） */
const found = (d, q) => matches(q, d.order, d.buyer);

/** 都包好了：這批包完就可以結束這批（揀貨紀錄）；沒有批次就是全部包好了。只看某個商品的（key）：那幾筆包好了，回去看全部 */
function emptyPack(m, packedN, key) {
  if (!m.lines.length && !packedN) return `<div class="empty-state">${noPending(m)}</div>`;
  if (key) return `<div class="empty-state">有這個商品的都包好了 🎉</div><a class="btn btn-primary batch-cta" href="#pack">${icon('box')}看全部還沒包的</a>`;
  return `<div class="empty-state">${m.batch ? `這批都包好了 🎉` : '都包好了 🎉'}</div>
    ${m.batch ? `<button type="button" class="btn btn-primary batch-cta" data-action="end-batch">${icon('tick')}結束這批<small>${esc(m.batch.no)}</small></button>` : ''}`;
}

/** 正在包的這一筆：注意事項在最上面，商品一個一顆大按鈕（照片、去哪裡拿、數量），下面跳過／包好了 */
function currentCard(o, m, shops) {
  const notPicked = !o.picked;
  const left = o.items.length - pk.checked.size;
  const item = (i, n) => {
    const loc = infoOf(i, m.products)?.location ?? '';
    const go = notPicked && !i.picked;
    const where = loc ? `<span class="pack-loc ${go ? 'go' : ''}">${go ? `去 ${esc(loc)} 拿` : esc(loc)}</span>` : '';
    return `<button type="button" class="pack-item ${pk.checked.has(n) ? 'done' : ''}" data-action="pack-tick" data-i="${n}" aria-pressed="${pk.checked.has(n)}">
      <span class="pick-check">${icon('tick')}</span>${thumb(i.image, '沒有照片')}
      <span class="pack-main">${itemLabel(i, o, false)}${where}</span><b class="pack-qty ${i.qty > 1 ? 'many' : ''}">×${i.qty}</b></button>`;
  };
  return `<section class="card pack-cur" id="pack-cur">
    ${orderTop(o, shops, 'pack-head')}
    ${orderTags(o)}${notPicked ? '<p class="pack-unpicked"><span class="tag tag-warn">還沒揀</span> 照每個商品寫的位置去拿，拿了放進箱子就打勾</p>' : ''}
    ${metaLine(o)}
    ${orderNotes(o)}
    ${countLine(o)}
    <div class="pack-items">${o.items.map(item).join('')}</div>
    ${notPicked ? '' : '<p class="form-hint">放進箱子就點一下打勾，全部勾完才能按「包好了」。</p>'}
    <div class="pack-dock">
      <button type="button" class="btn btn-outline" data-action="pack-skip">跳過</button>
      <button type="button" class="btn btn-primary" data-action="pack-done" id="pack-done" ${left ? 'disabled' : ''}>${doneLabel(left)}</button>
    </div>
  </section>`;
}

/** 下面的清單：還沒包的（有批次時分「這批」「不在這批」）點一下跳過去；包好的收起來，可以取消 */
function queueHTML(todo, packed, cur, inBatch, m, shops) {
  const row = (o) => `<button type="button" class="pack-row ${o === cur ? 'cur' : ''}" data-action="pack-goto" data-order="${esc(o.order_no)}" data-buyer="${esc(o.buyer ?? '')}">
      <span class="pack-row-no">${esc(o.order_no)}</span>${shops && o.shop ? shopTag(o.shop, null, shops) : ''}
      <span class="pack-row-what">${esc(itemsBrief(o))}</span>
      ${o.picked ? '' : '<span class="tag tag-warn">還沒揀</span>'}${o.note || o.seller_note ? '<span class="tag tag-warn">備註</span>' : ''}${URGENCY_TAG[o.urgency] ?? ''}${pk.skipped.has(o.order_no) ? '<span class="tag tag-plain">跳過</span>' : ''}
    </button>`;
  const group = (title, list) => (list.length ? `<h4 class="stat-h">${title} <small>${list.length} 筆</small></h4><div class="pack-rows">${list.map(row).join('')}</div>` : '');
  const groups = m.batch
    ? group('這批還沒包', todo.filter(inBatch)) + group('不在這批', todo.filter((o) => !inBatch(o)))
    : group('還沒包', todo);
  const packedHTML = packed.length ? `<details class="pick-done"><summary>${icon('tick')}已包好 ${packed.length} 筆</summary>
    ${packed.map((o) => `<div class="pack-row done"><span class="pack-row-no">${esc(o.order_no)}</span><span class="pack-row-what">${esc(itemsBrief(o))}</span>
      <button type="button" class="btn btn-ghost btn-sm" data-action="toggle-pack" data-order="${esc(o.order_no)}">取消包好</button></div>`).join('')}</details>` : '';
  return groups + packedHTML;
}

/** 換到某一筆：畫完捲到那一筆的上面（手機上清單在下面，點了要看得到） */
function goto(orderNo) {
  if (orderNo !== pk.orderNo) pk.checked = new Set(); // 換一筆：勾選重來（不然上一筆的勾會算到這筆）
  pk.orderNo = orderNo;
  scrollAfterRender(() => $('#pack-cur')?.scrollIntoView({ block: 'start', behavior: 'instant' }));
  render();
}

/** 打勾：只改這一顆和「包好了」鈕，不重畫整頁（不用每點一下就重算全部訂單） */
function tick(el) {
  const n = Number(el.dataset.i);
  const on = !pk.checked.delete(n);
  if (on) pk.checked.add(n);
  el.classList.toggle('done', on);
  el.setAttribute('aria-pressed', String(on));
  const btn = $('#pack-done');
  const left = page.querySelectorAll('.pack-item').length - pk.checked.size;
  btn.disabled = left > 0;
  btn.innerHTML = doneLabel(left);
}
const doneLabel = (left) => (left ? `還有 ${left} 項沒勾` : `${icon('tick')}包好了，下一筆`);

export const ACTIONS = {
  'pack-tick': (el) => tick(el),
  'pack-skip': () => { pk.skipped.add(pk.orderNo); goto(''); },
  'pack-done': () => {
    if (!pk.orderNo) return;
    packOne(pk.orderNo);
    goto('');
  },
  'pack-goto': (el) => goto(el.dataset.order),
};
