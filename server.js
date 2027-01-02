import express from 'express';
import crypto from 'node:crypto';
import { spawn, execFileSync } from 'node:child_process';
import path from 'node:path';
import fsp from 'node:fs/promises';
import { fileURLToPath } from 'node:url';

import * as db from './lib/db.js';
import * as tg from './lib/telegram.js';
import * as lic from './lib/licenses.js';
import {
  verifyTelegramLogin,
  newSessionId,
  signSessionId,
  currentSessionId,
  sessionCookie,
  clearSessionCookie,
  botUsername,
  adminTelegramIds,
  botApiKeyOk,
  newApiKeyToken,
  hashApiKey,
  apiKeyFromRequest,
  API_SCOPES,
} from './lib/auth.js';
import { applySiteSettings, escapeHtml } from './lib/site.js';
import { t, normalizeLang } from './lib/i18n.js';
import { page, esc, money, fmtDate, fmtDateTime, statusBadge, loginBlock } from './lib/view.js';
import { publicMethods, methodById, methodName, METHODS } from './lib/payments.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const app = express();
app.set('trust proxy', 1);
app.disable('x-powered-by');

app.use(express.json({ limit: '8mb' }));
app.use(express.urlencoded({ extended: false, limit: '1mb' }));
const CSP = [
  "default-src 'self'",
  "script-src 'self' https://telegram.org",
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data: https:",
  "font-src 'self' data:",
  "frame-src https://telegram.org https://oauth.telegram.org",
  "connect-src 'self'",
  "form-action 'self'",
  "base-uri 'none'",
  "object-src 'none'",
  "frame-ancestors 'none'",
].join('; ');

app.use((req, res, next) => {
  res.setHeader('Content-Security-Policy', CSP);
  res.setHeader('Strict-Transport-Security', 'max-age=31536000; includeSubDomains');
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('X-Frame-Options', 'DENY');
  res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
  res.setHeader('Permissions-Policy', 'camera=(), microphone=(), geolocation=()');
  res.setHeader('Cross-Origin-Opener-Policy', 'same-origin');
  next();
});

app.use((req, res, next) => {
  const started = Date.now();
  res.on('finish', () => {
    const ms = Date.now() - started;
    if (req.path === '/api/health' || ms > 2000) {
      console.log(`[req] ${req.method} ${req.path} ${res.statusCode} ${ms}ms ${req.get('user-agent') || '-'}`);
    }
  });
  next();
});

app.use(express.static(path.join(__dirname, 'public'), { extensions: ['html'], index: false }));

/* ---------------- helpers ---------------- */

function langOf(req) {
  const q = req.query.lang;
  if (q) return normalizeLang(q);
  const c = (req.headers.cookie || '').match(/dorx_lang=(en|ar)/);
  if (c) return c[1];
  return 'en';
}

function setLangCookie(res, lang) {
  res.append('Set-Cookie', `dorx_lang=${lang}; Path=/; Max-Age=31536000; SameSite=Lax`);
}

async function attachUser(req, res, next) {
  try {
    const sessionId = currentSessionId(req);
    req.sessionId = sessionId;
    req.user = null;
    if (sessionId) {
      const session = await db.getSessionRow(sessionId);
      const user = session ? await db.getUserByTelegramId(session.telegram_id) : null;
      if (user) {
        const admins = adminTelegramIds();
        if (!user.is_admin && admins.includes(String(user.telegram_id))) user.is_admin = true;
        req.user = user;
      }
    }
    req.lang = langOf(req);
    if (req.query.lang) setLangCookie(res, req.lang);
    next();
  } catch (err) {
    next(err);
  }
}
app.use(attachUser);

const isAdmin = (user) => Boolean(user && (user.is_admin || adminTelegramIds().includes(String(user.telegram_id))));

function sameOrigin(req, res, next) {
  if (req.method === 'GET' || req.method === 'HEAD') return next();
  const origin = req.headers.origin;
  if (!origin) return next(); // curl / server-to-server (still requires a session or API key)
  try {
    const host = new URL(origin).host;
    if (host === req.headers.host) return next();
  } catch {
    /* ignore */
  }
  return res.status(403).json({ error: 'bad origin' });
}
app.use('/api', sameOrigin);

const attempts = new Map();
function clientKey(req) {
  return `ip:${req.ip || 'unknown'}`;
}
function rateLimit(key, limit = 20, windowMs = 10 * 60_000) {
  const now = Date.now();
  const rec = attempts.get(key) || { n: 0, reset: now + windowMs };
  if (now > rec.reset) {
    rec.n = 0;
    rec.reset = now + windowMs;
  }
  rec.n += 1;
  attempts.set(key, rec);
  return rec.n <= limit;
}

const premiumInfo = (user) => {
  if (!user || !user.premium_until) return { premium: false, premium_until: null, days_left: 0 };
  const until = new Date(user.premium_until);
  const ms = until.getTime() - Date.now();
  if (ms <= 0) return { premium: false, premium_until: until.toISOString(), days_left: 0 };
  return { premium: true, premium_until: until.toISOString(), days_left: Math.ceil(ms / 86_400_000) };
};

async function approveOrder(order, actorTelegramId, note) {
  if (order.status === 'approved') return order;
  const updated = await db.decideOrder(order.id, 'approve', actorTelegramId, note || null);
  await db.setPremium(order.telegram_id, order.days, 'extend');
  await db.addEvent(order.id, 'admin', 'approved', `${order.days} days added by ${actorTelegramId}`);
  return updated;
}

/* ---------------- marketing pages ---------------- */

async function sendMarketing(res, file, lang) {
  const [plans, settings] = await Promise.all([db.listPlans(true), db.getSettings()]);
  const html = await fsp.readFile(path.join(__dirname, file), 'utf8');
  res.type('html').send(
    applySiteSettings(html, {
      lang,
      plans,
      settings,
      botUrl: settings.bot_url || `https://t.me/${botUsername()}`,
    })
  );
}

app.get('/', async (req, res, next) => {
  try {
    await sendMarketing(res, 'public/index.html', 'en');
  } catch (err) {
    next(err);
  }
});
app.get('/ar', (req, res) => res.redirect(301, '/ar/'));
app.get('/ar/', async (req, res, next) => {
  try {
    await sendMarketing(res, 'public/ar/index.html', 'ar');
  } catch (err) {
    next(err);
  }
});

app.get('/signout', async (req, res) => {
  try {
    if (req.sessionId) await db.revokeSession(req.sessionId);
  } catch {
    /* signing out never fails */
  }
  res.setHeader('Set-Cookie', clearSessionCookie());
  res.redirect('/');
});

/* ---------------- plans page ---------------- */

app.get('/plans', async (req, res, next) => {
  try {
    const lang = req.lang;
    const [plans, settings] = await Promise.all([db.listPlans(true), db.getSettings()]);
    const methods = publicMethods(settings);
    const cards = plans
      .map(
        (p) => `<article class="tier tier--premium">
        <div class="tier__name"><i aria-hidden="true"></i>${esc(lang === 'ar' ? p.name_ar : p.name_en)}</div>
        <p class="tier__lead">${esc(lang === 'ar' ? p.note_ar || '' : p.note_en || '')}</p>
        <div class="price"><b>${esc(money(p.price_egp, lang))}</b><span>${esc(t(lang, 'plans.days_n', { n: p.days }))}</span></div>
        <ul>
          <li><svg aria-hidden="true"><use href="#i-check"/></svg><span>${esc(t(lang, 'plans.feat_files', { n: p.files_limit }))}</span></li>
          <li><svg aria-hidden="true"><use href="#i-check"/></svg><span>${esc(t(lang, 'plans.feat_size', { n: p.file_mb + ' MB' }))}</span></li>
          <li><svg aria-hidden="true"><use href="#i-check"/></svg><span>${esc(t(lang, 'plans.feat_restart'))}</span></li>
        </ul>
        ${
          req.user
            ? `<button class="btn btn--primary" data-buy="${esc(p.id)}">${esc(t(lang, 'plans.buy'))}</button>`
            : `<a class="btn btn--primary" href="/account?next=/plans">${esc(t(lang, 'nav.signin'))}</a>`
        }
      </article>`
      )
      .join('');

    const methodOptions = methods
      .map(
        (m) => `<option value="${esc(m.id)}"${m.configured ? '' : ' data-unconfigured="1"'}>${esc(
          lang === 'ar' ? m.name_ar : m.name_en
        )}${m.configured ? '' : ' —'}</option>`
      )
      .join('');

    const content = `<section class="section section--tight">
  <div class="wrap">
    <div class="eyebrow">DarkOrnix · ${esc(t(lang, 'nav.plans'))}</div>
    <h1 class="app-h1">${esc(t(lang, 'plans.title'))}</h1>
    <p class="app-lead">${esc(t(lang, 'plans.lead'))}</p>
    ${req.user ? '' : `<p class="hint hint--warn">${esc(t(lang, 'plans.signin_first'))}</p>`}
    <div class="tiers tiers--plans">${cards}</div>

    <div class="panel panel--steps">
      <h2 class="app-h2">${esc(t(lang, 'plans.how'))}</h2>
      <ol class="steps-list">
        <li><span>01</span><p>${esc(t(lang, 'plans.how_1'))}</p></li>
        <li><span>02</span><p>${esc(t(lang, 'plans.how_2'))}</p></li>
        <li><span>03</span><p>${esc(t(lang, 'plans.how_3'))}</p></li>
      </ol>
    </div>
  </div>
</section>
<div class="modal" data-modal hidden>
  <div class="modal__box">
    <h2 class="app-h2">${esc(t(lang, 'plans.buy'))}</h2>
    <form data-buy-form class="form">
      <input type="hidden" name="plan_id" value="">
      <div class="field">
        <label>${esc(t(lang, 'order.method'))}</label>
        <select name="method" required>${methodOptions}</select>
      </div>
      <p class="hint" data-method-hint></p>
      <div class="form__actions">
        <button class="btn btn--primary" type="submit">${esc(t(lang, 'plans.buy'))}</button>
        <button class="btn btn--ghost" type="button" data-modal-close>${esc(t(lang, 'common.cancel'))}</button>
      </div>
      <p class="hint hint--err" data-buy-error hidden></p>
    </form>
  </div>
</div>`;

    res.send(
      page({
        lang,
        title: t(lang, 'plans.title'),
        description: t(lang, 'plans.lead'),
        user: req.user,
        active: 'plans',
        path: '/plans',
        content,
      })
    );
  } catch (err) {
    next(err);
  }
});

/* ---------------- account page ---------------- */

