# -*- coding: utf-8 -*-
"""策略后端运维与数据安全：启动自检、SQLite 在线备份/恢复、请求与异常日志。

用法：
  python ops.py preflight              启动自检（依赖 / 数据库 / 端口 / 备份）
  python ops.py backup [--force]       SQLite 在线热备份（保留最近 30 份）
  python ops.py restore <backup.db>    校验备份并恢复（请先停止服务）
  python ops.py clean-e2e              清理 e2e_ 开头的联调测试账号
  python ops.py status                 查看当前进程与最近备份

服务启动时会调用 preflight() 与 backup_if_needed()，并通过 install_middleware(app)
挂上请求日志与统一异常兜底。
"""
import os
import sys
import json
import time
import shutil
import sqlite3
import datetime
import socket
import traceback

ROOT = os.path.dirname(os.path.abspath(__file__))
DB_PATH = os.path.join(ROOT, 'strategy.db')
BACKUP_DIR = os.path.join(ROOT, 'backups')
LOG_DIR = os.path.join(ROOT, 'logs')
RUN_DIR = os.path.join(ROOT, 'run')
KEEP_BACKUPS = 30
LOG_MAX_BYTES = 2 * 1024 * 1024
REQUIRED_TABLES = (
    'users', 'tokens', 'strategies', 'strategy_versions', 'backtests', 'kline_cache',
    'sim_accounts', 'sim_positions', 'sim_trades', 'sim_equity',
    'community_likes', 'community_favorites', 'community_comments',
    'monitor_watches', 'signal_alerts'
)


def _ensure_dirs():
    for d in (BACKUP_DIR, LOG_DIR, RUN_DIR):
        os.makedirs(d, exist_ok=True)


def _rotate_write(path, line):
    _ensure_dirs()
    try:
        if os.path.exists(path) and os.path.getsize(path) > LOG_MAX_BYTES:
            os.replace(path, path + '.1')
        with open(path, 'a', encoding='utf-8') as f:
            f.write(line)
    except OSError:
        pass  # 日志失败绝不影响主流程


def log_access(method, path, status, ms, client=''):
    now = datetime.datetime.now().strftime('%Y-%m-%d %H:%M:%S')
    _rotate_write(os.path.join(LOG_DIR, 'access.log'),
                  f'{now} {client} {method} {path} {status} {ms}ms\n')


def log_error(scope, exc):
    now = datetime.datetime.now().strftime('%Y-%m-%d %H:%M:%S')
    _rotate_write(os.path.join(LOG_DIR, 'error.log'),
                  f'{now} [{scope}] {type(exc).__name__}: {exc}\n{traceback.format_exc()}\n')


def list_backups():
    if not os.path.isdir(BACKUP_DIR):
        return []
    items = []
    for name in os.listdir(BACKUP_DIR):
        if not name.endswith('.db'):
            continue
        p = os.path.join(BACKUP_DIR, name)
        st = os.stat(p)
        items.append({'name': name, 'path': p, 'size': st.st_size, 'mtime': st.st_mtime})
    return sorted(items, key=lambda x: x['mtime'], reverse=True)


def backup_db(force=False, keep=KEEP_BACKUPS):
    """SQLite 在线热备份，不锁业务、不中断 WAL 写入。"""
    _ensure_dirs()
    if not os.path.exists(DB_PATH):
        raise FileNotFoundError('数据库不存在: ' + DB_PATH)
    today = datetime.date.today().isoformat()
    if not force:
        for b in list_backups():
            if datetime.datetime.fromtimestamp(b['mtime']).date().isoformat() == today and \
                    not b['name'].startswith('pre_restore_'):
                return {'ok': True, 'skipped': True, 'path': b['path'], 'size': b['size']}
    stamp = datetime.datetime.now().strftime('%Y%m%d_%H%M%S')
    dest = os.path.join(BACKUP_DIR, f'strategy_{stamp}.db')
    src = sqlite3.connect(DB_PATH)
    dst = None
    try:
        dst = sqlite3.connect(dest)
        src.backup(dst)
        # 校验备份完整性
        chk = dst.execute('PRAGMA integrity_check').fetchone()[0]
        if chk != 'ok':
            raise RuntimeError('备份完整性校验失败: ' + str(chk))
    finally:
        if dst:
            dst.close()
        src.close()
    size = os.path.getsize(dest)
    items = list_backups()
    for old in items[keep:]:
        try:
            os.remove(old['path'])
        except OSError:
            pass
    return {'ok': True, 'skipped': False, 'path': dest, 'size': size}


