// 商品頁的蝦皮部分（畫面）：匯入賣家中心的商品檔、價格差異（勾選套用）、商品列表和詳細上的蝦皮庫存。
// 寫入走 js/shopee.js，規則在 js/shopee-file.js。

import * as db from './db.js';
import { shortAt } from './time.js';
import * as shopee from './shopee.js';
import { parseShopeeFile, byVid, itemsOf } from './shopee-file.js';
import { $, modal, esc, fmt, toast, openModal, closeModal, modalHeader, local } from './ui.js';
import { productLabel, PRICE_FIELDS, SHOPEE_ALERTS, isSelling } from './inventory.js';
import { firstOf } from './lists.js';
import { render, alertRow } from './view.js';

const money = (n) => `$${fmt(n, 0)}`;
const SHOP_KEY = 'shopee.shop'; // 上次選的賣場（這台裝置記）

/** 商品列表的標籤：蝦皮售完／蝦皮還有貨（s：productRows 的 s） */
export function listTag(s) {
  if (!s.shopeeAlert) return '';
  const title = `蝦皮庫存 ${fmt(s.shopee.qty, 0)}（${shortAt(s.shopee.at)} 匯入）`;
  return `<span class="tag ${s.shopeeAlert === SHOPEE_ALERTS.soldOut ? 'tag-bad' : 'tag-warn'}" title="${esc(title)}">${esc(s.shopeeAlert)}</span>`;
}

/** 商品列表上方的一行：蝦皮庫存是哪天匯入的、幾個要看（點了篩選）、價格不一樣的。ov：shopee.overview()。沒匯入過回傳 '' */
export function listHint(rows, ov) {
  const { at } = ov;
  const shops = Object.keys(at);
  if (!shops.length) return '';
  const count = (a) => rows.filter((r) => r.s.shopeeAlert === a).length;
  const chip = (a, text) => { const n = count(a); return n ? `<a href="#products" data-action="pf-only" data-group="alert" data-value="${esc(a)}">${text} ${n} 個 ›</a>` : ''; }; // pf-only：只留這個篩選（狀態那組也拿掉，不然「沒在賣」的被「在賣」篩掉）
  const diffs = shops.map((s) => [s, ov.diffs[s]?.length ?? 0]).filter(([, n]) => n);
  const links = [chip(SHOPEE_ALERTS.soldOut, '在賣但蝦皮售完'), chip(SHOPEE_ALERTS.stillListed, '沒在賣但蝦皮還有貨'),
    ...diffs.map(([s, n]) => `<a href="#products" data-action="shopee-diffs" data-shop="${esc(s)}">${esc(s)}價格不一樣 ${n} 個 ›</a>`)].filter(Boolean);
  return alertRow({ tone: 'note', title: `蝦皮庫存：${shops.map((s) => `${esc(s)} ${shortAt(at[s])}`).join('、')} 匯入`, sub: links.join(' · ') });
}

/** 商品詳細：對到的蝦皮規格（匯入過的才有）的價格、庫存 */
export function detailHTML(p) {
  const mine = itemsOf(p, byVid(shopee.items()));
  if (!mine.length) return '';
  const total = mine.reduce((n, x) => n + x.stock, 0);
  return `<div class="shopee-items"><p class="form-hint">蝦皮上：庫存一共 <b>${fmt(total, 0)}</b>${total ? '' : '（買家看得到、買不了）'}</p><ul>${mine.map((x) =>
    `<li><span class="tag tag-plain">${esc(x.shop)}</span> ${esc(x.spec || x.name)} <b>${money(x.price)}</b> · 庫存 ${fmt(x.stock, 0)} <span class="text-muted">${shortAt(x.at)} 匯入</span></li>`).join('')}</ul></div>`;
}

// ---------------------------------------------------------------- 匯入