app.get('/account', async (req, res, next) => {
  try {
    const lang = req.lang;
    if (!req.user) {
      return res.send(
        page({
          lang,
          title: t(lang, 'login.title'),
          description: t(lang, 'login.lead'),
          user: null,
          active: 'account',
          path: '/account',
          content: loginBlock({ lang, botUsername: botUsername() }),
        })
      );
    }
    const [orders, plans] = await Promise.all([
      db.listOrders({ telegramId: req.user.telegram_id, limit: 50 }),
      db.listPlans(true),
    ]);
    const prem = premiumInfo(req.user);

    const rows = orders
      .map(
        (o) => `<tr>
        <td><a class="mono" href="/orders/${esc(o.id)}">${esc(o.id)}</a></td>
        <td>${esc(o.plan_name)}</td>
        <td class="mono">${esc(money(o.amount_egp, lang))}</td>
        <td>${statusBadge(o.status, lang)}</td>
        <td class="muted">${esc(fmtDate(o.created_at, lang))}</td>
        <td><a class="link-arrow" href="/orders/${esc(o.id)}">${esc(t(lang, 'order.title', { id: '' }).trim())}<svg aria-hidden="true"><use href="#i-arrow"/></svg></a></td>
      </tr>`
      )
      .join('');

    const content = `<section class="section section--tight">
  <div class="wrap">
    <div class="eyebrow">DarkOrnix · ${esc(t(lang, 'nav.account'))}</div>
    <h1 class="app-h1">${esc(t(lang, 'account.title'))}</h1>
    <p class="app-lead">${esc(t(lang, 'account.lead'))}</p>

    <div class="grid-2">
      <div class="panel">
        <div class="panel__head">
          <h2 class="app-h2">${esc(t(lang, 'account.premium'))}</h2>
          <span class="badge badge--${prem.premium ? 'approved' : 'awaiting_payment'}">${
            prem.premium ? esc(t(lang, 'account.premium_left', { n: prem.days_left })) : esc(t(lang, 'account.premium_inactive'))
          }</span>
        </div>
        <p class="big-line">${
          prem.premium
            ? esc(t(lang, 'account.premium_active', { date: fmtDate(prem.premium_until, lang) }))
            : esc(t(lang, 'account.free_tier'))
        }</p>
        <p class="hint">${esc(prem.premium ? '' : t(lang, 'account.premium_hint'))}</p>
        <a class="btn btn--primary btn--sm" href="/plans">${esc(t(lang, 'account.browse_plans'))}</a>
      </div>

      <div class="panel">
        <div class="panel__head"><h2 class="app-h2">${esc(t(lang, 'common.telegram'))}</h2></div>
        <dl class="kv">
          <dt>${esc(t(lang, 'login.as'))}</dt>
          <dd>${esc([req.user.first_name, req.user.last_name].filter(Boolean).join(' ') || '—')}${
            req.user.username ? ` <span class="muted">@${esc(req.user.username)}</span>` : ''
          }</dd>
          <dt>${esc(t(lang, 'common.telegram'))} ID</dt>
          <dd class="mono">${esc(req.user.telegram_id)}</dd>
          <dt>${esc(t(lang, 'account.premium'))}</dt>
          <dd>${prem.premium ? esc(fmtDate(prem.premium_until, lang)) : esc(t(lang, 'common.none'))}</dd>
        </dl>
        <p class="hint">${esc(t(lang, 'admin.api_hint'))}</p>
      </div>
    </div>

    <h2 class="app-h2">${esc(t(lang, 'account.orders'))}</h2>
    ${
      orders.length
        ? `<div class="panel panel--flush"><table class="tbl">
      <thead><tr>
        <th>#</th><th>${esc(t(lang, 'order.plan'))}</th><th>${esc(t(lang, 'order.amount'))}</th>
        <th>${esc(t(lang, 'order.status'))}</th><th>${esc(t(lang, 'order.created', { date: '' }).trim())}</th><th></th>
      </tr></thead>
      <tbody>${rows}</tbody>
    </table></div>`
        : `<div class="panel empty"><p>${esc(t(lang, 'account.no_orders'))}</p><a class="btn btn--primary btn--sm" href="/plans">${esc(t(lang, 'account.browse_plans'))}</a></div>`
    }
  </div>
</section>`;

    res.send(
      page({
        lang,
        title: t(lang, 'account.title'),
        description: t(lang, 'account.lead'),
        user: req.user,
        active: 'account',
        path: '/account',
        content,
      })
    );
  } catch (err) {
    next(err);
  }
});

/* ---------------- order page ---------------- */

app.get('/orders/:id', async (req, res, next) => {
  try {
    const lang = req.lang;
    if (!req.user) return res.redirect('/account');
    const order = await db.getOrder(req.params.id);
    if (!order || (order.telegram_id !== req.user.telegram_id && !isAdmin(req.user))) {
      return res.status(404).send(
        page({
          lang,
          title: '404',
          user: req.user,
          active: 'account',
          path: '/account',
          content: `<section class="section section--tight"><div class="wrap narrow"><div class="panel"><h1 class="app-h1">404</h1><p class="app-lead">${esc(t(lang, 'order.not_found'))}</p><a class="btn btn--ghost" href="/account">${esc(t(lang, 'nav.account'))}</a></div></div></section>`,
        })
      );
    }
    const [settings, proof, events] = await Promise.all([
      db.getSettings(),
      db.getProof(order.id),
      db.listEvents(order.id),
    ]);
    const chosen = methodById(order.method);
    const offered = publicMethods(settings).map((m) => ({
      ...m,
      instructions: methodById(m.id).instructions(order, settings),
    }));
    const configured = chosen ? chosen.isConfigured(settings) : false;
    const canUpload = order.status !== 'approved';

    const tgText = t(lang, 'order.tg_text', {
      id: order.id,
      plan: order.plan_name,
      amount: Number(order.amount_egp),
      currency: t(lang, 'common.egp'),
      method: methodName(order.method, lang),
    });
    const tgHref = `https://t.me/${botUsername()}?text=${encodeURIComponent(tgText)}`;

    const instr = offered
      .map((m) => {
        const rows = m.instructions
          .map(
            (i) => `<div class="pay-row"><span>${esc(lang === 'ar' ? i.label_ar : i.label_en)}</span>
          <b class="${i.mono ? 'mono' : ''}" ${i.mono ? 'data-copyable' : ''}>${esc(i.value)}</b></div>`
          )
          .join('');
        const isChosen = m.id === order.method;
        return `<div class="pay-method${isChosen ? ' pay-method--chosen' : ''}">
          <div class="pay-method__head"><b>${esc(lang === 'ar' ? m.name_ar : m.name_en)}</b>${
            isChosen ? `<span class="badge badge--approved">${esc(t(lang, 'order.chosen'))}</span>` : ''
          }</div>
          ${rows}
        </div>`;
      })
      .join('');

    const timeline = events
      .map(
        (e) => `<li><span class="mono">${esc(fmtDateTime(e.created_at, lang))}</span> <b>${esc(e.kind)}</b>${
          e.detail ? ` <span class="muted">${esc(e.detail)}</span>` : ''
        }</li>`
      )
      .join('');

    const content = `<section class="section section--tight">
  <div class="wrap">
    <a class="back-link" href="/account"><svg aria-hidden="true"><use href="#i-arrow"/></svg>${esc(t(lang, 'nav.account'))}</a>
    <div class="eyebrow">${esc(t(lang, 'order.title', { id: order.id }))}</div>
    <h1 class="app-h1">${esc(order.plan_name)}</h1>
    <p class="app-lead">${esc(t(lang, 'order.created', { date: fmtDateTime(order.created_at, lang) }))}</p>

    <div class="grid-2 grid-2--order">
      <div class="panel">
        <div class="panel__head">
          <h2 class="app-h2">${esc(t(lang, 'order.pay_title'))}</h2>
          ${statusBadge(order.status, lang)}
        </div>
        <p class="big-line">${esc(t(lang, 'order.pay_lead', { amount: Number(order.amount_egp), currency: t(lang, 'common.egp') }))}</p>
        ${
          configured
            ? `<div class="pay-box">${instr}</div>
               <p class="hint">${esc(lang === 'ar' ? settings.payment_note_ar || '' : settings.payment_note_en || '')}</p>`
            : `<p class="hint hint--warn">${esc(t(lang, 'order.pay_missing'))}</p>
               <a class="btn btn--ghost btn--sm" href="${esc(settings.support_url || 'https://t.me/DarkOrnix')}" rel="noopener">${esc(t(lang, 'order.support'))}</a>`
        }

        <h2 class="app-h2">${esc(t(lang, 'order.proof_title'))}</h2>
        <p class="hint">${esc(t(lang, 'order.proof_lead'))}</p>
        ${
          proof
            ? `<p class="hint">${esc(t(lang, 'order.proof_current'))} <a href="/api/orders/${esc(order.id)}/proof" target="_blank" rel="noopener">${esc(t(lang, 'order.proof_view'))}</a></p>`
            : ''
        }
        ${
          canUpload
            ? `<form class="form" data-proof-form data-order="${esc(order.id)}">
                 <div class="field">
                   <input type="file" name="proof" accept="image/png,image/jpeg,image/webp,application/pdf" required>
                 </div>
                 <div class="form__actions">
                   <button class="btn btn--primary" type="submit">${esc(t(lang, 'order.proof_send'))}</button>
                 </div>
                 <p class="hint hint--err" data-proof-error hidden></p>
                 <p class="hint hint--ok" data-proof-ok hidden></p>
               </form>`
            : `<p class="hint hint--ok">${esc(t(lang, 'order.approved'))}</p>`
        }
        <div class="tg-send">
          <a class="btn btn--ghost btn--sm" href="${esc(tgHref)}" target="_blank" rel="noopener"><svg aria-hidden="true"><use href="#i-send"/></svg>${esc(t(lang, 'order.tg_btn'))}</a>
          <p class="hint">${esc(t(lang, 'order.tg_hint'))}</p>
        </div>
      </div>

      <div>
        <div class="panel">
          <div class="panel__head"><h2 class="app-h2">${esc(t(lang, 'order.title', { id: '' }).trim())}</h2></div>
          <dl class="kv">
            <dt>#</dt><dd class="mono">${esc(order.id)}</dd>
            <dt>${esc(t(lang, 'order.plan'))}</dt><dd>${esc(order.plan_name)}</dd>
            <dt>${esc(t(lang, 'order.amount'))}</dt><dd class="mono">${esc(money(order.amount_egp, lang))}</dd>
            <dt>${esc(t(lang, 'order.method'))}</dt><dd>${esc(methodName(order.method, lang))}</dd>
            <dt>${esc(t(lang, 'order.status'))}</dt><dd>${statusBadge(order.status, lang)}</dd>
            ${order.admin_note ? `<dt>${esc(t(lang, 'admin.note'))}</dt><dd>${esc(order.admin_note)}</dd>` : ''}
          </dl>
        </div>
        ${
          events.length
            ? `<div class="panel"><h2 class="app-h2">${esc(t(lang, 'order.timeline'))}</h2><ul class="timeline">${timeline}</ul></div>`
            : ''
        }
      </div>
    </div>
  </div>
</section>`;

    res.send(
      page({
        lang,
        title: t(lang, 'order.title', { id: order.id }),
        description: order.plan_name,
        user: req.user,
        active: 'account',
        path: `/orders/${order.id}`,
        content,
      })
    );
  } catch (err) {
    next(err);
  }
});

/* ---------------- admin page ---------------- */

