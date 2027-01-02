# -*- coding: utf-8 -*-
"""Blackbird button."""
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
from .username import tool_username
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
