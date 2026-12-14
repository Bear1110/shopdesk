// 商品頁（#products）和商品詳細（#product=<id>）的畫面。規則在 js/inventory.js（有測試），改庫存一律走 js/stock.js。
// app.js 呼叫 setup({ render, model }) 把重畫、目前的待出貨清單交給這裡，ACTIONS 併進 app.js 的事件表。

import * as db from './db.js';
import * as stock from './stock.js';
import { $, modal, esc, fmt, toast, icon, info, rowBtn, formModal, confirmTyped, openModal, closeModal, modalHeader } from './ui.js';
import { LIST_DEFAULTS, parseList, tagsOf, shopeeOf, productLabel, expiryStatus, stockByProduct, stockOf, filterGroups, matchesFilters, SORTS, daysLeft, LOW_DAYS, optionIds, withOptionIds, stockValue } from './inventory.js';
import * as photos from './photos.js';
import { pickList, keyLabel } from './orders.js';
import { planFromAI, planSummary, sameKey, IMPORT_PROMPT } from './stock-import.js';
import { AI_SITES, openAI, FORMAT } from './aiimport.js';

let app = { render: () => {}, model: () => ({ lines: [], today: db.today() }) };
export function setup(ctx) { app = ctx; }

const PAGE_SIZE = 100;
const state = { filters: null, q: '', sort: 'name', more: {}, limit: PAGE_SIZE }; // filters：第一次畫的時候預設只看第一個商品狀態（在賣）

// ---------------------------------------------------------------- 可以自己加的清單（settings list.<名稱>）

export function listOf(name) {
  const saved = parseList(db.getSetting(`list.${name}`));
  const base = saved.length ? saved : LIST_DEFAULTS[name] ?? [];
  if (name !== 'location') return base;
  return [...new Set([...base, ...db.all('lots').map((l) => l.location).filter(Boolean)])].sort((a, b) => a.localeCompare(b, 'zh-Hant'));
}
const opts = (list) => list.map((v) => [v, v]);

const LIST_LABELS = { status: '商品狀態', condition: '批的狀況', reason: '異動原因', location: '常用地點' };
const LIST_HINTS = {
  status: '第一個是新商品的預設。',
  condition: '第一個是新進貨的預設。不是第一個的會在商品上標出來。',
  reason: '調整數量時選的原因。',
  location: '進貨、移地點時跳出來選。用過的地點會自動加進來，不用先填。',
};

/** 設定頁的「自訂清單」卡 */
export function listsCard() {
  return `<section class="card">
    <div class="card-header"><h3>${icon('list')}自訂清單${info('商品狀態、批的狀況、異動原因、地點都可以自己加。改名或刪掉不會動到已經記下的資料。')}</h3></div>
    <p class="form-hint card-hint">商品和庫存用到的選項。以後有新的狀況（例如「預購」「寄賣」）加在這裡就好。</p>
    ${Object.entries(LIST_LABELS).map(([k, label]) => `<div class="settings-row">
      <div><b>${label}</b><p class="form-hint">${esc(listOf(k).join('、') || '（還沒有）')}</p></div>
      <button type="button" class="btn btn-outline btn-sm" data-action="edit-list" data-list="${k}">調整</button>
    </div>`).join('')}
  </section>`;
}

function editList(name) {
  const saved = parseList(db.getSetting(`list.${name}`));
  formModal({
    title: LIST_LABELS[name],
    subtitle: `一行一個。${LIST_HINTS[name]}`,
    values: { items: (saved.length ? saved : LIST_DEFAULTS[name]).join('\n') },
    fields: [{ name: 'items', label: '選項', type: 'textarea', rows: 8, wide: true }],
    onSave(v) { db.setSetting(`list.${name}`, parseList(v.items).join('\n')); },
    afterSave: app.render,
  });
}

// ---------------------------------------------------------------- 資料

function data() {
  const m = app.model();
  const products = db.all('catalog');
  const stockMap = stockByProduct(db.all('lots'), m.today);
  return { m, products, stockMap, today: m.today };
}

/** 待出貨清單上、還沒對到任何商品的蝦皮商品 */
function unmapped(m, products) {
  const linked = new Set(products.flatMap(shopeeOf));
  return pickList(m.lines).filter((p) => !linked.has(p.key));
}