def backup_if_needed():
    try:
        return backup_db(force=False)
    except Exception as e:
        log_error('backup', e)
        return {'ok': False, 'error': str(e)}


def restore_db(path):
    """恢复前先校验备份并热备当前库；需在服务停止后执行。"""
    if not os.path.isfile(path):
        raise FileNotFoundError('备份文件不存在: ' + path)
    chk = sqlite3.connect(path).execute('PRAGMA integrity_check').fetchone()[0]
    if chk != 'ok':
        raise RuntimeError('备份文件损坏，拒绝恢复: ' + str(chk))
    if os.path.exists(DB_PATH):
        stamp = datetime.datetime.now().strftime('%Y%m%d_%H%M%S')
        safe = os.path.join(BACKUP_DIR, f'pre_restore_{stamp}.db')
        shutil.copy2(DB_PATH, safe)
    for suffix in ('-wal', '-shm'):
        if os.path.exists(DB_PATH + suffix):
            os.remove(DB_PATH + suffix)
    shutil.copy2(path, DB_PATH)
    c = sqlite3.connect(DB_PATH)
    try:
        c.execute('PRAGMA journal_mode=WAL')
        c.execute('PRAGMA integrity_check').fetchone()
    finally:
        c.close()
    return {'ok': True, 'restored_from': path, 'target': DB_PATH}


def db_integrity():
    c = sqlite3.connect(DB_PATH)
    try:
        chk = c.execute('PRAGMA integrity_check').fetchone()[0]
        mode = c.execute('PRAGMA journal_mode').fetchone()[0]
        tables = [r[0] for r in c.execute("SELECT name FROM sqlite_master WHERE type='table'")]
        return {
            'ok': chk == 'ok',
            'integrity': chk,
            'journal_mode': mode,
            'missing_tables': [t for t in REQUIRED_TABLES if t not in tables],
            'table_count': len(tables),
            'users': c.execute('SELECT COUNT(*) FROM users').fetchone()[0] if 'users' in tables else -1,
            'strategies': c.execute('SELECT COUNT(*) FROM strategies').fetchone()[0] if 'strategies' in tables else -1,
            'kline_cache': c.execute('SELECT COUNT(*) FROM kline_cache').fetchone()[0] if 'kline_cache' in tables else -1,
        }
    finally:
        c.close()


def preflight(host='127.0.0.1', port=8018):
    deps = {}
    for name in ('baostock', 'pandas', 'numpy', 'vectorbt', 'fastapi', 'uvicorn'):
        try:
            m = __import__(name)
            deps[name] = getattr(m, '__version__', 'installed')
        except Exception as e:
            deps[name] = 'MISSING: ' + str(e)
    try:
        db = db_integrity()
    except Exception as e:
        db = {'ok': False, 'error': str(e)}
    sock = socket.socket()
    sock.settimeout(0.4)
    port_busy = sock.connect_ex((host, port)) == 0
    sock.close()
    usage = shutil.disk_usage(ROOT)
    backups = list_backups()
    return {
        'ok': db.get('ok') and all(not str(v).startswith('MISSING') for v in deps.values()),
        'deps': deps,
        'db': db,
        'port_busy': port_busy,
        'disk_free_gb': round(usage.free / (1024 ** 3), 2),
        'backup_count': len(backups),
        'last_backup': os.path.basename(backups[0]['path']) if backups else None,
        'host': host,
        'port': port,
    }


