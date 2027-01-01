/**
 * Payment methods.
 *
 * Every method exposes the same three things, so the rest of the app never
 * cares which one an order used:
 *
 *   id           stable key stored on the order
 *   kind         'manual' (customer transfers, owner approves) or 'gateway'
 *   createSession(order, settings)  -> { redirect_url } | { instructions: [...] }
 *   handleCallback(req)             -> { orderId, status } | null   (gateways only)
 *
 * Adding Paymob or Fawry later means adding one object here plus its callback
 * route. Orders, proofs, admin approval and the premium API stay untouched:
 * a gateway callback just calls the same approveOrder() the admin panel calls.
 */

export const METHODS = {
  vodafone: {
    id: 'vodafone',
    kind: 'manual',
    name_en: 'Vodafone Cash',
    name_ar: 'فودافون كاش',
    icon: 'i-send',
    fields: [
      { key: 'vodafone_number', label_en: 'Vodafone Cash number', label_ar: 'رقم فودافون كاش', mono: true },
      { key: 'vodafone_name', label_en: 'Account name', label_ar: 'اسم الحساب', mono: false },
    ],
    isConfigured: (s) => Boolean((s.vodafone_number || '').trim()),
    instructions: (order, s) => [
      { key: 'number', label_en: 'Vodafone Cash number', label_ar: 'رقم فودافون كاش', value: s.vodafone_number || '', mono: true },
      ...(s.vodafone_name
        ? [{ key: 'name', label_en: 'Account name', label_ar: 'اسم الحساب', value: s.vodafone_name, mono: false }]
        : []),
      { key: 'amount', label_en: 'Exact amount', label_ar: 'المبلغ بالضبط', value: `${Number(order.amount_egp)} EGP`, mono: true },
      { key: 'reference', label_en: 'Reference to write in the transfer note', label_ar: 'المرجع في ملاحظة التحويل', value: order.id, mono: true },
    ],
  },

  instapay: {
    id: 'instapay',
    kind: 'manual',
    name_en: 'InstaPay',
    name_ar: 'إنستاباي',
    icon: 'i-arrow',
    fields: [
      { key: 'instapay_handle', label_en: 'InstaPay address', label_ar: 'عنوان إنستاباي', mono: true },
      { key: 'instapay_name', label_en: 'Account name', label_ar: 'اسم الحساب', mono: false },
    ],
    isConfigured: (s) => Boolean((s.instapay_handle || '').trim()),
    instructions: (order, s) => [
      { key: 'handle', label_en: 'InstaPay address', label_ar: 'عنوان إنستاباي', value: s.instapay_handle || '', mono: true },
      ...(s.instapay_name
        ? [{ key: 'name', label_en: 'Account name', label_ar: 'اسم الحساب', value: s.instapay_name, mono: false }]
        : []),
      { key: 'amount', label_en: 'Exact amount', label_ar: 'المبلغ بالضبط', value: `${Number(order.amount_egp)} EGP`, mono: true },
      { key: 'reference', label_en: 'Reference to write in the transfer note', label_ar: 'المرجع في ملاحظة التحويل', value: order.id, mono: true },
    ],
  },

  /**
   * Placeholder for a real card gateway (Paymob / Fawry).
   * Flip `enabled` and fill `createSession` + `handleCallback`; nothing else
   * in the codebase has to change.
   */
  paymob: {
    id: 'paymob',
    kind: 'gateway',
    enabled: false,
    name_en: 'Card (Paymob)',
    name_ar: 'بطاقة (Paymob)',
    icon: 'i-shield',
    isConfigured: () => Boolean(process.env.PAYMOB_API_KEY),
    async createSession() {
      throw new Error('Paymob is not connected yet');
    },
    async handleCallback() {
      return null;
    },
  },
};

export function publicMethods(settings) {
  return Object.values(METHODS)
    .filter((m) => m.kind === 'manual' && m.enabled !== false && m.isConfigured(settings))
    .map((m) => ({
      id: m.id,
      kind: m.kind,
      name_en: m.name_en,
      name_ar: m.name_ar,
      icon: m.icon,
      configured: m.isConfigured(settings),
    }));
}

export function methodById(id) {
  return METHODS[id] || null;
}

export function methodName(method, lang) {
  const m = METHODS[method];
  if (!m) return method;
  return lang === 'ar' ? m.name_ar : m.name_en;
}
