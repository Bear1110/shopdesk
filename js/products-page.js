// 商品頁（#products）和商品詳細（#product=<id>）的畫面。規則在 js/inventory.js（有測試），改庫存一律走 js/stock.js。
// app.js 呼叫 setup({ render, model }) 把重畫、目前的待出貨清單交給這裡，ACTIONS 併進 app.js 的事件表。

import * as db from './db.js';
import * as stock from './stock.js';
import * as catalog from './catalog.js';
import { listOf, firstOf, savedList, saveList, LISTS } from './lists.js';
import { $, modal, esc, fmt, toast, toastUndo, icon, info, guide, rowBtn, formModal, confirmModal, confirmTyped, openModal, closeModal, modalHeader, thumb, filterChip, copyText } from './ui.js';
import { PRICE_FIELDS, SELL_FIELDS, priceInputs, joinKeys, tagsOf, shopeeOf, productLabel, lotPlace, expiryStatus, stockByProduct, stockOf, productRows, filterGroups, filterRows, SORTS, daysLeft, LOW_DAYS, optionIds, withOptionIds, stockValue } from './inventory.js';
import * as photos from './photos.js';
import { pickList, pickSub } from './orders.js';
import { keyLabel } from './keys.js';
import { salesByProduct, recentSold } from './stats.js';
import { planFromAI, planSummary, IMPORT_PROMPT } from './stock-import.js';
import { guesser, score, MIN_SCORE } from './match.js';
import { AI_SITES, openAI, FORMAT } from './aiimport.js';
import { scrollAfterRender, priceMark, alertRow, alertsOf, tile, labels, moreBtn, bigMoney, go } from './view.js';
import { shortAt } from './time.js';
import * as shopee from './shopee.js';
import * as shopeeUi from './shopee-ui.js';
import * as repriceUi from './reprice-ui.js';
import { fillLocationsModal } from './location-ui.js';

let app = { render: () => {}, model: () => ({ lines: [], today: db.today() }), allShops: () => ({ orders: [] }) }; // allShops：不管上面選哪個賣場（銷量要全部賣場加起來）
export function setup(ctx) { app = ctx; }

const PAGE_SIZE = 100;
const state = { filters: null, q: '', sort: 'name', more: {}, limit: PAGE_SIZE, filtersOpen: false }; // filters：第一次畫的時候預設只看第一個商品狀態（在賣）；filtersOpen：「篩選」打開了沒

// ---------------------------------------------------------------- 可以自己加的清單（讀寫在 js/lists.js）

const opts = (list) => list.map((v) => [v, v]);


/** 設定頁的「自訂清單」卡 */
export function listsCard() {
  return `<section class="card">
    <div class="card-header"><h3>${icon('list')}自訂清單${info('商品狀態、批的狀況、異動原因、地點都可以自己加。改名或刪掉不會動到已經記下的資料。')}</h3></div>
    <p class="form-hint card-hint">商品和庫存用到的選項。以後有新的狀況（例如「預購」「寄賣」）加在這裡就好。</p>
    ${Object.entries(LISTS).map(([k, { label }]) => `<div class="settings-row">
      <div><b>${esc(label)}</b><p class="form-hint">${esc(listOf(k).join('、') || '（還沒有）')}</p></div>
      <button type="button" class="btn btn-outline btn-sm" data-action="edit-list" data-list="${k}">調整</button>
    </div>`).join('')}
  </section>`;
}

function editList(name) {
  formModal({
    title: LISTS[name].label,
    subtitle: `一行一個。${LISTS[name].hint}`,
    values: { items: savedList(name).join('\n') },
    fields: [{ name: 'items', label: '選項', type: 'textarea', rows: 8, wide: true }],
    onSave(v) { saveList(name, v.items); },
    afterSave: app.render,
  });
}

// ---------------------------------------------------------------- 資料

/** 要對應的蝦皮商品從哪來：清單上的＋「要確認」的訂單（按「寄出了」也會扣庫存，對到商品才扣得到） */
function linesToMap() {
  const m = app.model();
  return [...m.lines, ...m.orders.filter((o) => o.state === 'gone').flatMap((o) => o.items)];
}

/** 清單上和要確認的訂單裡、還沒對到任何商品的蝦皮商品 */
function unmapped(products = db.all('catalog'), lines = linesToMap()) {
  const linked = new Set(products.flatMap(shopeeOf));
  return pickList(lines).filter((p) => !p.keys.some((k) => linked.has(k)));
}

/** 「可能是：」最像的幾個自己的商品（js/match.js 猜的），點一下就對上 */
function guessChips(item, guessOf) {
  const g = guessOf(item);
  if (!g.length) return '';
  return `<span class="filter-chips"><span class="text-muted">可能是：</span>${g.map((x) =>
    filterChip({ action: 'link-guess', label: productLabel(x.product), data: { id: x.product.id, key: item.key } })).join('')}</span>`;
}

