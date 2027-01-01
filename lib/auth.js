import crypto from 'node:crypto';

const SESSION_COOKIE = 'dorx_session';
const SESSION_TTL_SECONDS = 60 * 60 * 24 * 30; // 30 days

export function botUsername() {
  return process.env.TELEGRAM_BOT_USERNAME || 'D3RkDa7a_Bot';
}

export function adminTelegramIds() {
  return (process.env.ADMIN_TELEGRAM_IDS || '')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);
}

/**
 * Verify the payload the Telegram Login Widget hands to the browser.
 * https://core.telegram.org/widgets/login#checking-authorization
 */
export function verifyTelegramLogin(data, botToken, maxAgeSeconds = 86_400) {
  if (!data || typeof data !== 'object') return { ok: false, error: 'missing payload' };
  if (!botToken) return { ok: false, error: 'server has no bot token configured' };

  const hash = String(data.hash || '');
  if (!/^[0-9a-f]{64}$/i.test(hash)) return { ok: false, error: 'bad hash' };

  const pairs = Object.keys(data)
    .filter((k) => k !== 'hash' && k !== 'signature' && data[k] !== undefined && data[k] !== null && data[k] !== '')
    .sort()
    .map((k) => `${k}=${data[k]}`);

  const checkString = pairs.join('\n');
  const secretKey = crypto.createHash('sha256').update(botToken).digest();
  const computed = crypto.createHmac('sha256', secretKey).update(checkString).digest('hex');

  const a = Buffer.from(computed, 'hex');
  const b = Buffer.from(hash, 'hex');
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) {
    return { ok: false, error: 'signature mismatch' };
  }

  const authDate = Number(data.auth_date);
  if (!Number.isFinite(authDate)) return { ok: false, error: 'missing auth_date' };
  const ageSeconds = Math.floor(Date.now() / 1000) - authDate;
  if (ageSeconds > maxAgeSeconds) return { ok: false, error: 'login expired, try again' };

  const id = Number(data.id);
  if (!Number.isFinite(id) || id <= 0) return { ok: false, error: 'bad telegram id' };

  return {
    ok: true,
    user: {
      id,
      first_name: data.first_name || null,
      last_name: data.last_name || null,
      username: data.username || null,
      photo_url: data.photo_url || null,
    },
  };
}

/* ---------- session tokens ----------
 * A session is a row in the database. The cookie only carries an opaque id and
 * an HMAC over it, so signing out (or revoking a user's sessions) really does
 * end the session instead of waiting for a stateless token to expire.
 */

function sessionSecret() {
  return process.env.SESSION_SECRET || 'dev-only-insecure-secret';
}

export function newSessionId() {
  return crypto.randomBytes(24).toString('base64url');
}

export function signSessionId(id) {
  const sig = crypto.createHmac('sha256', sessionSecret()).update(id).digest('base64url');
  return `${id}.${sig}`;
}

export function readSessionCookie(value) {
  if (!value || typeof value !== 'string') return null;
  const dot = value.lastIndexOf('.');
  if (dot <= 0) return null;
  const id = value.slice(0, dot);
  const sig = value.slice(dot + 1);
  const expected = crypto.createHmac('sha256', sessionSecret()).update(id).digest('base64url');
  const a = Buffer.from(sig);
  const b = Buffer.from(expected);
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) return null;
  return id;
}

export function parseCookies(req) {
  const header = req.headers.cookie || '';
  const out = {};
  for (const part of header.split(';')) {
    const i = part.indexOf('=');
    if (i < 0) continue;
    const key = part.slice(0, i).trim();
    const raw = part.slice(i + 1).trim();
    try {
      out[key] = decodeURIComponent(raw);
    } catch {
      out[key] = raw; // a broken cookie is just a cookie we cannot read
    }
  }
  return out;
}

export function sessionCookie(value, maxAge = SESSION_TTL_SECONDS) {
  const secure = process.env.COOKIE_INSECURE === '1' ? '' : ' Secure;';
  return `${SESSION_COOKIE}=${value}; Path=/; HttpOnly;${secure} SameSite=Lax; Max-Age=${maxAge}`;
}

export function clearSessionCookie() {
  return `${SESSION_COOKIE}=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0`;
}

export function currentSessionId(req) {
  const cookies = parseCookies(req);
  return readSessionCookie(cookies[SESSION_COOKIE]);
}

/* ---------- api credentials ---------- */

export function botApiKeyOk(req) {
  const botToken = process.env.TELEGRAM_BOT_TOKEN || '';
  const apiKey = process.env.PREMIUM_API_KEY || '';
  const header = String(req.headers['x-bot-token'] || '');
  const bearer = String(req.headers.authorization || '').replace(/^Bearer\s+/i, '');
  const queryKey = String(req.query.key || '');
  const matches = (candidate, expected) => {
    if (!candidate || !expected) return false;
    const a = Buffer.from(candidate);
    const b = Buffer.from(expected);
    return a.length === b.length && crypto.timingSafeEqual(a, b);
  };
  return matches(header, botToken) || matches(bearer, apiKey) || matches(queryKey, apiKey);
}

/** Only same-site paths may be used as a post-login destination. */
export function safeNextPath(value) {
  const raw = String(value || '');
  if (!raw.startsWith('/') || raw.startsWith('//') || raw.includes('\\')) return null;
  if (/[\u0000-\u001f]/.test(raw)) return null;
  return raw;
}


/* ---------- api keys ---------- */

export const API_SCOPES = ['premium:read', 'orders:read', 'premium:write'];

export function newApiKeyToken() {
  return `dk_${crypto.randomBytes(24).toString('base64url')}`;
}

export function hashApiKey(raw) {
  return crypto.createHash('sha256').update(String(raw)).digest('hex');
}

export function apiKeyFromRequest(req) {
  const header = String(req.headers.authorization || '');
  const bearer = header.replace(/^Bearer\s+/i, '').trim();
  if (bearer) return bearer;
  return String(req.headers['x-api-key'] || '').trim();
}
