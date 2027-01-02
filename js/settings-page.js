// 設定（#settings）：蝦皮訂單的來源（給 AI agent 的指令、欄位對應、貼上清單）、自訂清單、字體大小、下載 App、
// Google 同步、匯出／匯入、危險區。

import * as db from './db.js';
import * as sync from './cloud/sync.js';
import * as inbox from './inbox.js';
import * as productsPage from './products-page.js';
import { APP_ID, CLIENT_ID, ARCHIVE_TAB, PACK_LOG_TAB } from './config.js';
import { aliasSettings, agentTimes, promptOutdated, markPromptCopied } from './history.js';
import { FIELDS, mapHeaders, parseSheet, splitAliases, parseDelimited } from './sheet.js';
import { agentPrompt, parseTimes } from './agent.js';
import { $, modal, esc, fmt, toast, info, icon, formModal, confirmTyped, openModal, closeModal, modalHeader, downloadFile, guide } from './ui.js';
import { installCard, install } from './install.js';
import { fontSizeCard } from './fontsize.js';
import { page, state, render, current, sourceMeta, shopName, shopNicks } from './view.js';
import { shopLabel, shopShort } from './orders.js';
import { sheetLabel } from './sync-ui.js';

// ---------------------------------------------------------------- 清單來源（設定頁的第一張卡）


const prompt = () => agentPrompt({ sheetUrl: sync.sheetURL() ?? undefined, archiveTab: sync.tabTitle(ARCHIVE_TAB), times: agentTimes() });

function sourceCard() {
  const m = current();
  const tab = sync.sheetTab(ARCHIVE_TAB);
  /** 一個分頁一列：名稱、說明、「開啟分頁」 */
  const tabRow = (t, label, hint) => {
    const link = sync.sheetTab(t);
    return `<div class="settings-row"><div><b>${label}「${esc(link.title)}」</b><p class="form-hint">${hint}</p></div>
      <a class="btn btn-outline btn-sm" href="${esc(link.url)}" target="_blank" rel="noopener">開啟分頁</a></div>`;
  };
  const headers = m.box?.values?.[0] ?? [];
  const mapped = headers.length ? mapHeaders(headers, aliasSettings()) : null;
  return `<section class="card">
    <div class="card-header"><h3>${icon('inbox')}蝦皮訂單${info('AI agent 每次撈完蝦皮的待出貨，就把訂單接在試算表「訂單紀錄」分頁的最下面（從來不清）；網站同步時讀最後一段，自己算出每個賣場最新一次撈到哪些。')}<small class="card-meta">${esc(sourceMeta(m))}</small></h3></div>
    <p class="form-hint card-hint">AI agent 撈蝦皮待出貨 → 接在試算表的「訂單紀錄」最下面 → 這裡整理成揀貨單和訂單。蝦皮待出貨裡沒看到了的訂單不會直接消失，會放在訂單頁的「要確認」，請你確認寄出了還是取消了。</p>
    ${tab ? [
      tabRow(ARCHIVE_TAB, '訂單紀錄', 'AI agent 每次撈完就接在最下面、不會清掉，網站看最後一段。AI agent 要能編輯這份試算表：幫它接 Google 試算表時用跟這裡同一個帳號，或把這份試算表共用（編輯權限）給它用的帳號。'),
      tabRow(PACK_LOG_TAB, '包貨紀錄', '訂單出貨後，網站把它「包好了」的時間接在這裡（台灣時間）。'),
    ].join('') : `<div class="settings-row"><div><b>還沒連上試算表</b><p class="form-hint">${CLIENT_ID ? '在下面用 Google 登入，網站會建立一份試算表，裡面有給 AI agent 寫的「' + esc(ARCHIVE_TAB.title) + '」分頁。' : '沒有設定 Google 同步，只能用「貼上清單」。'}</p></div></div>`}
    ${scheduleRow()}
    <div class="settings-row">
      <div><b>給 AI agent 的指令</b>${promptOutdated() ? '<p class="form-hint"><span class="tag tag-warn">指令更新了</span> 重新「複製指令」，貼給 AI agent 換掉它排程裡的舊指令。</p>' : ''}<p class="form-hint">複製後貼到 AI agent 的排程任務（每天 ${esc(agentTimes().join('、'))}）。${tab ? '試算表網址已經填好了。' : '登入後再複製，才會帶試算表網址。'}</p></div>
      <button type="button" class="btn btn-outline btn-sm" data-action="copy-prompt">${icon('copy')}複製指令</button>
    </div>
    ${guide('看指令內容', `<pre class="prompt-text">${esc(prompt())}</pre>`)}
    <div class="settings-row">
      <div><b>欄位對應</b><p class="form-hint">${mapped
        ? `認得 ${Object.keys(mapped.cols).length} 欄${mapped.missing.length ? `，<span class="negative">缺少 ${esc(mapped.missing.join('、'))}</span>` : ''}。${mapped.unknown.length ? `沒用到的欄位：${esc(mapped.unknown.join('、'))}（資料會保留）。` : ''}`
        : '欄位依第一列的標題認，順序不重要。AI agent 寫的標題不一樣時在這裡加上寫法。'}</p></div>
      <button type="button" class="btn btn-outline btn-sm" data-action="edit-mapping">調整</button>
    </div>
    ${m.shopNames.length > 1 ? `<div class="settings-row">
      <div><b>賣場簡稱</b><p class="form-hint">分頁、標籤、揀貨單上寫的名字：${m.shopNames.map((n) => `${esc(shopLabel(n))} → <b>${esc(shopName(n, m.shopNames))}</b>`).join('、')}</p></div>
      <button type="button" class="btn btn-outline btn-sm" data-action="edit-shop-nicks">${icon('pencil')}編輯</button>
    </div>` : ''}
    <div class="settings-row">
      <div><b>貼上清單</b><p class="form-hint">AI agent 那天沒跑時：從蝦皮匯出檔、試算表或 Excel 複製（含標題列）貼上，同步時接在「訂單紀錄」最下面。</p></div>
      <button type="button" class="btn btn-outline btn-sm" data-action="paste-list">${icon('clipboard')}貼上…</button>
    </div>
  </section>`;
}

