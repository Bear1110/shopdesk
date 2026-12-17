// 統計頁（#stats）：一段期間（7 天／30 天／讀到的全部）的訂單、件數、營業額、每天幾筆、各賣場、星期幾、熱賣商品、庫存健康。
// 規則在 js/stats.js（有測試）；這裡只畫。圖是 CSS 長條（沒有圖表套件），滑過看數字。
// 訂單紀錄只讀最後一段（約兩個月，docs/decisions.md 3），「全部」就是讀到的那些。

import * as db from './db.js';
import { model } from './model.js';
import { recentSold } from './stats.js';
import { shiftDay } from './time.js';
import { productRows, stockByProduct, daysLeft, isLow, isIdle, LOW_DAYS, productLabel, sellPrice } from './inventory.js';
import { periodStats, firstDay, change } from './stats.js';
import { esc, fmt, icon, guide, local } from './ui.js';
import { page, render, current, sourceProblem, shopTabs, shopTag, shopColor, bindShopTab } from './view.js';

const PERIODS = { 7: '7 天', 30: '30 天', all: '全部' };
let period = local.get('statsPeriod', '30'); // 每台裝置自己記
const WEEKDAYS = ['日', '一', '二', '三', '四', '五', '六'];
const money = (n) => `$${fmt(n, 0)}`;

/** 「比前 7 天 +12%」：前一段沒資料就不寫 */
function delta(now, before, label) {
  const c = change(now, before);
  if (c == null) return '';
  const up = c >= 0;
  return `<small class="stat-delta ${up ? 'up' : 'down'}" title="前一段（${esc(label)}）：${fmt(before, 0)}">${up ? '▲' : '▼'} ${fmt(Math.abs(c) * 100, 0)}%</small>`;
}

/** 數字卡：label、大字、底下一行小字 */
const tile = (label, value, sub = '') => `<div class="stat-tile"><span>${label}</span><b>${value}</b>${sub}</div>`;

/**
 * 長條圖（每天、星期幾）：bars [{ label, title, segs: [{ v, cls }] }]，ticks 要寫字的 x 標籤（其他留空，太擠）。
 * 堆疊的每一段用 cls 上色（賣場：shop-cN；單一系列：沒有 cls 用主色）
 */
function bars(list, { ticks = () => true } = {}) {
  const max = Math.max(1, ...list.map((b) => b.segs.reduce((n, s) => n + s.v, 0)));
  return `<div class="chart" role="img" aria-label="${esc(list.map((b) => b.title).join('；'))}">
    <span class="chart-max">${fmt(max, 0)}</span>
    <div class="bars">${list.map((b, i) => `<div class="bar" title="${esc(b.title)}">
      <div class="bar-stack">${b.segs.filter((s) => s.v).map((s) => `<span class="seg ${s.cls ?? ''}" data-h="${(s.v / max) * 100}"></span>`).join('')}</div>
      <span class="bar-x">${ticks(i) ? esc(b.label) : ''}</span></div>`).join('')}</div></div>`;
}