const money = (n) => (n ? `$${fmt(n, 0)}` : '');

// ---------------------------------------------------------------- 商品列表（#products）

function filterChips(groups) {
  return `<div class="pf-groups">${groups.map((g) => {
    const limit = 8;
    const opened = state.more[g.key];
    const shown = opened ? g.options : g.options.slice(0, limit);
    return `<div class="pf-group"><span class="pf-label">${g.label}</span><div class="filter-chips">${shown.map((o) => {
      const on = state.filters[g.key] === o.value;
      return `<button type="button" class="filter-chip ${on ? 'active' : ''}" data-action="pf" data-group="${g.key}" data-value="${esc(o.value)}" aria-pressed="${on}">${esc(o.label)} ${o.count}</button>`;
    }).join('')}${g.options.length > limit ? `<button type="button" class="filter-chip pf-more" data-action="pf-more" data-group="${g.key}">${opened ? '收起' : `更多 ${g.options.length - limit}`}</button>` : ''}</div></div>`;
  }).join('')}</div>`;
}

function productRow(p, s, today, photo) {
  const exp = s.expiryStatus === 'expired' ? '<span class="tag tag-bad">有過期的</span>' : s.expiryStatus === 'soon' ? `<span class="tag tag-warn">${esc(s.expiry.slice(0, 7))} 到期</span>` : '';
  const next = state.sort === 'expiry' && s.nextExpiry && s.expiryStatus !== 'soon' ? `<span class="tag tag-plain">${esc(s.nextExpiry.slice(0, 7))} 到期</span>` : ''; // 先到期排序：每個都看得到下一個到期日
  const bad = [...s.conditions].filter((c) => c !== listOf('condition')[0]);
  const locs = [...new Map(s.lots.map((l) => [l.location || '（沒寫地點）', 0])).keys()]
    .map((loc) => `${esc(loc)} ${fmt(s.lots.filter((l) => (l.location || '（沒寫地點）') === loc).reduce((n, l) => n + l.qty, 0), 0)}`);
  const img = photo || p.image;
  return `<a class="product-row ${img ? 'has-photo' : ''}" href="#product=${p.id}">
    ${img ? `<img class="thumb product-thumb" src="${esc(img)}" alt="" loading="lazy" referrerpolicy="no-referrer">` : ''}
    <span class="product-main">
      <span class="text-muted">${esc(p.brand)}</span>
      <b>${esc(p.name)}</b>${p.spec ? `<span class="text-muted">${esc(p.spec)}</span>` : ''}
      <span class="product-tags">${p.status && p.status !== listOf('status')[0] ? `<span class="tag">${esc(p.status)}</span>` : ''}${exp}${next}${bad.map((c) => `<span class="tag tag-warn">${esc(c)}</span>`).join('')}${tagsOf(p).map((t) => `<span class="tag tag-plain">${esc(t)}</span>`).join('')}</span>
    </span>
    <span class="product-locs text-muted">${locs.join(' · ') || '沒有庫存'}</span>
    <span class="product-qty"><b>${fmt(s.qty, 0)}</b><small>${money(p.price_auction) || '&nbsp;'}</small></span>
  </a>`;
}

