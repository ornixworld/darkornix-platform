#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""Lettering and frames, matched to the DarkOrnix hosting bot.

Bold first letter of each word, small caps for the rest, and a boxed title.
"""

BOLD_FIRST = {
    "a": "𝐀", "b": "𝐁", "c": "𝐂", "d": "𝐃", "e": "𝐄", "f": "𝐅", "g": "𝐆", "h": "𝐇",
    "i": "𝐈", "j": "𝐉", "k": "𝐊", "l": "𝐋", "m": "𝐌", "n": "𝐍", "o": "𝐎", "p": "𝐏",
    "q": "𝐐", "r": "𝐑", "s": "𝐒", "t": "𝐓", "u": "𝐔", "v": "𝐕", "w": "𝐖", "x": "𝐗",
    "y": "𝐘", "z": "𝐙",
}
SMALL_CAPS = {
    "a": "ᴀ", "b": "ʙ", "c": "ᴄ", "d": "ᴅ", "e": "ᴇ", "f": "ғ", "g": "ɢ", "h": "ʜ",
    "i": "ɪ", "j": "ᴊ", "k": "ᴋ", "l": "ʟ", "m": "ᴍ", "n": "ɴ", "o": "ᴏ", "p": "ᴘ",
    "q": "ǫ", "r": "ʀ", "s": "s", "t": "ᴛ", "u": "ᴜ", "v": "ᴠ", "w": "ᴡ", "x": "x",
    "y": "ʏ", "z": "ᴢ",
}


def B(text):
    out = []
    new_word = True
    for ch in str(text):
        low = ch.lower()
        if "a" <= low <= "z":
            out.append(BOLD_FIRST[low] if new_word else SMALL_CAPS[low])
            new_word = False
        else:
            out.append(ch)
            new_word = True
    return "".join(out)


def box(*lines, width=None):
    body = [str(l) for l in lines]
    inner = width or max(len(l) for l in body) + 6
    top = "┏" + "━" * inner + "┓"
    bottom = "┗" + "━" * inner + "┛"
    rows = ["┃" + l.center(inner) + "┃" for l in body]
    return "\n".join([top] + rows + [bottom])
