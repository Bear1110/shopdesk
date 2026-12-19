// 統計頁（#stats）：一段期間（7 天／30 天／讀到的全部／自訂日期）的
//   概況（營業額、訂單、件數、客單價、買家、取消）→ 每天（可以換看訂單／營業額／件數）、各賣場、星期幾、幾點下單 →
//   商品排行（可以換排序、一直往下看）→ 買家、物流方式 → 庫存健康（快賣完、賣不動）。
// 規則在 js/stats.js（有測試）；這裡只畫。圖是 CSS 長條（沒有圖表套件），滑過看數字。
// 訂單紀錄只讀最後一段（約一個半月，docs/decisions.md 3），「全部」就是讀到的那些。

import * as db from './db.js';
import { model } from './model.js';
import { shiftDay, shortAt } from './time.js';
import { productRows, stockByProduct, daysLeft, isLow, isIdle, LOW_DAYS, productLabel } from './inventory.js';
import { periodStats, firstDay, change, recentSold, lastSold, ordersSince, sortTop, TOP_SORTS, IDLE_DAYS } from './stats.js';
import { esc, fmt, icon, guide, info, local } from './ui.js';
import { page, render, current, sourceProblem, shopTabs, shopTag, shopColor, bindShopTab, priceMark, tile } from './view.js';

const PERIODS = { 7: '7 天', 30: '30 天', all: '全部', custom: '自訂' };
const METRICS = { orders: '訂單', revenue: '營業額', units: '件數' };
const WEEKDAYS = ['日', '一', '二', '三', '四', '五', '六'];
const money = (n) => `$${fmt(n, 0)}`;
const pct = (n, total) => (total ? `${fmt((n / total) * 100, 0)}%` : '—');
const dayCount = (from, to) => Math.round((Date.parse(to) - Date.parse(from)) / 86400000) + 1;

// 每台裝置自己記：期間、自訂的起訖、每天的圖看什麼、商品排行照什麼排、賣不動看幾天
const pref = (k, def) => local.get(`stats.${k}`, def);
const setPref = (k, v) => { local.set(`stats.${k}`, v); render(); };
const PAGE = { top: 20, buyers: 10, low: 10, idle: 10 }; // 一次多看幾筆
let shown = { ...PAGE }; // 「再看 N 筆」按過幾次；換期間、換賣場就收回來
let shownKey = '';

/** 「比前 7 天 +12%」：前一段沒資料就不寫 */
function delta(now, before, label) {
  const c = change(now, before);
  if (c == null) return '';
  const up = c >= 0;
  return `<small class="stat-delta ${up ? 'up' : 'down'}" title="前一段（${esc(label)}）：${fmt(before, 0)}">${up ? '▲' : '▼'} ${fmt(Math.abs(c) * 100, 0)}%</small>`;
}

/**
 * 長條圖（每天、星期幾、幾點）：bars [{ label, title, segs: [{ v, cls }] }]，ticks 要寫字的 x 標籤（其他留空，太擠）。
 * 堆疊的每一段用 cls 上色（賣場：shop-cN；單一系列：沒有 cls 用主色）。maxLabel：最上面刻度怎麼寫（錢加 $）
 */
function bars(list, { ticks = () => true, maxLabel = (n) => fmt(n, 0) } = {}) {
  const max = Math.max(1, ...list.map((b) => b.segs.reduce((n, s) => n + s.v, 0)));
  return `<div class="chart" role="img" aria-label="${esc(list.map((b) => b.title).join('；'))}">
    <span class="chart-max">${maxLabel(max)}</span>
    <div class="bars">${list.map((b, i) => `<div class="bar" title="${esc(b.title)}">
      <div class="bar-stack">${b.segs.filter((s) => s.v).map((s) => `<span class="seg ${s.cls ?? ''}" data-h="${(s.v / max) * 100}"></span>`).join('')}</div>
      <span class="bar-x">${ticks(i) ? esc(b.label) : ''}</span></div>`).join('')}</div></div>`;
}

/** 「再看 N 筆」：還有沒列出來的才畫 */
const moreBtn = (key, total) => (total > shown[key]
  ? `<button type="button" class="btn btn-outline btn-sm stats-more" data-action="stats-more" data-list="${key}">再看 ${Math.min(PAGE[key], total - shown[key])} 筆<small>（還有 ${total - shown[key]}）</small></button>` : '');