export function renderProducts(page) {
  state.filters ??= { status: listOf('status')[0] ?? '' };
  const { m, products, stockMap, today } = data();
  const rows = products.map((p) => ({ p, s: stockOf(stockMap, p.id) }))
    .filter(({ p, s }) => matchesFilters(p, s, state.filters, today, state.q))
    .sort(SORTS[state.sort].cmp);
  const totalQty = rows.reduce((n, r) => n + r.s.qty, 0);
  const worth = rows.reduce((t, r) => { const v = stockValue(r.p, r.s); return { value: t.value + v.value, estimated: t.estimated + v.estimated }; }, { value: 0, estimated: 0 });
  const groups = filterGroups(products, stockMap, state.filters, today, state.q);
  const missing = unmapped(m, products);
  page.innerHTML = `
    <section class="card">
      <div class="card-header">
        <h3>${icon('tag')}商品<small class="card-meta">${rows.length} 種 · ${fmt(totalQty, 0)} 件${worth.value ? ` · 壓了 ${money(worth.value)}${worth.estimated ? '（部分用售價估）' : ''}` : ''}</small></h3>
        <div class="header-actions">
          <select id="pf-sort" data-segmented aria-label="排序">${Object.entries(SORTS).map(([k, v]) => `<option value="${k}" ${state.sort === k ? 'selected' : ''}>${v.label}</option>`).join('')}</select>
          <button type="button" class="btn btn-outline btn-sm" data-action="import-products">${icon('sparkles')}匯入</button>
          <button type="button" class="btn btn-primary btn-sm" data-action="new-product">${icon('plus')}新增商品</button>
        </div>
      </div>
      <p class="form-hint card-hint">庫存一批一批記（地點、數量、到期日、狀況）。點商品看每一批、進貨、調整數量；每次改數量都會記原因。</p>
      ${products.length ? filterChips(groups) : ''}
      <input class="search-input" id="pf-search" type="search" placeholder="搜尋品牌、名稱、規格、條碼、地點…" value="${esc(state.q)}">
      <div class="product-list" id="pf-list">${listHTML(rows, products.length, today)}</div>
    </section>
    ${missing.length ? `<section class="card">
      <div class="card-header"><h3>${icon('inbox')}蝦皮上有、還沒建立的商品<small class="card-meta">${missing.length} 個</small></h3></div>
      <p class="form-hint card-hint">待出貨清單上這些商品還沒對到你的商品：揀貨單不知道它們放哪。建立新商品，或到既有商品裡「加上蝦皮商品」。</p>
      <div class="product-list">${missing.map((p) => `<div class="product-row">
        <span class="product-main"><b>${esc(p.product)}</b><span class="text-muted">${esc([p.variant, p.sku || keyLabel(p.key)].filter(Boolean).join(' · '))}</span></span>
        <span></span>
        <button type="button" class="btn btn-outline btn-sm" data-action="product-from-shopee" data-key="${esc(p.key)}">${icon('plus')}建立</button>
      </div>`).join('')}</div>
    </section>` : ''}`;
  $('#pf-sort').onchange = (e) => { state.sort = e.target.value; app.render(); };
  $('#pf-search').oninput = (e) => {
    state.q = e.target.value;
    state.limit = PAGE_SIZE;
    const d = data();
    const r = d.products.map((p) => ({ p, s: stockOf(d.stockMap, p.id) })).filter(({ p, s }) => matchesFilters(p, s, state.filters, d.today, state.q)).sort(SORTS[state.sort].cmp);
    $('#pf-list').innerHTML = listHTML(r, d.products.length, d.today);
  };
}

/** 一次畫 PAGE_SIZE 個（商品可能好幾百個），下面「再顯示」 */
function listHTML(rows, total, today) {
  if (rows.length) {
    const more = rows.length - state.limit;
    const first = photos.firsts();
    return rows.slice(0, state.limit).map(({ p, s }) => productRow(p, s, today, first[p.id])).join('')
      + (more > 0 ? `<button type="button" class="btn btn-outline pf-more-rows" data-action="pf-rows">再顯示 ${Math.min(more, PAGE_SIZE)} 個（還有 ${more} 個）</button>` : '');
  }
  return `<div class="empty-state">${total ? '沒有符合的商品。換個篩選看看。' : '還沒有商品。按「新增商品」，或從下面「蝦皮上有、還沒建立的商品」建立。'}</div>`;
}

// ---------------------------------------------------------------- 商品詳細（#product=<id>）

