import express from 'express';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import * as db from './lib/db.js';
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
} from './lib/auth.js';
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

app.use(express.static(path.join(__dirname, 'public'), { extensions: ['html'], index: 'index.html' }));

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

app.get('/', (req, res) => res.sendFile(path.join(__dirname, 'public/index.html')));
app.get('/ar', (req, res) => res.redirect(301, '/ar/'));
app.get('/ar/', (req, res) => res.sendFile(path.join(__dirname, 'public/ar/index.html')));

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
          <li><svg aria-hidden="true"><use href="#i-check"/></svg><span><b>10</b> hosted files</span></li>
          <li><svg aria-hidden="true"><use href="#i-check"/></svg><span><b>200 MB</b> per file</span></li>
          <li><svg aria-hidden="true"><use href="#i-check"/></svg><span>Auto-restart always on</span></li>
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
        <div class="panel__head"><h2 class="app-h2">Telegram</h2></div>
        <dl class="kv">
          <dt>${esc(t(lang, 'login.as'))}</dt>
          <dd>${esc([req.user.first_name, req.user.last_name].filter(Boolean).join(' ') || '—')}${
            req.user.username ? ` <span class="muted">@${esc(req.user.username)}</span>` : ''
          }</dd>
          <dt>Telegram ID</dt>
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
          content: `<section class="section section--tight"><div class="wrap narrow"><div class="panel"><h1 class="app-h1">404</h1><p class="app-lead">Order not found.</p><a class="btn btn--ghost" href="/account">${esc(t(lang, 'nav.account'))}</a></div></div></section>`,
        })
      );
    }
    const [settings, proof, events] = await Promise.all([
      db.getSettings(),
      db.getProof(order.id),
      db.listEvents(order.id),
    ]);
    const method = methodById(order.method);
    const configured = method ? method.isConfigured(settings) : false;
    const instructions = method && configured ? method.instructions(order, settings) : [];
    const canUpload = order.status !== 'approved';

    const instr = instructions
      .map(
        (i) => `<div class="pay-row"><span>${esc(lang === 'ar' ? i.label_ar : i.label_en)}</span>
        <b class="${i.mono ? 'mono' : ''}" ${i.mono ? 'data-copyable' : ''}>${esc(i.value)}</b></div>`
      )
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

    const tab = ['orders', 'users', 'plans', 'settings'].includes(String(req.query.tab)) ? String(req.query.tab) : 'orders';
    const filter = String(req.query.status || 'open');
    const counts = await db.orderCounts();

    const statusFilter =
      filter === 'open' ? ['awaiting_payment', 'proof_submitted'] : filter === 'all' ? null : [filter];

    const [orders, users, plans, settings] = await Promise.all([
      tab === 'orders'
        ? db.listOrders({
            status: statusFilter && statusFilter.length === 1 ? statusFilter[0] : 'all',
            limit: 100,
          })
        : Promise.resolve([]),
      tab === 'users' ? (req.query.q ? db.searchUsers(req.query.q) : db.recentUsers(40)) : Promise.resolve([]),
      tab === 'plans' ? db.listPlans(false) : Promise.resolve([]),
      tab === 'settings' ? db.getSettings() : Promise.resolve({}),
    ]);

    const filteredOrders = statusFilter ? orders.filter((o) => statusFilter.includes(o.status)) : orders;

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
      <div class="form__actions"><button class="btn btn--primary btn--sm" type="submit">${esc(t(lang, 'common.save'))}</button><span class="hint hint--ok" data-settings-ok hidden>${esc(t(lang, 'common.saved'))}</span></div>
    </form>`;

    const tabs = ['orders', 'users', 'plans', 'settings']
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
        <button class="btn btn--ghost btn--sm" type="submit">${esc(t(lang, 'admin.search_users').split(' ')[0])}</button>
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

    ${tab === 'plans' ? `<div class="plan-grid">${planCards}</div>` : ''}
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
        path: '/admin',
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

/* ---------------- health + errors ---------------- */

app.get('/api/health', async (req, res) => {
  try {
    await db.q('SELECT 1');
    res.json({ ok: true, db: 'up' });
  } catch (err) {
    res.status(500).json({ ok: false, db: 'down' });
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
      console.log('[darkornix] database ready');
      checkBotToken();
      return;
    } catch (err) {
      console.error('[darkornix] db init failed, retrying:', err.message);
      await new Promise((r) => setTimeout(r, 3000));
    }
  }
  console.error('[darkornix] gave up initialising the database');
}

export default server;
