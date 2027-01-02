# -*- coding: utf-8 -*-
"""Domain and file tools. Kept for completeness; not offered in the bot."""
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
