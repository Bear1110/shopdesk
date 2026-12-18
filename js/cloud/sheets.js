// Google Sheets / Drive REST calls. One spreadsheet, one tab per synced table.
//
// Tabs are found by fixed sheetId, so a renamed tab keeps working. Columns are
// matched by header name, so reordering columns in the sheet is safe; columns
// the sheet lacks are appended on the right.

import { APP_PROPERTY, APP_NAME, SPREADSHEET_TITLE, EXTRA_TABS, LOG_TABS } from '../config.js';
import { SCHEMA, SYNCED_TABLES, RETIRED_SHEET_IDS } from '../db.js';
import { HEADER_ROW, hasData } from '../sheet.js';

const SHEETS = 'https://sheets.googleapis.com/v4/spreadsheets';
const DRIVE = 'https://www.googleapis.com/drive/v3/files';

// 分頁編號寫在 SCHEMA[table].sheetId（只能新增、不能改號）
export const SHEET_IDS = Object.fromEntries(SYNCED_TABLES.map((t) => [t, SCHEMA[t].sheetId]));
{
  const used = Object.values(SHEET_IDS);
  if (used.some((id) => !(id > 0))) throw new Error('每張 synced 的表都要有 sheetId');
  if (new Set(used).size !== used.length) throw new Error('sheetId 重複了');
  for (const id of used) if (RETIRED_SHEET_IDS.includes(id)) throw new Error(`sheetId ${id} 已經停用，請換一個新的`);
  for (const t of LOG_TABS) if (used.includes(t.sheetId)) throw new Error(`「${t.title}」分頁的 sheetId 跟資料表重複了`);
}

/** 「訂單紀錄」每次同步讀最後幾列：約一個半月（AI agent 大約每小時撈一次、沒出貨的每次都會再寫一遍，實際一天約 80 多列）。
 * 存在瀏覽器裡（一列約 375 字，4000 列約 150 萬字，跟照片上限一樣大），不能再調大。要比 order-state.js 的 voidDays（60 天）短 */
export const TAIL_ROWS = 4000;

// A cell holds at most 50,000 characters.
const MAX_CELL = 49000;

export class ApiError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

async function api(token, url, { method = 'GET', body } = {}) {
  const res = await fetch(url, {
    method,
    headers: {
      Authorization: `Bearer ${token}`,
      ...(body ? { 'Content-Type': 'application/json' } : {}),
    },
    body: body ? JSON.stringify(body) : undefined,
  });
  if (!res.ok) {
    let msg = res.statusText;
    try { msg = (await res.json()).error?.message || msg; } catch { /* ignore */ }
    throw new ApiError(res.status, msg);
  }
  return res.status === 204 ? null : res.json();
}

const quoteTitle = (title) => `'${title.replace(/'/g, "''")}'`;
const rangeOf = (title, a1 = '') => quoteTitle(title) + (a1 ? `!${a1}` : '');
/** 新內容比舊的短：要清掉的整列（只清原本有資料的列：超過表格範圍的 range 會被拒絕） */
const tailClear = (range, rows, oldRows) => (oldRows > rows ? [range(`${rows + 1}:${oldRows}`)] : []);

const columnsOf = (table) => Object.keys(SCHEMA[table].columns);

export async function fetchEmail(token) {
  const info = await api(token, 'https://www.googleapis.com/oauth2/v3/userinfo');
  return info.email;
}

const FILE_FIELDS = 'id,name,modifiedTime,ownedByMe,owners(displayName,emailAddress),appProperties';

const fileInfo = (f) => ({
  id: f.id,
  name: f.name,
  modifiedTime: f.modifiedTime,
  mine: !!f.ownedByMe,
  owner: f.owners?.[0]?.displayName || f.owners?.[0]?.emailAddress || '',
  marked: f.appProperties?.[APP_PROPERTY.key] === APP_PROPERTY.value, // 有沒有這個網站的標記
});

async function getFileInfo(token, id) {
  return fileInfo(await api(token, `${DRIVE}/${id}?fields=${encodeURIComponent(FILE_FIELDS)}&supportsAllDrives=true`));
}

/**
 * SHEET_MODE 'pick'：這個網站看得到的試算表，新的在前。網站建立的（有 APP_PROPERTY 標記），
 * 加上用檔案選擇器選過一次的（選的時候會補上標記）。
 */
export async function listSpreadsheets(token) {
  const q = `appProperties has { key='${APP_PROPERTY.key}' and value='${APP_PROPERTY.value}' } and trashed = false`;
  const url = `${DRIVE}?q=${encodeURIComponent(q)}&fields=${encodeURIComponent(`files(${FILE_FIELDS})`)}&orderBy=modifiedTime desc&includeItemsFromAllDrives=true&supportsAllDrives=true`;
  const { files } = await api(token, url);
  return files.map(fileInfo);
}

