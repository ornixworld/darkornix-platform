# -*- coding: utf-8 -*-
"""Standalone HTML report: the export he shows people."""
import html
import re


def esc(value):
    return html.escape(str(value or ""), quote=True)


def render(report, tool_name="", credit=""):
    """Standalone, styled HTML report: the thing he shows people."""
    d = report or {}
    tool = {"name": tool_name, "credit": credit}
    query = esc(d.get("value", ""))
    when = d.get("at", "")
    title = esc(tool_name)
    lines = d.get("lines") or []
    items = []
    for line in lines:
        clean = re.sub(r"\s+", " ", line).strip()
        if not clean:
            continue
        m = re.search(r"https?://\S+", clean)
        if m:
            url = m.group(0)
            label = clean.replace(url, "").strip(" -—:•")
            items.append('<li><span class="n">%s</span><a href="%s" target="_blank" rel="noopener">%s</a></li>'
                         % (esc(label or url), esc(url), esc(url)))
        else:
            items.append('<li><span class="n">%s</span></li>' % esc(clean))
    body = "\n".join(items) or '<li><span class="n">No rows in this report.</span></li>'
    html = """<!doctype html>
<html lang="en"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>OSINT BOT report - %(q)s</title>
<style>
 :root { color-scheme: dark; }
 body { margin:0; padding:40px 20px; background:#0b0d12; color:#e8ecf3;
        font:16px/1.55 -apple-system,BlinkMacSystemFont,"Segoe UI",Roboto,Helvetica,Arial,sans-serif; }
 .card { max-width:820px; margin:0 auto; background:#12161f; border:1px solid #232a38;
         border-radius:16px; padding:32px 34px; box-shadow:0 20px 60px rgba(0,0,0,.45); }
 h1 { margin:0 0 4px; font-size:24px; letter-spacing:.2px; }
 .sub { color:#8d99ad; font-size:14px; margin-bottom:24px; }
 .meta { display:flex; flex-wrap:wrap; gap:10px 28px; padding:16px 0 20px; border-top:1px solid #232a38;
         border-bottom:1px solid #232a38; margin-bottom:22px; font-size:14px; }
 .meta b { display:block; color:#8d99ad; font-weight:500; font-size:12px; text-transform:uppercase;
           letter-spacing:.08em; margin-bottom:4px; }
 ul { list-style:none; padding:0; margin:0; }
 li { display:flex; flex-wrap:wrap; gap:8px; padding:9px 0; border-bottom:1px solid #1b212c; font-size:14px; }
 li:last-child { border-bottom:0; }
 .n { color:#cfd8e6; min-width:180px; }
 a { color:#5ea9ff; text-decoration:none; word-break:break-all; }
 a:hover { text-decoration:underline; }
 footer { max-width:820px; margin:18px auto 0; text-align:center; color:#6f7c92; font-size:13px; }
</style></head>
<body>
 <div class="card">
  <h1>OSINT BOT report</h1>
  <div class="sub">%(title)s</div>
  <div class="meta">
   <div><b>Search term</b>%(q)s</div>
   <div><b>Generated</b>%(when)s</div>
   <div><b>Source</b>%(src)s</div>
  </div>
  <ul>
%(body)s
  </ul>
 </div>
 <footer>@DarkOrnix</footer>
</body></html>
""" % {"q": query, "title": title, "when": esc(when), "src": esc(tool.get("credit", "")), "body": body}
    return html