const money = (n) => (n ? `$${fmt(n, 0)}` : '');

// ---------------------------------------------------------------- 商品列表（#products）

/**
 * 篩選分兩層：常用的（狀態、提醒）直接一排膠囊；其他（庫存、品牌、地點、狀況、標籤）收在「篩選」按鈕裡，
 * 品牌、地點一多會佔掉手機整個第一個畫面。有選的都列在「目前篩選」那行，收起來也看得到
 */
function filtersHTML(groups) {
  const quick = groups.filter((g) => g.quick);
  const more = groups.filter((g) => !g.quick);
  const on = groups.filter((g) => g.options.some((o) => state.filters[g.key] === o.value));
  const moreOn = on.filter((g) => !g.quick).length;
  return `<div class="list-toolbar">
      <input class="search-input" id="pf-search" type="search" placeholder="搜尋商品…" title="可以搜名稱、品牌、規格、條碼、標籤、備註、地點" value="${esc(state.q)}">
      ${more.length ? `<button type="button" class="btn btn-outline btn-sm pf-adv${moreOn ? ' on' : ''}" data-action="pf-adv" aria-expanded="${state.filtersOpen}">${icon('sliders')}篩選${moreOn ? ` <b>${moreOn}</b>` : ''}</button>` : ''}
    </div>
    <div class="pf-quick chips-scroll">${quick.map((g) => `<div class="filter-chips">${chipsOf(g)}</div>`).join('')}</div>
    ${more.length ? `<div class="pf-groups" id="pf-more"${state.filtersOpen ? '' : ' hidden'}>${more.map((g) => `<div class="pf-group"><span class="pf-label">${g.label}</span><div class="filter-chips">${chipsOf(g)}</div></div>`).join('')}</div>` : ''}
    ${on.length ? `<p class="pf-current">目前篩選：<b>${esc(on.map((g) => state.filters[g.key]).join('、'))}</b><a href="#products" data-action="pf-clear">清除篩選</a></p>` : ''}`;
}

/** 一組的膠囊：多過 8 個收起來，「更多 N」打開 */
function chipsOf(g) {
  const limit = 8;
  const opened = state.more[g.key];
  const shown = opened ? g.options : g.options.slice(0, limit);
  return shown.map((o) => filterChip({ action: 'pf', label: o.label, count: o.count, on: state.filters[g.key] === o.value, data: { group: g.key, value: o.value } })).join('')
    + (g.options.length > limit ? filterChip({ action: 'pf-more', label: opened ? '收起' : `更多 ${g.options.length - limit}`, data: { group: g.key }, cls: 'pf-more' }) : '');
}

/** 地點 數量 · 地點 數量（一次走完各批） */
function locationTotals(lots) {
  const byPlace = new Map();
  for (const l of lots) byPlace.set(lotPlace(l), (byPlace.get(lotPlace(l)) ?? 0) + l.qty);
  return [...byPlace].map(([loc, n]) => `${esc(loc)} ${fmt(n, 0)}`).join(' · ');
}

/** 商品列表上的價格：常常要調、要一眼看到，所以用大字。賣價（PRICE_FIELDS 的 sell）一樣大、一樣顏色，前面小字寫哪一個 */
const priceLine = (p) => {
  const parts = SELL_FIELDS.filter((f) => p[f]);
  return parts.length ? `<span class="product-price">${parts.map((f) => `<span><small>${PRICE_FIELDS[f].short}</small>${money(p[f])}</span>`).join('')}</span>` : '';
};

/** defaults：清單第一個（狀態、狀況），跟它不一樣的才標出來 */
function productRow({ p, s }, photo, defaults) {
  const exp = s.expiryStatus === 'expired' ? '<span class="tag tag-bad">有過期的</span>' : s.expiryStatus === 'soon' ? `<span class="tag tag-warn">${esc(s.expiry.slice(0, 7))} 到期</span>` : '';
  const next = state.sort === 'expiry' && s.nextExpiry && s.expiryStatus !== 'soon' ? `<span class="tag tag-plain">${esc(s.nextExpiry.slice(0, 7))} 到期</span>` : ''; // 先到期排序：每個都看得到下一個到期日
  const bad = [...s.conditions].filter((c) => c !== defaults.condition);
  const img = photo || p.image;
  const price = priceLine(p);
  return `<a class="product-row ${img ? 'has-photo' : ''}" href="#product=${p.id}">
    ${img ? thumb(img, '', 'product-thumb') : '<span class="product-thumb-none"></span>'}
    <span class="product-main">
      <b>${p.brand ? `<span class="product-brand">${esc(p.brand)}</span> ` : ''}${esc(p.name)}</b>${p.spec ? `<span class="text-muted">${esc(p.spec)}</span>` : ''}${price}
      <span class="product-tags">${p.status && p.status !== defaults.status ? `<span class="tag">${esc(p.status)}</span>` : ''}${priceMark(p)}${shopeeUi.listTag(s)}${exp}${next}${bad.map((c) => `<span class="tag tag-warn">${esc(c)}</span>`).join('')}${tagsOf(p).map((t) => `<span class="tag tag-plain">${esc(t)}</span>`).join('')}</span>
    </span>
    <span class="product-pricecol">${price || '<span class="text-muted">—</span>'}</span>
    <span class="product-locs text-muted">${locationTotals(s.lots)}</span>
    <span class="product-qty ${s.qty ? '' : 'zero'}"><b>${fmt(s.qty, 0)}</b>${s.qty ? '' : '<small>沒庫存</small>'}</span>
  </a>`;
}