/** SHEET_MODE 'own'：網站建立的那一份（有好幾份就用最新的） */
async function findSpreadsheet(token) {
  return (await listSpreadsheets(token))[0]?.id ?? null;
}

const headerRow = (values) => ({
  values: values.map((v) => ({ userEnteredValue: { stringValue: v }, userEnteredFormat: { textFormat: { bold: true } } })),
});

function tabSpec(table) {
  return {
    properties: { sheetId: SHEET_IDS[table], title: table, gridProperties: { frozenRowCount: 1 } },
    data: [{ startRow: 0, startColumn: 0, rowData: [headerRow(columnsOf(table))] }],
  };
}

/** SCHEMA 以外的分頁（config.js 的 EXTRA_TABS）的屬性：放最前面 */
const extraProps = (tab, index, title = tab.title) => ({ sheetId: tab.sheetId, title, index, gridProperties: { frozenRowCount: 1 } });
const extraHeader = (tab) => headerRow(tab.header ?? HEADER_ROW);

async function createSpreadsheet(token) {
  const sheet = await api(token, SHEETS, {
    method: 'POST',
    body: {
      properties: { title: SPREADSHEET_TITLE, locale: 'zh_TW', timeZone: 'Asia/Taipei' },
      sheets: [...EXTRA_TABS.map((t, i) => ({ properties: extraProps(t, i), data: [{ startRow: 0, startColumn: 0, rowData: [extraHeader(t)] }] })), ...SYNCED_TABLES.map(tabSpec)],
    },
  });
  await api(token, `${DRIVE}/${sheet.spreadsheetId}`, {
    method: 'PATCH',
    body: { appProperties: { [APP_PROPERTY.key]: APP_PROPERTY.value } },
  });
  return sheet.spreadsheetId;
}

/** Spreadsheet serial date (days since 1899-12-30) → YYYY-MM-DD. */
function serialToDate(n) {
  return new Date(Date.UTC(1899, 11, 30) + Math.round(n) * 86400000).toISOString().slice(0, 10);
}

function cellToValue(type, col, v) {
  if (v === undefined || v === null) return undefined;
  if (v === '') return type === 'text' ? '' : undefined;
  // Someone typed a date into the sheet: Sheets turned it into a serial number.
  if (type === 'text' && typeof v === 'number' && /(^|_)date$/.test(col)) return serialToDate(v);
  if (type === 'text') return String(v);
  return v;
}

function valueToCell(v) {
  if (v === null || v === undefined) return '';
  if (typeof v === 'string' && v.length > MAX_CELL) return v.slice(0, MAX_CELL) + '…(truncated)';
  return v;
}

export class Spreadsheet {
  constructor(id, titles, info = null) {
    this.id = id;
    this.info = info; // { name, owner, mine, modifiedTime }（SHEET_MODE 'pick' 才有）
    this.titles = titles; // sheetId -> title
    this.headers = {}; // table -> [header names] as last read
    this.rows = {}; // table -> rows holding data (header included), as last read
  }

  get url() {
    return `https://docs.google.com/spreadsheets/d/${this.id}/edit`;
  }

  range(table, a1 = '') {
    return rangeOf(this.titles[SHEET_IDS[table]], a1);
  }

  /** Add tabs that are missing (older sheet, or a tab the user deleted). Returns true if any. */
  async ensureTabs(token) {
    const missing = SYNCED_TABLES.filter((t) => !this.titles[SHEET_IDS[t]]);
    const missingExtra = EXTRA_TABS.filter((t) => !this.titles[t.sheetId]);
    if (!missing.length && !missingExtra.length) return false;
    const taken = new Set(Object.values(this.titles));
    const freeTitle = (title, id) => (taken.has(title) ? `${title}_${id}` : title); // 同名的分頁已經有了（使用者自己建的）
    const requests = missing.map((t) => ({
      addSheet: { properties: { sheetId: SHEET_IDS[t], title: freeTitle(t, SHEET_IDS[t]), gridProperties: { frozenRowCount: 1 } } },
    }));
    for (const tab of missingExtra) { // 舊的表（例如還沒有「訂單紀錄」的）、或使用者刪掉了：補回來，第一列寫好標題
      requests.push({ addSheet: { properties: extraProps(tab, EXTRA_TABS.indexOf(tab), freeTitle(tab.title, tab.sheetId)) } }, {
        updateCells: { start: { sheetId: tab.sheetId, rowIndex: 0, columnIndex: 0 }, rows: [extraHeader(tab)], fields: 'userEnteredValue,userEnteredFormat.textFormat.bold' },
      });
    }
    await api(token, `${SHEETS}/${this.id}:batchUpdate`, { method: 'POST', body: { requests } });
    this.titles = await getSheetTitles(token, this.id);
    return true;
  }

