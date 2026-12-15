/* ============================================================
 * main.js —— 启动入口
 * 顺序：先起渲染（要读容器尺寸），再起 UI（要往 canvas 上挂事件），
 *      最后注册 Service Worker（HTTPS 下才能离线）。
 * ============================================================ */
(function () {
  'use strict';

  var G = window.G;

  function boot() {
    var canvas = document.getElementById('board');

    /* iOS 长按会弹"存储图片/拷贝"菜单，游戏中很碍事 */
    canvas.addEventListener('contextmenu', function (e) { e.preventDefault(); });

    G.RENDER.init(canvas);
    G.UI.init();

    /* 只在 HTTPS / localhost 注册：file:// 下浏览器会直接拒绝，属于预期行为 */
    if ('serviceWorker' in navigator &&
        (location.protocol === 'https:' || location.hostname === 'localhost' || location.hostname === '127.0.0.1')) {
      navigator.serviceWorker.register('./sw.js').catch(function () {
        /* 注册失败不影响单机游玩，下一次联网打开会再试 */
      });
    }
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', boot);
  } else {
    boot();
  }
})();
