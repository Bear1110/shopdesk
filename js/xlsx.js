// xlsx（Excel 檔）→ 二維陣列，跟 sheet.parseDelimited（csv、貼上的表格）配成一對。純函式，測試在 test/shopee-file.test.mjs。
// xlsx 是 zip 裡的 XML：自己解 zip（瀏覽器、Node 內建的 DecompressionStream），只讀儲存格的值（公式、格式不管）。不加套件。

/** zip 檔開頭是 PK：用內容判斷是不是 xlsx，不看副檔名 */
export const isZip = (bytes) => bytes[0] === 0x50 && bytes[1] === 0x4b;


const xmlText = (s) => s.replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&apos;/g, "'")
  .replace(/&#x([0-9a-f]+);/gi, (_, h) => String.fromCodePoint(parseInt(h, 16))).replace(/&#(\d+);/g, (_, d) => String.fromCodePoint(Number(d))).replace(/&amp;/g, '&');
const joinT = (xml) => [...xml.matchAll(/<t(?:\s[^>]*)?>([\s\S]*?)<\/t>/g)].map((m) => xmlText(m[1])).join('');

/** zip 檔 → { 檔名: Uint8Array }（只解 names 裡的）。壓縮用瀏覽器／Node 內建的 DecompressionStream */
async function unzip(bytes, names) {
  const v = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let eocd = -1;
  for (let i = bytes.length - 22; i >= Math.max(0, bytes.length - 65557); i--) if (v.getUint32(i, true) === 0x06054b50) { eocd = i; break; }
  if (eocd < 0) throw new Error('檔案壞了：不是完整的 xlsx。');
  const count = v.getUint16(eocd + 10, true);
  let p = v.getUint32(eocd + 16, true);
  const out = {};
  const dec = new TextDecoder();
  for (let n = 0; n < count; n++) {
    if (v.getUint32(p, true) !== 0x02014b50) break;
    const method = v.getUint16(p + 10, true);
    const size = v.getUint32(p + 20, true);
    const nameLen = v.getUint16(p + 28, true);
    const extraLen = v.getUint16(p + 30, true);
    const commentLen = v.getUint16(p + 32, true);
    const local = v.getUint32(p + 42, true);
    const name = dec.decode(bytes.subarray(p + 46, p + 46 + nameLen));
    p += 46 + nameLen + extraLen + commentLen;
    if (!names(name)) continue;
    const start = local + 30 + v.getUint16(local + 26, true) + v.getUint16(local + 28, true);
    const raw = bytes.subarray(start, start + size);
    if (method === 0) out[name] = raw;
    else if (method === 8) out[name] = new Uint8Array(await new Response(new Blob([raw]).stream().pipeThrough(new DecompressionStream('deflate-raw'))).arrayBuffer());
    else throw new Error('看不懂這個 xlsx 的壓縮方式，請改下載 csv。');
  }
  return out;
}

/** 欄名（A、B、AA）→ 0 起算 */
const colIndex = (ref) => [...ref.replace(/\d+/g, '')].reduce((n, ch) => n * 26 + ch.charCodeAt(0) - 64, 0) - 1;

/** 工作表 XML → 二維陣列（值都是文字） */
function sheetRows(xml, shared) {
  const rows = [];
  for (const m of xml.matchAll(/<row\b([^>]*?)(?:\/>|>([\s\S]*?)<\/row>)/g)) {
    const r = Number(m[1].match(/\br="(\d+)"/)?.[1] ?? rows.length + 1) - 1;
    const row = [];
    for (const c of (m[2] ?? '').matchAll(/<c\b([^>]*?)(?:\/>|>([\s\S]*?)<\/c>)/g)) {
      const attrs = c[1];
      const ref = attrs.match(/\br="([A-Z]+\d*)"/)?.[1];
      const i = ref ? colIndex(ref) : row.length;
      const type = attrs.match(/\bt="([^"]+)"/)?.[1];
      const body = c[2] ?? '';
      const v = body.match(/<v>([\s\S]*?)<\/v>/)?.[1];
      row[i] = type === 's' ? shared[Number(v)] ?? '' : type === 'inlineStr' ? joinT(body) : v != null ? xmlText(v) : '';
    }
    rows[r] = Array.from(row, (x) => x ?? '');
  }
  return Array.from(rows, (x) => x ?? []);
}

/** xlsx（Uint8Array）→ 每個工作表的二維陣列（照活頁簿裡的順序，值都是文字） */
export async function readXlsx(bytes) {
  const files = await unzip(bytes, (n) => n === 'xl/sharedStrings.xml' || n === 'xl/workbook.xml' || n === 'xl/_rels/workbook.xml.rels' || /^xl\/worksheets\/[^/]+\.xml$/.test(n));
  const dec = new TextDecoder();
  const text = (n) => (files[n] ? dec.decode(files[n]) : '');
  const shared = [...text('xl/sharedStrings.xml').matchAll(/<si>([\s\S]*?)<\/si>/g)].map((m) => joinT(m[1]));
  // 活頁簿的順序：workbook.xml 的 <sheet r:id> → rels 找檔名；對不到的照檔名排在後面
  const rels = text('xl/_rels/workbook.xml.rels');
  const ordered = [...text('xl/workbook.xml').matchAll(/<sheet\s[^>]*r:id="([^"]+)"/g)]
    .map((m) => rels.match(new RegExp(`<Relationship[^>]*Id="${m[1]}"[^>]*Target="([^"]+)"`))?.[1])
    .filter(Boolean).map((t) => `xl/${t.replace(/^\/?xl\//, '')}`);
  const names = [...new Set([...ordered, ...Object.keys(files).filter((n) => n.startsWith('xl/worksheets/')).sort()])].filter((n) => n in files);
  if (!names.length) throw new Error('xlsx 裡沒有工作表。');
  return names.map((n) => sheetRows(text(n), shared));
}