app.get('/admin', async (req, res, next) => {
  try {
    const lang = req.lang;
    if (!req.user) return res.redirect('/account?next=/admin');
    if (!isAdmin(req.user)) {
      return res.status(403).send(
        page({
          lang,
          title: 'Admin',
          user: req.user,
          active: 'admin',
          path: '/admin',
          content: `<section class="section section--tight"><div class="wrap narrow"><div class="panel"><h1 class="app-h1">403</h1><p class="app-lead">${esc(t(lang, 'admin.not_admin'))}</p></div></div></section>`,
        })
      );
    }

    const tab = ['orders', 'users', 'plans', 'settings', 'licenses'].includes(String(req.query.tab)) ? String(req.query.tab) : 'orders';
    const filter = String(req.query.status || 'open');
    const counts = await db.orderCounts();

    const statusFilter =
      filter === 'open' ? ['awaiting_payment', 'proof_submitted'] : filter === 'all' ? null : [filter];

    const [orders, users, plans, settings, keys, apiLog, licenses] = await Promise.all([
      tab === 'orders'
        ? db.listOrders({
            status: statusFilter && statusFilter.length === 1 ? statusFilter[0] : 'all',
            limit: 100,
          })
        : Promise.resolve([]),
      tab === 'users' ? (req.query.q ? db.searchUsers(req.query.q) : db.recentUsers(40)) : Promise.resolve([]),
      tab === 'plans' ? db.listPlans(false) : Promise.resolve([]),
      tab === 'settings' ? db.getSettings() : Promise.resolve({}),
      tab === 'settings' ? db.listApiKeys() : Promise.resolve([]),
      tab === 'settings' ? db.recentApiRequests(30) : Promise.resolve([]),
      tab === 'licenses' ? lic.list(200) : Promise.resolve([]),
    ]);

    const filteredOrders = statusFilter ? orders.filter((o) => statusFilter.includes(o.status)) : orders;

    const settingsForSetup = tab === 'settings' ? settings : await db.getSettings();
    const paymentsReady = Boolean((settingsForSetup.vodafone_number || '').trim() || (settingsForSetup.instapay_handle || '').trim());
    const plansForSetup = tab === 'plans' ? plans : await db.listPlans(false);
    const pricesReady = plansForSetup.every((p) => Number(p.price_egp) > 0);
    const needsSetup = !paymentsReady || !pricesReady;

    const orderRows = filteredOrders
      .map((o) => {
        const proofCell = o.has_proof
          ? `<a class="link-arrow" href="/api/orders/${esc(o.id)}/proof" target="_blank" rel="noopener">${esc(t(lang, 'admin.proof'))}</a>`
          : `<span class="muted small">${esc(t(lang, 'admin.no_proof'))}</span>`;
        return `<tr data-order-row="${esc(o.id)}">
        <td><a class="mono" href="/orders/${esc(o.id)}">${esc(o.id)}</a><div class="muted small">${esc(fmtDateTime(o.created_at, lang))}</div></td>
        <td><div>${esc([o.plan_name].join(''))}</div><div class="muted small">${esc(o.days)} ${esc(t(lang, 'common.days'))} · ${esc(money(o.amount_egp, lang))}</div></td>
        <td><div class="mono small">${esc(o.telegram_id)}</div></td>
        <td>${statusBadge(o.status, lang)}</td>
        <td>${o.status === 'approved' ? '' : proofCell}</td>
        <td class="row-actions">
          ${
            o.status === 'approved'
              ? ''
              : `<button class="btn btn--primary btn--sm" data-decide="approve" data-order="${esc(o.id)}">${esc(t(lang, 'admin.approve'))}</button>
                 <button class="btn btn--ghost btn--sm" data-decide="reject" data-order="${esc(o.id)}">${esc(t(lang, 'admin.reject'))}</button>`
          }
        </td>
      </tr>`;
      })
      .join('');

    const userRows = users
      .map((u) => {
        const prem = premiumInfo(u);
        return `<tr>
        <td><div class="mono small">${esc(u.telegram_id)}</div><div class="muted small">${u.username ? '@' + esc(u.username) : ''}</div></td>
        <td>${esc([u.first_name, u.last_name].filter(Boolean).join(' ') || '—')}</td>
        <td>${prem.premium ? `<span class="badge badge--approved">${esc(fmtDate(prem.premium_until, lang))}</span><div class="muted small">${esc(t(lang, 'account.premium_left', { n: prem.days_left }))}</div>` : `<span class="muted">${esc(t(lang, 'account.premium_inactive'))}</span>`}</td>
        <td class="row-actions">
          <form class="inline-form" data-grant-form data-tg="${esc(u.telegram_id)}">
            <input class="input input--xs" type="number" name="days" value="30" min="1" max="3650" aria-label="${esc(t(lang, 'admin.grant_days'))}">
            <button class="btn btn--primary btn--sm" type="submit" data-mode="extend">${esc(t(lang, 'admin.grant'))}</button>
            <button class="btn btn--ghost btn--sm" type="button" data-mode="set">${esc(t(lang, 'admin.grant_set'))}</button>
          </form>
        </td>
      </tr>`;
      })
      .join('');

    const planCards = plans
      .map(
        (p) => `<form class="panel plan-edit" data-plan-form data-plan="${esc(p.id)}">
        <div class="panel__head"><h3 class="app-h3">${esc(p.id)}</h3>
          <label class="switch"><input type="checkbox" name="active" ${p.active ? 'checked' : ''}><span>${esc(t(lang, 'admin.plan_active'))}</span></label>
        </div>
        <div class="field-row">
          <div class="field"><label>Name (EN)</label><input name="name_en" value="${esc(p.name_en)}"></div>
          <div class="field"><label>الاسم (AR)</label><input name="name_ar" value="${esc(p.name_ar)}" dir="rtl"></div>
        </div>
        <div class="field-row">
          <div class="field"><label>${esc(t(lang, 'admin.plan_days'))}</label><input name="days" type="number" min="1" value="${esc(p.days)}"></div>
          <div class="field"><label>${esc(t(lang, 'admin.plan_price'))}</label><input name="price_egp" type="number" min="0" step="0.01" value="${esc(p.price_egp)}"></div>
        </div>
        <div class="field-row">
          <div class="field"><label>${esc(t(lang, 'admin.plan_files'))}</label><input name="files_limit" type="number" min="1" value="${esc(p.files_limit)}"></div>
          <div class="field"><label>${esc(t(lang, 'admin.plan_mb'))}</label><input name="file_mb" type="number" min="1" value="${esc(p.file_mb)}"></div>
        </div>
        <label class="switch"><input type="checkbox" name="autorestart" ${p.autorestart ? 'checked' : ''}><span>${esc(t(lang, 'admin.plan_autorestart'))}</span></label>
        <div class="form__actions"><button class="btn btn--primary btn--sm" type="submit">${esc(t(lang, 'common.save'))}</button><span class="hint hint--ok" data-plan-ok hidden>${esc(t(lang, 'common.saved'))}</span></div>
      </form>`
      )
      .join('');

    const settingsForm = `<form class="panel" data-settings-form>
      <div class="field-row">
        <div class="field"><label>${esc(t(lang, 'admin.vodafone_number'))}</label><input name="vodafone_number" value="${esc(settings.vodafone_number || '')}" placeholder="010xxxxxxxx" class="mono"></div>
        <div class="field"><label>${esc(t(lang, 'admin.vodafone_name'))}</label><input name="vodafone_name" value="${esc(settings.vodafone_name || '')}"></div>
      </div>
      <div class="field-row">
        <div class="field"><label>${esc(t(lang, 'admin.instapay_handle'))}</label><input name="instapay_handle" value="${esc(settings.instapay_handle || '')}" placeholder="name@instapay" class="mono"></div>
        <div class="field"><label>${esc(t(lang, 'admin.instapay_name'))}</label><input name="instapay_name" value="${esc(settings.instapay_name || '')}"></div>
      </div>
      <div class="field-row">
        <div class="field"><label>${esc(t(lang, 'admin.support_url'))}</label><input name="support_url" value="${esc(settings.support_url || '')}" class="mono"></div>
        <div class="field"><label>${esc(t(lang, 'nav.bot'))}</label><input name="bot_url" value="${esc(settings.bot_url || '')}" class="mono"></div>
      </div>
      <div class="field"><label>${esc(t(lang, 'admin.payment_note_en'))}</label><textarea name="payment_note_en" rows="2">${esc(settings.payment_note_en || '')}</textarea></div>
      <div class="field"><label>${esc(t(lang, 'admin.payment_note_ar'))}</label><textarea name="payment_note_ar" rows="2" dir="rtl">${esc(settings.payment_note_ar || '')}</textarea></div>

      <h3 class="app-h3 form__section">${esc(t(lang, 'admin.settings_free'))}</h3>
      <div class="field-row">
        <div class="field"><label>${esc(t(lang, 'admin.free_files'))}</label><input name="free_files" type="number" min="1" value="${esc(settings.free_files || '3')}"></div>
        <div class="field"><label>${esc(t(lang, 'admin.free_file_mb'))}</label><input name="free_file_mb" type="number" min="1" value="${esc(settings.free_file_mb || '50')}"></div>
      </div>
      <div class="field"><label>${esc(t(lang, 'admin.free_referrals'))}</label><input name="free_referrals" type="number" min="0" value="${esc(settings.free_referrals || '3')}"></div>

      <h3 class="app-h3 form__section">${esc(t(lang, 'admin.settings_texts'))}</h3>
      <p class="hint">${esc(t(lang, 'admin.texts_hint'))}</p>
      <div class="field"><label>${esc(t(lang, 'admin.hero_title_en'))}</label><textarea name="hero_title_en" rows="3" placeholder="Send a file.&#10;It runs.&#10;You sleep.">${esc(settings.hero_title_en || '')}</textarea></div>
      <div class="field"><label>${esc(t(lang, 'admin.hero_title_ar'))}</label><textarea name="hero_title_ar" rows="3" dir="rtl">${esc(settings.hero_title_ar || '')}</textarea></div>
      <div class="field"><label>${esc(t(lang, 'admin.hero_sub_en'))}</label><textarea name="hero_sub_en" rows="2">${esc(settings.hero_sub_en || '')}</textarea></div>
      <div class="field"><label>${esc(t(lang, 'admin.hero_sub_ar'))}</label><textarea name="hero_sub_ar" rows="2" dir="rtl">${esc(settings.hero_sub_ar || '')}</textarea></div>

      <div class="form__actions"><button class="btn btn--primary btn--sm" type="submit">${esc(t(lang, 'common.save'))}</button><span class="hint hint--ok" data-settings-ok hidden>${esc(t(lang, 'common.saved'))}</span></div>
    </form>

    <div class="panel">
      <div class="panel__head"><h2 class="app-h2">${esc(t(lang, 'admin.keys'))}</h2><a class="link-arrow" href="/api-docs">API docs<svg aria-hidden="true"><use href="#i-arrow"/></svg></a></div>
      <p class="hint">${esc(t(lang, 'admin.keys_lead'))}</p>
      <form class="inline-form" data-key-form>
        <input class="input" name="name" placeholder="${esc(t(lang, 'admin.key_name'))}" maxlength="60" required>
        <select name="scope" class="input">
          ${API_SCOPES.map((sc) => `<option value="${esc(sc)}">${esc(t(lang, `scope.${sc}`))}</option>`).join('')}
        </select>
        <button class="btn btn--primary btn--sm" type="submit">${esc(t(lang, 'admin.key_create'))}</button>
      </form>
      <div class="key-once" data-key-once hidden>
        <p class="hint hint--ok">${esc(t(lang, 'admin.key_once'))}</p>
        <code class="mono key-token" data-key-token></code>
      </div>
      ${
        keys.length
          ? `<table class="tbl tbl--admin"><thead><tr>
              <th>${esc(t(lang, 'admin.key_name'))}</th><th>${esc(t(lang, 'admin.key_scope'))}</th>
              <th>${esc(t(lang, 'admin.key_created'))}</th><th>${esc(t(lang, 'admin.key_last_used'))}</th><th></th>
            </tr></thead><tbody>
            ${keys
              .map(
                (k) => `<tr>
                  <td><div>${esc(k.name)}</div><div class="muted small mono">${esc(k.prefix)}…</div></td>
                  <td>${esc(t(lang, `scope.${k.scope}`))}</td>
                  <td class="muted small">${esc(fmtDate(k.created_at, lang))}</td>
                  <td class="muted small">${k.last_used_at ? esc(fmtDateTime(k.last_used_at, lang)) : esc(t(lang, 'admin.key_never'))}</td>
                  <td>${k.revoked_at ? `<span class="badge badge--rejected">${esc(t(lang, 'admin.key_revoked'))}</span>` : `<button class="btn btn--ghost btn--sm" data-revoke-key="${esc(k.id)}">${esc(t(lang, 'admin.key_revoke'))}</button>`}</td>
                </tr>`
              )
              .join('')}
            </tbody></table>`
          : `<p class="hint">${esc(t(lang, 'admin.no_keys'))}</p>`
      }
    </div>

    <div class="panel panel--flush">
      <div class="panel__head" style="padding:18px 18px 0"><h2 class="app-h2">${esc(t(lang, 'admin.api_log'))}</h2></div>
      ${
        apiLog.length
          ? `<table class="tbl tbl--admin"><thead><tr><th>${esc(t(lang, 'admin.key_name'))}</th><th>Endpoint</th><th>Status</th><th>ms</th><th></th></tr></thead><tbody>
            ${apiLog
              .map(
                (r) => `<tr>
                  <td>${esc(r.key_name || '—')}</td>
                  <td class="mono small">${esc(r.method)} ${esc(r.endpoint)}</td>
                  <td><span class="badge badge--${r.status < 400 ? 'approved' : 'rejected'}">${esc(r.status)}</span></td>
                  <td class="mono small">${esc(r.ms)}</td>
                  <td class="muted small">${esc(fmtDateTime(r.created_at, lang))}</td>
                </tr>`
              )
              .join('')}
            </tbody></table>`
          : `<div class="empty"><p>${esc(t(lang, 'admin.no_api_calls'))}</p></div>`
      }
    </div>`;

    const tabs = ['orders', 'users', 'plans', 'licenses', 'settings']
      .map(
        (k) =>
          `<a class="tab${tab === k ? ' tab--on' : ''}" href="/admin?tab=${k}">${esc(t(lang, `admin.${k}`))}${
            k === 'orders' && counts.proof_submitted ? ` <span class="dot">${counts.proof_submitted}</span>` : ''
          }</a>`
      )
      .join('');

    const filters = [
      ['open', t(lang, 'admin.open_orders')],
      ['proof_submitted', t(lang, 'status.proof_submitted')],
      ['awaiting_payment', t(lang, 'status.awaiting_payment')],
      ['approved', t(lang, 'status.approved')],
      ['rejected', t(lang, 'status.rejected')],
      ['all', t(lang, 'admin.filter_all')],
    ]
      .map(
        ([k, label]) =>
          `<a class="chip${filter === k ? ' chip--on' : ''}" href="/admin?tab=orders&status=${k}">${esc(label)}</a>`
      )
      .join('');

    const content = `<section class="section section--tight">
  <div class="wrap">
    <div class="eyebrow">DarkOrnix · ${esc(t(lang, 'admin.title'))}</div>
    <h1 class="app-h1">${esc(t(lang, 'admin.title'))}</h1>
    <p class="app-lead">${esc(t(lang, 'admin.lead'))}</p>

    <div class="stats">
      <div class="stat"><span>${esc(t(lang, 'admin.open_orders'))}</span><b>${counts.proof_submitted + counts.awaiting_payment}</b></div>
      <div class="stat"><span>${esc(t(lang, 'status.approved'))}</span><b>${counts.approved}</b></div>
      <div class="stat"><span>${esc(t(lang, 'status.rejected'))}</span><b>${counts.rejected}</b></div>
      <div class="stat"><span>${esc(t(lang, 'admin.total'))}</span><b>${counts.proof_submitted + counts.awaiting_payment + counts.approved + counts.rejected + counts.cancelled}</b></div>
    </div>

    ${
      tab === 'orders' && (needsSetup || counts.proof_submitted + counts.awaiting_payment + counts.approved + counts.rejected === 0)
        ? `<div class="panel setup-panel">
      <div class="panel__head"><h2 class="app-h2">${esc(t(lang, 'admin.setup_title'))}</h2></div>
      <p class="hint">${esc(t(lang, 'admin.setup_lead'))}</p>
      <ol class="setup-list">
        <li class="${paymentsReady ? 'is-done' : ''}">
          <span class="setup-n">${paymentsReady ? '✓' : '1'}</span>
          <p>${esc(t(lang, 'admin.setup_step1'))}</p>
          <a class="btn btn--ghost btn--sm" href="/admin?tab=settings">${esc(paymentsReady ? t(lang, 'admin.setup_done') : t(lang, 'admin.setup_open'))}</a>
        </li>
        <li class="${pricesReady ? 'is-done' : ''}">
          <span class="setup-n">${pricesReady ? '✓' : '2'}</span>
          <p>${esc(t(lang, 'admin.setup_step2'))}</p>
          <a class="btn btn--ghost btn--sm" href="/admin?tab=plans">${esc(pricesReady ? t(lang, 'admin.setup_done') : t(lang, 'admin.setup_open'))}</a>
        </li>
        <li>
          <span class="setup-n">3</span>
          <p>${esc(t(lang, 'admin.setup_step3'))}</p>
        </li>
      </ol>
    </div>`
        : ''
    }

    <div class="tabs">${tabs}</div>

    ${
      tab === 'orders'
        ? `<div class="chips">${filters}</div>
      <div class="panel panel--flush">
        ${
          filteredOrders.length
            ? `<table class="tbl tbl--admin">
          <thead><tr><th>#</th><th>${esc(t(lang, 'order.plan'))}</th><th>Telegram</th><th>${esc(t(lang, 'order.status'))}</th><th>${esc(t(lang, 'admin.proof'))}</th><th></th></tr></thead>
          <tbody>${orderRows}</tbody></table>`
            : `<div class="empty"><p>${esc(t(lang, 'admin.no_orders'))}</p></div>`
        }
      </div>
      <div class="panel" data-decide-panel hidden>
        <h2 class="app-h2" data-decide-title></h2>
        <div class="field"><label>${esc(t(lang, 'admin.note'))}</label><textarea rows="2" data-decide-note></textarea></div>
        <div class="form__actions">
          <button class="btn btn--primary btn--sm" data-decide-confirm>${esc(t(lang, 'admin.approve'))}</button>
          <button class="btn btn--ghost btn--sm" data-decide-cancel>${esc(t(lang, 'common.cancel'))}</button>
        </div>
      </div>`
        : ''
    }

    ${
      tab === 'users'
        ? `<form class="searchbar" method="get" action="/admin">
        <input type="hidden" name="tab" value="users">
        <input class="input" name="q" value="${esc(req.query.q || '')}" placeholder="${esc(t(lang, 'admin.search_users'))}">
        <button class="btn btn--ghost btn--sm" type="submit">${esc(t(lang, 'admin.search'))}</button>
      </form>
      <div class="panel panel--flush">
        ${
          users.length
            ? `<table class="tbl tbl--admin"><thead><tr><th>Telegram</th><th>${esc(t(lang, 'admin.user'))}</th><th>${esc(t(lang, 'admin.premium_until'))}</th><th></th></tr></thead><tbody>${userRows}</tbody></table>`
            : `<div class="empty"><p>${esc(t(lang, 'admin.no_orders'))}</p></div>`
        }
      </div>`
        : ''
    }

    ${
      tab === 'plans'
        ? `<div class="plan-grid">${planCards}</div>
      <form class="panel" data-plan-form data-plan="__new__">
        <div class="panel__head"><h2 class="app-h2">${esc(t(lang, 'admin.add_plan'))}</h2></div>
        <div class="field-row">
          <div class="field"><label>${esc(t(lang, 'admin.new_plan_id'))}</label><input name="new_id" placeholder="premium_180" pattern="[A-Za-z0-9_]+"></div>
          <div class="field"><label>${esc(t(lang, 'admin.plan_sort'))}</label><input name="sort_order" type="number" value="9"></div>
        </div>
        <div class="field-row">
          <div class="field"><label>Name (EN)</label><input name="name_en" placeholder="Premium · 180 days"></div>
          <div class="field"><label>الاسم (AR)</label><input name="name_ar" dir="rtl" placeholder="بريميوم · 180 يوم"></div>
        </div>
        <div class="field-row">
          <div class="field"><label>${esc(t(lang, 'admin.plan_days'))}</label><input name="days" type="number" min="1" value="180"></div>
          <div class="field"><label>${esc(t(lang, 'admin.plan_price'))}</label><input name="price_egp" type="number" min="0" step="0.01" value="700"></div>
        </div>
        <div class="field-row">
          <div class="field"><label>${esc(t(lang, 'admin.plan_files'))}</label><input name="files_limit" type="number" min="1" value="10"></div>
          <div class="field"><label>${esc(t(lang, 'admin.plan_mb'))}</label><input name="file_mb" type="number" min="1" value="200"></div>
        </div>
        <div class="form__actions"><button class="btn btn--primary btn--sm" type="submit">${esc(t(lang, 'admin.add_plan'))}</button><span class="hint hint--ok" data-plan-ok hidden>${esc(t(lang, 'common.saved'))}</span></div>
      </form>`
        : ''
    }

    ${tab === 'licenses' ? `
    <div class="panel">
      <div class="panel__head"><h2 class="app-h2">${lang === 'ar' ? 'أكواد تفعيل راصد' : 'Rasid license codes'}</h2></div>
      <p class="hint">${lang === 'ar'
        ? 'كل كود يعمل على جهاز واحد فقط. أنشئ الكود من هنا أو من البوت بأمر /code وأرسله للعميل بنفسك. الإلغاء يوقف التطبيق عند أول فحص.'
        : 'Each code binds to one device. Create it here or from the bot with /code, then send it to the buyer yourself. Revoking stops the app at its next check.'}</p>
      <form class="form" data-lic-form>
        <div class="field-row">
          <div class="field"><label>${lang === 'ar' ? 'رقم تليجرام للعميل (اختياري)' : 'Customer Telegram ID (optional)'}</label><input name="telegram_id" inputmode="numeric" placeholder="123456789"></div>
          <div class="field"><label>${lang === 'ar' ? 'المدة بالأيام (فارغ = مدى الحياة)' : 'Days (empty = lifetime)'}</label><input name="days" type="number" min="1" placeholder="30"></div>
        </div>
        <div class="field"><label>${lang === 'ar' ? 'ملاحظة' : 'Note'}</label><input name="note" placeholder="${lang === 'ar' ? 'بيع خارج تليجرام' : 'sold outside Telegram'}"></div>
        <div class="form__actions">
          <button class="btn btn--primary btn--sm" type="submit">${lang === 'ar' ? 'أنشئ كود' : 'Generate code'}</button>
          <button class="btn btn--ghost btn--sm" type="button" data-lic-quick="30">${lang === 'ar' ? '30 يوم' : '30 days'}</button>
          <button class="btn btn--ghost btn--sm" type="button" data-lic-quick="90">${lang === 'ar' ? '90 يوم' : '90 days'}</button>
          <button class="btn btn--ghost btn--sm" type="button" data-lic-quick="life">${lang === 'ar' ? 'مدى الحياة' : 'Lifetime'}</button>
        </div>
      </form>
      ${licenses.length
        ? `<table class="tbl tbl--admin"><thead><tr>
            <th>${lang === 'ar' ? 'الكود' : 'Code'}</th>
            <th>${lang === 'ar' ? 'العميل' : 'Owner'}</th>
            <th>${lang === 'ar' ? 'الجهاز' : 'Device'}</th>
            <th>${lang === 'ar' ? 'التفعيل' : 'Activated'}</th>
            <th>${lang === 'ar' ? 'ينتهي' : 'Expires'}</th>
            <th>${lang === 'ar' ? 'الحالة' : 'Status'}</th>
            <th></th>
          </tr></thead><tbody>
          ${licenses
            .map((l) => {
              const badge = l.status === 'revoked' || l.status === 'expired' ? 'rejected' : l.status === 'pending' ? 'pending' : 'approved';
              const label = l.status === 'pending' ? (lang === 'ar' ? 'طلب جديد' : 'requested') : l.status;
              return `<tr>
                <td class="mono">${l.code ? esc(l.code) : '—'}</td>
                <td>${l.telegram_id ? `${esc(l.first_name || '')}<div class="muted small mono">${esc(l.telegram_id)}</div>` : `<span class="muted small">${lang === 'ar' ? 'بدون' : 'none'}</span>`}</td>
                <td class="muted small">${l.device_name ? esc(l.device_name) + '<br>' : ''}${l.device_id ? `<span class="mono">${esc(String(l.device_id).slice(0, 24))}…</span>` : '—'}</td>
                <td class="muted small">${l.activated_at ? esc(fmtDateTime(l.activated_at, lang)) : '—'}</td>
                <td class="muted small">${l.expires_at ? esc(fmtDate(l.expires_at, lang)) : l.days ? '—' : (lang === 'ar' ? 'مدى الحياة' : 'lifetime')}</td>
                <td><span class="badge badge--${badge}">${esc(label)}</span>${l.days ? `<div class="muted small">${esc(l.days)} ${lang === 'ar' ? 'يوم' : 'days'}</div>` : ''}</td>
                <td>
                  ${l.status === 'pending' ? `<button class="btn btn--primary btn--sm" data-lic-approve="${esc(l.id)}">${lang === 'ar' ? 'وافق وابعت' : 'Approve and send'}</button>` : ''}
                  ${l.status === 'issued' || l.status === 'active' ? `<button class="btn btn--ghost btn--sm" data-lic-revoke="${esc(l.id)}">${lang === 'ar' ? 'إلغاء' : 'Revoke'}</button>` : ''}
                </td>
              </tr>`;
            })
            .join('')}
          </tbody></table>`
        : `<p class="hint">${lang === 'ar' ? 'لا توجد أكواد بعد. أنشئ واحداً من النموذج أعلاه أو من البوت بأمر /code.' : 'No codes yet. Generate one above, or send /code to the bot.'}</p>`}
    </div>` : ''}
    ${tab === 'settings' ? settingsForm : ''}
  </div>
</section>`;

    res.send(
      page({
        lang,
        title: t(lang, 'admin.title'),
        description: t(lang, 'admin.lead'),
        user: req.user,
        active: 'admin',
        path: req.originalUrl || '/admin',
        content,
      })
    );
  } catch (err) {
    next(err);
  }
});

