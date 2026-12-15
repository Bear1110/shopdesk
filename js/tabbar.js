// 手機底部分頁列（css：.nav-tabs 的手機版）：往下滑縮成左下角一顆小圓，往上滑、點小圓、換頁、回到最上面時展開。
// 只切 <html> 上的 class，樣式全在 CSS；桌機版沒有這個 class 的樣式，所以不用分裝置。

const root = document.documentElement;
const tabs = document.querySelector('.nav-tabs');
const MOVE = 12; // 滑超過這麼多才算方向（手指抖一下不算）
let anchor = scrollY; // 上次決定方向時捲到哪
let ticking = false;

const setCollapsed = (on) => root.classList.toggle('tabbar-collapsed', on);
export const expandTabbar = () => { setCollapsed(false); anchor = scrollY; };

function onScroll() {
  ticking = false;
  const y = scrollY;
  if (y < 40) return expandTabbar(); // 在最上面一定是展開的
  if (Math.abs(y - anchor) < MOVE) return;
  setCollapsed(y > anchor);
  anchor = y;
}

export function initTabbar() {
  addEventListener('scroll', () => { if (!ticking) { ticking = true; requestAnimationFrame(onScroll); } }, { passive: true });
  // 縮起來時點它（含裡面現在這頁的圖示）只是展開，不換頁
  tabs.addEventListener('click', (e) => {
    if (!root.classList.contains('tabbar-collapsed')) return;
    e.preventDefault();
    expandTabbar();
  }, true);
}
