// 調價申請的畫面（#reprice）：申請的人選商品、填要改成多少、寫說明送出；執行的人複製指令給 AI agent 去蝦皮改，
// 回來逐項勾「有調了」、按「完成」，有勾的自動改商品價格。寫入走 js/reprice.js，規則在 js/reprice-rules.js。

import * as db from './db.js';
import * as reprice from './reprice.js';
import { agentPrompt, progress } from './reprice-rules.js';
import { $, modal, esc, fmt, icon, info, toast, openModal, closeModal, modalHeader, copyText, formModal } from './ui.js';
import { PRICE_FIELDS, SELL_FIELDS, productLabel, searcher } from './inventory.js';
import { render, alertRow } from './view.js';

const money = (n) => (n ? `$${fmt(n, 2)}` : '—');
const who = (email) => esc(String(email || '').split('@')[0] || '（沒登入）');
const STATUS = { open: ['還沒處理', 'tag-warn'], done: ['完成', 'tag-plain'], cancelled: ['取消了', 'tag-plain'] };
/** 「拍賣 $349 · 商城 $359」：商品現在的賣價 */
const nowPrices = (p) => SELL_FIELDS.map((f) => `${PRICE_FIELDS[f].short} ${money(p[f])}`).join(' · ');

/** 商品頁要的：標題列的「調價申請」按鈕（還沒處理的張數）＋上面的提醒（有還沒處理的才有） */
export function listParts() {
  const n = reprice.openCount();
  return {
    button: `<a class="btn btn-outline btn-sm" href="#reprice">${icon('tag')}調價申請${n ? ` <b>${n}</b>` : ''}</a>`,
    alert: n ? alertRow({ title: `有 ${n} 張調價申請還沒處理`, sub: '到蝦皮改好後逐項打勾、按「完成」，我們的價格會跟著改', link: '<a href="#reprice">處理 ›</a>' }) : '',
  };
}

function itemLine(it, open) {
  const p = db.get('catalog', it.product_id);
  const name = p ? esc(productLabel(p)) : '<span class="text-muted">（商品已經刪掉了）</span>';
  const price = `<span class="reprice-price">${money(it.old)} → <b>${money(it.target)}</b>${it.old === it.target ? ' <span class="tag tag-plain">跟現在一樣</span>' : ''}</span>`;
  const shop = `<span class="tag tag-plain">${PRICE_FIELDS[it.field]?.short ?? esc(it.field)}</span>`;
  if (open) {
    return `<li><label class="inline-check"><input type="checkbox" data-rp-item="${it.id}" ${it.result === 'done' ? 'checked' : ''}>
      <span class="reprice-name">${shop} ${name}</span>${price}</label></li>`;
  }
  const mark = it.result === 'done' ? `<span class="reprice-ok">${icon('tick')}有調</span>` : '<span class="text-muted">沒調</span>';
  return `<li><span class="reprice-name">${shop} ${name}</span>${price}${mark}</li>`;
}

const doneLabel = ({ done, total }) => `${icon('tick')}完成（勾了 ${done}／${total}）`;

function requestHTML(r, items) {
  const open = r.status === 'open';
  const [label, cls] = STATUS[r.status] ?? [r.status, 'tag-plain'];
  const done = r.done_at ? ` · ${r.status === 'cancelled' ? '取消' : '完成'}：${who(r.done_by)} ${esc(r.done_at.slice(5, 16))}` : '';
  return `<article class="reprice-req ${open ? 'open' : ''}" data-rp="${r.id}">
    <div class="reprice-head"><b>調價 ${esc(r.no)}</b><span class="tag ${cls}">${label}</span>
      <span class="text-muted">申請：${who(r.by)} ${esc(r.at.slice(5, 16))}${done}</span></div>
    ${r.note ? `<p class="reprice-note">${esc(r.note).replace(/\n/g, '<br>')}</p>` : ''}
    ${open ? '<p class="form-hint reprice-tip">蝦皮上改好的打勾，都處理完按「完成」。</p>' : ''}
    <ul class="reprice-items">${items.map((it) => itemLine(it, open)).join('')}</ul>
    ${open ? `<div class="reprice-actions">
      <button type="button" class="btn btn-outline btn-sm" data-action="rp-copy" data-id="${r.id}">${icon('copy')}複製給 AI agent</button>
      <button type="button" class="btn btn-outline btn-sm" data-action="rp-cancel" data-id="${r.id}">取消申請</button>
      <button type="button" class="btn btn-primary btn-sm" data-action="rp-done" data-id="${r.id}">${doneLabel(progress(items))}</button>
    </div>` : ''}
  </article>`;
}

