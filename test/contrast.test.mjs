// 設計 token 的文字顏色要過 WCAG AA（一般字 4.5:1）：在卡片（白）和底色上都要。改 css/style.css 的 :root 時這裡會擋
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const css = readFileSync(new URL('../css/style.css', import.meta.url), 'utf8');
const root = css.slice(css.indexOf(':root {'), css.indexOf('}', css.indexOf(':root {')));
const token = (name) => {
  const m = root.match(new RegExp(`--${name}:\\s*(#[0-9a-f]{6})`, 'i'));
  assert.ok(m, `找不到 --${name}`);
  return m[1];
};
const lum = (hex) => {
  const [r, g, b] = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255)
    .map((c) => (c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4));
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
};
const ratio = (a, b) => { const [x, y] = [lum(a), lum(b)].sort((p, q) => q - p); return (x + 0.05) / (y + 0.05); };

test('文字顏色在卡片和底色上都過 4.5:1', () => {
  for (const bg of ['bg-card', 'bg-primary', 'bg-input']) {
    for (const fg of ['text-primary', 'text-secondary', 'text-muted', 'accent', 'green', 'red', 'yellow-ink']) {
      const r = ratio(token(fg), token(bg));
      assert.ok(r >= 4.5, `--${fg} 在 --${bg} 上只有 ${r.toFixed(2)}:1`);
    }
  }
});

test('主色按鈕上的白字過 4.5:1', () => {
  assert.ok(ratio('#ffffff', token('accent')) >= 4.5);
});
