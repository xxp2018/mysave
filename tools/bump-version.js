/* 版本号统一入口：node tools/bump-version.js 1.47
 *
 * 同步 4 处硬编码版本：
 *   js/app.js       APP_VERSION
 *   sw.js           CACHE 名（必须变，否则 Service Worker 不刷新）
 *   build.gradle    versionCode / versionName
 *   package.json    version
 *
 * CHANGELOG 的「当前版本」标记与文案需手动补，脚本不自动改描述。
 */
const fs = require('fs');
const path = require('path');

const ROOT = path.resolve(__dirname, '..');
const v = process.argv[2];
if (!/^\d+\.\d{2}$/.test(v || '')) {
  console.error('用法：node tools/bump-version.js 1.47');
  process.exit(1);
}
const major = v.split('.')[0];
const minor2 = v.split('.')[1];
const pkgVersion = major + '.' + minor2[0] + '.' + minor2.slice(1);
// 版本码 = 主版本×100 + 两位小数（1.99 → 199，2.00 → 200），跨主版本仍单调递增
const versionCode = parseInt(major, 10) * 100 + parseInt(minor2, 10);

function edit(file, pairs) {
  const p = path.join(ROOT, file);
  let s = fs.readFileSync(p, 'utf8');
  const before = s;
  for (const pair of pairs) {
    if (!pair[0].test(s)) {
      console.warn('  WARN  ' + file + ' 未匹配 ' + pair[0]);
      continue;
    }
    s = s.replace(pair[0], pair[1]);
  }
  if (s !== before) { fs.writeFileSync(p, s); console.log('  OK    ' + file); }
}

edit('js/app.js', [[/var APP_VERSION = '[^']*';/, "var APP_VERSION = '" + v + "';"]]);
edit('sw.js', [[/var CACHE = 'datamonitor-v[^']*';/, "var CACHE = 'datamonitor-v" + v + "';"]]);
edit('android/app/build.gradle', [
  [/versionCode \d+/, 'versionCode ' + versionCode],
  [/versionName "[^"]*"/, 'versionName "' + v + '"']
]);
edit('package.json', [[/"version": "[^"]*"/, '"version": "' + pkgVersion + '"']]);

console.log('版本已同步到 ' + v + '（package ' + pkgVersion + '，versionCode ' + versionCode + '）');
console.log('记得手动更新 js/app.js 的 CHANGELOG 与 README 版本号。');
