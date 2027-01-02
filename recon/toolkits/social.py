# -*- coding: utf-8 -*-
"""Social Analyzer button."""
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
