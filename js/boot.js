// 主程式（js/app.js）沒啟動起來時（剛好在發布、拿到一半新一半舊的檔案，或存在裝置上的檔案壞了），畫面上給一個「重新整理」，不要一片空白。
// 一般 script、自己一個檔：這段不能寫在主程式裡（壞掉的就是它），也不能寫成 inline（CSP 不允許）。
// 按下去先丟掉 sw.js 存在裝置上的檔案，重新整理才會全部從伺服器拿；快取名稱的開頭跟 sw.js 的 PREFIX 一樣。
addEventListener('load', () => {
  if (window.shopdeskStarted) return; // app.js 畫完第一個畫面會設
  const box = document.getElementById('banner');
  box.hidden = false;
  box.innerHTML = '<span>網站沒有載入完成（可能剛好在更新）。</span><button type="button" class="btn btn-sm btn-primary">重新整理</button>';
  box.querySelector('button').addEventListener('click', async () => {
    try {
      const reg = await navigator.serviceWorker?.getRegistration();
      await reg?.unregister();
      for (const k of await caches.keys()) if (k.startsWith('shopdesk-')) await caches.delete(k);
    } catch (e) { console.warn(e); }
    location.reload();
  });
});