/**
 * 「AI agent 什麼時候撈」：每天的時間（台灣時間），可以加、可以拿掉（至少留一個）。存在 settings agent.times（會同步）。
 * 指令跟著寫；網站照這個提醒哪一次還沒進來。改了之後、還沒重新複製指令的話標出來（agent.copiedTimes 記上次複製時的）
 */
let editingTimes = false; // 「AI agent 什麼時候撈」展開編輯中（點格子會重畫，要記著才不會一點就收起來）；換頁就收起來
window.addEventListener('hashchange', () => { editingTimes = false; });

function scheduleRow() {
  const times = agentTimes();
  const copied = db.getSetting('agent.copiedTimes');
  const changed = copied && copied !== times.join(',');
  const odd = times.filter((t) => !t.endsWith(':00')); // 不是整點的（格子上看不出分鐘）另外列出來
  const warn = changed ? '<p class="form-hint"><span class="tag tag-warn">時間改了</span> 要重新「複製指令」貼給 AI agent，它才會照新的時間撈。</p>' : '';
  if (!editingTimes) {
    return `<div class="settings-row">
      <div><b>AI agent 什麼時候撈</b><p class="form-hint">每天 <b>${esc(times.join('、'))}</b>（台灣時間）。過了一小時還沒撈到，揀貨和訂單頁會提醒。</p>${warn}</div>
      <button type="button" class="btn btn-outline btn-sm" data-action="time-edit">${icon('pencil')}編輯</button>
    </div>`;
  }
  return `<div class="settings-row">
    <div><b>AI agent 什麼時候撈</b><p class="form-hint">點一下排那個整點，再點一下拿掉（台灣時間）。網站照上次複製給 AI agent 的時間提醒哪一次還沒進來。</p>
      ${clockFace(times)}
      ${odd.length ? `<div class="filter-chips">${odd.map((t) => `<span class="filter-chip">${esc(t)}${times.length > 1
        ? ` <button type="button" class="chip-x" data-action="time-remove" data-time="${esc(t)}" aria-label="拿掉 ${esc(t)}">${icon('x')}</button>` : ''}</span>`).join('')}</div>` : ''}
      <details class="clock-custom"><summary>自訂時間（不是整點，例如 21:30）</summary>
        <div class="header-actions"><input type="time" id="time-new" class="input-sm" value="21:30" aria-label="要加的時間">
          <button type="button" class="btn btn-outline btn-sm" data-action="time-add">${icon('plus')}加</button></div>
      </details>${warn}</div>
    <button type="button" class="btn btn-primary btn-sm" data-action="time-edit">完成</button>
  </div>`;
}