/* ---------------- auth api ---------------- */

app.post('/api/auth/telegram', async (req, res, next) => {
  try {
    if (!rateLimit(`auth:${clientKey(req)}`, 20, 10 * 60_000)) {
      return res.status(429).json({ error: 'too many attempts, wait a minute' });
    }

    const payload = req.body && req.body.user ? req.body.user : req.body;
    const result = verifyTelegramLogin(payload, process.env.TELEGRAM_BOT_TOKEN || '');
    if (!result.ok) {
      console.warn('[auth] telegram login rejected:', result.error, 'ip', req.ip);
      return res.status(401).json({ error: result.error });
    }

    const user = await db.upsertUser(result.user);
    console.log('[auth] telegram login ok', user.telegram_id);
    const sid = newSessionId();
    await db.createSessionRow(sid, user.telegram_id, 60 * 60 * 24 * 30);
    res.setHeader('Set-Cookie', sessionCookie(signSessionId(sid)));
    res.json({
      ok: true,
      user: { telegram_id: user.telegram_id, first_name: user.first_name, username: user.username, is_admin: user.is_admin },
      redirect: isAdmin(user) ? '/admin' : '/account',
    });
  } catch (err) {
    next(err);
  }
});

app.post('/api/auth/logout', async (req, res, next) => {
  try {
    if (req.sessionId) await db.revokeSession(req.sessionId);
    res.setHeader('Set-Cookie', clearSessionCookie());
    res.json({ ok: true });
  } catch (err) {
    next(err);
  }
});

