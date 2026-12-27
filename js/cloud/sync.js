// Keeps the local tables (js/db.js) and the user's Google Sheet in step.
//
// Local first: every change lands in localStorage immediately and is recorded
// as pending. A sync reads every tab, overlays this device's pending edits
// (last writer wins per row), writes back the tabs that differ, and adopts the
// merged result locally.
//
// Which spreadsheet (config.js SHEET_MODE):
//   'own'  the one this app created (found again by its APP_PROPERTY mark); created on first sync.
//   'pick' the one this device used last. Otherwise, if the account has exactly one, that one;
//          if it has none or several, or lost access to the last one, the status becomes 'choose'
//          and the user picks (or creates) one. Ported from color-picker.

import * as auth from './auth.js';
import { openSpreadsheet, openSpreadsheetById, newSpreadsheet, listSpreadsheets, fetchEmail, ApiError, NotOurSheetError } from './sheets.js';
import { pickSpreadsheet, pickerAvailable } from './picker.js';
import * as db from '../db.js';
import * as inbox from '../inbox.js';
import * as history from '../history.js';
import * as batch from '../batch.js';
import * as logs from '../logs.js';
import { learnKeys } from '../catalog.js';
import { parseSheet } from '../sheet.js';
import { choiceEffect } from './sheet-choice.js';
import { APP_ID, SHEET_MODE, ARCHIVE_TAB } from '../config.js';

const SHEET_ID_KEY = `${APP_ID}.sheetId`; // 這台的資料屬於哪一份（打不開時也留著：選回它不算換表、重新分享回來會自己接上）
const LOST_KEY = `${APP_ID}.sheetLost`; // '1'：那份打不開，不要自己挑別份（舊版打不開時會清掉 sheetId，只剩這個）
const AUTO_SYNC_DELAY_MS = 2000;
const PERIODIC_SYNC_MS = 5 * 60 * 1000;

let sheet = null;
let running = null;
let again = false;
let switching = false;
let confirmedLost = false; // 這次開網頁已經確認 sheetId 打不開：等使用者選，不要每次同步都再試
let timer = null;
let expiryTimer = null;
const listeners = new Set();
/** chooseReason（status 'choose'）：'none' 還沒有表、'many' 有好幾份、'lost' 打不開之前那份 */
/** notice：要告訴使用者一次的事（畫面顯示後清掉） */
export const state = { status: 'idle', error: null, lastSync: null, chooseReason: null, notice: null };

export const canChoose = SHEET_MODE === 'pick';
export { pickerAvailable };

/** 沒有權杖時的狀態：沒設定 CLIENT_ID 是本機；登入過是過期；沒登入過是未登入 */
const noTokenStatus = () => (auth.isConfigured() ? (auth.getEmail() ? 'expired' : 'signed-out') : 'local');

function setStatus(status, error = null) {
  state.status = status;
  state.error = error;
  for (const fn of listeners) fn(state);
  // 網頁一直開著時，權杖到期那一刻沒有事件：到期時再檢查一次，狀態才會切成「需要重新連線」
  clearTimeout(expiryTimer);
  if (auth.hasValidToken()) expiryTimer = setTimeout(() => scheduleSync(0), auth.msUntilExpiry() + 1000);
}

export function onStatus(fn) {
  listeners.add(fn);
  fn(state);
  return () => listeners.delete(fn);
}

export const sheetURL = () => sheet?.url ?? null;
/** SCHEMA 以外的分頁（config.js 的 EXTRA_TABS）：{ url, title }，還沒連上試算表回傳 null */
export const sheetTab = (tab) => (sheet ? sheet.tabLink(tab) : null);
/** 分頁現在的名稱；還沒連上試算表就用預設的 */
export const tabTitle = (tab) => sheet?.tabLink(tab).title ?? tab.title;
/** 目前用的試算表：{ id, url, name, owner, mine }（name 等只有 SHEET_MODE 'pick' 才有），沒有回傳 null */
export const currentSheet = () => (sheet ? { ...(sheet.info ?? {}), id: sheet.id, url: sheet.url } : null);

const store = {
  get: (k) => { try { return localStorage.getItem(k); } catch { return null; } },
  set: (k, v) => { try { if (v == null) localStorage.removeItem(k); else localStorage.setItem(k, v); } catch { /* ignore */ } },
};

class NeedsChoice extends Error {
  constructor(reason) { super(reason); this.reason = reason; }
}

function useOpened(s) {
  sheet = s;
  store.set(SHEET_ID_KEY, s.id);
  store.set(LOST_KEY, null);
  return s;
}