const visible = (all) => filterRows(all, state.filters, state.q).sort(SORTS[state.sort].cmp);
let shownIds = []; // 目前列表上的商品（照篩選和順序）：「一次填地點」照這個列
let searchTimer = null; // 搜尋框的延遲重畫：重畫整頁時取消，不然會把舊資料畫回去

export function renderProducts(page) {
  clearTimeout(searchTimer);
  state.filters ??= { status: firstOf('status') };
  const products = db.all('catalog');
  const sh = shopee.overview(products); // 蝦皮庫存、匯入日期、價格差異：每次畫面算一次
  const all = productRows(products, stockByProduct(db.all('lots'), db.today()), db.today(), recentSold(app.allShops().orders, db.today()), // 每個商品算一次，搜尋時重用；快賣完照最近 30 天的訂單算
    { shopee: sh.stock, selling: firstOf('status') });
  const rows = visible(all);
  shownIds = rows.map((r) => r.p.id);
  const noLoc = rows.filter((r) => r.facets.alert.includes('沒寫地點')).length; // 揀貨單不知道去哪拿：「一次填地點」
  const groups = filterGroups(all, state.filters, state.q);
  const lines = linesToMap();
  const missing = unmapped(products, lines);
  const guessOf = missing.length ? guesser(products, lines) : null; // 索引每次畫面建一次，每個蝦皮商品共用
  const look = { first: photos.firsts(), defaults: { status: firstOf('status'), condition: firstOf('condition') } }; // 列表每列要的，搜尋時重用
  const rp = repriceUi.listParts();
  const alerts = alertsOf([
    missing.length && alertRow({ title: `有 ${missing.length} 個蝦皮商品還沒對到商品`, sub: '揀貨單不知道放哪、包好也不會扣庫存', narrowSub: false, link: '<a href="#pf-missing" data-action="goto-missing">處理 ›</a>' }),
    shopeeUi.listHint(all, sh),
    rp.alert,
  ]);
  page.innerHTML = `<div class="products-page">
    <section class="card">
      <div class="card-header">
        <h3>${icon('tag')}商品${info('庫存一批一批記（地點、數量、到期日、狀況）。點商品看每一批、進貨、調整數量；每次改數量都會記原因。\n上面的數字照目前的篩選和搜尋算。')}</h3>
        <div class="header-actions">
          ${rp.button}
          <button type="button" class="btn btn-outline btn-sm" data-action="import-shopee">${icon('upload')}${labels('蝦皮商品檔', '商品檔')}</button>
          <button type="button" class="btn btn-outline btn-sm" data-action="import-products">${icon('sparkles')}匯入</button>
          <button type="button" class="btn btn-primary btn-sm" data-action="new-product">${icon('plus')}${labels('新增商品', '新增')}</button>
        </div>
      </div>
      <div class="stat-tiles cols-3" id="pf-stats">${statTiles(rows)}</div>
      ${alerts}
      ${products.length ? filtersHTML(groups) : ''}
      <div class="pf-list-head"><span class="text-muted">共 <b id="pf-count">${fmt(rows.length, 0)}</b> 項</span>${noLoc ? `<button type="button" class="btn btn-outline btn-sm" data-action="fill-locations" title="有庫存、還沒寫地點的商品（照目前的篩選和順序）">${icon('pencil')}一次填地點<small>${fmt(noLoc, 0)}</small></button>` : ''}
        <select id="pf-sort" data-segmented aria-label="排序">${Object.entries(SORTS).map(([k, v]) => `<option value="${k}" ${state.sort === k ? 'selected' : ''}>${v.label}</option>`).join('')}</select></div>
      <div class="product-list" id="pf-list">${listHTML(rows, products.length, look)}</div>
    </section>
    ${missing.length ? `<section class="card" id="pf-missing">
      <div class="card-header"><h3>${icon('inbox')}蝦皮上有、還沒建立的商品<small class="card-meta">${missing.length} 個</small></h3></div>
      <p class="form-hint card-hint">待出貨和要確認的訂單裡這些商品還沒對到你的商品：揀貨單不知道它們放哪、包好了也不會扣庫存。「可能是」點一下就對上（猜錯可以復原），都不是就建立新商品。</p>
      <div class="product-list">${missing.map((p) => `<div class="product-row" data-shopee="${esc(p.key)}">
        <span class="product-main"><b>${esc(p.product)}</b><span class="text-muted">${esc(pickSub(p))}</span>${guessChips(p, guessOf)}</span>
        <span></span>
        <button type="button" class="btn btn-outline btn-sm" data-action="product-from-shopee" data-key="${esc(p.key)}">${icon('plus')}建立</button>
      </div>`).join('')}</div>
    </section>` : ''}
  </div>`;
  $('#pf-sort').onchange = (e) => { state.sort = e.target.value; app.render(); };
  const search = $('#pf-search'); // 還沒有商品時沒有搜尋框
  if (search) search.oninput = (e) => { // 打字時只重畫列表（篩選數量等停下來、下次重畫再更新）
    state.q = e.target.value;
    state.limit = PAGE_SIZE;
    clearTimeout(searchTimer);
    searchTimer = setTimeout(() => {
      const hits = visible(all);
      shownIds = hits.map((r) => r.p.id);
      $('#pf-list').innerHTML = listHTML(hits, products.length, look);
      $('#pf-count').textContent = fmt(hits.length, 0);
      $('#pf-stats').innerHTML = statTiles(hits);
    }, 120);
  };
}

