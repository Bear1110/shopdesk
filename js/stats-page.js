// 統計頁（#stats=<分頁>）：上面選賣場、期間（7 天／30 天／讀到的全部／自訂日期），下面四個分頁共用：
//   總覽（數字卡、每天、各賣場，加上商品／庫存／買家的重點，點「看全部 ›」到那個分頁）
//   商品（商品排行，可以換排序、一直往下看）、買家（買家、物流、星期幾、幾點下單）、
//   庫存（快賣完、賣完了、快過期、賣不動、壓最多錢，數字卡切換；看全部賣場、不看期間）。
// 總覽一頁回答「最近生意怎樣、有沒有要處理的」，細的才進分頁（清單很長時不用滑過一整排商品才看到庫存）。
// 規則在 js/stats.js（有測試）；這裡只畫。圖是 CSS 長條（沒有圖表套件），滑過看數字。
// 訂單紀錄只讀最後一段（約一個半月，docs/decisions.md 3），「全部」就是讀到的那些。

import * as db from './db.js';
import { model } from './model.js';
import { shortAt } from './time.js';
import { productRows, stockByProduct, stockLists, LOW_DAYS, EXPIRY_DAYS, productLabel } from './inventory.js';
import { periodStats, firstDay, change, recentSold, lastSold, ordersSince, sortTop, statsRange, idleWindow, IDLE_DAYS } from './stats.js';
import { esc, fmt, icon, guide, info, local, optionsOf } from './ui.js';
import { firstOf } from './lists.js';
import { page, render, current, sourceProblem, shopTabs, shopTag, shopColor, bindShopTab, priceMark, tile, moreBtn, bigMoney, go, subTabs } from './view.js';

const VIEWS = { overview: '總覽', products: '商品', buyers: '買家', stock: '庫存' }; // 分頁：網址 #stats=products（總覽是 #stats）
const PERIODS = { 7: '7 天', 30: '30 天', all: '全部', custom: '自訂' };
const METRICS = { orders: '訂單', revenue: '營業額', units: '件數' };
const TOP_SORTS = { units: '件數', revenue: '營業額', orders: '訂單' }; // 商品排行照什麼排（stats.sortTop）
const WEEKDAYS = ['日', '一', '二', '三', '四', '五', '六'];
const money = (n) => `$${fmt(n, 0)}`;
const pct = (n, total) => (total ? `${fmt((n / total) * 100, 0)}%` : '—');
const note = (text) => (text ? `<small class="stat-note">${text}</small>` : '');
const avg = (x) => (x.priced ? x.revenue / x.priced : 0);
/** 分段按鈕（<select data-segmented>）：opts { 值: 字 } */
const seg = (id, label, opts, cur) => `<select id="${id}" data-segmented aria-label="${label}">${optionsOf(Object.entries(opts), cur)}</select>`;

// 每台裝置自己記：期間、自訂的起訖、每天的圖看什麼、商品排行照什麼排、賣不動看幾天
const OLD_KEYS = { period: 'statsPeriod', idleDays: 'idleDays' }; // 改名前存的（還沒選過新的就用它）
const pref = (k, def) => local.get(`stats.${k}`, OLD_KEYS[k] ? local.get(OLD_KEYS[k], def) : def);
/** 記的值不在選項裡（改版拿掉了）就用預設 */
const choice = (k, opts, def) => { const v = pref(k, def); return v in opts ? v : def; };
const setPref = (k, v) => { local.set(`stats.${k}`, v); render(); };
const PAGE = { top: 20, buyers: 10, stock: 20 }; // 一次多看幾筆
let shown = { ...PAGE }; // 「再看 N 筆」按過幾次；換期間、換賣場就收回來（換分頁不收：各分頁的清單不一樣）
let shownKey = '';

/** 「比前 7 天 +12%」：前一段沒資料就不寫 */
function delta(now, before, label) {
  const c = change(now, before);
  if (c == null) return '';
  const up = c >= 0;
  return `<small class="stat-delta ${up ? 'up' : 'down'}" title="前一段（${esc(label)}）：${fmt(before, 0)}">${up ? '▲' : '▼'} ${pct(Math.abs(c), 1)}</small>`;
}