/**
 * 每天幾點撈：24 個鐘點分成凌晨／早上／下午／晚上四排（Material 的篩選膠囊），點一下排那個整點、再點一下拿掉。
 * 只排了那個小時的非整點（例如 21:30）：格子標一個小點（不打勾，免得看成 21:00），非整點的用下面自己的 × 拿掉
 */
function clockFace(times) {
  const hours = new Set(times.filter((t) => t.endsWith(':00')).map((t) => Number(t.slice(0, 2))));
  const partly = new Set(times.filter((t) => !t.endsWith(':00')).map((t) => Number(t.slice(0, 2))));
  const PARTS = [['凌晨', 0], ['早上', 6], ['下午', 12], ['晚上', 18]];
  return `<div class="hour-grid" role="group" aria-label="每天幾點撈：點一下排、再點一下拿掉">${PARTS.map(([label, from]) => `<span class="hour-part">${label}</span>
    ${Array.from({ length: 6 }, (_, k) => from + k).map((h) => `<button type="button" class="hour-chip${hours.has(h) ? ' on' : partly.has(h) ? ' part' : ''}" data-action="clock-hour" data-hour="${h}" aria-pressed="${hours.has(h)}">${hours.has(h) ? icon('tick') : ''}${String(h).padStart(2, '0')}</button>`).join('')}`).join('')}
  </div>`;
}
const saveTimes = (times) => { db.setSetting('agent.times', times.join(',')); render(); };

function mappingModal() {
  const headers = inbox.current()?.values?.[0] ?? [];
  const { cols } = mapHeaders(headers, aliasSettings());
  const values = Object.fromEntries(FIELDS.map((f) => [f.key, db.getSetting(`alias.${f.key}`)]));
  formModal({
    title: '欄位對應',
    subtitle: '分頁第一列的標題跟預設的不一樣時，在對應的欄位填上分頁裡的寫法（好幾個用逗號分開）。',
    values,
    fields: FIELDS.map((f, i) => ({
      name: f.key,
      label: `${f.label}${f.required ? '（必要）' : ''}`,
      placeholder: f.aliases.slice(0, 2).join('、'),
      hint: f.key in cols ? `目前對到「${headers[cols[f.key]]}」` : headers.length ? '目前沒對到' : '',
      section: i === 0 ? '欄位' : undefined,
    })),
    onSave(v) { for (const f of FIELDS) db.setSetting(`alias.${f.key}`, splitAliases(v[f.key]).join(',')); },
    afterSave: render,
  });
}