/** 上面三格：目前篩選和搜尋到的商品有幾種、幾件、壓了多少錢 */
function statTiles(rows) {
  let qty = 0, value = 0, estimated = 0;
  for (const r of rows) { qty += r.s.qty; value += r.worth.value; estimated += r.worth.estimated; }
  return tile('商品種類', fmt(rows.length, 0)) + tile('庫存件數', fmt(qty, 0))
    + tile('庫存價值', value ? bigMoney(value) : '—', estimated ? `<span class="stat-note">成本 $${fmt(value - estimated, 0)} ＋ 售價估 $${fmt(estimated, 0)}</span>` : '');
}

/** 一次畫 PAGE_SIZE 個（商品可能好幾百個），下面「再顯示」 */
function listHTML(rows, total, { first, defaults }) {
  if (rows.length) {
    // 電腦上排成表格：上面一列欄位名稱（手機是卡片，不列；css 決定）
    return '<div class="product-head" aria-hidden="true"><span></span><span>商品</span><span>本站價格</span><span>地點・數量</span><span>庫存</span></div>'
      + rows.slice(0, state.limit).map((r) => productRow(r, first[r.p.id], defaults)).join('')
      + moreBtn({ action: 'pf-rows', shown: state.limit, total: rows.length, step: PAGE_SIZE });
  }
  return `<div class="empty-state">${total ? '沒有符合的商品。換個篩選看看。' : '還沒有商品。按「新增商品」，或從下面「蝦皮上有、還沒建立的商品」建立。'}</div>`;
}

// ---------------------------------------------------------------- 商品詳細（#product=<id>）

