/* ============================================================
 * sw.js —— Service Worker：预缓存整个游戏外壳，断网也能玩
 *
 * 策略：Cache First（本地优先）。
 *   - 安装时把全部静态文件塞进缓存，装完立刻接管，不需要二次刷新
 *   - 请求先查缓存，命中直接返回；没命中再走网络并把结果补进缓存
 *   - 断网且未命中时，兜底返回 index.html，避免出现浏览器的"无法连接"
 *
 * 改版本号（CACHE 里的 v1 → v2）即可让所有客户端拉到新版本。
 * ============================================================ */

var CACHE = 'yuangu-digguo-v2';

var ASSETS = [
  './index.html',
  './css/app.css',
  './js/data.js',
  './js/rules.js',
  './js/render.js',
  './js/ui.js',
  './js/main.js',
  './manifest.webmanifest',
  './icon-180.png',
  './icon-192.png',
  './icon-512.png'
];

self.addEventListener('install', function (e) {
  e.waitUntil(
    caches.open(CACHE)
      .then(function (c) { return c.addAll(ASSETS); })
      .then(function () { return self.skipWaiting(); })
  );
});

self.addEventListener('activate', function (e) {
  e.waitUntil(
    caches.keys()
      .then(function (keys) {
        return Promise.all(keys.map(function (k) {
          if (k !== CACHE) return caches.delete(k);
        }));
      })
      .then(function () { return self.clients.claim(); })
  );
});

self.addEventListener('fetch', function (e) {
  if (e.request.method !== 'GET') return;

  /* 只处理同源请求，外链一律走网络 */
  if (new URL(e.request.url).origin !== self.location.origin) return;

  e.respondWith(
    caches.match(e.request).then(function (hit) {
      if (hit) return hit;
      return fetch(e.request).then(function (res) {
        if (res && res.ok && res.type === 'basic') {
          var copy = res.clone();
          caches.open(CACHE).then(function (c) { c.put(e.request, copy); });
        }
        return res;
      }).catch(function () {
        /* 离线且没缓存：给首页，让游戏至少能打开 */
        return caches.match('./index.html');
      });
    })
  );
});
