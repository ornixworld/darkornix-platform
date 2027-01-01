import crypto from 'node:crypto';
import pg from 'pg';

const { Pool } = pg;

const connectionString = process.env.DATABASE_URL || '';
const wantsSsl =
  /neon\.tech|supabase|sslmode=require/i.test(connectionString) &&
  !/sslmode=disable/i.test(connectionString);

export const pool = new Pool({
  connectionString,
  ssl: wantsSsl ? { rejectUnauthorized: false } : undefined,
  max: Number(process.env.PG_POOL_MAX || 5),
  idleTimeoutMillis: 30_000,
  connectionTimeoutMillis: 10_000,
});

pool.on('error', (err) => {
  console.error('[db] idle client error', err.message);
});

export const q = (text, params = []) => pool.query(text, params);

const SCHEMA = `
CREATE TABLE IF NOT EXISTS users (
  id BIGSERIAL PRIMARY KEY,
  telegram_id BIGINT UNIQUE NOT NULL,
  username TEXT,
  first_name TEXT,
  last_name TEXT,
  photo_url TEXT,
  language TEXT DEFAULT 'en',
  is_admin BOOLEAN NOT NULL DEFAULT FALSE,
  premium_until TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  last_login_at TIMESTAMPTZ
);

CREATE TABLE IF NOT EXISTS plans (
  id TEXT PRIMARY KEY,
  name_en TEXT NOT NULL,
  name_ar TEXT NOT NULL,
  days INTEGER NOT NULL,
  price_egp NUMERIC(10,2) NOT NULL,
  active BOOLEAN NOT NULL DEFAULT TRUE,
  sort_order INTEGER NOT NULL DEFAULT 0,
  note_en TEXT,
  note_ar TEXT,
  files_limit INTEGER NOT NULL DEFAULT 10,
  file_mb INTEGER NOT NULL DEFAULT 200,
  autorestart BOOLEAN NOT NULL DEFAULT TRUE
);

ALTER TABLE plans ADD COLUMN IF NOT EXISTS files_limit INTEGER NOT NULL DEFAULT 10;
ALTER TABLE plans ADD COLUMN IF NOT EXISTS file_mb INTEGER NOT NULL DEFAULT 200;
ALTER TABLE plans ADD COLUMN IF NOT EXISTS autorestart BOOLEAN NOT NULL DEFAULT TRUE;

CREATE TABLE IF NOT EXISTS orders (
  id TEXT PRIMARY KEY,
  user_id BIGINT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  telegram_id BIGINT NOT NULL,
  plan_id TEXT NOT NULL,
  plan_name TEXT NOT NULL,
  days INTEGER NOT NULL,
  amount_egp NUMERIC(10,2) NOT NULL,
  method TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'awaiting_payment',
  customer_ref TEXT,
  admin_note TEXT,
  decided_by BIGINT,
  decided_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS orders_status_idx ON orders (status, created_at DESC);
CREATE INDEX IF NOT EXISTS orders_user_idx ON orders (telegram_id, created_at DESC);

CREATE TABLE IF NOT EXISTS order_proofs (
  order_id TEXT PRIMARY KEY REFERENCES orders(id) ON DELETE CASCADE,
  filename TEXT,
  mime TEXT,
  bytes BYTEA NOT NULL,
  uploaded_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS order_events (
  id BIGSERIAL PRIMARY KEY,
  order_id TEXT NOT NULL REFERENCES orders(id) ON DELETE CASCADE,
  actor TEXT NOT NULL,
  kind TEXT NOT NULL,
  detail TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS settings (
  key TEXT PRIMARY KEY,
  value TEXT
);

CREATE TABLE IF NOT EXISTS sessions (
  id TEXT PRIMARY KEY,
  telegram_id BIGINT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  last_seen_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  expires_at TIMESTAMPTZ NOT NULL,
  revoked_at TIMESTAMPTZ
);

CREATE TABLE IF NOT EXISTS api_keys (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  scope TEXT NOT NULL,
  prefix TEXT NOT NULL,
  hash TEXT NOT NULL UNIQUE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  created_by BIGINT,
  last_used_at TIMESTAMPTZ,
  revoked_at TIMESTAMPTZ
);

CREATE TABLE IF NOT EXISTS api_requests (
  id BIGSERIAL PRIMARY KEY,
  key_id TEXT,
  key_name TEXT,
  endpoint TEXT NOT NULL,
  method TEXT NOT NULL,
  status INTEGER NOT NULL,
  ms INTEGER NOT NULL,
  ip TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS api_requests_time_idx ON api_requests (created_at DESC);

CREATE TABLE IF NOT EXISTS bot_notifications (
  id BIGSERIAL PRIMARY KEY,
  order_id TEXT,
  chat_id TEXT NOT NULL,
  message_id BIGINT,
  body TEXT NOT NULL,
  source TEXT NOT NULL DEFAULT 'webhook',
  error TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS bot_notifications_time_idx ON bot_notifications (created_at DESC);
CREATE INDEX IF NOT EXISTS sessions_user_idx ON sessions (telegram_id);
CREATE INDEX IF NOT EXISTS sessions_expiry_idx ON sessions (expires_at);
`;

