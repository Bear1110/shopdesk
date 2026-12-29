// shopdesk 自己的發布檢查（共用的在 test/build.test.mjs）：boot.js 接手、sw.js 存的就是頁面要的、清的快取名稱對得上。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { build } from '../tools/build.mjs';

const source = (f) => readFileSync(new URL(`../${f}`, import.meta.url), 'utf8');

test('index.html：boot.js 在 app.js 前面（主程式沒啟動起來時要有人接手）', () => {
  const html = source('index.html');
  assert.ok(html.indexOf('src="js/boot.js"') < html.indexOf('src="js/app.js"'));
});

const out = mkdtempSync(join(tmpdir(), 'shopdesk-sw-'));
test.after(() => rmSync(out, { recursive: true, force: true }));
const id = await build(out);
const built = (f) => readFileSync(join(out, f), 'utf8');

test('sw.js：同一版，SHELL 的檔案都在，存的就是 index.html 載入的那幾個', () => {
  assert.ok(built('sw.js').includes(`const BUILD = '${id}'`));
  const shell = built('sw.js').match(/const SHELL = \[([\s\S]*?)\];/)[1];
  for (const [, url] of shell.matchAll(/['`]([^'`]+)['`]/g)) assert.ok(existsSync(join(out, url.split('?')[0])), `sw.js: ${url}`);
  const assets = [...built('index.html').matchAll(/(?:src|href)="((?:js|css)\/[^"?]+)\?v=/g)].map((m) => m[1]);
  const stored = [...built('sw.js').matchAll(/`([^`]+)\?v=\$\{BUILD\}`/g)].map((m) => m[1]);
  assert.deepEqual(stored.sort(), [...assets].sort(), 'sw.js 的 SHELL 和 index.html 載入的檔案一致');
});

test('build：boot.js 清的快取就是 sw.js 建的（名稱開頭一樣）', () => {
  assert.ok(built('js/boot.js').includes(built('sw.js').match(/const PREFIX = '([^']+)'/)[1]));
});
