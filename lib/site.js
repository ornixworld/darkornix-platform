import crypto from 'node:crypto';

/**
 * Marketing sections that the owner controls from the admin panel.
 *
 * Every value falls back to the copy the site shipped with, so an empty
 * setting means "keep what the page already says" rather than "blank".
 */

const DEFAULT_FREE = {
  en: {
    name: 'Free',
    lead: 'Enough for one or two small bots while you figure things out.',
    note: 'Auto-restart is off until three friends join through your referral link.',
    cta: 'Start on Free',
    files: (n) => `<b>${n}</b> hosted files`,
    size: (mb) => `<b>${mb} MB</b> per file`,
    restart: (n) => `Auto-restart unlocked at <b>${n}</b> referrals`,
    extra: 'Logs, status and file controls',
  },
  ar: {
    name: 'مجاني',
    lead: 'يكفي لبوت أو اثنين صغيرين وأنت تجرب.',
    note: 'التشغيل التلقائي متوقف حتى ينضم ثلاثة أصدقاء عبر رابط الإحالة الخاص بك.',
    cta: 'ابدأ مجانًا',
    files: (n) => `<b>${n}</b> ملفات مستضافة`,
    size: (mb) => `<b>${mb} ميجا</b> لكل ملف`,
    restart: (n) => `التشغيل التلقائي يُفتح بـ<b>${n}</b> إحالات`,
    extra: 'السجلات والحالة والتحكم في الملفات',
  },
};

const DEFAULT_OWNER = {
  en: {
    name: 'Owner',
    lead: 'The account that runs the host. Not a tier you buy.',
    note: 'Admins get the same rights as the owner account.',
    cta: 'Contact the owner',
    items: [
      '<b>Unlimited</b> files',
      'No file size limit',
      'Admin commands: recover, restart all, restart bot',
      'Upload review queue',
    ],
  },
  ar: {
    name: 'المالك',
    lead: 'الحساب الذي يدير السيرفر. ليست باقة تُشترى.',
    note: 'المشرفون لديهم نفس صلاحيات حساب المالك.',
    cta: 'تواصل مع المالك',
    items: [
      'ملفات <b>بلا حد</b>',
      'بلا حد لحجم الملف',
      'أوامر الإدارة: الاستعادة، إعادة تشغيل الكل، إعادة تشغيل البوت',
      'قائمة مراجعة الملفات المرفوعة',
    ],
  },
};

const PLAN_COPY = {
  en: {
    files: (n) => `<b>${n}</b> hosted files`,
    size: (mb) => `<b>${mb} MB</b> per file`,
    restart: 'Auto-restart always on',
    everything: 'Everything in Free',
    cta: 'Get Premium',
    note: 'Pay with Vodafone Cash or InstaPay. The owner approves it by hand and your days start the same moment.',
  },
  ar: {
    files: (n) => `<b>${n}</b> ملفات مستضافة`,
    size: (mb) => `<b>${mb} ميجا</b> لكل ملف`,
    restart: 'التشغيل التلقائي دائمًا مفعّل',
    everything: 'كل ما في الباقة المجانية',
    cta: 'اطلب بريميوم',
    note: 'ادفع بفودافون كاش أو إنستاباي. يوافق المالك بنفسه وتبدأ أيامك في اللحظة نفسها.',
  },
};

const num = (v, fallback) => {
  const n = Number(v);
  return Number.isFinite(n) && n > 0 ? n : fallback;
};

const check = '<svg aria-hidden="true"><use href="#i-check"/></svg>';

