// 欄位定義（formModal 的 fields）的共用規則：表單視窗（ui.js）和你自己的資料規則都用這裡，
// 才不會「畫面上藏起來」和「資料上算不算」各寫一套。純函式、不碰畫面，測試在 test/core.test.mjs。

const val = (values, k) => values[k] ?? '';

/** 這一欄要不要出現。showIf：{ 欄位: [值] } 全部符合才出現；hideIf：{ 欄位: [值] } 符合任一就藏起來 */
export function fieldVisible(field, values) {
  if (field.showIf && !Object.entries(field.showIf).every(([k, vals]) => vals.includes(val(values, k)))) return false;
  if (field.hideIf && Object.entries(field.hideIf).some(([k, vals]) => vals.includes(val(values, k)))) return false;
  return true;
}

/** 這一欄的標題。labelIf：{ 欄位: { 值: 換成的標題 } }（只看一個欄位），沒對到就是 label */
export function fieldLabel(field, values) {
  const [k, labels] = Object.entries(field.labelIf ?? {})[0] ?? [];
  return (k && labels[val(values, k)]) || field.label;
}
