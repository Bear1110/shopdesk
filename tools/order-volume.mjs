// 單量變大時會怎樣：用假的訂單紀錄（test/helpers/fake-orders.mjs，照 2026-12 的實際量調的）量現在、3 倍、10 倍。
//   node tools/order-volume.mjs
// 量的是：試算表一天長幾列、4000 列（TAIL_ROWS）涵蓋幾天、瀏覽器存多少字（以前原樣存 vs 現在壓縮接起來）、試算表一年長多少格。

import { fakeLog } from '../test/helpers/fake-orders.mjs';
import { mergeTail, KEEP_DAYS, MAX_CHARS } from '../js/order-log.js';
import { parseSheet, HEADER_ROW } from '../js/sheet.js';
import { TAIL_ROWS } from '../js/archive-sync.js';

const DAYS = 70; // 比 KEEP_DAYS 長，看得到穩定下來的大小
const SCALES = [1, 3, 10];
const fmt = (n) => Math.round(n).toLocaleString('en-US');
const daysOf = (values) => {
  const d = values.slice(1).map((r) => String(r[0]).slice(0, 10)).filter(Boolean).sort();
  return d.length ? (Date.parse(d.at(-1)) - Date.parse(d[0])) / 86400000 + 1 : 0;
};

console.log(`TAIL_ROWS ${TAIL_ROWS}、KEEP_DAYS ${KEEP_DAYS}、MAX_CHARS ${fmt(MAX_CHARS)}；每種跑 ${DAYS} 天、一天撈 10 次、每撈 5 次同步一次\n`);
for (const x of SCALES) {
  const t0 = Date.now();
  const log = fakeLog({ days: DAYS, perDay: 13 * x, seed: 42 });
  const rows = log.values.length - 1;
  const perDay = rows / DAYS;
  const rawTail = [HEADER_ROW, ...log.values.slice(-TAIL_ROWS)];
  let box = null;
  let worst = 0;
  for (let k = 4; k < log.runs.length; k += 5) {
    const end = log.runs[k].to + 1;
    const tail = [log.values[0], ...log.values.slice(Math.max(1, end - TAIL_ROWS), end)];
    const s = Date.now();
    const m = mergeTail(box, tail, { today: String(tail.at(-1)[0]).slice(0, 10) });
    worst = Math.max(worst, Date.now() - s);
    box = { values: m.values, seam: m.seam, cols: m.cols };
  }
  const today = String(log.values.at(-1)[0]).slice(0, 10);
  const p = parseSheet(box.values, { today });
  const orderDays = p.past.map((o) => o.last.slice(0, 10)).sort();
  console.log(`■ ${x} 倍（一天約 ${fmt(13 * x)} 筆訂單）`);
  console.log(`  試算表：一天 ${fmt(perDay)} 列（${fmt(perDay * HEADER_ROW.length)} 格），一年 ${fmt(perDay * 365)} 列、${fmt(perDay * 365 * HEADER_ROW.length)} 格（一份試算表上限 1,000 萬格）`);
  console.log(`  以前：讀最後 ${TAIL_ROWS} 列原樣存，涵蓋 ${daysOf(rawTail).toFixed(1)} 天，瀏覽器 ${fmt(JSON.stringify(rawTail).length)} 字`);
  console.log(`  現在：壓縮接起來 ${fmt(box.values.length - 1)} 列，看得到最後撈到在 ${orderDays[0]}～${today} 的訂單（${((Date.parse(today) - Date.parse(orderDays[0])) / 86400000 + 1).toFixed(0)} 天），瀏覽器 ${fmt(JSON.stringify(box.values).length)} 字；一次同步最久 ${worst} ms（這台電腦）`);
  console.log(`  （跑了 ${((Date.now() - t0) / 1000).toFixed(1)} 秒）\n`);
}