/**
 * 長條圖（每天、星期幾、幾點）：bars [{ label, title, segs: [{ v, cls }], none }]，ticks 要寫字的 x 標籤（其他留空，太擠）。
 * none：那天沒有資料（訂單紀錄還沒開始），畫成斜線底的空格，不畫成 0。
 * 堆疊的每一段用 cls 上色（賣場：shop-cN；單一系列：沒有 cls 用主色）。maxLabel：最上面刻度怎麼寫（錢加 $）
 */
function bars(list, { ticks = () => true, maxLabel = (n) => fmt(n, 0) } = {}) {
  const max = Math.max(1, ...list.map((b) => b.segs.reduce((n, s) => n + s.v, 0)));
  return `<div class="chart" role="img" aria-label="${esc(list.map((b) => b.title).join('；'))}">
    <span class="chart-max">${maxLabel(max)}</span>
    <div class="bars">${list.map((b, i) => `<div class="bar${b.none ? ' bar-none' : ''}" title="${esc(b.title)}">
      <div class="bar-stack">${b.segs.filter((s) => s.v).map((s) => `<span class="seg ${s.cls ?? ''}" data-h="${(s.v / max) * 100}"></span>`).join('')}</div>
      <span class="bar-x">${ticks(i) ? esc(b.label) : ''}</span></div>`).join('')}</div></div>`;
}

/** 「再顯示 N 筆」：key 是 PAGE 的哪一個清單 */
const more = (key, total) => moreBtn({ action: 'stats-more', data: ` data-list="${key}"`, shown: shown[key], total, step: PAGE[key], unit: '筆' });

const viewHref = (k) => `#stats${k === 'overview' ? '' : `=${k}`}`;
/** 「看全部 ›」：總覽的重點連到分頁 */
const seeAll = (view, label) => `<a class="stat-see-all" href="${viewHref(view)}">${label} ›</a>`;

export function renderStats(arg) {
  const view = VIEWS[arg] ? arg : 'overview';
  const m = current(); // 選了賣場就只看那個賣場
  const problem = sourceProblem(m);
  const orders = m.orders;
  const today = m.today;
  const start = firstDay(orders);
  const period = choice('period', PERIODS, '30');
  const r = statsRange({ period, from: pref('from', ''), to: pref('to', '') }, today, start);
  const key = `${m.shop}|${r.from}|${r.to}`;
  if (key !== shownKey) { shown = { ...PAGE }; shownKey = key; }
  const stockOnly = view === 'stock'; // 庫存看全部賣場、不看期間：上面的選擇不放（放了也沒作用）
  const s = stockOnly ? null : periodStats(orders, { from: r.from, to: r.to });
  const stock = () => stockData(today, m.shop ? model().orders : orders); // 庫存看全部賣場（沒選賣場時就是同一份訂單）；要畫才算
  const custom = period === 'custom' && !stockOnly ? `<div class="stats-range">
      <label>從 <input type="date" id="stats-from" value="${r.from}"${start ? ` min="${start}"` : ''} max="${today}"></label>
      <label>到 <input type="date" id="stats-to" value="${r.to}"${start ? ` min="${start}"` : ''} max="${today}"></label>
      ${start ? `<small class="stat-note">訂單紀錄從 ${esc(shortAt(start))} 開始</small>` : ''}
    </div>` : '';
  const empty = problem || (s && !s.orders && !s.cancelled ? `<div class="empty-state">這段期間沒有訂單。${s.undated ? `（有 ${s.undated} 筆訂單沒有下單時間、也沒有撈取時間，不知道是哪天的，沒算）` : ''}</div>` : '');
  const body = empty && !stockOnly ? () => card(`${view === 'overview' ? HOW : ''}${empty}`) : {
    overview: () => overviewCard(s, r, m, orders, start) + highlights(s, stock(), m.shop),
    products: () => topCard(s),
    buyers: () => buyerCard(s) + patternCard(s),
    stock: () => stockCard(stock()),
  }[view];

  page.innerHTML = `
    <section class="card stats-head">
      <div class="card-header">
        <h3>${icon('chart')}統計<small class="card-meta">${stockOnly ? '全部賣場 · 今天的庫存' : `${esc(shortAt(r.from))}～${esc(shortAt(r.to))} · ${s.days.length} 天${start && start > r.from ? ` · 資料從 ${esc(shortAt(start))} 開始` : ''}`}</small></h3>
        ${stockOnly ? '' : `<div class="header-actions">${shopTabs(m)}${seg('stats-period', '期間', PERIODS, period)}</div>`}
      </div>
      ${custom}
      ${subTabs(Object.entries(VIEWS).map(([k, v]) => [k, viewHref(k), v]), view, '統計分頁')}
    </section>
    ${body()}`;
  for (const el of page.querySelectorAll('.seg[data-h]')) el.style.height = `${el.dataset.h}%`; // CSP：高度用 JS 設，不寫 style 屬性
  const on = (id, fn) => { const el = page.querySelector(id); if (el) el.onchange = () => fn(el.value); };
  on('#stats-period', (v) => setPref('period', v));
  on('#stats-from', (v) => v && setPref('from', v));
  on('#stats-to', (v) => v && setPref('to', v));
  on('#stats-metric', (v) => setPref('metric', v));
  on('#stats-sort', (v) => setPref('sort', v));
  on('#idle-days', (v) => setPref('idleDays', v));
  bindShopTab();
}

