# -*- coding: utf-8 -*-
"""Referrals: who joined through whom, and what that buys."""
from storage import db


def invites(uid):
    c = db(); n = c.execute("SELECT COUNT(*) n FROM users WHERE invited_by=?", (uid,)).fetchone()["n"]; c.close()
    return n