/** 賣場簡稱：一個賣場一格，空白＝自動（第一個詞）。存 settings shop.nicks（JSON，只存有填的） */
function shopNicksModal() {
  const names = current().shopNames;
  const nicks = shopNicks();
  formModal({
    title: '賣場簡稱',
    subtitle: '分頁、訂單卡、揀貨單上寫的名字。短一點手機才放得下；空白就自動取名稱的第一個詞。',
    values: Object.fromEntries(names.map((n, i) => [`s${i}`, nicks[n] ?? ''])),
    fields: names.map((n, i) => ({ name: `s${i}`, label: shopLabel(n), placeholder: shopShort(n, names), hint: n === shopLabel(n) ? '' : n })),
    onSave(v) {
      const next = Object.fromEntries(names.map((n, i) => [n, String(v[`s${i}`] ?? '').trim()]).filter(([, x]) => x));
      db.setSetting('shop.nicks', Object.keys(next).length ? JSON.stringify(next) : '');
    },
    afterSave: render,
  });
}

function pasteModal() {
  const shops = current().shopNames;
  openModal(`<div class="modal modal-wide">
    ${modalHeader('貼上清單')}
    <p class="form-hint modal-subtitle">從試算表或 Excel 選取整個表格（含第一列標題）複製，貼在下面。CSV 也可以。</p>
    <p class="form-hint">先存在這台電腦，下次同步時接在試算表「${esc(sync.tabTitle(ARCHIVE_TAB))}」的最下面（不會蓋掉任何東西），之後其他裝置也看得到。
      貼上的就當作這個賣場最新的一次撈取：這個賣場不在這份清單裡的訂單，會放進訂單頁的「要確認」。</p>
    ${shops.length ? `<label class="form-group"><span>賣場</span><select id="paste-shop" data-segmented>${shops.map((n) => `<option value="${esc(n)}">${esc(n)}</option>`).join('')}</select></label>` : ''}
    <textarea id="paste-text" class="mono" rows="9" placeholder="${esc(FIELDS.map((f) => f.label).join('\t'))}"></textarea>
    <p class="form-hint" id="paste-preview"></p>
    <p class="form-error"></p>
    <div class="form-actions"><span class="spacer"></span>
      <button type="button" class="btn btn-outline" data-action="close-modal">取消</button>
      <button type="button" class="btn btn-primary" id="paste-commit" disabled>使用這份清單</button>
    </div></div>`);
  let values = null;
  $('#paste-text').oninput = (e) => {
    values = parseDelimited(e.target.value);
    const p = values.length ? parseSheet(values, { extra: aliasSettings(), today: db.today() }) : null;
    const ok = p && !p.missing.length && p.lines.length;
    $('#paste-preview').textContent = !p ? '' : p.missing.length ? `找不到「${p.missing.join('、')}」欄：第一列要是標題。`
      : `${new Set(p.lines.map((l) => l.order_no)).size} 筆訂單、${p.lines.length} 個商品。`;
    $('#paste-commit').disabled = !ok;
  };
  $('#paste-commit').onclick = () => {
    inbox.paste(values, $('#paste-shop')?.value ?? '');
    sync.syncNow(); // 有登入就馬上寫上去；沒登入的話等登入後的第一次同步
    toast(sync.auth.getEmail() ? '已加上貼上的清單，正在寫進試算表' : '已加上貼上的清單（登入後會寫進試算表）');
    closeModal();
    location.hash = '#pick';
    render();
  };
}

// ---------------------------------------------------------------- 設定


