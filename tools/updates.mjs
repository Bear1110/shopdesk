// 用真的瀏覽器檢查「打開用裝置上的版本、有新版換過去」（sw.js、js/update.js、js/boot.js）。用建置後的網站，不連外、資料是空的：
//   PLAYWRIGHT=<playwright-core 的 index.js 路徑> BROWSER=<chrome 執行檔> node tools/updates.mjs
// 改了 sw.js、js/update.js、js/boot.js、tools/build.mjs 就跑一次。來源：finance-watcher。

import { cp, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { serve } from './serve.mjs';
import { build } from './build.mjs';

const pw = await import(process.env.PLAYWRIGHT || 'playwright-core');
const chromium = pw.chromium ?? pw.default.chromium; // CommonJS 套件從 ESM 載入時在 default 底下
const browser = await chromium.launch(process.env.BROWSER ? { executablePath: process.env.BROWSER } : {});

const site = await mkdtemp(join(tmpdir(), 'shopdesk-updates-'));
const first = join(site, 'first'), live = join(site, 'live');
const id = await build(first);
const CACHE = (await readFile(join(first, 'sw.js'), 'utf8')).match(/const PREFIX = '([^']+)'/)[1] + id; // 跟 sw.js 一樣
let failed = 0;
const V2 = 'f00dfeed42'; // 下一版的版本：要是檔案裡本來不會有的字（'v2' 會撞到 localStorage 的鍵名）

/** 發布另一版：內容一樣，只有版本不同。stale：這個檔主機還在給舊的 */
async function publish(version, { stale } = {}) {
  for (const f of (await readdir(first, { recursive: true })).filter((f) => /\.(html|js|css)$/.test(f) && f !== stale)) {
    await writeFile(join(live, f), (await readFile(join(first, f), 'utf8')).replaceAll(id, version));
  }
}

async function check(name, run) {
  await rm(live, { recursive: true, force: true });
  await cp(first, live, { recursive: true });
  const server = await serve(live);
  const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, locale: 'zh-TW', serviceWorkers: 'allow' });
  await ctx.route((url) => !url.href.startsWith(server.base), (route) => route.abort()); // 不連外（Google 登入的 script 也擋掉）
  const errors = [];
  let page;
  const t = {
    ctx, server, errors,
    open: async (hash = '') => {
      await page?.close();
      page = await ctx.newPage();
      page.on('pageerror', (e) => errors.push(e.message));
      await page.goto(server.base + hash);
      return page;
    },
    version: () => page.evaluate(() => document.documentElement.dataset.build),
    /** 等頁面變成某一版（重新整理途中問會失敗，再問就好） */
    becomes: async (v) => {
      for (let i = 0; i < 80; i++) {
        if (await t.version().catch(() => null) === v) return;
        await new Promise((ok) => setTimeout(ok, 100));
      }
      throw new Error(`等不到版本 ${v}，還是 ${await t.version()}`);
    },
    banner: () => page.locator('#banner [data-action=reload]').waitFor({ timeout: 8000 }),
    /** 第一次打開，等 service worker 存好整個網站 */
    installed: async (hash) => {
      await t.open(hash);
      await page.waitForFunction(() => navigator.serviceWorker.controller, null, { timeout: 10_000 });
      return page;
    },
    foreground: () => page.evaluate(() => document.dispatchEvent(new Event('visibilitychange'))),
  };
  try {
    await run(t);
    if (errors.length) throw new Error(`JS 錯誤：${errors[0]}`);
    console.log(`✔ ${name}`);
  } catch (e) {
    failed++;
    console.log(`✖ ${name}\n    ${e.message}`);
  }
  await ctx.close();
  server.close();
}

const is = (a, b, what) => { if (a !== b) throw new Error(`${what}：${a}，應該是 ${b}`); };

