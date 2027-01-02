#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""Two languages, chosen once at first open, switchable any time with /lang.

Plain text only: no bold blocks, no decorative characters, no emoji.
"""

LANG = {"current": "ar"}

S = {
 "admin": {
  "ar": "لوحة الإدارة",
  "en": "Admin panel"
 },
 "admin_only": {
  "ar": "هذه اللوحة للمشرف فقط. معرّفك:",
  "en": "Admin only. Your id:"
 },
 "announce": {
  "ar": "إعلان",
  "en": "Announcement"
 },
 "ask_username": {
  "ar": "أرسل اسم المستخدم الذي تريد البحث عنه.",
  "en": "Send the username you want to look up."
 },
 "back": {
  "ar": "رجوع",
  "en": "Back"
 },
 "built_by": {
  "ar": "صناعة",
  "en": "Built by"
 },
 "choose_lang": {
  "ar": "اختر لغة البوت.\nChoose your language.",
  "en": "Choose your language.\nاختر لغة البوت."
 },
 "dl_failed": {
  "ar": "تعذر تنزيل الملف:",
  "en": "Could not download the file:"
 },
 "done": {
  "ar": "تم.",
  "en": "Done."
 },
 "file_hint": {
  "ar": "أرسل الملف كملف (Document) حتى أقرأه.",
  "en": "Send it as a Document so I can read it."
 },
 "find_username": {
  "ar": "ابحث عن يوزرنيم",
  "en": "Search a username"
 },
 "g_domain": {
  "ar": "نطاق",
  "en": "Domain"
 },
 "g_email": {
  "ar": "بريد",
  "en": "Email"
 },
 "g_phone": {
  "ar": "رقم وملفات",
  "en": "Phone and files"
 },
 "g_username": {
  "ar": "يوزرنيم",
  "en": "Username"
 },
 "help": {
  "ar": "المساعدة.\n\nابحث عن يوزرنيم: أول زر في القائمة، وهو أهم ما في البوت.\nبريد، نطاق، رقم وملفات: كل نوع له زره.\nحسابي: استخدامك في الساعة وحدك ودعواتك.\nاللغة: تبديل العربية والإنجليزية.\n\nكل أداة: ابدأ، ثم أرسل القيمة، ثم النتيجة، ثم تقرير، ثم رجوع.\n\nالحد 10 استخدامات في الساعة، وكل دعوة ترفعه 2 حتى 50.\nاستخدمه على اسمك أو على هدف لديك تفويض صريح بفحصه.\n{credit}",
  "en": "Help.\n\nSearch a username: the first button in the menu, and the main thing this bot does.\nEmail, domain, phone and files: each has its own button.\nMy account: your hourly usage, limit and invites.\nLanguage: switch Arabic and English.\n\nEvery tool: start, send the value, result, report, back.\n\nLimit 10 uses an hour, +2 per invite up to 50.\nUse it on yourself, or on a target you have written permission to check.\n{credit}"
 },
 "help_btn": {
  "ar": "المساعدة",
  "en": "Help"
 },
 "invite": {
  "ar": "دعوة أصدقاء",
  "en": "Invite friends"
 },
 "invited_body": {
  "ar": "انضم مستخدم جديد عبر رابطك. عدد دعواتك الآن:",
  "en": "Someone joined through your link. Your invites:"
 },
 "invited_new": {
  "ar": "دعوة ناجحة",
  "en": "Invite worked"
 },
 "joined_via": {
  "ar": "من انضم عبرك",
  "en": "Joined through you"
 },
 "lang_btn": {
  "ar": "اللغة",
  "en": "Language"
 },
 "leaders": {
  "ar": "المتصدرون",
  "en": "Leaderboard"
 },
 "limit_hit": {
  "ar": "بلغت الحد: {used} من {lim} في الساعة.\nادع صديقا لترفع الحد، أو انتظر ساعة.",
  "en": "Limit reached: {used} of {lim} this hour.\nInvite a friend to raise it, or wait an hour."
 },
 "me_btn": {
  "ar": "حسابي",
  "en": "My account"
 },
 "more": {
  "ar": "المزيد",
  "en": "More"
 },
 "no_refs": {
  "ar": "لا إحالات بعد.",
  "en": "No referrals yet."
 },
 "no_results": {
  "ar": "لا نتائج.",
  "en": "No results."
 },
 "of": {
  "ar": "من",
  "en": "of"
 },
 "pick_first": {
  "ar": "أرسل الملف بعد اختيار أداة «بيانات ملف».",
  "en": "Choose the file-metadata tool first, then send the file."
 },
 "pick_kind": {
  "ar": "اختر نوع الهدف.",
  "en": "Pick a target type."
 },
 "pick_tool": {
  "ar": "اختر أداة من القائمة، أو /start لعرضها.",
  "en": "Pick a tool from the menu, or /start to see it."
 },
 "pick_tool2": {
  "ar": "اختر أداة.",
  "en": "Pick a tool."
 },
 "press_start": {
  "ar": "اضغط ابدأ ثم أرسل القيمة.",
  "en": "Press start, then send the value."
 },
 "refs_title": {
  "ar": "أكثر من دعا مستخدمين",
  "en": "Top inviters"
 },
 "running": {
  "ar": "جارٍ التنفيذ...",
  "en": "Running..."
 },
 "search_btn": {
  "ar": "ابحث عن يوزرنيم",
  "en": "Search a username"
 },
 "seconds": {
  "ar": "ثانية",
  "en": "s"
 },
 "send_file": {
  "ar": "أرسل الملف نفسه الآن (صورة أو PDF)",
  "en": "Send the file itself now (image or PDF)"
 },
 "sent_to": {
  "ar": "أُرسلت إلى",
  "en": "Sent to"
 },
 "source": {
  "ar": "المصدر",
  "en": "Source"
 },
 "stopped": {
  "ar": "تم إيقاف وصولك إلى هذا البوت.",
  "en": "Your access to this bot has been stopped."
 },
 "tool_failed": {
  "ar": "حدث خطأ أثناء التنفيذ:",
  "en": "The tool failed:"
 },
 "tool_off": {
  "ar": "هذه الأداة معطّلة حاليًا.",
  "en": "That tool is currently disabled."
 },
 "tools_toggle": {
  "ar": "اضغط لتفعيل أو تعطيل أي أداة:",
  "en": "Tap to enable or disable a tool:"
 },
 "top": {
  "ar": "المتصدرون",
  "en": "Leaderboard"
 },
 "usage_title": {
  "ar": "استخدام الأدوات",
  "en": "Tool usage"
 },
 "username_title": {
  "ar": "نتيجة البحث عن",
  "en": "Results for"
 },
 "users_title": {
  "ar": "آخر المستخدمين",
  "en": "Recent users"
 },
 "welcome": {
  "ar": "بوت الاستطلاع المفتوح، الإصدار {v}.\n\n{n} أداة مفتوحة المصدر. ابحث عن يوزرنيم أولا، أو اختر بريدا أو نطاقا أو رقما من الأزرار تحت.\n\nاستخدمه على اسمك، أو على هدف لديك تفويض صريح بفحصه.\nصناعة {credit}",
  "en": "Recon Bot {v}.\n\n{n} open-source tools. Start with a username search, or pick email, domain or phone from the buttons below.\n\nUse it on yourself, or on a target you have written permission to check.\nBuilt by {credit}"
 },
 "your_invite": {
  "ar": "رابط دعوتك",
  "en": "Your invite link"
 }
}

def t(key, **kw):
    entry = S.get(key, {})
    text = entry.get(LANG["current"]) or entry.get("ar") or key
    return text.format(**kw) if kw else text


def set_lang(code):
    if code in ("ar", "en"):
        LANG["current"] = code
        return True
    return False
