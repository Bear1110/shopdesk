// 補地點（一次填好幾個商品的地點）：商品頁的「一次填地點」、揀貨單「沒寫地點」那段共用。寫入走 stock.fillLocations（每批記一列庫存異動）。

import * as db from './db.js';
import * as stock from './stock.js';
import { formModal, toast, fmt } from './ui.js';
import { listOf } from './lists.js';
import { productLabel } from './inventory.js';

/** 一次最多列幾個商品（太長的表單手機上填不完；存了再開下一批） */
export const MAX_ROWS = 40;

/** 有庫存、沒寫地點的件數：Map 商品 id → 件數 */
export function missingLocation(lots = db.all('lots')) {
  const out = new Map();
  for (const l of lots) if (l.qty > 0 && !l.location) out.set(l.product_id, (out.get(l.product_id) ?? 0) + l.qty);
  return out;
}

/** 打開補地點的表單：ids 照畫面上的順序（沒缺地點的自己跳過）。上面一格「都放同一個地方」：下面空著的用它 */
export function fillLocationsModal(ids, { afterSave = () => {} } = {}) {
  const missing = missingLocation();
  const all = ids.filter((id) => missing.has(id));
  const list = all.slice(0, MAX_ROWS).map((id) => db.get('catalog', id)).filter(Boolean);
  if (!list.length) { toast('都寫好地點了', 'info'); return; }
  const places = listOf('location');
  formModal({
    title: '一次填地點',
    subtitle: `有庫存、還沒寫地點的 ${all.length} 個商品${all.length > list.length ? `（先列前 ${list.length} 個，存了再開下一批）` : ''}。已經寫了地點的批不會動；空著的不填。`,
    fields: [
      { name: 'all', label: '都放在同一個地方？', suggest: places, placeholder: '例：A 倉', hint: '填了的話，下面空著的都用這個。', wide: true },
      ...list.map((p) => ({ name: `p${p.id}`, label: `${productLabel(p)} · ${fmt(missing.get(p.id), 0)} 件`, suggest: places, section: p === list[0] ? '各自的地點' : undefined })),
    ],
    submitLabel: '存地點',
    onSave(v) {
      const n = stock.fillLocations(list.map((p) => ({ product: p, location: v[`p${p.id}`] || v.all })));
      toast(n ? `填好 ${n} 批的地點` : '沒有填地點', n ? 'success' : 'info');
    },
    afterSave,
  });
}
