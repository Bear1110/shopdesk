// 假的「訂單紀錄」分頁：照 AI agent 的寫法（每次撈取把所有待出貨的訂單整份接在最下面）產生。資料全部是假的。
// test/order-log.test.mjs 和 tools/order-volume.mjs（量單量變大時會怎樣）共用。

import { HEADER_ROW } from '../../js/sheet.js';
import { pad } from '../../js/time.js';

const COL = Object.fromEntries(HEADER_ROW.map((h, i) => [h, i]));

/** 固定種子的亂數（每次跑都一樣） */
export function rng(seed = 1) {
  let s = seed >>> 0 || 1;
  return () => { s ^= s << 13; s ^= s >>> 17; s ^= s << 5; return (s >>> 0) / 4294967296; };
}

const at = (day, minutes) => { const d = new Date(Date.parse(`${day}T00:00:00Z`) + minutes * 60000); return `${d.toISOString().slice(0, 10)} ${pad(d.getUTCHours())}:${pad(d.getUTCMinutes())}`; };
const addDays = (day, n) => new Date(Date.parse(`${day}T00:00:00Z`) + n * 86400000).toISOString().slice(0, 10);

/**
 * 產生 days 天的撈取紀錄：回傳 { values（標題＋列）, runs: [{ at, from, to }]（每次撈取寫了哪幾列）, orders }。
 * perDay：一天幾筆新訂單；runsPerDay：一天撈幾次（9 點起平均分）；shops：賣場名稱。
 * perDay、stay 照 2026-12-14～2027-01-02 的實際量調的（一天約 13 筆訂單、約 120 列；一個商品平均被撈到 7 次）。
 * 訂單待出貨 stay 次撈取（[最少, 最多]），中間某次從待處理變已處理；少數會被取消（提早消失）、偶爾漏撈一次又回來。
 * 一次撈取的列分兩頁寫、撈取時間差幾分鐘；某個賣場那次沒有待出貨時寫一列只有撈取時間和賣場的（「撈過、沒有」）
 */
export function fakeLog({ days = 30, perDay = 13, runsPerDay = 10, stay = [2, 12], shops = ['甲店', '乙店', '丙店'], start = '2026-12-01', seed = 7 } = {}) {
  const r = rng(seed);
  const pick = (a) => a[Math.floor(r() * a.length)];
  const rows = [];
  const runs = [];
  const open = []; // 待出貨中的訂單
  const orders = [];
  let n = 0;
  const gap = Math.floor((13 * 60) / runsPerDay); // 09:00 起、一天撈 runsPerDay 次
  for (let d = 0; d < days; d++) {
    const day = addDays(start, d);
    for (let k = 0; k < runsPerDay; k++) {
      const minute = 9 * 60 + k * gap;
      // 這次撈之前進來的新訂單
      const arrivals = Math.round(perDay / runsPerDay + (r() - 0.5) * (perDay / runsPerDay));
      for (let a = 0; a < arrivals; a++) {
        n++;
        const items = Array.from({ length: r() < 0.7 ? 1 : r() < 0.7 ? 2 : 3 }, (_, j) => {
          const p = 1 + Math.floor(r() * 300);
          return { product: `測試商品${p} 大容量補充包 ${'經典款'.repeat(1 + (p % 3))}`, variant: `規格${1 + (p % 5)}`, option_id: String(900000000000 + p * 10 + j), product_id: String(80000000000 + p), price: 99 + (p % 20) * 10, qty: 1 + Math.floor(r() * 2) };
        });
        const runsLeft = stay[0] + Math.floor(r() * (stay[1] - stay[0] + 1));
        const o = { no: `F${day.replace(/-/g, '').slice(2)}${String(n).padStart(6, '0')}`, shop: pick(shops), buyer: `buyer_${n % 97}`, ordered: at(day, minute - Math.floor(r() * gap)), items, left: runsLeft, processAt: Math.floor(runsLeft * (0.3 + r() * 0.5)), seen: 0, cancel: r() < 0.05 };
        open.push(o);
        orders.push(o);
      }
      const from = rows.length;
      const when = at(day, minute);
      for (const shop of shops) {
        const mine = open.filter((o) => o.shop === shop);
        if (!mine.length) { const row = Array(HEADER_ROW.length).fill(''); row[COL['撈取時間']] = when; row[COL['賣場']] = shop; rows.push(row); continue; }
        mine.forEach((o, idx) => {
          if (r() < 0.02) return; // 漏撈一次
          const page2 = idx >= 10; // 第二頁晚幾分鐘
          for (const it of o.items) {
            const row = Array(HEADER_ROW.length).fill('');
            Object.assign(row, {
              [COL['撈取時間']]: page2 ? at(day, minute + 3) : when, [COL['訂單編號']]: o.no, [COL['下單時間']]: o.ordered, [COL['最晚出貨日']]: addDays(o.ordered.slice(0, 10), 2),
              [COL['買家帳號']]: o.buyer, [COL['物流方式']]: pick(['7-ELEVEN', '全家', '蝦皮店到店', '黑貓宅急便']), [COL['商品名稱']]: it.product, [COL['規格']]: it.variant,
              [COL['數量']]: it.qty, [COL['單價']]: it.price, [COL['小計']]: it.price * it.qty, [COL['商品ID']]: it.product_id, [COL['選項ID']]: it.option_id,
              [COL['商品圖片']]: `https://down-tw.img.susercontent.com/file/tw-11134207-7r98o-${it.option_id}abcdefghij_tn`,
              [COL['買家備註']]: o.no.endsWith('7') ? '請幫我包好一點，謝謝' : '', [COL['付款方式']]: pick(['貨到付款', '信用卡', 'ShopeePay']),
              [COL['買家實付']]: o.items.reduce((t, x) => t + x.price * x.qty, 0) + 60, [COL['賣場']]: o.shop,
              [COL['狀態']]: o.seen >= o.processAt ? '已處理' : '待處理', [COL['訂單連結']]: `https://seller.shopee.tw/portal/sale/order/${o.no}`,
            });
            rows.push(row);
          }
        });
      }
      runs.push({ at: when, from, to: rows.length });
      for (const o of open) { o.seen++; o.left--; if (o.cancel && o.seen > 2) o.left = 0; }
      for (let i = open.length - 1; i >= 0; i--) if (open[i].left <= 0) open.splice(i, 1);
    }
  }
  return { values: [HEADER_ROW, ...rows], runs, orders };
}
