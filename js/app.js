// 賣場小星星：AI agent 撈蝦皮的待出貨、接在試算表「訂單紀錄」最下面，這裡讀出來整理成揀貨單、訂單、商品儲位。
// 這個檔案只有骨架：路由、事件分派、開機。各頁在 js/*-page.js，共用的畫面狀態在 js/view.js，資料在 js/model.js，
// 規則在純函式的檔案裡（有測試，見 docs/modules.md）。UI 規則見 docs/ui-guidelines.md。

import * as db from './db.js';
import * as sync from './cloud/sync.js';
import { APP_NAME } from './config.js';
import { $, modal, toast, closeModal, applyIcons, initSegmented, initTapTips, initListTables, thumb, copyText } from './ui.js';
import { watchForUpdate } from './update.js';
import { onInstallChange } from './install.js';
import { page, state, current, setRender, runPendingScroll, zoomPhoto, drawShopCtx, drawDataSync } from './view.js';
import * as pickPage from './pick-page.js';
import * as ordersPage from './orders-page.js';
import * as packPage from './pack-page.js';
import * as productsPage from './products-page.js';
import * as repriceUi from './reprice-ui.js';
import { initTabbar } from './tabbar.js';
import * as statsPage from './stats-page.js';
import { model } from './model.js';
import * as settingsPage from './settings-page.js';
import * as syncUi from './sync-ui.js';
import { initArchiveSync } from './archive-sync.js';

// ---------------------------------------------------------------- 名稱

// 名稱在 js/config.js 的 APP_NAME，改那裡就好（主題色在 css/site.css 的 --accent）
function applyName() {
  document.title = APP_NAME;
  $('#brand-name').textContent = APP_NAME;
  document.querySelector('meta[name="apple-mobile-web-app-title"]')?.setAttribute('content', APP_NAME);
}

// ---------------------------------------------------------------- 同步狀態有變

function onSyncStatus() {
  if (sync.state.notice) { // 同步要告訴使用者的事：留著直到按掉
    toast(sync.state.notice, 'info', { id: 'sync-notice', action: { label: '知道了', run() {} }, timeout: 15000 });
    sync.state.notice = null;
  }
  const fixed = sync.takeIssues(); // 試算表上有缺 id、重複的列，同步時修好了
  if (fixed.length) toast(`試算表裡有 ${fixed.length} 個地方修正過：${fixed.slice(0, 3).join('；')}${fixed.length > 3 ? '…' : ''}`, 'info', { timeout: 15000 });
  syncUi.renderSyncPill();
  syncUi.drawBanner();
  drawDataSync();
  syncUi.updateAutoReconnect();
  settingsPage.refreshSettingsIfIdle();
}


// ---------------------------------------------------------------- 路由與事件

const PAGES = {
  pick: pickPage.renderPick, // 出貨區：揀貨
  pack: packPage.renderPack, // 出貨區：包貨（#pack=<揀貨單的 key>：只看有那個商品的訂單）
  orders: ordersPage.renderOrders,
  stats: statsPage.renderStats,
  settings: settingsPage.renderSettings,
  products: () => productsPage.renderProducts(page),
  product: (id) => productsPage.renderProduct(page, Number(id)),
  reprice: () => repriceUi.renderReprice(page), // 調價申請
};
const TAB_OF = { product: 'products', reprice: 'products', pack: 'pick' }; // 子頁面亮哪個分頁（包貨跟揀貨同一個「出貨」）

// 換頁時每一頁記住捲到哪：從商品詳細按「‹ 商品」回到列表，回到剛剛看的位置；進新的一頁從最上面開始。
// 只在換頁（hashchange）時動，同步重畫不動捲動位置
const scrolls = new Map();
let shownHash = location.hash;
function navigate() {
  scrolls.set(shownHash, scrollY);
  shownHash = location.hash;
  render();
  syncUi.drawBanner(); // 「指令更新了」在設定頁不放
  scrollTo({ top: scrolls.get(shownHash) ?? 0, behavior: 'instant' }); // 不要平滑捲動：捲的過程會被當成往下滑，分頁列又縮起來（js/tabbar.js）
  runPendingScroll(); // 要捲到某個東西的（view.scrollAfterRender）：捲回記住的位置之後才捲，不會被蓋掉
}

