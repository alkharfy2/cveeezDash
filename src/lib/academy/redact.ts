// PII redaction for academy personas — SERVER ONLY.
// The trainee sees the REAL transcript (internal training, owner-approved), but the
// LLM grader only ever receives the redacted copy → no customer PII leaves to Google.

const FAKE_NAMES = [
  'أحمد سمير', 'منى خالد', 'كريم فؤاد', 'سارة حسن', 'محمود عادل', 'دينا رأفت',
  'عمر ياسر', 'هبة صلاح', 'طارق منير', 'ريهام فتحي', 'يوسف جمال', 'نورا سعيد',
  'محمد لطفي', 'إيمان رضا', 'خالد نبيل', 'مروة عصام', 'أمير حلمي', 'رنا وليد',
];

function hash(seed: string): number {
  let h = 0;
  for (let i = 0; i < seed.length; i++) h = (h * 31 + seed.charCodeAt(i)) >>> 0;
  return h;
}

export function stableFakeName(seed: string): string {
  return FAKE_NAMES[hash(seed) % FAKE_NAMES.length];
}

export function fakePhone(seed: string): string {
  const suffix = String(hash(seed) % 100000000).padStart(8, '0');
  return '010' + suffix; // fake Egyptian-format number
}

export function marketFromPhone(phone?: string): string {
  const p = (phone || '').replace(/\s|-/g, '');
  if (/^(\+?966|00966|0?5\d)/.test(p)) return 'SA';
  return 'EG';
}

/** Normalize Arabic-Indic (٠-٩) + Persian (۰-۹) digits to ASCII so numeric matchers work. */
function normalizeDigits(t: string): string {
  return t
    .replace(/[٠-٩]/g, (d) => String(d.charCodeAt(0) - 0x0660))
    .replace(/[۰-۹]/g, (d) => String(d.charCodeAt(0) - 0x06F0));
}

/** Swap the client's name/phone with stable fakes, then strip emails/IDs/links/other phones.
 * The redacted copy is the ONLY thing any LLM (AI customer + grader) ever receives. */
export function redactText(text: string, realName?: string, realPhone?: string): string {
  // Normalize digits FIRST so Arabic-Indic phone numbers/IDs are caught (was a real PII leak).
  let t = normalizeDigits(text || '');

  // Client name: full name AND each name-part >= 3 chars (partial names used to leak).
  if (realName && realName.trim().length >= 2) {
    const fake = stableFakeName(realName);
    const full = realName.trim();
    t = t.split(full).join(fake);
    for (const part of full.split(/\s+/)) {
      if (part.length >= 3) t = t.split(part).join(fake);
    }
  }

  // Client phone: exact string + its bare-digit form.
  if (realPhone) {
    const digits = normalizeDigits(realPhone).replace(/\D/g, '');
    if (digits.length >= 6) {
      t = t.split(realPhone).join(fakePhone(realPhone));
      t = t.split(digits).join(fakePhone(realPhone));
    }
  }

  // National ID (14 digits) — BEFORE the generic phone matcher.
  t = t.replace(/\b\d{14}\b/g, '[رقم قومي]');
  // Emails + URLs.
  t = t.replace(/[\w.+-]+@[\w-]+\.[\w.-]+/g, '[بريد]');
  t = t.replace(/https?:\/\/\S+/g, '[رابط]');
  // Any remaining phone-like run: optional country code + 8-13 more digits (spaces/dashes ok).
  // Covers Egyptian, Gulf (+966 / 05x), and spaced numbers — not short prices/years.
  t = t.replace(/(?:\+?\d{1,4}[\s-]?)?\d(?:[\s-]?\d){7,12}/g, (m) => fakePhone(m));
  return t;
}