export function renderReprice(page) {
  const all = reprice.requests();
  const items = reprice.itemsByRequest();
  const open = all.filter((r) => r.status === 'open');
  const past = all.filter((r) => r.status !== 'open').slice(0, 30);
  const html = (r) => requestHTML(r, items.get(r.id) ?? []);
  page.innerHTML = `
    <p class="back-link"><a href="#products">${icon('chevron-left')}商品</a></p>
    <section class="card">
      <div class="card-header">
        <h3>${icon('tag')}調價申請${info('要改蝦皮上的價格時在這裡申請：選商品、填要改成多少、寫為什麼。\n處理的人按「複製給 AI agent」叫 AI agent 去蝦皮改，改好的逐項打勾、按「完成」，我們的商品價格會跟著改（價格紀錄寫「調價申請 單號」）。\n誰申請、誰完成都會記下來。')}<small class="card-meta">${open.length} 張還沒處理</small></h3>
        <div class="header-actions"><button type="button" class="btn btn-primary btn-sm" data-action="rp-new">${icon('plus')}新增申請</button></div>
      </div>
      ${open.length ? `<div class="reprice-list">${open.map(html).join('')}</div>`
        : '<div class="empty-state">沒有要處理的調價申請。要改蝦皮上的價格，按「新增申請」。</div>'}
    </section>
    ${past.length ? `<section class="card">
      <div class="card-header"><h3>${icon('list')}處理過的<small class="card-meta">最近 ${past.length} 張</small></h3></div>
      <div class="reprice-list">${past.map(html).join('')}</div>
    </section>` : ''}`;
  page.querySelector('.card').onchange = (e) => { // 打勾馬上記（別台裝置、晚點回來都看得到勾到哪），只更新那張的「勾了幾項」
    const box = e.target.closest('[data-rp-item]');
    if (!box) return;
    try { reprice.setResult(Number(box.dataset.rpItem), box.checked); } catch (err) { toast(err.message, 'error'); render(); return; }
    const card = box.closest('.reprice-req');
    const boxes = [...card.querySelectorAll('[data-rp-item]')];
    card.querySelector('[data-action=rp-done]').innerHTML = doneLabel({ done: boxes.filter((b) => b.checked).length, total: boxes.length });
  };
}

// ---------------------------------------------------------------- 新增申請

