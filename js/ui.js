// 畫面共用的小工具（沿用 finance-watcher 的元件，見 docs/ui-guidelines.md）：
// 圖示、訊息、彈出視窗、少數選項變按鈕、點一下看說明、表單視窗、打字確認、列印、下載。
// CSP 不允許 inline script：按鈕一律用 data-action，由 app.js 的事件委派處理。

import { APP_ID } from './config.js';
import { fieldVisible, fieldLabel } from './fields.js';

/** 每台裝置自己記的設定（localStorage，不同步）：顯示方式、字體大小這類手機跟電腦習慣不一樣的。無痕模式之類存不了就這次有效 */
export const local = {
  get: (k, def) => { try { return localStorage.getItem(`${APP_ID}.${k}`) ?? def; } catch { return def; } },
  set: (k, v) => { try { localStorage.setItem(`${APP_ID}.${k}`, v); } catch { /* 這次有效就好 */ } },
};

export const $ = (sel, root = document) => root.querySelector(sel);
/** 下拉選單的選項（option 標籤）：entries [[值, 顯示的字]]，cur 是選中的值 */
export const optionsOf = (entries, cur) => entries.map(([v, label]) => `<option value="${esc(v)}" ${String(v) === String(cur) ? 'selected' : ''}>${esc(label)}</option>`).join('');
export const modal = document.getElementById('modal');

export const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

const numberFormats = new Map(); // 每次 toLocaleString 帶選項都要重建格式，統計頁數字一多就慢：共用一個（reze-helper docs/speed.md）
export function fmt(v, digits = 2) {
  if (v == null || !Number.isFinite(v)) return '—';
  if (!numberFormats.has(digits)) numberFormats.set(digits, new Intl.NumberFormat('zh-TW', { maximumFractionDigits: digits }));
  return numberFormats.get(digits).format(v);
}

/** 搜尋：任一欄位包含關鍵字（不分大小寫）；空字串都符合 */
export const matches = (q, ...fields) => !q || fields.some((f) => String(f ?? '').toLowerCase().includes(q.toLowerCase()));

// ---------------------------------------------------------------- 圖示

