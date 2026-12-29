# -*- coding: utf-8 -*-
"""策略后端一键运维控制（跨平台，默认监听 0.0.0.0:8018 供真机连接）。

用法：
  python server_ctl.py start               启动并等待健康检查通过
  python server_ctl.py stop                停止服务
  python server_ctl.py restart             重启
  python server_ctl.py status              查看运行状态
  python server_ctl.py backup              立即热备份数据库
  python server_ctl.py preflight           运行启动自检
  python server_ctl.py watchdog            单次巡检，掉线即自动拉起
  python server_ctl.py watchdog-start      启动常驻看门狗（每 20 秒巡检）
  python server_ctl.py watchdog-stop       停止常驻看门狗
  python server_ctl.py install-autostart   安装开机自启（启动文件夹）+ 启动看门狗
  python server_ctl.py uninstall-autostart 卸载开机自启 + 停止看门狗
"""
import os
import sys
import json
import time
import signal
import subprocess
import urllib.request

import ops

ROOT = os.path.dirname(os.path.abspath(__file__))
MAIN = os.path.join(ROOT, 'main.py')
PID_FILE = os.path.join(ops.RUN_DIR, 'server.pid')
LOG_FILE = os.path.join(ops.RUN_DIR, 'server.log')
WD_PID_FILE = os.path.join(ops.RUN_DIR, 'watchdog.pid')
WD_LOG_FILE = os.path.join(ops.RUN_DIR, 'watchdog.log')
WATCHDOG = os.path.join(ROOT, 'watchdog.py')
HOST = os.environ.get('STRATEGY_HOST', '0.0.0.0')
PORT = int(os.environ.get('STRATEGY_PORT', '8018'))
HEALTH = f'http://127.0.0.1:{PORT}/api/health'


def _alive(pid):
    try:
        pid = int(pid)
    except (TypeError, ValueError):
        return False
    try:
        if os.name == 'nt':
            out = subprocess.check_output(['tasklist', '/FI', f'PID eq {pid}', '/NH'],
                                          text=True, errors='ignore')
            return str(pid) in out
        os.kill(pid, 0)
        return True
    except Exception:
        return False


def _health(timeout=1.0):
    try:
        with urllib.request.urlopen(HEALTH, timeout=timeout) as r:
            return json.loads(r.read().decode('utf-8'))
    except Exception:
        return None


def _spawn_bg(cmd, logpath, env=None):
    """后台脱离启动子进程，避免随调用它的终端/作业组被回收。"""
    ops._ensure_dirs()
    log = open(logpath, 'a', encoding='utf-8')
    try:
        flags = 0
        if os.name == 'nt':
            flags = (getattr(subprocess, 'DETACHED_PROCESS', 0)
                     | getattr(subprocess, 'CREATE_NEW_PROCESS_GROUP', 0)
                     | getattr(subprocess, 'CREATE_BREAKAWAY_FROM_JOB', 0x01000000))
            try:
                p = subprocess.Popen(cmd, cwd=ROOT, env=env, stdout=log,
                                     stderr=subprocess.STDOUT, stdin=subprocess.DEVNULL,
                                     creationflags=flags)
            except OSError:
                flags &= ~0x01000000
                p = subprocess.Popen(cmd, cwd=ROOT, env=env, stdout=log,
                                     stderr=subprocess.STDOUT, stdin=subprocess.DEVNULL,
                                     creationflags=flags)
        else:
            p = subprocess.Popen(cmd, cwd=ROOT, env=env, stdout=log,
                                 stderr=subprocess.STDOUT, stdin=subprocess.DEVNULL,
                                 start_new_session=True)
        return p.pid
    finally:
        log.close()


def _pyw():
    """Windows 优先使用无控制台的 pythonw.exe，避免开机自启弹黑框。"""
    cand = os.path.join(os.path.dirname(sys.executable), 'pythonw.exe')
    return cand if os.name == 'nt' and os.path.exists(cand) else sys.executable


def _py():
    """始终返回控制台版 python.exe（即使当前由 pythonw.exe 调起）。"""
    exe = sys.executable or ''
    if os.name == 'nt' and os.path.basename(exe).lower() == 'pythonw.exe':
        cand = os.path.join(os.path.dirname(exe), 'python.exe')
        if os.path.exists(cand):
            return cand
    return exe


def start():
    ops._ensure_dirs()
    h = _health()
    if h and h.get('ok'):
        pid = open(PID_FILE).read().strip() if os.path.exists(PID_FILE) else '?'
        print(json.dumps({'ok': True, 'already_running': True, 'pid': pid, 'health': h}, ensure_ascii=False))
        return
    pf = ops.preflight(HOST, PORT)
    if not pf['ok']:
        print(json.dumps({'ok': False, 'stage': 'preflight', 'preflight': pf}, ensure_ascii=False, indent=2))
        sys.exit(1)
    env = os.environ.copy()
    env['STRATEGY_HOST'] = HOST
    env['STRATEGY_PORT'] = str(PORT)
    pid = _spawn_bg([_py(), MAIN], LOG_FILE, env)
    with open(PID_FILE, 'w', encoding='ascii') as f:
        f.write(str(pid))
    for _ in range(30):
        h = _health()
        if h and h.get('ok'):
            print(json.dumps({'ok': True, 'started': True, 'pid': pid,
                              'url': f'http://{HOST}:{PORT}', 'health': h}, ensure_ascii=False))
            return
        if not _alive(pid):
            break
        time.sleep(0.5)
    print(json.dumps({'ok': False, 'stage': 'health_timeout', 'pid': pid,
                      'log': LOG_FILE}, ensure_ascii=False))
    sys.exit(1)


