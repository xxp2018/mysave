/* 应用外壳离线缓存；行情接口不缓存，保证刷新时取实时数据。
   v36：内置配置支持多服务方切换（默认 AntDigital MaaS / qwen4-max，可切回火山方舟 DeepSeek），仅随包分发、离线容忍缺失；
        按服务方关闭推理思考以稳定输出 JSON，并兼容数组形式返回。
   v37：端侧双模型按 ±1.5% 分箱 + 类别均衡 + 最近三年滚动窗口重训，模型与指数快照随包更新。
   模型约 25MB，逐个缓存并容忍单项失败，不阻塞外壳安装。 */
var CACHE = 'sdtool-shell-v37';
var SHELL = [
  './', './index.html', './css/style.css',
  './js/chart.umd.min.js', './js/api.js', './js/store.js', './js/stats.js',
  './js/infer.js', './js/features.js', './js/ai-engine.js', './js/llm-judge.js', './js/app.js',
  './manifest.webmanifest', './icons/icon-192.png', './icons/icon-512.png'
];
var AI_ASSETS = [
  './ai/index_snapshot.json', './models/manifest.json',
  './models/xgb_t1.json', './models/xgb_t2.json', './models/xgb_t3.json', './models/xgb_t4.json', './models/xgb_t5.json',
  './models/lgb_t1.json', './models/lgb_t2.json', './models/lgb_t3.json', './models/lgb_t4.json', './models/lgb_t5.json',
  './models/xgb_ret5.json', './models/lgb_ret5.json'
];

function cacheOne(c, url) {
  return fetch(url, { cache: 'reload' }).then(function (res) {
    if (!res || res.status !== 200) throw new Error('bad status ' + (res && res.status));
    return c.put(url, res);
  }).catch(function () { /* 单个资源失败不影响安装，联网时会再缓存 */ });
}

self.addEventListener('install', function (e) {
  e.waitUntil(caches.open(CACHE).then(function (c) {
    return c.addAll(SHELL).then(function () {
      return Promise.all(AI_ASSETS.map(function (u) { return cacheOne(c, u); })).then(function () {
        /* 内置大模型配置仅随安装包分发（不入 Git），缺失时容忍，不影响离线安装 */
        return cacheOne(c, './js/llm-builtin.js');
      });
    });
  }).then(function () { return self.skipWaiting(); }));
});

self.addEventListener('activate', function (e) {
  e.waitUntil(caches.keys().then(function (keys) {
    return Promise.all(keys.filter(function (k) { return k !== CACHE; }).map(function (k) { return caches.delete(k); }));
  }).then(function () { return self.clients.claim(); }));
});

self.addEventListener('fetch', function (e) {
  var req = e.request;
  if (req.method !== 'GET') return;
  var url = new URL(req.url);
  if (url.origin !== self.location.origin) return;
  e.respondWith(caches.match(req).then(function (hit) {
    var network = fetch(req).then(function (res) {
      if (res && res.status === 200) {
        var copy = res.clone();
        caches.open(CACHE).then(function (c) { c.put(req, copy); });
      }
      return res;
    }).catch(function () { return hit; });
    return hit || network;
  }));
});
