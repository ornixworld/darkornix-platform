# -*- coding: utf-8 -*-
"""Tool registry. One module per tool; the bot only sees this list.

Each entry names the module function that produces the result, so a tool can be
read, fixed or replaced on its own.
"""
from . import blackbird, holehe, ignorant, maigret, phone, sherlock, social, username, wmn
from . import domain

# Names the registry below refers to.
tool_maigret = maigret.tool_maigret
tool_sherlock = sherlock.tool_sherlock
tool_wmn = wmn.tool_wmn
tool_social = social.tool_social
tool_email = holehe.tool_email
tool_ignorant = ignorant.tool_ignorant
tool_blackbird = blackbird.tool_blackbird
tool_phone = phone.tool_phone
tool_crtsh = domain.tool_crtsh
tool_dns = domain.tool_dns
tool_dnstwist = domain.tool_dnstwist
tool_harvester = domain.tool_harvester
tool_wayback = domain.tool_wayback
tool_ipgeo = domain.tool_ipgeo
tool_rdap = domain.tool_rdap
tool_exif = domain.tool_exif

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

RUNNERS = {
    "maigret": maigret.tool_maigret,
    "sherlock": sherlock.tool_sherlock,
    "wmn": wmn.tool_wmn,
    "social": social.tool_social,
    "holehe": holehe.tool_email,
    "ignorant": ignorant.tool_ignorant,
    "blackbird": blackbird.tool_blackbird,
    "phoneinfoga": phone.tool_phone,
}

KEEP = ("maigret", "sherlock", "wmn", "social", "holehe", "ignorant", "blackbird", "phoneinfoga")
TOOLS = [t for t in TOOLS if t["id"] in KEEP]
for _t in TOOLS:
    _t["runner"] = RUNNERS.get(_t["id"])

BY_ID = {t["id"]: t for t in TOOLS}


def run_tool(tool_id, value, progress=None):
    tool = BY_ID.get(tool_id)
    if not tool:
        from .common import result
        return result("Unknown tool", ["There is no tool with that id."], "", ok=False)
    return tool["runner"](value, progress)


def input_kind(tool_id):
    tool = BY_ID.get(tool_id)
    return tool.get("input") if tool else None
