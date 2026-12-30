// 「退回包裹」頁（#returns，在訂單底下）：AI agent 寫的退回包裹清單，照要做的事分段（js/returns.js），上面是每個賣場最後一次檢查。
// 只看、不改：狀態由 agent 下次檢查更新。訂單編號、取件驗證碼、退貨物流編號點了複製；訂單紀錄裡有這筆的連結就能在蝦皮開啟。

import { esc, icon, info } from './ui.js';
import { page, current, shopTag, alertsOf, alertRow } from './view.js';
import { copyBtn, shopeeLink } from './order-view.js';
import { currentReturns } from './returns-sync.js';
import { KINDS, RETURN_TABS, shortWhen, matchShop, orderLinks } from './returns.js';

const URGENCY = { late: ['late', '過了期限', 'tag-bad'], soon: ['today', '期限快到了', 'tag-warn'] }; // [卡片色條（同訂單卡）, 標籤, 標籤顏色]
const SECTION_HINT = { pickup: '到門市把包裹拿回來', action: '要到蝦皮處理', watch: '現在不用做，留意期限', done: '已經處理好或不用處理' };

const line = (label, html) => (html ? `<div class="ret-line"><span class="text-muted">${label}</span>${html}</div>` : '');

function card(r, names, links) {
  const [cls, tag, tagCls] = URGENCY[r.urgency] ?? ['', '', ''];
  const open = shopeeLink({ link: links.get(r.orderNo) }, 'btn-outline');
  return `<article class="order-card ret-card ${cls} ${r.kind === 'done' ? 'done' : ''}">
    <div class="order-head">${r.orderNo ? copyBtn(r.orderNo, '訂單編號') : ''}${r.shop ? shopTag(matchShop(r.shop, names), null, names) : ''}${tag ? `<span class="tag ${tagCls}">${tag}</span>` : ''}</div>
    <div class="ret-item">${esc(r.item)}${r.qty ? ` <b>×${esc(r.qty)}</b>` : ''}</div>
    ${line('原因', r.reason && `<span>${esc(r.reason)}</span>`)}
    ${line('狀態', r.status && `<span>${esc(r.status)}</span>`)}
    ${line('門市', r.store && `<span>${esc(r.store)}${r.address ? `<small class="text-muted">${esc(r.address)}</small>` : ''}</span>`)}
    ${line('到門市', r.arrivedAt && `<span>${esc(r.arrivedAt)}</span>`)}
    ${line('驗證碼', r.code && copyBtn(r.code, '取件驗證碼', 'order-no ret-code'))}
    ${line('期限', r.deadline && `<span>${esc(r.deadline)}</span>`)}
    ${line('物流編號', r.trackNo && copyBtn(r.trackNo, '退貨物流編號', 'order-no'))}
    ${r.todo ? `<p class="ret-todo">${esc(r.todo)}</p>` : ''}
    ${r.note ? `<p class="form-hint ret-note">${esc(r.note)}</p>` : ''}
    ${open ? `<div class="ret-actions">${open}</div>` : ''}
    ${r.checkedAt ? `<small class="text-muted">檢查：${esc(shortWhen(r.checkedAt))}</small>` : ''}
  </article>`;
}

function section(kind, rows, names, links) {
  if (!rows.length) return '';
  const head = `<h4 class="ret-head">${KINDS[kind]} <span class="text-muted">${rows.length} 筆・${SECTION_HINT[kind]}</span></h4>`;
  const grid = `<div class="order-grid">${rows.map((r) => card(r, names, links)).join('')}</div>`;
  return kind === 'done' ? `<details class="ret-done"><summary>${head}</summary>${grid}</details>` : `<section class="ret-section">${head}${grid}</section>`;
}

/** 每個賣場最後一次檢查：時間、各幾筆、agent 寫的結果 */
const checksHtml = (checks, names) => (checks.length ? `<ul class="plain-list ret-checks">${checks.map((c) => `<li>${c.shop ? shopTag(matchShop(c.shop, names), null, names) : esc(c.account)}
  <span>${esc(shortWhen(c.at))} 檢查：到門市 ${esc(c.atStore || '0')}・要處理 ${esc(c.action || '0')}・退回途中 ${esc(c.returning || '0')}</span>${c.note ? `<small class="text-muted">${esc(c.note)}</small>` : ''}</li>`).join('')}</ul>` : '');

export function renderReturns() {
  const m = current();
  const r = currentReturns(m.today);
  const names = m.shopNames ?? [];
  const links = orderLinks(m.parsed ?? {}); // 全部賣場的：這頁不分賣場
  const by = (k) => r.list.filter((x) => x.kind === k);
  const empty = !r.has
    ? `<p class="empty-state">還沒有退回包裹的資料。AI agent 檢查蝦皮的退貨、退回包裹後，會寫在試算表的「${RETURN_TABS.list}」「${RETURN_TABS.checks}」分頁，同步後就會出現在這裡。</p>`
    : !r.list.length ? '<p class="empty-state">目前沒有退回包裹 🎉</p>' : '';
  page.innerHTML = `<section class="card">
    <div class="card-header">
      <h3>${icon('inbox')}退回包裹${info('AI agent 定時檢查蝦皮的退貨、退回包裹，寫在試算表；這裡只看、不改，處理好之後 agent 下次檢查會更新狀態。訂單編號、驗證碼、物流編號點了複製。')}<small class="card-meta">${r.has ? `要做 ${r.count.pickup + r.count.action} 筆 · 總共 ${r.list.length} 筆` : ''}</small></h3>
      <div class="header-actions"><a class="btn btn-outline btn-sm" href="#orders">‹ 訂單</a></div>
    </div>
    ${alertsOf([r.count.late && alertRow({ title: `${r.count.late} 筆過了期限`, sub: '到門市待取回、要處理裡色條紅色的那幾筆，先看要做什麼' })])}
    ${checksHtml(r.checks, names)}
    ${empty || Object.keys(KINDS).map((k) => section(k, by(k), names, links)).join('')}
  </section>`;
}