/** Google 試算表同步：登入、換一份、立即同步。放在「蝦皮訂單」下面（那張卡說「在下面用 Google 登入」） */
function syncCard() {
  const st = sync.state;
  const email = sync.auth.getEmail();
  const pending = db.pendingCount();
  return `
    <section class="card">
      <div class="card-header"><h3>${icon('cloud')}Google 試算表同步${info('網站用 drive.file 權限：只能讀寫它自己建立的那一份試算表。')}<small class="card-meta">${esc(sync.statusText())}</small></h3></div>
      <p class="form-hint card-hint">登入後資料會同步到雲端硬碟裡的一份試算表。網站只能存取它建立的、和你在這裡選過的試算表，看不到你雲端硬碟的其他檔案。<a href="privacy.html">隱私權政策</a></p>
      ${CLIENT_ID && sync.pickerAvailable() ? guide('跟同事一起用', '不用共用帳號：按「開啟試算表」，在右上角「共用」把對方加成編輯者；對方用自己的 Google 帳號登入這個網站，按「換一份 → 開啟別人分享給我的表…」選那一份。兩人同時改同一筆，以後存的為準；庫存異動會記是誰改的。') : ''}
      ${!CLIENT_ID ? `<div class="settings-row"><div><b>還沒設定</b><p class="form-hint"><code>js/config.js</code> 的 <code>CLIENT_ID</code> 是空的。資料只存在這台電腦的瀏覽器，請定期匯出備份。</p></div></div>`
      : email ? `
        <div class="settings-row">
          <div><b>${esc(email)}</b>${sync.canChoose && sync.currentSheet()?.name ? `<p class="form-hint">資料表：${esc(sheetLabel(sync.currentSheet()))}</p>` : ''}<p class="form-hint">${pending ? `${pending} 筆修改還沒上傳。` : '所有修改都已上傳。'}${st.lastSync ? `上次同步 ${st.lastSync.toLocaleTimeString('zh-TW')}` : ''}</p>
            ${st.status === 'error' && st.error ? `<p class="form-hint negative">${esc(st.error)}</p>` : ''}</div>
          <div class="header-actions">
            ${sync.canChoose && sync.auth.hasValidToken() ? '<button type="button" class="btn btn-outline btn-sm" data-action="choose-sheet">換一份</button>' : ''}
            ${sync.sheetURL() ? `<a class="btn btn-outline btn-sm" href="${esc(sync.sheetURL())}" target="_blank" rel="noopener">開啟試算表</a>` : ''}
            <button type="button" class="btn btn-outline btn-sm" data-action="sign-out">登出</button>
            <button type="button" class="btn btn-primary btn-sm" data-action="sync-now">${icon('refresh')}立即同步</button>
          </div>
        </div>`
      : `<div class="settings-row"><div><b>未登入</b><p class="form-hint">資料目前只存在這台電腦。</p></div>
          <button type="button" class="btn btn-primary btn-sm" data-action="sign-in">用 Google 登入</button></div>`}
    </section>`;
}

export function renderSettings() {
  const email = sync.auth.getEmail();
  const total = db.dataCount();
  // 分三組（每組一個標題）：訂單從哪來 → 商品與這台裝置 → 備份與救援。會整個取代、刪掉資料的（匯入、清除、刪除）都放危險區，各自要打字確認
  page.innerHTML = `<div class="settings-page">
    <h2 class="settings-group">訂單從哪來</h2>
    ${sourceCard()}
    ${syncCard()}
    <h2 class="settings-group">商品與這台裝置</h2>
    ${productsPage.listsCard()}
    ${fontSizeCard()}
    ${installCard()}
    <h2 class="settings-group">備份與救援</h2>
    <section class="card">
      <div class="card-header"><h3>${icon('database')}匯出備份<small class="card-meta">約 ${fmt(db.storedBytes() / 1024, 0)} KB</small></h3></div>
      <p class="form-hint card-hint">檔案可能含個人資料，不要放進 GitHub。</p>
      <div class="settings-row">
        <div><b>匯出</b><p class="form-hint">把商品、庫存、價格紀錄、打勾、設定這些存成一個檔案，用來備份或搬到別台電腦。只是存一份，不會改到任何資料。<br><b>不含訂單</b>：訂單在試算表的「${esc(ARCHIVE_TAB.title)}」分頁，登入同一份試算表就讀得到。</p></div>
        <button type="button" class="btn btn-outline btn-sm" data-action="export">${icon('download')}匯出</button>
      </div>
    </section>
    <section class="card danger-zone">
      <div class="card-header"><h3>${icon('alert')}危險區<small class="card-meta">每一項都要打字確認</small></h3></div>
      <div class="settings-row">
        <div><b>從備份檔匯入</b><p class="form-hint">用匯出的檔案<b>整個取代</b>這裡的資料（有登入的話試算表也會跟著換）。會先顯示檔案內容讓你確認；建議先匯出一份目前的。</p></div>
        <label class="btn btn-outline btn-sm">${icon('upload')}匯入…<input type="file" id="import-file" accept=".json,application/json" hidden></label>
      </div>
      <div class="settings-row">
        <div><b>清除這台電腦的資料</b><p class="form-hint">${email ? '試算表裡的資料不受影響，之後會重新下載。還沒同步的修改會不見。' : '你沒有登入，這些資料沒有備份，清掉就救不回來。建議先匯出。'}</p></div>
        <button type="button" class="btn btn-outline btn-sm" data-action="clear-local">清除</button>
      </div>
      <div class="settings-row">
        <div><b>刪除所有資料</b><p class="form-hint">刪除這台電腦${email ? '和你 Google 試算表' : ''}裡的 ${total} 筆資料（設定保留）。</p></div>
        <button type="button" class="btn btn-danger btn-sm" data-action="wipe-all" ${total ? '' : 'disabled'}>刪除</button>
      </div>
    </section></div>`;
  $('#import-file').onchange = (e) => importBackup(e.target.files[0]);
}

