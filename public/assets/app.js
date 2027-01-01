/* DarkOrnix platform client. Small on purpose: every action is a plain
   fetch against /api and then a reload or a redirect. */

const $ = (sel, root = document) => root.querySelector(sel);
const $$ = (sel, root = document) => [...root.querySelectorAll(sel)];

async function api(path, { method = 'GET', body } = {}) {
  const res = await fetch(path, {
    method,
    credentials: 'same-origin',
    headers: body ? { 'Content-Type': 'application/json' } : undefined,
    body: body ? JSON.stringify(body) : undefined,
  });
  let data = null;
  try {
    data = await res.json();
  } catch {
    data = null;
  }
  if (!res.ok) throw new Error((data && data.error) || `request failed (${res.status})`);
  return data;
}

/* ---------- telegram login ---------- */

window.onTelegramAuth = async function onTelegramAuth(user) {
  const err = $('[data-login-error]');
  try {
    const data = await api('/api/auth/telegram', { method: 'POST', body: { user } });
    const next = new URLSearchParams(location.search).get('next') || '';
    const sameSite = next.startsWith('/') && !next.startsWith('//') && !next.includes('\\');
    location.href = sameSite ? next : data.redirect || '/account';
  } catch (e) {
    if (err) {
      err.hidden = false;
      err.textContent = e.message;
    }
  }
};

(function watchWidget() {
  const holder = $('.tg-login');
  if (!holder) return;
  setTimeout(() => {
    const iframe = holder.querySelector('iframe');
    const hint = $('[data-login-hint]');
    if (!iframe && hint) hint.hidden = false;
  }, 5000);
})();

/* ---------- buy flow ---------- */

(function buyFlow() {
  const modal = $('[data-modal]');
  if (!modal) return;
  const form = $('[data-buy-form]', modal);
  const errorBox = $('[data-buy-error]', modal);

  const open = (planId) => {
    form.plan_id.value = planId;
    modal.hidden = false;
    if (errorBox) errorBox.hidden = true;
  };
  const close = () => {
    modal.hidden = true;
  };

  $$('[data-buy]').forEach((btn) => btn.addEventListener('click', () => open(btn.dataset.buy)));
  $$('[data-modal-close]', modal).forEach((b) => b.addEventListener('click', close));
  modal.addEventListener('click', (e) => {
    if (e.target === modal) close();
  });

  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    const submit = form.querySelector('button[type=submit]');
    submit.disabled = true;
    try {
      const data = await api('/api/orders', {
        method: 'POST',
        body: { plan_id: form.plan_id.value, method: form.method.value },
      });
      location.href = data.redirect;
    } catch (err) {
      if (errorBox) {
        errorBox.hidden = false;
        errorBox.textContent =
          err.message === 'method_not_configured'
            ? 'That payment method is not set up yet. Pick another one, or message support.'
            : err.message;
      }
      submit.disabled = false;
    }
  });
})();

/* ---------- proof upload ---------- */

(function proofUpload() {
  const form = $('[data-proof-form]');
  if (!form) return;
  const errBox = $('[data-proof-error]', form);
  const okBox = $('[data-proof-ok]', form);

  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    const file = form.proof.files[0];
    if (!file) return;
    const submit = form.querySelector('button[type=submit]');
    submit.disabled = true;
    if (errBox) errBox.hidden = true;
    try {
      const data = await new Promise((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => resolve(String(reader.result).split(',')[1] || '');
        reader.onerror = () => reject(new Error('could not read the file'));
        reader.readAsDataURL(file);
      });
      await api(`/api/orders/${form.dataset.order}/proof`, {
        method: 'POST',
        body: { filename: file.name, mime: file.type, data },
      });
      if (okBox) {
        okBox.hidden = false;
        okBox.textContent = 'Proof received. Reloading…';
      }
      setTimeout(() => location.reload(), 900);
    } catch (err) {
      if (errBox) {
        errBox.hidden = false;
        errBox.textContent = err.message;
      }
      submit.disabled = false;
    }
  });
})();