def install_middleware(app):
    """请求日志 + 未捕获异常兜底（对客户端不暴露堆栈）。"""
    from fastapi.responses import JSONResponse

    @app.middleware('http')
    async def _ops_middleware(request, call_next):
        t0 = time.perf_counter()
        path = request.url.path
        client = request.client.host if request.client else ''
        try:
            resp = await call_next(request)
            ms = int((time.perf_counter() - t0) * 1000)
            if path.startswith('/api/'):
                log_access(request.method, path, resp.status_code, ms, client)
            return resp
        except Exception as e:
            log_error(path, e)
            ms = int((time.perf_counter() - t0) * 1000)
            log_access(request.method, path, 500, ms, client)
            return JSONResponse(status_code=500, content={
                'ok': False, 'error': '服务器内部错误，请查看本机 logs/error.log'
            })


def cleanup_test_accounts(prefix='e2e_'):
    """仅清理联调测试账号及其全部关联数据，保留真实用户与行情缓存。"""
    c = sqlite3.connect(DB_PATH)
    try:
        ids = [r[0] for r in c.execute('SELECT id FROM users WHERE username LIKE ?', (prefix + '%',))]
        if not ids:
            return {'ok': True, 'removed_users': 0}
        qi = ','.join('?' * len(ids))
        sids = [r[0] for r in c.execute(f'SELECT id FROM strategies WHERE user_id IN ({qi})', ids)]
        qs = ','.join('?' * len(sids)) if sids else 'NULL'
        for t in ('signal_alerts', 'monitor_watches', 'community_comments',
                  'community_likes', 'community_favorites', 'backtests'):
            c.execute(f'DELETE FROM {t} WHERE user_id IN ({qi}) OR strategy_id IN ({qs})', ids + sids)
        if sids:
            c.execute(f'DELETE FROM strategy_versions WHERE strategy_id IN ({qs})', sids)
        c.execute(f'DELETE FROM sim_trades WHERE user_id IN ({qi}) OR strategy_id IN ({qs})', ids + sids)
        for t in ('sim_equity', 'sim_positions', 'sim_accounts', 'tokens', 'strategies'):
            c.execute(f'DELETE FROM {t} WHERE user_id IN ({qi})', ids)
        c.execute(f'DELETE FROM users WHERE id IN ({qi})', ids)
        c.commit()
        return {'ok': True, 'removed_users': len(ids), 'removed_strategies': len(sids)}
    finally:
        c.close()


if __name__ == '__main__':
    cmd = sys.argv[1] if len(sys.argv) > 1 else 'status'
    if cmd == 'preflight':
        host = os.environ.get('STRATEGY_HOST', '127.0.0.1')
        port = int(os.environ.get('STRATEGY_PORT', '8018'))
        print(json.dumps(preflight(host, port), ensure_ascii=False, indent=2))
    elif cmd == 'backup':
        print(json.dumps(backup_db(force='--force' in sys.argv), ensure_ascii=False, indent=2))
    elif cmd == 'restore':
        if len(sys.argv) < 3:
            print('usage: python ops.py restore <backup.db>')
            sys.exit(2)
        print(json.dumps(restore_db(sys.argv[2]), ensure_ascii=False, indent=2))
    elif cmd == 'clean-e2e':
        print(json.dumps(cleanup_test_accounts(), ensure_ascii=False, indent=2))
    else:
        pid_file = os.path.join(RUN_DIR, 'server.pid')
        pid = open(pid_file).read().strip() if os.path.exists(pid_file) else None
        print(json.dumps({
            'pid_file': pid,
            'backups': [{'name': os.path.basename(b['path']), 'size': b['size']} for b in list_backups()[:5]],
            'logs': [os.path.join(LOG_DIR, n) for n in ('access.log', 'error.log') if os.path.exists(os.path.join(LOG_DIR, n))]
        }, ensure_ascii=False, indent=2))