const card = (html) => `<section class="card">${html}</section>`;
const catalogById = () => new Map(db.all('catalog').map((p) => [p.id, p]));
const productLink = (p) => `<a href="#product=${p.id}">${esc(productLabel(p))}</a>`;
const buyerName = (b) => `${esc(b.buyer)}${b.orders > 1 ? ' <span class="tag tag-plain">回頭客</span>' : ''}`;
const buyersHead = (s) => `買家 <small>${s.buyers.length} 位 · 回頭客 ${s.returning} 位</small>`;

const HOW = guide('數字怎麼算', `從試算表「訂單紀錄」算（只讀最後一段，約一個半月）。哪天的訂單：看下單時間，AI agent 沒填的話用撈到的那天（只是大概）。
  取消的不算。營業額：買家實付，沒有的話各商品小計（或單價×數量）加起來；都沒有的訂單不算錢。「▲▼」是跟前一段一樣長的期間比。
  商品的營業額：照小計的比例分這筆訂單的實付（含運費、折扣），所以加起來等於營業額。回頭客：這段期間下單 2 次以上的買家。`);

/** 總覽：數字卡（跟前一段比）、每天、各賣場 */
function overviewCard(s, r, m, orders, start) {
  const prev = r.comparable ? periodStats(orders, { from: r.prevFrom, to: r.prevTo }) : null; // 跟前一段一樣長的比
  const vs = (now, before) => (prev ? delta(now, before, `${prev.from}～${prev.to}`) : '');
  return card(`${HOW}
      <div class="stat-tiles cols-6">
        ${tile('營業額', s.priced ? money(s.revenue) : '—', `${s.priced ? vs(s.revenue, prev?.revenue) : ''}${note(s.priced < s.orders ? `${s.orders - s.priced} 筆沒填售價，沒算進去` : '')}`)}
        ${tile('訂單', `${fmt(s.orders, 0)} <small>筆</small>`, vs(s.orders, prev?.orders))}
        ${tile('件數', `${fmt(s.units, 0)} <small>件</small>`, vs(s.units, prev?.units))}
        ${tile('平均一筆', s.priced ? money(avg(s)) : '—', `${s.priced ? vs(avg(s), prev && avg(prev)) : ''}${note(s.priced < s.orders ? `只算有價格的 ${s.priced} 筆` : '')}`)}
        ${tile('買家', s.buyers.length ? `${fmt(s.buyers.length, 0)} <small>位</small>` : '—', note(s.buyers.length ? `回頭客 ${s.returning} 位（${pct(s.returning, s.buyers.length)}）` : '訂單沒有買家帳號'))}
        ${tile('取消', `${fmt(s.cancelled, 0)} <small>筆</small>`, note(`佔 ${pct(s.cancelled, s.orders + s.cancelled)}，不算進其他數字`))}
      </div>
      ${dailyChart(s, m, start)}
      ${m.multiShop && s.shops.length > 1 ? shopTable(s, m) : ''}`);
}

