/* 统一测试入口：依次运行 tests/ 下所有 *.test.js
 * 用法：npm test
 */
const { spawnSync } = require('child_process');
const fs = require('fs');
const path = require('path');

const ROOT = path.resolve(__dirname, '..');
const files = fs.readdirSync(__dirname).filter(f => /\.test\.js$/.test(f)).sort();
const failedFiles = [];

for (const f of files) {
  console.log('\n========== ' + f + ' ==========');
  const r = spawnSync(process.execPath, [path.join(__dirname, f)], { cwd: ROOT, stdio: 'inherit' });
  if (r.status !== 0) failedFiles.push(f);
}

console.log('\n==================================');
console.log(`测试文件：${files.length - failedFiles.length}/${files.length} 通过`);
if (failedFiles.length) console.log('失败文件：' + failedFiles.join(', '));
process.exit(failedFiles.length ? 1 : 0);