def stop():
    pid = open(PID_FILE).read().strip() if os.path.exists(PID_FILE) else None
    killed = False
    if pid and _alive(pid):
        try:
            if os.name == 'nt':
                subprocess.run(['taskkill', '/PID', str(pid), '/F'],
                               stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
            else:
                os.kill(int(pid), signal.SIGTERM)
            killed = True
            for _ in range(20):
                if not _alive(pid):
                    break
                time.sleep(0.2)
        except Exception as e:
            print(json.dumps({'ok': False, 'error': str(e)}, ensure_ascii=False))
            sys.exit(1)
    if os.path.exists(PID_FILE):
        os.remove(PID_FILE)
    print(json.dumps({'ok': True, 'stopped': killed, 'was_pid': pid}, ensure_ascii=False))


def status():
    pid = open(PID_FILE).read().strip() if os.path.exists(PID_FILE) else None
    wpid = open(WD_PID_FILE).read().strip() if os.path.exists(WD_PID_FILE) else None
    print(json.dumps({'alive': _alive(pid) if pid else False, 'pid': pid,
                      'health': _health(),
                      'watchdog_alive': _alive(wpid) if wpid else False, 'watchdog_pid': wpid,
                      'autostart': os.path.exists(_startup_lnk()) if os.name == 'nt' else False,
                      'backups': [os.path.basename(b['path']) for b in ops.list_backups()[:3]]},
                     ensure_ascii=False, indent=2))


def _startup_lnk():
    return os.path.join(os.environ.get('APPDATA', ''), 'Microsoft', 'Windows',
                        'Start Menu', 'Programs', 'Startup', 'StockPan Strategy Watchdog.lnk')


def watchdog_once():
    import watchdog
    ok = watchdog.check_once()
    print(json.dumps({'ok': ok, 'health': _health()}, ensure_ascii=False))
    if not ok:
        sys.exit(1)


def watchdog_start():
    pid = open(WD_PID_FILE).read().strip() if os.path.exists(WD_PID_FILE) else None
    if pid and _alive(pid):
        print(json.dumps({'ok': True, 'already_running': True, 'pid': pid}, ensure_ascii=False))
        return
    env = os.environ.copy()
    env['STRATEGY_HOST'] = HOST
    env['STRATEGY_PORT'] = str(PORT)
    pid = _spawn_bg([_pyw(), WATCHDOG], WD_LOG_FILE, env)
    with open(WD_PID_FILE, 'w', encoding='ascii') as f:
        f.write(str(pid))
    time.sleep(0.6)
    print(json.dumps({'ok': _alive(pid), 'started': True, 'pid': pid,
                      'log': WD_LOG_FILE}, ensure_ascii=False))


def watchdog_stop():
    pid = open(WD_PID_FILE).read().strip() if os.path.exists(WD_PID_FILE) else None
    killed = False
    if pid and _alive(pid):
        if os.name == 'nt':
            subprocess.run(['taskkill', '/PID', str(pid), '/F'],
                           stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
        else:
            os.kill(int(pid), signal.SIGTERM)
        killed = True
    if os.path.exists(WD_PID_FILE):
        os.remove(WD_PID_FILE)
    print(json.dumps({'ok': True, 'stopped': killed, 'was_pid': pid}, ensure_ascii=False))


def install_autostart():
    if os.name != 'nt':
        print(json.dumps({'ok': False, 'error': '仅 Windows 支持启动文件夹自启'}, ensure_ascii=False))
        sys.exit(1)
    lnk = _startup_lnk()
    parent = os.path.dirname(lnk)
    if not os.path.isdir(parent):
        os.makedirs(parent, exist_ok=True)
    ps = ("$s=(New-Object -ComObject WScript.Shell).CreateShortcut('" + lnk + "');"
          "$s.TargetPath='" + _pyw() + "';"
          "$s.Arguments='\"" + WATCHDOG + "\"';"
          "$s.WorkingDirectory='" + ROOT + "';"
          "$s.Description='StockPan Strategy Backend Watchdog';"
          "$s.Save()")
    r = subprocess.run(['powershell', '-NoProfile', '-Command', ps],
                       capture_output=True, text=True)
    if r.returncode != 0:
        print(json.dumps({'ok': False, 'stage': 'shortcut', 'error': r.stderr}, ensure_ascii=False))
        sys.exit(1)
    start()
    watchdog_start()
    print(json.dumps({'ok': True, 'autostart': lnk, 'host': HOST, 'port': PORT}, ensure_ascii=False))


def uninstall_autostart():
    watchdog_stop()
    lnk = _startup_lnk()
    removed = False
    if os.path.exists(lnk):
        os.remove(lnk)
        removed = True
    print(json.dumps({'ok': True, 'autostart_removed': removed}, ensure_ascii=False))


if __name__ == '__main__':
    cmd = sys.argv[1] if len(sys.argv) > 1 else 'status'
    if cmd == 'start':
        start()
    elif cmd == 'stop':
        stop()
    elif cmd == 'restart':
        stop()
        start()
    elif cmd == 'status':
        status()
    elif cmd == 'backup':
        print(json.dumps(ops.backup_db(force=True), ensure_ascii=False, indent=2))
    elif cmd == 'preflight':
        print(json.dumps(ops.preflight(HOST, PORT), ensure_ascii=False, indent=2))
    elif cmd == 'watchdog':
        watchdog_once()
    elif cmd == 'watchdog-start':
        watchdog_start()
    elif cmd == 'watchdog-stop':
        watchdog_stop()
    elif cmd == 'install-autostart':
        install_autostart()
    elif cmd == 'uninstall-autostart':
        uninstall_autostart()
    else:
        print(__doc__)
        sys.exit(2)
