// 本機資料表（記憶體 + localStorage），可選擇同步到使用者自己的 Google 試算表。
//
// 每張表在記憶體裡是一個陣列，每次修改後存進 localStorage（一張表一個 key：只重寫改到的表，
// 一張表太大存不進去也不會拖累別張）。synced 的表各對應試算表的一個分頁
// （見 js/cloud/sync.js）；其他是本機快取。每次修改 synced 的列都記進 pending，
// 同步時把這台裝置的修改套到試算表目前的內容上（以列為單位，最後寫入者勝）。
//
// ★ 開新專案：改 SCHEMA（下面）就好。其他不用動。

import { APP_ID } from './config.js';

const tableKey = (name) => `${APP_ID}.t.${name}.v1`;
const PENDING_KEY = `${APP_ID}.pending.v1`;
// 舊版把全部表存成兩大包（synced 一包、快取一包）：讀得到就搬過來
const OLD_KEYS = { data: `${APP_ID}.db.v1`, cache: `${APP_ID}.cache.v1` };

// 欄位型別：int、real、text、nint（選填的關聯 id：不是正整數就是 null）。
// key：跨裝置辨識一列用的欄位（預設 'id'）。sheetId：同步到試算表時的分頁編號，
// ★ 只能新增、不能改號、不能重複用（使用者改分頁名稱也不會壞，靠的就是這個編號）。
// defaults：欄位缺值時的預設。文字欄位的 '' 是真的空白，不會被預設值取代。
export const SCHEMA = {
  settings: {
    synced: true, sheetId: 1, key: 'key',
    columns: { id: 'int', key: 'text', value: 'text' },
    defaults: {},
  },
  // 打勾記錄：pick:<訂單編號>#<商品> 揀好了、pack:<訂單編號> 包好了（js/keys.js 的 pickMark／packMark）。取消勾選就刪掉那一列
  marks: {
    synced: true, sheetId: 2, key: 'key',
    columns: { id: 'int', key: 'text', at: 'text' },
    defaults: {},
  },
  // 商品集合（js/inventory.js）：自己的商品。status／tags 是可以自己加的清單；shopee：對到的蝦皮商品鍵（keys.itemKey，逗號分隔）
  catalog: {
    synced: true, sheetId: 7,
    columns: { id: 'int', brand: 'text', name: 'text', spec: 'text', barcode: 'text', status: 'text', tags: 'text',
      price_auction: 'real', price_mall: 'real', cost: 'real', shopee: 'text', image: 'text', note: 'text', created_at: 'text',
      monthly_out: 'real' }, // monthly_out：推估每月賣幾件（匯入舊盤點表時算的），算「快賣完」
    defaults: { status: '在賣' },
  },
  // 庫存批：同一個商品可以有很多批（地點、到期日、狀況、進價不同）。改數量一律走 js/stock.js（會記異動原因）。
  // moved_at：最後一次數量減少（賣掉、報廢）的時間，用來算「多久沒動」
  lots: {
    synced: true, sheetId: 5,
    columns: { id: 'int', product_id: 'int', location: 'text', qty: 'real', expiry: 'text', received: 'text', cost: 'real',
      condition: 'text', note: 'text', moved_at: 'text', created_at: 'text' },
    defaults: { condition: '正常' },
  },
  // 商品照片（js/photos.js）：一張一列，data 是壓縮過的 JPEG（data:image/jpeg;base64,…，一格放得下：40KB 以內）。一個商品最多 10 張
  photos: {
    synced: true, sheetId: 8,
    columns: { id: 'int', product_id: 'int', data: 'text', created_at: 'text' },
    defaults: {},
  },
  // 價格紀錄（js/catalog.js 存商品時記）：哪個商品、哪個價格（inventory.PRICE_FIELDS）、從多少改成多少、什麼時候（台灣時間）、誰、備註（為什麼改，「改價格」視窗填的）。
  // 會同步：商品頁要看得到歷史（「庫存異動」那種只往試算表接、網站不讀的分頁看不到）。刪商品時一起刪
  prices: {
    synced: true, sheetId: 9,
    columns: { id: 'int', product_id: 'int', field: 'text', old: 'real', new: 'real', at: 'text', who: 'text', note: 'text' },
    defaults: {},
  },
  // 蝦皮上的規格（js/shopee.js，從賣家中心「大量更新」匯出的商品檔匯入）：選項ID、價格、庫存、哪個賣場、哪天匯入的（台灣日期）。
  // 一個選項一列（選項ID 全平台唯一）；同一個賣場重新匯入時，檔案裡沒有的規格刪掉。商品對到的 opt:<選項ID> 拿來算蝦皮庫存
  shopee_items: {
    synced: true, sheetId: 10, key: 'vid',
    columns: { vid: 'text', item: 'text', name: 'text', spec: 'text', sku: 'text', price: 'real', stock: 'real', shop: 'text', at: 'text' },
    defaults: {},
  },
  // 調價申請（js/reprice.js）：一張申請一列。no：單號（申請的台灣時間到秒，1218-143205）、note：申請的人的說明、status：open／done／cancelled、
  // by／at：誰、什麼時候申請（台灣時間）、done_by／done_at：誰、什麼時候完成或取消
  price_requests: {
    synced: true, sheetId: 11,
    columns: { id: 'int', no: 'text', note: 'text', status: 'text', by: 'text', at: 'text', done_by: 'text', done_at: 'text' },
    defaults: { status: 'open' },
  },
  // 調價申請的項目：哪個商品、哪個價格（拍賣價／商城價）、申請時的價格（old）、要改成多少（target）、執行的結果（''：還沒勾、done：有調、skip：沒調）、reason：為什麼改（申請時每組寫的，完成時寫進價格紀錄）
  price_request_items: {
    synced: true, sheetId: 12,
    columns: { id: 'int', request_id: 'int', product_id: 'int', field: 'text', old: 'real', target: 'real', result: 'text', reason: 'text' },
    defaults: {},
  },
  // 要接在試算表紀錄分頁（揀貨紀錄、庫存異動）最下面、還沒寫上去的列（js/logs.js）。會同步：哪台裝置都能送出去
  pending_log: {
    synced: true, sheetId: 6,
    columns: { id: 'int', tab: 'int', rows: 'text' },
    defaults: {},
  },
  // 待出貨清單的原始資料（js/inbox.js），只存在這台電腦
  inbox: {
    synced: false,
    columns: { id: 'int', json: 'text' },
    defaults: {},
  },
};

