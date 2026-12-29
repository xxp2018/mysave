# -*- coding: utf-8 -*-
"""账户鉴权：用户名 + 密码（pbkdf2_hmac-sha256），不记明文不存可逆；bearer token 会话（7 天）。"""
import hashlib, secrets, time
from fastapi import Header, HTTPException
import db

TOKEN_TTL = 7 * 86400
MIN_USER, MAX_USER = 3, 32
MIN_PW = 6


def _hash(pw: str, salt: str) -> str:
    return hashlib.pbkdf2_hmac('sha256', pw.encode('utf-8'), salt.encode('utf-8'), 60000).hex()


def register(username: str, password: str) -> int:
    u = (username or '').strip()
    p = password or ''
    if not (MIN_USER <= len(u) <= MAX_USER) or not all(c.isalnum() or c in '_-' for c in u):
        raise HTTPException(400, f'用户名需 {MIN_USER}~{MAX_USER} 位字母/数字/下划线/横线')
    if len(p) < MIN_PW:
        raise HTTPException(400, f'密码至少 {MIN_PW} 位')
    if db.query('SELECT id FROM users WHERE username=?', (u,), one=True):
        raise HTTPException(409, '用户名已被占用')
    salt = secrets.token_hex(8)
    uid = db.execute(
        'INSERT INTO users(username, pw_hash, pw_salt, created_at) VALUES(?,?,?,?)',
        (u, _hash(p, salt), salt, db.now()))
    return uid


def login(username: str, password: str) -> dict:
    row = db.query('SELECT * FROM users WHERE username=?', ((username or '').strip(),), one=True)
    if not row or _hash(password or '', row['pw_salt']) != row['pw_hash']:
        raise HTTPException(401, '用户名或密码错误')
    token = secrets.token_hex(24)
    db.execute('INSERT INTO tokens(token, user_id, created_at, expires_at) VALUES(?,?,?,?)',
               (token, row['id'], db.now(), int(time.time()) + TOKEN_TTL))
    return {'token': token, 'userId': row['id'], 'username': row['username']}


def _clean_tokens():
    db.execute('DELETE FROM tokens WHERE expires_at < ?', (int(time.time()),))


def auth(authorization: str = Header(default='')) -> dict:
    """FastAPI 依赖：校验 Authorization: Bearer <token>，返回用户信息"""
    if not authorization.lower().startswith('bearer '):
        raise HTTPException(401, '未登录或凭证缺失')
    token = authorization[7:].strip()
    row = db.query(
        'SELECT t.user_id AS uid, t.expires_at AS exp, u.username AS name FROM tokens t '
        'JOIN users u ON u.id=t.user_id WHERE t.token=?', (token,), one=True)
    if not row:
        raise HTTPException(401, '登录已失效，请重新登录')
    if row['exp'] < time.time():
        raise HTTPException(401, '登录已过期，请重新登录')
    return {'userId': row['uid'], 'username': row['name']}