/** 線條圖示（24×24、stroke）。用法：<span data-icon="名稱"></span> 或 svgIcon('名稱')。要新的就照這個格式加 */
export const ICONS = {
  list: '<path d="M8 6h13M8 12h13M8 18h13M3 6h.01M3 12h.01M3 18h.01"/>',
  gear: '<circle cx="12" cy="12" r="3"/><path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 0 1 0 2.83 2 2 0 0 1-2.83 0l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 0 1-2 2 2 2 0 0 1-2-2v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 0 1-2.83 0 2 2 0 0 1 0-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 0 1-2-2 2 2 0 0 1 2-2h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 0 1 0-2.83 2 2 0 0 1 2.83 0l.06.06a1.65 1.65 0 0 0 1.82.33H9a1.65 1.65 0 0 0 1-1.51V3a2 2 0 0 1 2-2 2 2 0 0 1 2 2v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 0 1 2.83 0 2 2 0 0 1 0 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82V9a1.65 1.65 0 0 0 1.51 1H21a2 2 0 0 1 2 2 2 2 0 0 1-2 2h-.09a1.65 1.65 0 0 0-1.51 1z"/>',
  grid: '<rect x="3" y="3" width="7" height="9" rx="1"/><rect x="14" y="3" width="7" height="5" rx="1"/><rect x="14" y="12" width="7" height="9" rx="1"/><rect x="3" y="16" width="7" height="5" rx="1"/>',
  users: '<path d="M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2"/><circle cx="9" cy="7" r="4"/><path d="M22 21v-2a4 4 0 0 0-3-3.87"/><path d="M16 3.13a4 4 0 0 1 0 7.75"/>',
  wallet: '<path d="M19 7V4a1 1 0 0 0-1-1H5a2 2 0 0 0 0 4h15a1 1 0 0 1 1 1v4h-3a2 2 0 0 0 0 4h3a1 1 0 0 0 1-1v-2a1 1 0 0 0-1-1"/><path d="M3 5v14a2 2 0 0 0 2 2h15a1 1 0 0 0 1-1v-4"/>',
  cloud: '<path d="M17.5 19H9a7 7 0 1 1 6.71-9h1.79a4.5 4.5 0 1 1 0 9Z"/>',
  // 同步狀態：同一朵雲，加不同記號
  'cloud-check': '<path d="M7 18h10a4 4 0 0 0 .6-7.96A6 6 0 0 0 6.1 9.6 4.2 4.2 0 0 0 7 18z"/><path d="M9.5 13.5l2 2 3.5-3.5"/>',
  'cloud-up': '<path d="M7 18h10a4 4 0 0 0 .6-7.96A6 6 0 0 0 6.1 9.6 4.2 4.2 0 0 0 7 18z"/><path d="M12 16v-5M9.5 13.5 12 11l2.5 2.5"/>',
  'cloud-sync': '<path d="M7 18h10a4 4 0 0 0 .6-7.96A6 6 0 0 0 6.1 9.6 4.2 4.2 0 0 0 7 18z"/><path d="M9 14h.01M12 14h.01M15 14h.01"/>',
  'cloud-off': '<path d="M7 18h10a4 4 0 0 0 .6-7.96A6 6 0 0 0 6.1 9.6 4.2 4.2 0 0 0 7 18z"/><path d="M3 3l18 18"/>',
  database: '<ellipse cx="12" cy="5" rx="9" ry="3"/><path d="M3 5v14a9 3 0 0 0 18 0V5"/><path d="M3 12a9 3 0 0 0 18 0"/>',
  alert: '<path d="m21.73 18-8-14a2 2 0 0 0-3.48 0l-8 14A2 2 0 0 0 4 21h16a2 2 0 0 0 1.73-3Z"/><path d="M12 9v4M12 17h.01"/>',
  info: '<circle cx="12" cy="12" r="10"/><path d="M12 16v-4M12 8h.01"/>',
  message: '<path d="M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z"/>',
  sliders: '<path d="M4 6h10M18 6h2M4 12h4M12 12h8M4 18h12M20 18h0"/><circle cx="16" cy="6" r="2"/><circle cx="10" cy="12" r="2"/><circle cx="18" cy="18" r="2"/>',
  chart: '<path d="M3 3v18h18"/><path d="M7 16v-5M12 16V8M17 16v-9"/>',
  check: '<circle cx="12" cy="12" r="10"/><path d="m9 12 2 2 4-4"/>',
  refresh: '<path d="M21 12a9 9 0 1 1-2.64-6.36"/><path d="M21 3v6h-6"/>',
  plus: '<path d="M12 5v14M5 12h14"/>',
  pencil: '<path d="M17 3a2.85 2.83 0 1 1 4 4L7.5 20.5 2 22l1.5-5.5Z"/><path d="m15 5 4 4"/>',
  trash: '<path d="M3 6h18M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6M8 6V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2"/><path d="M10 11v6M14 11v6"/>',
  download: '<path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/><path d="m7 10 5 5 5-5M12 15V3"/>',
  upload: '<path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/><path d="m17 8-5-5-5 5M12 3v12"/>',
  copy: '<rect x="9" y="9" width="12" height="12" rx="2"/><path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1"/>',
  printer: '<path d="M6 9V2h12v7"/><path d="M6 18H4a2 2 0 0 1-2-2v-5a2 2 0 0 1 2-2h16a2 2 0 0 1 2 2v5a2 2 0 0 1-2 2h-2"/><rect x="6" y="14" width="12" height="8"/>',
  sparkles: '<path d="M12 3l1.9 5.8L20 10.7l-6.1 1.9L12 18.5l-1.9-5.9L4 10.7l6.1-1.9z"/><path d="M19 17v4M17 19h4"/>',
  x: '<path d="M18 6 6 18M6 6l12 12"/>',
  'chevron-left': '<path d="m15 18-6-6 6-6"/>',
  'chevron-right': '<path d="m9 18 6-6-6-6"/>',
  box: '<path d="m7.5 4.27 9 5.15"/><path d="M21 8a2 2 0 0 0-1-1.73l-7-4a2 2 0 0 0-2 0l-7 4A2 2 0 0 0 3 8v8a2 2 0 0 0 1 1.73l7 4a2 2 0 0 0 2 0l7-4A2 2 0 0 0 21 16Z"/><path d="m3.3 7 8.7 5 8.7-5"/><path d="M12 22V12"/>',
  tag: '<path d="M12.59 2.59A2 2 0 0 0 11.17 2H4a2 2 0 0 0-2 2v7.17a2 2 0 0 0 .59 1.42l8.7 8.7a2.43 2.43 0 0 0 3.42 0l6.58-6.58a2.43 2.43 0 0 0 0-3.42z"/><circle cx="7.5" cy="7.5" r=".5"/>',
  clipboard: '<rect x="8" y="2" width="8" height="4" rx="1"/><path d="M16 4h2a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2h2"/><path d="M12 11h4M12 16h4M8 11h.01M8 16h.01"/>',
  tick: '<path d="M20 6 9 17l-5-5"/>',
  type: '<path d="M4 7V4h16v3M9 20h6M12 4v16"/>',
  external: '<path d="M15 3h6v6M10 14 21 3M18 13v6a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h6"/>',
  inbox: '<path d="M22 12h-6l-2 3h-4l-2-3H2"/><path d="M5.45 5.11 2 12v6a2 2 0 0 0 2 2h16a2 2 0 0 0 2-2v-6l-3.45-6.89A2 2 0 0 0 16.76 4H7.24a2 2 0 0 0-1.79 1.11z"/>',
};