function render() {
  const [t, arg] = location.hash.slice(1).split('=');
  state.tab = PAGES[t] ? t : 'pick';
  for (const a of document.querySelectorAll('.tab-btn')) a.classList.toggle('active', a.dataset.tab === (TAB_OF[state.tab] ?? state.tab));
  PAGES[state.tab](arg);
  applyIcons(page);
  initSegmented(page);
  drawShopCtx();
}

const ACTIONS = {
  ...pickPage.ACTIONS,
  ...ordersPage.ACTIONS,
  ...packPage.ACTIONS,
  ...productsPage.ACTIONS,
  ...repriceUi.ACTIONS,
  ...settingsPage.ACTIONS,
  ...statsPage.ACTIONS,
  ...syncUi.ACTIONS,
  copy: (el) => copyText(el.dataset.text, `已複製 ${el.dataset.text}`),
  'close-modal': () => closeModal(),
  'goto-product': (el) => { closeModal(); location.hash = `#product=${el.dataset.id}`; }, // 名稱旁的 ›（view.nameWithMark）、放大照片裡的「看商品詳細」
  'zoom-photo': (el) => zoomPhoto(el),
};

// 不是按鈕元素、但能按的（role="button"，例如揀貨列裡的照片）：Enter／空白鍵也能按
document.addEventListener('keydown', (e) => {
  const el = e.target;
  if ((e.key === 'Enter' || e.key === ' ') && el.getAttribute?.('role') === 'button' && el.dataset.action) { e.preventDefault(); e.stopPropagation(); el.click(); }
});

document.addEventListener('click', (e) => {
  const el = e.target.closest('[data-action]');
  if (!el || !ACTIONS[el.dataset.action]) return;
  // 可點的列裡面的連結、按鈕：讓它自己處理，不觸發整列
  const inner = e.target.closest('a, button, input, select, textarea, label');
  if (inner && inner !== el && el.contains(inner)) return;
  if (el.closest('a') && el.dataset.action !== 'imp-open-ai') e.preventDefault(); // 連結本身、或包在連結裡（例如商品列上的「沒填價格」）：不要跟著換頁。AI 網站連結照常開新分頁
  ACTIONS[el.dataset.action](el);
});
// 商品圖片打不開（網址錯了、蝦皮下架）：換成空白框，不要顯示破圖。error 不會冒泡，要在捕捉階段聽
document.addEventListener('error', (e) => {
  if (e.target.matches?.('img.thumb')) e.target.outerHTML = thumb('', '圖片網址打不開', [...e.target.classList].filter((c) => c !== 'thumb').join(' '));
}, true);
// 點視窗外面（暗色區域）關閉
document.addEventListener('click', (e) => { if (e.target.matches('dialog.modal-overlay[open]')) e.target.close(); });
window.addEventListener('hashchange', navigate);
window.appRefresh = () => { if (!modal.open) render(); }; // 同步讀到新清單、別台裝置的勾選後重畫

setRender(() => { render(); runPendingScroll(); });
productsPage.setup({ render, model: current, allShops: () => model() });
applyName();
applyIcons();
initTapTips();
initTabbar(); // 在上面的 hashchange 之後：換頁時先捲好再展開分頁列
initListTables(); // 手機上 .m-list 表格每列變一塊
db.load();
render();
window.shopdeskStarted = true; // js/boot.js
sync.onStatus(onSyncStatus);
initArchiveSync(); // 讀「訂單紀錄」、寫包貨紀錄（js/archive-sync.js）
sync.initSync();
db.onSaveError((e) => e && toast('這台裝置的儲存空間滿了：剛剛的修改還沒存好。請先登入同步，或到「設定」匯出備份後清掉舊資料。', 'error', { timeout: 30000 }));
// 重新整理前先等同步跑完（最多 30 秒）：貼上的清單、揀貨紀錄是「先寫上試算表、回來才清」，寫到一半重新整理會再寫一次
const syncIdle = async () => {
  for (const end = Date.now() + 30_000; sync.state.status === 'syncing' && Date.now() < end;) await new Promise((r) => setTimeout(r, 300));
};
watchForUpdate({ ask: syncUi.markUpdateReady, save: async () => { await syncIdle(); db.saveNow(); } });
onInstallChange(settingsPage.refreshSettingsIfIdle);
db.onChange(() => { syncUi.drawBanner(); syncUi.renderSyncPill(); });