export function renderProduct(page, id) {
  const p = db.get('catalog', id);
  if (!p) { page.innerHTML = `<section class="card"><div class="empty-state">找不到這個商品。<a href="#products">回商品列表</a></div></section>`; return; }
  const today = db.today();
  const s = stock.productStock(p.id, today);
  const normal = firstOf('condition');
  const shopee = shopeeOf(p);
  // 對到的蝦皮商品：清單上有的照商品合成一個（一個蝦皮商品記了好幾個身分），清單上沒有的一個鍵一個
  const mine = new Set(shopee);
  const onList = pickList(app.model().lines).map((x) => ({ label: `${x.product}${x.variant ? ` · ${x.variant}` : ''}`, keys: x.keys.filter((k) => mine.has(k)) })).filter((x) => x.keys.length);
  const covered = new Set(onList.flatMap((x) => x.keys));
  const chips = [...onList, ...shopee.filter((k) => !covered.has(k)).map((k) => ({ label: keyLabel(k) || k.replace('｜', ' · '), keys: [k] }))];
  const dl = (k, v) => (v ? `<div><dt>${k}</dt><dd>${v}</dd></div>` : '');
  const facts = [ // 有填的才列，全部空白就不畫（不然標題下面空一大塊）
    dl('條碼', esc(p.barcode)), dl('標籤', tagsOf(p).map((t) => `<span class="tag tag-plain">${esc(t)}</span>`).join(' ')),
    dl('備註', esc(p.note).replace(/\n/g, '<br>')),
  ].join('');
  page.innerHTML = `
    <p class="back-link"><a href="#products">${icon('chevron-left')}商品</a></p>
    <section class="card">
      <div class="card-header">
        <h3>${esc(productLabel(p))}<small class="card-meta">${esc(p.status || '')}</small></h3>
        <div class="header-actions"><button type="button" class="btn btn-outline btn-sm" data-action="edit-product" data-id="${p.id}">${icon('pencil')}編輯</button></div>
      </div>
      ${facts ? `<dl class="info-grid">${facts}</dl>` : ''}
      ${priceCard(p)}
      ${salesCard(p, s)}
    </section>
    <section class="card">
      <div class="card-header">
        <h3>${icon('box')}庫存<small class="card-meta">${labels(`${fmt(s.qty, 0)} 件 · ${s.lots.length} 批${worthText(p, s)}`, `${fmt(s.qty, 0)} 件 · ${s.lots.length} 批`)}</small></h3>
        <div class="header-actions"><button type="button" class="btn btn-primary btn-sm" data-action="add-lot" data-id="${p.id}">${icon('plus')}進貨</button></div>
      </div>
      ${guide('怎麼用', '先到期的排前面，先賣。改數量要選原因，會記到試算表「庫存異動」。')}
      ${s.lots.length ? `<div class="lot-list">${s.lots.map((l) => lotRow(l, today, normal)).join('')}</div>` : '<div class="empty-state">沒有庫存。按「進貨」加一批。</div>'}
    </section>
    <section class="card">
      <div class="card-header">
        <h3>${icon('inbox')}對到的蝦皮商品${info('揀貨單靠這個知道它放哪（正常、最早到期那批的地點）。')}</h3>
        <div class="header-actions"><button type="button" class="btn btn-outline btn-sm" data-action="link-shopee" data-id="${p.id}">${icon('plus')}${labels('加上蝦皮商品', '加上')}</button></div>
      </div>
      ${shopeeUi.detailHTML(p)}
      <div class="filter-chips">${chips.map((c) => `<span class="filter-chip">${esc(c.label)} <button type="button" class="chip-x" data-action="unlink-shopee" data-id="${p.id}" data-keys="${esc(c.keys.join('\n'))}" aria-label="拿掉">${icon('x')}</button></span>`).join('') || '<span class="text-muted">還沒有</span>'}</div>
    </section>
    ${photoCard(p)}`;
  const file = $('#photo-file');
  if (file) file.onchange = () => addPhotos(file);
}

/**
 * 最近賣了多少（訂單紀錄算的，js/stats.js 的 salesByProduct）＋照這個速度還能賣幾天。
 * 舊的「推估銷量」（匯入盤點表時算的 monthly_out）還有的話一起列，對照用
 */
function salesCard(p, s) {
  const today = db.today();
  const x = salesByProduct(app.allShops().orders, { today }).get(p.id) ?? { recent: 0, recentOrders: 0, total: 0, totalOrders: 0, since: '' };
  const left = x.recent ? daysLeft(p, { ...s, sold30: x.recent }) : null; // 跟列表的「快賣完」同一個算法
  const oldLeft = daysLeft(p, s);
  const old = p.monthly_out ? `<p class="form-hint">以前盤點表推估：每月約 ${fmt(p.monthly_out, 0)} 件${x.recent ? '（最近有訂單，上面照訂單算）' : oldLeft != null ? `，大約還能賣 ${oldLeft} 天` : ''}。</p>` : '';
  if (!x.total && !old) return '';
  return `<div class="price-box sales-box">
    <div class="price-big">
      <div><span>近 30 天賣了</span><b>${fmt(x.recent, 0)} 件</b></div>
      <div><span>訂單</span><b>${x.recentOrders} 筆</b></div>
      ${left != null ? `<div><span>照這個速度還能賣</span><b>${left} 天</b>${left <= LOW_DAYS ? '<span class="tag tag-warn">快賣完</span>' : ''}</div>` : ''}
    </div>
    <p class="form-hint">從訂單紀錄算的（取消的不算）${x.since ? `：讀到 ${esc(x.since)} 以後的訂單，一共 ${fmt(x.total, 0)} 件、${x.totalOrders} 筆` : ''}。</p>
    ${old}
  </div>`;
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
      : `<p class="form-hint">還沒有照片。${p.image ? '揀貨單現在用蝦皮的商品圖；' : ''}加了照片，揀貨單和商品列表就用你的照片（第一張）。</p>`}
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