export function renderStats() {
  const m = current(); // 選了賣場就只看那個賣場
  const problem = sourceProblem(m);
  const orders = m.orders;
  const today = m.today;
  const start = firstDay(orders);
  const days = period === 'all' ? null : Number(period);
  const from = days ? shiftDay(today, 1 - days) : start || today;
  const s = periodStats(orders, { from, to: today });
  const prevTo = shiftDay(from, -1);
  const prevFrom = days ? shiftDay(prevTo, 1 - days) : '';
  // 前一段一樣長的（「全部」沒有前一段）。讀到的訂單要整段都涵蓋才比：剛開始用、前一段只有幾天的資料，會比出 ▲500% 這種假的
  const prev = days && start && start <= prevFrom ? periodStats(orders, { from: prevFrom, to: prevTo }) : null;
  const prevLabel = prev ? `${prev.from}～${prev.to}` : '';
  const short = (d) => d.slice(5).replace('-', '/');
  const stacked = m.multiShop; // 看全部賣場、而且有好幾個：每天的長條照賣場分顏色
  const order = (shop) => m.shopNames.indexOf(shop);
  const segsOf = (d) => (stacked ? [...d.shops].sort((a, b) => order(a[0]) - order(b[0])).map(([shop, v]) => ({ v, cls: shopColor(shop, m.shopNames) })) : [{ v: d.orders }]);
  const dayTitle = (d) => `${d.day}（${WEEKDAYS[d.weekday]}）：${d.orders} 筆、${d.units} 件${stacked && d.orders ? `（${[...d.shops].map(([k, v]) => `${k || '沒寫賣場'} ${v}`).join('、')}）` : ''}`;
  const n = s.days.length;
  const step = Math.ceil(n / 6); // x 軸最多寫 6、7 個日期（手機放得下）；最後一天一定寫，太靠近它的那個不寫
  const tick = (i) => i === n - 1 || (i % step === 0 && n - 1 - i >= step * 0.6);
  const vs = (k) => (prev ? delta(s[k], prev[k], prevLabel) : '');
  const note = (text) => (text ? `<small class="stat-note">${text}</small>` : '');
  const avg = s.priced ? s.revenue / s.priced : 0;

  page.innerHTML = `
    <section class="card">
      <div class="card-header">
        <h3>${icon('chart')}統計<small class="card-meta">${esc(short(from))}～${esc(short(today))} · ${s.days.length} 天</small></h3>
        <div class="header-actions">
          ${shopTabs(m)}
          <select id="stats-period" data-segmented aria-label="期間">${Object.entries(PERIODS).map(([k, v]) => `<option value="${k}" ${period === k ? 'selected' : ''}>${v}</option>`).join('')}</select>
        </div>
      </div>
      ${guide('數字怎麼算', `從試算表「訂單紀錄」算（只讀最後一段，約兩個月${start ? `：最早是 ${esc(start)}` : ''}）。哪天的訂單：看下單時間，AI agent 沒填的話用撈到的那天（只是大概）。
        取消的不算。營業額：買家實付，沒有的話各商品小計（或單價×數量）加起來；都沒有的訂單不算錢。「▲▼」是跟前一段一樣長的期間比。`)}
      ${problem || (!s.orders && !s.cancelled ? `<div class="empty-state">這段期間沒有訂單。${s.undated ? `（有 ${s.undated} 筆訂單沒有下單時間、也沒有撈取時間，不知道是哪天的，沒算）` : ''}</div>` : `
      <div class="stat-tiles">
        ${tile('訂單', `${fmt(s.orders, 0)} <small>筆</small>`, vs('orders'))}
        ${tile('件數', `${fmt(s.units, 0)} <small>件</small>`, vs('units'))}
        ${tile('營業額', s.priced ? money(s.revenue) : '—', `${s.priced ? vs('revenue') : ''}${note(s.priced < s.orders ? `${s.orders - s.priced} 筆沒價格，沒算` : '')}`)}
        ${tile('平均一筆', s.priced ? money(avg) : '—', note([s.priced < s.orders ? `只算有價格的 ${s.priced} 筆` : '', s.cancelled ? `取消 ${s.cancelled} 筆（不算）` : ''].filter(Boolean).join('；')))}
      </div>
      <h4 class="stat-h">每天幾筆訂單</h4>
      ${bars(s.days.map((d) => ({ label: short(d.day), title: dayTitle(d), segs: segsOf(d) })), { ticks: tick })}
      ${stacked ? `<p class="chart-legend">${m.shopNames.map((n) => shopTag(n, null, m.shopNames)).join('')}</p>` : ''}
      ${stacked && s.shops.length > 1 ? shopTable(s, m) : ''}
      <div class="stat-cols">
        <div><h4 class="stat-h">星期幾比較多單</h4>
          ${bars(s.weekday.map((n, i) => ({ label: WEEKDAYS[i], title: `星期${WEEKDAYS[i]}：${n} 筆`, segs: [{ v: n }] })))}</div>
        <div><h4 class="stat-h">賣最多的商品</h4>${topTable(s)}</div>
      </div>`)}
    </section>
    ${stockHealth(today, m.shop ? model().orders : orders)}`; // 庫存健康看全部賣場：沒選賣場時就是同一份訂單，不用再算一次
  for (const el of page.querySelectorAll('.seg[data-h]')) el.style.height = `${el.dataset.h}%`; // CSP：高度用 JS 設，不寫 style 屬性
  const sel = page.querySelector('#stats-period');
  if (sel) sel.onchange = () => { period = sel.value; local.set('statsPeriod', period); render(); };
  bindShopTab();
}

