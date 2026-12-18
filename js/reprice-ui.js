// 調價申請的畫面（#reprice）：申請的人選商品、填要改成多少、寫說明送出；執行的人複製指令給 AI agent 去蝦皮改，
// 回來逐項勾「有調了」、按「完成」，有勾的自動改商品價格。寫入走 js/reprice.js，規則在 js/reprice-rules.js。

import * as db from './db.js';
import * as reprice from './reprice.js';
import { agentPrompt, progress } from './reprice-rules.js';
import { $, modal, esc, fmt, icon, info, toast, openModal, closeModal, modalHeader, copyText, formModal } from './ui.js';
import { PRICE_FIELDS, SELL_FIELDS, productLabel, familyLabel, familyKey, families, priceRange, searcher } from './inventory.js';
import { render, alertRow, labels } from './view.js';
import { shortAt } from './time.js';
import { isSpecial } from './shopee-file.js';

const money = (n) => (n ? `$${fmt(n, 2)}` : '—');
const who = (email) => esc(String(email || '').split('@')[0] || '（沒登入）');
const STATUS = { open: ['還沒處理', 'tag-warn'], done: ['完成', 'tag-plain'], cancelled: ['取消了', 'tag-plain'] };
/** 現在的價格「$349」；好幾個規格價格不一樣的寫「$88–$95」（沒填價格的不算） */
function nowPrice(products, f) {
  const r = priceRange(products, f);
  if (!r) return '—';
  return r.lo === r.hi ? money(r.lo) : `${money(r.lo)}–${money(r.hi)}`;
}
/** 「拍賣 $349 · 商城 $359」 */
const nowPrices = (products) => SELL_FIELDS.map((f) => `${PRICE_FIELDS[f].short} ${nowPrice(products, f)}`).join(' · ');

/** 商品頁要的：標題列的「調價申請」按鈕（還沒處理的張數）＋上面的提醒（有還沒處理的才有） */
export function listParts() {
  const n = reprice.openCount();
  return {
    button: `<a class="btn btn-outline btn-sm" href="#reprice">${icon('tag')}${labels('調價申請', '調價')}${n ? ` <b>${n}</b>` : ''}</a>`,
    alert: n ? alertRow({ title: `有 ${n} 張調價申請還沒處理`, sub: '到蝦皮改好後逐項打勾、按「完成」，我們的價格會跟著改', narrowSub: false, link: '<a href="#reprice">處理 ›</a>' }) : '',
  };
}

/** showWhy：這項的原因跟上一項不一樣才寫（同一組的每一項原因都一樣，寫一次就好） */
function itemLine(it, open, showWhy) {
  const p = db.get('catalog', it.product_id);
  const name = p ? esc(productLabel(p)) : '<span class="text-muted">（商品已經刪掉了）</span>';
  const price = `<span class="reprice-price">${money(it.old)} → <b>${money(it.target)}</b>${it.old === it.target ? ' <span class="tag tag-plain">跟現在一樣</span>' : ''}</span>`;
  const shop = `<span class="tag tag-plain">${PRICE_FIELDS[it.field]?.short ?? esc(it.field)}</span>`;
  const why = showWhy && it.reason ? `<span class="reprice-why">${esc(it.reason)}</span>` : '';
  if (open) {
    return `<li><label class="inline-check"><input type="checkbox" data-rp-item="${it.id}" ${it.result === 'done' ? 'checked' : ''}>
      <span class="reprice-name">${shop} ${name}</span>${price}</label>${why}</li>`;
  }
  // 有調：前面一個綠色 ✓；沒調：灰色標籤。放最前面，一項一行
  const mark = it.result === 'done' ? `<span class="reprice-ok" title="有調" aria-label="有調">${icon('tick')}</span>` : '<span class="tag tag-plain">沒調</span>';
  return `<li><span class="reprice-name">${mark} ${shop} ${name}</span>${price}${why}</li>`;
}

const doneLabel = ({ done, total }) => `${icon('tick')}${labels(`完成（勾了 ${done}／${total}）`, `完成 ${done}／${total}`)}`;

