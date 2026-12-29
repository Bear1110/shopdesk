// Service worker：把網站自己的檔案存在裝置上，打開時直接用存好的（不等網路），離線也能開。
// Google 的 API、登入一律不經快取（只處理同網域的 GET）。來源：finance-watcher（reze-helper docs/speed.md）。
// 只在發布的網站使用：@BUILD@ 由 tools/build.mjs 換成這一版的內容雜湊，內容一變 sw.js 就跟著變，
// 瀏覽器發現後在背景下載整套新檔，裝好先「等著」。舊版照常服務開著的頁面，直到頁面說可以換
// （js/update.js），所以不會有一半新、一半舊的檔案。

const BUILD = '@BUILD@';
const PREFIX = 'shopdesk-'; // 同一個 github.io 底下的網站共用快取空間：只動自己這個開頭的（js/boot.js 也用）
const CACHE = PREFIX + BUILD;
const SHELL = [
  './',
  `css/style.css?v=${BUILD}`,
  `css/site.css?v=${BUILD}`,
  `js/boot.js?v=${BUILD}`,
  `js/app.js?v=${BUILD}`, // 包了它 import 的全部（tools/build.mjs）
  'manifest.webmanifest',
  // 只放頁面上會顯示的圖示；安裝用的 512、分享預覽圖由別人自己抓
  'icons/icon.svg',
  'icons/icon-192.png',
];
const VERSIONED = /^\.\/$|\?v=/; // 檔案內容裡有版本的（tools/build.mjs 寫進去的）

/** 下載整套檔案，全部確定是這一版才存。 */
async function store() {
  // 換版時 cache: 'reload'：略過瀏覽器的 HTTP 快取。第一次裝：頁面剛剛才下載過，用 HTTP 快取裡的就好（不要整套再抓一次；舊檔下面會擋）
  const cache = self.registration.active ? 'reload' : 'default';
  const files = await Promise.all(SHELL.map(async (u) => [u, await fetch(u, { cache })]));
  // 剛發布時主機可能還在給舊檔（GitHub Pages 的 CDN 不看 ?v=）：有一個不是就放棄，下次檢查再裝
  for (const [u, res] of files) {
    if (!res.ok) throw new Error(`${u}：${res.status}`);
    if (VERSIONED.test(u) && !(await res.clone().text()).includes(BUILD)) throw new Error(`${u} 還是舊版，稍後再更新`);
  }
  const saved = await caches.open(CACHE);
  await Promise.all(files.map(([u, res]) => saved.put(u, res)));
}

self.addEventListener('install', (event) => event.waitUntil(store()));

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys() // 同一個網域還有別的網站，只刪自己的
      .then((keys) => Promise.all(keys.filter((k) => k.startsWith(PREFIX) && k !== CACHE).map((k) => caches.delete(k))))
      .then(() => self.clients.claim()),
  );
});

// js/update.js：'build' 問這個 worker 是哪一版；'activate' 可以換掉舊版了
self.addEventListener('message', (event) => {
  if (event.data === 'build') event.ports[0].postMessage(BUILD);
  else if (event.data === 'activate') self.skipWaiting();
});

// 存好的檔案直接給；沒存的（隱私權政策、安裝用圖示…）走網路
async function respond(event) {
  const { request } = event;
  const home = new URL('./', self.location).pathname;
  const { pathname } = new URL(request.url);
  const isHome = request.mode === 'navigate' && (pathname === home || pathname === `${home}index.html`);
  const saved = await caches.match(isHome ? './' : request, { cacheName: CACHE });
  if (saved) return saved;
  // 存好的被清掉了（同網域的其他網站、瀏覽器空間不足）：這次走網路，順便存回來
  if (isHome) event.waitUntil(store().catch(() => {}));
  return fetch(request);
}

self.addEventListener('fetch', (event) => {
  if (event.request.method !== 'GET' || new URL(event.request.url).origin !== self.location.origin) return;
  event.respondWith(respond(event));
});
