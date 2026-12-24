// 同步相關的畫面：右上角的同步狀態、登入（過期後點一下就重新連線）、選試算表、頁面最上面的提醒條。

import * as db from './db.js';
import * as sync from './cloud/sync.js';
import { $, modal, esc, toast, openModal, closeModal, modalHeader } from './ui.js';
import { render } from './view.js';
import { promptOutdated } from './history.js';

let updateReady = false; // 網站有新版本
export function markUpdateReady() { updateReady = true; drawBanner(); }


export const STATUS_TEXT = { local: '本機', idle: '本機', 'signed-out': '未登入', expired: '需要重新連線', syncing: '同步中…', synced: '已同步', pending: '待同步', error: '同步失敗', choose: '選擇資料表' };
const SYNC_ICON = { synced: 'cloud-check', pending: 'cloud-up', syncing: 'cloud-sync' }; // 其他：cloud-off

export function renderSyncPill() {
  const { status } = sync.state;
  const pill = $('#sync-pill');
  const n = ['syncing', 'local', 'idle'].includes(status) ? 0 : db.pendingCount();
  const text = STATUS_TEXT[status] ?? '本機';
  pill.dataset.status = status;
  $('#sync-icon').setAttribute('href', `#i-${SYNC_ICON[status] || 'cloud-off'}`);
  $('#sync-count').textContent = n || '';
  $('#sync-pill-text').textContent = text + (n ? ` · ${n}` : '');
  pill.title = [
    `雲端同步：${text}`,
    n ? `${n} 筆修改還沒上傳` : '',
    status === 'error' && sync.state.error ? sync.state.error : '',
    ['expired', 'signed-out'].includes(status) ? '按一下登入 Google' : status === 'choose' ? '按一下選要同步的資料表' : '按一下看同步設定',
  ].filter(Boolean).join('\n');
}

/** 登入過期／未登入：直接登入（彈窗要在點擊裡同步打開）；要選表：選表；其他狀態：到設定頁 */
function onSyncPillClick() {
  if (['expired', 'signed-out'].includes(sync.state.status) && sync.auth.isAuthReady()) return signIn();
  if (sync.state.status === 'choose') return chooseSheet();
  location.hash = '#settings';
}

export function signIn() {
  sync.signIn().then((email) => { toast(`已登入 ${email}`); render(); if (sync.state.status === 'choose') chooseSheet(); })
    .catch((e) => { if (!/popup_closed/.test(e.message)) toast(`登入失敗：${e.message}`, 'error'); });
}

// ---- 過期後點一下就重新連線（來源：color-picker）
// 權杖過期時，使用者下一次點畫面任何地方就順便重新連線（等同替他按「重新登入」）。
// 不能用程式呼叫 button.click()：沒有真的使用者手勢，Google 彈窗會被瀏覽器擋掉。
// 每次過期只自動試一次；被關掉或失敗就留給右上角的雲朵手動按，避免每點一下都跳彈窗。
let autoReconnectArmed = false;
let autoReconnectTried = false;

const needsReconnect = () => sync.state.status === 'expired' && sync.auth.isAuthReady();

function onAutoReconnectClick(e) {
  setAutoReconnect(false);
  if (!needsReconnect() || !navigator.onLine) return;
  // 這些按鈕自己會開登入彈窗：一次點擊只能開一個彈窗，這裡先開的話按鈕自己的會被擋
  if (e.target.closest?.('#sync-pill, [data-action="sign-in"]')) return;
  autoReconnectTried = true;
  sync.signIn().then(() => { render(); if (sync.state.status === 'choose') chooseSheet(); }).catch(() => {}); // 安靜地試；原本的點擊照常進行
}

function setAutoReconnect(on) {
  if (on === autoReconnectArmed) return;
  autoReconnectArmed = on;
  if (on) document.addEventListener('click', onAutoReconnectClick, true);
  else document.removeEventListener('click', onAutoReconnectClick, true);
}