export function renderProduct(page, id) {
  const p = db.get('catalog', id);
  if (!p) { page.innerHTML = `<section class="card"><div class="empty-state">找不到這個商品。<a href="#products">回商品列表</a></div></section>`; return; }
  const { m, today } = data();
  const s = stockOf(stockByProduct(db.where('lots', (l) => l.product_id === p.id), today), p.id);
  const shopee = shopeeOf(p);
  const names = Object.fromEntries(pickList(m.lines).map((x) => [x.key, `${x.product}${x.variant ? ` · ${x.variant}` : ''}`]));
  const dl = (k, v) => (v ? `<div><dt>${k}</dt><dd>${v}</dd></div>` : '');
  page.innerHTML = `
    <p class="back-link"><a href="#products">${icon('chevron-left')}商品</a></p>
    <section class="card">
      <div class="card-header">
        <h3>${esc(productLabel(p))}<small class="card-meta">${esc(p.status || '')}</small></h3>
        <div class="header-actions"><button type="button" class="btn btn-outline btn-sm" data-action="edit-product" data-id="${p.id}">${icon('pencil')}編輯</button></div>
      </div>
      <dl class="info-grid">
        ${dl('拍賣價', money(p.price_auction))}${dl('商城價（開發票）', money(p.price_mall))}${dl('預設成本', money(p.cost))}
        ${dl('推估銷量', p.monthly_out ? `每月約 ${fmt(p.monthly_out, 0)} 件${daysLeft(p, s) != null ? `，大約還能賣 ${daysLeft(p, s)} 天${daysLeft(p, s) <= LOW_DAYS ? ' <span class="tag tag-warn">快賣完</span>' : ''}` : ''}` : '')}
        ${dl('條碼', esc(p.barcode))}${dl('標籤', tagsOf(p).map((t) => `<span class="tag tag-plain">${esc(t)}</span>`).join(' '))}
        ${dl('備註', esc(p.note).replace(/\n/g, '<br>'))}
      </dl>
      <div class="settings-row">
        <div><b>對到的蝦皮商品</b><p class="form-hint">揀貨單靠這個知道它放哪（正常、最早到期那批的地點）。</p>
          <div class="filter-chips">${shopee.map((k) => `<span class="filter-chip">${esc(names[k] || keyLabel(k) || k.replace('｜', ' · '))} <button type="button" class="chip-x" data-action="unlink-shopee" data-id="${p.id}" data-key="${esc(k)}" aria-label="拿掉">${icon('x')}</button></span>`).join('') || '<span class="text-muted">還沒有</span>'}</div></div>
        <button type="button" class="btn btn-outline btn-sm" data-action="link-shopee" data-id="${p.id}">${icon('plus')}加上蝦皮商品</button>
      </div>
    </section>
    ${photoCard(p)}
    <section class="card">
      <div class="card-header">
        <h3>${icon('box')}庫存<small class="card-meta">${fmt(s.qty, 0)} 件 · ${s.lots.length} 批${worthText(p, s)}</small></h3>
        <div class="header-actions"><button type="button" class="btn btn-primary btn-sm" data-action="add-lot" data-id="${p.id}">${icon('plus')}進貨</button></div>
      </div>
      <p class="form-hint card-hint">先到期的排前面，先賣。改數量要選原因，會記到試算表「庫存異動」。</p>
      ${s.lots.length ? `<div class="lot-list">${s.lots.map((l) => lotRow(l, today)).join('')}</div>` : '<div class="empty-state">沒有庫存。按「進貨」加一批。</div>'}
    </section>`;
  const file = $('#photo-file');
  if (file) file.onchange = () => addPhotos(file);
}

/** 「· 壓了 $X」：全部有成本就是成本；有用售價估的標出來 */
function worthText(p, s) {
  const v = stockValue(p, s);
  if (!v.value) return '';
  return ` · 壓了 ${money(v.value)}${v.estimated ? (v.estimated === v.value ? '（用售價估，還沒填成本）' : '（部分用售價估）') : ''}`;
}

function photoCard(p) {
  const list = photos.byProduct()[p.id] ?? [];
  const use = photos.usage();
  const full = list.length >= photos.MAX_PER_PRODUCT || use.used >= use.max;
  return `<section class="card">
    <div class="card-header">
      <h3>${icon('grid')}照片${info('照片存在試算表和瀏覽器裡，所以有總量上限：全部商品加起來約 50 張。')}<small class="card-meta">${list.length}／${photos.MAX_PER_PRODUCT} 張 · 全部用了 ${Math.round((use.used / use.max) * 100)}%</small></h3>
      <div class="header-actions">${full ? '' : `<label class="btn btn-outline btn-sm">${icon('plus')}加照片<input type="file" id="photo-file" data-id="${p.id}" accept="image/*" multiple hidden></label>`}</div>
    </div>
    ${list.length ? `<div class="photo-grid">${list.map((x) => `<figure><img src="${esc(x.data)}" alt=""><button type="button" class="photo-x" data-action="photo-delete" data-id="${x.id}" aria-label="刪除這張" title="刪除這張">${icon('x')}</button></figure>`).join('')}</div>`
      : `<p class="form-hint card-hint">還沒有照片。${p.image ? '揀貨單現在用蝦皮的商品圖；' : ''}加了照片，揀貨單和商品列表就用你的照片（第一張）。照片會壓小存進試算表。</p>`}
  </section>`;
}

