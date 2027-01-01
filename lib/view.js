import { t, normalizeLang, isRtl } from './i18n.js';

export function esc(value) {
  return String(value ?? '').replace(/[&<>"']/g, (c) => ({
    '&': '&amp;',
    '<': '&lt;',
    '>': '&gt;',
    '"': '&quot;',
    "'": '&#39;',
  })[c]);
}

export function money(amount, lang) {
  const n = Number(amount || 0);
  const formatted = n % 1 === 0 ? String(n) : n.toFixed(2);
  return `${formatted} ${t(lang, 'common.egp')}`;
}

export function fmtDate(value, lang) {
  if (!value) return '';
  const d = new Date(value);
  if (Number.isNaN(d.getTime())) return '';
  const locale = normalizeLang(lang) === 'ar' ? 'ar-EG' : 'en-GB';
  return d.toLocaleDateString(locale, { year: 'numeric', month: 'short', day: 'numeric' });
}

export function fmtDateTime(value, lang) {
  if (!value) return '';
  const d = new Date(value);
  if (Number.isNaN(d.getTime())) return '';
  const locale = normalizeLang(lang) === 'ar' ? 'ar-EG' : 'en-GB';
  return d.toLocaleString(locale, { year: 'numeric', month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' });
}

const SPRITE = `<svg width="0" height="0" style="position:absolute" aria-hidden="true" focusable="false">
  <symbol id="i-send" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"><path d="M22 2 11 13"/><path d="M22 2 15 22l-4-9-9-4z"/></symbol>
  <symbol id="i-check" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M20 6 9 17l-5-5"/></symbol>
  <symbol id="i-globe" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="8.5"/><path d="M3.5 12h17"/><path d="M12 3.5c2.4 2.4 3.6 5.4 3.6 8.5S14.4 18.1 12 20.5C9.6 18.1 8.4 15.1 8.4 12S9.6 5.9 12 3.5z"/></symbol>
  <symbol id="i-ext" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"><path d="M14 4h6v6"/><path d="M20 4 10 14"/><path d="M19 14v5a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1V6a1 1 0 0 1 1-1h5"/></symbol>
  <symbol id="i-shield" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"><path d="M12 3 20 6v5.6c0 4.5-3.4 8-8 9.4-4.6-1.4-8-4.9-8-9.4V6z"/><path d="m9 12 2.2 2.2L15.4 10"/></symbol>
  <symbol id="i-arrow" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M5 12h14"/><path d="m13 6 6 6-6 6"/></symbol>
</svg>`;

function header({ lang, user, active, path }) {
  const other = normalizeLang(lang) === 'ar' ? 'en' : 'ar';
  const sep = path.includes('?') ? '&' : '?';
  const navLink = (href, key) =>
    `<a href="${href}"${active === key ? ' aria-current="page" style="color:var(--text)"' : ''}>${esc(t(lang, `nav.${key}`))}</a>`;

  const right = user
    ? `<a class="user-chip" href="/account">
         <span class="user-chip__name">${esc(user.first_name || user.username || 'TG ' + user.telegram_id)}</span>
       </a>
       <a class="btn btn--ghost btn--sm" href="/signout">${esc(t(lang, 'nav.signout'))}</a>`
    : `<a class="btn btn--primary btn--sm" href="/account"><svg aria-hidden="true"><use href="#i-send"/></svg><span>${esc(t(lang, 'nav.signin'))}</span></a>`;

  return `<header class="site-header">
  <div class="wrap">
    <a class="brand" href="/">
      <span class="brand__mark" aria-hidden="true">D</span>
      DarkOrnix
      <small>hosting</small>
    </a>
    <nav class="nav" aria-label="Sections">
      ${navLink('/plans', 'plans')}
      ${navLink('/account', 'account')}
      ${user && user.is_admin ? navLink('/admin', 'admin') : ''}
      <a href="https://t.me/${esc(process.env.TELEGRAM_BOT_USERNAME || 'D3RkDa7a_Bot')}" rel="noopener">${esc(t(lang, 'nav.bot'))}</a>
    </nav>
    <div class="header-end">
      <a class="lang" href="${esc(path)}${sep}lang=${other}" aria-label="Switch language">
        <svg aria-hidden="true"><use href="#i-globe"/></svg>
        <span>${other === 'ar' ? 'العربية' : 'English'}</span>
      </a>
      ${right}
    </div>
  </div>
</header>`;
}

function footer({ lang }) {
  return `<footer class="site-footer">
  <div class="wrap">
    <div class="foot__bottom">
      <span>DarkOrnix Hosting · ${esc(t(lang, 'nav.plans'))} · <a href="/account">${esc(t(lang, 'nav.account'))}</a></span>
      <span class="mono">@${esc(process.env.TELEGRAM_BOT_USERNAME || 'D3RkDa7a_Bot')}</span>
    </div>
  </div>
</footer>`;
}

export function page({ lang, title, description, user, active, path, content, scripts = '' }) {
  const l = normalizeLang(lang);
  return `<!DOCTYPE html>
<html lang="${l}" dir="${isRtl(l) ? 'rtl' : 'ltr'}">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${esc(title)} — DarkOrnix</title>
<meta name="description" content="${esc(description || '')}">
<meta name="theme-color" content="#06070a">
<meta name="robots" content="noindex">
<link rel="icon" href="/assets/favicon.svg" type="image/svg+xml">
<link rel="stylesheet" href="/assets/style.css">
<link rel="stylesheet" href="/assets/app.css">
</head>
<body>
${SPRITE}
${header({ lang: l, user, active, path: path || '/account' })}
<main>
${content}
</main>
${footer({ lang: l })}
<script src="/assets/app.js" defer></script>
${scripts}
</body>
</html>`;
}

export function statusBadge(status, lang) {
  return `<span class="badge badge--${esc(status)}">${esc(t(lang, `status.${status}`))}</span>`;
}

export function loginBlock({ lang, botUsername }) {
  return `<section class="section section--tight">
  <div class="wrap narrow">
    <div class="panel login-panel">
      <div class="eyebrow">DarkOrnix · ${esc(t(lang, 'nav.account'))}</div>
      <h1 class="app-h1">${esc(t(lang, 'login.title'))}</h1>
      <p class="app-lead">${esc(t(lang, 'login.lead'))}</p>
      <div class="tg-login" data-bot="${esc(botUsername)}">
        <script async src="https://telegram.org/js/telegram-widget.js?22"
          data-telegram-login="${esc(botUsername)}"
          data-size="large"
          data-radius="10"
          data-onauth="onTelegramAuth(user)"
          data-request-access="write"></script>
      </div>
      <p class="hint">${esc(t(lang, 'login.widget_note'))}</p>
      <p class="hint hint--warn" data-login-hint hidden>${esc(t(lang, 'login.widget_unavailable'))}</p>
      <p class="hint hint--err" data-login-error hidden></p>
    </div>
  </div>
</section>`;
}
