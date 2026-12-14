// 字體大小：每台裝置自己記（ui.js 的 local，不同步：手機和電腦需要的不一樣）。沒有「小」：標準就是最小的。
// 用法：app.js 一開始 import（載入就套用），設定頁放 fontSizeCard()。改 <html data-font>，css 依它換根字級（全站用 rem）。
// 自己在 document 上聽 #font-size 的 change：整個功能在這一個檔案裡，搬到別的專案不用另外接線。

import { esc, icon, local } from './ui.js';

const FONT_SIZES = [['m', '標準'], ['l', '大'], ['xl', '特大']];
const saved = () => { const v = local.get('fontSize', 'm'); return FONT_SIZES.some(([k]) => k === v) ? v : 'm'; };

function apply(size) {
  if (size === 'm') delete document.documentElement.dataset.font;
  else document.documentElement.dataset.font = size;
}

/** 設定頁的「字體大小」卡 */
export function fontSizeCard() {
  const cur = saved();
  return `<section class="card">
    <div class="card-header"><h3>${icon('type')}字體大小<small class="card-meta">只改這台裝置</small></h3>
      <div class="header-actions"><select id="font-size" data-segmented aria-label="字體大小">${FONT_SIZES.map(([k, label]) => `<option value="${k}" ${cur === k ? 'selected' : ''}>${esc(label)}</option>`).join('')}</select></div>
    </div>
    <p class="form-hint card-hint">字太小看不清楚就調大，馬上生效。手機和電腦各自記。</p>
  </section>`;
}

apply(saved());
document.addEventListener('change', (e) => {
  if (e.target.id !== 'font-size') return;
  apply(e.target.value);
  local.set('fontSize', e.target.value);
});