function lotRow(l, today, normal) {
  const st = expiryStatus(l.expiry, today);
  const exp = l.expiry ? `<span class="tag ${st === 'expired' ? 'tag-bad' : st === 'soon' ? 'tag-warn' : 'tag-plain'}">${esc(l.expiry)} 到期</span>` : '';
  const cond = l.condition && l.condition !== normal ? `<span class="tag tag-warn">${esc(l.condition)}</span>` : '';
  return `<div class="lot-row">
    <span class="lot-qty"><b>${fmt(l.qty, 0)}</b><small>件</small></span>
    <span class="lot-main"><b>${esc(lotPlace(l))}</b> ${exp}${cond}
      <span class="text-muted">${[l.received && `${l.received} 進貨`, l.cost && `進價 ${money(l.cost)}`, l.note].filter(Boolean).map(esc).join(' · ')}</span></span>
    <span class="lot-actions">
      <button type="button" class="btn btn-outline btn-sm" data-action="lot-qty" data-id="${l.id}">調整數量</button>
      <button type="button" class="btn btn-outline btn-sm" data-action="lot-move" data-id="${l.id}">移地點</button>
      ${rowBtn('edit', 'lot-edit', { id: l.id })}
    </span>
  </div>`;
}

// ---------------------------------------------------------------- 視窗

/** 商品詳細的價格：大字＋「改價格」＋最近改過的紀錄（db 的 prices 表，js/catalog.js 存商品時記） */
function priceCard(p) {
  const big = Object.entries(PRICE_FIELDS).map(([f, x]) => // 賣價一樣大；成本是自己看的，小一點、灰一點
    `<div class="${x.sell ? 'sell' : 'cost'}"><span>${x.label}</span><b>${p[f] ? money(p[f]) : '—'}</b></div>`).join('');
  const history = catalog.priceHistory(p.id);
  const row = (h) => `<li><span class="text-muted" title="${esc(h.at)}">${esc(shortAt(h.at))}</span> ${PRICE_FIELDS[h.field]?.label ?? esc(h.field)} ${h.old ? `${money(h.old)} → ` : ''}<b>${h.new ? money(h.new) : '清空'}</b>${h.note ? ` <span class="price-note">${esc(h.note)}</span>` : ''}${h.who ? ` <span class="text-muted">${esc(h.who.split('@')[0])}</span>` : ''}</li>`;
  return `<div class="price-box">
    <div class="price-big">${big}</div>
    <div class="header-actions">
      <button type="button" class="btn btn-outline btn-sm" data-action="edit-price" data-id="${p.id}" title="只改這裡記的價格，蝦皮上不會跟著變（蝦皮已經改好了、或記錯了的時候用）">改本站價格</button>
      <button type="button" class="btn btn-primary btn-sm" data-action="rp-new" data-id="${p.id}" title="要改蝦皮上的價格：請處理的人去改，改好我們的價格跟著改">${icon('tag')}申請蝦皮調價</button></div>
    <p class="form-hint">「改本站價格」只改這裡的紀錄；要改蝦皮上賣的價格請用「申請蝦皮調價」。</p>
  </div>
  ${history.length ? `<details class="price-history"${history.length <= 3 ? ' open' : ''}><summary>價格紀錄（${history.length}）</summary><ul>${history.map(row).join('')}</ul></details>` : ''}`;
}

/** 只改價格的小視窗（最常改的就是價格，不用打開整個編輯） */
function priceModal(id) {
  const p = db.get('catalog', id);
  formModal({
    title: `改本站價格：${productLabel(p)}`,
    subtitle: '只改這裡記的價格，蝦皮上不會跟著變（要改蝦皮的請用「申請蝦皮調價」）。改了會記在「價格紀錄」，備註一起記。',
    values: Object.fromEntries(Object.keys(PRICE_FIELDS).map((f) => [f, p[f]])), // 只給價格：商品自己的備註不能帶進「為什麼改」
    fields: [
      ...priceInputs(),
      { name: 'note', label: '備註（為什麼改，可以不填）', suggest: catalog.priceNotes() },
    ],
    onSave({ note, ...prices }) {
      if (!catalog.savePrices(id, prices, note) && note) toast('價格沒改，備註沒有記（備註跟著價格的改變記）', 'info');
    },
    afterSave: app.render,
  });
}

function productModal(id = null, preset = {}) {
  const p = id ? db.get('catalog', id) : { status: firstOf('status'), ...preset };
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
      ...priceInputs({ section: '價格' }),
      { name: 'option_ids', label: '蝦皮選項ID', section: '其他', placeholder: '例：206911746946', hint: '蝦皮賣家中心商品頁、或訂單上的選項ID，好幾個用逗號分開。對到之後揀貨單就知道它放哪。' },
      { name: 'note', label: '備註', type: 'textarea', rows: 2, hint: '第一行會顯示在揀貨單上。' },
    ],
    onSave({ option_ids: ids, ...v }) {
      const shopee = withOptionIds(id ? p : { shopee: preset.shopee ?? '' }, ids);
      const row = catalog.saveProduct(id, { ...v, shopee, image: p.image ?? '' });
      if (!id) location.hash = `#product=${row.id}`;
    },
    onDelete: id ? () => { deleteProduct(p); return false; } : undefined,
    afterSave: app.render,
  });
}

