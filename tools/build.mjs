// 產生要發布的網站：node tools/build.mjs [輸出資料夾，預設 dist]（GitHub Actions 發布前會跑，見 .github/workflows/site.yml）
// 原始檔拆得很細（五十幾個 JS），直接發布的話瀏覽器打開要一個一個拿；這裡把 js/app.js 和它 import 的全部包成一檔、
// CSS 壓縮，並把版本（內容的雜湊）寫進 HTML 和 sw.js。原始檔本身不用建置就能在本機開。來源：finance-watcher（reze-helper docs/speed.md）。

import { createHash } from 'node:crypto';
import { cp, mkdir, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import * as esbuild from 'esbuild';

const ROOT = fileURLToPath(new URL('../', import.meta.url));
const STAMP = '/* @BUILD@ */\n'; // sw.js 靠這行確認拿到的是這一版
const MINIFY = { minify: true, charset: 'utf8', legalComments: 'none' }; // utf8：中文不要變成 \uXXXX

// 各頁要換的：原始檔的標籤 → 發布的檔案。原始檔改了、這裡沒跟上就建置失敗（不要發布一個沒有樣式的頁面）
const CSS = ['<link rel="stylesheet" href="css/style.css">', '<link rel="stylesheet" href="app.css?v=@BUILD@">'];
const PAGES = {
  'index.html': [
    ['<html lang="zh-Hant-TW">', '<html lang="zh-Hant-TW" data-build="@BUILD@">'], // js/update.js 看這個：有才註冊 service worker
    CSS,
    ['<script src="js/boot.js"></script>', '<script src="boot.js?v=@BUILD@"></script>'],
    ['<script type="module" src="js/app.js"></script>', '<script type="module" src="app.js?v=@BUILD@"></script>'],
  ],
  'privacy.html': [CSS],
};

/** 換掉頁面上原始檔的標籤，回傳換好的 HTML */
export function rewritePage(name, html) {
  return PAGES[name].reduce((h, [from, to]) => {
    if (h.split(from).length !== 2) throw new Error(`build：${name} 找不到（或不只一個）${from}`);
    return h.replace(from, () => to);
  }, html);
}

/** Builds the site into `out` (emptied first). Returns the build id. */
export async function build(out, root = ROOT) {
  const read = (f) => readFile(join(root, f), 'utf8');
  const files = {
    'app.css': STAMP + (await esbuild.transform(await read('css/style.css'), { ...MINIFY, loader: 'css' })).code,
    'boot.js': STAMP + (await esbuild.transform(await read('js/boot.js'), { ...MINIFY, loader: 'js' })).code,
    'app.js': STAMP + (await esbuild.build({ ...MINIFY, entryPoints: [join(root, 'js/app.js')], bundle: true, format: 'esm', write: false })).outputFiles[0].text,
    'sw.js': await read('sw.js'),
  };
  for (const page of Object.keys(PAGES)) files[page] = rewritePage(page, await read(page));

  const icons = (await readdir(join(root, 'icons'))).map((f) => `icons/${f}`);
  const copies = ['manifest.webmanifest', ...icons];
  const hash = createHash('sha256');
  for (const [name, text] of Object.entries(files)) hash.update(name).update(text);
  for (const f of copies) hash.update(f).update(await readFile(join(root, f)));
  const id = hash.digest('hex').slice(0, 10);

  await rm(out, { recursive: true, force: true });
  await mkdir(join(out, 'icons'), { recursive: true });
  for (const [name, text] of Object.entries(files)) await writeFile(join(out, name), text.replaceAll('@BUILD@', id));
  for (const f of copies) await cp(join(root, f), join(out, f));
  // 原始檔也放一份：剛換成建置版那幾分鐘，HTTP 快取裡還是舊的 index.html（指向 css/、js/），沒有這些會一片空白。
  // 只有那種頁面會拿，不影響速度；之後可以拿掉（docs/decisions.md）
  for (const d of ['css', 'js']) await cp(join(root, d), join(out, d), { recursive: true });
  return id;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const out = resolve(process.argv[2] || join(ROOT, 'dist'));
  console.log(`${out}（版本 ${await build(out)}）`);
}
