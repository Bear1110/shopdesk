// 安裝成 App（PWA）：設定頁的「下載 App」卡。照 update.js 的模式，app.js 只要放卡片、接按鈕、收變化通知，整個檔案各專案直接沿用。
// Chrome／Edge／Android 會給 beforeinstallprompt，可以直接按；iPhone 不給，只能教使用者「加入主畫面」。

import { icon, toast } from './ui.js';

let installPrompt = null;
let onChange = () => {};
// 這兩個在同一次開啟中不會變，算一次就好
const standalone = matchMedia('(display-mode: standalone)').matches || navigator.standalone === true;
const ios = /iphone|ipad|ipod/i.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);

window.addEventListener('beforeinstallprompt', (e) => {
  e.preventDefault();
  installPrompt = e;
  onChange();
});
window.addEventListener('appinstalled', () => {
  installPrompt = null;
  toast('已安裝，可以從主畫面或應用程式打開');
  onChange();
});

/** 能不能直接安裝的狀態變了（出現安裝按鈕、裝好了）就呼叫 cb，通常是重畫設定頁 */
export function onInstallChange(cb) {
  onChange = cb;
}

const IOS_STEP = 'iPhone／iPad：用 <b>Safari</b> 打開 → 下面的「分享」（方框加向上箭頭）→「<b>加入主畫面</b>」';

export function installCard() {
  const [title, body, action] = standalone ? ['已經是 App 了', '<p class="form-hint">你現在就是從主畫面／應用程式打開的。</p>', '']
    : installPrompt ? ['安裝到這台裝置', '<p class="form-hint">主畫面（或桌面）會多一個圖示，打開是全螢幕，不會有網址列。</p>',
      `<button type="button" class="btn btn-primary btn-sm" data-action="install">${icon('download')}下載 App</button>`]
      : ['安裝到這台裝置', `<ol class="steps">${(ios ? [IOS_STEP] : [
        '電腦（Chrome、Edge）：網址列右邊的「安裝」圖示，或選單 →「投放、儲存與分享 → 安裝」',
        'Android（Chrome）：右上角選單 →「加到主畫面」或「安裝應用程式」',
        IOS_STEP,
      ]).map((s) => `<li>${s}</li>`).join('')}</ol>`, ''];
  return `<section class="card">
    <div class="card-header"><h3>${icon('download')}下載 App</h3></div>
    <p class="form-hint card-hint">裝起來就像一般 App，資料跟網頁版是同一份；網站更新時 App 也會跟著更新。</p>
    <div class="settings-row"><div><b>${title}</b>${body}</div>${action}</div>
  </section>`;
}

/** 「下載 App」按鈕。同一個事件只能 prompt 一次，瀏覽器之後會再給新的 beforeinstallprompt */
export function install() {
  if (!installPrompt) return;
  const p = installPrompt;
  installPrompt = null;
  p.prompt();
  p.userChoice.then(({ outcome }) => {
    if (outcome === 'dismissed') toast('取消了。之後想裝可以照下面的步驟，或晚點再回來按', 'info');
  }).catch(() => {}).finally(() => onChange());
}