/** 用參照畫圖示：路徑只放一份在 applyIcons 加的 sprite 裡（#i-名稱） */
export const svgIcon = (name) => `<svg aria-hidden="true"><use href="#i-${name}"/></svg>`;
/** 文字前面的小圖示 */
export const icon = (name) => `<span class="i">${svgIcon(name)}</span>`;

export function applyIcons(root = document) {
  if (!document.getElementById('icon-sprite')) {
    const symbols = Object.entries(ICONS).map(([name, paths]) =>
      `<symbol id="i-${name}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">${paths}</symbol>`).join('');
    document.body.insertAdjacentHTML('afterbegin', `<svg id="icon-sprite" width="0" height="0" style="position:absolute" aria-hidden="true">${symbols}</svg>`);
  }
  root.querySelectorAll('[data-icon]').forEach((el) => {
    if (ICONS[el.dataset.icon]) el.innerHTML = svgIcon(el.dataset.icon);
  });
}

/** 列上的圖示按鈕：[圖示, 樣式, 文字]；文字是 tooltip 也是螢幕閱讀器念的名字 */
const ROW_ACTIONS = {
  edit: ['pencil', 'btn-outline', '編輯'],
  delete: ['trash', 'btn-danger', '刪除'],
  view: ['list', 'btn-outline', '明細'],
  print: ['printer', 'btn-outline', '列印'],
};
/** data-* 屬性：{ id: 3, name: 'a' } → ` data-id="3" data-name="a"`（值是 null／undefined／'' 的不寫） */
export const dataAttrs = (data) => Object.entries(data).filter(([, v]) => v != null && v !== '').map(([k, v]) => ` data-${k}="${esc(v)}"`).join('');

/** rowBtn('edit', 'edit-item', { id: 3 }) → 有 data-action="edit-item" data-id="3" 的圖示按鈕 */
export const rowBtn = (kind, action, data = {}, label = ROW_ACTIONS[kind][2]) => {
  const [name, cls] = ROW_ACTIONS[kind];
  return `<button type="button" class="btn ${cls} btn-sm btn-icon" title="${label}" aria-label="${label}" data-action="${action}"${dataAttrs(data)}>${svgIcon(name)}</button>`;
};

// ---------------------------------------------------------------- 說明

/** 標題旁的 ⓘ：說明放在 title，滑鼠移上去或手機點一下會顯示（initTapTips）。只能是純文字 */
export const info = (text) => `<span class="info" title="${esc(text)}">ⓘ</span>`;
/** 比較長的教學：收起來，點開才看 */
export const guide = (summary, html) => `<details class="guide"><summary>${esc(summary)}</summary><div>${html}</div></details>`;

/** 小圖。沒有圖就放空格，讓每列對齊；title 是空框滑過時的說明，cls 是額外的 class（打不開時換成空框也保留） */
export const thumb = (url, title = '', cls = '') => (url
  ? `<img class="thumb ${cls}" src="${esc(url)}" alt="" loading="lazy" referrerpolicy="no-referrer">`
  : `<span class="thumb thumb-empty ${cls}"${title ? ` title="${esc(title)}"` : ''}></span>`);

// 圖片網址讀不到（過期、被擋）：換成空白框，不要留一塊白的或破圖
document.addEventListener('error', (e) => {
  const img = e.target;
  if (img instanceof HTMLImageElement && img.classList.contains('thumb')) img.replaceWith(Object.assign(document.createElement('span'), { className: img.className.replace('thumb', 'thumb thumb-empty') }));
}, true);

/** 篩選膠囊：data 是其他 data-* 屬性 */
export const filterChip = ({ action, label, count, on = false, data = {}, cls = '' }) =>
  `<button type="button" class="filter-chip ${on ? 'active' : ''} ${cls}" data-action="${action}"${dataAttrs(data)} aria-pressed="${on}">${esc(label)}${count == null ? '' : ` ${count}`}</button>`;

