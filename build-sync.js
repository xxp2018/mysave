/* 同步静态文件到 www/ 供 Capacitor 打包 */
const fs = require('fs');
const path = require('path');

const root = __dirname;
const out = path.join(root, 'www');
const files = [
  'index.html', 'manifest.webmanifest', 'sw.js',
  'css/style.css',
  'js/store.js', 'js/stats.js', 'js/patterns.js', 'js/parity.js', 'js/ultimate.js', 'js/celebrate.js', 'js/fire.js', 'js/predict.js', 'js/chart.js', 'js/capture.js', 'js/native.js', 'js/engine.js', 'js/app.js',
  'icons/icon-192.png', 'icons/icon-512.png'
];

fs.mkdirSync(out, { recursive: true });
files.forEach(f => {
  const from = path.join(root, f);
  const to = path.join(out, f);
  fs.mkdirSync(path.dirname(to), { recursive: true });
  fs.copyFileSync(from, to);
});

// Capacitor 原生 WebView 内 Service Worker 受限，移除注册以保证兼容。
// 数据持久化用 localStorage，离线能力由原生容器保证。
const appPath = path.join(out, 'js/app.js');
let app = fs.readFileSync(appPath, 'utf8');
app = app.replace(/\s*\/\/ Service Worker\s*\n\s*if \('serviceWorker' in navigator\) \{[\s\S]*?\n\s*\}/, '');
fs.writeFileSync(appPath, app);

console.log('synced', files.length, 'files to www/');