/** 總覽下面的重點：賣最多前 5、庫存要處理的、花最多的買家，各自「看全部 ›」 */
function highlights(s, stock, shop) {
  const li = (name, right) => `<li><span>${name}</span><span>${right}</span></li>`;
  const products = catalogById();
  const top = s.top.slice(0, 5).map((t) => li(nameCell(t, products), `${fmt(t.units, 0)} 件`)).join('');
  const buyers = s.buyers.slice(0, 3).map((b) => li(buyerName(b), b.revenue ? money(b.revenue) : `${b.orders} 筆`)).join('');
  const stockCol = stock ? `<div><h4 class="stat-h">庫存${shop ? ' <small>全部賣場</small>' : ''}</h4><ul class="stat-list">${
    ['low', 'out', 'expiring', 'idle'].map((k) => li(`<a href="${viewHref('stock')}" data-action="stats-stock-list" data-list="${k}">${STOCK_LISTS[k].label}</a>`,
      k === 'idle' && !stock.w.ready ? '紀錄還不夠' : `${stock.lists[k].length} 項`)).join('')
  }</ul>${seeAll('stock', '看庫存')}</div>` : '';
  return card(`<div class="stat-cols${stock ? ' cols-3' : ''}">
      <div><h4 class="stat-h">賣最多</h4><ul class="stat-list">${top || '<li>沒有。</li>'}</ul>${seeAll('products', '看全部商品')}</div>
      ${stockCol}
      <div><h4 class="stat-h">${buyersHead(s)}</h4><ul class="stat-list">${buyers || '<li>訂單沒有買家帳號。</li>'}</ul>${seeAll('buyers', '看買家')}</div>
    </div>`);
}

/** 買家分頁下面：星期幾、幾點下單（什麼時候單多） */
function patternCard(s) {
  return card(`<div class="stat-cols">
      <div><h4 class="stat-h">星期幾比較多單</h4>
        ${bars(s.weekday.map((n, i) => ({ label: WEEKDAYS[i], title: `星期${WEEKDAYS[i]}：${n} 筆`, segs: [{ v: n }] })))}</div>
      ${s.hasHours ? `<div><h4 class="stat-h">幾點下單</h4>
        ${bars(s.hours.map((n, h) => ({ label: `${h} 點`, title: `${h}:00～${h}:59：${n} 筆`, segs: [{ v: n }] })), { ticks: (h) => h % 6 === 0 })}</div>` : ''}
    </div>`);
}