function importModal() {
  const shops = Object.keys(shopee.SHOPS);
  const last = local.get(SHOP_KEY, shops[0]);
  openModal(`<div class="modal modal-wide">
    ${modalHeader('匯入蝦皮商品檔')}
    <ol class="steps">
      <li>到蝦皮賣家中心「商品 → 大量工具 → 大量更新」，下載「銷售資訊」的檔案（xlsx 或 csv 都可以）。</li>
      <li>這是哪個賣場的？價格會跟那個賣場的價格比。
        <select id="sh-shop" data-segmented aria-label="賣場">${shops.map((s) => `<option value="${esc(s)}" ${s === last ? 'selected' : ''}>${esc(s)}（${PRICE_FIELDS[shopee.SHOPS[s]].label}）</option>`).join('')}</select></li>
      <li>選檔案：<input type="file" id="sh-file" accept=".xlsx,.csv,text/csv,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"></li>
    </ol>
    <p class="form-hint">記下每個規格在蝦皮上的價格和庫存（不動你自己的庫存）。同一個賣場重新匯入會整份換新。</p>
    <p class="form-error"></p>
    <div id="sh-preview"></div>
    <div class="form-actions"><span class="spacer"></span>
      <button type="button" class="btn btn-outline" data-action="close-modal">取消</button>
      <button type="button" class="btn btn-primary" id="sh-commit" disabled>匯入</button>
    </div></div>`);
  let parsed = null;
  const err = (m) => { $('.form-error', modal).textContent = m; };
  const preview = () => {
    if (!parsed) return;
    const shop = $('#sh-shop').value;
    const index = byVid(parsed.items);
    const matched = db.all('catalog').filter((p) => itemsOf(p, index).length).length;
    const zero = parsed.items.filter((x) => !x.stock).length;
    // 選錯賣場：檔裡的規格大多存在別的賣場，或這次會刪掉這個賣場一半以上的規格
    const { overlap, removed, stored } = shopee.checkShop(parsed.items, shop);
    const other = Object.entries(overlap).find(([s, n]) => s !== shop && n > (overlap[shop] ?? 0));
    const warn = other ? `這份檔的規格大多是「${other[0]}」的，確定是${shop}嗎？`
      : removed && removed * 2 > stored ? `會拿掉${shop}原本 ${fmt(stored, 0)} 個規格裡的 ${fmt(removed, 0)} 個（檔裡沒有），確定是${shop}的檔嗎？` : '';
    $('#sh-preview').innerHTML = `<div class="import-summary">
      <p><b>${fmt(parsed.items.length, 0)}</b> 個規格（${fmt(new Set(parsed.items.map((x) => x.item)).size, 0)} 個蝦皮商品），庫存 0 的 ${fmt(zero, 0)} 個。</p>
      <p>對到你的商品 <b>${fmt(matched, 0)}</b> 個${parsed.skipped ? `；${parsed.skipped} 列沒有選項ID，跳過` : ''}${removed ? `；${shop}上次有、這次沒有的 ${fmt(removed, 0)} 個會拿掉` : ''}。</p>
      ${warn ? `<p><span class="tag tag-warn">請確認</span> ${esc(warn)}</p>` : ''}</div>`;
  };
  $('#sh-shop').onchange = preview;
  $('#sh-file').onchange = async (e) => {
    const f = e.target.files[0];
    parsed = null;
    $('#sh-commit').disabled = true;
    $('#sh-preview').innerHTML = '';
    err('');
    if (!f) return;
    let result;
    try { result = await parseShopeeFile(await f.arrayBuffer()); } catch (x) { if (e.target.files[0] === f) err(x.message); return; }
    if (e.target.files[0] !== f) return; // 讀的時候又換了一個檔：用新的那個
    parsed = result;
    preview();
    $('#sh-commit').disabled = false;
  };
  $('#sh-commit').onclick = () => {
    if (!parsed) return;
    const shop = $('#sh-shop').value;
    local.set(SHOP_KEY, shop);
    const removed = shopee.importItems(parsed.items, shop, db.today());
    toast(`已匯入${shop} ${fmt(parsed.items.length, 0)} 個規格${removed ? `（蝦皮上刪掉的 ${removed} 個拿掉了）` : ''}`, 'success');
    render();
    if (!diffModal(shop)) closeModal();
  };
}