/* ---------- admin: approve / reject ---------- */

(function decideFlow() {
  const panel = $('[data-decide-panel]');
  if (!panel) return;
  const title = $('[data-decide-title]', panel);
  const note = $('[data-decide-note]', panel);
  const confirmBtn = $('[data-decide-confirm]', panel);
  const cancelBtn = $('[data-decide-cancel]', panel);
  let current = null;

  $$('[data-decide]').forEach((btn) =>
    btn.addEventListener('click', () => {
      current = { order: btn.dataset.order, action: btn.dataset.decide };
      title.textContent = `${btn.dataset.decide === 'approve' ? 'Approve' : 'Reject'} ${btn.dataset.order}`;
      confirmBtn.textContent = btn.dataset.decide === 'approve' ? 'Approve' : 'Reject';
      note.value = '';
      panel.hidden = false;
      panel.scrollIntoView({ behavior: 'smooth', block: 'center' });
      note.focus();
    })
  );

  cancelBtn.addEventListener('click', () => {
    panel.hidden = true;
    current = null;
  });

  confirmBtn.addEventListener('click', async () => {
    if (!current) return;
    confirmBtn.disabled = true;
    try {
      await api(`/api/admin/orders/${current.order}/decision`, {
        method: 'POST',
        body: { action: current.action, note: note.value },
      });
      location.reload();
    } catch (err) {
      confirmBtn.disabled = false;
      alert(err.message);
    }
  });
})();

/* ---------- admin: premium days ---------- */

(function grantFlow() {
  $$('[data-grant-form]').forEach((form) => {
    const send = async (mode) => {
      const days = Number(form.days.value);
      const tg = form.dataset.tg;
      try {
        const data = await api(`/api/admin/users/${tg}/premium`, { method: 'POST', body: { days, mode } });
        const cell = form.closest('tr').children[2];
        if (cell) {
          cell.innerHTML = data.premium
            ? `<span class="badge badge--approved">${new Date(data.premium_until).toLocaleDateString()}</span><div class="muted small">${data.days_left} days left</div>`
            : '<span class="muted">Not active</span>';
        }
      } catch (err) {
        alert(err.message);
      }
    };
    form.addEventListener('submit', (e) => {
      e.preventDefault();
      send('extend');
    });
    const setBtn = form.querySelector('[data-mode=set]');
    if (setBtn) setBtn.addEventListener('click', () => send('set'));
  });
})();

/* ---------- admin: plans + settings ---------- */

(function adminForms() {
  $$('[data-plan-form]').forEach((form) => {
    form.addEventListener('submit', async (e) => {
      e.preventDefault();
      const ok = $('[data-plan-ok]', form);
      const isNew = form.dataset.plan === '__new__';
      const planId = isNew ? (form.new_id.value || '').trim() : form.dataset.plan;
      if (!planId) {
        alert('Plan ID is required');
        return;
      }
      try {
        await api(`/api/admin/plans/${encodeURIComponent(planId)}`, {
          method: 'POST',
          body: {
            name_en: form.name_en.value || planId,
            name_ar: form.name_ar.value || form.name_en.value || planId,
            days: Number(form.days.value),
            price_egp: Number(form.price_egp.value),
            files_limit: Number(form.files_limit.value),
            file_mb: Number(form.file_mb.value),
            autorestart: form.autorestart ? form.autorestart.checked : true,
            sort_order: form.sort_order ? Number(form.sort_order.value) : 0,
            active: form.active ? form.active.checked : true,
          },
        });
        if (isNew) {
          location.reload();
          return;
        }
        if (ok) {
          ok.hidden = false;
          setTimeout(() => (ok.hidden = true), 2000);
        }
      } catch (err) {
        alert(err.message);
      }
    });
  });

  const keyForm = $('[data-key-form]');
  if (keyForm) {
    keyForm.addEventListener('submit', async (e) => {
      e.preventDefault();
      try {
        const data = await api('/api/admin/keys', {
          method: 'POST',
          body: { name: keyForm.name.value, scope: keyForm.scope.value },
        });
        const box = $('[data-key-once]');
        const token = $('[data-key-token]');
        if (box && token) {
          token.textContent = data.token;
          box.hidden = false;
        }
        keyForm.reset();
      } catch (err) {
        alert(err.message);
      }
    });
  }

  $$('[data-revoke-key]').forEach((btn) =>
    btn.addEventListener('click', async () => {
      if (!confirm('Revoke this key? Calls with it will fail immediately.')) return;
      try {
        await api(`/api/admin/keys/${btn.dataset.revokeKey}/revoke`, { method: 'POST' });
        location.reload();
      } catch (err) {
        alert(err.message);
      }
    })
  );

  const settingsForm = $('[data-settings-form]');
  if (settingsForm) {
    settingsForm.addEventListener('submit', async (e) => {
      e.preventDefault();
      const ok = $('[data-settings-ok]', settingsForm);
      const body = {};
      $$('input, textarea, select', settingsForm).forEach((el) => {
        if (el.name) body[el.name] = el.value;
      });
      try {
        await api('/api/admin/settings', { method: 'POST', body });
        if (ok) {
          ok.hidden = false;
          setTimeout(() => (ok.hidden = true), 2000);
        }
      } catch (err) {
        alert(err.message);
      }
    });
  }
})();

