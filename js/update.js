// 網站有新版時換過去，不用手動改版本號。打開用的是裝置上存好的版本（sw.js），新版在背景裝好後：
// 還沒碰過畫面、也沒在填東西就直接重新整理；已經在用就顯示提醒條。版本是建置時寫進去的（data-build、sw.js 的 BUILD）。
// 只有發布的網站有（tools/build.mjs）；本機直接開原始檔不註冊、不自動換。
// 來源：finance-watcher；isBusy 跟 reze-helper/template/js/update.js 相同，改了要一起同步。

// 打字的欄位才算（勾選、日期／月份這類選擇器重選一次就好，日曆的月份切換也是這種）
const TEXT_FIELDS = 'textarea, input:not([type=hidden], [type=checkbox], [type=radio], [type=search], [type=button], [type=submit], [type=reset], [type=date], [type=month], [type=week], [type=time], [type=datetime-local], [type=range], [type=color], [type=file])';

/**
 * 使用者是不是正在填東西：開著視窗、游標在欄位裡、或頁面上有打了字的欄位（值跟畫面畫出來時不一樣）。
 * 這時重新整理會弄丟內容。判斷錯了只會變成顯示提醒條，不會丟資料。
 */
export function isBusy() {
  if (document.querySelector('dialog[open]')) return true;
  if (document.activeElement?.matches('input, textarea, select, [contenteditable="true"]')) return true;
  return [...document.querySelectorAll(TEXT_FIELDS)].some((i) => i.value !== i.defaultValue);
}

let ui = { ask: () => {}, save: () => {}, idle: () => true };
let updating = false; // 使用者按了「重新整理」，updateNow 會自己重新整理

/**
 * 開始留意新版。ask：顯示「網站有新版本 → 重新整理」。save：重新整理前先把還沒寫進 localStorage 的修改存好（db.saveNow）。
 * idle：沒在同步。同步途中不重新整理：貼上的清單、揀貨紀錄這些是「先寫上試算表、回來才清」，寫到一半重新整理會再寫一次。
 */
export function watchForUpdate({ ask, save, idle = () => true }) {
  ui = { ask, save, idle };
  const { build } = document.documentElement.dataset;
  if (build && 'serviceWorker' in navigator) watchWorker(build).catch((e) => console.warn('sw register failed', e));
}

/** 等同步跑完（最多 30 秒） */
async function afterSync() {
  for (const end = Date.now() + 30_000; !ui.idle() && Date.now() < end;) await new Promise((resolve) => setTimeout(resolve, 300));
}

async function reloadPage() {
  await afterSync();
  ui.save();
  location.reload();
}

/** 使用者按了「重新整理」：先看有沒有新版，有就換上（最多等 10 秒，離線時馬上放棄），再重新整理。 */
export async function updateNow() {
  updating = true;
  const wasBusy = isBusy();
  const sw = navigator.serviceWorker;
  const reg = await sw?.getRegistration();
  if (reg) await Promise.race([takeNew(sw, reg).catch(() => {}), new Promise((resolve) => setTimeout(resolve, 10_000))]);
  if (!wasBusy && isBusy()) { updating = false; return ui.ask(); } // 等的時候又開始填東西
  return reloadPage();
}

/** 某個 service worker 是哪一版；舊格式的不會回答，當作不知道（null）。 */
function buildOf(worker) {
  return new Promise((resolve) => {
    const { port1, port2 } = new MessageChannel();
    port1.onmessage = (e) => resolve(e.data);
    setTimeout(resolve, 3000, null);
    worker.postMessage('build', [port2]);
  });
}

async function watchWorker(build) {
  const sw = navigator.serviceWorker;
  let touched = false; // 這次打開或回到前景之後碰過畫面
  let replaced = false; // 新版已經換上（這個或別的分頁換的），這一頁還是舊的
  for (const type of ['pointerdown', 'keydown', 'wheel']) addEventListener(type, () => { touched = true; }, { capture: true, passive: true });

  const inUse = () => touched || isBusy();
  const reload = () => (inUse() ? ui.ask() : reloadPage());

  // 換上之後才重新整理，拿到的才是新版
  sw.addEventListener('controllerchange', async () => {
    if (updating) return;
    const now = await buildOf(sw.controller);
    if (!now || now === build) return;
    replaced = true;
    reload();
  });

  // 第一次打開時，讓下載整套檔案排在畫面後面
  if (document.readyState !== 'complete') await new Promise((resolve) => addEventListener('load', resolve, { once: true }));
  const reg = await sw.register('sw.js');
  const offer = async () => {
    const { waiting } = reg;
    if (!waiting) return;
    const next = await buildOf(waiting);
    // 頁面本身已經是這一版（剛從網路拿的）：換上不會動到畫面
    if (next === build) waiting.postMessage('activate');
    else if (inUse()) ui.ask();
    else { await afterSync(); waiting.postMessage('activate'); } // 換上就會重新整理（controllerchange）
  };
  reg.addEventListener('updatefound', () => {
    const worker = reg.installing;
    worker.addEventListener('statechange', () => { if (worker.state === 'installed') offer(); });
  });
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState !== 'visible') return;
    touched = false;
    if (replaced) return reload();
    offer();
    reg.update().catch(() => {}); // 離線
  });
  offer();
}

async function takeNew(sw, reg) {
  if (!reg.waiting) await reg.update();
  const { installing } = reg;
  if (installing?.state === 'installing') {
    await new Promise((resolve) => installing.addEventListener('statechange', resolve, { once: true })); // installed, or redundant when it failed
  }
  if (!reg.waiting) return;
  const changed = new Promise((resolve) => sw.addEventListener('controllerchange', resolve, { once: true }));
  reg.waiting.postMessage('activate');
  await changed;
}
