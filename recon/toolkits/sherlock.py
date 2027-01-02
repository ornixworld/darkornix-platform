# -*- coding: utf-8 -*-
"""Sherlock button: the built-in sweep without the WhatsMyName list."""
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
def tool_sherlock(query, progress=None):
    return tool_username(query, progress, use_wmn=False)
