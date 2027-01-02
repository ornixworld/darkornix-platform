# -*- coding: utf-8 -*-
"""Configuration: everything that comes from the environment, in one place."""
import os

VERSION = "2.0.0"
CREDIT = "@DarkOrnix"
HERE = os.path.dirname(os.path.abspath(__file__))

BOT_TOKEN = os.environ.get("BOT_TOKEN", "").strip()
ADMIN_IDS = set(x.strip() for x in os.environ.get("ADMIN_IDS", "").split(",") if x.strip())
DB_PATH = os.environ.get("DB_PATH", os.path.join(HERE, "recon.db"))
LOG_PATH = os.environ.get("LOG_PATH", os.path.join(HERE, "recon.log"))
API = "https://api.telegram.org/bot%s/" % BOT_TOKEN

BASE_LIMIT = 10
PER_INVITE = 2
MAX_LIMIT = 50
