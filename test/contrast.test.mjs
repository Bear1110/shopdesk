// 設計 token 的文字顏色要過 WCAG AA（一般字 4.5:1）：在卡片、底色、輸入框上都要。換主題色（css/site.css 的 :root）時這裡會擋
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';

// token 來自 css/style.css（共用）的 :root，再被網站自己的 css（css/site.css 等）的 :root 蓋過
const read = (f) => readFileSync(new URL(`../css/${f}`, import.meta.url), 'utf8');
const rootOf = (css) => { const at = css.indexOf(':root {'); return at < 0 ? '' : css.slice(at, css.indexOf('}', at)); };
const siteCss = readdirSync(new URL('../css/', import.meta.url)).filter((f) => f.endsWith('.css') && f !== 'style.css').sort();
const root = ['style.css', ...siteCss].map((f) => rootOf(read(f))).join('\n');
/** 最後一個寫法為準（同一個變數寫兩次的 color-mix 備援、site.css 蓋過的）；var(--別的) 會跟過去 */
const token = (name, seen = []) => {
  const all = [...root.matchAll(new RegExp(`--${name}:\\s*(#[0-9a-f]{6}\\b|var\\(--([\\w-]+)\\))`, 'gi'))];
  assert.ok(all.length, `找不到 --${name}（要寫成 #rrggbb 或 var(--別的 token)）`);
  const [, value, ref] = all.at(-1);
  assert.ok(!seen.includes(name), `--${name} 繞圈：${seen.join(' → ')}`);
  return ref ? token(ref, [...seen, name]) : value;
};
const lum = (hex) => {
  const [r, g, b] = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255)
    .map((c) => (c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4));
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
};
const ratio = (a, b) => { const [x, y] = [lum(a), lum(b)].sort((p, q) => q - p); return (x + 0.05) / (y + 0.05); };

test('文字顏色在卡片、底色、輸入框上都過 4.5:1', () => {
  for (const bg of ['bg-card', 'bg-primary', 'bg-input']) {
    for (const fg of ['text-primary', 'text-secondary', 'text-muted', 'accent', 'green', 'red', 'yellow-ink']) {
      const r = ratio(token(fg), token(bg));
      assert.ok(r >= 4.5, `--${fg} 在 --${bg} 上只有 ${r.toFixed(2)}:1`);
    }
  }
});

test('實心按鈕（主色、紅色）上的字過 4.5:1', () => {
  for (const bg of ['accent', 'red']) {
    const r = ratio(token('on-accent'), token(bg));
    assert.ok(r >= 4.5, `--on-accent 在 --${bg} 上只有 ${r.toFixed(2)}:1`);
  }
});

test('瀏覽器頂部顏色（theme-color）跟頁首或頁面底色一樣，App 開啟畫面（background_color）跟頁面底色一樣', () => {
  // 頁首是 --bg-secondary：頂部跟頁首同色看起來連在一起；跟頁面底色同色也可以
  const [bg, header] = [token('bg-primary'), token('bg-secondary')].map((c) => c.toLowerCase());
  const html = readFileSync(new URL('../index.html', import.meta.url), 'utf8');
  const mf = JSON.parse(readFileSync(new URL('../manifest.webmanifest', import.meta.url), 'utf8'));
  const top = html.match(/name="theme-color" content="(#[0-9a-f]{6})"/i)?.[1].toLowerCase();
  assert.ok([bg, header].includes(top), `index.html theme-color ${top} 要是 --bg-primary ${bg} 或 --bg-secondary ${header}`);
  assert.equal(mf.theme_color.toLowerCase(), top, 'manifest theme_color 跟 index.html 的 theme-color 一樣');
  assert.equal(mf.background_color.toLowerCase(), bg, 'manifest background_color');
});

test('原生控制項（日期欄位的日曆圖示和彈出的日曆、下拉選單、捲軸）跟著主題：:root 有 color-scheme', () => {
  // 寫在 style.css 或 site.css 的 :root 都可以。拿掉的話日曆圖示會畫成黑色，在深色欄位上看不到（finance-watcher、manman 都踩過）。淺色主題就寫 light
  assert.match(root, /color-scheme:\s*(dark|light)/, ':root 要寫 color-scheme（深色主題寫 dark）');
});

test('顏色只寫在 :root：其他樣式和畫面程式用 var(--token)，不寫死色碼（換主題只改 :root 一處）', () => {
  const base = new URL('../', import.meta.url);
  const COLOR = /#[0-9a-f]{3,8}\b|\b(?:rgba?|hsla?)\(/i;
  const blank = (m) => m.replace(/[^\n]/g, ''); // 拿掉但保留行號
  /** 列印（@media print）不跟主題：紙上本來就是白底黑字，不算 */
  const withoutPrint = (src) => {
    for (let at = src.indexOf('@media print'); at >= 0; at = src.indexOf('@media print', at + 1)) {
      let i = src.indexOf('{', at);
      for (let depth = 0; i < src.length; i++) if (src[i] === '{') depth++; else if (src[i] === '}' && --depth === 0) break;
      src = src.slice(0, at) + blank(src.slice(at, i + 1)) + src.slice(i + 1);
    }
    return src;
  };
  const files = (dir, ext) => readdirSync(new URL(dir, base), { recursive: true }).filter((f) => f.endsWith(ext)).map((f) => `${dir}${f}`);
  for (const f of files('css/', '.css')) {
    const src = withoutPrint(readFileSync(new URL(f, base), 'utf8').replace(/\/\*[\s\S]*?\*\//g, blank).replace(/:root\b[^{]*\{[^}]*\}/g, blank));
    src.split('\n').forEach((line, i) => {
      const value = line.slice(line.lastIndexOf('{') + 1); // 選擇器裡的 #id 不算
      assert.ok(!(value.includes(':') && COLOR.test(value)), `${f}:${i + 1} 寫死了顏色：${line.trim().slice(0, 80)}（放進 :root 當 token）`);
    });
  }
  for (const f of [...files('js/', '.js'), 'index.html']) {
    readFileSync(new URL(f, base), 'utf8').split('\n').forEach((line, i) => {
      if (line.includes('theme-color')) return; // 瀏覽器頂部的顏色只能寫色碼（上面的測試檢查它跟底色一樣）
      const hit = line.match(/['"`]#[0-9a-f]{3,8}['"`]|:\s*#[0-9a-f]{3,8}\b|\b(?:rgba?|hsla?)\(/i);
      assert.ok(!hit, `${f}:${i + 1} 寫死了顏色 ${hit?.[0]}：用 var(--token)（canvas 之類要真的顏色就讀 getComputedStyle）`);
    });
  }
});