function deleteProduct(p) {
  const s = stock.productStock(p.id);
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
    values: { condition: firstOf('condition'), received: db.today(), cost: p.cost || '' },
    fields: lotFields(p, [{ name: 'qty', label: '數量', type: 'number', step: 'any', required: true }]),
    submitLabel: '加進庫存',
    onSave(v) { stock.addLot(p, v); },
    afterSave: app.render,
  });
}

const lotAndProduct = (id) => { const l = db.get('lots', id); return [l, l && db.get('catalog', l.product_id)]; };

function lotQtyModal(id) {
  const [l, p] = lotAndProduct(id);
  formModal({
    title: '調整數量',
    subtitle: `${productLabel(p)} · ${lotPlace(l)}${l.expiry ? ` · ${l.expiry} 到期` : ''}，現在 ${fmt(l.qty, 0)} 件`,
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
    subtitle: `${productLabel(p)} · 從 ${lotPlace(l)}（${fmt(l.qty, 0)} 件）`,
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
    onSave(v) { stock.editLot(p, l, v); },
    afterSave: app.render,
  });
}

function linkShopeeModal(id) {
  const p = db.get('catalog', id);
  const items = unmapped().map((x) => ({ ...x, score: score(x, p) })).sort((a, b) => b.score - a.score); // 最像這個商品的排前面
  openModal(`<div class="modal">
    ${modalHeader('加上蝦皮商品')}
    <p class="form-hint modal-subtitle">待出貨清單上還沒對到商品的蝦皮商品，最像的排前面。點一個，就對到「${esc(productLabel(p))}」。</p>
    <div class="sheet-list">${items.map((x) => `<button type="button" class="sheet-choice" data-key="${esc(x.key)}"><b>${esc(x.product)}${x.score >= MIN_SCORE ? ' <span class="tag tag-plain">很像</span>' : ''}</b><span class="text-muted">${esc(pickSub(x))}</span></button>`).join('')
      || '<p class="form-hint">待出貨清單上的蝦皮商品都已經對到商品了。</p>'}</div>
    <div class="form-actions"><span class="spacer"></span><button type="button" class="btn btn-outline" data-action="close-modal">關閉</button></div>
  </div>`);
  modal.querySelector('.sheet-list').onclick = (e) => {
    const b = e.target.closest('[data-key]');
    if (!b) return;
    if (linkItem(id, items.find((x) => x.key === b.dataset.key))) closeModal();
  };
}

/** 把蝦皮商品（pickList 的一列）對到商品 id：提示可以復原。回傳有沒有成功 */
function linkItem(id, item) {
  if (!item) return false;
  try { catalog.linkShopee(id, item.keys); } catch (err) { toast(err.message, 'error'); return false; }
  toastUndo(`已對到「${productLabel(db.get('catalog', id))}」`, () => catalog.unlinkShopee(id, item.keys), { render: () => app.render(), type: 'success' });
  app.render();
  return true;
}

function productFromShopee(key) {
  const x = pickList(app.model().lines).find((i) => i.key === key);
  if (!x) return;
  productModal(null, { name: x.product, spec: x.variant, image: x.image, shopee: joinKeys(x.keys) });
}