  /** EXTRA_TABS 的分頁現在的名稱（使用者可能改過）和直接打開那個分頁的網址 */
  tabLink(tab) {
    return { title: this.titles[tab.sheetId] ?? tab.title, url: `${this.url}#gid=${tab.sheetId}` };
  }

  /** EXTRA_TABS 某個分頁的範圍（同 range()，但用分頁物件） */
  tabRange(tab, a1 = '') {
    return rangeOf(this.tabLink(tab).title, a1);
  }

  /** 接在 EXTRA_TABS 某個分頁的最下面（不動上面的資料）。rows：二維陣列 */
  async appendRows(token, tab, rows) {
    if (!rows.length) return;
    await api(token, `${SHEETS}/${this.id}/values/${encodeURIComponent(this.tabRange(tab))}:append?valueInputOption=RAW&insertDataOption=INSERT_ROWS`, { method: 'POST', body: { values: rows } });
  }

  /**
   * 讀分頁的第一列（標題）＋最後 n 列（「訂單紀錄」一直往下加，不整份讀，讀的量不會越來越大）。分頁不見了回傳 null。
   * 先問分頁有幾列（格子數，可能比資料多：新的分頁預設 1000 列空的），從最後往前讀一段；那段大多是空的就再往前一段。
   * 數字讀原始值（12 位數的選項ID 被顯示成 2.06912E+11 也不受影響），日期讀成畫面上的文字（不會變成序號）。
   */
  async readTail(token, tab, n = TAIL_ROWS) {
    if (!this.titles[tab.sheetId]) return null;
    const meta = await api(token, `${SHEETS}/${this.id}?fields=sheets.properties(sheetId,gridProperties.rowCount)`);
    let end = meta.sheets?.find((x) => x.properties.sheetId === tab.sheetId)?.properties.gridProperties?.rowCount ?? 1;
    const opts = 'valueRenderOption=UNFORMATTED_VALUE&dateTimeRenderOption=FORMATTED_STRING';
    let header = null;
    let rows = [];
    for (let tries = 0; tries < 6 && end >= 2; tries++) {
      const start = Math.max(2, end - n + 1);
      const ranges = [...(header ? [] : [this.tabRange(tab, '1:1')]), this.tabRange(tab, `${start}:${end}`)];
      const data = await api(token, `${SHEETS}/${this.id}/values:batchGet?${ranges.map((r) => `ranges=${encodeURIComponent(r)}`).join('&')}&${opts}`);
      const vr = data.valueRanges ?? [];
      if (!header) header = vr[0]?.values?.[0] ?? [];
      rows = [...(vr.at(-1)?.values ?? []), ...rows];
      if (start <= 2 || rows.filter(hasData).length >= n / 2) break;
      end = start - 1;
    }
    if (!header) { // 分頁只有一列（標題）：迴圈沒讀，單獨讀標題
      const data = await api(token, `${SHEETS}/${this.id}/values/${encodeURIComponent(this.tabRange(tab, '1:1'))}?${opts}`);
      header = data.values?.[0] ?? [];
    }
    return [header, ...rows];
  }

  /** 換掉分頁的第一列（標題）：貼上的清單有分頁沒有的欄位時，加在最右邊 */
  async writeHeader(token, tab, header) {
    await api(token, `${SHEETS}/${this.id}/values/${encodeURIComponent(this.tabRange(tab, 'A1'))}?valueInputOption=RAW`, { method: 'PUT', body: { values: [header] } });
  }

  /** Read every synced tab: { table: [row objects] }. */
  async readAll(token) {
    const ranges = SYNCED_TABLES.map((t) => `ranges=${encodeURIComponent(this.range(t))}`).join('&');
    const data = await api(token, `${SHEETS}/${this.id}/values:batchGet?${ranges}&valueRenderOption=UNFORMATTED_VALUE`);
    const out = {};
    SYNCED_TABLES.forEach((table, i) => {
      const rows = data.valueRanges?.[i]?.values ?? [];
      const headers = (rows[0] ?? []).map((h) => String(h).trim());
      this.headers[table] = headers;
      this.rows[table] = rows.length; // the API drops empty trailing rows: this is the last used row
      const cols = SCHEMA[table].columns;
      out[table] = [];
      for (const row of rows.slice(1)) {
        if (!row.some((c) => c !== '' && c != null)) continue;
        const obj = {};
        headers.forEach((h, j) => {
          if (h in cols) {
            const v = cellToValue(cols[h], h, row[j]);
            if (v !== undefined) obj[h] = v;
          }
        });
        out[table].push(obj);
      }
    });
    return out;
  }

