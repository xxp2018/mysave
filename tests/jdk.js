/* 查找本机 JDK（javac / java）：优先 DM_JAVA_BIN、JAVA_HOME，其次仓库内置工具链，最后 PATH。
 * 让 Java 侧回归测试在不同机器 / CI 上都能定位到编译器（原先写死 sdk/jdk-17.0.21.1+2）。
 */
const fs = require('fs');
const path = require('path');

const ROOT = path.resolve(__dirname, '..');

function pick(dir) {
  if (!dir) return null;
  const suffix = process.platform === 'win32' ? '.exe' : '';
  const j = path.join(dir, 'javac' + suffix);
  const r = path.join(dir, 'java' + suffix);
  return fs.existsSync(j) && fs.existsSync(r) ? { javac: j, java: r } : null;
}

function find() {
  const cands = [];
  if (process.env.DM_JAVA_BIN) cands.push(process.env.DM_JAVA_BIN);
  if (process.env.JAVA_HOME) cands.push(path.join(process.env.JAVA_HOME, 'bin'));
  cands.push(path.join(ROOT, 'sdk', 'jdk-17.0.21.1+2', 'bin'));
  const toolsJdk = path.join(ROOT, '.workbuddy', 'tools', 'jdk');
  if (fs.existsSync(toolsJdk)) {
    for (const d of fs.readdirSync(toolsJdk)) cands.push(path.join(toolsJdk, d, 'bin'));
  }
  const sdk = path.join(ROOT, 'sdk');
  if (fs.existsSync(sdk)) {
    for (const d of fs.readdirSync(sdk)) if (/^jdk/i.test(d)) cands.push(path.join(sdk, d, 'bin'));
  }
  for (const c of cands) {
    const hit = pick(c);
    if (hit) return hit;
  }
  return { javac: 'javac', java: 'java' };
}

module.exports = find();