app.get('/api/me', async (req, res) => {
  if (!req.user) return res.status(401).json({ error: 'not signed in' });
  const prem = premiumInfo(req.user);
  res.json({
    telegram_id: req.user.telegram_id,
    username: req.user.username,
    first_name: req.user.first_name,
    is_admin: isAdmin(req.user),
    ...prem,
  });
});

/* ---------------- plans + orders api ---------------- */

app.get('/api/plans', async (req, res, next) => {
  try {
    const [plans, settings] = await Promise.all([db.listPlans(true), db.getSettings()]);
    res.json({
      plans: plans.map((p) => ({
        id: p.id,
        name_en: p.name_en,
        name_ar: p.name_ar,
        days: p.days,
        price_egp: Number(p.price_egp),
        note_en: p.note_en,
        note_ar: p.note_ar,
      })),
      methods: publicMethods(settings),
    });
  } catch (err) {
    next(err);
  }
});

app.post('/api/orders', async (req, res, next) => {
  try {
    if (!req.user) return res.status(401).json({ error: 'sign in first' });
    const { plan_id: planId, method } = req.body || {};
    const plans = await db.listPlans(true);
    const plan = plans.find((p) => p.id === planId);
    if (!plan) return res.status(400).json({ error: 'unknown plan' });
    const m = methodById(method);
    if (!m || m.kind !== 'manual') return res.status(400).json({ error: 'unknown payment method' });
    const settings = await db.getSettings();
    if (!m.isConfigured(settings)) return res.status(409).json({ error: 'method_not_configured' });

    const order = await db.createOrder({ user: req.user, plan, method });
    res.status(201).json({ ok: true, order_id: order.id, redirect: `/orders/${order.id}` });
  } catch (err) {
    next(err);
  }
});

app.get('/api/orders/:id', async (req, res, next) => {
  try {
    if (!req.user) return res.status(401).json({ error: 'sign in first' });
    const order = await db.getOrder(req.params.id);
    if (!order || (order.telegram_id !== req.user.telegram_id && !isAdmin(req.user))) {
      return res.status(404).json({ error: 'not found' });
    }
    const proof = await db.getProof(order.id);
    res.json({ order: { ...order, has_proof: Boolean(proof) } });
  } catch (err) {
    next(err);
  }
});

app.post('/api/orders/:id/proof', async (req, res, next) => {
  try {
    if (!req.user) return res.status(401).json({ error: 'sign in first' });
    const order = await db.getOrder(req.params.id);
    if (!order || order.telegram_id !== req.user.telegram_id) return res.status(404).json({ error: 'not found' });
    if (order.status === 'approved') return res.status(409).json({ error: 'already approved' });

    const { filename, mime, data } = req.body || {};
    const allowed = ['image/png', 'image/jpeg', 'image/webp', 'application/pdf'];
    if (!allowed.includes(String(mime))) return res.status(400).json({ error: 'unsupported file type' });
    const buf = Buffer.from(String(data || ''), 'base64');
    if (!buf.length) return res.status(400).json({ error: 'empty file' });
    if (buf.length > 5 * 1024 * 1024) return res.status(413).json({ error: 'file too large (max 5 MB)' });

    await db.saveProof(order.id, { filename, mime, bytes: buf });
    res.json({ ok: true, status: 'proof_submitted' });
  } catch (err) {
    next(err);
  }
});

app.get('/api/orders/:id/proof', async (req, res, next) => {
  try {
    if (!req.user) return res.status(401).send('sign in first');
    const order = await db.getOrder(req.params.id);
    if (!order || (order.telegram_id !== req.user.telegram_id && !isAdmin(req.user))) {
      return res.status(404).send('not found');
    }
    const proof = await db.getProof(order.id);
    if (!proof) return res.status(404).send('no proof');
    const safeName = String(proof.filename || 'proof')
      .replace(/[^A-Za-z0-9._-]/g, '_')
      .slice(0, 80) || 'proof';
    res.setHeader('Content-Type', proof.mime || 'application/octet-stream');
    res.setHeader('Cache-Control', 'private, no-store');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Content-Disposition', `attachment; filename="${safeName}"`);
    res.send(proof.bytes);
  } catch (err) {
    next(err);
  }
});

/* ---------------- admin api ---------------- */

function requireAdmin(req, res, next) {
  if (!req.user) return res.status(401).json({ error: 'sign in first' });
  if (!isAdmin(req.user)) return res.status(403).json({ error: 'admin only' });
  next();
}

app.post('/api/admin/orders/:id/decision', requireAdmin, async (req, res, next) => {
  try {
    const { action, note } = req.body || {};
    if (!['approve', 'reject'].includes(action)) return res.status(400).json({ error: 'action must be approve or reject' });
    const order = await db.getOrder(req.params.id);
    if (!order) return res.status(404).json({ error: 'not found' });

    if (action === 'approve') {
      const updated = await approveOrder(order, req.user.telegram_id, note);
      const user = await db.getUserByTelegramId(order.telegram_id);
      return res.json({ ok: true, order: updated, premium_until: user ? user.premium_until : null });
    }
    const updated = await db.decideOrder(order.id, 'reject', req.user.telegram_id, note);
    await db.addEvent(order.id, 'admin', 'rejected', note || '');
    res.json({ ok: true, order: updated });
  } catch (err) {
    next(err);
  }
});

app.post('/api/admin/users/:telegramId/premium', requireAdmin, async (req, res, next) => {
  try {
    const telegramId = Number(req.params.telegramId);
    const { days, mode, clear } = req.body || {};
    if (!Number.isFinite(telegramId)) return res.status(400).json({ error: 'bad telegram id' });
    const existing = await db.getUserByTelegramId(telegramId);
    if (!existing) return res.status(404).json({ error: 'user not found, they need to sign in once first' });
    let user;
    if (clear) {
      user = await db.clearPremium(telegramId);
    } else {
      const n = Number(days);
      if (!Number.isFinite(n) || n < 1 || n > 3650) return res.status(400).json({ error: 'days must be 1..3650' });
      user = await db.setPremium(telegramId, n, mode === 'set' ? 'set' : 'extend');
    }
    res.json({ ok: true, telegram_id: telegramId, ...premiumInfo(user) });
  } catch (err) {
    next(err);
  }
});

app.post('/api/admin/plans/:id', requireAdmin, async (req, res, next) => {
  try {
    const b = req.body || {};
    const plan = await db.upsertPlan({
      id: req.params.id,
      name_en: b.name_en || req.params.id,
      name_ar: b.name_ar || b.name_en || req.params.id,
      days: Number(b.days) || 30,
      price_egp: Number(b.price_egp) || 0,
      active: b.active !== false,
      sort_order: Number(b.sort_order) || 0,
      note_en: b.note_en || null,
      note_ar: b.note_ar || null,
    });
    res.json({ ok: true, plan });
  } catch (err) {
    next(err);
  }
});

const SETTING_KEYS = [
  'vodafone_number',
  'vodafone_name',
  'instapay_handle',
  'instapay_name',
  'support_url',
  'bot_url',
  'payment_note_en',
  'payment_note_ar',
  'currency',
  'free_files',
  'free_file_mb',
  'free_referrals',
  'hero_title_en',
  'hero_title_ar',
  'hero_sub_en',
  'hero_sub_ar',
];

app.post('/api/admin/settings', requireAdmin, async (req, res, next) => {
  try {
    const body = req.body || {};
    for (const key of SETTING_KEYS) {
      if (key in body) await db.setSetting(key, body[key]);
    }
    res.json({ ok: true, settings: await db.getSettings() });
  } catch (err) {
    next(err);
  }
});

/* ---------------- public read api for the bot ---------------- */

async function premiumPayload(telegramId) {
  const user = await db.getUserByTelegramId(telegramId);
  if (!user) return { telegram_id: telegramId, found: false, premium: false, premium_until: null, days_left: 0 };
  const prem = premiumInfo(user);
  return {
    telegram_id: Number(user.telegram_id),
    found: true,
    ...prem,
    username: user.username,
    first_name: user.first_name,
    is_admin: Boolean(user.is_admin),
    updated_at: user.last_login_at,
  };
}

app.get('/api/premium', async (req, res, next) => {
  try {
    if (!rateLimit(`premium:${clientKey(req)}`, 240, 60_000)) return res.status(429).json({ error: 'too many requests' });
    if (!botApiKeyOk(req) && !isAdmin(req.user)) return res.status(401).json({ error: 'bot token required' });
    const id = Number(req.query.telegram_id);
    if (!Number.isFinite(id) || id <= 0) return res.status(400).json({ error: 'telegram_id required' });
    res.setHeader('Cache-Control', 'no-store');
    res.json(await premiumPayload(id));
  } catch (err) {
    next(err);
  }
});

app.get('/api/premium/batch', async (req, res, next) => {
  try {
    if (!rateLimit(`premium:${clientKey(req)}`, 240, 60_000)) return res.status(429).json({ error: 'too many requests' });
    if (!botApiKeyOk(req) && !isAdmin(req.user)) return res.status(401).json({ error: 'bot token required' });
    const ids = String(req.query.ids || '')
      .split(',')
      .map((s) => Number(s.trim()))
      .filter((n) => Number.isFinite(n) && n > 0)
      .slice(0, 200);
    if (!ids.length) return res.status(400).json({ error: 'ids required' });
    const out = [];
    for (const id of ids) out.push(await premiumPayload(id));
    res.setHeader('Cache-Control', 'no-store');
    res.json({ count: out.length, results: out });
  } catch (err) {
    next(err);
  }
});

app.post('/api/premium/grant', async (req, res, next) => {
  try {
    if (!botApiKeyOk(req)) return res.status(401).json({ error: 'bot token required' });
    const telegramId = Number((req.body || {}).telegram_id);
    const days = Number((req.body || {}).days);
    const mode = (req.body || {}).mode === 'set' ? 'set' : 'extend';
    if (!Number.isFinite(telegramId) || telegramId <= 0) return res.status(400).json({ error: 'telegram_id required' });
    if (!Number.isFinite(days) || days < 1 || days > 3650) return res.status(400).json({ error: 'days must be 1..3650' });
    const user = await db.getUserByTelegramId(telegramId);
    if (!user) return res.status(404).json({ error: 'user not found' });
    const updated = await db.setPremium(telegramId, days, mode);
    res.json({ ok: true, ...premiumInfo(updated), telegram_id: telegramId });
  } catch (err) {
    next(err);
  }
});



/* ---------------- api docs ---------------- */

