# -*- coding: utf-8 -*-
"""Email: Gravatar, breach index and domain records."""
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