// ---------------------------------------------------------------- 價格差異

/** 這個賣場的價格差異（勾選套用）。沒有差異回傳 false（不開視窗） */
function diffModal(shop) {
  const list = shopee.overview().diffs[shop] ?? [];
  const label = PRICE_FIELDS[shopee.SHOPS[shop]].label;
  if (!list.length) return false;
  const selling = firstOf('status');
  const row = (d, i) => {
    const pick = d.prices.length > 1
      ? `<select data-i="${i}" aria-label="用哪個價格" data-keep-select><option value="">不改</option>${d.prices.map((x) => `<option value="${x}">${money(x)}</option>`).join('')}</select>`
      : `<label class="inline-check"><input type="checkbox" data-i="${i}"${isSelling(d.p, selling) ? ' checked' : ''}> ${money(d.prices[0])}</label>`; // 預設只勾在賣的：暫停、不賣了的多半是出清價
    const specs = [...new Set(d.items.map((x) => `${x.spec || '（沒有規格）'} ${money(x.price)}`))].join('、'); // 兩個蝦皮商品同一個規格名稱：寫一次就好
    return `<tr><td><a href="#product=${d.p.id}" data-action="shopee-open" data-id="${d.p.id}">${esc(productLabel(d.p))}</a><br><small class="text-muted">${esc(specs)}</small></td>
      <td>${esc(d.p.status || '')}</td><td class="num">${d.old ? money(d.old) : '—'}</td><td>${pick}</td></tr>`;
  };
  openModal(`<div class="modal modal-wide">
    ${modalHeader(`${shop}的價格不一樣（${list.length} 個）`)}
    <p class="form-hint">左邊是你記的${label}，右邊是蝦皮上的。勾的會改成蝦皮的價格，記在價格紀錄。先幫你勾了在賣的；盒損、即期、出清的規格不算。
      好幾個規格價格不同的，自己選一個或不改。</p>
    <div class="table-wrap"><table class="m-list"><thead><tr><th data-m="top">商品</th><th>狀態</th><th class="num">${label}</th><th data-m="act">改成</th></tr></thead><tbody>
      ${list.map(row).join('')}</tbody></table></div>
    <div class="form-actions"><span class="spacer"></span>
      <button type="button" class="btn btn-outline" data-action="close-modal">先不改</button>
      <button type="button" class="btn btn-primary" id="sh-apply">套用</button>
    </div></div>`);
  $('#sh-apply').onclick = () => {
    const chosen = [];
    for (const el of modal.querySelectorAll('[data-i]')) {
      const d = list[Number(el.dataset.i)];
      if (el.type === 'checkbox' ? el.checked : el.value) chosen.push({ id: d.p.id, price: el.type === 'checkbox' ? d.prices[0] : Number(el.value) });
    }
    if (!chosen.length) { closeModal(); return; }
    const at = list[0].items[0].at;
    const n = shopee.applyPrices(chosen, shop, `對蝦皮${shop}賣場商品檔（${shortAt(at)} 匯入）`);
    closeModal();
    toast(`改了 ${n} 個商品的${label}`, 'success');
    render();
  };
  return true;
}

export const ACTIONS = {
  'import-shopee': () => importModal(),
  'shopee-diffs': (el) => { if (!diffModal(el.dataset.shop)) toast(`${el.dataset.shop}的價格都一樣`, 'info'); },
  'shopee-open': (el) => { closeModal(); location.hash = `#product=${el.dataset.id}`; }, // 價格差異裡點商品：關掉視窗去看那個商品
};
