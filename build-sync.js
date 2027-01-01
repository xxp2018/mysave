/* 同步静态文件到 www/ 供 Capacitor 打包 */
const fs = require('fs');
const path = require('path');

const root = __dirname;
const out = path.join(root, 'www');
const files = [
  'index.html', 'manifest.webmanifest', 'sw.js',
  'css/style.css',
  'js/store.js', 'js/stats.js', 'js/pattern-verify-baseline.js', 'js/patterns.js', 'js/parity.js', 'js/ultimate.js', 'js/celebrate.js', 'js/fire.js', 'js/backtop.js', 'js/predict.js', 'js/lane-baseline.js', 'js/lanes.js', 'js/chart.js', 'js/issue-tracker.js', 'js/capture.js', 'js/native.js', 'js/engine.js', 'js/xgb.js', 'js/ai-predict.js', 'js/correction.js', 'js/app.js',
  'icons/icon-192.png', 'icons/icon-512.png',
  // 红蓝联名主题角色素材
  'assets/cast/action.png', 'assets/cast/shin.png', 'assets/cast/shin_head.png', 'assets/cast/shiro.png', 'assets/cast/himawari.png',
  // AI(XGBoost) 精简模型 + 元数据
  'ai-models/meta.json', 'ai-models/slim_size.json', 'ai-models/slim_u6.json',
  'ai-models/slim_blueodd.json', 'ai-models/slim_redodd.json'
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