export function updateAutoReconnect() {
  if (sync.auth.hasValidToken()) autoReconnectTried = false; // 連上了：下次過期可以再自動試一次
  setAutoReconnect(needsReconnect() && !autoReconnectTried);
}

// ---- 選試算表（config.js SHEET_MODE 'pick'，來源：color-picker）

const CHOOSE_TEXT = {
  none: '還沒選要同步到哪一份試算表，修改目前只存在這台電腦。',
  many: '你的 Google 帳號裡有好幾份資料表，請選這台電腦要用哪一份。',
  lost: '打不開之前用的資料表（可能被刪掉或取消分享了），請重新選一份。',
};

const sheetOwner = (f) => (f.mine ? '我的' : `${f.owner} 分享的`);
/** 「名稱（某人分享的）」；自己的只有名稱 */
export const sheetLabel = (s) => `${s?.name ?? ''}${s && s.mine === false ? `（${sheetOwner(s)}）` : ''}`;
const sheetSub = (f) => [sheetOwner(f), f.modifiedTime ? `${db.today(new Date(f.modifiedTime))} 更新` : ''].filter(Boolean).join(' · ');

/**
 * 選要同步的資料表：這個網站建立過的、用檔案選擇器選別份、或建立新的。
 * 主動換表時，這台電腦的資料換成新表的內容；第一次選（或打不開舊表時建立新的）則把這台的資料併進去。
 */
export async function chooseSheet() {
  const switching = sync.state.status !== 'choose';
  const lost = sync.state.chooseReason === 'lost';
  let list;
  try {
    // 換表前先把修改送回原本的表
    [list] = await Promise.all([sync.listSheets(), switching && db.pendingCount() ? sync.syncNow() : null]);
  } catch (e) {
    toast(`讀不到資料表清單：${e.message}`, 'error');
    return;
  }
  const cur = sync.currentSheet();
  list = list.filter((f) => f.id !== cur?.id);
  const pending = db.pendingCount();
  const keepsLocal = !switching && !lost; // 選現有的表時，這台的修改要不要併進去
  const notes = [
    keepsLocal ? '' : `選現有的表：這台電腦上的資料會換成那份表的內容${pending ? `，還有 ${pending} 筆修改沒上傳，會不見` : ''}。`,
    lost ? '建立新的資料表：把這台電腦上的資料整份放進去（要保留這台的資料選這個）。' : '',
  ].filter(Boolean);
  openModal(`<div class="modal"><form novalidate>
    ${modalHeader(switching ? '換一份資料表' : '選擇資料表')}
    ${switching ? '' : `<p>${esc(CHOOSE_TEXT[sync.state.chooseReason] ?? CHOOSE_TEXT.none)}</p>`}
    ${notes.map((n) => `<p class="form-hint">${esc(n)}</p>`).join('')}
    <div class="sheet-list">${list.map((f) => `<button type="button" class="sheet-choice" data-sheet="${esc(f.id)}"><b>${esc(f.name)}</b><span class="text-muted">${esc(sheetSub(f))}</span></button>`).join('')
      || `<p class="form-hint">你的帳號裡沒有${cur ? '其他' : ''}這個網站的資料表。${sync.pickerAvailable() ? '同事分享給你的，用「開啟別人分享給我的表…」選一次，之後就會列在這裡；或' : ''}建立新的。</p>`}</div>
    <p class="form-error"></p>
    <div class="form-actions">
      ${sync.pickerAvailable() ? '<button type="button" class="btn btn-outline" data-sheet="__pick">開啟別人分享給我的表…</button>' : ''}
      <span class="spacer"></span>
      <button type="button" class="btn btn-outline" data-action="close-modal">取消</button>
      <button type="button" class="btn btn-primary" data-sheet="__new">建立新的資料表</button>
    </div></form></div>`);
  const form = $('form', modal);
  form.onsubmit = (e) => e.preventDefault();
  form.onclick = async (e) => {
    const b = e.target.closest('[data-sheet]');
    if (!b) return;
    const choice = b.dataset.sheet;
    const busy = (on) => { for (const x of form.querySelectorAll('button')) x.disabled = on; };
    busy(true);
    try {
      if (choice === '__new') {
        await sync.createSheet({ clearLocal: switching });
      } else {
        const id = choice === '__pick' ? await sync.pickSheet() : choice; // 選擇器開著時這個視窗會先收起來（js/cloud/picker.js）
        if (!id) { busy(false); return; }
        await sync.useSheet(id, { clearLocal: !keepsLocal }, list.find((f) => f.id === id));
      }
      closeModal();
      toast(`改用資料表：${sheetLabel(sync.currentSheet())}`);
      render();
    } catch (err) {
      $('.form-error', form).textContent = err.message;
      busy(false);
    }
  };
}