// ---------------------------------------------------------------- AI 匯入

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
      <div class="table-wrap"><table class="m-list"><thead><tr><th data-m="top">商品</th><th>狀態</th><th class="num" data-m="end">庫存</th><th>到期</th><th class="num">拍賣價</th></tr></thead><tbody>
      ${plan.map((x) => `<tr><td>${esc(productLabel(x.product))}</td><td>${esc(x.product.status)}</td><td class="num">${fmt(x.lots.reduce((n, l) => n + l.qty, 0), 0)}</td><td>${esc(x.lots.map((l) => l.expiry).filter(Boolean).join('、'))}</td><td class="num">${money(x.product.price_auction)}</td></tr>`).join('')}
      </tbody></table></div>`;
    $('#imp-commit').disabled = !plan.length;
    $('#imp-commit').textContent = `匯入 ${s.total} 個商品`;
  };
  $('#imp-commit').onclick = () => {
    if (!plan) return;
    const n = catalog.importPlan(plan);
    closeModal();
    toast(`匯入 ${n.fresh} 個新商品、${n.lots} 批庫存${n.update ? `，更新 ${n.update} 個` : ''}`);
    app.render();
  };
}

/**
 * 「待確認對應」點進去（view.mapMark）：兩邊名稱並排、為什麼要確認。好幾個商品都對到的只能去商品頁拿掉錯的；
 * 品牌對不上的可以按「對應沒錯」（catalog.confirmMatch），之後包好照扣。不對就去那個商品拿掉這個蝦皮商品
 */
function checkMatch(el) {
  const id = Number(el.dataset.id);
  const keys = el.dataset.keys.split('\n');
  const p = db.get('catalog', id);
  const shopeeName = el.dataset.shopee;
  const multi = !!el.dataset.multi;
  const body = `<dl class="match-compare">
      <dt>蝦皮</dt><dd>${esc(shopeeName)}</dd>
      <dt>對到的商品</dt><dd>${p ? esc(productLabel(p)) : '（商品刪掉了）'}</dd>
    </dl>
    ${alertRow({ title: esc(el.dataset.why), sub: '確認之前，包好時不會扣這一項的庫存', tone: 'warn' })}
    <p class="form-hint">${multi ? '到商品頁把錯的那個商品的這個蝦皮商品拿掉。' : '不對的話，到這個商品把這個蝦皮商品拿掉，再對到正確的商品。'}</p>
    <p><a href="#product=${id}" data-action="goto-product" data-id="${id}">到這個商品 ›</a></p>`;
  if (multi) { openModal(`<div class="modal">${modalHeader('對應待確認')}${body}<div class="form-actions"><span class="spacer"></span><button type="button" class="btn btn-outline" data-action="close-modal">關閉</button></div></div>`); return; }
  confirmModal({ title: '對應待確認', body, label: '對應沒錯', run: () => catalog.confirmMatch(keys), after: () => { toast('記下了：之後包好會扣這個商品的庫存', 'success'); app.render(); } });
}

// ---------------------------------------------------------------- 事件

export const ACTIONS = {
  ...shopeeUi.ACTIONS,
  'check-match': (el) => checkMatch(el),
  'goto-missing': () => $('#pf-missing')?.scrollIntoView({ behavior: 'smooth' }),
  'goto-unmapped': (el) => { // 揀貨單點「未對應」：到商品頁，捲到「還沒對應」裡的那個蝦皮商品、閃一下
    const key = el.dataset.key;
    scrollAfterRender(() => {
      const row = [...document.querySelectorAll('#page [data-shopee]')].find((r) => r.dataset.shopee === key);
      if (row) { row.scrollIntoView({ block: 'center', behavior: 'instant' }); row.classList.add('flash'); }
    });
    go('#products');
  },
  'pf-only': (el) => { state.filters = { [el.dataset.group]: el.dataset.value }; state.limit = PAGE_SIZE; app.render(); }, // 只留這一個篩選（蝦皮庫存那行的連結）
  'pf-adv': (el) => { state.filtersOpen = !state.filtersOpen; $('#pf-more').hidden = !state.filtersOpen; el.setAttribute('aria-expanded', state.filtersOpen); }, // 只開關，不用重畫
  'pf-clear': () => { state.filters = {}; state.limit = PAGE_SIZE; app.render(); },
  pf: (el) => { const k = el.dataset.group; state.filters[k] = state.filters[k] === el.dataset.value ? '' : el.dataset.value; state.limit = PAGE_SIZE; app.render(); },
  'pf-rows': () => { state.limit += PAGE_SIZE; app.render(); },
  'pf-more': (el) => { state.more[el.dataset.group] = !state.more[el.dataset.group]; app.render(); },
  'fill-locations': () => fillLocationsModal(shownIds, { afterSave: app.render }),
  'new-product': () => productModal(),
  'edit-product': (el) => productModal(Number(el.dataset.id)),
  'edit-price': (el) => priceModal(Number(el.dataset.id)),
  'product-from-shopee': (el) => productFromShopee(el.dataset.key),
  'link-guess': (el) => linkItem(Number(el.dataset.id), unmapped().find((x) => x.key === el.dataset.key)),
  'link-shopee': (el) => linkShopeeModal(Number(el.dataset.id)),
  'unlink-shopee': (el) => { catalog.unlinkShopee(Number(el.dataset.id), el.dataset.keys.split('\n')); app.render(); },
  'add-lot': (el) => addLotModal(Number(el.dataset.id)),
  'lot-qty': (el) => lotQtyModal(Number(el.dataset.id)),
  'lot-move': (el) => lotMoveModal(Number(el.dataset.id)),
  'lot-edit': (el) => lotEditModal(Number(el.dataset.id)),
  'edit-list': (el) => editList(el.dataset.list),
  'import-products': () => importModal(),
  'photo-delete': (el) => {
    const ph = photos.remove(Number(el.dataset.id));
    if (!ph) return;
    app.render();
    toastUndo('已刪除照片', () => photos.restore(ph), { render: () => app.render(), timeout: 6000 });
  },
  'imp-open-ai': (el) => { openAI(el, IMPORT_PROMPT).then(() => toast(`已複製提示詞，到 ${el.dataset.site} 貼上`, 'info')).catch(() => {}); },
  'imp-copy-prompt': () => copyText(IMPORT_PROMPT, '已複製提示詞'),
};

