// 日期、時間的小工具（純函式、不碰畫面）：試算表上的時間都當台灣時間（+8），不管瀏覽器在哪個時區。

export const pad = (n) => String(n).padStart(2, '0');

/**
 * 日期 → 'YYYY-MM-DD'。認得 2026-12-15、2026/12/15、2026年12月15日、12/15（今年）、後面接時間的也可以。
 * 認不得就原樣回傳（不丟掉）。
 */
export function normDate(s, today = '') {
  const t = String(s ?? '').trim();
  if (!t) return '';
  let m = t.match(/^(\d{4})\s*[-/.年]\s*(\d{1,2})\s*[-/.月]\s*(\d{1,2})/);
  if (m) return `${m[1]}-${pad(m[2])}-${pad(m[3])}`;
  m = t.match(/^(\d{1,2})\s*[/月]\s*(\d{1,2})(?!\d)/);
  if (m && today) return `${today.slice(0, 4)}-${pad(m[1])}-${pad(m[2])}`;
  return t;
}

export const isDate = (s) => /^\d{4}-\d{2}-\d{2}$/.test(s);

/** 撈取時間 → 'YYYY-MM-DD HH:MM'（沒寫時間當 00:00）。認不得回傳 '' */
export function normRun(s, today = '') {
  const day = normDate(s, today);
  if (!isDate(day)) return '';
  const t = String(s).match(/(\d{1,2}):(\d{2})/);
  return `${day} ${t ? `${pad(t[1])}:${t[2]}` : '00:00'}`;
}
/** 撈取時間（'YYYY-MM-DD HH:MM'，台灣時間）→ 毫秒。照台灣時間算，不管瀏覽器在哪個時區 */
export const runTime = (run) => Date.parse(`${run.replace(' ', 'T')}+08:00`);
/** '2026-12-18 22:15' → '12/18 22:15'、'2026-12-18' → '12/18'（畫面上的短日期） */
export const shortAt = (at) => String(at ?? '').replace(/^\d{4}-(\d\d)-(\d\d)/, '$1/$2');

/** 同一次撈取：AI agent 一頁一頁寫，撈取時間可能差幾分鐘。這麼多分鐘內的都算同一次 */
export const RUN_GAP_MS = 30 * 60000;

/** day（'YYYY-MM-DD'）加 n 天（負的往前） */
/** 'YYYY-MM-DD' 到 'YYYY-MM-DD' 差幾天（同一天 0） */
export const daysBetween = (from, to) => Math.round((Date.parse(to) - Date.parse(from)) / 86400000);
export const shiftDay = (day, n) => new Date(Date.parse(`${day}T00:00:00Z`) + n * 86400000).toISOString().slice(0, 10);

/** 'YYYY-MM-DD HH:MM:SS'（UTC，db.nowSQL）→ 'YYYY-MM-DD HH:MM' 當地時間（預設台灣 +8） */
export function localTime(utc, offsetMinutes = 480) {
  const t = Date.parse(`${String(utc).replace(' ', 'T')}Z`);
  if (Number.isNaN(t)) return String(utc ?? '');
  return new Date(t + offsetMinutes * 60000).toISOString().slice(0, 16).replace('T', ' ');
}

/** 現在（或 d）的台灣時間 'YYYY-MM-DD HH:MM'：撈取時間的格式，跟 AI agent 寫的一樣 */
export const twTime = (d = new Date()) => localTime(d.toISOString().slice(0, 19).replace('T', ' '));
