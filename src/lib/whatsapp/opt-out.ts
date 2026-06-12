// Single source of truth for marketing opt-out (unsubscribe) detection on an
// inbound WhatsApp text. Used by BOTH the webhook fast-path (which sends the
// confirmation + suppresses broadcasts/follow-ups) and the webhook route (which
// tells the AI to skip the message). Keep them in sync via this one function.
//
// Deliberately STRICT: it must only fire when the message is UNAMBIGUOUSLY an
// opt-out — a bare keyword as the WHOLE message (WhatsApp's "reply STOP"
// convention) or an explicit opt-out phrase. Conversational use of common words
// like "إلغاء" / "وقف" / "ألغي" inside a sentence (e.g. "عايز ألغي التعديل",
// "وقف التحويل", "ممكن إلغاء الموعد") must NOT unsubscribe the client.

/** Normalize Arabic/English text: lowercase, strip tashkeel, unify alef/ya,
 *  drop punctuation & emoji, collapse whitespace. */
function normalizeOptOutText(text: string): string {
  return (text || '')
    .toLowerCase()
    .replace(/\p{M}/gu, '')             // strip combining marks (Arabic tashkeel)
    .replace(/[أإآ]/g, 'ا')             // normalize alef variants → ا
    .replace(/ى/g, 'ي')                 // normalize alef maqsura → ي
    .replace(/[^\p{L}\p{N}\s]/gu, ' ')  // drop punctuation / emoji
    .replace(/\s+/g, ' ')
    .trim();
}

// Single words: opt out ONLY when the entire message is exactly this word.
const OPT_OUT_EXACT = ['stop', 'unsubscribe', 'الغاء', 'الغي', 'ايقاف', 'وقف'];

// Phrases: unambiguous even inside a longer message.
const OPT_OUT_PHRASES = [
  'الغاء الاشتراك', 'وقف الرسائل', 'ايقاف الرسائل',
  'مش عايز رسائل', 'مش عاوز رسائل', 'لا اريد رسائل', 'بطلوا رسائل',
  'stop messages', 'stop sending', 'unsubscribe me',
];

/** True only when an inbound text is unambiguously a marketing opt-out. */
export function isOptOutMessage(text: string): boolean {
  const normalized = normalizeOptOutText(text);
  if (!normalized) return false;
  return OPT_OUT_EXACT.includes(normalized) || OPT_OUT_PHRASES.some((p) => normalized.includes(p));
}