/** 每天的長條：可以換看訂單／營業額／件數；看全部賣場、有好幾個時照賣場分顏色。start 之前的日子沒有紀錄（不是 0 單），另外畫 */
function dailyChart(s, m, start) {
  const metric = choice('metric', METRICS, 'orders');
  const stacked = m.multiShop;
  const order = (shop) => m.shopNames.indexOf(shop);
  const show = (n) => (metric === 'revenue' ? money(n) : fmt(n, 0));
  const segsOf = (d) => (stacked ? [...d.shops].sort((a, b) => order(a[0]) - order(b[0])).map(([shop, x]) => ({ v: x[metric], cls: shopColor(shop, m.shopNames) })) : [{ v: d[metric] }]);
  const title = (d) => `${d.day}（${WEEKDAYS[d.weekday]}）：${d.orders} 筆、${d.units} 件${d.revenue ? `、${money(d.revenue)}` : ''}${stacked && d.orders ? `（${[...d.shops].map(([k, x]) => `${k || '沒寫賣場'} ${show(x[metric])}`).join('、')}）` : ''}`;
  const n = s.days.length;
  const step = Math.ceil(n / 6); // x 軸最多寫 6、7 個日期（手機放得下）；最後一天一定寫，太靠近它的那個不寫
  const tick = (i) => i === n - 1 || (i % step === 0 && n - 1 - i >= step * 0.6);
  const list = s.days.map((d) => ({ label: shortAt(d.day), ...(start && d.day < start
    ? { title: `${d.day}：沒有資料（訂單紀錄從 ${start} 開始）`, segs: [], none: true }
    : { title: title(d), segs: segsOf(d) }) }));
  return `<div class="stat-h-row"><h4 class="stat-h">每天</h4>${seg('stats-metric', '看什麼', METRICS, metric)}</div>
    ${bars(list, { ticks: tick, maxLabel: show })}
    ${list.some((b) => b.none) ? `<p class="chart-legend"><span><span class="legend-none" aria-hidden="true"></span>斜線：沒有資料（訂單紀錄從 ${esc(shortAt(start))} 開始），不是沒賣</span></p>` : ''}
    ${stacked ? `<p class="chart-legend">${m.shopNames.map((x) => shopTag(x, null, m.shopNames)).join('')}</p>` : ''}`;
}

/** 各賣場：筆數、件數、營業額、佔幾成 */
function shopTable(s, m) {
  return `<div class="table-wrap"><table class="stat-table m-list"><thead><tr><th data-m="top">賣場</th><th class="num">訂單</th><th class="num">件數</th><th class="num" data-m="end">營業額</th><th class="num">佔</th></tr></thead><tbody>
    ${s.shops.map((x) => `<tr><td>${shopTag(x.shop, null, m.shopNames)}</td><td class="num">${fmt(x.orders, 0)}</td><td class="num">${fmt(x.units, 0)}</td><td class="num">${x.revenue ? money(x.revenue) : '—'}</td><td class="num">${pct(x.orders, s.orders)}</td></tr>`).join('')}
  </tbody></table></div>`;
}

/**
 * 商品排行的名稱格：對到商品的連到商品頁；還沒填賣價的標「沒填價格」，點了直接開「改價格」（賣得好卻不知道賣多少，最該補）。
 * 還沒對到商品的標「蝦皮」（要先對應才有價格可以填）
 */
function nameCell(t, products) {
  const p = t.productId && products.get(t.productId);
  if (!p) return `${esc(t.name)} <span class="tag tag-plain" title="還沒對到商品">蝦皮</span>`;
  return `<a href="#product=${p.id}">${esc(t.name)}</a>${priceMark(p)}`;
}

/** 商品排行的數字欄（順序固定；排序用的那一欄在手機上放第一行右邊） */
const TOP_COLS = [['units', '件數'], ['revenue', '營業額'], ['orders', '訂單']];

