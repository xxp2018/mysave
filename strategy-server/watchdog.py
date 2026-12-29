# -*- coding: utf-8 -*-
"""策略后端看门狗：定期健康检查，服务掉线时自动拉起。

用法：
  python watchdog.py          常驻巡检（每 20 秒一次，适合开机自启）
  python watchdog.py --once   单次巡检，掉线即拉起（适合手动/定时调用）
"""
import os
import sys
import io
import time
import datetime

import ops
import server_ctl as ctl

ROOT = os.path.dirname(os.path.abspath(__file__))
PID_FILE = os.path.join(ops.RUN_DIR, 'watchdog.pid')
LOG_FILE = os.path.join(ops.RUN_DIR, 'watchdog.log')
INTERVAL = 20

# pythonw.exe 无控制台，sys.stdout/stderr 为 None；重定向到日志避免 ctl.start() 的 print 抛异常
if sys.stdout is None or sys.stderr is None:
    ops._ensure_dirs()
    _sink = open(LOG_FILE, 'a', encoding='utf-8')
    sys.stdout = sys.stderr = _sink


def _log(msg):
    ops._ensure_dirs()
    line = '[' + datetime.datetime.now().strftime('%Y-%m-%d %H:%M:%S') + '] ' + msg + '\n'
    try:
        with open(LOG_FILE, 'a', encoding='utf-8') as f:
            f.write(line)
        if os.path.getsize(LOG_FILE) > 200 * 1024:
            with open(LOG_FILE, 'r', encoding='utf-8') as f:
                tail = f.readlines()[-300:]
            with open(LOG_FILE, 'w', encoding='utf-8') as f:
                f.writelines(tail)
    except Exception:
        pass


def check_once():
    """健康则静默返回；不健康则调用 server_ctl.start() 自动恢复。"""
    h = ctl._health()
    if h and h.get('ok'):
        return True
    _log('backend unhealthy, restarting (host=%s port=%s)' % (ctl.HOST, ctl.PORT))
    buf = io.StringIO()
    old_out = sys.stdout
    sys.stdout = buf
    code = 0
    ok = False
    err = ''
    try:
        ctl.start()
        ok = True
    except SystemExit as e:
        code = e.code
    except Exception as e:
        err = repr(e)
    finally:
        sys.stdout = old_out
    detail = buf.getvalue().strip().replace('\n', ' | ')
    if ok:
        _log('backend restarted ok; ' + detail)
    else:
        _log('backend restart failed exit=%s err=%s; %s' % (code, err, detail))
    return ok


def run_loop():
    ops._ensure_dirs()
    mypid = os.getpid()
    if os.path.exists(PID_FILE):
        try:
            old = int(open(PID_FILE, encoding='ascii').read().strip())
            if old != mypid and ctl._alive(old):
                _log('another watchdog alive (pid=%d), exit' % old)
                return
        except Exception:
            pass
    with open(PID_FILE, 'w', encoding='ascii') as f:
        f.write(str(mypid))
    _log('watchdog started pid=%d' % mypid)
    try:
        while True:
            try:
                check_once()
            except Exception as e:
                _log('loop error: ' + repr(e))
            time.sleep(INTERVAL)
    finally:
        try:
            if os.path.exists(PID_FILE) and open(PID_FILE, encoding='ascii').read().strip() == str(mypid):
                os.remove(PID_FILE)
            _log('watchdog stopped pid=%d' % mypid)
        except Exception:
            pass


if __name__ == '__main__':
    if '--once' in sys.argv:
        sys.exit(0 if check_once() else 1)
    run_loop()