/** 申請視窗：preset 先放進去的商品（商品詳細按「申請調價」） */
function newModal(preset = []) {
  const rows = db.all('catalog').map((p) => ({ p, hay: [p.brand, p.name, p.spec, p.barcode, p.tags, p.note].join(' ').toLowerCase() })); // 搜尋字開視窗時算一次
  const picked = preset.map((product) => ({ product, targets: {} })); // 就是 reprice.create 要的樣子；價格打字時直接寫進來
  openModal(`<div class="modal modal-wide">
    ${modalHeader('新增調價申請')}
    <p class="form-hint modal-subtitle">選商品、填要改成多少（只填要改的賣場，空白的不改）。送出後記下你的帳號和時間，處理的人在「調價申請」看得到。</p>
    <input class="search-input" id="rp-search" type="search" placeholder="搜尋商品名稱、品牌、條碼…" autocomplete="off">
    <div class="sheet-list rp-results" id="rp-results"></div>
    <div id="rp-picked"></div>
    <div class="form-group"><label for="rp-note">說明（為什麼改、什麼時候要改好，可以不填）</label><textarea id="rp-note" rows="3"></textarea></div>
    <p class="form-error"></p>
    <div class="form-actions"><span class="spacer"></span>
      <button type="button" class="btn btn-outline" data-action="close-modal">取消</button>
      <button type="button" class="btn btn-primary" id="rp-submit">送出申請</button>
    </div></div>`);
  const drawPicked = () => {
    $('#rp-picked').innerHTML = picked.length ? `<ul class="rp-picked">${picked.map(({ product: p, targets }, i) => `<li>
      <div class="rp-picked-name"><b>${esc(productLabel(p))}</b><span class="text-muted">現在 ${nowPrices(p)}</span></div>
      <div class="rp-picked-inputs">${SELL_FIELDS.map((f) => `<label>${PRICE_FIELDS[f].short}改成<input type="number" step="any" min="0" inputmode="decimal" data-rp-target="${f}" data-i="${i}" value="${esc(targets[f] ?? '')}"></label>`).join('')}
        <button type="button" class="chip-x" data-rp-remove="${i}" aria-label="拿掉">${icon('x')}</button></div>
    </li>`).join('')}</ul>` : '<p class="form-hint">還沒選商品：在上面搜尋。</p>';
  };
  const drawResults = () => {
    const q = $('#rp-search').value.trim();
    const chosen = new Set(picked.map((x) => x.product.id));
    const hit = searcher(q);
    const hits = q ? rows.filter((r) => !chosen.has(r.p.id) && hit(r)).slice(0, 8) : [];
    $('#rp-results').innerHTML = hits.map(({ p }) => `<button type="button" class="sheet-choice" data-rp-add="${p.id}"><b>${esc(productLabel(p))}</b><span class="text-muted">${nowPrices(p)}</span></button>`).join('')
      || (q ? '<p class="form-hint">找不到。換個字試試。</p>' : '');
  };
  drawPicked();
  $('#rp-search').oninput = drawResults;
  $('#rp-picked').oninput = (e) => { const el = e.target.closest('[data-rp-target]'); if (el) picked[el.dataset.i].targets[el.dataset.rpTarget] = el.value; };
  modal.querySelector('.modal').onclick = (e) => {
    const add = e.target.closest('[data-rp-add]');
    const rm = e.target.closest('[data-rp-remove]');
    if (add) {
      picked.push({ product: rows.find((r) => r.p.id === Number(add.dataset.rpAdd)).p, targets: {} });
      $('#rp-search').value = '';
      drawResults();
      drawPicked();
      modal.querySelector(`[data-rp-target][data-i="${picked.length - 1}"]`)?.focus(); // 接著填價格
    } else if (rm) {
      picked.splice(Number(rm.dataset.rpRemove), 1);
      drawPicked();
    }
  };
  $('#rp-submit').onclick = () => {
    try {
      const req = reprice.create(picked, $('#rp-note').value);
      closeModal();
      toast(`送出調價申請 ${req.no}`, 'success');
      if (location.hash === '#reprice') render(); else location.hash = '#reprice';
    } catch (err) {
      $('.form-error', modal).textContent = err.message;
    }
  };
}

// ---------------------------------------------------------------- 完成

function doneModal(id) {
  const r = db.get('price_requests', id);
  const pg = progress(reprice.itemsOf(id));
  formModal({
    title: `完成調價 ${r.no}？`,
    fields: [],
    extra: `<p>勾了「有調了」的 <b>${pg.done}</b> 項：我們的商品價格會改成申請的價格（價格紀錄寫「調價申請 ${esc(r.no)}」）。</p>
      ${pg.total - pg.done ? `<p>沒勾的 <b>${pg.total - pg.done}</b> 項記成「沒調」，價格不動。要再調的話重新申請。</p>` : ''}`,
    submitLabel: '完成',
    onSave() {
      const n = reprice.complete(id);
      toast(`調價 ${r.no} 完成：改了 ${n.applied} 項價格${n.skipped ? `，${n.skipped} 項沒調` : ''}${n.gone ? `，${n.gone} 項的商品已經刪掉了` : ''}`, 'success');
    },
    afterSave: render,
  });
}

export const ACTIONS = {
  'rp-new': (el) => newModal(el.dataset.id ? [db.get('catalog', Number(el.dataset.id))].filter(Boolean) : []),
  'rp-copy': (el) => {
    const id = Number(el.dataset.id);
    const items = reprice.itemsOf(id);
    const products = new Map(items.map((it) => [it.product_id, db.get('catalog', it.product_id)]).filter(([, p]) => p));
    copyText(agentPrompt(db.get('price_requests', id), items, products), '已複製，貼給 AI agent');
  },
  'rp-done': (el) => doneModal(Number(el.dataset.id)),
  'rp-cancel': (el) => {
    const id = Number(el.dataset.id);
    const r = db.get('price_requests', id);
    try { reprice.cancel(id); } catch (err) { toast(err.message, 'error'); render(); return; }
    render();
    toast(`已取消調價 ${r.no}`, 'info', { action: { label: '復原', run: () => { reprice.reopen(id); render(); } } });
  },
};
