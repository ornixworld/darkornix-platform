#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""Webhook worker for the recon bot inside darkornix-platform.

The Node service receives Telegram updates at /api/recon/tg/<secret> and
forwards them here over loopback. This process owns the bot logic (bot.py),
talks to the Telegram API directly, and keeps its SQLite database.

State survives restarts through the platform's Postgres: the database is
restored on boot from /api/recon/state and pushed back on a timer.
"""
import collections
import json
import os
import queue
import shutil
import sqlite3
import sys
import threading
import time
import traceback
import urllib.error
import urllib.request
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, HERE)

import bot as B  # noqa: E402  (module reads its env at import)

PORT = int(os.environ.get("RECON_PORT", "9099"))
PLATFORM = os.environ.get("PLATFORM_URL", "http://127.0.0.1:3000").rstrip("/")
KEY = os.environ.get("RECON_INTERNAL_KEY", "")
DB_PATH = os.environ.get("DB_PATH", "/tmp/recon/recon.db")

Q = queue.Queue()
RECENT = collections.deque(maxlen=12)
ADMIN_IDS = set(x.strip() for x in os.environ.get("ADMIN_IDS", "").split(",") if x.strip())
STARTED = time.time()
PROCESSED = 0
FAILED = 0
LAST_ERROR = ""


def platform(method, path, body=None, raw=False, timeout=20):
    data = None
    headers = {"x-recon-key": KEY}
    if body is not None:
        if raw:
            data = body
            headers["content-type"] = "application/octet-stream"
        else:
            data = json.dumps(body).encode("utf-8")
            headers["content-type"] = "application/json"
    req = urllib.request.Request(PLATFORM + path, data=data, headers=headers, method=method)
    with urllib.request.urlopen(req, timeout=timeout) as r:
        return r.status, r.read()


def seed_maigret_db():
    """The project carries Maigret's 32k-site database; no download on first run."""
    src = os.path.join(HERE, "data", "maigret-data.json")
    dst_dir = os.path.expanduser("~/.maigret")
    dst = os.path.join(dst_dir, "data.json")
    try:
        if os.path.exists(src) and not os.path.exists(dst):
            os.makedirs(dst_dir, exist_ok=True)
            shutil.copyfile(src, dst)
            print("[worker] seeded Maigret database from the vendored copy", flush=True)
    except Exception as e:
        print("[worker] maigret seed failed: %s" % e, flush=True)


def restore_db():
    try:
        status, blob = platform("GET", "/api/recon/state")
        if status == 200 and blob:
            os.makedirs(os.path.dirname(DB_PATH) or ".", exist_ok=True)
            tmp = DB_PATH + ".restore"
            with open(tmp, "wb") as fh:
                fh.write(blob)
            os.replace(tmp, DB_PATH)
            print("[worker] restored database (%d bytes)" % len(blob), flush=True)
            return True
    except urllib.error.HTTPError as e:
        if e.code == 404:
            print("[worker] no stored database yet, starting fresh", flush=True)
        else:
            print("[worker] restore failed: HTTP %s" % e.code, flush=True)
    except Exception as e:
        print("[worker] restore failed: %s" % e, flush=True)
    return False


def snapshot():
    """Consistent copy of the live database, uploaded to the platform."""
    try:
        if not os.path.exists(DB_PATH):
            return
        tmp = "/tmp/recon-snapshot.db"
        src = sqlite3.connect(DB_PATH, timeout=10)
        dst = sqlite3.connect(tmp)
        with dst:
            src.backup(dst)
        dst.close()
        src.close()
        with open(tmp, "rb") as fh:
            blob = fh.read()
        platform("PUT", "/api/recon/state", blob, raw=True)
        print("[worker] state saved (%d bytes)" % len(blob), flush=True)
    except Exception as e:
        print("[worker] state save failed: %s" % e, flush=True)


def sync_loop():
    last = None
    while True:
        time.sleep(30)
        try:
            stamp = os.path.getmtime(DB_PATH) if os.path.exists(DB_PATH) else None
            if stamp and stamp != last:
                snapshot()
                last = stamp
        except Exception:
            print("[worker] sync loop error: %s" % traceback.format_exc(), flush=True)