const SEED_PLANS = [
  ['premium_30', 'Premium · 30 days', 'بريميوم · 30 يوم', 30, 150.0, 1,
    'Auto-restart always on, 10 hosted files, 200 MB per file.',
    'إعادة التشغيل التلقائي دائماً، 10 ملفات، 200 ميجابايت لكل ملف.'],
  ['premium_90', 'Premium · 90 days', 'بريميوم · 90 يوم', 90, 400.0, 2,
    'Three months of Premium, cheaper than renewing monthly.',
    'ثلاثة أشهر من بريميوم، أرخص من التجديد الشهري.'],
];

const SEED_SETTINGS = {
  vodafone_number: '',
  vodafone_name: '',
  instapay_handle: '',
  instapay_name: '',
  support_url: 'https://t.me/DarkOrnix',
  bot_url: 'https://t.me/D3RkDa7a_Bot',
  payment_note_en: 'Send the exact amount, then upload a screenshot of the transfer. Your days start as soon as it is approved.',
  payment_note_ar: 'أرسل المبلغ بالضبط، ثم ارفع صورة التحويل. تبدأ أيامك بمجرد الموافقة.',
  currency: 'EGP',
  free_files: '3',
  free_file_mb: '50',
  free_referrals: '3',
  hero_title_en: '',
  hero_title_ar: '',
  hero_sub_en: '',
  hero_sub_ar: '',
};

export async function initDb() {
  await q(SCHEMA);
  for (const p of SEED_PLANS) {
    await q(
      `INSERT INTO plans (id, name_en, name_ar, days, price_egp, sort_order, note_en, note_ar)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8) ON CONFLICT (id) DO NOTHING`,
      p
    );
  }
  for (const [key, value] of Object.entries(SEED_SETTINGS)) {
    await q(`INSERT INTO settings (key, value) VALUES ($1,$2) ON CONFLICT (key) DO NOTHING`, [key, value]);
  }
  const admins = (process.env.ADMIN_TELEGRAM_IDS || '')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);
  if (admins.length) {
    await q(`UPDATE users SET is_admin = TRUE WHERE telegram_id = ANY($1::bigint[])`, [admins]);
  }
}

/* ---------- users ---------- */

export async function upsertUser(tg) {
  const { rows } = await q(
    `INSERT INTO users (telegram_id, username, first_name, last_name, photo_url, last_login_at)
     VALUES ($1,$2,$3,$4,$5, now())
     ON CONFLICT (telegram_id) DO UPDATE SET
       username = COALESCE(EXCLUDED.username, users.username),
       first_name = COALESCE(EXCLUDED.first_name, users.first_name),
       last_name = COALESCE(EXCLUDED.last_name, users.last_name),
       photo_url = COALESCE(EXCLUDED.photo_url, users.photo_url),
       last_login_at = now()
     RETURNING *`,
    [tg.id, tg.username || null, tg.first_name || null, tg.last_name || null, tg.photo_url || null]
  );
  const user = rows[0];
  const admins = (process.env.ADMIN_TELEGRAM_IDS || '')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);
  if (admins.includes(String(user.telegram_id)) && !user.is_admin) {
    const upd = await q(`UPDATE users SET is_admin = TRUE WHERE id = $1 RETURNING *`, [user.id]);
    return upd.rows[0];
  }
  return user;
}