  /**
   * Rewrite whole tabs: { table: rows }. Rows are written over the old ones first
   * and only then is the leftover tail cleared, so a failure midway never leaves
   * a tab empty. Only rows that held data are cleared: a range past the grid is rejected.
   */
  async writeTables(token, byTable) {
    const data = [];
    const clears = [];
    for (const [table, rows] of Object.entries(byTable)) {
      const have = this.headers[table] ?? [];
      const headers = [...have, ...columnsOf(table).filter((c) => !have.includes(c))];
      this.headers[table] = headers;
      const values = [headers, ...rows.map((r) => headers.map((h) => valueToCell(r[h])))];
      data.push({ range: this.range(table, 'A1'), values });
      const old = this.rows[table] ?? 0;
      clears.push(...tailClear((a1) => this.range(table, a1), values.length, old));
    }
    await this.overwrite(token, data, clears);
  }

  /** 先寫 data（[{ range, values }]），成功了才清掉 clears（多出來的舊列）：中途失敗也不會留下空的分頁 */
  async overwrite(token, data, clears) {
    if (!data.length) return;
    await api(token, `${SHEETS}/${this.id}/values:batchUpdate`, {
      method: 'POST',
      body: { valueInputOption: 'RAW', data },
    });
    if (clears.length) await api(token, `${SHEETS}/${this.id}/values:batchClear`, { method: 'POST', body: { ranges: clears } });
  }
}

async function getSheetTitles(token, spreadsheetId) {
  const meta = await api(token, `${SHEETS}/${spreadsheetId}?fields=sheets.properties(sheetId,title)`);
  const titles = {};
  for (const s of meta.sheets) titles[s.properties.sheetId] = s.properties.title;
  return titles;
}

/**
 * Find (or create) the user's spreadsheet. cachedId comes from localStorage and
 * is re-searched when stale. Returns { sheet, created }.
 */
export async function openSpreadsheet(token, { cachedId }) {
  if (cachedId) {
    try {
      const sheet = new Spreadsheet(cachedId, await getSheetTitles(token, cachedId));
      await sheet.ensureTabs(token);
      return { sheet, created: false };
    } catch (e) {
      if (!(e instanceof ApiError) || ![403, 404].includes(e.status)) throw e;
    }
  }
  let id = await findSpreadsheet(token);
  let created = false;
  if (!id) { id = await createSpreadsheet(token); created = true; }
  const sheet = new Spreadsheet(id, await getSheetTitles(token, id));
  await sheet.ensureTabs(token);
  return { sheet, created };
}

// ---------------------------------------------------------------- SHEET_MODE 'pick'

export class NotOurSheetError extends Error {
  constructor() { super(`這份試算表不是「${APP_NAME}」的資料表，請選別份`); }
}

/** 至少有一個同步分頁（靠 sheetId 認）才算是這個網站的表；空的新表也可以（會補上分頁） */
function looksLikeOurs(titles) {
  const ids = Object.keys(titles).map(Number);
  if ([...Object.values(SHEET_IDS), ...LOG_TABS.map((t) => t.sheetId)].some((id) => ids.includes(id))) return true;
  return ids.length === 1 && /^(Sheet|工作表)\s*1$/i.test(Object.values(titles)[0]); // 剛建立、什麼都沒有的表
}

/**
 * 打開使用者選的那一份（檢查過是這個網站的表），補上缺的分頁和 APP_PROPERTY 標記（之後 listSpreadsheets 才找得到）。
 * info：listSpreadsheets 的那一筆，有的話少問一次。
 */
export async function openSpreadsheetById(token, id, info = null) {
  const [titles, file] = await Promise.all([getSheetTitles(token, id), info ?? getFileInfo(token, id)]);
  if (!looksLikeOurs(titles)) throw new NotOurSheetError();
  const sheet = new Spreadsheet(id, titles, file);
  await sheet.ensureTabs(token);
  if (!file.marked) { // 用檔案選擇器選的別份：補上標記，之後清單才找得到（別人的表可能沒權限改，沒關係）
    await api(token, `${DRIVE}/${id}?supportsAllDrives=true`, { method: 'PATCH', body: { appProperties: { [APP_PROPERTY.key]: APP_PROPERTY.value } } }).catch(() => {});
  }
  return sheet;
}

/** 建立一份新的空表 */
export async function newSpreadsheet(token) {
  return openSpreadsheetById(token, await createSpreadsheet(token));
}
