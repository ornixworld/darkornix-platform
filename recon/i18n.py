#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""Two languages, chosen once at first open, switchable any time with /lang."""

LANG = {"current": "ar"}

S = {
    "choose_lang": {
        "ar": "<b>أهلًا بك</b>\n\nاختر لغة البوت:\nChoose your language:",
        "en": "<b>Welcome</b>\n\nاختر لغة البوت:\nChoose your language:",
    },
    "welcome": {
        "ar": "<b>بوت الاستطلاع المفتوح</b> · Recon Bot {v}\n\n<b>{n} أداة</b> مفتوحة المصدر خلف بوت واحد، بلا مفاتيح مدفوعة وبلا مصادر مسرّبة.\n\nاختر أداة، وسيسألك البوت عما يحتاجه: يوزرنيم، بريد، رقم، نطاق، أو ملف.\n\n<i>استخدمه على اسمك أو على هدف لديك تفويض صريح بفحصه.</i>\n<i>صناعة: {credit}</i>",
        "en": "<b>Recon Bot</b> {v}\n\n<b>{n} open-source tools</b> behind one bot. No paid keys, no leaked data.\n\nPick a tool; the bot asks for what it needs: a username, email, phone, domain or a file.\n\n<i>Use it on yourself, or on a target you have written permission to check.</i>\n<i>Built by {credit}</i>",
    },
    "invite": {"ar": "🎟 دعوة أصدقاء", "en": "🎟 Invite friends"},
    "top": {"ar": "🏆 المتصدرون", "en": "🏆 Leaderboard"},
    "admin": {"ar": "⚙️ لوحة الإدارة", "en": "⚙️ Admin panel"},
    "pick_tool": {"ar": "اختر أداة من القائمة، أو /start لعرضها.", "en": "Pick a tool from the menu, or /start to see it."},
    "running": {"ar": "جارٍ التنفيذ…", "en": "Running…"},
    "source": {"ar": "المصدر", "en": "Source"},
    "seconds": {"ar": "ثانية", "en": "s"},
    "built_by": {"ar": "صناعة", "en": "Built by"},
    "no_results": {"ar": "لا نتائج.", "en": "No results."},
    "stopped": {"ar": "تم إيقاف وصولك إلى هذا البوت.", "en": "Your access to this bot has been stopped."},
    "admin_only": {"ar": "هذه اللوحة للمشرف فقط. معرّفك: ", "en": "Admin only. Your id: "},
    "tool_off": {"ar": "هذه الأداة معطّلة حاليًا.", "en": "That tool is currently disabled."},
    "your_invite": {"ar": "رابط دعوتك", "en": "Your invite link"},
    "joined_via": {"ar": "من انضم عبرك", "en": "Joined through you"},
    "no_refs": {"ar": "لا إحالات بعد.", "en": "No referrals yet."},
    "leaders": {"ar": "المتصدرون", "en": "Leaderboard"},
    "announce": {"ar": "إعلان", "en": "Announcement"},
    "sent_to": {"ar": "أُرسلت إلى", "en": "Sent to"},
    "of": {"ar": "من", "en": "of"},
    "done": {"ar": "تم.", "en": "Done."},
    "send_file": {"ar": "أرسل الملف نفسه الآن (صورة أو PDF)", "en": "Send the file itself now (image or PDF)"},
    "file_hint": {"ar": "أرسل الملف كملف (Document) حتى أقرأه.", "en": "Send it as a Document so I can read it."},
    "pick_first": {"ar": "أرسل الملف بعد اختيار أداة «بيانات ملف».", "en": "Choose the file-metadata tool first, then send the file."},
    "dl_failed": {"ar": "تعذر تنزيل الملف: ", "en": "Could not download the file: "},
    "tool_failed": {"ar": "حدث خطأ أثناء التنفيذ: ", "en": "The tool failed: "},
    "usage_title": {"ar": "استخدام الأدوات", "en": "Tool usage"},
    "users_title": {"ar": "آخر المستخدمين", "en": "Recent users"},
    "refs_title": {"ar": "أكثر من دعا مستخدمين", "en": "Top inviters"},
    "tools_toggle": {"ar": "اضغط لتفعيل أو تعطيل أي أداة:", "en": "Tap to enable or disable a tool:"},
    "back": {"ar": "⬅️ رجوع", "en": "⬅️ Back"},
    "invited_new": {"ar": "دعوة ناجحة", "en": "Invite worked"},
    "invited_body": {"ar": "انضم مستخدم جديد عبر رابطك. عدد دعواتك الآن: ", "en": "Someone joined through your link. Your invites: "},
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

S.update({
    "press_start": {"ar": "اضغط ▶️ ابدأ ثم أرسل القيمة.", "en": "Press ▶️ Start, then send the value."},
    "help": {"ar": "<b>المساعدة</b>\n\nابحث: ١٥ أداة مفتوحة المصدر في أربع مجموعات.\nحسابي: حدّك اليومي ودعواتك.\nاللغة: تبديل العربية/الإنجليزية.\n\nكل أداة تفتح شاشة خاصة: ابدأ، نتيجة، تقرير، رجوع.\n\nالحد: ١٠ استخدامات في الساعة، وكل دعوة ترفعه ٢ حتى ٥٠.\n\n<i>استخدمه على اسمك أو على هدف لديك تفويض صريح بفحصه.</i>\n<i>{credit}</i>",
            "en": "<b>Help</b>\n\nSearch: 15 open-source tools in four groups.\nMy account: your hourly limit and invites.\nLanguage: switch Arabic/English.\n\nEvery tool opens its own screen: start, result, report, back.\n\nLimit: 10 uses per hour, +2 per invite up to 50.\n\n<i>Use it on yourself, or on a target you have written permission to check.</i>\n<i>{credit}</i>"},
    "limit_hit": {"ar": "بلغت الحد: <b>{used}</b> من <b>{lim}</b> في الساعة.\nادعُ صديقًا لترفع الحد، أو انتظر ساعة.",
                  "en": "Limit reached: <b>{used}</b> of <b>{lim}</b> this hour.\nInvite a friend to raise it, or wait an hour."},
})

S.update({
    "search_btn": {"ar": "🔎 ابحث", "en": "🔎 Search"},
    "me_btn": {"ar": "👤 حسابي", "en": "👤 My account"},
    "lang_btn": {"ar": "🌐 اللغة / Language", "en": "🌐 Language / اللغة"},
    "help_btn": {"ar": "❓ المساعدة", "en": "❓ Help"},
    "pick_kind": {"ar": "<b>ابحث</b>\nاختر نوع الهدف:", "en": "<b>Search</b>\nPick a target type:"},
    "pick_tool2": {"ar": "<b>ابحث</b>\nاختر أداة:", "en": "<b>Search</b>\nPick a tool:"},
})