/** 各賣場：筆數、件數、營業額、佔幾成 */
function shopTable(s, m) {
  return `<div class="table-wrap"><table class="stat-table"><thead><tr><th>賣場</th><th class="num">訂單</th><th class="num">件數</th><th class="num">營業額</th><th class="num">佔</th></tr></thead><tbody>
    ${s.shops.map((x) => `<tr><td>${shopTag(x.shop, null, m.shopNames)}</td><td class="num">${fmt(x.orders, 0)}</td><td class="num">${fmt(x.units, 0)}</td><td class="num">${x.revenue ? money(x.revenue) : '—'}</td><td class="num">${fmt((x.orders / s.orders) * 100, 0)}%</td></tr>`).join('')}
  </tbody></table></div>`;
}

/**
 * 賣最多的商品的名稱格：對到商品的連到商品頁；還沒填賣價的標「沒填價格」，點了直接開「改價格」（賣得好卻不知道賣多少，最該補）。
 * 還沒對到商品的標「蝦皮」（要先對應才有價格可以填）
 */
function nameCell(t) {
  const p = t.productId && db.get('catalog', t.productId);
  if (!p) return `${esc(t.name)} <span class="tag tag-plain" title="還沒對到商品">蝦皮</span>`;
  const link = `<a href="#product=${p.id}">${esc(t.name)}</a>`;
  if (sellPrice(p)) return link;
  return `${link} <span class="tag tag-warn tag-link" data-action="edit-price" data-id="${p.id}" title="點一下填拍賣價、商城價">沒填價格 ›</span>`;
}

/** 賣最多的商品（件數） */
function topTable(s) {
  if (!s.top.length) return '<p class="form-hint">沒有。</p>';
  return `<div class="table-wrap"><table class="stat-table"><thead><tr><th></th><th>商品</th><th class="num">件數</th><th class="num">訂單</th></tr></thead><tbody>
    ${s.top.map((t, i) => `<tr><td class="num text-muted">${i + 1}</td><td>${nameCell(t)}</td><td class="num"><b>${fmt(t.units, 0)}</b></td><td class="num">${fmt(t.orders, 0)}</td></tr>`).join('')}
  </tbody></table></div>`;
}

/**
 * 庫存健康（全部賣場的訂單、不管上面選哪個）：快賣完（照最近 30 天的賣法 LOW_DAYS 天內賣完）、
 * 賣不動（有庫存、最近 30 天一件都沒賣，照壓的錢排）
 */
function stockHealth(today, allOrders) {
  const products = db.all('catalog');
  if (!products.length) return '';
  const rows = productRows(products, stockByProduct(db.all('lots'), today), today, recentSold(allOrders, today));
  const low = rows.filter((r) => isLow(r.p, r.s)).map((r) => ({ ...r, left: daysLeft(r.p, r.s) })).sort((a, b) => a.left - b.left);
  const idle = rows.filter((r) => isIdle(r.s)).sort((a, b) => b.worth.value - a.worth.value);
  const worth = rows.reduce((n, r) => n + r.worth.value, 0);
  const item = (r, right) => `<li><a href="#product=${r.p.id}">${esc(productLabel(r.p))}</a><span>${right}</span></li>`;
  return `<section class="card">
    <div class="card-header"><h3>${icon('box')}庫存健康<small class="card-meta">${rows.filter((r) => r.s.qty > 0).length} 種有庫存${worth ? ` · 壓了 ${money(worth)}` : ''}</small></h3></div>
    ${guide('怎麼算', `全部賣場的訂單，不管上面選哪個賣場。「快賣完」：照最近 30 天的賣法，${LOW_DAYS} 天內會賣完（沒訂單的用以前盤點表的推估）。「賣不動」：有庫存、最近 30 天一件都沒賣，壓的錢多的在前面。`)}
    <div class="stat-cols">
      <div><h4 class="stat-h">快賣完 <small>${low.length}</small></h4>
        ${low.length ? `<ul class="stat-list">${low.slice(0, 10).map((r) => item(r, `剩 ${fmt(r.s.qty, 0)} 件 · 約 <b>${r.left}</b> 天`)).join('')}</ul>` : '<p class="form-hint">沒有。</p>'}</div>
      <div><h4 class="stat-h">賣不動 <small>${idle.length}</small></h4>
        ${idle.length ? `<ul class="stat-list">${idle.slice(0, 10).map((r) => item(r, `${fmt(r.s.qty, 0)} 件${r.worth.value ? ` · 壓 <b>${money(r.worth.value)}</b>` : ''}`)).join('')}</ul>` : '<p class="form-hint">沒有。</p>'}</div>
    </div>
  </section>`;
}

export const ACTIONS = {};
