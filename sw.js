/* ============ sw.js — Service Worker（离线缓存） ============ */
var CACHE = 'datamonitor-v2.08';
var ASSETS = [
  './',
  './index.html',
  './css/style.css',
  './js/store.js',
  './js/stats.js',
  './js/pattern-verify-baseline.js',
  './js/patterns.js',
  './js/parity.js',
  './js/ultimate.js',
  './js/celebrate.js',
  './js/fire.js',
  './js/backtop.js',
  './js/predict.js',
  './js/lanes.js',
  './js/lane-baseline.js',
  './js/chart.js',
  './js/issue-tracker.js',
  './js/capture.js',
  './js/native.js',
  './js/engine.js',
  './js/xgb.js',
  './js/ai-predict.js',
  './js/correction.js',
  './js/app.js',
  './assets/cast/action.png',
  './assets/cast/shin.png',
  './assets/cast/shin_head.png',
  './assets/cast/shiro.png',
  './assets/cast/himawari.png',
  './manifest.webmanifest'
];

self.addEventListener('install', function (e) {
  self.skipWaiting();
  e.waitUntil(caches.open(CACHE).then(function (c) { return c.addAll(ASSETS); }));
});

self.addEventListener('activate', function (e) {
  e.waitUntil(caches.keys().then(function (keys) {
    return Promise.all(keys.filter(function (k) { return k !== CACHE; }).map(function (k) { return caches.delete(k); }));
  }).then(function () { return self.clients.claim(); }));
});

self.addEventListener('fetch', function (e) {
  if (e.request.method !== 'GET') return;
  if (e.request.url.indexOf('chrome-extension') !== -1) return;
  // 版本清单必须实时获取：cache-first 会让 PWA 用户一直读到旧清单，永远看不到新版本。
  // 这里走 network-first，网络失败时才退回缓存。
  if (/latest\.json($|\?)/i.test(e.request.url)) {
    e.respondWith(
      fetch(e.request, { cache: 'no-store' }).catch(function () {
        return caches.match(e.request);
      })
    );
    return;
  }
  e.respondWith(
    caches.match(e.request).then(function (cached) {
      return cached || fetch(e.request).then(function (resp) {
        if (resp && resp.status === 200 && e.request.url.indexOf('http') === 0) {
          var copy = resp.clone();
          caches.open(CACHE).then(function (c) { c.put(e.request, copy); });
        }
        return resp;
      }).catch(function () { return caches.match('./index.html'); });
    })
  );
});