/** 選了照片檔：一張一張壓縮後存起來 */
async function addPhotos(input) {
  const id = Number(input.dataset.id);
  let n = 0;
  try {
    for (const f of input.files) { photos.add(id, await photos.compress(f)); n++; }
    if (n) toast(`加了 ${n} 張照片`);
  } catch (e) {
    toast(`${n ? `加了 ${n} 張，` : ''}${e.message}`, 'error');
  }
  app.render();
}

function lotRow(l, today) {
  const st = expiryStatus(l.expiry, today);
  const exp = l.expiry ? `<span class="tag ${st === 'expired' ? 'tag-bad' : st === 'soon' ? 'tag-warn' : 'tag-plain'}">${esc(l.expiry)} 到期</span>` : '';
  const cond = l.condition && l.condition !== listOf('condition')[0] ? `<span class="tag tag-warn">${esc(l.condition)}</span>` : '';
  return `<div class="lot-row">
    <span class="lot-qty"><b>${fmt(l.qty, 0)}</b><small>件</small></span>
    <span class="lot-main"><b>${esc(l.location || '（沒寫地點）')}</b> ${exp}${cond}
      <span class="text-muted">${[l.received && `${l.received} 進貨`, l.cost && `進價 ${money(l.cost)}`, l.note].filter(Boolean).map(esc).join(' · ')}</span></span>
    <span class="lot-actions">
      <button type="button" class="btn btn-outline btn-sm" data-action="lot-qty" data-id="${l.id}">調整數量</button>
      <button type="button" class="btn btn-outline btn-sm" data-action="lot-move" data-id="${l.id}">移地點</button>
      ${rowBtn('edit', 'lot-edit', { id: l.id })}
    </span>
  </div>`;
}

// ---------------------------------------------------------------- 視窗

function productModal(id = null, preset = {}) {
  const p = id ? db.get('catalog', id) : { status: listOf('status')[0], ...preset };
  p.option_ids = optionIds(p).join(', ');
  const all = db.all('catalog');
  formModal({
    title: id ? '編輯商品' : '新增商品',
    subtitle: id ? '' : '先填名稱就好，其他之後都可以補。庫存在建立後按「進貨」加。',
    values: p,
    fields: [
      { name: 'brand', label: '品牌', suggest: [...new Set(all.map((x) => x.brand).filter(Boolean))], section: '基本' },
      { name: 'name', label: '名稱', required: true },
      { name: 'spec', label: '規格', placeholder: '例：檸檬 320ml' },
      { name: 'status', label: '狀態', type: 'select', options: opts(listOf('status')) },
      { name: 'tags', label: '標籤', placeholder: '例：洗碗、英國', hint: '好幾個用逗號分開，可以拿來篩選。', suggest: [...new Set(all.flatMap(tagsOf))] },
      { name: 'barcode', label: '條碼' },
      { name: 'price_auction', label: '拍賣價（不開發票）', type: 'number', step: 'any', section: '價格' },
      { name: 'price_mall', label: '商城價（開發票）', type: 'number', step: 'any' },
      { name: 'cost', label: '預設成本', type: 'number', step: 'any', hint: '進貨時自動帶入；每一批可以有自己的進價。' },
      { name: 'option_ids', label: '蝦皮選項ID', section: '其他', placeholder: '例：206911746946', hint: '蝦皮賣家中心商品頁、或訂單上的選項ID，好幾個用逗號分開。對到之後揀貨單就知道它放哪。' },
      { name: 'note', label: '備註', type: 'textarea', rows: 2, hint: '第一行會顯示在揀貨單上。' },
    ],
    onSave({ option_ids: ids, ...v }) {
      const shopee = withOptionIds(id ? p : { shopee: preset.shopee ?? '' }, ids);
      const mine = new Set(shopee.split(',').filter((k) => k.startsWith('opt:')));
      const clash = all.find((o) => o.id !== id && shopeeOf(o).some((k) => mine.has(k)));
      if (clash) throw new Error(`有選項ID 已經對到「${productLabel(clash)}」了：一個選項只能對到一個商品`);
      if (id) db.update('catalog', id, { ...v, shopee });
      else { const row = db.insert('catalog', { ...v, image: preset.image ?? '', shopee }); location.hash = `#product=${row.id}`; }
    },
    onDelete: id ? () => { deleteProduct(p); return false; } : undefined,
    afterSave: app.render,
  });
}