// 停用的表用過的 sheetId：試算表裡可能還留著那個分頁當封存，新表不能再用這些編號
// 3：products（第一版的商品集合，改成 catalog＋lots）、4：batches（揀貨批次第一版，改存在 marks／settings）
export const RETIRED_SHEET_IDS = [3, 4];

// Values reported for settings nobody has saved yet.
const SETTING_DEFAULTS = {};


export const SYNCED_TABLES = Object.keys(SCHEMA).filter((t) => SCHEMA[t].synced);
/** 使用者的資料（不含設定）：危險區、匯入確認、提醒條都看這個 */
export const DATA_TABLES = SYNCED_TABLES.filter((t) => t !== 'settings');
export const dataCount = () => DATA_TABLES.reduce((n, t) => n + count(t), 0);

let tables = {};
let pending = {}; // table -> { up: Set(key), del: Set(key) }
let uploading = {}; // 格式同上：這一輪同步拿走的。試算表寫完之前跟 pending 一起存，同步途中關掉或重新整理頁面（自動換新版）也不會漏傳
const listeners = new Set();

function storage() {
  try { return window.localStorage; } catch { return null; }
}

export function rowKey(table, row) {
  const k = SCHEMA[table].key || 'id';
  return typeof k === 'function' ? k(row) : String(row[k]);
}

export function nowSQL() {
  // 'YYYY-MM-DD HH:MM:SS', UTC
  return new Date().toISOString().slice(0, 19).replace('T', ' ');
}