// ---------------------------------------------------------------- 訊息、視窗

/** 開著的視窗在瀏覽器最上層（top layer），z-index 蓋不過；popover 重開一次就會在它上面 */
export function raise(el) {
  if (!el.showPopover) return;
  if (el.matches(':popover-open')) el.hidePopover();
  el.showPopover();
}

/**
 * 短訊息。type：success | error | info。
 * 一般訊息 3 秒後消失。action: { label, run } 加一個按鈕（例如「復原」），留久一點讓人來得及按：
 * 預設 8 秒（timeout 可改；timeout: 0 表示按了才消失）。id 相同的訊息不重複出現。
 */
export function toast(message, type = 'success', { action, id, timeout } = {}) {
  if (id && document.getElementById(id)) return;
  const container = document.getElementById('toast-container');
  const t = document.createElement('div');
  t.className = `toast toast-${type}`;
  if (id) t.id = id;
  const text = document.createElement('span');
  text.textContent = message;
  t.appendChild(text);
  container.appendChild(t);
  raise(container);
  if (action) {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'btn btn-primary btn-sm';
    btn.textContent = action.label;
    btn.addEventListener('click', () => { t.remove(); action.run(); });
    t.appendChild(btn);
    t.classList.add('toast-action');
    const ms = timeout ?? 8000;
    if (ms) {
      t.style.animation = `slideIn 0.25s ease, fadeOut 0.3s ease ${Math.max(0, ms - 300) / 1000}s forwards`;
      setTimeout(() => t.remove(), ms);
    } else t.style.animation = 'slideIn 0.25s ease';
    return;
  }
  setTimeout(() => t.remove(), 3000);
}

/** 看得到、能填的欄位（不算勾選、選檔、拉桿、按鈕這種不用打字的，也不算唯讀的） */
const NO_TYPING = ['hidden', 'checkbox', 'radio', 'color', 'file', 'range', 'button', 'submit', 'reset', 'image'];
const isField = (el) => !el.disabled && !el.readOnly && !NO_TYPING.includes(el.type) && el.getClientRects().length;

/**
 * 手機上主要按鈕放哪：要打字的放右上角（鍵盤會擋住下面）；沒有要打字的（確認視窗）放下面跟「取消」一起（css 的 .modal-confirm）。
 * 看畫面上現在看得到的欄位：開的時候、改了欄位（showIf 冒出／收起欄位）、展開收合（<details>）之後各算一次
 */
function placeSave(box) {
  box.classList.toggle('modal-confirm', ![...box.querySelectorAll('input, textarea')].some(isField));
}

/**
 * 開視窗時焦點放哪：有滑鼠的電腦放在第一個欄位（可以直接打字）；手機放在視窗本身，
 * 不要一打開就跳鍵盤，也不會框住標題列的 ✕ 或「儲存」（它們是第一個能按的東西）。
 * 要指定某一欄（例如新增時先填金額）就在開完視窗後自己 focus 那一欄。
 */
export function focusFirstField(box) {
  const first = [...box.querySelectorAll('input, textarea, select')].find(isField);
  if (first && matchMedia('(hover: hover) and (pointer: fine)').matches) first.focus();
  else { box.tabIndex = -1; box.focus({ preventScroll: true }); }
}

/** 打開共用的 #modal：放入內容、套圖示與按鈕組、把訊息拉到視窗上面。內容最外層要是 .modal */
export function openModal(html) {
  modal.innerHTML = html;
  applyIcons(modal);
  initSegmented(modal);
  if (!modal.open) modal.showModal();
  const box = $('.modal', modal);
  const place = () => requestAnimationFrame(() => placeSave(box)); // 等呼叫的人（formModal 的 showIf）先套完
  placeSave(box);
  place();
  box.addEventListener('change', place);
  box.addEventListener('toggle', place, true); // <details> 的 toggle 不會往上冒泡：用 capture
  focusFirstField(box);
  raise(document.getElementById('toast-container'));
}
export const closeModal = () => modal.close();

/** 視窗標題列：手機上是 ✕｜標題｜儲存（saveLabel 有給才有儲存鈕） */
export const modalHeader = (title, saveLabel = '') => `<div class="modal-header"><h3>${esc(title)}</h3>
  ${saveLabel ? `<button type="submit" class="btn btn-primary btn-sm modal-header-save">${esc(saveLabel)}</button>` : ''}
  <button type="button" class="modal-close" data-action="close-modal" aria-label="關閉">×</button></div>`;

