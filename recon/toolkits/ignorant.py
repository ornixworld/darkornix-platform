# -*- coding: utf-8 -*-
"""Email registration on public services (Ignorant-style)."""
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