function requestHTML(r, items) {
  const open = r.status === 'open';
  const [label, cls] = STATUS[r.status] ?? [r.status, 'tag-plain'];
  const when = (at) => esc(shortAt(String(at).slice(0, 16)));
  const done = r.done_at ? `<span>${r.status === 'cancelled' ? '取消' : '完成'}：${who(r.done_by)} ${when(r.done_at)}</span>` : '';
  return `<article class="reprice-req ${open ? 'open' : ''}" data-rp="${r.id}">
    <div class="reprice-head"><b>調價 ${esc(r.no)}</b><span class="tag ${cls}">${label}</span>
      <span class="reprice-when"><span>申請：${who(r.by)} ${when(r.at)}</span>${done}</span></div>
    ${r.note ? `<p class="reprice-note">${esc(r.note).replace(/\n/g, '<br>')}</p>` : ''}
    ${open ? '<p class="form-hint reprice-tip">蝦皮上改好的打勾，都處理完按「完成」。</p>' : ''}
    <ul class="reprice-items">${items.map((it, n) => itemLine(it, open, it.reason !== items[n - 1]?.reason)).join('')}</ul>
    ${open ? `<div class="reprice-actions">
      <button type="button" class="btn btn-ghost btn-sm reprice-cancel" data-action="rp-cancel" data-id="${r.id}">取消申請</button>
      <button type="button" class="btn btn-outline btn-sm" data-action="rp-copy" data-id="${r.id}">${icon('copy')}${labels('複製給 AI agent', '複製指令')}</button>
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
        <h3>${icon('tag')}調價申請${info('要改蝦皮上的價格時在這裡申請：選商品（同一個商品的所有款可以一次加、填一次價格）、填要改成多少、寫為什麼。\n處理的人按「複製給 AI agent」叫 AI agent 去蝦皮改，改好的逐項打勾、按「完成」，我們的商品價格會跟著改（價格紀錄寫「調價申請 單號：原因」）。\n誰申請、誰完成都會記下來。')}<small class="card-meta">${open.length} 張還沒處理</small></h3>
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

/** 一組的名稱：一個規格就是商品名稱；好幾個規格寫一次品牌名稱，規格一個一個列（可以拿掉） */
function groupName(products, i) {
  if (products.length === 1) return `<b>${esc(productLabel(products[0]))}</b>`;
  return `<b>${esc(familyLabel(products[0]))}（${products.length} 款）</b>
    <span class="rp-specs">${products.map((p, j) => `<span class="filter-chip">${esc(p.spec || '（沒有規格）')}<button type="button" class="chip-x" data-rp-drop="${j}" data-i="${i}" aria-label="拿掉這款">${icon('x')}</button></span>`).join('')}</span>`;
}

/** 申請視窗：preset 先放進去的商品（商品詳細按「申請調價」） */
function newModal(preset = []) {
  const catalog = db.all('catalog');
  const byId = new Map(catalog.map((p) => [p.id, p])); // 都用開視窗時的這份：中途同步刪掉、改名的商品按下去也不會壞
  const byFamily = families(catalog); // 「全部 N 款」：開視窗時分好
  const rows = catalog.map((p) => ({ p, hay: [p.brand, p.name, p.spec, p.barcode, p.tags, p.note].join(' ').toLowerCase() })); // 搜尋字開視窗時算一次
  // 就是 reprice.create 要的樣子：一組一個或好幾個規格（所有款同一個價）；價格、原因打字時直接寫進來
  const picked = preset.map((product) => ({ products: [product], targets: {}, reason: '' }));
  const pickedIds = () => new Set(picked.flatMap((g) => g.products.map((p) => p.id)));
  /** 同一個商品還沒選的規格（包含 p 自己）。盒損、即期、出清這類特殊規格（isSpecial）是另外的價格，不算進「全部」：要改的另外加 */
  const freeVariants = (p, chosen = pickedIds()) => byFamily.get(familyKey(p)).filter((v) => !chosen.has(v.id) && (v === p || !isSpecial(v)));
  openModal(`<div class="modal modal-wide">
    ${modalHeader('新增調價申請')}
    <p class="form-hint modal-subtitle">選商品、填要改成多少（只填要改的賣場，空白的不改）。「所有款」按搜尋結果旁的「全部 N 款」，填一次價格就好（盒損、即期這類不算，要改的另外加）。送出後記下你的帳號和時間，處理的人在「調價申請」看得到。</p>
    <input class="search-input" id="rp-search" type="search" placeholder="搜尋商品名稱、品牌、條碼…" autocomplete="off">
    <div class="sheet-list rp-results" id="rp-results"></div>
    <div id="rp-picked"></div>
    <div class="form-group"><label for="rp-note">整張的說明（主旨、什麼時候要改好，可以不填）</label><textarea id="rp-note" rows="3"></textarea></div>
    <p class="form-error"></p>
    <div class="form-actions"><span class="spacer"></span>
      <button type="button" class="btn btn-outline" data-action="close-modal">取消</button>
      <button type="button" class="btn btn-primary" id="rp-submit">送出申請</button>
    </div></div>`);
  const drawPicked = () => {
    $('#rp-picked').innerHTML = picked.length ? `<ul class="rp-picked">${picked.map(({ products, targets, reason }, i) => `<li>
      <div class="rp-picked-row">
        <div class="rp-picked-name">${groupName(products, i)}</div>
        <button type="button" class="chip-x" data-rp-remove="${i}" aria-label="拿掉">${icon('x')}</button>
      </div>
      <div class="rp-prices"><span></span><span class="rp-col">現在</span><span></span><span class="rp-col">改成（空白不改）</span>${SELL_FIELDS.map((f) => `<label><span class="rp-shop">${PRICE_FIELDS[f].short}</span><span class="rp-now">${nowPrice(products, f)}</span><span class="rp-arrow" aria-hidden="true">→</span>
        <input type="number" step="any" min="0" inputmode="decimal" placeholder="改成多少" data-rp-target="${f}" data-i="${i}" value="${esc(targets[f] ?? '')}"></label>`).join('')}</div>
      <input class="rp-reason" type="text" data-rp-reason data-i="${i}" value="${esc(reason)}" placeholder="原因（可以不填，例如「對手漲到 $50」，會記進價格紀錄）">
    </li>`).join('')}</ul>` : '<p class="form-hint">還沒選商品：在上面搜尋。</p>';
  };
  const drawResults = () => {
    const q = $('#rp-search').value.trim();
    const chosen = pickedIds();
    const hit = searcher(q);
    const hits = q ? rows.filter((r) => !chosen.has(r.p.id) && hit(r)).slice(0, 8) : [];
    $('#rp-results').innerHTML = hits.map(({ p }) => {
      const more = freeVariants(p, chosen).length;
      return `<div class="rp-hit"><button type="button" class="sheet-choice" data-rp-add="${p.id}"><b>${esc(productLabel(p))}</b><span class="text-muted">${nowPrices([p])}</span></button>${
        more > 1 ? `<button type="button" class="btn btn-outline btn-sm" data-rp-add-all="${p.id}">全部 ${more} 款</button>` : ''}</div>`;
    }).join('') || (q ? '<p class="form-hint">找不到。換個字試試。</p>' : '');
  };
  const addGroup = (products) => {
    picked.push({ products, targets: {}, reason: '' });
    $('#rp-search').value = '';
    drawResults();
    drawPicked();
    modal.querySelector(`[data-rp-target][data-i="${picked.length - 1}"]`)?.focus(); // 接著填價格
  };
  drawPicked();
  $('#rp-search').oninput = drawResults;
  $('#rp-picked').oninput = (e) => {
    const el = e.target.closest('[data-rp-target], [data-rp-reason]');
    if (!el) return;
    const g = picked[el.dataset.i];
    if ('rpReason' in el.dataset) g.reason = el.value; else g.targets[el.dataset.rpTarget] = el.value;
  };
  modal.querySelector('.modal').onclick = (e) => {
    const el = e.target.closest('[data-rp-add], [data-rp-add-all], [data-rp-remove], [data-rp-drop]');
    const d = el?.dataset ?? {};
    if (d.rpAdd) addGroup([byId.get(Number(d.rpAdd))]);
    else if (d.rpAddAll) addGroup(freeVariants(byId.get(Number(d.rpAddAll))));
    else if (d.rpRemove) {
      picked.splice(Number(d.rpRemove), 1);
      drawPicked();
    } else if (d.rpDrop) { // 所有款裡拿掉一款（例如「補充瓶不變」）；只剩一款就變成單一商品
      picked[d.i].products.splice(Number(d.rpDrop), 1);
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
    extra: `<p>勾了「有調了」的 <b>${pg.done}</b> 項：我們的商品價格會改成申請的價格（價格紀錄寫「調價申請 ${esc(r.no)}」，有寫原因的接在後面）。</p>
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