export function renderTiers({ lang, plans, settings, botUrl }) {
  const l = lang === 'ar' ? 'ar' : 'en';
  const f = DEFAULT_FREE[l];
  const o = DEFAULT_OWNER[l];
  const p = PLAN_COPY[l];
  const freeFiles = num(settings.free_files, 3);
  const freeMb = num(settings.free_file_mb, 50);
  const freeRef = num(settings.free_referrals, 3);

  const freeCard = `<article class="tier tier--free">
          <div class="tier__name"><i aria-hidden="true"></i>${f.name}</div>
          <p class="tier__lead">${f.lead}</p>
          <ul>
            <li>${check}<span>${f.files(freeFiles)}</span></li>
            <li>${check}<span>${f.size(freeMb)}</span></li>
            <li>${check}<span>${f.restart(freeRef)}</span></li>
            <li>${check}<span>${f.extra}</span></li>
          </ul>
          <a class="btn btn--ghost" href="${botUrl}" rel="noopener">${f.cta}</a>
          <p class="tier__note">${f.note}</p>
        </article>`;

  const planCards = plans
    .map((plan) => {
      const name = l === 'ar' ? plan.name_ar : plan.name_en;
      const note = (l === 'ar' ? plan.note_ar : plan.note_en) || p.note;
      return `<article class="tier tier--premium">
          <div class="tier__name"><i aria-hidden="true"></i>${name}</div>
          <p class="tier__lead">${note}</p>
          <div class="price"><b>${Number(plan.price_egp)} ${l === 'ar' ? 'ج.م' : 'EGP'}</b><span>${
            l === 'ar' ? `${plan.days} يوم بريميوم` : `${plan.days} days of Premium`
          }</span></div>
          <ul>
            <li>${check}<span>${p.files(plan.files_limit)}</span></li>
            <li>${check}<span>${p.size(plan.file_mb)}</span></li>
            <li>${check}<span>${plan.autorestart ? p.restart : p.everything}</span></li>
            <li>${check}<span>${p.everything}</span></li>
          </ul>
          <a class="btn btn--primary" href="/plans">${p.cta}</a>
        </article>`;
    })
    .join('\n        ');

  const ownerCard = `<article class="tier tier--owner">
          <div class="tier__name"><i aria-hidden="true"></i>${o.name}</div>
          <p class="tier__lead">${o.lead}</p>
          <ul>
            ${o.items.map((item) => `<li>${check}<span>${item}</span></li>`).join('\n            ')}
          </ul>
          <a class="btn btn--ghost" href="${settings.support_url || 'https://t.me/DarkOrnix'}" rel="noopener">${o.cta}</a>
          <p class="tier__note">${o.note}</p>
        </article>`;

  return `<div class="tiers">
        ${freeCard}

        ${planCards}

        ${ownerCard}
      </div>`;
}

/**
 * Replace the tiers block, the hero headline/subline and the support links in a
 * static marketing page with the owner's current settings.
 */
export function applySiteSettings(html, { lang, plans, settings, botUrl }) {
  let out = html;

  const tiers = renderTiers({ lang, plans, settings, botUrl });
  const tiersStart = out.indexOf('<div class="tiers">');
  if (tiersStart !== -1) {
    // find the matching close of the tiers container by counting <div>/</div>
    let depth = 0;
    let i = tiersStart;
    let end = -1;
    while (i < out.length) {
      const open = out.indexOf('<div', i);
      const close = out.indexOf('</div>', i);
      if (close === -1) break;
      if (open !== -1 && open < close) {
        depth += 1;
        i = open + 4;
      } else {
        depth -= 1;
        i = close + 6;
        if (depth === 0) {
          end = i;
          break;
        }
      }
    }
    if (end !== -1) out = out.slice(0, tiersStart) + tiers + out.slice(end);
  }

  const title = lang === 'ar' ? settings.hero_title_ar : settings.hero_title_en;
  if (title && title.trim()) {
    const lines = title
      .split('\n')
      .map((line, idx) => (idx === 2 ? `<span class="line-3">${escapeHtml(line)}</span>` : `<span>${escapeHtml(line)}</span>`))
      .join(' ');
    out = out.replace(/(<h1[^>]*>)[\s\S]*?(<\/h1>)/, `$1${lines}$2`);
  }

  const sub = lang === 'ar' ? settings.hero_sub_ar : settings.hero_sub_en;
  if (sub && sub.trim()) {
    out = out.replace(/(<p class="hero__sub"[^>]*>)[\s\S]*?(<\/p>)/, `$1${escapeHtml(sub)}$2`);
  }

  return out;
}

export function escapeHtml(value) {
  return String(value ?? '').replace(/[&<>"']/g, (c) => ({
    '&': '&amp;',
    '<': '&lt;',
    '>': '&gt;',
    '"': '&quot;',
    "'": '&#39;',
  })[c]);
}
