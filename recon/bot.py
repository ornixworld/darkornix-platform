#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
Recon Bot 1.0.0 — 15 open-source recon tools behind one Telegram bot.

Its own product. Long polling, no webhook, no inbound port.
Environment: BOT_TOKEN, ADMIN_IDS (comma separated), DB_PATH, LOG_PATH
"""
import html
import io
import json
import logging
import os
import sqlite3
import sys
import threading
import time
import traceback
import urllib.parse
import urllib.request

import i18n
import licence
import style as st
import tools as T
from i18n import t as tr

VERSION = "1.0.0"
BOT_TOKEN = os.environ.get("BOT_TOKEN", "").strip()
ADMIN_IDS = set(x.strip() for x in os.environ.get("ADMIN_IDS", "").split(",") if x.strip())
HERE = os.path.dirname(os.path.abspath(__file__))
DB_PATH = os.environ.get("DB_PATH", os.path.join(HERE, "recon.db"))
LOG_PATH = os.environ.get("LOG_PATH", os.path.join(HERE, "recon.log"))
API = "https://api.telegram.org/bot%s/" % BOT_TOKEN
CREDIT = "@DarkOrnix"
BOT_USERNAME = None
BASE_LIMIT = 10
PER_INVITE = 2
MAX_LIMIT = 50
STATE = {}
STATE_LOCK = threading.Lock()
LAST_REPORT = {}

logging.basicConfig(filename=LOG_PATH, level=logging.INFO,
                    format="%(asctime)s %(levelname)s %(message)s")
log = logging.getLogger("recon")


# --------------------------------------------------------------------- db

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


def is_admin(uid):
    return str(uid) in ADMIN_IDS


def invites(uid):
    c = db(); n = c.execute("SELECT COUNT(*) n FROM users WHERE invited_by=?", (uid,)).fetchone()["n"]; c.close()
    return n


def limit_for(uid):
    return min(MAX_LIMIT, BASE_LIMIT + PER_INVITE * invites(uid))


def used_last_hour(uid):
    c = db()
    n = c.execute("SELECT COUNT(*) n FROM usage WHERE uid=? AND ts>?", (uid, int(time.time()) - 3600)).fetchone()["n"]
    c.close()
    return n


# ---------------------------------------------------------------- telegram

def tg(method, **params):
    data = json.dumps(params).encode()
    req = urllib.request.Request(API + method, data=data, headers={"Content-Type": "application/json"})
    with urllib.request.urlopen(req, timeout=70) as r:
        return json.loads(r.read().decode())


def send(chat_id, text, kb=None, reply_to=None):
    p = dict(chat_id=chat_id, text=text[:4000], parse_mode="HTML", disable_web_page_preview=True)
    if kb:
        p["reply_markup"] = kb
    if reply_to:
        p["reply_to_message_id"] = reply_to
    try:
        return tg("sendMessage", **p)
    except Exception as e:
        log.warning("send failed: %s", e)
        return None


def edit(chat_id, mid, text, kb=None):
    p = dict(chat_id=chat_id, message_id=mid, text=text[:4000], parse_mode="HTML", disable_web_page_preview=True)
    if kb:
        p["reply_markup"] = kb
    try:
        tg("editMessageText", **p)
    except Exception:
        pass


def send_doc(chat_id, filename, content, caption=""):
    """Multipart upload of a generated report file."""
    boundary = "----recon%d" % int(time.time())
    body = io.BytesIO()

    def part(name, value):
        body.write(("--%s\r\nContent-Disposition: form-data; name=\"%s\"\r\n\r\n%s\r\n" % (boundary, name, value)).encode())

    part("chat_id", str(chat_id))
    part("caption", caption[:1000])
    part("parse_mode", "HTML")
    body.write(("--%s\r\nContent-Disposition: form-data; name=\"document\"; filename=\"%s\"\r\n"
                "Content-Type: text/plain; charset=utf-8\r\n\r\n" % (boundary, filename)).encode())
    body.write(content.encode("utf-8"))
    body.write(("\r\n--%s--\r\n" % boundary).encode())
    req = urllib.request.Request(API + "sendDocument", data=body.getvalue(),
                                 headers={"Content-Type": "multipart/form-data; boundary=" + boundary})
    try:
        with urllib.request.urlopen(req, timeout=90) as r:
            return json.loads(r.read().decode())
    except Exception as e:
        log.warning("sendDocument failed: %s", e)
        return None


def answer_cb(cid, text=None, alert=False):
    try:
        tg("answerCallbackQuery", callback_query_id=cid, text=text or "", show_alert=alert)
    except Exception:
        pass


def esc(s):
    return html.escape(str(s or ""), quote=False)


def credit_line():
    return CREDIT


# ------------------------------------------------------------------ menus

GROUPS = [("username", "g_username"), ("email", "g_email"), ("phone", "g_phone")]



def main_menu(uid):
    rows = [
        [{"text": "🔎 " + st.B("Search username"), "callback_data": "g:username"}],
        [{"text": "📧 " + st.B("Email"), "callback_data": "g:email"},
         {"text": "📱 " + st.B("Phone"), "callback_data": "g:phone"}],
        [{"text": "👤 " + st.B("My account"), "callback_data": "me"}],
        [{"text": "❓ " + st.B("Help"), "callback_data": "help"}],
    ]
    if is_admin(uid):
        rows.append([{"text": "⚙️ " + st.B("Admin panel"), "callback_data": "admin"}])
    return {"inline_keyboard": rows}


def one_screen_kb():
    return {"inline_keyboard": [[{"text": tr("more"), "callback_data": "menu"}]]}


def group_menu():
    rows = [[{"text": tr("g_username"), "callback_data": "g:username"}],
            [{"text": tr("g_email"), "callback_data": "g:email"}],
            [{"text": tr("g_phone"), "callback_data": "g:phone"}],
            [{"text": tr("back"), "callback_data": "home"}]]
    return {"inline_keyboard": rows}


def tool_menu(group):
    rows, row = [], []
    for tool in T.TOOLS:
        if tool.get("group") != group or not tool_enabled(tool["id"]):
            continue
        row.append({"text": tool["name"], "callback_data": "tool:" + tool["id"]})
        if len(row) == 2:
            rows.append(row); row = []
    if row:
        rows.append(row)
    rows.append([{"text": tr("back"), "callback_data": "g:menu"}])
    return {"inline_keyboard": rows}


def tool_screen(tid):
    tool = T.BY_ID[tid]
    text = "%s\n%s\n\n%s\n\n%s" % (esc(tool["name"]), esc(tool["desc"]),
                                                  esc(tool["credit"]), tr("press_start"))
    kb = {"inline_keyboard": [[{"text": " ابدأ", "callback_data": "start:" + tid}],
                              [{"text": tr("back"), "callback_data": "g:" + tool.get("group", "username")}]]}
    return text, kb


def welcome(uid):
    c = db()
    row = c.execute("SELECT * FROM users WHERE uid=?", (uid,)).fetchone()
    c.close()
    n = len([x for x in T.TOOLS if tool_enabled(x["id"])])
    used, lim = used_last_hour(uid), limit_for(uid)
    inv = invites(uid)
    handle = ("@" + row["username"]) if row and row["username"] else str(uid)
    return "\n".join([
        st.box(st.B("OSINT BOT"), st.B("Version %s" % VERSION)),
        "",
        "👤 %s, %s" % (st.B("Welcome"), esc(handle)),
        "🆔 %s: %s" % (st.B("User id"), uid),
        "🎫 %s: %d / %d" % (st.B("Limit this hour"), used, lim),
        "📊 %s: %d" % (st.B("Invites"), inv),
        "",
        "⚡ %s:" % st.B("Tools"),
        "• %s - maigret, sherlock, whatsmy name, social analyzer" % st.B("username"),
        "• %s - holehe, ignorant, blackbird" % st.B("email"),
        "• %s - phoneinfoga" % st.B("phone"),
        "",
        "📝 " + "Send a username in a message and the full result comes back.",
        "",
        CREDIT,
    ])


def lang_kb():
    return {"inline_keyboard": [[{"text": "العربية", "callback_data": "lang:ar"},
                                 {"text": "English", "callback_data": "lang:en"}]]}


def help_text():
    return tr("help", credit=CREDIT)


# ------------------------------------------------------------------- run

def run_and_reply(chat_id, uid, tid, value, mid=None, file_bytes=None, filename=""):
    tool = T.BY_ID[tid]
    if not tool_enabled(tid):
        send(chat_id, tr("tool_off"))
        return
    used, lim = used_last_hour(uid), limit_for(uid)
    if used >= lim:
        send(chat_id, tr("limit_hit", used=used, lim=lim))
        return
    if mid:
        edit(chat_id, mid, "%s\n%s" % (esc(tool["name"]), tr("running")))
    t0 = time.time()
    try:
        if tool["input"] == "file":
            r = T.tool_exif(file_bytes or b"", filename)
        else:
            r = T.run_tool(tid, value)
        took = time.time() - t0
        body = "%s\n\n%s\n\n%s" % (
            "🔎 " + st.B(r.get("title") or tool["name"]),
            "\n".join(r.get("lines") or [tr("no_results")]), credit_line())
        kb = {"inline_keyboard": [[{"text": " تقرير", "callback_data": "report:" + tid}],
                                  [{"text": tr("back"), "callback_data": "g:" + tool.get("group", "username")}]]}
        if mid:
            edit(chat_id, mid, body, kb)
        else:
            send(chat_id, body, kb)
        LAST_REPORT[uid] = {"tool": tid, "title": r.get("title"), "lines": r.get("lines") or [],
                            "value": value, "at": time.strftime("%Y-%m-%d %H:%M")}
        c = db()
        c.execute("INSERT INTO usage(uid,tool,ts,ok) VALUES(?,?,?,?)", (uid, tid, int(time.time()), 1 if r.get("ok") else 0))
        c.execute("UPDATE users SET runs=runs+1 WHERE uid=?", (uid,))
        c.commit(); c.close()
        log.info("run uid=%s tool=%s ok=%s %.1fs", uid, tid, r.get("ok"), took)
    except Exception as e:
        log.error("run failed uid=%s tool=%s %s", uid, tid, traceback.format_exc())
        if mid:
            edit(chat_id, mid, tr("tool_failed") + type(e).__name__)


def report_file(uid, tid):
    d = LAST_REPORT.get(uid) or {}
    tool = T.BY_ID.get(tid, {})
    lines = ["Recon Bot %s — %s" % (VERSION, tool.get("name", tid)),
             "القيمة / Query: %s" % d.get("value", ""),
             "التاريخ / Date: %s" % d.get("at", ""),
             "المصدر / Source: %s" % tool.get("credit", ""),
             "=" * 46, ""]
    for line in d.get("lines") or []:
        clean = line.replace("", "").replace("", "").replace("", "").replace("", "")
        lines.append(clean)
    lines += ["", "=" * 46, "William - DarkOrnix"]
    return "\n".join(lines)


# ------------------------------------------------------------------ panels

def me_panel(uid):
    row = db().execute("SELECT * FROM users WHERE uid=?", (uid,)).fetchone()
    used, lim, inv = used_last_hour(uid), limit_for(uid), invites(uid)
    link = "https://t.me/%s?start=ref_%d" % (BOT_USERNAME or "your_bot", uid)
    text = ("حسابي\n\n"
            "التشغيلات الكلية: %d\n"
            "آخر ساعة: %d من %d\n"
            "من انضم عبرك: %d (كل دعوة ترفع الحد %d)\n\n"
            "رابط دعوتك:\n%s\n\n%s" % (row["runs"] if row else 0, used, lim, inv, PER_INVITE, link, credit_line()))
    return text, {"inline_keyboard": [[{"text": " المتصدرون", "callback_data": "top"}],
                                      [{"text": tr("back"), "callback_data": "home"}]]}


def admin_panel(uid):
    c = db()
    users = c.execute("SELECT COUNT(*) n FROM users").fetchone()["n"]
    banned = c.execute("SELECT COUNT(*) n FROM users WHERE banned=1").fetchone()["n"]
    runs = c.execute("SELECT COUNT(*) n FROM usage").fetchone()["n"]
    active = c.execute("SELECT COUNT(DISTINCT uid) n FROM usage WHERE ts>?", (int(time.time()) - 86400,)).fetchone()["n"]
    refs = c.execute("SELECT COUNT(*) n FROM users WHERE invited_by IS NOT NULL").fetchone()["n"]
    c.close()
    text = ("لوحة الإدارة\n\nالمستخدمون: %d - المحظورون: %d\n"
            "التشغيلات: %d - نشِطون ٢٤ ساعة: %d\nالإحالات: %d\n\n%s"
            % (users, banned, runs, active, refs, credit_line()))
    kb = {"inline_keyboard": [
        [{"text": " الأدوات", "callback_data": "adm:tools"}, {"text": " الاستخدام", "callback_data": "adm:usage"}],
        [{"text": " المستخدمون", "callback_data": "adm:users"}, {"text": " الإحالات", "callback_data": "adm:refs"}],
        [{"text": " سجل التشغيل", "callback_data": "adm:log"}, {"text": " بث", "callback_data": "adm:broadcast"}],
        [{"text": tr("back"), "callback_data": "home"}]]}
    return text, kb


def tools_panel():
    rows = [[{"text": ("" if tool_enabled(x["id"]) else "x ") + x["name"],
              "callback_data": "adm:toggle:" + x["id"]}] for x in T.TOOLS]
    rows.append([{"text": tr("admin"), "callback_data": "admin"}])
    return tr("tools_toggle"), {"inline_keyboard": rows}


def usage_panel():
    c = db()
    rows = c.execute("SELECT tool, COUNT(*) n FROM usage GROUP BY tool ORDER BY n DESC").fetchall()
    c.close()
    lines = ["%s" % tr("usage_title"), ""]
    for r in rows:
        lines.append(" %s: %d" % (esc(T.BY_ID.get(r["tool"], {}).get("name", r["tool"])), r["n"]))
    if not rows:
        lines.append("—")
    return "\n".join(lines), {"inline_keyboard": [[{"text": tr("back"), "callback_data": "admin"}]]}


def users_panel(q=""):
    c = db()
    if q:
        rows = c.execute("SELECT uid,username,runs,banned FROM users WHERE CAST(uid AS TEXT) LIKE ? OR username LIKE ? LIMIT 15",
                         ("%" + q + "%", "%" + q + "%")).fetchall()
    else:
        rows = c.execute("SELECT uid,username,runs,banned FROM users ORDER BY last_seen DESC LIMIT 15").fetchall()
    c.close()
    lines = ["%s" % tr("users_title"), ""]
    kb = []
    for r in rows:
        lines.append("%s %s @%s — %d" % ("⛔️" if r["banned"] else "✅", r["uid"], esc(r["username"] or "—"), r["runs"]))
        kb.append([{"text": ("فك حظر " if r["banned"] else "حظر ") + str(r["uid"]),
                    "callback_data": ("adm:unban:" if r["banned"] else "adm:ban:") + str(r["uid"])},
                   {"text": "تصفير الحد " + str(r["uid"]), "callback_data": "adm:reset:" + str(r["uid"])}])
    kb.append([{"text": tr("back"), "callback_data": "admin"}])
    return "\n".join(lines), {"inline_keyboard": kb}


def refs_panel():
    c = db()
    rows = c.execute("""SELECT invited_by, COUNT(*) n FROM users WHERE invited_by IS NOT NULL
                        GROUP BY invited_by ORDER BY n DESC LIMIT 15""").fetchall()
    c.close()
    lines = ["%s" % tr("refs_title"), ""]
    for r in rows:
        lines.append(" %s → %d" % (r["invited_by"], r["n"]))
    if not rows:
        lines.append(tr("no_refs"))
    return "\n".join(lines), {"inline_keyboard": [[{"text": tr("back"), "callback_data": "admin"}]]}


def log_panel():
    c = db()
    rows = c.execute("""SELECT u.tool, u.ts, u.ok, s.username FROM usage u LEFT JOIN users s ON s.uid=u.uid
                        ORDER BY u.ts DESC LIMIT 12""").fetchall()
    c.close()
    lines = ["سجل التشغيل", ""]
    for r in rows:
        lines.append("%s - %s - @%s %s" % (time.strftime("%m-%d %H:%M", time.localtime(r["ts"])),
                                           esc(T.BY_ID.get(r["tool"], {}).get("name", r["tool"])),
                                           esc(r["username"] or "—"), "" if r["ok"] else "✗"))
    if not rows:
        lines.append("—")
    return "\n".join(lines), {"inline_keyboard": [[{"text": tr("back"), "callback_data": "admin"}]]}


# ----------------------------------------------------------------- routing

def handle_message(msg):
    chat = msg.get("chat") or {}
    chat_id = chat.get("id")
    u = msg.get("from") or {}
    uid = u.get("id")
    text = (msg.get("text") or "").strip()
    if not chat_id or not uid:
        return
    row = touch(u)
    if row and row["banned"]:
        send(chat_id, tr("stopped"))
        return
    i18n.set_lang(row["lang"] or "en")

    # Licence store commands (admin only). Same Postgres rows the Rasid app
    # activates against, reached through the platform's internal endpoint.
    if is_admin(uid) and licence.is_licence_command(text):
        licence.handle(text, chat_id, send)
        return

    if text.startswith("/start"):
        if not row["lang"]:
            c = db()
            c.execute("UPDATE users SET lang='en' WHERE uid=?", (uid,))
            c.commit()
            c.close()
            i18n.set_lang("en")
        parts = text.split()
        if len(parts) > 1 and parts[1].startswith("ref_"):
            try:
                ref = int(parts[1][4:])
            except ValueError:
                ref = None
            if ref and ref != uid:
                c = db()
                cur = c.execute("SELECT invited_by FROM users WHERE uid=?", (uid,)).fetchone()
                if cur and cur["invited_by"] is None:
                    c.execute("UPDATE users SET invited_by=? WHERE uid=?", (ref, uid))
                    c.commit()
                    log.info("referral %s -> %s", ref, uid)
                    try:
                        tg("sendMessage", chat_id=ref, parse_mode="HTML",
                           text="%s\n%s%d" % (tr("invited_new"), tr("invited_body"), invites(ref)))
                    except Exception:
                        pass
                c.close()
        send(chat_id, welcome(uid), main_menu(uid))
        return

    head = (text.split() or [""])[0].split("@")[0].lower()
    if head in ("/menu", "/القائمة", "/قائمة"):
        send(chat_id, tr("pick_kind"), main_menu(uid))
        return
    if head in ("/me", "/account", "/حسابي"):
        tx, kb = me_panel(uid)
        send(chat_id, tx, kb)
        return
    if head in ("/help", "/مساعدة"):
        send(chat_id, help_text())
        return
    if head in ("/lang", "/لغة"):
        send(chat_id, tr("choose_lang"), lang_kb())
        return
    if head in ("/email", "/بريد"):
        send(chat_id, tr("pick_tool2"), tool_menu("email"))
        return
    if head in ("/phone", "/رقم"):
        send(chat_id, tr("pick_tool2"), tool_menu("phone"))
        return

    if text.startswith("/admin"):
        if not is_admin(uid):
            send(chat_id, tr("admin_only") + "%s" % uid)
            return
        tx, kb = admin_panel(uid)
        send(chat_id, tx, kb)
        return

    if text.startswith("/find"):
        if not is_admin(uid):
            return
        q = text[5:].strip()
        tx, kb = users_panel(q)
        send(chat_id, tx, kb)
        return

    if text.startswith("/broadcast"):
        if not is_admin(uid):
            return
        body = text[len("/broadcast"):].strip()
        if not body:
            send(chat_id, "اكتب: /broadcast النص")
            return
        c = db()
        ids = [r["uid"] for r in c.execute("SELECT uid FROM users WHERE banned=0").fetchall()]
        c.close()
        ok = 0
        for i in ids:
            if send(i, "%s\n\n%s\n\n%s" % (tr("announce"), esc(body), credit_line())):
                ok += 1
            time.sleep(0.05)
        send(chat_id, "%s %d %s %d" % (tr("sent_to"), ok, tr("of"), len(ids)))
        return

    with STATE_LOCK:
        pending = STATE.get(uid)
    if pending:
        tid = pending.get("tool")
        with STATE_LOCK:
            STATE.pop(uid, None)
        if tid:
            run_and_reply(chat_id, uid, tid, text)
            return

    run_and_reply(chat_id, uid, "wmn", text)


def handle_document(msg):
    chat_id = (msg.get("chat") or {}).get("id")
    uid = (msg.get("from") or {}).get("id")
    doc = msg.get("document") or {}
    with STATE_LOCK:
        pending = STATE.get(uid)
    if not pending or pending.get("tool") != "exif":
        send(chat_id, tr("pick_first"))
        return
    with STATE_LOCK:
        STATE.pop(uid, None)
    try:
        info = tg("getFile", file_id=doc["file_id"])["result"]
        url = "https://api.telegram.org/file/bot%s/%s" % (BOT_TOKEN, info["file_path"])
        with urllib.request.urlopen(url, timeout=60) as r:
            data = r.read(8 * 1024 * 1024)
        run_and_reply(chat_id, uid, "exif", "", file_bytes=data, filename=doc.get("file_name") or "")
    except Exception as e:
        send(chat_id, tr("dl_failed") + type(e).__name__)


def handle_callback(cb):
    cid = cb.get("id")
    data = cb.get("data") or ""
    msg = cb.get("message") or {}
    chat_id = (msg.get("chat") or {}).get("id")
    mid = msg.get("message_id")
    uid = (cb.get("from") or {}).get("id")
    row = touch(cb.get("from") or {})
    if row and row["banned"]:
        answer_cb(cid, tr("stopped"), True)
        return
    i18n.set_lang(row["lang"] or "en")

    if data.startswith("lang:"):
        code = data[5:]
        if code == "menu":
            answer_cb(cid)
            send(chat_id, tr("choose_lang"), lang_kb())
            return
        i18n.set_lang(code)
        c = db()
        c.execute("UPDATE users SET lang=? WHERE uid=?", (code, uid))
        c.commit(); c.close()
        answer_cb(cid, "تم" if code == "ar" else "Done")
        send(chat_id, welcome(uid), main_menu(uid))
        return

    if data == "menu":
        answer_cb(cid)
        send(chat_id, tr("pick_kind"), main_menu(uid))
        return
    if data == "home":
        answer_cb(cid)
        edit(chat_id, mid, welcome(uid), main_menu(uid))
        return
    if data == "g:menu":
        answer_cb(cid)
        edit(chat_id, mid, tr("pick_kind"), group_menu())
        return
    if data.startswith("g:"):
        answer_cb(cid)
        edit(chat_id, mid, tr("pick_tool2"), tool_menu(data[2:]))
        return
    if data == "me":
        answer_cb(cid)
        tx, kb = me_panel(uid)
        edit(chat_id, mid, tx, kb)
        return
    if data == "help":
        answer_cb(cid)
        edit(chat_id, mid, help_text(), {"inline_keyboard": [[{"text": tr("back"), "callback_data": "home"}]]})
        return
    if data == "top":
        answer_cb(cid)
        c = db()
        rows = c.execute("""SELECT invited_by, COUNT(*) n FROM users WHERE invited_by IS NOT NULL
                            GROUP BY invited_by ORDER BY n DESC LIMIT 10""").fetchall()
        c.close()
        lines = ["%s" % tr("leaders"), ""] + ["%d. %s — %d" % (i, r["invited_by"], r["n"])
                                                     for i, r in enumerate(rows, 1)]
        send(chat_id, "\n".join(lines) if rows else tr("no_refs"))
        return
    if data.startswith("tool:"):
        tid = data[5:]
        answer_cb(cid)
        tx, kb = tool_screen(tid)
        edit(chat_id, mid, tx, kb)
        return
    if data.startswith("start:"):
        tid = data[6:]
        with STATE_LOCK:
            STATE[uid] = {"tool": tid}
        answer_cb(cid)
        tool = T.BY_ID[tid]
        hint = {"username": "the username", "email": "the email address", "phone": "the number with a + prefix",
                "domain": "the domain", "text": "the value", "file": tr("send_file")}.get(tool["input"], "the value")
        send(chat_id, "%s\nSend: %s" % (esc(tool["name"]), hint))
        return
    if data.startswith("report:"):
        tid = data[7:]
        answer_cb(cid, "…")
        content = report_file(uid, tid)
        send_doc(chat_id, "recon-%s-%s.txt" % (tid, time.strftime("%Y%m%d-%H%M")), content,
                 caption="%s\n%s" % (esc(T.BY_ID.get(tid, {}).get("name", tid)), credit_line()))
        return

    if not is_admin(uid):
        answer_cb(cid, "للمشرف فقط.", True)
        return
    if data == "admin":
        tx, kb = admin_panel(uid); edit(chat_id, mid, tx, kb); answer_cb(cid)
    elif data == "adm:tools":
        tx, kb = tools_panel(); edit(chat_id, mid, tx, kb); answer_cb(cid)
    elif data.startswith("adm:toggle:"):
        tid = data[len("adm:toggle:"):]
        set_setting("tool:" + tid, "0" if tool_enabled(tid) else "1")
        tx, kb = tools_panel(); edit(chat_id, mid, tx, kb); answer_cb(cid, "تم")
    elif data == "adm:usage":
        tx, kb = usage_panel(); edit(chat_id, mid, tx, kb); answer_cb(cid)
    elif data == "adm:users":
        tx, kb = users_panel(); edit(chat_id, mid, tx, kb); answer_cb(cid)
    elif data == "adm:refs":
        tx, kb = refs_panel(); edit(chat_id, mid, tx, kb); answer_cb(cid)
    elif data == "adm:log":
        tx, kb = log_panel(); edit(chat_id, mid, tx, kb); answer_cb(cid)
    elif data == "adm:broadcast":
        answer_cb(cid); send(chat_id, "أرسل الآن: /broadcast النص")
    elif data.startswith("adm:ban:") or data.startswith("adm:unban:") or data.startswith("adm:reset:"):
        parts = data.split(":")
        target = int(parts[2])
        c = db()
        if parts[1] == "ban":
            c.execute("UPDATE users SET banned=1 WHERE uid=?", (target,))
        elif parts[1] == "unban":
            c.execute("UPDATE users SET banned=0 WHERE uid=?", (target,))
        else:
            c.execute("DELETE FROM usage WHERE uid=?", (target,))
        c.commit(); c.close()
        log.info("admin %s %s %s", uid, parts[1], target)
        tx, kb = users_panel(); edit(chat_id, mid, tx, kb); answer_cb(cid, "تم")
    else:
        answer_cb(cid)


def main():
    global BOT_USERNAME
    if not BOT_TOKEN:
        print("BOT_TOKEN is not set.", file=sys.stderr)
        return 2
    init_db()
    me = tg("getMe")["result"]
    BOT_USERNAME = me.get("username")
    log.info("started as @%s with %d tools", BOT_USERNAME, len(T.TOOLS))
    print("running as @%s (%d tools)" % (BOT_USERNAME, len(T.TOOLS)), file=sys.stderr)
    offset = 0
    while True:
        try:
            r = tg("getUpdates", offset=offset, timeout=50, allowed_updates=["message", "callback_query"])
            for upd in r.get("result", []):
                offset = max(offset, upd["update_id"] + 1)
                if upd.get("message"):
                    m = upd["message"]
                    handle_document(m) if m.get("document") else handle_message(m)
                elif upd.get("callback_query"):
                    handle_callback(upd["callback_query"])
        except KeyboardInterrupt:
            return 0
        except Exception:
            log.error("poll error %s", traceback.format_exc())
            time.sleep(3)


if __name__ == "__main__":
    sys.exit(main())
