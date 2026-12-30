// 各頁共用的：畫面狀態（state）、這次畫面的資料（current，js/model.js）、重畫（render，app.js 設定）、
// 清單來源的說明（撈取時間、排定的那次還沒進來、沒有清單）、賣場小分頁、「待確認」的提醒。

import * as db from './db.js';
import * as sync from './cloud/sync.js';
import * as inbox from './inbox.js';
import { ARCHIVE_TAB } from './config.js';
import { $, esc, fmt, icon, local, modal, openModal, modalHeader, thumb, dataAttrs } from './ui.js';
import { fullImage } from './sheet.js';
import { shopShort, ordersToPick, batchStats, applyFilter, dueBy, resolveFilter } from './orders.js';
import { shortAt } from './time.js';
import { missedRun } from './agent.js';
import { remindTimes } from './history.js';
import { needsPrice } from './inventory.js';
import { firstOf } from './lists.js';
import { model } from './model.js';

export const page = $('#page');
// 訂單的顯示方式（卡片／清單）、選的賣場每台裝置自己記（local）：手機跟電腦習慣可能不一樣
// shop：好幾個賣場時，頁面上面的小分頁選哪個（'' 全部）
export const state = {
  tab: 'pick', pickDue: false, orderScope: 'todo', orderFilter: 'all', orderSort: 'urgency', orderView: local.get('orderView') === 'list' ? 'list' : 'card',
  q: { orders: '' }, shop: local.get('shop', ''),
};

let renderFn = () => {};
/** 重畫目前的頁面（app.js 的 render） */
export const render = () => renderFn();
export const setRender = (fn) => { renderFn = fn; };
/** 換到某一頁；已經在那頁就重畫（設 location.hash 一樣的值不會觸發 hashchange） */
export const go = (hash) => { if (location.hash === hash) render(); else location.hash = hash; };

/**
 * 畫完之後要捲到某個地方（例如揀貨單點「未對應」→ 商品頁的那一列）。不能在畫面函式裡直接捲：
 * 換頁時 app.js 畫完會再捲回這頁記住的位置，會把它蓋掉。所以先登記，app.js 捲完位置之後才跑（runPendingScroll）
 */
let pendingScroll = null;
export const scrollAfterRender = (fn) => { pendingScroll = fn; }; // 不只捲動：畫完才做的事都可以（例如揀貨單畫好再跳出開始揀貨）
export function runPendingScroll() { const fn = pendingScroll; pendingScroll = null; fn?.(); }

/** 這次畫面的資料（js/model.js），照頁面上面選的賣場 */
export const current = () => model({ shop: state.shop });