app.get('/api-docs', (req, res) => {
  const lang = req.lang;
  const L = (en, ar) => (lang === 'ar' ? ar : en);
  const base = `${req.protocol}://${req.get('host')}`;

  const endpoint = (method, path, desc, curl, scope) => `<div class="panel">
      <div class="panel__head"><h3 class="app-h3 mono">${esc(method)} ${esc(path)}</h3><span class="badge">${esc(scope)}</span></div>
      <p class="hint">${esc(desc)}</p>
      <pre>${esc(curl)}</pre>
    </div>`;

  const content = `<section class="section section--tight">
  <div class="wrap docs">
    <div class="eyebrow">DarkOrnix · API</div>
    <h1 class="app-h1">${esc(L('API', 'واجهة الـAPI'))}</h1>
    <p class="app-lead">${esc(
      L(
        'Read premium status, read an order and grant premium days from your own tools. Create a key in the admin panel under Payment settings; the key is shown once and stored hashed.',
        'اقرأ حالة بريميوم، واقرأ طلباً، وامنح أيام بريميوم من أدواتك. أنشئ مفتاحاً من لوحة الإدارة داخل إعدادات الدفع؛ يظهر المفتاح مرة واحدة ويُحفظ مشفّراً.'
      )
    )}</p>

    <div class="panel">
      <h2 class="app-h2">${esc(L('Authentication', 'المصادقة'))}</h2>
      <p class="hint">${esc(
        L(
          'Send the key in the Authorization header. Each key has one scope; a call outside that scope returns 403. Revoking a key stops it immediately.',
          'أرسل المفتاح في ترويسة Authorization. لكل مفتاح صلاحية واحدة، وأي نداء خارجها يعيد 403. إلغاء المفتاح يوقفه فوراً.'
        )
      )}</p>
      <pre>Authorization: Bearer dk_your_key_here</pre>
      <p class="hint">${esc(L('Limit: 120 calls per minute per key.', 'الحد: 120 نداء في الدقيقة لكل مفتاح.'))}</p>
    </div>

    <h2 class="app-h2">${esc(L('Endpoints', 'النداءات'))}</h2>

    ${endpoint(
      'GET',
      '/api/v1/premium?telegram_id=8182900876',
      L('Whether that Telegram account has premium, and until when.', 'هل حساب تلجرام هذا لديه بريميوم، وحتى متى.'),
      `curl -H "Authorization: Bearer dk_..." \\\n  "${base}/api/v1/premium?telegram_id=8182900876"`,
      'premium:read'
    )}

    ${endpoint(
      'GET',
      '/api/v1/orders/DX-ABC123',
      L('One order: plan, amount, status, whether a proof is attached.', 'طلب واحد: الباقة والمبلغ والحالة وهل يوجد إثبات.'),
      `curl -H "Authorization: Bearer dk_..." \\\n  "${base}/api/v1/orders/DX-ABC123"`,
      'orders:read'
    )}

    ${endpoint(
      'POST',
      '/api/v1/premium/grant',
      L('Add days to an account, or set it to today plus days.', 'أضف أياماً لحساب، أو اضبطه من اليوم زائد الأيام.'),
      `curl -X POST -H "Authorization: Bearer dk_..." \\\n  -H "Content-Type: application/json" \\\n  -d '{"telegram_id":8182900876,"days":30,"mode":"extend"}' \\\n  "${base}/api/v1/premium/grant"`,
      'premium:write'
    )}

    <h2 class="app-h2">${esc(L('Responses', 'الردود'))}</h2>
    <div class="panel"><pre>${esc(
      JSON.stringify(
        { telegram_id: 8182900876, found: true, premium: true, premium_until: '2027-02-01T00:00:00.000Z', days_left: 30, username: 'ornixworld', first_name: 'William' },
        null,
        2
      )
    )}</pre></div>
    <p class="hint">${esc(
      L(
        'The bot itself keeps using GET /api/premium with its own token in X-Bot-Token; nothing changes there.',
        'البوت نفسه يستمر باستخدام GET /api/premium بتوكنه في X-Bot-Token؛ لا تغيير هناك.'
      )
    )}</p>
  </div>
</section>`;

  res.send(
    page({
      lang,
      title: 'API',
      description: L('DarkOrnix API reference', 'مرجع واجهة دارك أورنكس'),
      user: req.user,
      active: 'admin',
      path: '/api-docs',
      content,
    })
  );
});

/* ---------------- API keys: /api/v1 ---------------- */

const apiKeyHits = new Map();
function apiKeyRateOk(keyId) {
  const now = Date.now();
  const rec = apiKeyHits.get(keyId) || { n: 0, reset: now + 60_000 };
  if (now > rec.reset) {
    rec.n = 0;
    rec.reset = now + 60_000;
  }
  rec.n += 1;
  apiKeyHits.set(keyId, rec);
  return rec.n <= 120;
}

function apiKeyAuth(scope) {
  return async (req, res, next) => {
    const started = Date.now();
    const raw = apiKeyFromRequest(req);
    let key = null;
    let status = 200;
    const finish = (code, body) => {
      status = code;
      res.status(code).json(body);
    };
    res.on('finish', () => {
      db.logApiRequest({
        keyId: key ? key.id : null,
        keyName: key ? key.name : null,
        endpoint: req.path,
        method: req.method,
        status: res.statusCode,
        ms: Date.now() - started,
        ip: req.ip,
      }).catch(() => {});
    });

    if (!raw || !raw.startsWith('dk_')) {
      return finish(401, { error: 'missing api key', hint: 'send Authorization: Bearer dk_...' });
    }
    try {
      key = await db.findApiKeyByHash(hashApiKey(raw));
    } catch (err) {
      return next(err);
    }
    if (!key) return finish(401, { error: 'invalid or revoked api key' });
    if (key.scope !== scope) {
      return finish(403, { error: 'this key does not have that scope', scope: key.scope });
    }
    if (!apiKeyRateOk(key.id)) return finish(429, { error: 'rate limit exceeded, 120 calls per minute' });

    req.apiKey = key;
    db.touchApiKey(key.id).catch(() => {});
    next();
  };
}

app.get('/api/v1/premium', apiKeyAuth('premium:read'), async (req, res, next) => {
  try {
    const id = Number(req.query.telegram_id);
    if (!Number.isFinite(id) || id <= 0) return res.status(400).json({ error: 'telegram_id required' });
    res.setHeader('Cache-Control', 'no-store');
    res.json(await premiumPayload(id));
  } catch (err) {
    next(err);
  }
});

app.get('/api/v1/orders/:id', apiKeyAuth('orders:read'), async (req, res, next) => {
  try {
    const order = await db.getOrder(String(req.params.id));
    if (!order) return res.status(404).json({ error: 'not found' });
    const proof = await db.getProof(order.id);
    res.json({
      id: order.id,
      telegram_id: Number(order.telegram_id),
      plan_id: order.plan_id,
      plan_name: order.plan_name,
      days: order.days,
      amount_egp: Number(order.amount_egp),
      method: order.method,
      status: order.status,
      has_proof: Boolean(proof),
      created_at: order.created_at,
      decided_at: order.decided_at,
    });
  } catch (err) {
    next(err);
  }
});

app.post('/api/v1/premium/grant', apiKeyAuth('premium:write'), async (req, res, next) => {
  try {
    const telegramId = Number((req.body || {}).telegram_id);
    const days = Number((req.body || {}).days);
    const mode = (req.body || {}).mode === 'set' ? 'set' : 'extend';
    if (!Number.isFinite(telegramId) || telegramId <= 0) return res.status(400).json({ error: 'telegram_id required' });
    if (!Number.isFinite(days) || days < 1 || days > 3650) return res.status(400).json({ error: 'days must be 1..3650' });
    const user = await db.getUserByTelegramId(telegramId);
    if (!user) return res.status(404).json({ error: 'user not found' });
    const updated = await db.setPremium(telegramId, days, mode);
    res.json({ ok: true, telegram_id: telegramId, ...premiumInfo(updated) });
  } catch (err) {
    next(err);
  }
});

app.post('/api/admin/keys', requireAdmin, async (req, res, next) => {
  try {
    const name = String((req.body || {}).name || '').trim();
    const scope = String((req.body || {}).scope || '');
    if (!name || name.length > 60) return res.status(400).json({ error: 'name required (max 60 chars)' });
    if (!API_SCOPES.includes(scope)) return res.status(400).json({ error: 'unknown scope' });
    const raw = newApiKeyToken();
    const key = await db.createApiKeyRow({
      id: `key_${Date.now().toString(36)}${Math.random().toString(36).slice(2, 8)}`,
      name,
      scope,
      prefix: raw.slice(0, 10),
      hash: hashApiKey(raw),
      createdBy: req.user.telegram_id,
    });
    res.status(201).json({ ok: true, key: { id: key.id, name: key.name, scope: key.scope }, token: raw });
  } catch (err) {
    next(err);
  }
});

app.get('/api/admin/keys', requireAdmin, async (req, res, next) => {
  try {
    const keys = await db.listApiKeys();
    res.json({
      count: keys.length,
      keys: keys.map((k) => ({
        id: k.id,
        name: k.name,
        scope: k.scope,
        prefix: k.prefix,
        created_at: k.created_at,
        last_used_at: k.last_used_at,
        revoked_at: k.revoked_at,
      })),
    });
  } catch (err) {
    next(err);
  }
});

app.post('/api/admin/keys/:id/revoke', requireAdmin, async (req, res, next) => {
  try {
    const key = await db.revokeApiKey(String(req.params.id));
    if (!key) return res.status(404).json({ error: 'not found' });
    res.json({ ok: true, id: key.id, revoked_at: key.revoked_at });
  } catch (err) {
    next(err);
  }
});

/* ---------------- health + errors ---------------- */

app.get('/api/health', async (req, res) => {
  try {
    await db.q('SELECT 1');
    res.json({ ok: true, db: 'up' });
  } catch (err) {
    res.status(500).json({ ok: false, db: 'down' });
  }
});

/* ---------- Rasid: licenses and reports ---------- */

// Every license and report call is logged with its status, so a failed
// activation from the phone app can be traced without guessing.
app.use(['/api/license', '/api/reports'], (req, res, next) => {
  const started = Date.now();
  res.on('finish', () => {
    console.log(`[lic] ${req.method} ${req.path} ${res.statusCode} ${Date.now() - started}ms ${clientKey(req)}`);
  });
  next();
});


function bearer(req) {
  const h = String(req.headers.authorization || '');
  const m = h.match(/^Bearer\s+(.+)$/i);
  return m ? m[1].trim() : String((req.body && req.body.token) || req.query.token || '');
}

async function sendLicenseCode(row) {
  if (!row || !row.telegram_id) return { ok: false, reason: 'no telegram id on this license' };
  const product = row.product_id === 'rasid' ? 'Rasid' : row.product_id;
  const plan = row.days ? `${row.days} يوم` : 'مدى الحياة';
  const text = [
    `كود تفعيل ${product}:`,
    row.code,
    '',
    `المدة: ${plan}`,
    '',
    'افتح التطبيق، الصق الكود في شاشة التفعيل، واضغط تفعيل. الكود يعمل على جهاز واحد فقط.',
  ].join('\n');
  return tg.sendMessage(row.telegram_id, text);
}

app.post('/api/license/activate', async (req, res, next) => {
  try {
    if (!rateLimit(`lic-act:${clientKey(req)}`, 10, 60_000)) return res.status(429).json({ ok: false, error: 'too many requests' });
    const { code, device_id, device_name } = req.body || {};
    if (!code || !device_id) return res.status(400).json({ ok: false, error: 'code and device_id are required' });
    const result = await lic.activate({
      code,
      deviceId: String(device_id).slice(0, 200),
      deviceName: device_name ? String(device_name).slice(0, 200) : null,
    });
    if (!result.ok) return res.status(result.status).json({ ok: false, error: result.error });
    const row = result.license;
    res.setHeader('Cache-Control', 'no-store');
    res.json({
      ok: true,
      token: result.token,
      product: row.product_id,
      plan: row.days ? `${row.days} days` : 'lifetime',
      expires_at: row.expires_at,
      activated_at: row.activated_at,
    });
  } catch (err) {
    next(err);
  }
});

app.post('/api/license/verify', async (req, res, next) => {
  try {
    if (!rateLimit(`lic-ver:${clientKey(req)}`, 120, 60_000)) return res.status(429).json({ valid: false, reason: 'too many requests' });
    const token = bearer(req);
    if (!token) return res.status(400).json({ valid: false, reason: 'token required' });
    const device = (req.body && req.body.device_id) || req.query.device_id || null;
    const result = await lic.verify(token, device ? String(device).slice(0, 200) : null);
    res.setHeader('Cache-Control', 'no-store');
    res.json(result);
  } catch (err) {
    next(err);
  }
});

app.post('/api/reports', async (req, res, next) => {
  try {
    if (!rateLimit(`rep:${clientKey(req)}`, 20, 60_000)) return res.status(429).json({ ok: false, error: 'too many requests' });
    const token = bearer(req);
    const check = await lic.verify(token);
    if (!check.valid) return res.status(401).json({ ok: false, error: check.reason });
    const { title, html } = req.body || {};
    if (!html || typeof html !== 'string') return res.status(400).json({ ok: false, error: 'html is required' });
    const clean = lic.sanitizeReportHtml(html);
    const id = await lic.saveReport({ licenseId: Number(check.license_id), title, html: clean });
    res.json({ ok: true, id, url: `${tg.publicBaseUrl()}/r/${id}` });
  } catch (err) {
    next(err);
  }
});