/** Local calendar date 'YYYY-MM-DD' (today by default). */
export function today(d = new Date()) {
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

/** Coerce a value to a column type, applying the table default for missing values. */
export function coerce(type, v, def) {
  // 文字欄位的 '' 是真的空白（例如其他收費沒有單位），不套預設值；其他型別的 '' 才當「沒填」
  if (v === undefined || v === null || (v === '' && type !== 'text')) {
    if (def !== undefined) return def;
    if (type === 'nint') return null;
    if (type === 'text') return '';
    return 0;
  }
  switch (type) {
    case 'nint': { // 選填的關聯 id：不是正整數就是「沒有」
      const n = Math.trunc(Number(v));
      return Number.isFinite(n) && n > 0 ? n : null;
    }
    case 'int': {
      if (typeof v === 'boolean') return v ? 1 : 0;
      const n = Math.trunc(Number(v));
      return Number.isFinite(n) ? n : 0;
    }
    case 'real': {
      const n = Number(v);
      return Number.isFinite(n) ? n : 0;
    }
    default:
      return String(v);
  }
}

export function normalizeRow(table, row) {
  const s = SCHEMA[table];
  const out = {};
  for (const [col, type] of Object.entries(s.columns)) {
    out[col] = coerce(type, row[col], s.defaults[col]);
  }
  return out;
}

function emptyTables() {
  const t = {};
  for (const name of Object.keys(SCHEMA)) t[name] = [];
  return t;
}

// ---------------------------------------------------------------- load / save

/** 舊版的兩大包 → 一表一個 key（只做一次）。先刪舊的再寫：兩份同時在會超過容量 */
function migrateBlobs(ls) {
  const old = Object.values(OLD_KEYS).map((k) => JSON.parse(ls.getItem(k) || 'null'));
  if (!old.some(Boolean)) return;
  for (const k of Object.values(OLD_KEYS)) ls.removeItem(k);
  for (const blob of old) for (const [name, rows] of Object.entries(blob ?? {})) {
    if (SCHEMA[name] && Array.isArray(rows) && ls.getItem(tableKey(name)) == null) ls.setItem(tableKey(name), JSON.stringify(rows));
  }
}

export function load() {
  tables = emptyTables();
  pending = {};
  uploading = {};
  const ls = storage();
  if (!ls) return;
  try {
    migrateBlobs(ls);
    for (const name of Object.keys(SCHEMA)) {
      const raw = ls.getItem(tableKey(name));
      sizes[name] = raw?.length ?? 0;
      const src = JSON.parse(raw || 'null');
      if (Array.isArray(src)) tables[name] = src;
    }
    const p = JSON.parse(ls.getItem(PENDING_KEY) || '{}');
    for (const [name, v] of Object.entries(p)) {
      if (!SCHEMA[name]) continue;
      pending[name] = { up: new Set(v.up || []), del: new Set(v.del || []) };
    }
  } catch (e) {
    console.error('db load failed', e);
  }
}

// Only the tables that changed are rewritten.
const dirty = new Set(); // 表名 | 'pending'
const sizes = {}; // 表名 → 存的字數（storedBytes 用，不用每次把整張表讀出來）
const everything = () => [...Object.keys(SCHEMA), 'pending'];
let saveTimer = null;
function scheduleSave(...what) {
  for (const w of what) dirty.add(w);
  if (saveTimer) return;
  saveTimer = setTimeout(() => { saveTimer = null; saveNow(); }, 50);
}

function tablesWhere(synced) {
  const out = {};
  for (const name of Object.keys(SCHEMA)) if (SCHEMA[name].synced === synced) out[name] = tables[name];
  return out;
}

export function saveNow() {
  const ls = storage();
  if (!ls) return;
  for (const name of dirty) {
    if (!SCHEMA[name]) continue;
    try {
      const json = JSON.stringify(tables[name]);
      ls.setItem(tableKey(name), json);
      sizes[name] = json.length;
    } catch (e) {
      // 快取可以重建，存不進去就丟掉；synced 的表存不進去只能報錯（試算表上還有）
      if (!SCHEMA[name].synced) { try { ls.removeItem(tableKey(name)); sizes[name] = 0; } catch { /* ignore */ } } else console.error('db save failed', name, e);
    }
  }
  try {
    if (dirty.has('pending')) {
      const p = {};
      for (const [name, v] of Object.entries(Object.keys(uploading).length ? withKeys(pending, uploading) : pending)) {
        if (v.up.size || v.del.size) p[name] = { up: [...v.up], del: [...v.del] };
      }
      ls.setItem(PENDING_KEY, JSON.stringify(p));
    }
  } catch (e) {
    console.error('db save failed', e);
  }
  dirty.clear();
}

/** Approximate bytes this device's records take in localStorage (UTF-16). */
export function storedBytes() {
  return Object.keys(SCHEMA).filter((n) => SCHEMA[n].synced).reduce((n, name) => n + (sizes[name] ?? 0) * 2, 0);
}

// Listeners hear about each changed table once per task, not once per row.
const changedTables = new Set();
function notify(table) {
  if (!changedTables.size) {
    queueMicrotask(() => {
      const names = [...changedTables];
      changedTables.clear();
      for (const t of names) for (const fn of listeners) fn(t);
    });
  }
  changedTables.add(table);
}

function markChanged(table, key, deleted) {
  // Local caches are nobody's business but this device's.
  if (!SCHEMA[table].synced) { scheduleSave(table); return; }
  scheduleSave(table, 'pending');
  const p = (pending[table] ||= { up: new Set(), del: new Set() });
  if (deleted) { p.up.delete(key); p.del.add(key); } else { p.del.delete(key); p.up.add(key); }
  notify(table);
}

/** Subscribe to local changes (used by the sync scheduler). */
export function onChange(fn) {
  listeners.add(fn);
  return () => listeners.delete(fn);
}

// ---------------------------------------------------------------- queries

/** All rows of a table (shallow copies, safe to mutate). */
export function all(table) {
  return tables[table].map((r) => ({ ...r }));
}

/** How many rows a table has (no copying). */
export function count(table) {
  return tables[table].length;
}

/** Rows matching a predicate (copies). */
export function where(table, pred) {
  return tables[table].filter(pred).map((r) => ({ ...r }));
}

export function get(table, id) {
  const n = Number(id);
  const r = tables[table].find((x) => x.id === n);
  return r ? { ...r } : null;
}

export function findBy(table, field, value) {
  const r = tables[table].find((x) => x[field] === value);
  return r ? { ...r } : null;
}

function nextId(table) {
  // Time-based so two devices adding rows offline do not collide; always above
  // the current max so imported small integer ids keep sorting first.
  let max = 0;
  for (const r of tables[table]) if (r.id > max) max = r.id;
  const t = Date.now() * 10 + Math.floor(Math.random() * 10);
  return Math.max(max + 1, t);
}

/** Insert a row; fills id/created_at/defaults. Returns the stored copy. */
export function insert(table, row) {
  const s = SCHEMA[table];
  const r = normalizeRow(table, row);
  if ('id' in s.columns && !row.id) r.id = nextId(table);
  if ('created_at' in s.columns && !row.created_at) r.created_at = nowSQL();
  tables[table].push(r);
  markChanged(table, rowKey(table, r), false);
  return { ...r };
}

/** Patch the row with this id. Returns the updated copy, or null if missing. */
export function update(table, id, patch) {
  const n = Number(id);
  const i = tables[table].findIndex((x) => x.id === n);
  if (i < 0) return null;
  return replaceAt(table, i, { ...tables[table][i], ...patch });
}

/** Patch every row matching pred. Returns the number of rows changed. */
export function updateWhere(table, pred, patch) {
  let n = 0;
  tables[table].forEach((r, i) => {
    if (!pred(r)) return;
    replaceAt(table, i, { ...r, ...patch });
    n++;
  });
  return n;
}

function replaceAt(table, i, row) {
  const before = tables[table][i];
  const r = normalizeRow(table, row);
  const oldKey = rowKey(table, before);
  const newKey = rowKey(table, r);
  tables[table][i] = r;
  if (JSON.stringify(before) !== JSON.stringify(r)) {
    if (oldKey !== newKey) markChanged(table, oldKey, true);
    markChanged(table, newKey, false);
  }
  return { ...r };
}

/** Insert or replace by the table's identity key (settings: key). */
export function upsert(table, row) {
  const key = rowKey(table, normalizeRow(table, row));
  const i = tables[table].findIndex((x) => rowKey(table, x) === key);
  if (i < 0) return insert(table, row);
  const existing = tables[table][i];
  return replaceAt(table, i, { ...existing, ...row, id: existing.id ?? row.id });
}

export function remove(table, id) {
  const n = Number(id);
  return removeWhere(table, (x) => x.id === n);
}

export function removeWhere(table, pred) {
  const keep = [];
  let n = 0;
  for (const r of tables[table]) {
    if (pred(r)) { n++; markChanged(table, rowKey(table, r), true); } else keep.push(r);
  }
  tables[table] = keep;
  return n;
}

// ---------------------------------------------------------------- transactions

/**
 * Run fn atomically: if it throws (or rejects), every table is restored.
 */
export async function transaction(fn) {
  // Rows are never mutated in place (every write stores a new object), so
  // copying the arrays is a complete snapshot.
  const snapT = {};
  for (const [k, v] of Object.entries(tables)) snapT[k] = v.slice();
  const snapP = {};
  for (const [k, v] of Object.entries(pending)) snapP[k] = { up: new Set(v.up), del: new Set(v.del) };
  try {
    return await fn();
  } catch (e) {
    tables = snapT;
    pending = snapP;
    scheduleSave(...everything());
    throw e;
  }
}

// ---------------------------------------------------------------- settings

/** A setting's stored value; when unset, its default (or ''). */
export function getSetting(key) {
  const r = tables.settings.find((x) => x.key === key);
  return r ? r.value : (SETTING_DEFAULTS[key] ?? '');
}

export function setSetting(key, value) {
  upsert('settings', { key, value: String(value) });
}

/** Every setting (defaults for the unset ones). */
export function allSettings() {
  const out = { ...SETTING_DEFAULTS };
  for (const r of tables.settings) out[r.key] = r.value;
  return out;
}

// ---------------------------------------------------------------- sync support

/** Take the set of changed keys (moves them out of pending). */
export function takePending() {
  uploading = pending;
  pending = {};
  return uploading;
}

/** The sync wrote everything it took. */
export function settlePending() {
  uploading = {};
  scheduleSave('pending');
}

/** Put keys back after a failed sync. */
export function restorePending() {
  pending = withKeys(pending, uploading);
  uploading = {};
  scheduleSave('pending');
}

/** `later` plus the keys of `earlier`; for a key in both, `later` says what happened to it. */
function withKeys(later, earlier) {
  const out = {};
  for (const name of new Set([...Object.keys(earlier), ...Object.keys(later)])) {
    const { up = [], del = [] } = later[name] ?? {};
    const cur = (out[name] = { up: new Set(up), del: new Set(del) });
    for (const k of earlier[name]?.up ?? []) if (!cur.del.has(k)) cur.up.add(k);
    for (const k of earlier[name]?.del ?? []) if (!cur.up.has(k)) cur.del.add(k);
  }
  return out;
}

export function hasPending() {
  return Object.values(pending).some((v) => v.up.size || v.del.size);
}

export function pendingCount() {
  return Object.values(pending).reduce((n, v) => n + v.up.size + v.del.size, 0);
}

/** Mark every synced row as changed (first push to a new sheet, after import). */
export function markAllPending() {
  for (const name of SYNCED_TABLES) {
    for (const r of tables[name]) markChanged(name, rowKey(name, r), false);
  }
}

/**
 * Merge sheet rows with local edits.
 *   remote: rows read from the sheet
 *   taken:  keys this sync is pushing (from takePending)
 *   live:   keys changed since the sync started (still in pending)
 * Replaces the local table with remote + taken edits + live edits. Returns
 * { toWrite: remote + taken edits, remoteDirty: toWrite differs from the sheet,
 *   localChanged: the local table's contents changed }.
 */
export function mergeTable(table, remote, taken) {
  const key = (r) => rowKey(table, r);
  const before = tables[table];
  const localByKey = new Map(before.map((r) => [key(r), r]));
  const remoteByKey = new Map(remote.map((r) => { const n = normalizeRow(table, r); return [key(n), n]; }));
  const merged = new Map(remoteByKey);
  const apply = (p) => {
    if (!p) return;
    for (const k of p.del) merged.delete(k);
    for (const k of p.up) {
      const r = localByKey.get(k);
      if (r) merged.set(k, r); else merged.delete(k);
    }
  };
  apply(taken);
  const toWrite = [...merged.values()];
  apply(pending[table]);
  tables[table] = [...merged.values()];
  const same = (a, b) => a === b || (!!a && !!b && JSON.stringify(a) === JSON.stringify(b));
  const remoteDirty = toWrite.length !== remote.length || toWrite.some((r) => !same(r, remoteByKey.get(key(r))));
  const localChanged = tables[table].length !== before.length || tables[table].some((r) => !same(r, localByKey.get(key(r))));
  if (localChanged) scheduleSave(table);
  return { toWrite, remoteDirty, localChanged };
}

/** Wipe everything on this device (sign-out / switch account). */
export function clearLocal() {
  tables = emptyTables();
  pending = {};
  uploading = {};
  scheduleSave(...everything());
  saveNow();
}

/** For tests: replace state directly. */
export function _reset(data = {}) {
  tables = emptyTables();
  pending = {};
  uploading = {};
  for (const [k, v] of Object.entries(data)) tables[k] = v.map((r) => normalizeRow(k, r));
}

// ---------------------------------------------------------------- backup

/** Every synced table, for a JSON backup. */
export function exportAll() {
  const { pending_log: _queued, ...tables } = tablesWhere(true); // 排隊中的紀錄不放：匯入舊備份會再送一次
  return { format: `${APP_ID}-backup`, version: 1, exported_at: nowSQL(), tables };
}

/** Replace every synced table with a backup's contents (everything becomes pending). */
export function replaceAll(backup) {
  const src = backup?.tables;
  if (backup?.format !== `${APP_ID}-backup` || !src) throw new Error('不是這個系統的備份檔');
  for (const name of SYNCED_TABLES) {
    for (const r of tables[name]) markChanged(name, rowKey(name, r), true);
    tables[name] = Array.isArray(src[name]) ? src[name].map((r) => normalizeRow(name, r)) : [];
    for (const r of tables[name]) markChanged(name, rowKey(name, r), false);
  }
}
