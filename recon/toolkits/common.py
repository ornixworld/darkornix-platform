# -*- coding: utf-8 -*-
"""Shared plumbing: paths, vendored data, HTTP fetch, subprocess helpers, result()."""
import gzip
import hashlib
import importlib.util
import io
import json
import os
import random
import re
import shutil
import ssl
import string
import subprocess
import sys
import time
import urllib.error
import urllib.parse
import urllib.request

HERE = os.path.dirname(os.path.abspath(__file__))

PYLIBS = os.path.join(HERE, "pylibs")

BIN = os.path.join(HERE, "bin")

UA = "Mozilla/5.0 (Linux; Android 13) ReconBot/1.0 (+open sources only)"

CACHE = os.environ.get("RECON_CACHE", os.path.join(os.path.dirname(os.path.abspath(__file__)), "cache"))

WMN_URL = "https://raw.githubusercontent.com/WebBreacher/WhatsMyName/main/wmn-data.json"

DATA_DIR = os.path.join(HERE, "data")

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

def local_json(name):
    """Read a vendored data file; the project carries its own site databases."""
    try:
        with open(os.path.join(DATA_DIR, name), encoding="utf-8") as fh:
            return json.load(fh)
    except Exception:
        return None

def md5(s):
    return hashlib.md5(s.encode()).hexdigest()
