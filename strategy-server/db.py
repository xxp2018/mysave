# -*- coding: utf-8 -*-
"""策略平台后端 - SQLite 存储层（零部署起步，接口层与 MySQL 迁移兼容）
表结构：
  users(id, username, pw_hash, pw_salt, created_at)
  tokens(token, user_id, created_at, expires_at)          -- 简化版会话；生产可换 JWT
  strategies(id, user_id, name, desc, tags, visibility,   -- visibility: private/public
             version, spec_json, created_at, updated_at)
  strategy_versions(id, strategy_id, version, spec_json, created_at)  -- 版本快照，可追溯
  backtests(id, strategy_id, user_id, secid, name, start_date, end_date,
             period, adjust, report_json, created_at)     -- 回测报告落库
  kline_cache(secid, adjust, date, ...)                   -- 日K缓存
  -- 二期：虚拟模拟账户仿真
  sim_accounts(user_id, init_cash, cash, last_date, created_at, updated_at)
  sim_positions(user_id, secid, size, avg_cost, opened_at)
  sim_trades(id, user_id, secid, strategy_id, side, date, price, size, amount, fee, tax, pnl, created_at)
  sim_equity(user_id, date, equity, cash, position_value)
  -- 二期：策略社区互动
  community_likes(user_id, strategy_id, created_at)
  community_favorites(user_id, strategy_id, created_at)
  community_comments(id, strategy_id, user_id, content, created_at)
  -- 二期：信号监控与漂移告警
  monitor_watches(id, user_id, strategy_id, secid, adjust, created_at)
  signal_alerts(id, user_id, strategy_id, secid, type, level, title, detail, alert_date, read, created_at)
"""
import os, sqlite3, threading, time

DB_PATH = os.environ.get('STRATEGY_DB', os.path.join(os.path.dirname(__file__), 'strategy.db'))
_lock = threading.RLock()

