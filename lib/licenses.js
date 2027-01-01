/**
 * Rasid license server.
 *
 * A license row is the whole truth: code, product, duration, owner, device,
 * status. Nothing is trusted from the app except the code it activates with and
 * the token we signed for it. Revoking bumps token_version, so every token that
 * was already handed out stops verifying at once.
 */

import crypto from 'node:crypto';
import { q } from './db.js';

const ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'; // no 0/O/1/I

const SCHEMA = `
CREATE TABLE IF NOT EXISTS products (
  id TEXT PRIMARY KEY,
  name_en TEXT NOT NULL,
  name_ar TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS licenses (
  id BIGSERIAL PRIMARY KEY,
  code TEXT UNIQUE,
  product_id TEXT NOT NULL DEFAULT 'rasid',
  days INTEGER,
  telegram_id BIGINT,
  first_name TEXT,
  username TEXT,
  device_id TEXT,
  device_name TEXT,
  status TEXT NOT NULL DEFAULT 'pending',
  token_version INTEGER NOT NULL DEFAULT 1,
  note TEXT,
  issued_by TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  issued_at TIMESTAMPTZ,
  activated_at TIMESTAMPTZ,
  expires_at TIMESTAMPTZ,
  revoked_at TIMESTAMPTZ,
  revoked_by TEXT
);

CREATE INDEX IF NOT EXISTS licenses_status_idx ON licenses (status, created_at DESC);
CREATE INDEX IF NOT EXISTS licenses_telegram_idx ON licenses (telegram_id);
CREATE INDEX IF NOT EXISTS licenses_device_idx ON licenses (device_id);

CREATE TABLE IF NOT EXISTS reports (
  id TEXT PRIMARY KEY,
  license_id BIGINT REFERENCES licenses(id) ON DELETE SET NULL,
  product_id TEXT NOT NULL DEFAULT 'rasid',
  title TEXT,
  html TEXT NOT NULL,
  views INTEGER NOT NULL DEFAULT 0,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS reports_time_idx ON reports (created_at DESC);
`;

export async function initLicenses() {
  await q(SCHEMA);
  await q(
    `INSERT INTO products (id, name_en, name_ar) VALUES ('rasid', 'Rasid', 'راصد')
     ON CONFLICT (id) DO NOTHING`
  );
}

function secret() {
  return process.env.LICENSE_SECRET || process.env.SESSION_SECRET || 'dev-only-change-me';
}

export function newCode() {
  const pick = (n) =>
    Array.from(crypto.randomBytes(n))
      .map((b) => ALPHABET[b % ALPHABET.length])
      .join('');
  return `RSID-${pick(4)}-${pick(4)}-${pick(4)}`;
}

export function normalizeCode(raw) {
  return String(raw || '')
    .toUpperCase()
    .replace(/[^A-Z0-9]/g, '')
    .replace(/^RSID/, 'RSID-')
    .replace(/^(RSID-[A-Z0-9]{4})([A-Z0-9]{4})([A-Z0-9]{4})$/, '$1-$2-$3');
}

/* ---------- tokens ---------- */

const b64 = (buf) => Buffer.from(buf).toString('base64url');

export function signToken(payload) {
  const body = b64(JSON.stringify(payload));
  const mac = crypto.createHmac('sha256', secret()).update(body).digest('base64url');
  return `${body}.${mac}`;
}

export function readToken(token) {
  const [body, mac] = String(token || '').split('.');
  if (!body || !mac) return null;
  const expected = crypto.createHmac('sha256', secret()).update(body).digest('base64url');
  const a = Buffer.from(mac);
  const b = Buffer.from(expected);
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) return null;
  try {
    return JSON.parse(Buffer.from(body, 'base64url').toString('utf8'));
  } catch {
    return null;
  }
}

/* ---------- rows ---------- */

export async function createPending({ productId = 'rasid', telegramId, firstName, username, note }) {
  const { rows } = await q(
    `INSERT INTO licenses (product_id, telegram_id, first_name, username, note, status, issued_by)
     VALUES ($1,$2,$3,$4,$5,'pending','bot') RETURNING *`,
    [productId, telegramId || null, firstName || null, username || null, note || null]
  );
  return rows[0];
}

export async function pendingFor(telegramId, productId = 'rasid') {
  const { rows } = await q(
    `SELECT * FROM licenses WHERE telegram_id = $1 AND product_id = $2 AND status = 'pending'
     ORDER BY created_at DESC LIMIT 1`,
    [telegramId, productId]
  );
  return rows[0] || null;
}

export async function issue(id, { days = null, issuedBy = 'admin' } = {}) {
  for (let attempt = 0; attempt < 5; attempt += 1) {
    const code = newCode();
    try {
      const { rows } = await q(
        `UPDATE licenses SET code = $2, days = $3, status = 'issued', issued_at = now(),
                issued_by = $4, token_version = token_version + 1
         WHERE id = $1 AND status IN ('pending','issued') RETURNING *`,
        [id, code, days, issuedBy]
      );
      return rows[0] || null;
    } catch (err) {
      if (!/duplicate key/i.test(err.message)) throw err;
    }
  }
  throw new Error('could not allocate a unique code');
}

export async function createIssued({ days = null, telegramId = null, note = '', issuedBy = 'admin', firstName = null, username = null }) {
  const { rows } = await q(
    `INSERT INTO licenses (product_id, telegram_id, first_name, username, note, status, issued_by)
     VALUES ('rasid',$1,$2,$3,$4,'pending',$5) RETURNING *`,
    [telegramId, firstName, username, note, issuedBy]
  );
  return issue(rows[0].id, { days, issuedBy });
}