// ---------------------------------------------------------------- 少數固定選項顯示成一排按鈕

const SELECT_VALUE = Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value');

/** segmentSelect 的兩種畫法：用 select 有沒有 data-clearable 決定一次，之後各畫各的 */
const SEG_KINDS = {
  // 一排按鈕：一定有一個選著；選項多（data-segmented="6"）就把後面的收進「更多 ▾」
  buttons: {
    box: 'chart-type-toggle seg-select',
    clearable: false,
    render(sel) {
      const options = [...sel.options];
      const limit = Number(sel.dataset.segmented) || options.length;
      const folded = options.length > limit + 1 ? options.slice(limit) : [];
      const more = sel.dataset.more || '更多';
      const html = options.slice(0, options.length - folded.length).map((o) => segButton(o, 'chart-type-btn')).join('') +
        (folded.length ? `<label class="chart-type-btn seg-more"><span></span>
          <select aria-label="${esc(more)}" data-keep-select><option value="" disabled>${esc(more)}</option>${
            folded.map((o) => `<option value="${esc(o.value)}">${esc(o.textContent)}</option>`).join('')}</select></label>` : '');
      return { html, show: options.length > 1 }; // 只有一個選項就沒得選
    },
  },
  // 一顆顆膠囊（data-clearable）：全部看得到、不收合；值是 '' 的選項不畫（預設沒選），再點一次已選的就取消
  chips: {
    box: 'filter-chips seg-chips',
    clearable: true,
    render(sel) {
      const options = [...sel.options].filter((o) => o.value);
      return { html: options.map((o) => segButton(o, 'filter-chip')).join(''), show: options.length > 0 }; // 一個也要畫（可以取消）
    },
  },
};

/** 選項的 data-short：按鈕上寫短的（滑過看全名）；data-sub：下面一行小字；data-cls：按鈕多加的 class。後兩個只有按鈕用得到，收進「更多 ▾」的不畫 */
const segButton = (o, cls) => {
  const { short, sub, cls: extra } = o.dataset;
  const full = o.textContent;
  const attrs = `${short ? ` title="${esc(full)}"` : ''}${sub ? ` aria-label="${esc(`${short || full}，${sub}`)}"` : ''}`;
  const inner = `<span class="seg-label">${esc(short || full)}</span>${sub ? `<small class="seg-sub">${esc(sub)}</small>` : ''}`;
  return `<button type="button" role="radio" class="${extra ? `${cls} ${extra}` : cls}" data-v="${esc(o.value)}"${attrs}>${inner}</button>`;
};

/**
 * <select data-segmented> 顯示成一排按鈕：選項都看得到、點一下就選。select 本身留著（隱藏）當資料來源，
 * 所以表單、change 事件、程式設定 .value、form.reset() 都照常運作。重建選項後再呼叫一次。
 * 會變多的清單用 data-segmented="6"：前 6 個是按鈕，其他收進「更多 ▾」。
 * 加 data-clearable 就畫成一顆顆膠囊（見 SEG_KINDS）。
 */
export function segmentSelect(sel) {
  const kind = SEG_KINDS['clearable' in sel.dataset ? 'chips' : 'buttons'];
  let box = sel._seg;
  if (!box) {
    box = sel._seg = document.createElement('div');
    box.className = kind.box;
    box.setAttribute('role', 'radiogroup');
    if (sel.getAttribute('aria-label')) box.setAttribute('aria-label', sel.getAttribute('aria-label'));
    sel.after(box);
    sel.hidden = true;
    const pick = (v) => {
      if (v === sel.value && kind.clearable) v = ''; // 再點一次取消
      if (v === sel.value) return;
      sel.value = v;
      sel.dispatchEvent(new Event('change', { bubbles: true }));
    };
    box.addEventListener('click', (e) => { const b = e.target.closest('button'); if (b) pick(b.dataset.v); });
    box.addEventListener('change', (e) => { e.stopPropagation(); pick(e.target.value); });
    Object.defineProperty(sel, 'value', {
      configurable: true,
      get() { return SELECT_VALUE.get.call(this); },
      set(v) { SELECT_VALUE.set.call(this, v); syncSegments(this); },
    });
  }
  const { html, show } = kind.render(sel);
  box.innerHTML = html;
  box.hidden = !show;
  syncSegments(sel);
}