const SHORT_TIME = new Intl.DateTimeFormat('zh-TW', { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit', hour12: false });
export const shortTime = (iso) => (iso ? SHORT_TIME.format(new Date(iso)) : '');

/**
 * 「更新 12/15 09:00」或「貼上的清單」（寫「更新」不寫「撈取」：使用者的說法）。選了賣場寫那個賣場自己最新一次（別的賣場比較新，不能蓋掉這個賣場比較舊）；
 * 全部賣場寫最新的那次，各賣場各自的寫在 dataStatus
 */
export function sourceMeta(m) {
  if (!m.box) return '還沒有清單';
  if (m.box.pending) return `貼上的 ${m.box.pending} 列還沒寫進試算表`;
  const at = m.shop ? m.parsed?.shops.find((s) => s.shop === m.shop)?.fetchedAt : m.parsed?.fetchedAt;
  return at ? `更新 ${shortAt(at)}` : `${shortTime(m.box.readAt)} 讀取`;
}

/** 要寫狀態的賣場：選了賣場只有那個 */
const shownRuns = (m) => shopRuns(m).filter((s) => !m.shop || s.shop === m.shop);
/** 「甲店 今天 19:50、乙店 今天 20:21」：最近一次清單是哪時撈的 */
const latestRuns = (m) => shownRuns(m)
  .map((s) => `${s.shop && m.shopNames.length > 1 && !m.shop ? `${shopName(s.shop, m.shopNames)} ` : ''}${runLabel(s.run, m.today)}`).join('、');

/** 撈取時間（'YYYY-MM-DD HH:MM'）寫成「今天 15:00」「12/14 09:00」；todayWord 傳 '' 就是「15:00」 */
const runLabel = (run, today, todayWord = '今天 ') => `${run.slice(0, 10) === today ? todayWord : `${shortAt(run.slice(0, 10))} `}${run.slice(11)}`;

/** 各賣場最近一次撈取，加上該進來沒進來的那次（missed，沒有是 ''；照 history.remindTimes） */
const shopRuns = (m) => { const times = remindTimes(); return (m.parsed?.shops ?? []).map((s) => ({ ...s, missed: missedRun(s.run, times) })); };

const LATE_TIP = 'AI agent 跑完後按「重新讀取」；一直沒進來的話，看看 AI agent 的排程（或它這次的回報：筆數對不上時會整批不寫）。';

/**
 * 資料狀態（出貨、訂單頁的最上面）：每個賣場各自一段，試算表的讀取另外一段，不會混在一起：
 * - 賣場：最後一次撈到的時間（寫「更新」）＋狀態。「✓ 最新」／「確認 0 單」（撈了、沒有待出貨，agent 會寫只有撈取時間的一列）／
 *   「⚠ 15:00 那次還沒進來」（照 AI agent 的撈取時間 history.remindTimes，最近該進來的那次過了一小時還沒進來：資料可能過期）。
 *   別的賣場比較新不會蓋掉這個賣場比較舊（每個賣場用自己的 run）。選了賣場只寫那個賣場
 * - 試算表：讀取中／讀取失敗／要重新連線時寫出來，「畫面是 X 讀到的」：畫面留著上次讀到的資料（drawDataSync 跟著同步狀態更新）
 */
export function dataStatus(m) {
  if (!m.box || m.box.pending || !m.parsed) return '';
  const runs = shownRuns(m);
  const many = m.shopNames.length > 1;
  const item = (s) => {
    const zero = !m.allLines.some((l) => l.shop === s.shop);
    const st = s.missed ? `<span class="ds-late" title="${esc(LATE_TIP)}">⚠ ${esc(runLabel(s.missed, m.today))} 那次還沒進來，可能不是最新</span>`
      : zero ? '<span class="ds-ok">✓ 確認 0 單</span>' : '<span class="ds-ok">✓ 最新</span>';
    return `<li>${many ? shopTag(s.shop, null, m.shopNames) : '<span>蝦皮</span>'}<span>更新 ${esc(runLabel(s.run, m.today))}</span>${st}</li>`;
  };
  return `<ul class="data-status" aria-label="資料狀態">${runs.map(item).join('')}<li id="data-sync">${syncText(m.box.readAt)}</li></ul>`;
}

/** 試算表讀取狀態那一段（dataStatus）：沒事的時候寫幾點讀的（readAt：存的清單是哪時讀的） */
function syncText(readAt) {
  const { status, error } = sync.state;
  const read = readAt ? shortTime(readAt) : '';
  const kept = read ? `，畫面是 ${read} 讀到的` : '';
  if (status === 'syncing') return `<span class="ds-busy">${icon('refresh')}試算表讀取中…</span>`;
  if (status === 'error') return `<span class="ds-bad" title="${esc(error ?? '')}">⚠ 試算表讀取失敗${kept}</span>`;
  if (status === 'expired') return `<span class="ds-late">要重新連線${kept}</span>`;
  return read ? `<span>試算表 ${read} 讀取</span>` : '';
}

/** 同步狀態變了：只換資料狀態的試算表那段（整頁重畫會打斷正在勾的人；app.js 的 onSyncStatus 呼叫） */
export function drawDataSync() {
  const el = document.getElementById('data-sync');
  if (el) el.innerHTML = syncText(inbox.current()?.readAt);
}

/**
 * 沒有清單、欄位對不上時的說明（整頁都不能看）。沒問題回傳 ''。
 * 最新一次沒有待出貨不算：以前的訂單、這批揀貨、待確認的訂單都還要看得到，各頁自己寫空的時候（noPending）
 */
export function sourceProblem(m) {
  if (!m.box) return onboarding();
  if (m.parsed.missing.length) {
    return `<div class="empty-state">清單的第一列找不到「${esc(m.parsed.missing.join('、'))}」欄。<br>到「設定 → 欄位對應」告訴網站這些欄位在分頁裡叫什麼。
      <div class="settings-actions empty-actions"><button type="button" class="btn btn-outline btn-sm" data-action="edit-mapping">欄位對應</button></div></div>`;
  }
  return '';
}

/**
 * 還沒有清單時的開始三步驟（新手）：登入 Google → 設定 AI agent 撈單 → 讀進訂單。做過的打勾、下一步的按鈕是主要按鈕。
 * 不登入也能先「貼上清單試試看」（只存在這台）
 */
function onboarding() {
  const signedIn = !!sync.auth.getEmail();
  const agentSet = !!db.getSetting('agent.copiedTimes'); // 複製過給 AI agent 的指令
  const step = (done, now, title, body, action) => `<li class="onb-step${done ? ' done' : now ? ' now' : ''}">
    <span class="onb-mark" aria-hidden="true">${done ? icon('tick') : ''}</span>
    <div><b>${title}${done ? '<span class="sr-only">（做好了）</span>' : ''}</b><p class="form-hint">${body}</p>${!done && action ? `<div class="settings-actions">${action(now ? 'btn-primary' : 'btn-outline')}</div>` : ''}</div></li>`;
  return `<div class="onboarding"><h4>開始用：三個步驟</h4><ol class="onb-steps">
    ${step(signedIn, !signedIn, '用 Google 登入', '網站會建一份自己的試算表，資料存在你的 Google 雲端硬碟、換台裝置也看得到。', (cls) => `<button type="button" class="btn ${cls} btn-sm" data-action="sign-in">用 Google 登入</button>`)}
    ${step(agentSet, signedIn && !agentSet, '設定 AI agent 自動撈單', `到設定頁複製指令，貼到 AI agent 的排程。它會定時把蝦皮的待出貨接在試算表的「${esc(sync.tabTitle(ARCHIVE_TAB))}」分頁。`, (cls) => `<a class="btn ${cls} btn-sm" href="#settings">去設定</a>`)}
    ${step(false, signedIn && agentSet, '讀進訂單', 'AI agent 跑完後按「重新讀取」。還沒設定好也可以先貼上蝦皮的待出貨清單試試看。', (cls) => `${signedIn ? `<button type="button" class="btn ${cls} btn-sm" data-action="sync-now">${icon('refresh')}重新讀取</button>` : ''}
      <button type="button" class="btn btn-outline btn-sm" data-action="paste-list">${icon('clipboard')}貼上清單試試看</button>`)}
  </ol></div>`;
}

/** 最新一次沒有待出貨時的一句話（選了賣場寫那個賣場撈的時間） */
export function noPending(m) {
  const at = m.shop ? m.parsed?.shops.find((s) => s.shop === m.shop)?.fetchedAt : m.parsed?.fetchedAt; // 還沒有清單（parsed 是 null）：寫「清單是空的」，不要整頁壞掉
  return at ? `${esc(at)} 撈的時候沒有待出貨的訂單。` : '清單是空的。';
}

/** 卡片標題列的小按鈕：圖示＋文字，手機上只留圖示（.btn-label 藏起來，文字在 aria-label） */
export const headerBtn = ({ action, ic, label, cls = 'btn-outline', disabled = false }) =>
  `<button type="button" class="btn ${cls} btn-sm" data-action="${action}" aria-label="${label}" ${disabled ? 'disabled' : ''}>${icon(ic)}<span class="btn-label">${label}</span></button>`;

/** 卡片右上角的主要按鈕：有登入就是「重新讀取」，沒有就是「貼上清單」 */
export const refreshBtn = (cls = 'btn-primary') => (sync.auth.getEmail()
  ? headerBtn({ action: 'sync-now', ic: 'refresh', label: '重新讀取', cls: sync.state.status === 'syncing' ? `${cls} is-busy` : cls, disabled: sync.state.status === 'syncing' }) // 讀取中重畫也還是轉圈、不能按
  : headerBtn({ action: 'paste-list', ic: 'clipboard', label: '貼上清單', cls }));

const SHOP_COLORS = 5; // css 的 .shop-c0～c4；第 6 個賣場開始重複（旁邊都寫名稱，不會看錯）
/** 賣場顏色的 class（shop-c0～c4；不在 names 裡的 shop-cx 灰色）：標籤、統計頁的長條都用這個 */
export const shopColor = (name, names = []) => `shop-c${names.includes(name) ? names.indexOf(name) % SHOP_COLORS : 'x'}`;
/**
 * 賣場標籤：色點＋名稱（＋件數 n）。顏色照賣場在 names（current().shopNames）裡的順序，
 * 好幾個賣場混在一起時一眼分得出來（照名稱雜湊的話兩個賣場可能撞同一色）。不在 names 裡的（很久沒撈的賣場的舊訂單）灰色
 */
/** 使用者取的賣場簡稱（設定頁；settings shop.nicks，會同步）：{ 完整名稱: 簡稱 } */
export function shopNicks() {
  try { return JSON.parse(db.getSetting('shop.nicks') || '{}') ?? {}; } catch { return {}; }
}
/** 畫面上寫的賣場名（簡稱）；完整名稱放 title */
export const shopName = (name, names = []) => shopShort(name, names, shopNicks());

export const shopTag = (name, n, names = []) =>
  `<span title="${esc(name)}" class="shop-tag ${shopColor(name, names)}">${esc(shopName(name, names))}${n == null ? '' : ` <b>${n}</b>`}</span>`;

/**
 * 好幾個賣場時，頁面上面的小分頁：全部／● 甲店／● 乙店（每台裝置自己記），色點跟賣場標籤同一色。
 * runs：每格下面小字寫那個賣場哪時更新的（今天的只寫時間；還沒進來的變黃色，說明在 dataStatus）——揀貨單、訂單頁用，不另外佔一行
 */
export function shopTabs(m, { runs = false } = {}) {
  if (m.shopNames.length < 2) return '';
  const byShop = new Map(runs ? shopRuns(m).map((s) => [s.shop, s]) : []);
  const opt = (n) => {
    const s = byShop.get(n);
    return ` data-cls="shop-dot ${shopColor(n, m.shopNames)}${s?.missed ? ' late' : ''}"${s ? ` data-sub="${esc(`${s.missed ? '⚠ ' : ''}${runLabel(s.run, m.today, '')}`)}"` : ''}`;
  };
  return `<select id="shop-tab" data-segmented aria-label="賣場"><option value="" ${m.shop ? '' : 'selected'}>全部賣場</option>${m.shopNames.map((n) =>
    `<option value="${esc(n)}" ${m.shop === n ? 'selected' : ''} data-short="${esc(shopName(n, m.shopNames))}" ${opt(n)}>${esc(n)}</option>`).join('')}</select>`;
}
const setShop = (v) => { state.shop = v; local.set('shop', v); render(); };
export function bindShopTab() {
  const el = $('#shop-tab');
  if (el) el.onchange = () => setShop(el.value);
}

/**
 * 導覽列上的「目前賣場」：賣場選擇各頁共用、也記在這台裝置，換頁時一直寫在上面，不用自己記；點它直接換。
 * 照這頁有沒有賣場分頁（shopTabs）決定要不要出現：商品、設定、統計的庫存這些不分賣場的不放，免得以為也篩了
 */
export function drawShopCtx() {
  const box = $('#shop-ctx');
  const tabs = page.querySelector('#shop-tab');
  box.hidden = !tabs;
  if (!tabs) return;
  const on = tabs.selectedOptions[0];
  box.className = `shop-ctx${on.value ? ` on ${shopColor(on.value, [...tabs.options].map((o) => o.value).filter(Boolean))}` : ''}`;
  box.title = on.value ? `只看 ${on.textContent}（點這裡換賣場）` : '全部賣場（點這裡換賣場）';
  $('#shop-ctx-v').textContent = on.dataset.short || on.textContent;
  const sel = box.querySelector('select');
  sel.innerHTML = tabs.innerHTML;
  sel.value = tabs.value;
  sel.onchange = () => setShop(sel.value);
}

/** 最新一次沒撈到、還沒確認的訂單（state 'gone'）：訂單頁範圍的名稱、訂單和揀貨單上的標籤。用詞規則見 CLAUDE.md（蝦皮那邊的加「蝦皮：」，可能是漏撈，不說死） */
export const GONE_LABEL = '待確認';
/**
 * 最新一次撈取沒有、還沒確認的訂單的標籤（訂單卡、提醒）。不寫「蝦皮：…」：這是網站比對清單的結果，不是蝦皮的狀態。
 * last：這筆最後一次出現在清單的撈取時間（滑過看）
 */
export const goneTag = (last = '') => `<span class="tag tag-warn tag-long"${last ? ` title="最後一次出現在清單：${esc(last)}"` : ''}>待確認：訂單未出現在最近一次待出貨清單</span>`;
export const GONE_TAG = '<span class="tag tag-warn">待確認</span>';

/** 最新一次沒撈到、還沒確認的訂單有幾筆（訂單頁的「待確認」） */
export const goneCount = (m) => m.orders.filter((o) => o.state === 'gone').length;

/** 最新一次沒撈到、還沒確認的訂單：提醒確認（寄出了？取消了？），點「去確認」跳到訂單頁的「待確認」。標籤跟訂單卡上的一樣 */
export function goneNote(m) {
  const n = goneCount(m);
  const at = latestRuns(m);
  return n ? alertRow({ title: `${GONE_TAG}${n} 筆訂單未出現在最近一次待出貨清單`, sub: `${at ? `最近一次清單：${esc(at)}。` : ''}要確認寄出了還是取消了`, link: '<a href="#orders" data-action="show-gone">去確認 ›</a>' }) : '';
}

/**
 * 蝦皮商品旁的對應標示（揀貨單、訂單共用）：對到商品的「›」看那個商品；還沒對到的「未對應」，點了到商品頁「還沒對應」裡的那一個（key：蝦皮商品鍵）。
 * productId：對到的商品（沒有就算還沒對到）。link false：只標不連（本身是打勾按鈕的包貨品項）。
 * go false：對到的不放「›」（那一列已經有別的地方進商品，例如揀貨單的照片；少一個小按鈕，長輩不會點錯）。
 * flag false：不標「未對應」（已經沒事要做的訂單：包好了、寄出了、取消了，事後對應也不會補扣庫存）；一個商品都還沒建的也不標（全部都是，標了只是吵）
 * held：對應有疑慮（keys.matchIssue 的 { multi, why }）：標「待確認對應」，點了看兩邊名稱、確認或去改（products-page 的 check-match）；
 * keys 這一列所有的蝦皮身分（確認時全部記下來）、shopee 蝦皮的名稱（視窗裡跟自己的商品並排）
 */
function mapMark({ productId, key, keys = [key], held = null, shopee = '', link = true, flag = true, go = true }) {
  if (productId && held) {
    if (!flag) return '';
    return link ? ` <span class="tag tag-warn tag-link" role="button" tabindex="0" data-action="check-match" ${dataAttrs({ id: productId, keys: keys.join('\n'), why: held.why, multi: held.multi ? '1' : '', shopee })} title="${esc(held.why)}">待確認對應 ›</span>`
      : ` <span class="tag tag-warn" title="${esc(held.why)}：包好了不會扣這一項的庫存">待確認對應</span>`;
  }
  if (productId) return link && go ? ` <span class="pick-go" data-action="goto-product" data-id="${productId}" title="看這個商品（庫存、地點）">${icon('chevron-right')}</span>` : '';
  if (!flag || !db.count('catalog')) return '';
  return link ? ` <span class="tag tag-warn tag-link" data-action="goto-unmapped" data-key="${esc(key)}" title="到商品頁對應">未對應 ›</span>`
    : ' <span class="tag tag-warn" title="還沒對到商品：包好了不會扣庫存">未對應</span>';
}

/** 名稱的最後一個字（中日文）或最後一個詞（英文），跟後面的 › 黏在一起不換行（「未對應」標籤比較寬，照常換行，免得手機上撐出畫面） */
const LAST_CHUNK = /([\u3000-\u9fff\uff00-\uffef]|[^\s\u3000-\u9fff\uff00-\uffef]{1,12})$/u;

/** 商品名稱＋mapMark（揀貨單、訂單頁）：名稱太長換行時，› 不會自己掉到下一行 */
export function nameWithMark(name, opts) {
  const mark = mapMark(opts);
  const m = opts.productId && !opts.held && opts.link !== false && name.match(LAST_CHUNK);
  if (!m) return esc(name) + mark;
  return `${esc(name.slice(0, m.index))}<span class="nowrap">${esc(m[1])}${mark}</span>`;
}

/**
 * 還在賣、卻沒填賣價的商品（inventory.needsPrice）：標「沒填價格 ›」，點了直接開「改價格」。統計的賣最多、商品列表共用；p 沒有（商品刪了）不標。
 * 跟 mapMark（nameWithMark 用的）一樣前面帶一個空白，接在名稱後面直接用
 */
export const priceMark = (p) => (p && needsPrice(p, firstOf('status'))
  ? ` <span class="tag tag-warn tag-link" data-action="edit-price" data-id="${p.id}" title="點一下填拍賣價、商城價">沒填價格 ›</span>` : '');

/** 頁面裡的分頁（連結，一格一樣寬）：tabs [[key, href, 文字, 旁邊小字]]，active 是選著的 key */
export const subTabs = (tabs, active, label, cls = '') => `<nav class="chart-type-toggle sub-tabs ${cls}" aria-label="${label}">${tabs.map(([k, href, text, sub]) =>
  `<a class="chart-type-btn ${k === active ? 'active' : ''}" href="${href}"${k === active ? ' aria-current="page"' : ''}>${text}${sub ? `<small>${sub}</small>` : ''}</a>`).join('')}</nav>`;

/** 還沒包的訂單（訂單頁的「還沒包」、出貨區的包貨） */
export const isTodo = (o) => o.state === 'open' && !o.packed;

/**
 * 點商品照片放大看（揀貨單、包貨）：不跳頁，看完關掉回原本的位置。長輩也好按：照片大、字大，只有「關閉」「看商品詳細」兩顆。
 * 沒照片但對到商品的也能點（看放哪、進商品詳細）。i：{ image, name, product, productId, qty }，sub 小字、loc 放哪；empty 沒照片的框滑過寫什麼。
 * 都不能點（沒照片、沒對到）就只是小圖。回傳 html（點了打勾的那一顆裡面也能放：app.js 讓裡面的先處理）
 */
export function zoomThumb(i, { sub = '', loc = '', qty = i.qty, empty = '' } = {}) {
  const img = thumb(i.image, empty);
  if (!i.image && !i.productId) return img;
  const label = i.image ? '放大看' : '看這個商品';
  return `<span class="pick-thumb" data-action="zoom-photo" role="button" tabindex="0" aria-label="${label}" title="${label}"${dataAttrs({ name: i.name || i.product, sub, loc, qty, id: i.productId })}>${img}</span>`;
}
/** 放大的視窗。el：點的那個照片（照片網址照畫面上那張拿：讀不到已經換成空白框的就當沒照片） */
export function zoomPhoto(el) {
  const d = el.dataset;
  const src = el.querySelector('img')?.getAttribute('src') ?? '';
  if (!src && !d.id) return; // 照片讀不到、也沒對到商品：沒東西可看
  const big = fullImage(src);
  openModal(`<div class="modal photo-modal">${modalHeader(d.name || '商品')}
    ${src ? `<img class="photo-big" src="${esc(big)}" alt="${esc(d.name ?? '')}" referrerpolicy="no-referrer">` : '<div class="empty-state">沒有照片</div>'}
    ${d.sub ? `<p class="text-muted photo-sub">${esc(d.sub)}</p>` : ''}
    <div class="photo-facts">${d.loc ? `<span>放在 <b>${esc(d.loc)}</b></span>` : ''}${d.qty ? `<span>要拿 <b>×${esc(d.qty)}</b></span>` : ''}</div>
    <div class="form-actions"><button type="button" class="btn btn-outline" data-action="close-modal">關閉</button>
      ${d.id ? `<button type="button" class="btn btn-primary" data-action="goto-product" data-id="${esc(d.id)}">看商品詳細</button>` : ''}</div></div>`);
  const img = $('.photo-big', modal);
  if (img) img.onerror = () => { // 原圖讀不到：用縮圖；縮圖也不行就寫「沒有照片」，不要留破圖
    if (img.src !== new URL(src, location.href).href) img.src = src;
    else img.replaceWith(Object.assign(document.createElement('div'), { className: 'empty-state', textContent: '沒有照片' }));
  };
}

/** 出貨區上面的兩個分頁：① 揀貨（#pick）｜② 包貨（#pack），旁邊小字寫進度。m：current() */
export function shipTabs(m, active) {
  const todo = m.orders.filter(isTodo).length;
  return subTabs([['pick', '#pick', '① 揀貨', m.batch ? '揀貨中' : ''], ['pack', '#pack', '② 包貨', todo ? `還沒包 ${todo}` : '']], active, '出貨', 'ship-tabs');
}

/**
 * 出貨總覽（出貨區兩頁的最上面）：待揀／待包／待確認三張卡，點了到那裡。照選的賣場算。
 * 待揀：還有商品沒揀的訂單（揀貨中寫這批揀到幾件）；待包：還沒包的訂單；待確認：沒出現在最近一次清單的訂單＋對應待確認的商品（包好不會扣的）
 */
export function shipOverview(m) {
  if (!m.box) return '';
  const lines = m.lines;
  const toPick = ordersToPick(lines, m.marks).size;
  const todo = m.orders.filter(isTodo);
  const gone = goneCount(m);
  const held = new Set(todo.flatMap((o) => o.items.filter((i) => i.held).map((i) => i.productId))).size;
  const b = m.batch && batchStats(m.batch.orders, m.allLines, m.marks);
  const card = (href, label, n, unit, sub, tone = '', action = '') => `<a class="ship-card${n ? ` ${tone}` : ' done'}" href="${href}"${action ? ` data-action="${action}"` : ''}>
    <span class="ship-card-label">${label}</span><b>${n}<small> ${unit}</small></b><span class="ship-card-sub">${sub}</span></a>`;
  return `<nav class="ship-overview" aria-label="出貨總覽">
    ${card('#pick', '待揀', toPick, '筆', b ? `${esc(m.batch.no.replace(/^\d{4}-\d{2}-\d{2} /, ''))}：揀好 ${b.picked}／${b.units} 件` : toPick ? '還沒開始揀' : '都揀好了 ✓')}
    ${card('#pack', '待包', todo.length, '筆', todo.length ? `今天要出 ${applyFilter(todo, 'due').length} 筆` : '都包好了 ✓')}
    ${card('#orders', '待確認', gone + held, '項', [gone && `${gone} 筆訂單去向`, held && `${held} 個商品對應`].filter(Boolean).join('・') || '沒有要確認的 ✓', 'warn', gone ? 'show-gone' : '')}
  </nav>`;
}

/** 揀貨單要看的：進行中的批次＝這批的商品；沒有批次＝還要揀的（預覽） */
export const shownLines = (m) => (m.batch ? m.split.batch : m.split.next);
/** 其中今天到期（含過期）的；揀貨單的「今天要出」膠囊、下面的提醒都數這個 */
export const dueLines = (m) => shownLines(m).filter((l) => dueBy(l, m.today));
export const DUE_LABEL = resolveFilter('due').label; // 跟訂單頁的「今天要出」膠囊同一個名字

/**
 * 「今天要出」的提醒（出貨、訂單頁）：今天到期還沒揀的訂單。按鈕是 js/pick-page.js 的 pick-due-start：
 * 到揀貨單、打開「今天要出」，直接跳出開始揀貨（今天要出的已經選好）。揀貨中、清單有問題時不放
 */
export function dueReminder(m) {
  if (m.batch || sourceProblem(m)) return '';
  const n = new Set(dueLines(m).map((l) => l.order_no)).size;
  return n ? alertRow({ title: `${DUE_LABEL} ${n} 筆訂單還沒揀`, sub: `按「揀${DUE_LABEL}的」：這幾筆先選好，開這批揀貨單`, link: `<button type="button" class="btn btn-primary btn-sm" data-action="pick-due-start">${icon('box')}揀${DUE_LABEL}的</button>` }) : '';
}

/** 數字卡：label、大字、底下一行小字 */
/** press { on, attrs }：畫成可以點的按鈕（切換鈕，on 是選著的；attrs 放 data-action 這些） */
export const tile = (label, value, sub = '', press = null) => {
  const body = `<span>${label}</span><b>${value}</b>${sub}`;
  return press
    ? `<button type="button" class="stat-tile${press.on ? ' active' : ''}" aria-pressed="${!!press.on}" ${press.attrs}>${body}</button>`
    : `<div class="stat-tile">${body}</div>`;
};
/** 數字卡上的大錢：10 萬以上寫「$167.4 萬」（手機塞得下），滑過看完整的 */
export const bigMoney = (n) => {
  const full = `$${fmt(n, 0)}`;
  return n >= 1e5 ? `<span title="${full}">$${fmt(Math.round(n / 1e3) / 10, 1)} 萬</span>` : full;
};

/** 頁首的提醒：一個問題一行（圖示、粗體說什麼事、小字影響），右邊連到處理的地方。tone：warn 黃底要處理、note 灰底看看就好 */
/** 清單下面的「再顯示 N 個（還有 M 個）」：shown 已經列出幾個、total 全部幾個、step 一次多幾個；全列出來了回傳 '' */
export const moreBtn = ({ action, shown, total, step, unit = '個', data = '' }) => (total > shown
  ? `<button type="button" class="btn btn-outline more-rows" data-action="${action}"${data}>再顯示 ${Math.min(step, total - shown)} ${unit}（還有 ${total - shown} ${unit}）</button>` : '');

/** 按鈕的字：電腦寫長的、手機寫短的（擠得進一行） */
export const labels = (long, short) => `<span class="lbl-long">${long}</span><span class="lbl-short">${short}</span>`;

/** narrowSub false：小字只是補充說明，手機上不寫（一頁好幾條提醒時不要佔掉半個畫面） */
export const alertRow = ({ title, sub = '', link = '', tone = 'warn', narrowSub = true }) =>
  `<div class="alert-row alert-${tone}">${icon(tone === 'warn' ? 'alert' : 'info')}<div><b>${title}</b>${sub ? `<span${narrowSub ? '' : ' class="wide-only"'}>${sub}</span>` : ''}</div>${link}</div>`;

/** 頁首的提醒們（alertRow 的 HTML，假的跳過）：包成一塊；都沒有回傳 '' */
export function alertsOf(list) {
  const html = list.filter(Boolean).join('');
  return html ? `<div class="alerts">${html}</div>` : '';
}