// ---------------------------------------------------------------- 提醒條

/**
 * 頁面最上面的提醒條，一次只放一則：有新版本 > Google 登入過期 > 還沒登入 Google（有資料卻只存在這台電腦）> 給 AI agent 的指令更新了。
 * 指令更新了：設定一次就好的事，放這裡不佔揀貨／訂單頁的版面；到設定頁按「複製指令」就消失（history.promptOutdated）。
 * 排最後，被前面的蓋住也沒關係：設定頁「複製指令」那列一定會寫；人在設定頁時這條就不放，免得同一件事講兩次（換頁時 app.navigate 重畫）。
 * 「用 Google 登入」要在點擊事件裡同步開彈窗，所以按鈕走 data-action="sign-in"。
 */
export function drawBanner() {
  const el = $('#banner');
  const st = sync.state.status;
  let html = '';
  if (updateReady) html = '<span>網站有新版本。</span><button type="button" class="btn btn-sm btn-primary" data-action="reload">重新整理</button>';
  else if (st === 'choose') html = `<span>${esc(CHOOSE_TEXT[sync.state.chooseReason] ?? CHOOSE_TEXT.none)}</span><button type="button" class="btn btn-sm btn-primary" data-action="choose-sheet">選擇資料表</button>`;
  else if (st === 'expired') html = '<span>Google 登入過期了，最近的修改還沒同步到試算表。</span><button type="button" class="btn btn-sm btn-primary" data-action="sign-in">重新登入</button>';
  else if (st === 'signed-out' && db.dataCount()) html = '<span>資料目前只存在這台電腦的瀏覽器，清除瀏覽器資料就會不見。</span><button type="button" class="btn btn-sm btn-primary" data-action="sign-in">用 Google 登入同步</button>';
  else if (promptOutdated() && !location.hash.startsWith('#settings')) html = '<span>給 AI agent 的指令更新了，它的排程還在用舊的：到設定頁「複製指令」，貼給它換掉。</span><a class="btn btn-sm btn-primary" href="#settings">到設定</a>';
  if (el.innerHTML === html) return;
  el.innerHTML = html;
  el.hidden = !html;
}


export const ACTIONS = {
  'sync-pill': () => onSyncPillClick(),
  reload: () => { db.saveNow(); location.reload(); },
  'sign-in': () => signIn(), // 必須在點擊事件中同步呼叫（會開 Google 彈窗）
  'choose-sheet': () => chooseSheet(),
  'sync-now': (el) => {
    if (!sync.auth.hasValidToken() && sync.auth.isAuthReady()) return signIn(); // 過期了：直接重新登入（同步打開彈窗）
    if (sync.state.status === 'syncing' || el.disabled) return; // 讀取中：不要再按一次
    // 讀取中按鈕轉圈、不能按；讀完照結果提示。失敗時畫面留著上次讀到的資料（資料狀態那行寫「畫面是 X 讀到的」）
    el.disabled = true; el.classList.add('is-busy');
    sync.syncNow().finally(() => { el.disabled = false; el.classList.remove('is-busy'); }).then(() => {
      if (sync.state.status === 'error') toast(`讀取失敗：${sync.state.error}。畫面是上次讀到的資料`, 'error'); else toast('已重新讀取', 'success');
    });
  },
};
