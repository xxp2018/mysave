/* v2.37 开始采集首帧直读回归（静态）：
 *  点「开始」后的第一帧（启用倒计时选区时）先直接识别期号/蓝/红一次，
 *  这一帧写不出完整数据（蓝/红没读全、需复核）才退回「倒计时等待新一期」的常规流程；
 *  每次 startCapture（resetDedupe）重置首帧直读标记。
 */
const fs = require('fs');
const path = require('path');
const ROOT = path.resolve(__dirname, '..');
const mgr = fs.readFileSync(path.join(ROOT, 'android/app/src/main/java/com/example/datamonitor/ScreenCaptureManager.java'), 'utf8');

const results = [];
function check(name, ok, detail) {
  results.push({ name, ok: !!ok, detail });
  console.log((ok ? '  PASS  ' : '  FAIL  ') + name + (detail ? '  — ' + detail : ''));
}

console.log('\n========== v237-first-shot.test.js ==========');
check('新增首帧直读标记 countdownFirstShot（volatile，跨 startCapture 线程可见）',
  /private volatile boolean countdownFirstShot = false;/.test(mgr));
check('resetDedupe 每次开始采集都重置首帧直读',
  /public void resetDedupe\(\) \{[\s\S]{0,200}?countdownGate\.reset\(\);[\s\S]{0,120}?countdownFirstShot = true;[\s\S]{0,60}?\}/.test(mgr));
check('tick 首帧直读：只在启用倒计时选区且标记待直读时生效，并立即置 false（只直读一次）',
  /boolean firstShot = false;\s*if \(hasCountdown && countdownFirstShot\) \{\s*countdownFirstShot = false;\s*firstShot = true;/.test(mgr));
check('首帧直读期间同步采集阶段为 recognize（徽标显示「采集中」而非「倒计时中」）',
  /cb\.onCountdown\(-1, "recognize", 0\);[\s\S]{0,200}?首帧直读 · 先识别期号\/蓝\/红/.test(mgr));
check('倒计时读秒分支被首帧直读跳过（&& !firstShot）',
  /if \(hasCountdown && countdownGate\.isCountdownPhase\(\) && !firstShot\) \{/.test(mgr));
check('首帧直读成功后回到倒计时读秒（finishRecognizePhase 在 COUNTDOWN 相位重置基准并提示重新读秒）',
  /if \(recognized && countdownGate\.isCountdownPhase\(\)\) \{\s*resetBaseline\(\);/.test(mgr));
check('方法注释说明首帧直读流程（0) 先直读，读不全才 1) 倒计时）',
  /v2\.37 首帧直读：点「开始」后的第一帧先直接识别期号\/蓝\/红一次，[\s\S]{0,200}?倒计时读秒等待新一期/.test(mgr));

const pass = results.filter(x => x.ok).length;
console.log(`\n===== ${pass}/${results.length} PASS =====`);
process.exitCode = pass === results.length ? 0 : 1;
