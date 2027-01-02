# -*- coding: utf-8 -*-
"""Maigret: the real CLI, quick scan with its own report."""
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