function deleteProduct(p) {
  const s = stockOf(stockByProduct(db.where('lots', (l) => l.product_id === p.id)), p.id);
  confirmTyped({
    title: `刪除「${productLabel(p)}」？`,
    body: s.qty ? `這個商品還有 ${fmt(s.qty, 0)} 件庫存（${s.lots.length} 批），會一起刪掉，並在「庫存異動」記下來。` : '這個商品沒有庫存。',
    restore: '不想再看到它的話，也可以把狀態改成「不賣了」，資料會留著。',
    onConfirm() { stock.removeProduct(p); toast('已刪除'); location.hash = '#products'; },
  });
}

const lotFields = (p, extra = []) => [
  { name: 'location', label: '地點', suggest: listOf('location'), placeholder: '例：家裡、A 倉、架子 2' },
  ...extra,
  { name: 'expiry', label: '到期日', placeholder: '例：2027-03 或 2027-03-15', hint: '只寫到月份就當那個月底。' },
  { name: 'condition', label: '狀況', type: 'select', options: opts(listOf('condition')) },
  { name: 'received', label: '進貨日', type: 'date', section: '其他' },
  { name: 'cost', label: '進價（每件）', type: 'number', step: 'any', hint: p.cost ? `預設成本 ${money(p.cost)}` : '' },
  { name: 'note', label: '備註', type: 'textarea', rows: 2 },
];

function addLotModal(productId) {
  const p = db.get('catalog', productId);
  formModal({
    title: '進貨',
    subtitle: productLabel(p),
    values: { condition: listOf('condition')[0], received: db.today(), cost: p.cost || '' },
    fields: lotFields(p, [{ name: 'qty', label: '數量', type: 'number', step: 'any', required: true }]),
    submitLabel: '加進庫存',
    onSave(v) { stock.addLot(p, { ...v, condition: v.condition || listOf('condition')[0] }); },
    afterSave: app.render,
  });
}

const lotAndProduct = (id) => { const l = db.get('lots', id); return [l, l && db.get('catalog', l.product_id)]; };

function lotQtyModal(id) {
  const [l, p] = lotAndProduct(id);
  formModal({
    title: '調整數量',
    subtitle: `${productLabel(p)} · ${l.location || '（沒寫地點）'}${l.expiry ? ` · ${l.expiry} 到期` : ''}，現在 ${fmt(l.qty, 0)} 件`,
    values: { qty: l.qty, reason: '盤點調整' },
    fields: [
      { name: 'qty', label: '實際數量', type: 'number', step: 'any', required: true, hint: '填改完之後剩幾件（例如盤點數到的數量）。填 0 這一批就刪掉。' },
      { name: 'reason', label: '原因', type: 'select', options: opts(listOf('reason')), required: true },
      { name: 'note', label: '備註', type: 'textarea', rows: 2 },
    ],
    onSave(v) { stock.setQty(p, l, v.qty, { reason: v.reason, note: v.note }); },
    afterSave: app.render,
  });
}

function lotMoveModal(id) {
  const [l, p] = lotAndProduct(id);
  formModal({
    title: '移地點',
    subtitle: `${productLabel(p)} · 從 ${l.location || '（沒寫地點）'}（${fmt(l.qty, 0)} 件）`,
    values: { qty: l.qty },
    fields: [
      { name: 'qty', label: '移幾件', type: 'number', step: 'any', required: true },
      { name: 'to', label: '移到', required: true, suggest: listOf('location').filter((x) => x !== l.location) },
      { name: 'note', label: '備註', type: 'textarea', rows: 2 },
    ],
    submitLabel: '移過去',
    onSave(v) { stock.moveQty(p, l, v.qty, v.to, { note: v.note }); },
    afterSave: app.render,
  });
}

