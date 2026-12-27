// tools/build.mjs：發布的檔案該有的都在、沒有指回原始檔、版本對得上。來源：finance-watcher。
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { build, rewritePage } from '../tools/build.mjs';

const source = (f) => readFileSync(new URL(`../${f}`, import.meta.url), 'utf8');

test('index.html：boot.js 在 app.js 前面（主程式沒啟動起來時要有人接手）', () => {
  const html = source('index.html');
  assert.ok(html.indexOf('src="js/boot.js"') < html.indexOf('src="js/app.js"'));
});

test('原始檔的標籤改了、build 沒跟上：直接失敗，不要發布一個沒有樣式的頁面', () => {
  assert.throws(() => rewritePage('privacy.html', '<link rel="stylesheet" href="css/other.css">'), /privacy.html/);
});

const out = mkdtempSync(join(tmpdir(), 'shopdesk-build-'));
after(() => rmSync(out, { recursive: true, force: true }));
const id = await build(out);
const built = (f) => readFileSync(join(out, f), 'utf8');

test('build：頁面和 sw.js 提到的本機檔案都在，沒有指回原始檔（css/、js/）', () => {
  for (const page of readdirSync(out).filter((f) => f.endsWith('.html'))) {
    for (const [, url] of built(page).matchAll(/(?:src|href)="(?!https?:|#|\.\/"|mailto:)([^"$]+)"/g)) {
      assert.ok(existsSync(join(out, url.split('?')[0])), `${page}: ${url}`);
      assert.doesNotMatch(url, /^(?:css|js)\//, page);
    }
  }
  const shell = built('sw.js').match(/const SHELL = \[([\s\S]*?)\];/)[1];
  for (const [, url] of shell.matchAll(/['`]([^'`]+)['`]/g)) assert.ok(existsSync(join(out, url.split('?')[0])), `sw.js: ${url}`);
});

test('build：index.html 和 sw.js 是同一版，頁面要的就是 sw.js 存的那幾個檔', () => {
  assert.match(built('index.html'), new RegExp(`<html[^>]* data-build="${id}"`));
  assert.ok(built('sw.js').includes(`const BUILD = '${id}'`));
  for (const f of ['app.css', 'boot.js', 'app.js']) {
    assert.ok(built('index.html').includes(`"${f}?v=${id}"`), f);
    assert.ok(built(f).startsWith(`/* ${id} */`), `${f} 第一行是版本（sw.js 靠它確認不是舊檔）`);
  }
  for (const f of readdirSync(out).filter((f) => /\.(html|js|css)$/.test(f))) assert.ok(!built(f).includes('@BUILD@'), f);
});

test('build：boot.js 清的快取就是 sw.js 建的（名稱開頭一樣）', () => {
  assert.ok(built('boot.js').includes(built('sw.js').match(/const PREFIX = '([^']+)'/)[1]));
});

test('build：中文照原樣（不要變成 \\uXXXX，檔案會大很多）', () => {
  assert.ok(built('app.js').includes('揀貨'));
});

test('build：同樣的原始檔，版本一樣', async () => {
  assert.equal(await build(out), id);
});
