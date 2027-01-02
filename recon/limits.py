# -*- coding: utf-8 -*-
"""Usage limits: 10 an hour, raised by invites, capped."""
import time

from config import BASE_LIMIT, MAX_LIMIT, PER_INVITE
from referrals import invites
from storage import db


def limit_for(uid):
    return min(MAX_LIMIT, BASE_LIMIT + PER_INVITE * invites(uid))


def used_last_hour(uid):
    c = db()
    n = c.execute("SELECT COUNT(*) n FROM usage WHERE uid=? AND ts>?", (uid, int(time.time()) - 3600)).fetchone()["n"]
    c.close()
    return n