export function syncSegments(sel) {
  const box = sel._seg;
  if (!box) return;
  box.querySelectorAll('button').forEach((b) => {
    const on = b.dataset.v === sel.value;
    b.classList.toggle('active', on);
    b.setAttribute('aria-checked', String(on));
  });
  const moreEl = box.querySelector('.seg-more');
  if (!moreEl) return;
  const list = moreEl.querySelector('select');
  const picked = [...list.options].some((o) => o.value && o.value === sel.value);
  moreEl.classList.toggle('active', picked);
  moreEl.firstElementChild.textContent = `${picked ? sel.selectedOptions[0].textContent : sel.dataset.more || '更多'} ▾`;
  list.value = picked ? sel.value : '';
}

export function initSegmented(root = document) {
  root.querySelectorAll('select[data-segmented]').forEach(segmentSelect);
}
document.addEventListener('reset', (e) => setTimeout(() => e.target.querySelectorAll('select[data-segmented]').forEach(syncSegments)));

// ---------------------------------------------------------------- 點一下看說明（手機沒有滑鼠移上去）

const TIP_CONTROLS = 'button, a, input, select, textarea, label'; // 跟 style.css 的 [title] cursor 規則一致

/** 把 fixed 的 box 放在 r 下方置中（下面放不下就放上面），離邊緣至少 margin */
export function placeNear(box, r, gap, margin) {
  const b = box.getBoundingClientRect();
  box.style.left = `${Math.min(Math.max(margin, r.left + r.width / 2 - b.width / 2), innerWidth - b.width - margin)}px`;
  box.style.top = `${r.bottom + gap + b.height <= innerHeight - margin ? r.bottom + gap : Math.max(margin, r.top - b.height - gap)}px`;
}

export function initTapTips() {
  const bubble = document.createElement('div');
  bubble.id = 'tip-bubble';
  bubble.setAttribute('role', 'tooltip');
  bubble.setAttribute('popover', 'manual');
  bubble.hidden = true;
  document.body.appendChild(bubble);
  let anchor = null;
  const hide = () => {
    if (bubble.hidden) return;
    bubble.hidden = true;
    if (bubble.matches?.(':popover-open')) bubble.hidePopover();
    anchor = null;
  };
  document.addEventListener('click', (e) => {
    const el = e.target.closest('[title]');
    if (!el || el.closest(TIP_CONTROLS) || !el.title.trim()) {
      if (!bubble.contains(e.target)) hide();
      return;
    }
    if (anchor === el) return hide();
    anchor = el;
    bubble.textContent = el.title;
    bubble.hidden = false;
    raise(bubble);
    placeNear(bubble, el.getBoundingClientRect(), 8, 8);
  });
  addEventListener('scroll', hide, { passive: true, capture: true });
  addEventListener('resize', hide);
}

// ---------------------------------------------------------------- 表單視窗

/**
 * 存得很快、視窗已經關了的話，連點的第二下會落在剛移到手指下面的東西上（來源：finance-watcher）：開始存檔後半秒內、
 * 點在同一個位置但已經換了一個東西的那一下不算（表單還開著、手指下還是同一顆按鈕的照常算）。guardSubmit 開始存檔時打開。
 */
let lastTap = null; // 上一次手點的 { x, y, t, el, saved }：saved＝它開始了一次儲存
document.addEventListener('click', (e) => {
  if (!e.detail) return; // 鍵盤或程式觸發的
  if (lastTap?.saved && e.target !== lastTap.el && e.timeStamp - lastTap.t < 500 && Math.hypot(e.clientX - lastTap.x, e.clientY - lastTap.y) < 10) {
    e.preventDefault();
    e.stopPropagation();
    return;
  }
  lastTap = { x: e.clientX, y: e.clientY, t: e.timeStamp, el: e.target, saved: false };
}, true);

/**
 * 表單送出都經過這裡（formModal、confirmTyped 已經用了；自己寫的表單也要用，test/ui.test.mjs 會擋）：存的途中再按、
 * 按 Enter 兩次都不算，儲存鈕先停用，不會存成兩筆。save 丟錯誤時寫「還沒存：…」在表單的 .form-error（沒有就跳提示；
 * error 可以指定別的元素），表單內容都留著。
 */
export async function guardSubmit(form, save, { error = $('.form-error', form) } = {}) {
  if (form.dataset.busy) return;
  form.dataset.busy = '1';
  if (lastTap) lastTap.saved = true;
  const buttons = [...form.querySelectorAll('button[type=submit]')].filter((b) => !b.disabled);
  for (const b of buttons) b.disabled = true;
  if (error) error.textContent = '';
  try {
    await save();
  } catch (err) {
    const msg = `還沒存：${err.message}`;
    if (error) error.textContent = msg;
    else toast(msg, 'error');
  } finally {
    delete form.dataset.busy;
    for (const b of buttons) b.disabled = false;
  }
}

