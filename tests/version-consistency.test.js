/* 版本号一致性：5 处必须指向同一版本
 * 用 tools/bump-version.js 升版本后跑本测试即可发现漏改。
 */
const fs = require('fs');
const path = require('path');
const assert = require('assert');

const ROOT = path.resolve(__dirname, '..');
const read = f => fs.readFileSync(path.join(ROOT, f), 'utf8');

const app = read('js/app.js');
const sw = read('sw.js');
const gradle = read('android/app/build.gradle');
const pkg = JSON.parse(read('package.json'));

const appV = (app.match(/var APP_VERSION = '([^']+)'/) || [])[1];
const swV = (sw.match(/var CACHE = 'datamonitor-v([^']+)'/) || [])[1];
const gradleV = (gradle.match(/versionName "([^"]+)"/) || [])[1];
const gradleCode = parseInt((gradle.match(/versionCode (\d+)/) || [])[1], 10);
const pkgV = pkg.version;

const results = [];
function check(name, fn) {
  try { fn(); results.push({ name, ok: true }); console.log('  PASS  ' + name); }
  catch (e) { results.push({ name, ok: false, detail: e.message }); console.log('  FAIL  ' + name + ' — ' + e.message); }
}

check('APP_VERSION 存在', () => assert.ok(appV, 'APP_VERSION 缺失'));
check('APP_VERSION / sw.js / build.gradle 一致', () => {
  assert.strictEqual(swV, appV, `sw=${swV} app=${appV}`);
  assert.strictEqual(gradleV, appV, `gradle=${gradleV} app=${appV}`);
});
check('versionCode 与版本号一致（主版本×100 + 两位小数）', () => {
  const tail = parseInt(appV.split('.')[0], 10) * 100 + parseInt(appV.split('.')[1], 10);
  assert.strictEqual(gradleCode, tail, `code=${gradleCode} expect=${tail}`);
});
check('package.json 版本与 APP_VERSION 对应', () => {
  const expected = appV.split('.')[0] + '.' + appV.split('.')[1][0] + '.' + appV.split('.')[1].slice(1);
  assert.strictEqual(pkgV, expected, `pkg=${pkgV} expect=${expected}`);
});
check('sw.js 对 latest.json 走 network-first', () => {
  assert.ok(/latest\\\.json/.test(sw), 'sw.js 未找到 latest.json 特判');
  assert.ok(/cache:\s*'no-store'/.test(sw), 'latest.json 未使用 no-store');
});

const pass = results.filter(x => x.ok).length;
console.log(`\n===== ${pass}/${results.length} PASS =====（当前版本 ${appV}）`);
process.exitCode = pass === results.length ? 0 : 1;