app.get('/r/:id', async (req, res, next) => {
  try {
    const report = await lic.getReport(req.params.id);
    if (!report) return res.status(404).type('html').send('<!doctype html><meta charset="utf-8"><title>404</title><p dir="rtl">التقرير غير موجود.</p>');
    res.setHeader('Content-Security-Policy', "sandbox; default-src 'none'; style-src 'unsafe-inline'; img-src data: https:; font-src data:");
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Referrer-Policy', 'no-referrer');
    res.type('html').send(`<!doctype html>
<html lang="ar" dir="rtl"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>${String(report.title || 'تقرير راصد').replace(/[<>&]/g, '')}</title>
<style>
:root{color-scheme:dark}
body{margin:0;padding:18px;background:#0b0d10;color:#e7ebf0;font:16px/1.7 "Segoe UI",Tahoma,Arial,sans-serif}
.wrap{max-width:820px;margin:0 auto}
.brand{display:flex;justify-content:space-between;align-items:center;padding:10px 14px;border:1px solid #232a33;border-radius:12px;margin-bottom:14px;font-size:13px;color:#9aa6b2}
h1,h2,h3{line-height:1.35;margin:18px 0 8px}
table{width:100%;border-collapse:collapse;margin:10px 0;font-size:14px}
th,td{border:1px solid #232a33;padding:8px;text-align:right}
code,pre{background:#141a21;border-radius:8px;padding:2px 6px;direction:ltr;display:inline-block}
pre{display:block;overflow:auto;padding:12px}
img{max-width:100%;height:auto;border-radius:8px}
</style></head>
<body><div class="wrap">
<div class="brand"><b>راصد</b><span>تقرير مشترك</span></div>
${report.html}
</div></body></html>`);
  } catch (err) {
    next(err);
  }
});

app.post('/api/admin/licenses', requireAdmin, async (req, res, next) => {
  try {
    const { telegram_id, days, note } = req.body || {};
    const row = await lic.createIssued({
      days: days === null || days === undefined || days === '' ? null : Math.max(1, Math.min(3650, Number(days))),
      telegramId: telegram_id ? Number(telegram_id) : null,
      note: note || '',
      issuedBy: String(req.user.telegram_id),
    });
    let sent = null;
    if (row && row.telegram_id) sent = await sendLicenseCode(row);
    res.json({ ok: true, license: row, sent: sent ? { ok: Boolean(sent.ok), error: sent.ok ? null : sent.description } : null });
  } catch (err) {
    next(err);
  }
});

app.post('/api/admin/licenses/:id/approve', requireAdmin, async (req, res, next) => {
  try {
    const days = req.body && req.body.days !== undefined && req.body.days !== null && req.body.days !== ''
      ? Math.max(1, Math.min(3650, Number(req.body.days)))
      : null;
    const row = await lic.issue(Number(req.params.id), { days, issuedBy: String(req.user.telegram_id) });
    if (!row) return res.status(404).json({ error: 'license not found' });
    const sent = await sendLicenseCode(row);
    res.json({ ok: true, license: row, sent: { ok: Boolean(sent && sent.ok), error: sent && !sent.ok ? sent.description || sent.reason : null } });
  } catch (err) {
    next(err);
  }
});

app.post('/api/admin/licenses/:id/revoke', requireAdmin, async (req, res, next) => {
  try {
    const row = await lic.revoke(Number(req.params.id), String(req.user.telegram_id));
    if (!row) return res.status(404).json({ error: 'license not found or already revoked' });
    res.json({ ok: true, license: row });
  } catch (err) {
    next(err);
  }
});

/* ---------- Telegram: admin notification when a customer messages the bot ---------- */

const ORDER_REF_RE = /\bDX-[A-Z0-9]{6}\b/i;

async function notifyAdminsOfTelegramMessage(update, source = 'webhook') {
  const msg = update && (update.message || update.edited_message);
  if (!msg) return { ok: false, reason: 'no message in update', sent: [] };

  const from = msg.from || {};
  const text = String(msg.text || msg.caption || '');
  const refMatch = text.match(ORDER_REF_RE);
  let order = null;
  if (refMatch) order = await db.getOrder(refMatch[0].toUpperCase());
  if (!order && from.id) order = await db.latestOpenOrderFor(String(from.id));

  // Photo (largest size) or a document/image file sent as proof.
  const photo = Array.isArray(msg.photo) && msg.photo.length ? msg.photo[msg.photo.length - 1] : null;
  const doc = msg.document || null;
  const media = photo
    ? { fileId: photo.file_id, size: photo.file_size || 0, mime: 'image/jpeg', name: `telegram-${photo.file_unique_id || Date.now()}.jpg`, kind: 'photo' }
    : doc
      ? {
          fileId: doc.file_id,
          size: doc.file_size || 0,
          mime: doc.mime_type || 'application/octet-stream',
          name: doc.file_name || `telegram-${doc.file_unique_id || Date.now()}`,
          kind: 'document',
        }
      : null;

  let saved = null;
  if (media && order) {
    try {
      if (media.size && media.size > 19 * 1024 * 1024) {
        saved = { ok: false, reason: 'too large to store (over 19 MB)' };
      } else {
        const info = await tg.getFile(media.fileId);
        const path = info && info.ok && info.result ? info.result.file_path : '';
        const bytes = await tg.downloadFile(path);
        if (!bytes) saved = { ok: false, reason: 'telegram would not hand over the file' };
        else {
          await db.saveProof(order.id, { filename: media.name, mime: media.mime, bytes });
          saved = { ok: true, bytes: bytes.length, filename: media.name };
        }
      }
    } catch (err) {
      saved = { ok: false, reason: err.message };
    }
  }

  const admins = [...new Set([...(await db.adminIds()), ...adminTelegramIds()])];
  const name = [from.first_name, from.last_name].filter(Boolean).join(' ') || 'unknown';
  const handle = from.username ? '@' + from.username : 'no username';
  const method = order ? (methodName(order.method, 'en') || order.method) : null;

  const lines = [
    media ? 'Payment proof sent to the bot' : 'New payment message on the bot',
    order ? `Order: ${order.id}` : 'Order: no reference found in the message',
    order ? `Plan: ${order.plan_name} (${order.days} days)` : null,
    order ? `Amount: ${Number(order.amount_egp)} EGP` : null,
    order ? `Payment method: ${method}` : null,
    order ? `Order status: ${order.status}` : null,
    `From: ${name} (${handle}) · Telegram ID ${from.id || 'unknown'}`,
    media ? `File: ${media.kind}${saved && saved.ok ? ` saved to the order (${Math.round(saved.bytes / 1024)} KB)` : saved ? ` not saved: ${saved.reason}` : ' not attached to an order'}` : null,
    text ? `Message: ${text.slice(0, 400)}` : null,
    `Admin panel: ${tg.publicBaseUrl()}/admin?tab=orders`,
  ].filter(Boolean);
  const body = lines.join('\n');

  const sent = [];
  for (const chatId of admins) {
    let r;
    if (media) {
      r = media.kind === 'photo' ? await tg.sendPhoto(chatId, media.fileId, body) : await tg.sendDocument(chatId, media.fileId, body);
      // A photo that Telegram refuses to re-send still gets its details through as text.
      if (!r || !r.ok) {
        const fallback = await tg.sendMessage(chatId, body);
        if (fallback && fallback.ok) r = fallback;
      }
    } else {
      r = await tg.sendMessage(chatId, body);
    }
    const ok = !!(r && r.ok);
    const messageId = r && r.result ? r.result.message_id : null;
    await db
      .addBotNotification({
        orderId: order ? order.id : null,
        chatId,
        messageId,
        body,
        source,
        error: ok ? null : (r && r.description) || 'send failed',
      })
      .catch(() => {});
    sent.push({ chatId, ok, messageId, error: ok ? null : (r && r.description) || 'send failed' });
  }
  return { ok: sent.some((x) => x.ok), order: order ? order.id : null, proof: saved, admins, sent };
}

async function runPendingBotSelfTest() {
  try {
    const settings = await db.getSettings();
    const orderId = String(settings.bot_selftest_order || '').trim().toUpperCase();
    if (!orderId) return;
    await db.setSetting('bot_selftest_order', '');
    const order = await db.getOrder(orderId);
    if (!order) {
      await db.setSetting('bot_selftest_result', JSON.stringify({ at: new Date().toISOString(), error: 'order not found' }));
      return;
    }
    const update = {
      update_id: 0,
      message: {
        message_id: 0,
        from: { id: Number(order.telegram_id), first_name: 'Test Customer', username: 'darkornix_test' },
        chat: { id: Number(order.telegram_id), type: 'private' },
        date: Math.floor(Date.now() / 1000),
        text: `DarkOrnix order ${order.id}\nPlan: ${order.plan_name}\nAmount: ${Number(order.amount_egp)} EGP\nPayment: ${methodName(order.method, 'en')}\nI am sending the payment proof here.`,
      },
    };
    const result = await notifyAdminsOfTelegramMessage(update, 'selftest');
    await db.setSetting('bot_selftest_result', JSON.stringify({ at: new Date().toISOString(), ...result }));
    console.log('[bot] selftest', JSON.stringify(result));
  } catch (err) {
    console.error('[bot] selftest failed:', err.message);
  }
}

/* The bot is admin-only: the owner issues codes from his own Telegram.
   Anyone else gets no reply of any kind. */

async function isAdminTelegram(id) {
  const s = String(id || '');
  if (!s) return false;
  if (adminTelegramIds().includes(s)) return true;
  try {
    return (await db.adminIds()).includes(s);
  } catch {
    return false;
  }
}

const BOT_HELP = [
  'أوامر البوت:',
  '/code 30 — كود لمدة 30 يوم',
  '/code 90 ملاحظة — كود لمدة 90 يوم مع ملاحظة',
  '/code life — كود مدى الحياة',
  '/codes — آخر الأكواد وحالتها',
  '/revoke RSID-XXXX-XXXX-XXXX — إلغاء كود',
].join('\n');

// The licence commands, as text in and text out, so the same logic can serve
// the platform's own Telegram bot and the recon bot's admin section.
async function licenceCommandReply(text, actor = 'admin') {
  const [head, ...rest] = String(text || '').trim().split(/\s+/);
  const cmd = (head || '').replace(/@.*$/, '').toLowerCase();

  if (cmd === '/start' || cmd === '/help' || cmd === 'help' || !cmd) return BOT_HELP;

  if (cmd === '/code' || cmd === '/كود') {
    const first = (rest[0] || '').toLowerCase();
    let days = null;
    let noteParts = rest;
    if (['life', 'lifetime', 'مدى', 'مدي', 'مدىالحياة'].includes(first)) {
      days = null;
      noteParts = rest.slice(1);
    } else if (/^\d+$/.test(first)) {
      days = Math.max(1, Math.min(3650, Number(first)));
      noteParts = rest.slice(1);
    } else {
      days = 30;
    }
    const note = noteParts.join(' ').slice(0, 120);
    const row = await lic.createIssued({ days, note, issuedBy: actor });
    if (!row) return 'تعذّر إنشاء الكود.';
    return [
      `كود راسد: ${row.code}`,
      `المدة: ${days ? days + ' يوم' : 'مدى الحياة'}`,
      note ? `ملاحظة: ${note}` : null,
      '',
      'أرسله للعميل كما هو. يعمل على جهاز واحد فقط.',
    ].filter(Boolean).join('\n');
  }

  if (cmd === '/codes' || cmd === '/اكواد' || cmd === '/الأكواد') {
    const rows = await lic.list(10);
    if (!rows.length) return 'لا توجد أكواد بعد.';
    const lines = rows.map((r) => {
      const state = r.status === 'pending' ? 'بانتظار' : r.status;
      const plan = r.days ? `${r.days} يوم` : 'مدى الحياة';
      const who = r.telegram_id ? ` · ${r.telegram_id}` : r.device_name ? ` · ${r.device_name}` : '';
      return `${r.code || '(بدون كود) #' + r.id} — ${state} — ${plan}${who}`;
    });
    return ['آخر الأكواد:', ...lines].join('\n');
  }

  if (cmd === '/revoke' || cmd === '/الغاء' || cmd === '/إلغاء') {
    const target = (rest[0] || '').trim();
    if (!target) return 'اكتب الكود بعد الأمر: /revoke RSID-XXXX-XXXX-XXXX';
    const row = /^\d+$/.test(target) ? await lic.byId(Number(target)) : await lic.byCode(target);
    if (!row) return 'الكود غير موجود.';
    const done = await lic.revoke(row.id, actor);
    return done ? `تم إلغاء الكود ${row.code}. التطبيق هيرفضه من أول فحص.` : 'الكود ملغي بالفعل.';
  }

  return BOT_HELP;
}

