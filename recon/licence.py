#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""Admin licence commands inside the recon bot.

The licence store lives in the platform's Postgres and is reached through the
platform's own internal endpoint, so a code made here is the same code the
Rasid app activates against /api/license/activate.
"""
import json
import os
import urllib.error
import urllib.request

PLATFORM = os.environ.get("PLATFORM_URL", "http://127.0.0.1:3000").rstrip("/")
KEY = os.environ.get("RECON_INTERNAL_KEY", "")

COMMANDS = (
    "/code", "/codes", "/revoke",
    "/كود", "/اكواد", "/الأكواد", "/الغاء", "/إلغاء",
)


def is_licence_command(text):
    head = (text or "").split()
    if not head:
        return False
    return head[0].split("@")[0].lower() in COMMANDS


def call(text):
    body = json.dumps({"text": text}).encode("utf-8")
    req = urllib.request.Request(
        PLATFORM + "/api/recon/admin/cmd",
        data=body,
        headers={"content-type": "application/json", "x-recon-key": KEY},
        method="POST",
    )
    with urllib.request.urlopen(req, timeout=30) as r:
        return json.loads(r.read().decode("utf-8"))


def handle(text, chat_id, send):
    try:
        res = call(text)
        reply = res.get("reply") or "لا رد من مخزن الترخيص."
    except urllib.error.HTTPError as e:
        reply = "خطأ في مخزن الترخيص: HTTP %s" % e.code
    except Exception as e:
        reply = "تعذّر الوصول لمخزن الترخيص: %s" % e
    send(chat_id, reply)
