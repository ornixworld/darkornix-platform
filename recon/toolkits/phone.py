# -*- coding: utf-8 -*-
"""Phone: PhoneInfoga when installed, prefix and carrier otherwise."""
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
