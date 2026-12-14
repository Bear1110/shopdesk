// 字體大小：每台裝置自己記（localStorage，不同步：手機和電腦需要的不一樣）。沒有「小」：標準就是最小的。
// 用法：app.js 一開始 import（載入就套用），設定頁放 fontSizeCard()。改 <html data-font>，css 依它換根字級（全站用 rem）。

import { APP_ID } from './config.js';
import { esc, icon } from './ui.js';

export const FONT_SIZES = [['m', '標準'], ['l', '大'], ['xl', '特大']];
const KEY = `${APP_ID}.fontSize`;

function saved() {
  let v = '';
  try { v = localStorage.getItem(KEY) ?? ''; } catch { /* 無痕模式之類 */ }
  return FONT_SIZES.some(([k]) => k === v) ? v : 'm';
}

function apply(size) {
  if (size === 'm') delete document.documentElement.dataset.font;
  else document.documentElement.dataset.font = size;
}

export function setFontSize(size) {
  apply(size);
  try { localStorage.setItem(KEY, size); } catch { /* 這次有效就好 */ }
}

/** 設定頁的「字體大小」卡 */
export const fontSizeCard = () => `<section class="card">
    <div class="card-header"><h3>${icon('type')}字體大小<small class="card-meta">只改這台裝置</small></h3>
      <div class="header-actions"><select id="font-size" data-segmented aria-label="字體大小">${FONT_SIZES.map(([k, label]) => `<option value="${k}" ${saved() === k ? 'selected' : ''}>${esc(label)}</option>`).join('')}</select></div>
    </div>
    <p class="form-hint card-hint">字太小看不清楚就調大，馬上生效。手機和電腦各自記。</p>
  </section>`;

apply(saved());
document.addEventListener('change', (e) => { if (e.target.id === 'font-size') setFontSize(e.target.value); });
