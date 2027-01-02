// Telegram Bot API calls for the platform itself: webhook registration and
// admin notifications when a customer messages the bot about an order.

import crypto from 'node:crypto';

const token = () => process.env.TELEGRAM_BOT_TOKEN || '';

export function webhookSecret() {
  const t = token();
  if (!t) return '';
  return crypto.createHash('sha256').update('darkornix-webhook:' + t).digest('hex').slice(0, 40);
}

export function publicBaseUrl() {
  const explicit = process.env.PUBLIC_BASE_URL || '';
  if (explicit) return explicit.replace(/\/$/, '');
  const render = process.env.RENDER_EXTERNAL_URL || '';
  if (render) return render.replace(/\/$/, '');
  return 'https://darkornix-platform.onrender.com';
}

export async function call(method, payload) {
  const t = token();
  if (!t) return { ok: false, description: 'no bot token configured' };
  try {
    const res = await fetch(`https://api.telegram.org/bot${t}/${method}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(payload || {}),
    });
    const body = await res.json().catch(() => ({}));
    return body;
  } catch (err) {
    return { ok: false, description: err.message };
  }
}

export function botEnabled() {
  return String(process.env.TELEGRAM_BOT_ENABLED || '') === '1';
}

export async function removeWebhook() {
  const body = await call('deleteWebhook', { drop_pending_updates: true });
  const info = await webhookInfo();
  const url = info && info.result ? info.result.url : '';
  console.log(`[bot] deleteWebhook -> ${body.ok ? 'ok' : 'failed: ' + body.description}; webhook url now "${url || '(none)'}"`);
  return { body, url };
}

export async function setWebhook() {
  const url = `${publicBaseUrl()}/api/telegram/webhook`;
  const secret = webhookSecret();
  const body = await call('setWebhook', {
    url,
    secret_token: secret,
    allowed_updates: ['message', 'edited_message'],
    drop_pending_updates: false,
  });
  console.log(`[bot] setWebhook ${url} -> ${body.ok ? 'ok' : 'failed: ' + body.description}`);
  return body;
}

export async function webhookInfo() {
  return call('getWebhookInfo', {});
}

export async function sendMessage(chatId, text) {
  return call('sendMessage', {
    chat_id: chatId,
    text,
    disable_web_page_preview: true,
  });
}

export async function getFile(fileId) {
  return call('getFile', { file_id: fileId });
}

export async function downloadFile(filePath) {
  const t = token();
  if (!t || !filePath) return null;
  try {
    const res = await fetch(`https://api.telegram.org/file/bot${t}/${filePath}`);
    if (!res.ok) return null;
    const buf = Buffer.from(await res.arrayBuffer());
    return buf.length ? buf : null;
  } catch {
    return null;
  }
}

export async function sendPhoto(chatId, fileId, caption) {
  return call('sendPhoto', { chat_id: chatId, photo: fileId, caption: String(caption || '').slice(0, 1024) });
}

export async function sendDocument(chatId, fileId, caption) {
  return call('sendDocument', { chat_id: chatId, document: fileId, caption: String(caption || '').slice(0, 1024) });
}

// Generic calls with an explicit token, for a second bot that shares this
// service (the recon bot) instead of the platform's own token.
export async function callWith(botToken, method, payload) {
  if (!botToken) return { ok: false, description: 'no bot token configured' };
  try {
    const res = await fetch(`https://api.telegram.org/bot${botToken}/${method}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(payload || {}),
    });
    return await res.json().catch(() => ({}));
  } catch (err) {
    return { ok: false, description: err.message };
  }
}
