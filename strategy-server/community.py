# -*- coding: utf-8 -*-
"""策略社区互动（二期）：公开策略浏览/搜索/排序、发布与撤回、点赞、收藏、评论。
- 仅 visibility='public' 的策略对社区可见；作者可随时撤回为 private。
- 所有展示内容走统一违禁词校验；常驻「不构成投资建议」提示。
"""
import json
import db
from common import check_words, COMMUNITY_DISCLAIMER


def _public_strategy(sid: int, user_id: int):
    row = db.query('SELECT s.*, u.username AS author FROM strategies s '
                   'JOIN users u ON u.id=s.user_id WHERE s.id=?', (sid,), one=True)
    if not row or row['visibility'] != 'public':
        return None
    return row


def _stat(sid: int, user_id: int) -> dict:
    likes = db.query('SELECT COUNT(*) AS c FROM community_likes WHERE strategy_id=?', (sid,), one=True)['c']
    favs = db.query('SELECT COUNT(*) AS c FROM community_favorites WHERE strategy_id=?', (sid,), one=True)['c']
    cmts = db.query('SELECT COUNT(*) AS c FROM community_comments WHERE strategy_id=?', (sid,), one=True)['c']
    liked = bool(db.query('SELECT 1 FROM community_likes WHERE strategy_id=? AND user_id=?',
                          (sid, user_id), one=True)) if user_id else False
    faved = bool(db.query('SELECT 1 FROM community_favorites WHERE strategy_id=? AND user_id=?',
                          (sid, user_id), one=True)) if user_id else False
    return {'likes': int(likes), 'favorites': int(favs), 'comments': int(cmts),
            'liked': liked, 'favorited': faved}


def card(row, user_id: int) -> dict:
    d = {'id': row['id'], 'userId': row['user_id'], 'author': row['author'],
         'name': row['name'], 'desc': row['desc'], 'tags': row['tags'],
         'version': row['version'], 'createdAt': row['created_at'], 'updatedAt': row['updated_at'],
         'isMine': row['user_id'] == user_id}
    d.update(_stat(row['id'], user_id))
    return d


def list_public(user_id: int, q: str = '', sort: str = 'latest', limit: int = 50) -> dict:
    limit = max(1, min(200, int(limit or 50)))
    rows = db.query("SELECT s.*, u.username AS author FROM strategies s JOIN users u ON u.id=s.user_id "
                    "WHERE s.visibility='public' ORDER BY s.updated_at DESC", ())
    items = [card(r, user_id) for r in rows]
    if q:
        kw = q.strip().lower()
        items = [x for x in items if kw in (x['name'] + ' ' + x['desc'] + ' ' + x['tags'] + ' ' + x['author']).lower()]
    if sort == 'likes':
        items.sort(key=lambda x: (x['likes'], x['updatedAt']), reverse=True)
    elif sort == 'favorites':
        items.sort(key=lambda x: (x['favorites'], x['updatedAt']), reverse=True)
    return {'ok': True, 'list': items[:limit], 'total': len(items), 'disclaimer': COMMUNITY_DISCLAIMER}


def detail(sid: int, user_id: int) -> dict:
    row = _public_strategy(sid, user_id)
    if not row:
        return None
    d = card(row, user_id)
    d['spec'] = json.loads(row['spec_json'])
    d['comments'] = comments(sid)
    d['disclaimer'] = COMMUNITY_DISCLAIMER
    return d


def publish(sid: int, user_id: int, visibility: str) -> dict:
    if visibility not in ('public', 'private'):
        raise ValueError('visibility 仅支持 public / private')
    row = db.query('SELECT * FROM strategies WHERE id=? AND user_id=?', (sid, user_id), one=True)
    if not row:
        raise LookupError('策略不存在或无权操作')
    check_words(row['name']); check_words(row['desc'])
    db.execute('UPDATE strategies SET visibility=?,updated_at=? WHERE id=?', (visibility, db.now(), sid))
    return {'ok': True, 'id': sid, 'visibility': visibility}


def toggle(table: str, sid: int, user_id: int) -> dict:
    if table not in ('community_likes', 'community_favorites'):
        raise ValueError('invalid table')
    if not _public_strategy(sid, user_id):
        raise LookupError('公开策略不存在')
    exists = db.query(f'SELECT 1 FROM {table} WHERE user_id=? AND strategy_id=?', (user_id, sid), one=True)
    if exists:
        db.execute(f'DELETE FROM {table} WHERE user_id=? AND strategy_id=?', (user_id, sid))
        on = False
    else:
        db.execute(f'INSERT INTO {table}(user_id,strategy_id,created_at) VALUES(?,?,?)',
                   (user_id, sid, db.now()))
        on = True
    st = _stat(sid, user_id)
    return {'ok': True, 'active': on, 'likes': st['likes'], 'favorites': st['favorites']}


def comments(sid: int) -> list:
    rows = db.query('SELECT c.id,c.strategy_id,c.user_id,c.content,c.created_at,u.username AS author '
                    'FROM community_comments c JOIN users u ON u.id=c.user_id '
                    'WHERE c.strategy_id=? ORDER BY c.id DESC LIMIT 100', (sid,))
    return [dict(r) for r in rows]


def add_comment(sid: int, user_id: int, content: str) -> dict:
    if not _public_strategy(sid, user_id):
        raise LookupError('公开策略不存在')
    c = (content or '').strip()
    if not (1 <= len(c) <= 300):
        raise ValueError('评论内容需 1~300 字')
    check_words(c)
    cid = db.execute('INSERT INTO community_comments(strategy_id,user_id,content,created_at) VALUES(?,?,?,?)',
                     (sid, user_id, c, db.now()))
    return {'ok': True, 'id': cid, 'list': comments(sid)}


def delete_comment(cid: int, user_id: int) -> dict:
    row = db.query('SELECT * FROM community_comments WHERE id=?', (cid,), one=True)
    if not row or row['user_id'] != user_id:
        raise LookupError('评论不存在或无权删除')
    db.execute('DELETE FROM community_comments WHERE id=?', (cid,))
    return {'ok': True}


def me_summary(user_id: int) -> dict:
    pub = db.query("SELECT COUNT(*) AS c FROM strategies WHERE user_id=? AND visibility='public'", (user_id,), one=True)['c']
    liked = db.query('SELECT COUNT(*) AS c FROM community_likes WHERE user_id=?', (user_id,), one=True)['c']
    fav = db.query('SELECT COUNT(*) AS c FROM community_favorites WHERE user_id=?', (user_id,), one=True)['c']
    cmt = db.query('SELECT COUNT(*) AS c FROM community_comments WHERE user_id=?', (user_id,), one=True)['c']
    return {'ok': True, 'published': int(pub), 'liked': int(liked),
            'favorites': int(fav), 'comments': int(cmt), 'disclaimer': COMMUNITY_DISCLAIMER}