function lotEditModal(id) {
  const [l, p] = lotAndProduct(id);
  formModal({
    title: '修改這一批',
    subtitle: `${productLabel(p)} · ${fmt(l.qty, 0)} 件（數量用「調整數量」改）`,
    values: l,
    fields: lotFields(p),
    onSave(v) { stock.editLot(p, l, { ...v, condition: v.condition || listOf('condition')[0] }); },
    afterSave: app.render,
  });
}

function linkShopeeModal(id) {
  const p = db.get('catalog', id);
  const { m, products } = data();
  const items = unmapped(m, products);
  openModal(`<div class="modal">
    ${modalHeader('加上蝦皮商品')}
    <p class="form-hint modal-subtitle">待出貨清單上還沒對到商品的蝦皮商品。點一個，就對到「${esc(productLabel(p))}」。</p>
    <div class="sheet-list">${items.map((x) => `<button type="button" class="sheet-choice" data-key="${esc(x.key)}"><b>${esc(x.product)}</b><span class="text-muted">${esc([x.variant, x.sku || keyLabel(x.key)].filter(Boolean).join(' · '))}</span></button>`).join('')
      || '<p class="form-hint">待出貨清單上的蝦皮商品都已經對到商品了。</p>'}</div>
    <div class="form-actions"><span class="spacer"></span><button type="button" class="btn btn-outline" data-action="close-modal">關閉</button></div>
  </div>`);
  modal.querySelector('.sheet-list').onclick = (e) => {
    const b = e.target.closest('[data-key]');
    if (!b) return;
    db.update('catalog', id, { shopee: [...shopeeOf(p), b.dataset.key].join(',') });
    closeModal();
    toast('已對到這個商品');
    app.render();
  };
}

function productFromShopee(key) {
  const x = pickList(app.model().lines).find((i) => i.key === key);
  if (!x) return;
  productModal(null, { name: x.product, spec: x.variant, image: x.image, shopee: key });
}

// ---------------------------------------------------------------- 匯入（舊盤點表、AI）

function importModal() {
  openModal(`<div class="modal modal-wide">
    ${modalHeader('AI 匯入商品和庫存')}
    <ol class="steps">
      <li>按一個 AI：會複製提示詞並打開那個網站。貼上之後，接著給它你的資料（報價單、表格、PDF、截圖）。
        <div class="settings-actions">${AI_SITES.map((x) => `<a class="btn btn-outline btn-sm" data-action="imp-open-ai" data-site="${x.name}" href="${x.url}" target="_blank" rel="noopener noreferrer">${x.name}</a>`).join('')}
          <button type="button" class="btn btn-outline btn-sm" data-action="imp-copy-prompt">${icon('copy')}只複製提示詞</button></div></li>
      <li>把 AI 的回覆整段貼到下面。<textarea id="imp-text" class="mono" rows="6" placeholder='{"format": "${FORMAT}", ...}'></textarea></li>
    </ol>
    <p class="form-hint">要整份搬家（例如換一份試算表）用「設定 → 匯出／匯入」。</p>
    <p class="form-error"></p>
    <div id="imp-preview"></div>
    <div class="form-actions"><span class="spacer"></span>
      <button type="button" class="btn btn-outline" data-action="close-modal">取消</button>
      <button type="button" class="btn btn-outline" id="imp-parse">預覽</button>
      <button type="button" class="btn btn-primary" id="imp-commit" disabled>匯入</button>
    </div></div>`);
  let plan = null;
  const err = (m) => { $('.form-error', modal).textContent = m; };
  $('#imp-parse').onclick = () => {
    err('');
    try { plan = planFromAI($('#imp-text').value); } catch (e) { plan = null; $('#imp-preview').innerHTML = ''; $('#imp-commit').disabled = true; err(e.message); return; }
    const s = planSummary(plan, db.all('catalog'));
    $('#imp-preview').innerHTML = `<div class="import-summary">
      <p><b>${s.total}</b> 個商品：新的 <b>${s.fresh}</b> 個${s.update ? `、已經有的 ${s.update} 個（只更新價格和狀態，不動庫存）` : ''}。庫存 <b>${s.lots}</b> 批、共 <b>${fmt(s.units, 0)}</b> 件。</p></div>
      <div class="table-wrap"><table><thead><tr><th>商品</th><th>狀態</th><th class="num">庫存</th><th>到期</th><th class="num">拍賣價</th></tr></thead><tbody>
      ${plan.map((x) => `<tr><td>${esc(productLabel(x.product))}</td><td>${esc(x.product.status)}</td><td class="num">${fmt(x.lots.reduce((n, l) => n + l.qty, 0), 0)}</td><td>${esc(x.lots.map((l) => l.expiry).filter(Boolean).join('、'))}</td><td class="num">${money(x.product.price_auction)}</td></tr>`).join('')}
      </tbody></table></div>`;
    $('#imp-commit').disabled = !plan.length;
    $('#imp-commit').textContent = `匯入 ${s.total} 個商品`;
  };
  $('#imp-commit').onclick = () => {
    if (!plan) return;
    const n = commitImport(plan);
    closeModal();
    toast(`匯入 ${n.fresh} 個新商品、${n.lots} 批庫存${n.update ? `，更新 ${n.update} 個` : ''}`);
    app.render();
  };
}