async function handleAdminBotMessage(msg) {
  const chatId = msg.chat && msg.chat.id;
  const reply = await licenceCommandReply(String(msg.text || ''), `bot:${chatId}`);
  await tg.sendMessage(chatId, reply);
}

app.post('/api/telegram/webhook', async (req, res, next) => {
  try {
    if (!tg.botEnabled()) return res.status(410).json({ ok: false, stopped: true });
    const expected = tg.webhookSecret();
    const got = String(req.headers['x-telegram-bot-api-secret-token'] || '');
    if (!expected || got !== expected) return res.status(401).json({ ok: false });
    res.json({ ok: true });
    const msg = req.body && (req.body.message || req.body.edited_message);
    if (!msg) return;
    const fromId = msg.from && msg.from.id;
    if (await isAdminTelegram(fromId)) {
      handleAdminBotMessage(msg).catch((err) => console.error('[bot] admin command failed:', err.message));
      return;
    }
    notifyAdminsOfTelegramMessage(req.body, 'webhook').catch((err) =>
      console.error('[bot] notify failed:', err.message)
    );
  } catch (err) {
    next(err);
  }
});

app.post('/api/admin/telegram/test', requireAdmin, async (req, res, next) => {
  try {
    const body = req.body || {};
    const orderId = String(body.order_id || '').toUpperCase();
    const order = orderId ? await db.getOrder(orderId) : (await db.listOrders({ limit: 1 }))[0];
    if (!order) return res.status(404).json({ error: 'no order to build the message from' });
    const update = {
      update_id: 0,
      message: {
        message_id: 0,
        from: {
          id: Number(order.telegram_id),
          first_name: body.first_name || 'Test Customer',
          username: body.username || 'darkornix_test',
        },
        chat: { id: Number(order.telegram_id), type: 'private' },
        date: Math.floor(Date.now() / 1000),
        text: `DarkOrnix order ${order.id}\nPlan: ${order.plan_name}\nAmount: ${Number(order.amount_egp)} EGP\nPayment: ${methodName(order.method, 'en')}\nI am sending the payment proof here.`,
      },
    };
    const result = await notifyAdminsOfTelegramMessage(update, 'admin-test');
    res.json(result);
  } catch (err) {
    next(err);
  }
});

app.get('/api/admin/telegram/status', requireAdmin, async (req, res, next) => {
  try {
    const [info, recent] = await Promise.all([tg.webhookInfo(), db.listBotNotifications(10)]);
    res.json({
      webhook_url: info && info.result ? info.result.url : null,
      pending_updates: info && info.result ? info.result.pending_update_count : null,
      last_error: info && info.result ? info.result.last_error_message || null : null,
      configured_secret: Boolean(tg.webhookSecret()),
      recent,
    });
  } catch (err) {
    next(err);
  }
});

/* ---------------- Recon bot: Telegram webhook, Python worker, state ---------------- */

const reconToken = () => (process.env.RECON_BOT_TOKEN || '').trim();
const reconPath = () => (process.env.RECON_WEBHOOK_PATH || '').trim();
const reconKey = () => (process.env.RECON_INTERNAL_KEY || '').trim();
const reconPort = () => Number(process.env.RECON_PORT || 9099);
const reconBase = () => `http://127.0.0.1:${reconPort()}`;
const reconSwitchOn = () => String(process.env.RECON_ENABLED || '') === '1';
const reconEnabled = () => Boolean(reconToken() && reconPath() && reconKey() && reconSwitchOn());

function reconSecret() {
  const t = reconToken();
  if (!t) return '';
  return crypto.createHash('sha256').update('recon-webhook:' + t).digest('hex').slice(0, 40);
}

const reconInfo = { python: '', started_at: null, restarts: 0, last_error: '' };
let reconChild = null;

function pythonVersion() {
  for (const bin of ['python3', 'python']) {
    try {
      return `${execFileSync(bin, ['-V'], { encoding: 'utf8', timeout: 5000 }).trim()} (${bin})`;
    } catch {
      /* try the next name */
    }
  }
  return 'unavailable';
}

async function ensureReconState() {
  await db.q(`CREATE TABLE IF NOT EXISTS recon_state (
    key TEXT PRIMARY KEY,
    blob BYTEA,
    updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
  )`);
}

function startReconWorker() {
  if (!reconEnabled()) {
    console.log('[recon] worker disabled: RECON_BOT_TOKEN / RECON_WEBHOOK_PATH / RECON_INTERNAL_KEY not all set');
    return;
  }
  const script = path.join(__dirname, 'recon', 'webhook.py');
  let child;
  try {
    child = spawn('python3', [script], {
      cwd: path.join(__dirname, 'recon'),
      env: {
        ...process.env,
        PYTHONUNBUFFERED: '1',
        BOT_TOKEN: reconToken(),
        ADMIN_IDS: process.env.RECON_ADMIN_IDS || '',
        DB_PATH: process.env.RECON_DB_PATH || '/tmp/recon/recon.db',
        LOG_PATH: process.env.RECON_LOG_PATH || '/tmp/recon/recon.log',
        RECON_CACHE: process.env.RECON_CACHE || '/tmp/recon/cache',
        RECON_PORT: String(reconPort()),
        RECON_INTERNAL_KEY: reconKey(),
        PLATFORM_URL: `http://127.0.0.1:${port}`,
      },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
  } catch (err) {
    reconInfo.last_error = err.message;
    console.error('[recon] spawn threw:', err.message);
    return;
  }
  reconChild = child;
  reconInfo.started_at = new Date().toISOString();
  child.stdout.on('data', (d) => process.stdout.write('[recon] ' + d.toString()));
  child.stderr.on('data', (d) => process.stderr.write('[recon] ' + d.toString()));
  child.on('error', (err) => {
    reconInfo.last_error = err.message;
    console.error('[recon] worker error:', err.message);
  });
  child.on('exit', (code, signal) => {
    reconChild = null;
    reconInfo.restarts += 1;
    console.error(`[recon] worker exited code=${code} signal=${signal}; restarting in 5s`);
    setTimeout(startReconWorker, 5000);
  });
}

async function setReconWebhook() {
  if (!reconEnabled()) return null;
  const url = `${tg.publicBaseUrl()}/api/recon/tg/${reconPath()}`;
  const body = await tg.callWith(reconToken(), 'setWebhook', {
    url,
    secret_token: reconSecret(),
    allowed_updates: ['message', 'callback_query', 'edited_message'],
    drop_pending_updates: false,
  });
  console.log(`[recon] setWebhook ${url.slice(0, 60)}… -> ${body.ok ? 'ok' : 'failed: ' + body.description}`);
  return body;
}

// Telegram -> this service -> loopback -> Python worker.
app.post('/api/recon/tg/:secret', async (req, res) => {
  // Off means off: the route refuses everything until RECON_ENABLED=1.
  if (!reconSwitchOn()) return res.status(410).json({ ok: false, stopped: true });
  const expected = reconPath();
  if (!expected || req.params.secret !== expected) return res.status(404).json({ ok: false });
  const got = String(req.headers['x-telegram-bot-api-secret-token'] || '');
  if (!reconSecret() || got !== reconSecret()) return res.status(401).json({ ok: false });
  res.json({ ok: true });
  if (!reconChild) return;
  fetch(`${reconBase()}/update`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-recon-key': reconKey() },
    body: JSON.stringify(req.body || {}),
  }).catch((err) => console.error('[recon] forward failed:', err.message));
});

app.get('/api/recon/status', async (req, res) => {
  if (String(req.headers['x-recon-key'] || '') !== reconKey()) return res.status(401).json({ ok: false });
  let worker = null;
  try {
    const r = await fetch(`${reconBase()}/health`, { signal: AbortSignal.timeout(4000) });
    worker = await r.json();
  } catch (err) {
    worker = { ok: false, error: err.message };
  }
  res.json({
    ok: true,
    enabled: reconEnabled(),
    switch: reconSwitchOn(),
    python: reconInfo.python,
    licence_bot: tg.botEnabled(),
    child: {
      running: Boolean(reconChild),
      pid: reconChild ? reconChild.pid : null,
      started_at: reconInfo.started_at,
      restarts: reconInfo.restarts,
      last_error: reconInfo.last_error,
    },
    worker,
  });
});

app.get('/api/recon/state', async (req, res, next) => {
  try {
    if (String(req.headers['x-recon-key'] || '') !== reconKey()) return res.status(401).json({ ok: false });
    const { rows } = await db.q('SELECT blob FROM recon_state WHERE key = $1', ['sqlite']);
    if (!rows.length || !rows[0].blob) return res.status(404).json({ ok: false });
    res.setHeader('Cache-Control', 'no-store');
    res.type('application/octet-stream').send(rows[0].blob);
  } catch (err) {
    next(err);
  }
});

app.put('/api/recon/state', express.raw({ type: '*/*', limit: '8mb' }), async (req, res, next) => {
  try {
    if (String(req.headers['x-recon-key'] || '') !== reconKey()) return res.status(401).json({ ok: false });
    const blob = Buffer.isBuffer(req.body) ? req.body : Buffer.alloc(0);
    if (!blob.length) return res.status(400).json({ ok: false, error: 'empty body' });
    await db.q(
      `INSERT INTO recon_state(key, blob, updated_at) VALUES ($1, $2, now())
       ON CONFLICT (key) DO UPDATE SET blob = EXCLUDED.blob, updated_at = now()`,
      ['sqlite', blob]
    );
    res.json({ ok: true, bytes: blob.length });
  } catch (err) {
    next(err);
  }
});

app.post('/api/recon/admin/cmd', async (req, res, next) => {
  try {
    if (String(req.headers['x-recon-key'] || '') !== reconKey()) return res.status(401).json({ ok: false });
    const text = String((req.body && req.body.text) || '').slice(0, 200);
    const reply = await licenceCommandReply(text, 'bot:recon');
    res.json({ ok: true, reply });
  } catch (err) {
    next(err);
  }
});

app.use((req, res) => {
  if (req.path.startsWith('/api/')) return res.status(404).json({ error: 'not found' });
  res.status(404).sendFile(path.join(__dirname, 'public/index.html'));
});

app.use((err, req, res, next) => {
  console.error('[error]', err);
  if (req.path.startsWith('/api/')) return res.status(500).json({ error: 'server error' });
  res.status(500).send('Server error');
});

const port = Number(process.env.PORT || 3000);
const server = app.listen(port, () => {
  console.log(`[darkornix] listening on ${port}`);
});

initWarm();

async function checkBotToken() {
  const token = process.env.TELEGRAM_BOT_TOKEN || '';
  if (!token) {
    console.warn('[bot] no TELEGRAM_BOT_TOKEN set: the login widget cannot be verified');
    return;
  }
  try {
    const res = await fetch(`https://api.telegram.org/bot${token}/getMe`);
    const body = await res.json();
    if (body && body.ok) {
      console.log(`[bot] token valid for @${body.result.username} (id ${body.result.id})`);
      if (botUsername() !== body.result.username) {
        console.warn(`[bot] widget is configured for @${botUsername()} but the token belongs to @${body.result.username}`);
      }
    } else {
      console.error('[bot] telegram rejected the bot token:', body && body.description);
    }
  } catch (err) {
    console.error('[bot] could not reach telegram to check the token:', err.message);
  }
}

async function initWarm() {
  for (let i = 0; i < 20; i += 1) {
    try {
      await db.initDb();
      await lic.initLicenses();
      console.log('[darkornix] database ready');
      checkBotToken();
      if (tg.botEnabled()) {
        tg.setWebhook()
          .then(() => runPendingBotSelfTest())
          .catch((err) => console.error('[bot] setWebhook failed:', err.message));
      } else {
        tg.removeWebhook().catch((err) => console.error('[bot] deleteWebhook failed:', err.message));
      }
      ensureReconState()
        .then(() => {
          reconInfo.python = pythonVersion();
          console.log('[recon] python:', reconInfo.python);
          startReconWorker();
          return setReconWebhook();
        })
        .catch((err) => console.error('[recon] init failed:', err.message));
      return;
    } catch (err) {
      console.error('[darkornix] db init failed, retrying:', err.message);
      await new Promise((r) => setTimeout(r, 3000));
    }
  }
  console.error('[darkornix] gave up initialising the database');
}

export { notifyAdminsOfTelegramMessage };
export default server;