/** 這台的資料不屬於任何一份了（登出、換帳號） */
function forgetSheet() {
  sheet = null;
  store.set(SHEET_ID_KEY, null);
  store.set(LOST_KEY, null);
}

/**
 * 這台的資料跟試算表的關係。row：'none' 還沒有表｜'using' 用著 ownerId 那份｜'lost' ownerId 那份打不開
 * （舊版打不開時清掉了 sheetId：ownerId 是 null，選哪份都算別份）。規則見 js/cloud/sheet-choice.js
 */
export function sheetState() {
  const ownerId = store.get(SHEET_ID_KEY);
  return { row: store.get(LOST_KEY) ? 'lost' : ownerId ? 'using' : 'none', ownerId };
}

/** target：建立新的資料表（選表視窗、createSheet） */
export const NEW = '__new'; // 跟 '__pick' 一樣：不會是試算表 id
/** 選 target（試算表 id 或 NEW）時這台電腦的資料怎麼辦：'keep'｜'replace'｜'upload'｜'empty' */
function choiceOf(target) {
  const { row, ownerId } = sheetState();
  return choiceEffect(row, target === NEW ? 'new' : target === ownerId ? 'same' : 'other');
}

const noAccess = (e) => e instanceof NotOurSheetError || (e instanceof ApiError && [403, 404].includes(e.status));

async function ensureSheet(token) {
  if (sheet) return sheet;
  if (!canChoose) {
    const { sheet: s, created } = await openSpreadsheet(token, { cachedId: store.get(SHEET_ID_KEY) });
    useOpened(s);
    if (created) db.markAllPending(); // a brand-new sheet gets everything on this device
    return s;
  }
  const { row, ownerId: id } = sheetState();
  if (id && !(row === 'lost' && confirmedLost)) { // 打不開的那份每次開網頁再試一次：重新分享回來就自己接上
    try {
      return useOpened(await openSpreadsheetById(token, id));
    } catch (e) {
      if (!noAccess(e)) throw e; // 網路斷了之類：下次同步再試
      confirmedLost = true;
      store.set(LOST_KEY, '1'); // id 留著：記得這台的資料是哪一份的
      throw new NeedsChoice('lost');
    }
  }
  if (row === 'lost') throw new NeedsChoice('lost');
  const list = await listSpreadsheets(token);
  if (list.length === 1) return useOpened(await openSpreadsheetById(token, list[0].id, list[0]));
  throw new NeedsChoice(list.length ? 'many' : 'none');
}

function requireToken() {
  const token = auth.getToken();
  if (!token) throw new Error('Google 登入過期了，請重新登入');
  return token;
}

/** 可以選的試算表（見 sheets.listSpreadsheets） */
export const listSheets = () => listSpreadsheets(requireToken());

/** 打開 Google 檔案選擇器選別份。回傳 id，取消回傳 null */
export const pickSheet = () => pickSpreadsheet(requireToken());

/**
 * 換一份試算表（target：id 或 NEW）。先打開（檢查）新的表，才動這台電腦的資料，怎麼動看 choiceOf；
 * 等正在跑的同步結束才問（那次同步可能剛打開原本的表、或發現打不開）。
 */
async function switchTo(open, target) {
  const token = requireToken();
  switching = true;
  try {
    clearTimeout(timer);
    await running;
    const { status, error } = state;
    setStatus('syncing'); // 打開、整份讀進來要幾秒：這段時間不要還顯示「選擇資料表」（看起來像沒選成功）
    try {
      const effect = choiceOf(target);
      const s = await open(token);
      if (effect === 'replace' || effect === 'empty') db.clearLocal();
      useOpened(s);
      if (effect === 'upload') db.markAllPending();
    } catch (e) {
      setStatus(status, error); // 沒換成：回到原本的狀態（例如還是要選表）
      scheduleSync(); // 換表期間有修改、權杖過期的話照常處理（還在選表就不會同步）
      throw e;
    }
  } finally {
    switching = false;
  }
  return syncNow();
}

/** info：listSheets() 的那一筆（從清單選的話） */
export const useSheet = (id, info) => switchTo((token) => openSpreadsheetById(token, id, info), id);

/** 建立新的空表 */
export const createSheet = () => switchTo(newSpreadsheet, NEW);