export async function byCode(code) {
  const { rows } = await q(`SELECT * FROM licenses WHERE code = $1`, [normalizeCode(code)]);
  return rows[0] || null;
}

export async function byId(id) {
  const { rows } = await q(`SELECT * FROM licenses WHERE id = $1`, [id]);
  return rows[0] || null;
}

export async function list(limit = 200) {
  const { rows } = await q(
    `SELECT * FROM licenses ORDER BY created_at DESC LIMIT $1`,
    [limit]
  );
  return rows;
}

export async function counts() {
  const { rows } = await q(`SELECT status, count(*)::int AS n FROM licenses GROUP BY status`);
  const out = { pending: 0, issued: 0, active: 0, revoked: 0, expired: 0 };
  for (const r of rows) out[r.status] = r.n;
  return out;
}

export async function revoke(id, by = 'admin') {
  const { rows } = await q(
    `UPDATE licenses SET status = 'revoked', revoked_at = now(), revoked_by = $2,
            token_version = token_version + 1
     WHERE id = $1 AND status <> 'revoked' RETURNING *`,
    [id, by]
  );
  return rows[0] || null;
}

const isExpired = (row) => Boolean(row.expires_at && new Date(row.expires_at).getTime() <= Date.now());

export function publicState(row) {
  if (!row) return { valid: false, reason: 'unknown' };
  if (row.status === 'revoked') return { valid: false, reason: 'revoked' };
  if (isExpired(row)) return { valid: false, reason: 'expired' };
  if (row.status !== 'active' && row.status !== 'issued') return { valid: false, reason: 'inactive' };
  return { valid: true, reason: 'ok' };
}

/* ---------- activate / verify ---------- */

export async function activate({ code, deviceId, deviceName }) {
  const row = await byCode(code);
  if (!row) return { ok: false, status: 404, error: 'code not found' };
  if (row.status === 'pending') return { ok: false, status: 409, error: 'this code has not been issued yet' };
  if (row.status === 'revoked') return { ok: false, status: 403, error: 'code revoked' };
  if (isExpired(row)) return { ok: false, status: 403, error: 'code expired' };
  if (row.device_id && row.device_id !== deviceId) {
    return { ok: false, status: 409, error: 'code already activated on another device' };
  }

  const { rows } = await q(
    `UPDATE licenses
        SET device_id = COALESCE(device_id, $2),
            device_name = COALESCE(device_name, $3),
            status = 'active',
            activated_at = COALESCE(activated_at, now()),
            expires_at = CASE WHEN $4::int IS NULL THEN NULL
                              ELSE COALESCE(expires_at, now() + ($4::int || ' days')::interval) END
      WHERE id = $1 RETURNING *`,
    [row.id, deviceId, deviceName || null, row.days]
  );
  const fresh = rows[0];
  const token = signToken({
    lid: String(fresh.id),
    p: fresh.product_id,
    dev: deviceId,
    ver: fresh.token_version,
    exp: fresh.expires_at ? Math.floor(new Date(fresh.expires_at).getTime() / 1000) : null,
    iat: Math.floor(Date.now() / 1000),
  });
  return { ok: true, license: fresh, token };
}

export async function verify(token, deviceId) {
  const payload = readToken(token);
  if (!payload) return { valid: false, reason: 'bad token' };
  const row = await byId(payload.lid);
  const state = publicState(row);
  if (!state.valid) return { valid: false, reason: state.reason };
  if (Number(payload.ver) !== Number(row.token_version)) return { valid: false, reason: 'token revoked' };
  if (deviceId && payload.dev !== deviceId) return { valid: false, reason: 'device mismatch' };
  if (payload.exp && payload.exp * 1000 <= Date.now()) return { valid: false, reason: 'expired' };
  return {
    valid: true,
    license_id: String(row.id),
    product: row.product_id,
    plan: row.days ? `${row.days} days` : 'lifetime',
    device_id: row.device_id,
    expires_at: row.expires_at,
  };
}

/* ---------- reports ---------- */

export async function saveReport({ licenseId, productId = 'rasid', title, html }) {
  const id = crypto.randomBytes(9).toString('base64url');
  await q(
    `INSERT INTO reports (id, license_id, product_id, title, html) VALUES ($1,$2,$3,$4,$5)`,
    [id, licenseId || null, productId, String(title || '').slice(0, 200), html]
  );
  return id;
}

export async function getReport(id) {
  const { rows } = await q(`SELECT * FROM reports WHERE id = $1`, [id]);
  if (!rows[0]) return null;
  await q(`UPDATE reports SET views = views + 1 WHERE id = $1`, [id]);
  return rows[0];
}

/**
 * Reports are produced by the phone app, so the server treats their HTML as
 * untrusted: scripts, frames, event handlers and javascript: URLs are removed
 * before a report is ever shown to a browser.
 */
export function sanitizeReportHtml(input) {
  let html = String(input || '');
  html = html.replace(/<\s*(script|iframe|object|embed|link|meta|base|form)\b[\s\S]*?<\s*\/\s*\1\s*>/gi, '');
  html = html.replace(/<\s*(script|iframe|object|embed|link|meta|base|form)\b[^>]*\/?>/gi, '');
  html = html.replace(/\son[a-z]+\s*=\s*("[^"]*"|'[^']*'|[^\s>]+)/gi, '');
  html = html.replace(/(href|src)\s*=\s*("|')\s*javascript:[^"']*\2/gi, '$1="#"');
  html = html.replace(/<style\b[\s\S]*?<\/style>/gi, '');
  return html.slice(0, 2_000_000);
}
