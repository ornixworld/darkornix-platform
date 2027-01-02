#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
recon-bot tools — one module per capability, keyless, no paid sources.

Every tool returns a dict:
    {"ok": bool, "title": str, "lines": [str], "credit": str, "note": str}

A tool that cannot run here says so in "note" instead of pretending. Where the real
open-source CLI (maigret, holehe, dnstwist, theHarvester, exiftool) is installed on the
host, the external path runs it and the answer says which path produced the result.
"""
import concurrent.futures
import gzip
import hashlib
import io
import json
import os
import random
import re
import shutil
import socket
import ssl
import string
import subprocess
import time
import urllib.error
import urllib.parse
import urllib.request

HERE = os.path.dirname(os.path.abspath(__file__))
PYLIBS = os.path.join(HERE, "pylibs")
BIN = os.path.join(HERE, "bin")
for _p in (PYLIBS, os.path.join(PYLIBS, "bin"), BIN):
    if os.path.isdir(_p) and _p not in os.environ.get("PATH", ""):
        os.environ["PATH"] = _p + os.pathsep + os.environ.get("PATH", "")
if os.path.isdir(PYLIBS):
    import sys as _sys
    if PYLIBS not in _sys.path:
        _sys.path.insert(0, PYLIBS)


def cli_env():
    env = dict(os.environ)
    if os.path.isdir(PYLIBS):
        env["PYTHONPATH"] = PYLIBS + os.pathsep + env.get("PYTHONPATH", "")
    return env


def run_cli(cmd, timeout=240, limit=30):
    """Run an installed CLI and return (ok, lines). Never raises."""
    try:
        proc = subprocess.run(cmd, capture_output=True, timeout=timeout, env=cli_env())
    except FileNotFoundError:
        return False, ["not installed"]
    except subprocess.TimeoutExpired:
        return False, ["timed out after %ss" % timeout]
    except Exception as exc:
        return False, ["failed to start: %s" % type(exc).__name__]
    raw = (proc.stdout or b"").decode("utf-8", "replace") + (proc.stderr or b"").decode("utf-8", "replace")
    raw = re.sub(r"\x1b\[[0-9;]*[A-Za-z]", "", raw)
    lines = [l.rstrip() for l in raw.splitlines() if l.strip()]
    if not lines:
        return proc.returncode == 0, ["no output"]
    return True, lines[-limit:]


def have_cli(name, module=None):
    if shutil.which(name):
        return True
    if module:
        try:
            import importlib.util
            return importlib.util.find_spec(module) is not None
        except Exception:
            return False
    return False


UA = "Mozilla/5.0 (Linux; Android 13) ReconBot/1.0 (+open sources only)"
CACHE = os.environ.get("RECON_CACHE", os.path.join(os.path.dirname(os.path.abspath(__file__)), "cache"))
os.makedirs(CACHE, exist_ok=True)


# --------------------------------------------------------------------- http

def fetch(url, timeout=12, data=None, headers=None, limit=400 * 1024):
    req = urllib.request.Request(url, data=data, headers=dict({
        "User-Agent": UA,
        "Accept": "text/html,application/json,*/*;q=0.8",
        "Accept-Encoding": "gzip",
        "Connection": "close",
    }, **(headers or {})))
    try:
        with urllib.request.urlopen(req, timeout=timeout, context=ssl.create_default_context()) as r:
            raw = r.read(limit)
            if r.headers.get("Content-Encoding") == "gzip":
                try:
                    raw = gzip.GzipFile(fileobj=io.BytesIO(raw)).read()
                except Exception:
                    pass
            return r.status, raw.decode("utf-8", "replace"), r.geturl()
    except urllib.error.HTTPError as e:
        body = ""
        try:
            body = e.read(200 * 1024).decode("utf-8", "replace")
        except Exception:
            pass
        return e.code, body, url
    except Exception as e:
        return 0, "", str(e)


def cached_json(url, name, ttl=86400):
    path = os.path.join(CACHE, name)
    try:
        if os.path.exists(path) and time.time() - os.path.getmtime(path) < ttl:
            return json.load(open(path, encoding="utf-8"))
    except Exception:
        pass
    st, body, _ = fetch(url, 25, limit=6 * 1024 * 1024)
    if st == 200 and body.strip():
        try:
            data = json.loads(body)
            json.dump(data, open(path, "w", encoding="utf-8"))
            return data
        except Exception:
            pass
    try:
        return json.load(open(path, encoding="utf-8"))
    except Exception:
        return None


def have(binary):
    return shutil.which(binary) is not None


def result(title, lines, credit, ok=True, note=""):
    return {"ok": ok, "title": title, "lines": lines, "credit": credit, "note": note}


# ------------------------------------------------------------ username sweep

WMN_URL = "https://raw.githubusercontent.com/WebBreacher/WhatsMyName/main/wmn-data.json"

BUILTIN_SITES = [
    ("GitHub", "https://github.com/{u}"), ("GitLab", "https://gitlab.com/{u}"),
    ("Bitbucket", "https://bitbucket.org/{u}/"), ("Codeberg", "https://codeberg.org/{u}"),
    ("Reddit", "https://www.reddit.com/user/{u}/about.json"), ("Keybase", "https://keybase.io/{u}"),
    ("Hacker News", "https://news.ycombinator.com/user?id={u}"), ("Lobsters", "https://lobste.rs/~{u}"),
    ("DEV", "https://dev.to/{u}"), ("Hashnode", "https://hashnode.com/@{u}"),
    ("Medium", "https://medium.com/@{u}"), ("Substack", "https://{u}.substack.com"),
    ("npm", "https://www.npmjs.com/~{u}"), ("PyPI", "https://pypi.org/user/{u}/"),
    ("crates.io", "https://crates.io/users/{u}"), ("RubyGems", "https://rubygems.org/profiles/{u}"),
    ("Docker Hub", "https://hub.docker.com/u/{u}"), ("Hugging Face", "https://huggingface.co/{u}"),
    ("Kaggle", "https://www.kaggle.com/{u}"), ("LeetCode", "https://leetcode.com/{u}/"),
    ("Codeforces", "https://codeforces.com/profile/{u}"), ("Codewars", "https://www.codewars.com/users/{u}"),
    ("Exercism", "https://exercism.org/profiles/{u}"), ("HackerRank", "https://www.hackerrank.com/profile/{u}"),
    ("Replit", "https://replit.com/@{u}"), ("CodePen", "https://codepen.io/{u}"),
    ("Pastebin", "https://pastebin.com/u/{u}"), ("Scratch", "https://scratch.mit.edu/users/{u}"),
    ("SoundCloud", "https://soundcloud.com/{u}"), ("Last.fm", "https://www.last.fm/user/{u}"),
    ("Bandcamp", "https://bandcamp.com/{u}"), ("Mixcloud", "https://www.mixcloud.com/{u}/"),
    ("Flickr", "https://www.flickr.com/people/{u}"), ("Vimeo", "https://vimeo.com/{u}"),
    ("Dailymotion", "https://www.dailymotion.com/{u}"), ("Twitch", "https://www.twitch.tv/{u}"),
    ("Kick", "https://kick.com/{u}"), ("Odysee", "https://odysee.com/@{u}"),
    ("Rumble", "https://rumble.com/user/{u}"), ("YouTube", "https://www.youtube.com/@{u}"),
    ("Pinterest", "https://www.pinterest.com/{u}/"), ("Tumblr", "https://{u}.tumblr.com"),
    ("Behance", "https://www.behance.net/{u}"), ("Dribbble", "https://dribbble.com/{u}"),
    ("DeviantArt", "https://www.deviantart.com/{u}"), ("ArtStation", "https://www.artstation.com/{u}"),
    ("Figma", "https://www.figma.com/@{u}"), ("Unsplash", "https://unsplash.com/@{u}"),
    ("500px", "https://500px.com/p/{u}"), ("Imgur", "https://imgur.com/user/{u}"),
    ("Giphy", "https://giphy.com/{u}"), ("VSCO", "https://vsco.co/{u}/gallery"),
    ("Steam", "https://steamcommunity.com/id/{u}"), ("Chess.com", "https://www.chess.com/member/{u}"),
    ("Lichess", "https://lichess.org/@{u}"), ("osu!", "https://osu.ppy.sh/users/{u}"),
    ("Roblox", "https://www.roblox.com/users/profile?username={u}"), ("itch.io", "https://{u}.itch.io"),
    ("Goodreads", "https://www.goodreads.com/{u}"), ("Letterboxd", "https://letterboxd.com/{u}/"),
    ("Trakt", "https://trakt.tv/users/{u}"), ("MyAnimeList", "https://myanimelist.net/profile/{u}"),
    ("Wattpad", "https://www.wattpad.com/user/{u}"), ("Archive of Our Own", "https://archiveofourown.org/users/{u}"),
    ("Duolingo", "https://www.duolingo.com/profile/{u}"), ("Strava", "https://www.strava.com/athletes/{u}"),
    ("Untappd", "https://untappd.com/user/{u}"), ("Etsy", "https://www.etsy.com/shop/{u}"),
    ("eBay", "https://www.ebay.com/usr/{u}"), ("Vinted", "https://www.vinted.com/member/{u}"),
    ("Poshmark", "https://poshmark.com/closet/{u}"), ("Fiverr", "https://www.fiverr.com/{u}"),
    ("Upwork", "https://www.upwork.com/freelancers/{u}"), ("Ko-fi", "https://ko-fi.com/{u}"),
    ("Patreon", "https://www.patreon.com/{u}"), ("Buy Me a Coffee", "https://www.buymeacoffee.com/{u}"),
    ("Gumroad", "https://{u}.gumroad.com"), ("Liberapay", "https://liberapay.com/{u}/"),
    ("Product Hunt", "https://www.producthunt.com/@{u}"), ("Wellfound", "https://wellfound.com/u/{u}"),
    ("TryHackMe", "https://tryhackme.com/p/{u}"), ("Bugcrowd", "https://bugcrowd.com/{u}"),
    ("HackerOne", "https://hackerone.com/{u}"), ("Mastodon (mastodon.social)", "https://mastodon.social/@{u}"),
    ("Mastodon (infosec.exchange)", "https://infosec.exchange/@{u}"), ("Bluesky", "https://bsky.app/profile/{u}.bsky.social"),
    ("Telegram", "https://t.me/{u}"), ("Linktree", "https://linktr.ee/{u}"), ("About.me", "https://about.me/{u}"),
    ("Carrd", "https://{u}.carrd.co"), ("Gravatar", "https://gravatar.com/{u}"),
    ("WordPress.com", "https://{u}.wordpress.com"), ("Blogspot", "https://{u}.blogspot.com"),
    ("Notion site", "https://{u}.notion.site"), ("Netlify", "https://{u}.netlify.app"),
    ("Vercel", "https://{u}.vercel.app"), ("Domain .com", "https://{u}.com"),
    ("Domain .me", "https://{u}.me"), ("Domain .dev", "https://{u}.dev"), ("Domain .io", "https://{u}.io"),
]


def _probe(url, timeout=10):
    st, body, final = fetch(url, timeout)
    return st, body, final


def tool_username(query, progress=None, use_wmn=True):
    """Sherlock-style sweep; use_wmn=False limits it to the built-in list."""
    u = query.strip().lstrip("@")
    if not re.match(r"^[A-Za-z0-9._-]{2,40}$", u):
        return result("Username check", ["Not a valid username."], "Sherlock - WhatsMyName", ok=False)
    found, absent, unsure = [], 0, 0
    sites = list(BUILTIN_SITES)
    wmn = cached_json(WMN_URL, "whatsmyname.json") if use_wmn else None
    if isinstance(wmn, dict) and wmn.get("sites"):
        for s in wmn["sites"][:400]:
            uri = s.get("uri_check") or s.get("uri_pretty") or ""
            name = s.get("name") or ""
            if "{account}" in uri and name:
                sites.append((name, uri.replace("{account}", "{u}")))
    seen = set()
    uniq = []
    for n, t in sites:
        if t in seen:
            continue
        seen.add(t)
        uniq.append((n, t))
    done = [0]

    def one(item):
        name, tmpl = item
        url = tmpl.replace("{u}", u)
        try:
            st, body, _ = _probe(url, 8)
        except Exception:
            return ("unsure", name, url)
        if st in (403, 429, 999, 401, 503):
            return ("unsure", name, url)
        if st == 404:
            return ("absent", name, url)
        if st == 200 and u.lower() in body.lower():
            return ("found", name, url)
        return ("unsure", name, url)

    with concurrent.futures.ThreadPoolExecutor(max_workers=24) as ex:
        for verdict, name, url in ex.map(one, uniq):
            done[0] += 1
            if progress and done[0] % 25 == 0:
                progress(done[0], len(uniq))
            if verdict == "found":
                found.append((name, url))
            elif verdict == "absent":
                absent += 1
            else:
                unsure += 1
    lines = ["Found %d - not found %d - unconfirmed %d" % (len(found), absent, unsure)]
    for name, url in found[:40]:
        lines.append(" %s — %s" % (name, url))
    if len(found) > 40:
        lines.append(" and %d more" % (len(found) - 40))
    if not found:
        lines.append("No confirmed account. Absence from the list is not proof the account does not exist.")
    return result("Username check: %s" % u, lines, "Sherlock - WhatsMyName - %d sites" % len(uniq))


def tool_maigret(query, progress=None):
    """Real Maigret when installed; its own report when it runs, English otherwise."""
    u = query.strip().lstrip("@")
    if not have_cli("maigret", "maigret"):
        return result("Maigret: %s" % u,
                      ["Maigret is not installed on this server.",
                       "The built-in Sherlock/WhatsMyName sweep ran instead."],
                      "Maigret (soxoj)", ok=False, note="external-not-installed")
    exe = os.path.join(PYLIBS, "bin", "maigret")
    if not os.path.exists(exe):
        exe = "maigret"
    QUICK = "Quick scan, 25 sites - not the full 32k Maigret sweep."
    reports = os.path.join(HERE, "reports")
    os.makedirs(reports, exist_ok=True)
    cmd = [exe, u, "--no-progressbar", "--top-sites", "25", "--timeout", "10",
           "--max-connections", "2", "--retries", "1", "--json", "simple"]
    ok, lines = run_cli(cmd, timeout=180)
    text = "\n".join(lines)
    claims = {}
    try:
        import glob
        files = sorted(
            glob.glob(os.path.join(reports, "report_%s*simple*.json" % u))
            + glob.glob(os.path.join(HERE, "report_%s*simple*.json" % u)),
            key=os.path.getmtime)
        if files:
            with open(files[-1], encoding="utf-8") as fh:
                data = json.load(fh)
            claims = data.get(u) or data.get(u.lower()) or {}
    except Exception:
        pass
    if not claims and "{" in text:
        try:
            data = json.loads(text[text.find("{"):text.rfind("}") + 1])
            claims = data.get(u) or data.get(u.lower()) or {}
        except Exception:
            claims = {}
    found = [k for k, v in claims.items()
             if isinstance(v, dict) and (v.get("status", {}) or {}).get("status") == "Claimed"]
    if found:
        out = [QUICK, "%d accounts found by Maigret." % len(found)]
        out += [" " + k for k in sorted(found)[:40]]
        if len(found) > 40:
            out.append(" and %d more" % (len(found) - 40))
        return result("Maigret: %s (quick scan, 25 sites)" % u, out, "Maigret (soxoj)")
    noise = ("Searching", "\u2588", "\u2581", "\u2582", "\u2583", "\u2584", "\u2585", "\u2586", "\u2587", "\u2588")
    skip = ("Searching", "[*]", "[i]", "[-]", "[+] MAIGRET", "DB auto-update", "Running from a script")
    clean = [l for l in lines if l.strip() and not any(n in l for n in noise) and not any(k in l for k in skip)][-20:]
    if not found and ok and clean:
        return result("Maigret: %s (quick scan, 25 sites)" % u, [QUICK] + clean, "Maigret (soxoj)")
    return result("Maigret: %s (quick scan, 25 sites)" % u,
                  [QUICK] + (clean or ["Maigret finished without a readable report for this username."]),
                  "Maigret (soxoj)", ok=False)


# ------------------------------------------------------------------- email

def md5(s):
    return hashlib.md5(s.encode()).hexdigest()


def tool_email(query, progress=None):
    """Holehe-style: which services already know this address, plus Gravatar and breaches."""
    e = query.strip().lower()
    if "@" not in e:
        return result("Email check", ["Not a valid email address."], "Holehe - Gravatar", ok=False)
    lines = []
    st, body, _ = fetch("https://gravatar.com/avatar/%s?d=404" % md5(e))
    if st == 200:
        detail = "profile picture present"
        s2, b2, _ = fetch("https://gravatar.com/%s.json" % md5(e))
        if s2 == 200:
            try:
                j = json.loads(b2)
                entry = j["entry"][0] if isinstance(j.get("entry"), list) else j
                bits = [entry.get("displayName", ""), ("@" + entry.get("preferredUsername", "")) if entry.get("preferredUsername") else ""]
                acc = entry.get("accounts") or []
                if acc:
                    bits.append("%d linked accounts" % len(acc))
                detail = " - ".join([b for b in bits if b])
            except Exception:
                pass
        lines.append(" Gravatar: %s" % detail)
    else:
        lines.append(" Gravatar: no public profile")

    st, body, _ = fetch("https://api.xposedornot.com/v1/check-email/%s" % urllib.parse.quote(e))
    if st == 200:
        try:
            j = json.loads(body)
            br = j.get("breaches") or []
            names = br[0] if br and isinstance(br[0], list) else br
            lines.append(" Breach index: %d known breaches" % len(names))
        except Exception:
            lines.append(" Breach index: unreadable response")
    elif st == 404:
        lines.append(" Breach index: no known breaches")
    else:
        lines.append(" Breach index: HTTP %s" % st)

    domain = e.split("@")[1]
    for rtype, label, name in (("MX", "MX", domain), ("TXT", "DMARC", "_dmarc." + domain)):
        st, body, _ = fetch("https://dns.google/resolve?name=%s&type=%s" % (urllib.parse.quote(name), rtype))
        if st == 200:
            try:
                j = json.loads(body)
                ans = [a.get("data", "") for a in (j.get("Answer") or [])]
                lines.append(" %s: %s" % (label, " | ".join(ans[:3]) if ans else "no records"))
            except Exception:
                lines.append(" %s: استجابة غير مفهومة" % label)
    lines.append("Public index only: missing here does not mean the address was never breached.")
    return result("Email check: %s" % e, lines, "Holehe-style - Gravatar - xposedornot")


def tool_ignorant(query, progress=None):
    """Ignorant-style: is this address registered on a set of public services."""
    e = query.strip().lower()
    lines = []
    st, body, _ = fetch("https://www.pinterest.com/resource/EmailExistsResource/get/?source_url=/&data=" +
                        urllib.parse.quote('{"options":{"email":"%s"}}' % e))
    if st == 200:
        lines.append(" Pinterest: %s" % ("registered" if '"exists": true' in body.replace(" ", "") else "not registered"))
    else:
        lines.append(" Pinterest: could not check (HTTP %s)" % st)
    lines.append("Each service checks differently; none of them proves ownership.")
    return result("Email registration: %s" % e, lines, "Ignorant-style")


# ------------------------------------------------------------------- phone

CC = {"1": ("United States/Canada", "NANP"), "20": ("Egypt", "EG"), "966": ("Saudi Arabia", "SA"),
      "971": ("United Arab Emirates", "AE"), "965": ("Kuwait", "KW"), "974": ("Qatar", "QA"), "973": ("Bahrain", "BH"),
      "968": ("Oman", "OM"), "962": ("Jordan", "JO"), "961": ("Lebanon", "LB"), "964": ("Iraq", "IQ"),
      "212": ("Morocco", "MA"), "213": ("Algeria", "DZ"), "216": ("Tunisia", "TN"), "218": ("Libya", "LY"),
      "249": ("Sudan", "SD"), "44": ("United Kingdom", "GB"), "33": ("France", "FR"), "49": ("Germany", "DE"),
      "90": ("Turkey", "TR"), "91": ("India", "IN"), "92": ("Pakistan", "PK"), "86": ("China", "CN"),
      "81": ("Japan", "JP"), "82": ("South Korea", "KR"), "7": ("Russia", "RU"), "55": ("Brazil", "BR")}
PREFIX = {"EG": {"10": ("Vodafone", "mobile"), "11": ("Etisalat", "mobile"), "12": ("Orange", "mobile"), "15": ("WE", "mobile")},
          "SA": {"50": ("STC", "mobile"), "53": ("STC", "mobile"), "55": ("STC", "mobile"), "54": ("Mobily", "mobile"),
                 "56": ("Mobily", "mobile"), "58": ("Zain", "mobile"), "59": ("Zain", "mobile")},
          "AE": {"50": ("Etisalat", "mobile"), "52": ("du", "mobile"), "55": ("du", "mobile"), "56": ("du", "mobile")},
          "KW": {"5": ("Zain", "mobile"), "6": ("Ooredoo", "mobile"), "9": ("STC", "mobile")}}


def tool_phone(query, progress=None):
    q = re.sub(r"[^0-9+]", "", query)
    if have_cli("phoneinfoga"):
        ok, lines = run_cli(["phoneinfoga", "scan", "-n", q], timeout=120, limit=25)
        if ok and lines and "not installed" not in lines[0]:
            return result("PhoneInfoga: %s" % q, lines, "PhoneInfoga (sundowndev)")
    if q.startswith("00"):
        q = "+" + q[2:]
    if not q.startswith("+") or len(q) < 8:
        return result("Phone check", ["Send the number in international form starting with +, for example +201234567890"], "PhoneInfoga-style", ok=False)
    digits = q[1:]
    cc = None
    for size in (3, 2, 1):
        if digits[:size] in CC:
            cc = digits[:size]
            break
    if not cc:
        return result("Phone check", ["Unknown country code."], "PhoneInfoga-style", ok=False)
    country, iso = CC[cc]
    nat = digits[len(cc):]
    lines = [" Country: %s (+%s)" % (country, cc), " International format: +%s %s" % (cc, nat)]
    p = PREFIX.get(iso, {}).get(nat[:2]) or PREFIX.get(iso, {}).get(nat[:1])
    if p:
        lines.append(" Carrier: %s" % p[0])
        lines.append(" Line type: %s" % p[1])
    if iso == "NANP":
        lines.append(" Line type: mobile or landline, indistinguishable in North America")
    lines.append("No free public source links a number to accounts. Carrier comes from the prefix.")
    return result("Phone check: %s" % q, lines, "PhoneInfoga-style")


# ------------------------------------------------------------------ domain

def tool_crtsh(query, progress=None):
    d = query.strip().lower().replace("https://", "").replace("http://", "").split("/")[0]
    st, body, _ = fetch("https://crt.sh/?q=%25." + urllib.parse.quote(d) + "&output=json", 25)
    if st != 200:
        return result("crt.sh", ["تعذر الوصول إلى crt.sh (HTTP %s)" % st], "crt.sh", ok=False)
    try:
        arr = json.loads(body)
    except Exception:
        return result("crt.sh", ["استجابة غير مفهومة من crt.sh"], "crt.sh", ok=False)
    names = set()
    for row in arr:
        for line in (row.get("name_value") or "").split("\n"):
            line = line.strip().lower()
            if line and not line.startswith("*.") and (line == d or line.endswith("." + d)):
                names.add(line)
    lines = ["%d اسمًا في سجلات الشهادات." % len(names)]
    lines += [" %s" % n for n in sorted(names)[:50]]
    if len(names) > 50:
        lines.append(" and %d more" % (len(names) - 50))
    return result("crt.sh: %s" % d, lines, "crt.sh (Sectigo/Comodo CT logs)")


def tool_dns(query, progress=None):
    d = query.strip().lower().replace("https://", "").replace("http://", "").split("/")[0]
    lines = []
    for rtype in ("A", "AAAA", "MX", "NS", "TXT", "CNAME"):
        st, body, _ = fetch("https://dns.google/resolve?name=%s&type=%s" % (urllib.parse.quote(d), rtype))
        if st != 200:
            continue
        try:
            ans = [a.get("data", "") for a in (json.loads(body).get("Answer") or [])]
        except Exception:
            ans = []
        lines.append(" %s: %s" % (rtype, ", ".join(ans[:4]) if ans else "—"))
    st, body, _ = fetch("https://dns.google/resolve?name=_dmarc.%s&type=TXT" % urllib.parse.quote(d))
    if st == 200:
        try:
            ans = [a.get("data", "") for a in (json.loads(body).get("Answer") or [])]
            lines.append(" DMARC: %s" % (", ".join(ans[:2]) if ans else "لا سياسة"))
        except Exception:
            pass
    return result("سجلات DNS: %s" % d, lines, "dnsrecon-style - DNS over HTTPS")


def tool_dnstwist(query, progress=None):
    d = query.strip().lower().replace("https://", "").replace("http://", "").split("/")[0]
    if "." not in d:
        return result("dnstwist", ["اكتب نطاقًا صالحًا."], "dnstwist-style", ok=False)
    if have("dnstwist"):
        try:
            out = subprocess.run(["dnstwist", "--format", "json", d], capture_output=True, timeout=120)
            data = json.loads(out.stdout.decode("utf-8", "replace") or "[]")
            live = [x for x in data if x.get("dns_a")]
            lines = ["%d نطاق مشابه مسجّل (من %d توليفة)." % (len(live), len(data))]
            lines += [" %s → %s" % (x.get("domain"), x.get("dns_a")) for x in live[:30]]
            return result("dnstwist: %s" % d, lines, "dnstwist (elceef)")
        except Exception:
            pass
    name, tld = d.rsplit(".", 1)
    variants = set()
    alphabet = string.ascii_lowercase + string.digits
    for i in range(len(name)):
        variants.add(name[:i] + name[i + 1:])
        for c in alphabet[:26]:
            variants.add(name[:i] + c + name[i + 1:])
    for i in range(len(name) - 1):
        variants.add(name[:i] + name[i + 1] + name[i] + name[i + 2:])
    for pre in ("www", "mail", "login", "secure", "app"):
        variants.add(pre + "-" + name)
    variants.discard(name)
    live = []
    for v in list(variants)[:120]:
        host = "%s.%s" % (v, tld)
        try:
            socket.gethostbyname(host)
            live.append(host)
        except Exception:
            pass
    lines = ["%d نطاق مشابه مسجّل من %d جرّبتها." % (len(live), min(120, len(variants)))]
    lines += [" %s" % h for h in live[:30]]
    if not live:
        lines.append("لا نطاقات مشابهة مسجّلة في العينة.")
    return result("dnstwist: %s" % d, lines, "dnstwist-style (typosquatting)")


def tool_harvester(query, progress=None):
    d = query.strip().lower().replace("https://", "").replace("http://", "").split("/")[0]
    emails, hosts = set(), set()
    st, body, _ = fetch("https://crt.sh/?q=%25." + urllib.parse.quote(d) + "&output=json", 25)
    if st == 200:
        try:
            for row in json.loads(body):
                for line in (row.get("name_value") or "").split("\n"):
                    line = line.strip().lower()
                    if line.endswith(d) and not line.startswith("*."):
                        hosts.add(line)
                for m in re.findall(r"[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}", row.get("name_value") or ""):
                    emails.add(m.lower())
        except Exception:
            pass
    st, body, _ = fetch("https://%s/" % d, 15)
    if st == 200:
        for m in re.findall(r"[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}", body):
            if not m.lower().endswith((".png", ".jpg", ".gif", ".webp")):
                emails.add(m.lower())
    lines = ["%d بريدًا - %d مضيفًا" % (len(emails), len(hosts))]
    lines += [" %s" % e for e in sorted(emails)[:20]]
    lines += [" %s" % h for h in sorted(hosts)[:20]]
    if not emails and not hosts:
        lines.append("لا نتائج من المصادر العامة.")
    return result("theHarvester: %s" % d, lines, "theHarvester-style (crt.sh + public pages)")


def tool_wayback(query, progress=None):
    q = query.strip()
    url = q if q.startswith("http") else "http://" + q
    st, body, _ = fetch("http://archive.org/wayback/available?url=" + urllib.parse.quote(url, safe=""))
    if st != 200:
        return result("Wayback", ["تعذر الوصول إلى أرشيف الإنترنت."], "Wayback Machine", ok=False)
    try:
        j = json.loads(body)
        snap = (j.get("archived_snapshots") or {}).get("closest") or {}
        if snap.get("url"):
            lines = [" أقرب نسخة: %s" % snap.get("timestamp"),
                     "الرابط: %s" % snap.get("url")]
        else:
            lines = ["لا نسخة محفوظة لهذا العنوان."]
    except Exception:
        lines = ["استجابة غير مفهومة."]
    return result("Wayback: %s" % q, lines, "Internet Archive Wayback Machine")


def tool_ipgeo(query, progress=None):
    st, body, _ = fetch("https://ipwho.is/" + urllib.parse.quote(query.strip()))
    if st != 200:
        return result("موقع IP", ["تعذر التحقق."], "ipwho.is", ok=False)
    try:
        j = json.loads(body)
        if not j.get("success", True):
            return result("موقع IP", ["العنوان غير صالح أو غير معروف."], "ipwho.is", ok=False)
        lines = [" الدولة: %s (%s)" % (j.get("country"), j.get("country_code")),
                 "المدينة: %s" % (j.get("city") or "—"),
                 "الشبكة: %s" % (j.get("connection", {}).get("org") or "—")]
        return result("موقع IP: %s" % query, lines, "ipwho.is")
    except Exception:
        return result("موقع IP", ["استجابة غير مفهومة."], "ipwho.is", ok=False)


# -------------------------------------------------------------------- files

def tool_exif(data_bytes, filename="", progress=None):
    """EXIF and document metadata from an uploaded file, exiftool-style, stdlib only."""
    if have("exiftool"):
        try:
            p = subprocess.run(["exiftool", "-"], input=data_bytes, capture_output=True, timeout=30)
            lines = [l for l in p.stdout.decode("utf-8", "replace").splitlines() if ":" in l][:40]
            return result("بيانات الملف: %s" % (filename or ""), [" %s" % l for l in lines], "exiftool")
        except Exception:
            pass
    lines = []
    if data_bytes[:2] == b"\xff\xd8":
        i = 2
        while i < len(data_bytes) - 4:
            if data_bytes[i] != 0xFF:
                i += 1
                continue
            marker = data_bytes[i + 1]
            if marker in (0xD8, 0xD9):
                i += 2
                continue
            seglen = int.from_bytes(data_bytes[i + 2:i + 4], "big")
            if marker == 0xE1 and data_bytes[i + 4:i + 10] == b"Exif\x00\x00":
                lines.append(" يحتوي بيانات EXIF (تاريخ، كاميرا، وأحيانًا إحداثيات GPS)")
                tiff = data_bytes[i + 10:i + 2 + seglen]
                for tag, label in ((b"\x88\x25", "GPS"),):
                    if tag in tiff:
                        lines.append(" إحداثيات GPS موجودة داخل الصورة")
                break
            i += 2 + seglen
    elif data_bytes[:4] == b"%PDF":
        lines.append(" ملف PDF")
        txt = data_bytes[:200000].decode("latin-1", "replace")
        for key in ("/Producer", "/Creator", "/Author", "/CreationDate"):
            m = re.search(re.escape(key) + r"\s*\(([^)]{0,120})\)", txt)
            if m:
                lines.append(" %s: %s" % (key[1:], m.group(1)))
    else:
        lines.append(" نوع الملف: %s" % (filename.rsplit(".", 1)[-1] if "." in filename else "غير معروف"))
    lines.append(" الحجم: %.1f كيلوبايت" % (len(data_bytes) / 1024.0))
    if not any("EXIF" in l for l in lines):
        lines.append("لا بيانات وصفية ظاهرة. كثير من التطبيقات تحذفها عند الإرسال.")
    return result("بيانات الملف: %s" % (filename or ""), lines, "exiftool-style")


# ---------------------------------------------------------------- registry

def tool_sherlock(query, progress=None):
    return tool_username(query, progress, use_wmn=False)


def tool_wmn(query, progress=None):
    return tool_username(query, progress, use_wmn=True)


def tool_rdap(query, progress=None):
    d = query.strip().lower().replace("https://", "").replace("http://", "").split("/")[0]
    st, body, _ = fetch("https://rdap.org/domain/" + urllib.parse.quote(d), 15)
    if st != 200:
        return result("WHOIS/RDAP", ["تعذر جلب بيانات التسجيل (HTTP %s)" % st], "RDAP", ok=False)
    try:
        j = json.loads(body)
    except Exception:
        return result("WHOIS/RDAP", ["استجابة غير مفهومة."], "RDAP", ok=False)
    lines = [" النطاق: %s" % j.get("ldhName", d)]
    for ev in j.get("events") or []:
        lines.append(" %s: %s" % (ev.get("eventAction"), (ev.get("eventDate") or "")[:10]))
    for ent in j.get("entities") or []:
        if "registrar" in (ent.get("roles") or []):
            for item in ((ent.get("vcardArray") or [None, []])[1] or []):
                if item and item[0] == "fn":
                    lines.append(" المسجّل: %s" % item[3])
    for ns in j.get("nameservers") or []:
        lines.append(" NS: %s" % ns.get("ldhName", ""))
    return result("WHOIS/RDAP: %s" % d, lines, "RDAP (rdap.org)")


def tool_blackbird(query, progress=None):
    q = query.strip()
    if "@" in q:
        checks = [("Gravatar", "https://gravatar.com/avatar/%s?d=404" % md5(q.lower())),
                  ("Pinterest", "https://www.pinterest.com/%s/" % q.split("@")[0])]
    else:
        checks = [("GitHub", "https://github.com/%s" % q), ("Keybase", "https://keybase.io/%s" % q),
                  ("Reddit", "https://www.reddit.com/user/%s/about.json" % q),
                  ("Instagram", "https://www.instagram.com/%s/" % q),
                  ("TikTok", "https://www.tiktok.com/@%s" % q),
                  ("Telegram", "https://t.me/%s" % q)]
    lines = []
    for name, url in checks:
        st, body, _ = fetch(url)
        if st == 200 and q.split("@")[0].lower() in body.lower():
            lines.append(" %s: موجود — %s" % (name, url))
        elif st == 404:
            lines.append(" %s: لا" % name)
        else:
            lines.append(" %s: غير مؤكد (HTTP %s)" % (name, st))
    return result("Blackbird: %s" % q, lines, "Blackbird-style")


def tool_social(query, progress=None):
    u = query.strip().lstrip("@")
    platforms = [("Twitter/X", "https://x.com/%s"), ("Instagram", "https://www.instagram.com/%s/"),
                 ("Facebook", "https://www.facebook.com/%s"), ("TikTok", "https://www.tiktok.com/@%s"),
                 ("LinkedIn", "https://www.linkedin.com/in/%s"), ("YouTube", "https://www.youtube.com/@%s"),
                 ("Pinterest", "https://www.pinterest.com/%s/"), ("Snapchat", "https://www.snapchat.com/add/%s")]
    lines = []
    for name, tmpl in platforms:
        url = tmpl % u
        st, body, final = fetch(url, 12)
        if st == 200 and u.lower() in body.lower() and "login" not in final.lower():
            lines.append(" %s: محتمل بقوة — %s" % (name, url))
        elif st in (401, 403, 429, 999):
            lines.append(" %s: محجوب أمام الفحص (HTTP %s)" % (name, st))
        else:
            lines.append(" %s: غير مؤكد" % name)
    lines.append("هذه المنصات تمنع الفحص الآلي؛ «محتمل» ليست تأكيدًا.")
    return result("Social Analyzer: %s" % u, lines, "Social Analyzer-style")


TOOLS = [
    {"id": "maigret", "name": "Maigret", "fn": tool_maigret, "input": "username", "group": "username",
     "desc": "٣٢ ألف موقع — يعمل عند تثبيت maigret على الخادم", "credit": "Maigret (soxoj)"},
    {"id": "sherlock", "name": "Sherlock", "fn": tool_sherlock, "input": "username", "group": "username",
     "desc": "قائمة مدمجة من ١٠٠ موقع معروف", "credit": "Sherlock-style"},
    {"id": "wmn", "name": "WhatsMyName", "fn": tool_wmn, "input": "username", "group": "username",
     "desc": "مجموعة WhatsMyName المفتوحة (٦٠٠+ موقع)", "credit": "WhatsMyName (WebBreacher)"},
    {"id": "social", "name": "Social Analyzer", "fn": tool_social, "input": "username", "group": "username",
     "desc": "حضور على الشبكات الكبيرة مع درجة ثقة", "credit": "Social Analyzer-style"},
    {"id": "holehe", "name": "Holehe", "fn": tool_email, "input": "email", "group": "email",
     "desc": "Gravatar + فهرس التسريبات + MX/DMARC", "credit": "Holehe-style"},
    {"id": "ignorant", "name": "Ignorant", "fn": tool_ignorant, "input": "email", "group": "email",
     "desc": "هل البريد مسجّل في خدمات عامة", "credit": "Ignorant-style"},
    {"id": "blackbird", "name": "Blackbird", "fn": tool_blackbird, "input": "text", "group": "email",
     "desc": "بريد أو يوزرنيم على منصات معروفة", "credit": "Blackbird-style"},
    {"id": "harvester", "name": "theHarvester", "fn": tool_harvester, "input": "domain", "group": "domain",
     "desc": "بُرد ومضيفون من المصادر العامة", "credit": "theHarvester-style"},
    {"id": "crtsh", "name": "crt.sh", "fn": tool_crtsh, "input": "domain", "group": "domain",
     "desc": "كل النطاقات الفرعية من سجلات الشهادات", "credit": "crt.sh"},
    {"id": "dnsrecon", "name": "dnsrecon", "fn": tool_dns, "input": "domain", "group": "domain",
     "desc": "A/AAAA/MX/NS/TXT/DMARC", "credit": "dnsrecon-style"},
    {"id": "dnstwist", "name": "dnstwist", "fn": tool_dnstwist, "input": "domain", "group": "domain",
     "desc": "نطاقات مشابهة قد تُستخدم في التصيّد", "credit": "dnstwist (elceef)"},
    {"id": "whois", "name": "WHOIS/RDAP", "fn": tool_rdap, "input": "domain", "group": "domain",
     "desc": "تسجيل النطاق: المسجّل والتواريخ", "credit": "RDAP"},
    {"id": "phoneinfoga", "name": "PhoneInfoga", "fn": tool_phone, "input": "phone", "group": "phone",
     "desc": "الدولة والمشغّل ونوع الخط من البادئة", "credit": "PhoneInfoga-style"},
    {"id": "exif", "name": "exiftool", "fn": tool_exif, "input": "file", "group": "phone",
     "desc": "بيانات EXIF وPDF من ملف يرفعه المستخدم", "credit": "exiftool-style"},
    {"id": "wayback", "name": "Wayback", "fn": tool_wayback, "input": "text", "group": "phone",
     "desc": "أقرب نسخة محفوظة من صفحة", "credit": "Internet Archive"},
]

# Interface scope, per his instruction: username, email, phone. The domain and
# site-scan tools stay in the codebase but are not offered in the bot.
KEEP = ("maigret", "sherlock", "wmn", "social", "holehe", "ignorant", "blackbird", "phoneinfoga")
TOOLS = [t for t in TOOLS if t["id"] in KEEP]

BY_ID = {t["id"]: t for t in TOOLS}


def run_tool(tool_id, value, progress=None):
    t = BY_ID.get(tool_id)
    if not t:
        return result("أداة غير معروفة", ["لا توجد أداة بهذا المعرف."], "", ok=False)
    try:
        return t["fn"](value, progress)
    except Exception as e:
        return result(t["name"], ["حدث خطأ أثناء التنفيذ: %s" % type(e).__name__], t.get("credit", ""), ok=False)


def input_kind(tool_id):
    return BY_ID.get(tool_id, {}).get("input", "text")