/** 商品排行：全部商品，照件數／營業額／訂單排，一次 20 筆往下看。最後一欄：照件數、營業額排是佔全部的幾成；照訂單排是幾成訂單有買（加起來不是 100%） */
function topCard(s) {
  const by = choice('sort', TOP_SORTS, 'units');
  const list = sortTop(s.top, by);
  const products = catalogById();
  const shareHead = by === 'orders' ? '幾成訂單有買' : '佔';
  const col = (k, v) => `<td class="num">${k === by ? `<b>${v}</b>` : v}</td>`; // 照 TOP_COLS 的順序
  return card(`
    <div class="card-header">
      <h3>${icon('tag')}商品排行${info('同一個商品兩個賣場都有賣的合成一列（對到同一個商品）。還沒對到商品的寫蝦皮的名稱。\n「佔」：照件數、營業額排時，是佔這段期間全部的幾成（加起來 100%）。\n「幾成訂單有買」：照訂單排時，這段期間的訂單有幾成買了這個商品。一筆訂單常有好幾個商品，所以加起來會超過 100%。')}<small class="card-meta">共 ${fmt(list.length, 0)} 種</small></h3>
      <div class="header-actions">${seg('stats-sort', '排序', TOP_SORTS, by)}</div>
    </div>
    ${list.length ? '' : '<p class="form-hint">這段期間沒有賣出的商品（訂單都取消了）。</p>'}
    <div class="table-wrap"><table class="stat-table top-table m-list"><thead><tr><th data-m="top"></th><th data-m="top">商品</th>${TOP_COLS.map(([k, label]) => `<th class="num"${k === by ? ' data-m="end"' : ''}>${label}</th>`).join('')}<th class="num wide-only" data-m="hide">${shareHead}</th></tr></thead><tbody>
      ${list.slice(0, shown.top).map((t, i) => `<tr><td class="num text-muted">${i + 1}</td><td>${nameCell(t, products)}</td>${col('units', fmt(t.units, 0))}${col('revenue', t.revenue ? money(t.revenue) : '—')}${col('orders', fmt(t.orders, 0))}<td class="num text-muted wide-only">${pct(t[by], s[by])}</td></tr>`).join('')}
    </tbody></table></div>
    ${more('top', list.length)}`);
}

/** 買家（花最多的在前，回頭客標出來）＋物流方式 */
function buyerCard(s) {
  if (!s.buyers.length && !s.carriers.length) return card('<p class="form-hint">訂單沒有買家帳號、物流方式。</p>');
  const buyers = s.buyers.length ? `<div><h4 class="stat-h">${buyersHead(s)}</h4>
    <div class="table-wrap"><table class="stat-table m-list"><thead><tr><th data-m="top">買家</th><th class="num">訂單</th><th class="num" data-m="end">花了</th><th class="num">最近</th></tr></thead><tbody>
      ${s.buyers.slice(0, shown.buyers).map((b) => `<tr><td>${buyerName(b)}</td><td class="num">${fmt(b.orders, 0)}</td><td class="num">${b.revenue ? money(b.revenue) : '—'}</td><td class="num">${esc(shortAt(b.last))}</td></tr>`).join('')}
    </tbody></table></div>${more('buyers', s.buyers.length)}</div>` : '';
  const carriers = s.carriers.length ? `<div><h4 class="stat-h">物流方式${s.shipped < s.orders ? ` <small>${s.orders - s.shipped} 筆沒寫，沒算</small>` : ''}</h4>
    <div class="table-wrap"><table class="stat-table m-list"><thead><tr><th data-m="top">物流</th><th class="num" data-m="end">訂單</th><th class="num">佔</th></tr></thead><tbody>
      ${s.carriers.map((c) => `<tr><td>${esc(c.carrier)}</td><td class="num">${fmt(c.orders, 0)}</td><td class="num">${pct(c.orders, s.shipped)}</td></tr>`).join('')}
    </tbody></table></div></div>` : '';
  return card(`
    <div class="card-header"><h3>${icon('users')}買家與物流</h3></div>
    <div class="stat-cols">${buyers}${carriers}</div>`);
}

/**
 * 庫存的資料（全部賣場的訂單、不管上面選哪個）：五張清單（inventory.stockLists）、壓了多少錢、賣不動看幾天（w，stats.idleWindow）。
 * 訂單紀錄還不到選的天數（w.ready false）就不判斷賣不動：沒撈到的會全被算成沒賣，紀錄只有幾天時幾乎全部商品都會變「賣不動」。
 * 總覽的重點和庫存分頁共用；還沒有商品回傳 null
 */
function stockData(today, allOrders) {
  const products = db.all('catalog');
  if (!products.length) return null;
  const since = ordersSince(allOrders);
  const w = idleWindow(since, today, Number(pref('idleDays', 30)));
  const rows = productRows(products, stockByProduct(db.all('lots'), today), today, recentSold(allOrders, today));
  const lists = stockLists(rows, { lastSold: lastSold(allOrders), idleFrom: w.ready ? w.idleFrom : '', selling: firstOf('status') });
  const inStock = rows.filter((x) => x.s.qty > 0);
  const sum = (xs, k = 'value') => xs.reduce((n, x) => n + x.worth[k], 0);
  return { lists, inStock: inStock.length, worth: sum(inStock), estimated: sum(inStock, 'estimated'), w, since };
}

