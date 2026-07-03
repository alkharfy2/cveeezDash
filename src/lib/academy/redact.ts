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

/** Swap the client's name/phone with stable fakes, then strip emails/IDs/links/other phones. */
export function redactText(text: string, realName?: string, realPhone?: string): string {
  let t = text || '';
  if (realName && realName.trim().length >= 2) t = t.split(realName).join(stableFakeName(realName));
  if (realPhone && realPhone.trim().length >= 6) t = t.split(realPhone).join(fakePhone(realPhone));
  // Any Egyptian-style mobile left in the text
  t = t.replace(/(\+?20|00?20)?\s?0?1[0125]\d{8}/g, (m) => fakePhone(m));
  // Emails
  t = t.replace(/[\w.+-]+@[\w-]+\.[\w.-]+/g, '[بريد]');
  // National ID (14 digits)
  t = t.replace(/\b\d{14}\b/g, '[رقم قومي]');
  // URLs
  t = t.replace(/https?:\/\/\S+/g, '[رابط]');
  return t;
}