/** 備份裡每張表在畫面上的名稱（匯入確認用；沒列到的照原樣） */
const TABLE_NAMES = { catalog: '商品', lots: '庫存批', prices: '價格紀錄', photos: '照片', marks: '打勾', shopee_items: '蝦皮規格', price_requests: '調價申請', price_request_items: '調價項目', pending_log: '待送的紀錄' };
const counts = (list) => list.map(([t, n]) => `${TABLE_NAMES[t] ?? t} ${n} 筆`).join('、');

async function importBackup(file) {
  if (!file) return;
  try {
    const data = JSON.parse(await file.text());
    if (data?.format !== `${APP_ID}-backup` || !data.tables) throw new Error('不是這個網站匯出的檔案');
    const summary = counts(Object.entries(data.tables).filter(([t]) => t !== 'settings').map(([t, rows]) => [t, rows.length]));
    confirmTyped({
      title: '用這個檔案取代目前的資料？',
      body: `檔案是 ${esc(data.exported_at ?? '')} 匯出的：${esc(summary)}。<br>目前的資料（${counts(db.DATA_TABLES.map((t) => [t, db.count(t)]))}）會被整個取代${sync.auth.getEmail() ? '，試算表也會跟著換' : ''}。<br>訂單不在備份裡，也不會被換掉（在試算表的「${esc(ARCHIVE_TAB.title)}」分頁）。`,
      restore: '不確定的話，先按「匯出」留一份目前的資料。',
      word: '取代',
      confirmLabel: '取代',
      onConfirm() {
        db.replaceAll(data);
        toast('已匯入');
        render();
      },
    });
  } catch (err) {
    toast(`匯入失敗：${err.message}`, 'error');
  }
}

// ---- 危險區（兩級，見 docs/danger-zone.md）

/** 清除這台電腦：有登入的話之後從試算表重新下載；沒登入就是真的沒了 */
function clearLocal() {
  const signedIn = !!sync.auth.getEmail();
  const pending = db.pendingCount();
  confirmTyped({
    title: '清除這台電腦的資料？',
    body: signedIn
      ? `試算表裡的資料不受影響，清除後會重新下載。${pending ? `<b>還有 ${pending} 筆修改沒同步，會不見。</b>` : ''}`
      : '你沒有登入 Google，這些資料只存在這台電腦。',
    restore: signedIn ? '' : '清除後無法復原。建議先「匯出」一份。',
    confirmLabel: '清除',
    word: '清除',
    async onConfirm() {
      db.clearLocal();
      if (signedIn) await sync.syncNow();
      toast('已清除這台電腦的資料');
      render();
    },
  });
}