/** 一格：表頭、內容 */
const STOCK_COLS = {
  left: ['約幾天賣完', (x) => (x.left == null ? '—' : `<b>${x.left}</b> 天`)],
  qty: ['庫存', (x) => fmt(x.s.qty, 0)],
  sold: ['30 天賣', (x) => fmt(x.s.sold30, 0)],
  last: ['上次賣', (x) => (x.last ? esc(shortAt(x.last)) : '沒賣過')],
  expiry: ['到期', (x) => `${esc(x.s.expiry.replaceAll('-', '/'))}${x.s.expiryStatus === 'expired' ? ' <span class="tag tag-bad">過期了</span>' : ''}`],
  worth: ['壓的錢', (x) => (x.worth.value ? `${money(x.worth.value)}${x.worth.estimated ? ' <span class="tag tag-plain" title="有批次沒填成本，用售價估">含售價估</span>' : ''}` : '—')],
};
const items = (n) => `${fmt(n, 0)} <small>項</small>`;
/**
 * 庫存分頁的五張清單：數字卡就是切換鈕。cols 手機也看得到（商品＋兩欄），wide 只在電腦、平板。
 * tile(d)：數字卡的大字、小字（d：stockData）；tileLabel：卡上的字跟清單標題不一樣時寫
 */
const STOCK_LISTS = {
  low: { label: '快賣完', cols: ['left', 'qty'], wide: ['sold', 'worth'], none: `沒有 ${LOW_DAYS} 天內會賣完的。`,
    tile: (d) => [items(d.lists.low.length), `${LOW_DAYS} 天內會賣完`] },
  out: { label: '賣完了', cols: ['sold', 'last'], wide: [], none: '沒有：最近 30 天有人買的商品都還有庫存。',
    tile: (d) => [items(d.lists.out.length), '沒庫存、最近有人買'] },
  expiring: { label: '快過期', cols: ['expiry', 'qty'], wide: ['worth'], none: `沒有 ${EXPIRY_DAYS} 天內到期的。`,
    tile: (d) => {
      const expired = d.lists.expiring.filter((x) => x.s.expiryStatus === 'expired').length;
      return [items(d.lists.expiring.length), expired ? `其中 ${expired} 項過期了` : `${EXPIRY_DAYS} 天內到期`];
    } },
  idle: { label: '賣不動', cols: ['last', 'worth'], wide: ['qty'], none: '沒有。',
    tile: (d) => {
      if (!d.w.ready) return ['—', '紀錄還不夠'];
      const worth = d.lists.idle.reduce((n, x) => n + x.worth.value, 0);
      return [items(d.lists.idle.length), worth ? `壓 ${money(worth)}` : `${d.w.days} 天沒賣`];
    } },
  worth: { label: '壓最多錢', tileLabel: '壓的錢', cols: ['worth', 'qty'], wide: ['sold', 'left'], none: '還沒填成本或售價，算不出壓多少錢。',
    tile: (d) => [d.worth ? bigMoney(d.worth) : '—', d.estimated ? `成本 ${money(d.worth - d.estimated)} ＋ 售價估 ${money(d.estimated)}` : `${fmt(d.inStock, 0)} 種有庫存，都用成本算`] },
};