/**
 * 表單視窗。fields：[{ name, label, type: text|number|date|select|checkbox|textarea, options: [[value, label]], suggest: [用過的值（文字欄跳出來選）],
 *   required, step, placeholder, wide, hint, rows, maxLength, showIf, hideIf, labelIf（規則見 js/fields.js）,
 *   section: 這一欄上面的小標題（分區塊；欄位藏起來時一起藏） }]。
 *   視窗是一欄、由上往下讀：照使用者想的順序排欄位，欄位多就用 section 分區塊。
 *   select 顯示成一顆顆膠囊（data-clearable：預設沒選，再點一次取消）。subtitle：標題下的一句話。
 *   藏起來的欄位照樣保留原本的值（類型點錯又點回來，寫過的東西還在）。
 * onSave(values) 丟錯誤時顯示在視窗裡、不關閉；成功後關閉並呼叫 afterSave（通常是重畫畫面）。
 * onDelete 有給就顯示「刪除」：回傳 false 表示取消。
 */
/** 確認視窗（沒有欄位的 formModal）：body 寫清楚會發生什麼（HTML），按 label 才做 run。危險、不能輕易復原的用 confirmTyped */
export const confirmModal = ({ title, body, label, run, after = () => {} }) => formModal({ title, fields: [], extra: body, submitLabel: label, onSave: run, afterSave: after });

export function formModal({ title, subtitle = '', fields, values = {}, onSave, onDelete, afterSave = () => {}, extra = '', submitLabel = '儲存', wide = false }) {
  const field = (f) => {
    const v = values[f.name] ?? '';
    const req = f.required ? 'required' : '';
    const id = `f-${f.name}`;
    if (f.type === 'checkbox') {
      return `<label class="inline-check form-group-wide"><input type="checkbox" name="${f.name}" ${v ? 'checked' : ''}> ${esc(f.label)}</label>`;
    }
    let input;
    if (f.type === 'select') {
      // 全部選項都看得到（會換行），預設沒選（'' 選項），再點一次取消
      input = `<select id="${id}" name="${f.name}" data-segmented data-clearable aria-label="${esc(f.label)}" ${req}><option value=""></option>${f.options.map(([ov, ol]) => `<option value="${esc(ov)}" ${String(ov) === String(v) ? 'selected' : ''}>${esc(ol)}</option>`).join('')}</select>`;
    } else if (f.type === 'textarea') {
      input = `<textarea id="${id}" name="${f.name}" rows="${f.rows ?? 3}" ${f.maxLength ? `maxlength="${f.maxLength}"` : ''} placeholder="${esc(f.placeholder ?? '')}">${esc(v)}</textarea>`;
    } else {
      // suggest：打字時跳出用過的值（datalist），也可以打新的
      const list = f.suggest?.length ? `<datalist id="${id}-list">${f.suggest.map((o) => `<option value="${esc(o)}"></option>`).join('')}</datalist>` : '';
      input = `<input id="${id}" type="${f.type || 'text'}" name="${f.name}" value="${esc(v)}" ${f.step ? `step="${f.step}"` : ''} ${list ? `list="${id}-list" autocomplete="off"` : ''} placeholder="${esc(f.placeholder ?? '')}" ${req}>${list}`;
    }
    return `<div class="form-group ${f.wide ? 'form-group-wide' : ''}">${f.section ? `<h4 class="form-section">${esc(f.section)}</h4>` : ''}<label for="${id}"><span class="label-text">${esc(fieldLabel(f, values))}</span>${f.required ? ' *' : ''}</label>${input}${f.hint ? `<p class="form-hint">${esc(f.hint)}</p>` : ''}</div>`;
  };
  openModal(`<div class="modal ${wide ? 'modal-wide' : ''}"><form novalidate>
    ${modalHeader(title, submitLabel)}
    ${subtitle ? `<p class="form-hint modal-subtitle">${esc(subtitle)}</p>` : ''}
    <div class="form-grid">${fields.map(field).join('')}</div>
    ${extra}
    <p class="form-error"></p>
    <div class="form-actions">
      ${onDelete ? '<button type="button" class="btn btn-danger" data-role="delete">刪除</button>' : ''}
      <span class="spacer"></span>
      <button type="button" class="btn btn-outline" data-action="close-modal">取消</button>
      <button type="submit" class="btn btn-primary modal-footer-save">${esc(submitLabel)}</button>
    </div></form></div>`);
  const form = $('form', modal);
  const read = () => {
    const out = {};
    for (const f of fields) {
      const el = form.elements[f.name];
      if (f.type === 'checkbox') out[f.name] = el.checked ? 1 : 0;
      else if (f.type === 'number') out[f.name] = el.value === '' ? null : Number(el.value);
      else out[f.name] = el.value.trim();
    }
    return out;
  };
  // 跟著別的欄位變的：要不要出現（showIf／hideIf）、標題（labelIf）
  const dynamic = fields.filter((f) => f.showIf || f.hideIf || f.labelIf)
    .map((f) => ({ f, group: form.elements[f.name].closest('.form-group, .inline-check') }));
  const applyShowIf = () => {
    const v = read();
    for (const { f, group } of dynamic) {
      group.hidden = !fieldVisible(f, v);
      if (f.labelIf) $('.label-text', group).textContent = fieldLabel(f, v);
    }
  };
  applyShowIf();
  form.addEventListener('change', applyShowIf);
  const showError = (msg) => { $('.form-error', form).textContent = msg; };
  form.onsubmit = async (e) => {
    e.preventDefault();
    const v = read();
    const missing = fields.find((f) => f.required && (v[f.name] === '' || v[f.name] == null));
    if (missing) return showError(`請填「${missing.label}」`);
    await guardSubmit(form, async () => { await onSave(v, form); closeModal(); afterSave(); }); // 可以是 async：存好才關，丟錯誤就留著顯示
  };
  if (onDelete) {
    $('[data-role=delete]', form).onclick = () => {
      try {
        if (onDelete() === false) return;
        closeModal();
        afterSave();
      } catch (err) {
        showError(err.message);
      }
    };
  }
  return form;
}

