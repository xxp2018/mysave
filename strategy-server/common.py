# -*- coding: utf-8 -*-
"""共享合规校验：禁止收益承诺与荐股类表述。"""
from fastapi import HTTPException

FORBIDDEN_WORDS = ['稳赚', '必涨', '保本', '包赚', '内部消息', ' guaranteed', '翻倍']
COMMUNITY_DISCLAIMER = '社区内容仅为个人学习交流，不构成投资建议，不承诺收益，不接实盘；历史回测不代表未来表现。'


def check_words(text: str):
    t = (text or '').lower()
    for w in FORBIDDEN_WORDS:
        if w in t:
            raise HTTPException(400, f'内容包含违规话术「{w}」：平台禁止收益承诺与荐股类表述')