SCHEMA = """
CREATE TABLE IF NOT EXISTS users (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  username TEXT UNIQUE NOT NULL,
  pw_hash TEXT NOT NULL,
  pw_salt TEXT NOT NULL,
  created_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS tokens (
  token TEXT PRIMARY KEY,
  user_id INTEGER NOT NULL,
  created_at TEXT NOT NULL,
  expires_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS strategies (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id INTEGER NOT NULL,
  name TEXT NOT NULL,
  desc TEXT DEFAULT '',
  tags TEXT DEFAULT '',
  visibility TEXT NOT NULL DEFAULT 'private',
  version INTEGER NOT NULL DEFAULT 1,
  spec_json TEXT NOT NULL,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS strategy_versions (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  strategy_id INTEGER NOT NULL,
  version INTEGER NOT NULL,
  spec_json TEXT NOT NULL,
  created_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS backtests (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  strategy_id INTEGER,
  user_id INTEGER NOT NULL,
  secid TEXT NOT NULL,
  name TEXT DEFAULT '',
  start_date TEXT NOT NULL,
  end_date TEXT NOT NULL,
  period TEXT NOT NULL DEFAULT 'd',
  adjust TEXT NOT NULL DEFAULT 'qfq',
  report_json TEXT NOT NULL,
  created_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS kline_cache (
  secid TEXT NOT NULL,
  adjust TEXT NOT NULL,
  date TEXT NOT NULL,
  open REAL, high REAL, low REAL, close REAL,
  volume REAL, amount REAL, turnover REAL, pct_chg REAL,
  PRIMARY KEY(secid, adjust, date)
);
CREATE TABLE IF NOT EXISTS sim_accounts (
  user_id INTEGER PRIMARY KEY,
  init_cash REAL NOT NULL DEFAULT 1000000,
  cash REAL NOT NULL DEFAULT 1000000,
  last_date TEXT DEFAULT '',
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS sim_positions (
  user_id INTEGER NOT NULL,
  secid TEXT NOT NULL,
  size REAL NOT NULL DEFAULT 0,
  avg_cost REAL NOT NULL DEFAULT 0,
  opened_at TEXT DEFAULT '',
  PRIMARY KEY(user_id, secid)
);
CREATE TABLE IF NOT EXISTS sim_trades (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id INTEGER NOT NULL,
  secid TEXT NOT NULL,
  strategy_id INTEGER,
  side TEXT NOT NULL,
  date TEXT NOT NULL,
  price REAL NOT NULL,
  size REAL NOT NULL,
  amount REAL NOT NULL,
  fee REAL NOT NULL DEFAULT 0,
  tax REAL NOT NULL DEFAULT 0,
  pnl REAL DEFAULT 0,
  created_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS sim_equity (
  user_id INTEGER NOT NULL,
  date TEXT NOT NULL,
  equity REAL NOT NULL,
  cash REAL NOT NULL,
  position_value REAL NOT NULL,
  PRIMARY KEY(user_id, date)
);
CREATE TABLE IF NOT EXISTS community_likes (
  user_id INTEGER NOT NULL,
  strategy_id INTEGER NOT NULL,
  created_at TEXT NOT NULL,
  PRIMARY KEY(user_id, strategy_id)
);
CREATE TABLE IF NOT EXISTS community_favorites (
  user_id INTEGER NOT NULL,
  strategy_id INTEGER NOT NULL,
  created_at TEXT NOT NULL,
  PRIMARY KEY(user_id, strategy_id)
);
CREATE TABLE IF NOT EXISTS community_comments (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  strategy_id INTEGER NOT NULL,
  user_id INTEGER NOT NULL,
  content TEXT NOT NULL,
  created_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS monitor_watches (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id INTEGER NOT NULL,
  strategy_id INTEGER NOT NULL,
  secid TEXT NOT NULL,
  adjust TEXT NOT NULL DEFAULT 'qfq',
  last_scan_at TEXT DEFAULT '',
  last_signal TEXT DEFAULT '',
  last_alert_count INTEGER DEFAULT 0,
  created_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS signal_alerts (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id INTEGER NOT NULL,
  strategy_id INTEGER,
  secid TEXT DEFAULT '',
  type TEXT NOT NULL,
  level TEXT NOT NULL DEFAULT 'info',
  title TEXT NOT NULL,
  detail TEXT DEFAULT '',
  alert_date TEXT DEFAULT '',
  read INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_strategies_user ON strategies(user_id);
CREATE INDEX IF NOT EXISTS idx_versions_strategy ON strategy_versions(strategy_id);
CREATE INDEX IF NOT EXISTS idx_backtests_user ON backtests(user_id);
CREATE INDEX IF NOT EXISTS idx_strategies_vis ON strategies(visibility, updated_at);
CREATE INDEX IF NOT EXISTS idx_sim_trades_user ON sim_trades(user_id, date);
CREATE INDEX IF NOT EXISTS idx_sim_equity_user ON sim_equity(user_id, date);
CREATE INDEX IF NOT EXISTS idx_comments_strategy ON community_comments(strategy_id);
CREATE INDEX IF NOT EXISTS idx_alerts_user ON signal_alerts(user_id, read, id);
"""


def now() -> str:
    return time.strftime('%Y-%m-%d %H:%M:%S')


def connect() -> sqlite3.Connection:
    conn = sqlite3.connect(DB_PATH, timeout=15)
    conn.row_factory = sqlite3.Row
    conn.execute('PRAGMA journal_mode=WAL')
    conn.execute('PRAGMA foreign_keys=ON')
    return conn


def init():
    with _lock:
        conn = connect()
        try:
            conn.executescript(SCHEMA)
            conn.commit()
        finally:
            conn.close()


def query(sql: str, args=(), one=False):
    with _lock:
        conn = connect()
        try:
            cur = conn.execute(sql, args)
            rows = cur.fetchall()
            return (rows[0] if rows else None) if one else rows
        finally:
            conn.close()


def execute(sql: str, args=()) -> int:
    """写操作，返回 lastrowid"""
    with _lock:
        conn = connect()
        try:
            cur = conn.execute(sql, args)
            conn.commit()
            return cur.lastrowid
        finally:
            conn.close()
