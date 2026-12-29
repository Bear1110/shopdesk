// shopdesk 自己的發布檢查（sw.js 存的檔案在共用的 test/build.test.mjs）：boot.js 接手、清的快取名稱對得上。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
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
await build(out);
const built = (f) => readFileSync(join(out, f), 'utf8');

test('build：boot.js 清的快取就是 sw.js 建的（名稱開頭一樣）', () => {
  assert.ok(built('js/boot.js').includes(built('sw.js').match(/const PREFIX = '([^']+)'/)[1]));
});