/* ---------- copy to clipboard ---------- */

$$('[data-copyable]').forEach((el) =>
  el.addEventListener('click', async () => {
    try {
      await navigator.clipboard.writeText(el.textContent.trim());
      const old = el.textContent;
      el.textContent = 'copied';
      setTimeout(() => (el.textContent = old), 900);
    } catch {
      /* clipboard blocked, no harm */
    }
  })
);

/* ---------- admin: Rasid license codes ---------- */

(function licenseAdmin() {
  $$('[data-lic-approve]').forEach((btn) =>
    btn.addEventListener('click', async () => {
      const days = prompt('Duration in days, empty for lifetime:', '30');
      if (days === null) return;
      btn.disabled = true;
      try {
        const r = await api(`/api/admin/licenses/${btn.dataset.licApprove}/approve`, {
          method: 'POST',
          body: { days: days === '' ? null : Number(days) },
        });
        if (r.sent && !r.sent.ok) alert('Code created but Telegram did not deliver it: ' + (r.sent.error || 'unknown'));
        location.reload();
      } catch (err) {
        btn.disabled = false;
        alert(err.message);
      }
    })
  );

  $$('[data-lic-revoke]').forEach((btn) =>
    btn.addEventListener('click', async () => {
      if (!confirm('Revoke this code? The app will be refused at its next check.')) return;
      try {
        await api(`/api/admin/licenses/${btn.dataset.licRevoke}/revoke`, { method: 'POST' });
        location.reload();
      } catch (err) {
        alert(err.message);
      }
    })
  );

  $$('[data-lic-quick]').forEach((btn) =>
    btn.addEventListener('click', () => {
      const form = $('[data-lic-form]');
      if (!form) return;
      const days = form.querySelector('[name="days"]');
      if (days) days.value = btn.dataset.licQuick === 'life' ? '' : btn.dataset.licQuick;
      form.requestSubmit();
    })
  );

  const form = $('[data-lic-form]');
  if (form)
    form.addEventListener('submit', async (e) => {
      e.preventDefault();
      const f = new FormData(form);
      const btn = form.querySelector('button');
      btn.disabled = true;
      try {
        const r = await api('/api/admin/licenses', {
          method: 'POST',
          body: {
            telegram_id: f.get('telegram_id') ? Number(f.get('telegram_id')) : null,
            days: f.get('days') === '' ? null : Number(f.get('days')),
            note: f.get('note') || '',
          },
        });
        if (r.sent && !r.sent.ok) alert('Code created but Telegram did not deliver it: ' + (r.sent.error || 'unknown'));
        location.reload();
      } catch (err) {
        btn.disabled = false;
        alert(err.message);
      }
    });
})();