def _instrument():
    original = B.send

    def send(chat_id, text, kb=None, reply_to=None):
        result = original(chat_id, text, kb, reply_to)
        if str(chat_id) in ADMIN_IDS:
            RECENT.append({"at": int(time.time()), "dir": "out", "text": str(text)[:600], "ok": bool(result)})
            print("[admin] bot -> %s: %s" % (chat_id, str(text).replace("\n", " ")[:160]), flush=True)
        return result

    B.send = send


def process(update):
    if update.get("message"):
        msg = update["message"]
        if msg.get("document"):
            B.handle_document(msg)
        else:
            B.handle_message(msg)
    elif update.get("edited_message"):
        B.handle_message(update["edited_message"])
    elif update.get("callback_query"):
        B.handle_callback(update["callback_query"])


WORKERS = int(os.environ.get("RECON_WORKERS", "4"))


def worker_loop():
    """One slow tool must not block everyone else, so several updates run at once."""
    global PROCESSED, FAILED, LAST_ERROR
    while True:
        update = Q.get()
        try:
            process(update)
            PROCESSED += 1
        except Exception as e:
            FAILED += 1
            LAST_ERROR = "%s: %s" % (type(e).__name__, e)
            print("[worker] update failed: %s" % traceback.format_exc(), flush=True)
        finally:
            Q.task_done()


class Handler(BaseHTTPRequestHandler):
    protocol_version = "HTTP/1.1"

    def log_message(self, fmt, *args):
        pass

    def _send(self, code, payload):
        body = json.dumps(payload).encode("utf-8")
        self.send_response(code)
        self.send_header("content-type", "application/json")
        self.send_header("content-length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def _key_ok(self):
        return bool(KEY) and self.headers.get("x-recon-key") == KEY

    def do_GET(self):
        if self.path == "/health":
            return self._send(200, {
                "ok": True,
                "uptime_s": int(time.time() - STARTED),
                "queued": Q.qsize(),
                "processed": PROCESSED,
                "failed": FAILED,
                "last_error": LAST_ERROR,
                "db_bytes": os.path.getsize(DB_PATH) if os.path.exists(DB_PATH) else 0,
                "bot_token": bool(os.environ.get("BOT_TOKEN")),
                "recent": list(RECENT),
            })
        return self._send(404, {"ok": False})

    def do_POST(self):
        if self.path != "/update":
            return self._send(404, {"ok": False})
        if not self._key_ok():
            return self._send(401, {"ok": False})
        try:
            n = int(self.headers.get("content-length") or 0)
            update = json.loads(self.rfile.read(n) or b"{}")
        except Exception:
            return self._send(400, {"ok": False, "error": "bad json"})
        msg = update.get("message") or update.get("edited_message") or {}
        who = (msg.get("from") or {}).get("id") or (update.get("callback_query", {}).get("from") or {}).get("id")
        if who and str(who) in ADMIN_IDS:
            RECENT.append({"at": int(time.time()), "dir": "in",
                           "text": str(msg.get("text") or update.get("callback_query", {}).get("data") or "")[:600]})
            print("[admin] -> bot: %s" % str(msg.get("text") or update.get("callback_query", {}).get("data") or "")[:160], flush=True)
        Q.put(update)
        return self._send(200, {"ok": True, "queued": Q.qsize()})


def main():
    os.makedirs(os.path.dirname(DB_PATH) or ".", exist_ok=True)
    if not os.environ.get("BOT_TOKEN"):
        print("[worker] FATAL: BOT_TOKEN is not set", flush=True)
        return 2
    seed_maigret_db()
    restore_db()
    _instrument()
    try:
        B.init_db()
    except Exception:
        print("[worker] db init failed: %s" % traceback.format_exc(), flush=True)
    me = {}
    try:
        me = B.tg("getMe").get("result") or {}
    except Exception as e:
        print("[worker] getMe failed: %s" % e, flush=True)
    print("[worker] serving @%s on 127.0.0.1:%d (%d tools)" % (me.get("username"), PORT, len(B.T.TOOLS)), flush=True)
    for _ in range(max(1, WORKERS)):
        threading.Thread(target=worker_loop, daemon=True).start()
    threading.Thread(target=sync_loop, daemon=True).start()
    srv = ThreadingHTTPServer(("127.0.0.1", PORT), Handler)
    srv.serve_forever()


if __name__ == "__main__":
    sys.exit(main())