export async function getUserByTelegramId(telegramId) {
  const { rows } = await q(`SELECT * FROM users WHERE telegram_id = $1`, [telegramId]);
  return rows[0] || null;
}

export async function getUserById(id) {
  const { rows } = await q(`SELECT * FROM users WHERE id = $1`, [id]);
  return rows[0] || null;
}

export async function searchUsers(term, limit = 30) {
  const like = `%${String(term || '').replace(/[%_]/g, '')}%`;
  const { rows } = await q(
    `SELECT * FROM users
     WHERE CAST(telegram_id AS TEXT) ILIKE $1 OR COALESCE(username,'') ILIKE $1
        OR COALESCE(first_name,'') ILIKE $1 OR COALESCE(last_name,'') ILIKE $1
     ORDER BY COALESCE(premium_until, to_timestamp(0)) DESC, last_login_at DESC NULLS LAST
     LIMIT $2`,
    [like, limit]
  );
  return rows;
}

export async function recentUsers(limit = 30) {
  const { rows } = await q(`SELECT * FROM users ORDER BY last_login_at DESC NULLS LAST LIMIT $1`, [limit]);
  return rows;
}

export async function setPremium(telegramId, days, mode = 'extend') {
  const base = mode === 'set' ? 'now()' : 'GREATEST(COALESCE(premium_until, now()), now())';
  const { rows } = await q(
    `UPDATE users SET premium_until = ${base} + ($2 || ' days')::interval
     WHERE telegram_id = $1 RETURNING *`,
    [telegramId, String(days)]
  );
  return rows[0] || null;
}

export async function clearPremium(telegramId) {
  const { rows } = await q(
    `UPDATE users SET premium_until = NULL WHERE telegram_id = $1 RETURNING *`,
    [telegramId]
  );
  return rows[0] || null;
}

/* ---------- plans ---------- */

export async function listPlans(activeOnly = true) {
  const { rows } = await q(
    `SELECT * FROM plans ${activeOnly ? 'WHERE active = TRUE' : ''} ORDER BY sort_order, days`
  );
  return rows;
}

export async function upsertPlan(p) {
  const { rows } = await q(
    `INSERT INTO plans (id, name_en, name_ar, days, price_egp, active, sort_order, note_en, note_ar,
                        files_limit, file_mb, autorestart)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12)
     ON CONFLICT (id) DO UPDATE SET
       name_en = EXCLUDED.name_en, name_ar = EXCLUDED.name_ar, days = EXCLUDED.days,
       price_egp = EXCLUDED.price_egp, active = EXCLUDED.active,
       sort_order = EXCLUDED.sort_order, note_en = EXCLUDED.note_en, note_ar = EXCLUDED.note_ar,
       files_limit = EXCLUDED.files_limit, file_mb = EXCLUDED.file_mb, autorestart = EXCLUDED.autorestart
     RETURNING *`,
    [p.id, p.name_en, p.name_ar, p.days, p.price_egp, p.active !== false, p.sort_order || 0,
     p.note_en || null, p.note_ar || null,
     Number(p.files_limit) || 10, Number(p.file_mb) || 200, p.autorestart !== false]
  );
  return rows[0];
}

/* ---------- settings ---------- */

export async function getSettings() {
  const { rows } = await q(`SELECT key, value FROM settings`);
  const out = {};
  for (const r of rows) out[r.key] = r.value;
  return out;
}

