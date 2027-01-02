# -*- coding: utf-8 -*-
"""Username sweep: Sherlock and WhatsMyName site lists, checked in parallel."""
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
import sys
import time
import urllib.error
import urllib.parse
import urllib.request

from .common import *  # noqa: F401,F403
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
    wmn = local_json("wmn-data.json") or (cached_json(WMN_URL, "whatsmyname.json") if use_wmn else None)
    if isinstance(wmn, dict) and wmn.get("sites"):
        for s in wmn["sites"][:400]:
            uri = s.get("uri_check") or s.get("uri_pretty") or ""
            name = s.get("name") or ""
            if "{account}" in uri and name:
                sites.append((name, uri.replace("{account}", "{u}")))
    sherlock = local_json("sherlock-data.json") if use_wmn else None
    if isinstance(sherlock, dict):
        for name, meta in sherlock.items():
            url = (meta or {}).get("url") or ""
            if "{username}" in url and name:
                sites.append((name, url.replace("{username}", "{u}")))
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