/** 刪除所有資料：連試算表一起刪（試算表檔案保留，可以用「版本記錄」救回） */
function wipeAll() {
  const signedIn = !!sync.auth.getEmail();
  const total = db.dataCount();
  confirmTyped({
    title: '刪除所有資料？',
    body: `會刪除 ${total} 筆資料${signedIn ? '，包括這台電腦和你 Google 試算表裡的。試算表檔案本身會保留' : '。你沒有登入，這些資料沒有備份'}。`,
    restore: signedIn ? '本網站無法復原。要救回的話：打開試算表 →「檔案 → 版本記錄」還原到先前的版本。' : '刪除後無法復原。建議先「匯出」一份。',
    async onConfirm() {
      for (const t of db.DATA_TABLES) db.removeWhere(t, () => true);
      if (signedIn) {
        await sync.syncNow();
        if (sync.state.status === 'error') throw new Error(`這台電腦已刪除，但試算表還沒同步成功：${sync.state.error}。請檢查網路後按「立即同步」。`);
      }
      toast('已刪除所有資料');
      render();
    },
  });
}

function signOut() {
  const pending = db.pendingCount();
  confirmTyped({
    title: '登出 Google？',
    body: `登出後這台電腦的資料會清掉（試算表裡的不受影響，下次登入會重新下載）。${pending ? `<b>還有 ${pending} 筆修改沒同步，會不見。</b>` : ''}`,
    word: '登出',
    confirmLabel: '登出',
    onConfirm() {
      sync.signOut({ clearData: true });
      toast('已登出');
      render();
    },
  });
}

/** 背景的變化（同步狀態、可以安裝了）要更新設定頁：使用者沒在操作（沒開視窗、焦點不在頁面裡）才重畫 */
export function refreshSettingsIfIdle() {
  if (state.tab === 'settings' && !modal.open && !page.contains(document.activeElement)) render();
}

export const ACTIONS = {
  install: () => install(),
  'paste-list': () => pasteModal(),
  'edit-mapping': () => mappingModal(),
  'edit-shop-nicks': () => shopNicksModal(),
  'copy-prompt': () => (navigator.clipboard?.writeText(prompt()) ?? Promise.reject()).then(() => { // 真的複製成功才算「指令已經是新的時間」
    markPromptCopied();
    toast('已複製給 AI agent 的指令');
    render();
  }, () => toast('無法複製：展開「看指令內容」手動選取', 'error')),
  'time-add': () => {
    const t = parseTimes($('#time-new')?.value);
    if (!t.length) return toast('請選一個時間', 'error');
    if (agentTimes().includes(t[0])) return toast(`已經有 ${t[0]} 了`, 'info');
    saveTimes(parseTimes([...agentTimes(), ...t].join(',')));
  },
  'time-remove': (el) => saveTimes(agentTimes().filter((t) => t !== el.dataset.time)),
  'time-edit': () => { editingTimes = !editingTimes; render(); },
  'clock-hour': (el) => { // 只動那個整點（非整點的用自己的 × 拿掉）
    const t = `${String(el.dataset.hour).padStart(2, '0')}:00`;
    const times = agentTimes();
    if (!times.includes(t)) return saveTimes(parseTimes([...times, t].join(',')));
    if (times.length === 1) return toast('至少要留一個時間', 'info');
    saveTimes(times.filter((x) => x !== t));
  },
  export: () => downloadFile(`${APP_ID}-backup-${db.today()}.json`, JSON.stringify(db.exportAll(), null, 1)),
  'clear-local': () => clearLocal(),
  'wipe-all': () => wipeAll(),
  'sign-out': () => signOut(),
};