/**
 * 危險動作的確認：說清楚會刪什麼、能不能救回，要打字（例如「刪除」）才按得下去。
 * onConfirm 可以是 async；丟錯誤時顯示在視窗裡（資料沒有被刪）。見 docs/danger-zone.md。
 */
export function confirmTyped({ title, body, restore = '', word = '刪除', confirmLabel = '確定刪除', onConfirm }) {
  openModal(`<div class="modal"><form novalidate>
    ${modalHeader(title)}
    <p>${body}</p>
    ${restore ? `<p class="form-hint">${restore}</p>` : ''}
    <div class="form-group confirm-word"><label for="confirm-word">請輸入「${esc(word)}」確認</label><input id="confirm-word" name="word" autocomplete="off" spellcheck="false"></div>
    <p class="form-error"></p>
    <div class="form-actions"><span class="spacer"></span>
      <button type="button" class="btn btn-outline" data-action="close-modal">取消</button>
      <button type="submit" class="btn btn-danger-solid" disabled>${esc(confirmLabel)}</button>
    </div></form></div>`);
  const form = $('form', modal);
  const ok = $('button[type=submit]', form);
  form.elements.word.oninput = () => { ok.disabled = form.elements.word.value.trim() !== word; };
  form.onsubmit = async (e) => {
    e.preventDefault();
    if (ok.disabled) return; // 打的字還不對（按 Enter 也會送出）
    await guardSubmit(form, async () => { await onConfirm(); closeModal(); });
  };
  form.elements.word.focus();
}

// ---------------------------------------------------------------- 列印、下載

/**
 * 列印／另存 PDF：單據 HTML 放進 #print-root，叫出瀏覽器列印。列印時只顯示 #print-root（css 的 @media print）。
 * 用瀏覽器列印而不是 JS 產 PDF：中文字型不用另外嵌入、檔案小、排版就是 CSS。title 是存 PDF 時的預設檔名。
 */
export function printDoc(html, title) {
  const root = $('#print-root');
  root.innerHTML = html;
  const oldTitle = document.title;
  document.title = title;
  const done = () => { root.innerHTML = ''; document.title = oldTitle; window.removeEventListener('afterprint', done); };
  window.addEventListener('afterprint', done);
  window.print();
}

export function downloadFile(filename, content, type = 'application/json') {
  const a = document.createElement('a');
  a.href = URL.createObjectURL(new Blob([content], { type }));
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
}

/** 複製到剪貼簿，成功顯示 done */
export const copyText = (text, done) => navigator.clipboard.writeText(text).then(() => toast(done), () => toast('無法複製，請手動選取', 'error'));