/**
 * 這次看哪一段：{ period, from, to, len }（len：幾天，「全部」是 null，沒有前一段可以比）。
 * 自訂的起訖存在這台裝置；超過今天的拉回今天、前後顛倒的對調
 */
function range(today, start) {
  const period = PERIODS[pref('period', '30')] ? pref('period', '30') : '30';
  if (period === 'custom') {
    let from = pref('from', shiftDay(today, -29));
    let to = pref('to', today);
    if (to > today) to = today;
    if (from > to) [from, to] = [to, from];
    return { period, from, to, len: dayCount(from, to) };
  }
  if (period === 'all') return { period, from: start || today, to: today, len: null };
  const len = Number(period);
  return { period, from: shiftDay(today, 1 - len), to: today, len };
}

export function renderStats() {
  const m = current(); // 選了賣場就只看那個賣場
  const problem = sourceProblem(m);
  const orders = m.orders;
  const today = m.today;
  const start = firstDay(orders);
  const r = range(today, start);
  const key = `${m.shop}|${r.from}|${r.to}`;
  if (key !== shownKey) { shown = { ...PAGE }; shownKey = key; }
  const s = periodStats(orders, { from: r.from, to: r.to });
  const prevTo = shiftDay(r.from, -1);
  const prevFrom = r.len ? shiftDay(prevTo, 1 - r.len) : '';
  // 前一段一樣長的（「全部」沒有前一段）。讀到的訂單要整段都涵蓋才比：剛開始用、前一段只有幾天的資料，會比出 ▲500% 這種假的
  const prev = r.len && start && start <= prevFrom ? periodStats(orders, { from: prevFrom, to: prevTo }) : null;
  const prevLabel = prev ? `${prev.from}～${prev.to}` : '';
  const avg = (x) => (x.priced ? x.revenue / x.priced : 0);
  const vs = (now, before) => (prev ? delta(now, before, prevLabel) : '');
  const note = (text) => (text ? `<small class="stat-note">${text}</small>` : '');
  const custom = r.period === 'custom' ? `<div class="stats-range">
      <label>從 <input type="date" id="stats-from" value="${r.from}" max="${today}"></label>
      <label>到 <input type="date" id="stats-to" value="${r.to}" max="${today}"></label>
      ${start && r.from < start ? `<small class="stat-note">訂單紀錄從 ${esc(shortAt(start))} 開始，更早的看不到</small>` : ''}
    </div>` : '';

  page.innerHTML = `
    <section class="card">
      <div class="card-header">
        <h3>${icon('chart')}統計<small class="card-meta">${esc(shortAt(r.from))}～${esc(shortAt(r.to))} · ${s.days.length} 天</small></h3>
        <div class="header-actions">
          ${shopTabs(m)}
          <select id="stats-period" data-segmented aria-label="期間">${Object.entries(PERIODS).map(([k, v]) => `<option value="${k}" ${r.period === k ? 'selected' : ''}>${v}</option>`).join('')}</select>
        </div>
      </div>
      ${custom}
      ${guide('數字怎麼算', `從試算表「訂單紀錄」算（只讀最後一段，約一個半月${start ? `：最早是 ${esc(start)}` : ''}）。哪天的訂單：看下單時間，AI agent 沒填的話用撈到的那天（只是大概）。
        取消的不算。營業額：買家實付，沒有的話各商品小計（或單價×數量）加起來；都沒有的訂單不算錢。「▲▼」是跟前一段一樣長的期間比。
        商品的營業額：照小計的比例分這筆訂單的實付（含運費、折扣），所以加起來等於營業額。回頭客：這段期間下單 2 次以上的買家。`)}
      ${problem || (!s.orders && !s.cancelled ? `<div class="empty-state">這段期間沒有訂單。${s.undated ? `（有 ${s.undated} 筆訂單沒有下單時間、也沒有撈取時間，不知道是哪天的，沒算）` : ''}</div>` : `
      <div class="stat-tiles cols-6">
        ${tile('營業額', s.priced ? money(s.revenue) : '—', `${s.priced ? vs(s.revenue, prev?.revenue) : ''}${note(s.priced < s.orders ? `${s.orders - s.priced} 筆沒填售價，沒算進去` : '')}`)}
        ${tile('訂單', `${fmt(s.orders, 0)} <small>筆</small>`, vs(s.orders, prev?.orders))}
        ${tile('件數', `${fmt(s.units, 0)} <small>件</small>`, vs(s.units, prev?.units))}
        ${tile('平均一筆', s.priced ? money(avg(s)) : '—', `${s.priced && prev ? vs(avg(s), avg(prev)) : ''}${note(s.priced < s.orders ? `只算有價格的 ${s.priced} 筆` : '')}`)}
        ${tile('買家', s.buyers.length ? `${fmt(s.buyers.length, 0)} <small>位</small>` : '—', note(s.buyers.length ? `回頭客 ${s.returning} 位（${pct(s.returning, s.buyers.length)}）` : '訂單沒有買家帳號'))}
        ${tile('取消', `${fmt(s.cancelled, 0)} <small>筆</small>`, note(`佔 ${pct(s.cancelled, s.orders + s.cancelled)}，不算進其他數字`))}
      </div>
      ${dailyChart(s, m)}
      ${m.multiShop && s.shops.length > 1 ? shopTable(s, m) : ''}
      <div class="stat-cols">
        <div><h4 class="stat-h">星期幾比較多單</h4>
          ${bars(s.weekday.map((n, i) => ({ label: WEEKDAYS[i], title: `星期${WEEKDAYS[i]}：${n} 筆`, segs: [{ v: n }] })))}</div>
        ${s.hasHours ? `<div><h4 class="stat-h">幾點下單</h4>
          ${bars(s.hours.map((n, h) => ({ label: `${h} 點`, title: `${h}:00～${h}:59：${n} 筆`, segs: [{ v: n }] })), { ticks: (h) => h % 6 === 0 })}</div>` : ''}
      </div>`)}
    </section>
    ${problem || !s.orders ? '' : `${topCard(s)}${buyerCard(s)}`}
    ${stockHealth(today, m.shop ? model().orders : orders)}`; // 庫存健康看全部賣場：沒選賣場時就是同一份訂單，不用再算一次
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

/** 每天的長條：可以換看訂單／營業額／件數；看全部賣場、有好幾個時照賣場分顏色 */
function dailyChart(s, m) {
  const metric = METRICS[pref('metric', 'orders')] ? pref('metric', 'orders') : 'orders';
  const stacked = m.multiShop;
  const order = (shop) => m.shopNames.indexOf(shop);
  const show = (n) => (metric === 'revenue' ? money(n) : fmt(n, 0));
  const segsOf = (d) => (stacked ? [...d.shops].sort((a, b) => order(a[0]) - order(b[0])).map(([shop, x]) => ({ v: x[metric], cls: shopColor(shop, m.shopNames) })) : [{ v: d[metric] }]);
  const title = (d) => `${d.day}（${WEEKDAYS[d.weekday]}）：${d.orders} 筆、${d.units} 件${d.revenue ? `、${money(d.revenue)}` : ''}${stacked && d.orders ? `（${[...d.shops].map(([k, x]) => `${k || '沒寫賣場'} ${show(x[metric])}`).join('、')}）` : ''}`;
  const n = s.days.length;
  const step = Math.ceil(n / 6); // x 軸最多寫 6、7 個日期（手機放得下）；最後一天一定寫，太靠近它的那個不寫
  const tick = (i) => i === n - 1 || (i % step === 0 && n - 1 - i >= step * 0.6);
  return `<div class="stat-h-row"><h4 class="stat-h">每天</h4><select id="stats-metric" data-segmented aria-label="看什麼">${Object.entries(METRICS).map(([k, v]) => `<option value="${k}" ${metric === k ? 'selected' : ''}>${v}</option>`).join('')}</select></div>
    ${bars(s.days.map((d) => ({ label: shortAt(d.day), title: title(d), segs: segsOf(d) })), { ticks: tick, maxLabel: show })}
    ${stacked ? `<p class="chart-legend">${m.shopNames.map((x) => shopTag(x, null, m.shopNames)).join('')}</p>` : ''}`;
}

/** 各賣場：筆數、件數、營業額、佔幾成 */
function shopTable(s, m) {
  return `<div class="table-wrap"><table class="stat-table"><thead><tr><th>賣場</th><th class="num">訂單</th><th class="num">件數</th><th class="num">營業額</th><th class="num">佔</th></tr></thead><tbody>
    ${s.shops.map((x) => `<tr><td>${shopTag(x.shop, null, m.shopNames)}</td><td class="num">${fmt(x.orders, 0)}</td><td class="num">${fmt(x.units, 0)}</td><td class="num">${x.revenue ? money(x.revenue) : '—'}</td><td class="num">${pct(x.orders, s.orders)}</td></tr>`).join('')}
  </tbody></table></div>`;
}

/**
 * 商品排行的名稱格：對到商品的連到商品頁；還沒填賣價的標「沒填價格」，點了直接開「改價格」（賣得好卻不知道賣多少，最該補）。
 * 還沒對到商品的標「蝦皮」（要先對應才有價格可以填）
 */
function nameCell(t) {
  const p = t.productId && db.get('catalog', t.productId);
  if (!p) return `${esc(t.name)} <span class="tag tag-plain" title="還沒對到商品">蝦皮</span>`;
  return `<a href="#product=${p.id}">${esc(t.name)}</a>${priceMark(p)}`;
}

/** 商品排行：全部商品，照件數／營業額／訂單排，一次 20 筆往下看；「佔」是照排序那欄佔全部的幾成 */
function topCard(s) {
  const by = TOP_SORTS[pref('sort', 'units')] ? pref('sort', 'units') : 'units';
  const list = sortTop(s.top, by);
  const col = (k, v) => `<td class="num">${k === by ? `<b>${v}</b>` : v}</td>`;
  return `<section class="card">
    <div class="card-header">
      <h3>${icon('tag')}商品排行${info('同一個商品兩個賣場都有賣的合成一列（對到同一個商品）。還沒對到商品的寫蝦皮的名稱。\n「佔」：照排序那欄，佔這段期間全部的幾成。')}<small class="card-meta">共 ${fmt(list.length, 0)} 種</small></h3>
      <div class="header-actions"><select id="stats-sort" data-segmented aria-label="排序">${Object.entries(TOP_SORTS).map(([k, v]) => `<option value="${k}" ${by === k ? 'selected' : ''}>${v}</option>`).join('')}</select></div>
    </div>
    <div class="table-wrap"><table class="stat-table top-table"><thead><tr><th></th><th>商品</th><th class="num">件數</th><th class="num">營業額</th><th class="num">訂單</th><th class="num c-share">佔</th></tr></thead><tbody>
      ${list.slice(0, shown.top).map((t, i) => `<tr><td class="num text-muted">${i + 1}</td><td>${nameCell(t)}</td>${col('units', fmt(t.units, 0))}${col('revenue', t.revenue ? money(t.revenue) : '—')}${col('orders', fmt(t.orders, 0))}<td class="num text-muted c-share">${pct(t[by], s[by])}</td></tr>`).join('')}
    </tbody></table></div>
    ${moreBtn('top', list.length)}
  </section>`;
}

/** 買家（花最多的在前，回頭客標出來）＋物流方式 */
function buyerCard(s) {
  if (!s.buyers.length && !s.carriers.length) return '';
  const buyers = s.buyers.length ? `<div><h4 class="stat-h">買家 <small>${s.buyers.length} 位 · 回頭客 ${s.returning} 位</small></h4>
    <div class="table-wrap"><table class="stat-table"><thead><tr><th>買家</th><th class="num">訂單</th><th class="num">花了</th><th class="num">最近</th></tr></thead><tbody>
      ${s.buyers.slice(0, shown.buyers).map((b) => `<tr><td>${esc(b.buyer)}${b.orders > 1 ? ' <span class="tag tag-plain">回頭客</span>' : ''}</td><td class="num">${fmt(b.orders, 0)}</td><td class="num">${b.revenue ? money(b.revenue) : '—'}</td><td class="num">${esc(shortAt(b.last))}</td></tr>`).join('')}
    </tbody></table></div>${moreBtn('buyers', s.buyers.length)}</div>` : '';
  const shipped = s.carriers.reduce((n, c) => n + c.orders, 0); // 有寫物流的筆數（佔幾成照這個算）
  const carriers = s.carriers.length ? `<div><h4 class="stat-h">物流方式${shipped < s.orders ? ` <small>${s.orders - shipped} 筆沒寫，沒算</small>` : ''}</h4>
    <div class="table-wrap"><table class="stat-table"><thead><tr><th>物流</th><th class="num">訂單</th><th class="num">佔</th></tr></thead><tbody>
      ${s.carriers.map((c) => `<tr><td>${esc(c.carrier)}</td><td class="num">${fmt(c.orders, 0)}</td><td class="num">${pct(c.orders, shipped)}</td></tr>`).join('')}
    </tbody></table></div></div>` : '';
  return `<section class="card">
    <div class="card-header"><h3>${icon('users')}買家與物流</h3></div>
    <div class="stat-cols">${buyers}${carriers}</div>
  </section>`;
}

/**
 * 「賣不動」看幾天沒賣：能選的只到訂單紀錄涵蓋的天數（stats.ordersSince）：更早的沒撈到，選了會把沒撈到的都算成沒賣
 * → { days, options, since, covered, idleFrom }
 */
function idleWindow(orders, today) {
  const since = ordersSince(orders);
  const covered = since ? dayCount(since, today) - 1 : 0;
  const options = IDLE_DAYS.filter((d, i) => i === 0 || d <= covered);
  const want = Number(pref('idleDays', 30));
  const days = options.includes(want) ? want : options.filter((d) => d <= want).at(-1) ?? options[0];
  return { days, options, since, covered, idleFrom: shiftDay(today, -days) };
}

/**
 * 庫存健康（全部賣場的訂單、不管上面選哪個）：快賣完（照最近 30 天的賣法 LOW_DAYS 天內賣完）、
 * 賣不動（有庫存、最近 N 天一件都沒賣，N 可以選，照壓的錢排）
 */
function stockHealth(today, allOrders) {
  const products = db.all('catalog');
  if (!products.length) return '';
  const w = idleWindow(allOrders, today);
  const sold = lastSold(allOrders);
  const rows = productRows(products, stockByProduct(db.all('lots'), today), today, recentSold(allOrders, today)).map((x) => ({ ...x, last: sold.get(x.p.id) ?? '' }));
  const low = rows.filter((x) => isLow(x.p, x.s)).map((x) => ({ ...x, left: daysLeft(x.p, x.s) })).sort((a, b) => a.left - b.left);
  const idle = rows.filter((x) => isIdle(x.s, x.last, w.idleFrom)).sort((a, b) => b.worth.value - a.worth.value);
  const worth = rows.reduce((n, x) => n + x.worth.value, 0);
  const idleWorth = idle.reduce((n, x) => n + x.worth.value, 0);
  const item = (x, right) => `<li><a href="#product=${x.p.id}">${esc(productLabel(x.p))}</a><span>${right}</span></li>`;
  const list = (key, xs, text) => (xs.length ? `<ul class="stat-list">${xs.slice(0, shown[key]).map((x) => item(x, text(x))).join('')}</ul>${moreBtn(key, xs.length)}` : '<p class="form-hint">沒有。</p>');
  const pick = w.options.length > 1 ? `<select id="idle-days" data-segmented aria-label="幾天沒賣">${w.options.map((d) => `<option value="${d}" ${d === w.days ? 'selected' : ''}>${d} 天</option>`).join('')}</select>` : `<small class="text-muted">${w.days} 天沒賣</small>`;
  const short = w.covered < IDLE_DAYS.at(-1) ? `<p class="form-hint">訂單紀錄從 ${esc(shortAt(w.since))} 開始（${w.covered} 天），更長的天數要等紀錄累積${w.covered < w.days ? '；現在的名單會偏多（沒撈到的也算成沒賣）' : ''}。</p>` : '';
  return `<section class="card">
    <div class="card-header"><h3>${icon('box')}庫存健康<small class="card-meta">${rows.filter((x) => x.s.qty > 0).length} 種有庫存${worth ? ` · 壓了 ${money(worth)}` : ''}</small></h3></div>
    ${guide('怎麼算', `全部賣場的訂單，不管上面選哪個賣場。「快賣完」：照最近 30 天的賣法，${LOW_DAYS} 天內會賣完（沒訂單的用以前盤點表的推估）。「賣不動」：有庫存、最近幾天（可以選）一件都沒賣，壓的錢多的在前面。`)}
    <div class="stat-cols">
      <div><h4 class="stat-h">快賣完 <small>${low.length}</small></h4>
        ${list('low', low, (x) => `剩 ${fmt(x.s.qty, 0)} 件 · 約 <b>${x.left}</b> 天`)}</div>
      <div><div class="stat-h-row"><h4 class="stat-h">賣不動 <small>${idle.length}${idleWorth ? ` · 壓 ${money(idleWorth)}` : ''}</small></h4>${pick}</div>${short}
        ${list('idle', idle, (x) => `${x.last ? `上次賣 ${shortAt(x.last)}` : '沒賣過'} · ${fmt(x.s.qty, 0)} 件${x.worth.value ? ` · 壓 <b>${money(x.worth.value)}</b>` : ''}`)}</div>
    </div>
  </section>`;
}

export const ACTIONS = {
  'stats-more': (el) => { shown[el.dataset.list] += PAGE[el.dataset.list]; render(); },
};