await check('第二次打開不用等網路，離線也開得起來', async (t) => {
  await t.installed();
  await t.ctx.setOffline(true);
  const page = await t.open();
  await page.waitForFunction(() => window.shopdeskStarted, null, { timeout: 5000 });
  is(await t.version(), id, '版本');
});

await check('打開後沒碰畫面：新版在背景裝好就自己換上', async (t) => {
  await t.installed();
  await publish(V2);
  await t.open();
  is(await t.version(), id, '一打開先用存好的版本');
  await t.becomes(V2);
});

await check('正在填東西：只顯示提醒，內容還在；按「重新整理」才換', async (t) => {
  const page = await t.installed('#products');
  await page.locator('[data-action=new-product]').first().click();
  const field = page.locator('dialog[open] input[type=text], dialog[open] input:not([type])').first();
  await field.fill('測試品名');
  await publish(V2);
  await t.foreground();
  await t.banner();
  is(await t.version(), id, '版本');
  is(await field.inputValue(), '測試品名', '填到一半的欄位');
  await page.evaluate(() => document.querySelector('dialog[open]').close());
  await page.locator('#banner [data-action=reload]').click();
  await t.becomes(V2);
});

await check('已經在用（點過畫面）：顯示提醒，下次回到前景才自己換', async (t) => {
  const page = await t.installed();
  await publish(V2);
  await t.foreground();
  await page.mouse.click(5, 400);
  await t.banner();
  is(await t.version(), id, '版本');
  await t.foreground();
  await t.becomes(V2);
});

for (const stale of ['index.html', 'js/app.js']) await check(`${stale} 還沒換成新版時不裝，換好了再裝`, async (t) => {
  await t.installed();
  await publish(V2, { stale });
  const page = await t.open();
  // 等到試裝過而且放棄了
  await page.evaluate(async () => {
    const reg = await navigator.serviceWorker.ready;
    const worker = reg.installing ?? await new Promise((ok) => reg.addEventListener('updatefound', () => ok(reg.installing), { once: true }));
    while (worker.state !== 'redundant') await new Promise((ok) => setTimeout(ok, 50));
  });
  is(await t.version(), id, '版本');
  is(await page.evaluate(async () => (await caches.keys()).join()), CACHE, '存在裝置上的版本');
  await publish(V2);
  await t.foreground();
  await t.becomes(V2);
});

await check('存好的檔案被清掉：從網路打開，順便存回來', async (t) => {
  const page = await t.installed();
  await page.evaluate(async () => { for (const k of await caches.keys()) await caches.delete(k); });
  await (await t.open()).waitForFunction(async (k) => !!(await caches.match('./', { cacheName: k })), CACHE);
  await t.ctx.setOffline(true);
  await t.open();
  is(await t.version(), id, '版本');
});

await check('主程式壞掉：畫面給「重新整理」，按了丟掉存好的檔案、從網路拿', async (t) => {
  const page = await t.installed();
  await page.evaluate(async (k) => {
    const c = await caches.open(k);
    const main = (await c.keys()).find((r) => r.url.includes('/app.js'));
    await c.put(main, new Response('nope(', { headers: { 'content-type': 'text/javascript' } }));
  }, CACHE);
  const broken = await t.open();
  await broken.locator('#banner button').click();
  await broken.waitForFunction(() => window.shopdeskStarted, null, { timeout: 10_000 });
  t.errors.length = 0; // 上面故意弄壞的
});

await check('從沒建置的舊版升上來：第一次打開就是新的，之後存在裝置上', async (t) => {
  // 線上現在的版本沒有 service worker：打開建置後的網站就直接是這一版，裝好之後離線也能開
  await t.installed();
  is(await t.version(), id, '版本');
  await t.ctx.setOffline(true);
  await (await t.open()).waitForFunction(() => window.shopdeskStarted, null, { timeout: 5000 });
});

await browser.close();
await rm(site, { recursive: true, force: true });
console.log(failed ? `${failed} 項失敗` : '全部通過');
process.exit(failed ? 1 : 0);