/** Run a sync now (coalesces with one already running). Resolves true if data changed. */
export function syncNow() {
  if (switching) return Promise.resolve(false);
  if (running) { again = true; return running; }
  running = (async () => {
    let changed = false;
    try {
      do {
        again = false;
        changed = (await syncOnce()) || changed;
      } while (again);
    } finally {
      running = null;
    }
    if (changed) window.appRefresh?.();
    return changed;
  })();
  return running;
}

async function syncOnce() {
  const token = auth.getToken();
  if (!token) {
    setStatus(noTokenStatus());
    return false;
  }
  setStatus('syncing');
  let taken = null;
  try {
    const s = await ensureSheet(token);
    // 先讀「訂單紀錄」最後一段：有還沒寫上去的貼上清單就接在最下面（見 js/inbox.js）。
    // 再整理包貨紀錄（js/history.js）、蝦皮商品的身分：這些本機修改要在拿待同步的修改之前做，才會跟這一輪一起寫回去
    const { values, changed } = await inbox.afterRead(
      await s.readTail(token, ARCHIVE_TAB),
      (rows) => s.appendRows(token, ARCHIVE_TAB, rows),
      (header) => s.writeHeader(token, ARCHIVE_TAB, header),
    );
    let localChanged = changed;
    const append = (tab, rows) => s.appendRows(token, tab, rows);
    localChanged = (await history.afterRead(values, append)) || localChanged;
    localChanged = (await logs.flush(append)) || localChanged; // 排隊中的紀錄（揀貨紀錄、庫存異動）
    const sheetLines = parseSheet(values, { extra: history.aliasSettings(), today: db.today() }).lines;
    localChanged = learnKeys(sheetLines) || localChanged; // 已經對到商品的蝦皮商品：其他身分（名稱｜規格…）也記上去
    const arrived = batch.arrivals(sheetLines); // 揀貨中新進來的訂單
    if (arrived) state.notice = `新進來 ${arrived} 筆訂單，放在下一批（揀貨單最下面）。`;
    taken = db.takePending();
    const remote = await s.readAll(token);
    const writes = {};
    for (const table of db.SYNCED_TABLES) {
      const m = db.mergeTable(table, remote[table] || [], taken[table]);
      if (m.remoteDirty) writes[table] = m.toWrite;
      localChanged ||= m.localChanged;
    }
    await s.writeTables(token, writes);
    db.settlePending();
    state.lastSync = new Date();
    state.chooseReason = null;
    setStatus(db.hasPending() ? 'pending' : 'synced');
    return localChanged;
  } catch (e) {
    if (taken) db.restorePending();
    if (e instanceof NeedsChoice) {
      state.chooseReason = e.reason;
      setStatus('choose');
    } else if (e instanceof ApiError && e.status === 401) {
      auth.invalidateToken();
      setStatus('expired');
    } else {
      console.error('sync failed', e);
      if (noAccess(e)) sheet = null; // 下次重新打開：打不開的話（'pick'）就請使用者重選
      setStatus('error', e.message);
    }
    return false;
  }
}

function scheduleSync(delay = AUTO_SYNC_DELAY_MS) {
  if (state.status === 'choose') return; // 等使用者選表
  if (!auth.hasValidToken()) {
    // 登入過就一律顯示過期（就算沒有待上傳的修改，也收不到別台裝置的修改）
    setStatus(db.hasPending() || auth.getEmail() ? noTokenStatus() : state.status);
    return;
  }
  if (state.status === 'synced' && db.hasPending()) setStatus('pending'); // 等待自動同步的這 2 秒也顯示待同步
  clearTimeout(timer);
  timer = setTimeout(() => syncNow(), delay);
}

/** Must be called synchronously from a click handler (opens the Google popup). */
export function signIn() {
  const firstTime = !auth.getEmail();
  return auth.requestToken({ firstTime }).then(async (token) => {
    const email = await fetchEmail(token);
    const prev = auth.getEmail();
    if (prev && prev !== email) {
      // Different account: this device's copy belongs to the previous one.
      db.clearLocal();
      forgetSheet();
    }
    auth.setEmail(email);
    await syncNow();
    return email;
  });
}

export function signOut({ clearData = false } = {}) {
  auth.signOut();
  forgetSheet();
  if (clearData) db.clearLocal();
  setStatus('signed-out');
}

export async function initSync() {
  await auth.initAuth().catch((e) => console.warn('auth init failed', e));
  db.onChange(() => scheduleSync());
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible') scheduleSync(0);
  });
  setInterval(() => scheduleSync(0), PERIODIC_SYNC_MS);
  if (auth.hasValidToken()) syncNow();
  else setStatus(noTokenStatus());
}

export { auth };
