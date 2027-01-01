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

/* ---------- signed session cookie ---------- */

function sessionSecret() {
  return process.env.SESSION_SECRET || 'dev-only-insecure-secret';
}

function b64url(buf) {
  return Buffer.from(buf).toString('base64url');
}

export function createSessionToken(telegramId) {
  const body = b64url(
    JSON.stringify({ t: Number(telegramId), exp: Math.floor(Date.now() / 1000) + SESSION_TTL_SECONDS })
  );
  const sig = crypto.createHmac('sha256', sessionSecret()).update(body).digest('base64url');
  return `${body}.${sig}`;
}

export function readSessionToken(token) {
  if (!token || typeof token !== 'string' || !token.includes('.')) return null;
  const [body, sig] = token.split('.');
  const expected = crypto.createHmac('sha256', sessionSecret()).update(body).digest('base64url');
  const a = Buffer.from(sig || '');
  const b = Buffer.from(expected);
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) return null;
  let payload;
  try {
    payload = JSON.parse(Buffer.from(body, 'base64url').toString('utf8'));
  } catch {
    return null;
  }
  if (!payload || !payload.t || payload.exp * 1000 < Date.now()) return null;
  return payload;
}

export function parseCookies(req) {
  const header = req.headers.cookie || '';
  const out = {};
  for (const part of header.split(';')) {
    const i = part.indexOf('=');
    if (i < 0) continue;
    out[part.slice(0, i).trim()] = decodeURIComponent(part.slice(i + 1).trim());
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

export function sessionFromRequest(req) {
  const cookies = parseCookies(req);
  return readSessionToken(cookies[SESSION_COOKIE]);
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