/** 寫進資料庫：新的商品建立＋庫存批（記「匯入」異動）；匯入前就已經有的（品牌＋名稱＋規格一樣）只更新價格、狀態 */
function commitImport(plan) {
  const byKey = new Map(db.all('catalog').map((p) => [sameKey(p), p]));
  const items = [];
  let update = 0;
  for (const x of plan) {
    const old = byKey.get(sameKey(x.product));
    const fields = Object.fromEntries(Object.entries(x.product).filter(([, v]) => v != null && v !== ''));
    if (old) { db.update('catalog', old.id, { price_auction: fields.price_auction ?? old.price_auction, price_mall: fields.price_mall ?? old.price_mall, status: fields.status ?? old.status }); update++; continue; }
    items.push({ product: db.insert('catalog', fields), lots: x.lots }); // 同一份裡重複的不合併：可能是不同的東西，庫存不能丟
  }
  const lots = stock.importLots(items, { reason: '匯入', defaultCondition: listOf('condition')[0] });
  return { fresh: items.length, update, lots };
}

// ---------------------------------------------------------------- 事件

export const ACTIONS = {
  pf: (el) => { const k = el.dataset.group; state.filters[k] = state.filters[k] === el.dataset.value ? '' : el.dataset.value; state.limit = PAGE_SIZE; app.render(); },
  'pf-rows': () => { state.limit += PAGE_SIZE; app.render(); },
  'pf-more': (el) => { state.more[el.dataset.group] = !state.more[el.dataset.group]; app.render(); },
  'new-product': () => productModal(),
  'edit-product': (el) => productModal(Number(el.dataset.id)),
  'product-from-shopee': (el) => productFromShopee(el.dataset.key),
  'link-shopee': (el) => linkShopeeModal(Number(el.dataset.id)),
  'unlink-shopee': (el) => {
    const p = db.get('catalog', Number(el.dataset.id));
    db.update('catalog', p.id, { shopee: shopeeOf(p).filter((k) => k !== el.dataset.key).join(',') });
    app.render();
  },
  'add-lot': (el) => addLotModal(Number(el.dataset.id)),
  'lot-qty': (el) => lotQtyModal(Number(el.dataset.id)),
  'lot-move': (el) => lotMoveModal(Number(el.dataset.id)),
  'lot-edit': (el) => lotEditModal(Number(el.dataset.id)),
  'edit-list': (el) => editList(el.dataset.list),
  'import-products': () => importModal(),
  'photo-delete': (el) => {
    const ph = db.get('photos', Number(el.dataset.id));
    if (!ph) return;
    db.remove('photos', ph.id);
    app.render();
    toast('已刪除照片', 'info', { action: { label: '復原', run: () => { db.insert('photos', ph); app.render(); } }, timeout: 6000 });
  },
  'imp-open-ai': (el) => { openAI(el, IMPORT_PROMPT).then(() => toast(`已複製提示詞，到 ${el.dataset.site} 貼上`, 'info')).catch(() => {}); },
  'imp-copy-prompt': () => navigator.clipboard.writeText(IMPORT_PROMPT).then(() => toast('已複製提示詞'), () => toast('無法複製，請手動選取', 'error')),
};