export async function setSetting(key, value) {
  await q(
    `INSERT INTO settings (key, value) VALUES ($1,$2)
     ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value`,
    [key, value == null ? '' : String(value)]
  );
}

/* ---------- orders ---------- */

const ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';

export function newOrderId() {
  const bytes = crypto.randomBytes(8);
  let s = '';
  for (let i = 0; i < 6; i += 1) s += ALPHABET[bytes[i] % ALPHABET.length];
  return `DX-${s}`;
}

/* ---------- api keys ---------- */

export async function createApiKeyRow({ id, name, scope, prefix, hash, createdBy }) {
  const { rows } = await q(
    `INSERT INTO api_keys (id, name, scope, prefix, hash, created_by)
     VALUES ($1,$2,$3,$4,$5,$6) RETURNING *`,
    [id, name, scope, prefix, hash, createdBy || null]
  );
  return rows[0];
}

export async function listApiKeys() {
  const { rows } = await q(`SELECT * FROM api_keys ORDER BY created_at DESC`);
  return rows;
}

export async function findApiKeyByHash(hash) {
  const { rows } = await q(
    `SELECT * FROM api_keys WHERE hash = $1 AND revoked_at IS NULL`,
    [hash]
  );
  return rows[0] || null;
}

export async function touchApiKey(id) {
  await q(`UPDATE api_keys SET last_used_at = now() WHERE id = $1`, [id]);
}

export async function revokeApiKey(id) {
  const { rows } = await q(
    `UPDATE api_keys SET revoked_at = now() WHERE id = $1 RETURNING *`,
    [id]
  );
  return rows[0] || null;
}

export async function logApiRequest({ keyId, keyName, endpoint, method, status, ms, ip }) {
  await q(
    `INSERT INTO api_requests (key_id, key_name, endpoint, method, status, ms, ip)
     VALUES ($1,$2,$3,$4,$5,$6,$7)`,
    [keyId || null, keyName || null, endpoint, method, status, ms, ip || null]
  );
}

export async function recentApiRequests(limit = 50) {
  const { rows } = await q(`SELECT * FROM api_requests ORDER BY created_at DESC LIMIT $1`, [limit]);
  return rows;
}

/* ---------- sessions ---------- */

export async function createSessionRow(id, telegramId, ttlSeconds) {
  await q(
    `INSERT INTO sessions (id, telegram_id, expires_at)
     VALUES ($1, $2, now() + ($3 || ' seconds')::interval)`,
    [id, telegramId, String(ttlSeconds)]
  );
}

export async function getSessionRow(id) {
  const { rows } = await q(
    `SELECT * FROM sessions WHERE id = $1 AND revoked_at IS NULL AND expires_at > now()`,
    [id]
  );
  if (!rows[0]) return null;
  q(`UPDATE sessions SET last_seen_at = now() WHERE id = $1`, [id]).catch(() => {});
  return rows[0];
}

export async function revokeSession(id) {
  await q(`UPDATE sessions SET revoked_at = now() WHERE id = $1 AND revoked_at IS NULL`, [id]);
}

export async function revokeAllSessions(telegramId) {
  await q(`UPDATE sessions SET revoked_at = now() WHERE telegram_id = $1 AND revoked_at IS NULL`, [telegramId]);
}

export async function purgeExpiredSessions() {
  await q(`DELETE FROM sessions WHERE expires_at < now() - interval '7 days'`);
}

export async function createOrder({ user, plan, method, customerRef }) {
  const id = newOrderId();
  const { rows } = await q(
    `INSERT INTO orders (id, user_id, telegram_id, plan_id, plan_name, days, amount_egp, method, customer_ref)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9) RETURNING *`,
    [id, user.id, user.telegram_id, plan.id, plan.name_en, plan.days, plan.price_egp, method, customerRef || null]
  );
  await addEvent(id, 'user', 'created', `method=${method}`);
  return rows[0];
}

export async function getOrder(id) {
  const { rows } = await q(`SELECT * FROM orders WHERE id = $1`, [id]);
  return rows[0] || null;
}