/** 賣不動那張清單的標題右邊（選幾天）和說明 */
function idleExtras({ w, since }) {
  const head = w.options.length > 1 ? seg('idle-days', '幾天沒賣', Object.fromEntries(w.options.map((d) => [d, `${d} 天沒賣`])), w.days) : `<small class="text-muted">${w.days} 天沒賣</small>`;
  let hint = '';
  if (!since) hint = '還沒有訂單紀錄，看不出哪些賣不動。';
  else if (!w.ready) hint = `訂單紀錄從 ${esc(shortAt(since))} 開始，才 ${w.covered} 天，還看不出哪些賣不動；${esc(shortAt(w.readyOn))} 之後就看得到 ${w.days} 天沒賣的。`;
  else if (w.covered < IDLE_DAYS.at(-1)) hint = `更長的天數要等訂單紀錄累積（現在有 ${w.covered} 天）。`;
  return { head, hint };
}

/** 庫存分頁：上面五張數字卡（點了切換下面的清單），下面一張全寬的表 */
function stockCard(d) {
  if (!d) return card('<div class="empty-state">還沒有商品。到「商品」頁新增或匯入。</div>');
  const cur = choice('stockList', STOCK_LISTS, 'low');
  const L = STOCK_LISTS[cur];
  const list = d.lists[cur];
  const tileBtn = (k, x = STOCK_LISTS[k]) => {
    const [value, sub] = x.tile(d);
    return tile(x.tileLabel ?? x.label, value, note(sub), { on: k === cur, attrs: `data-action="stats-stock-list" data-list="${k}"` });
  };
  const cols = [...L.cols.map((key) => ({ key, cls: 'num' })), ...L.wide.map((key) => ({ key, cls: 'num wide-only' }))];
  const table = list.length ? `<div class="table-wrap"><table class="stat-table stock-table m-list"><thead><tr><th data-m="top">商品</th>${cols.map((c, i) => `<th class="${c.cls}"${i === 0 ? ' data-m="end"' : c.cls.includes('wide-only') ? ' data-m="hide"' : ''}>${STOCK_COLS[c.key][0]}</th>`).join('')}</tr></thead><tbody>
      ${list.slice(0, shown.stock).map((x) => `<tr><td>${productLink(x.p)}</td>${cols.map((c) => `<td class="${c.cls}">${STOCK_COLS[c.key][1](x)}</td>`).join('')}</tr>`).join('')}
    </tbody></table></div>${more('stock', list.length)}` : '';
  const idle = cur === 'idle' ? idleExtras(d) : { head: '', hint: '' };
  const hint = idle.hint || (!list.length ? L.none : cur === 'worth' && d.estimated ? `其中 ${money(d.estimated)} 是沒填成本、用售價估的（會比真的成本高）；標「含售價估」的商品補上成本就準了。` : '');
  return card(`
    <div class="card-header"><h3>${icon('box')}庫存健康${info(`全部賣場的訂單，不管上面選哪個賣場。\n快賣完：照最近 30 天的賣法，${LOW_DAYS} 天內會賣完（沒訂單的用以前盤點表的推估）。\n賣完了：沒庫存，但最近 30 天有人買，最該補貨。\n快過期：有庫存、最早的一批 ${EXPIRY_DAYS} 天內到期（或已經過期）。\n賣不動：有庫存、最近幾天（可以選）一件都沒賣，壓的錢多的在前面。\n壓的錢：每批用進價，沒填用商品成本，再沒有用售價估。`)}<small class="card-meta">全部賣場 · ${fmt(d.inStock, 0)} 種有庫存</small></h3></div>
    <div class="stat-tiles stock-tiles">${Object.keys(STOCK_LISTS).map((k) => tileBtn(k)).join('')}</div>
    <div class="stat-h-row"><h4 class="stat-h">${L.label} <small>${list.length} 項</small></h4>${idle.head}</div>
    ${hint ? `<p class="form-hint">${hint}</p>` : ''}
    ${table}`);
}

export const ACTIONS = {
  'stats-more': (el) => { shown[el.dataset.list] += PAGE[el.dataset.list]; render(); },
  // 庫存的清單：數字卡、總覽的庫存欄都用；換清單時「再顯示」收回來
  'stats-stock-list': (el) => {
    local.set('stats.stockList', el.dataset.list);
    shown.stock = PAGE.stock;
    go(viewHref('stock'));
  },
};
