# -*- coding: utf-8 -*-
"""SQLite storage: users, usage, settings."""
import logging
import os
import sqlite3
import time

from config import DB_PATH, LOG_PATH

os.makedirs(os.path.dirname(LOG_PATH) or ".", exist_ok=True)
logging.basicConfig(filename=LOG_PATH, level=logging.INFO,
                    format="%(asctime)s %(levelname)s %(message)s")
log = logging.getLogger("recon")


def db():
    c = sqlite3.connect(DB_PATH, timeout=10)
    c.row_factory = sqlite3.Row
    return c


def init_db():
    c = db()
    c.executescript("""
    CREATE TABLE IF NOT EXISTS users(
      uid INTEGER PRIMARY KEY, username TEXT, first_seen INTEGER, last_seen INTEGER,
      banned INTEGER DEFAULT 0, invited_by INTEGER, runs INTEGER DEFAULT 0, lang TEXT);
    CREATE TABLE IF NOT EXISTS usage(id INTEGER PRIMARY KEY, uid INTEGER, tool TEXT, ts INTEGER, ok INTEGER);
    CREATE TABLE IF NOT EXISTS settings(key TEXT PRIMARY KEY, value TEXT);
    CREATE INDEX IF NOT EXISTS idx_usage_uid_ts ON usage(uid, ts);
    """)
    c.commit(); c.close()


def setting(k, d=None):
    c = db(); r = c.execute("SELECT value FROM settings WHERE key=?", (k,)).fetchone(); c.close()
    return r["value"] if r else d


def set_setting(k, v):
    c = db()
    c.execute("INSERT INTO settings(key,value) VALUES(?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value", (k, str(v)))
    c.commit(); c.close()


def tool_enabled(tid):
    return setting("tool:" + tid, "1") == "1"


def touch(u):
    uid = u.get("id")
    if not uid:
        return None
    now = int(time.time())
    c = db()
    row = c.execute("SELECT * FROM users WHERE uid=?", (uid,)).fetchone()
    if row is None:
        c.execute("INSERT INTO users(uid,username,first_seen,last_seen) VALUES(?,?,?,?)",
                  (uid, u.get("username") or "", now, now))
        c.commit()
        row = c.execute("SELECT * FROM users WHERE uid=?", (uid,)).fetchone()
        log.info("new user %s @%s", uid, u.get("username"))
    else:
        c.execute("UPDATE users SET last_seen=?, username=? WHERE uid=?", (now, u.get("username") or row["username"], uid))
        c.commit()
    c.close()
    return row