export async function listOrders({ status, limit = 100, telegramId } = {}) {
  const params = [];
  const where = [];
  if (status && status !== 'all') {
    params.push(status);
    where.push(`status = $${params.length}`);
  }
  if (telegramId) {
    params.push(telegramId);
    where.push(`telegram_id = $${params.length}`);
  }
  params.push(limit);
  const { rows } = await q(
    `SELECT orders.*, EXISTS (SELECT 1 FROM order_proofs p WHERE p.order_id = orders.id) AS has_proof
     FROM orders ${where.length ? 'WHERE ' + where.join(' AND ') : ''}
     ORDER BY created_at DESC LIMIT $${params.length}`,
    params
  );
  return rows;
}

export async function orderCounts() {
  const { rows } = await q(
    `SELECT status, count(*)::int AS n FROM orders GROUP BY status`
  );
  const out = { awaiting_payment: 0, proof_submitted: 0, approved: 0, rejected: 0, cancelled: 0 };
  for (const r of rows) out[r.status] = r.n;
  return out;
}

export async function saveProof(orderId, { filename, mime, bytes }) {
  await q(
    `INSERT INTO order_proofs (order_id, filename, mime, bytes) VALUES ($1,$2,$3,$4)
     ON CONFLICT (order_id) DO UPDATE SET filename = EXCLUDED.filename, mime = EXCLUDED.mime,
       bytes = EXCLUDED.bytes, uploaded_at = now()`,
    [orderId, filename || 'proof', mime || 'application/octet-stream', bytes]
  );
  await q(
    `UPDATE orders SET status = 'proof_submitted', updated_at = now()
     WHERE id = $1 AND status IN ('awaiting_payment','rejected')`,
    [orderId]
  );
  await addEvent(orderId, 'user', 'proof_uploaded', filename || '');
}

export async function getProof(orderId) {
  const { rows } = await q(`SELECT * FROM order_proofs WHERE order_id = $1`, [orderId]);
  return rows[0] || null;
}

export async function decideOrder(orderId, action, adminTelegramId, note) {
  const status = action === 'approve' ? 'approved' : 'rejected';
  const { rows } = await q(
    `UPDATE orders SET status = $2, admin_note = $3, decided_by = $4, decided_at = now(), updated_at = now()
     WHERE id = $1 RETURNING *`,
    [orderId, status, note || null, adminTelegramId]
  );
  return rows[0] || null;
}

export async function addEvent(orderId, actor, kind, detail) {
  await q(`INSERT INTO order_events (order_id, actor, kind, detail) VALUES ($1,$2,$3,$4)`, [
    orderId,
    actor,
    kind,
    detail || null,
  ]);
}

export async function listEvents(orderId) {
  const { rows } = await q(
    `SELECT * FROM order_events WHERE order_id = $1 ORDER BY created_at ASC`,
    [orderId]
  );
  return rows;
}

/* ---------- bot notifications ---------- */
export async function addBotNotification({ orderId, chatId, messageId, body, source, error }) {
  await q(
    `INSERT INTO bot_notifications (order_id, chat_id, message_id, body, source, error)
     VALUES ($1,$2,$3,$4,$5,$6)`,
    [orderId || null, String(chatId), messageId || null, body, source || 'webhook', error || null]
  );
}

export async function listBotNotifications(limit = 20) {
  const { rows } = await q(
    `SELECT * FROM bot_notifications ORDER BY created_at DESC LIMIT $1`,
    [limit]
  );
  return rows;
}

export async function adminIds() {
  const { rows } = await q(`SELECT telegram_id FROM users WHERE is_admin ORDER BY telegram_id`);
  return rows.map((r) => String(r.telegram_id));
}

export async function latestOpenOrderFor(telegramId) {
  const { rows } = await q(
    `SELECT * FROM orders WHERE telegram_id = $1 AND status <> 'approved'
     ORDER BY created_at DESC LIMIT 1`,
    [telegramId]
  );
  return rows[0] || null;
}
