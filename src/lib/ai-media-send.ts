/**
 * AI-DECIDED MEDIA SENDING — the capability the sales AI never had.
 *
 * Before this module the AI could only ever *suggest* an attachment: `suggestMediaForMessage()`
 * wrote `suggestedMediaId` onto the conversation and the ONLY consumer was a thumbnail in the
 * dashboard chat panel that a human had to click. That is fine on a staffed day shift and useless
 * at 3am — which is exactly when the AI kept writing "أبعتلك النموذج دلوقتي؟" for a file it had no
 * code path to deliver. Customers asked for a sample 33 times in the last 100 conversations.
 *
 * Contract with the model (enforced by the prompt, not by types):
 *   The reply TEXT must stand on its own and must never claim a file was already sent.
 *   `attachMedia` is a best-effort request. If nothing resolves we send the text alone and the
 *   customer is never promised something that does not arrive.
 *
 * Everything here is best-effort: a resolution miss or a send failure returns null and the caller
 * carries on with plain text. Media must never be able to break a reply.
 */

import { listMediaLibrary, type MediaLibraryItem } from './media-library';

/** What the model may ask for. Keep in sync with the `attachMedia` enum in whatsapp-ai.ts. */
export type AiMediaKind = 'sample_cv' | 'price_list' | 'cv_template_pdf';

/**
 * Tag vocabulary used to find each kind in the library. Matching is deliberately generous —
 * the library is populated by hand from the dashboard, so tags are inconsistent Arabic/English.
 */
const KIND_TAGS: Record<AiMediaKind, string[]> = {
  sample_cv: ['نموذج', 'نماذج', 'عينة', 'مثال', 'sample', 'cv', 'سيرة', 'ats'],
  price_list: ['اسعار', 'أسعار', 'سعر', 'باقات', 'باقة', 'price', 'pricing', 'packages', 'عروض'],
  cv_template_pdf: ['نموذج', 'قالب', 'template', 'pdf', 'سيرة'],
};

/** Arabic/English text is normalized before tag comparison so ة/ه and أ/ا don't cause misses. */
function norm(s: string): string {
  return s
    .toLowerCase()
    .replace(/[ً-ٰٟ]/g, '')
    .replace(/[أإآ]/g, 'ا')
    .replace(/ة/g, 'ه')
    .replace(/ى/g, 'ي')
    .trim();
}

/**
 * SERVICE FAMILIES — mutually-exclusive product lines. When the client's message names one
 * (Europass, Gulf, LinkedIn…), a sample from a DIFFERENT line is worse than no boost: a client
 * who asked to see Europass and received an ATS sample concludes we didn't listen. Members are
 * matched after norm(), so spelling variants collapse.
 */
const SERVICE_FAMILIES: { id: string; keys: string[] }[] = [
  { id: 'europass', keys: ['europass', 'اوروبي', 'يوروباس', 'يوروبas'] },
  { id: 'gulf', keys: ['gulf', 'خليج', 'خليجي', 'مزدوج', 'السعوديه', 'سعودي', 'الامارات', 'قطر', 'الكويت', 'عمان', 'البحرين'] },
  { id: 'linkedin', keys: ['linkedin', 'لينكد', 'بروفايل', 'profile'] },
  { id: 'standard', keys: ['standard', 'ستاندرد', 'بالصوره', 'بصوره', 'الوان', 'ملون'] },
];
/** Language preference is a modifier, not an exclusive family (a Gulf sample IS bilingual). */
const ENGLISH_KEYS = ['انجليزي', 'english', 'بالانجليزي', 'انجلش'];

function familiesIn(normText: string): Set<string> {
  const out = new Set<string>();
  for (const f of SERVICE_FAMILIES) if (f.keys.some((k) => normText.includes(norm(k)))) out.add(f.id);
  return out;
}

function isImage(item: MediaLibraryItem): boolean {
  return (item.mimeType || '').startsWith('image/');
}
function isPdf(item: MediaLibraryItem): boolean {
  return (item.mimeType || '') === 'application/pdf';
}

/**
 * Pick the best library item for what the model asked for.
 *
 * Scoring: kind tags are the baseline, the client's industry is a strong bonus (an accountant
 * should get an accounting sample, not whatever was uploaded last), and the wrong file type is
 * rejected outright. Returns null when nothing scores — the caller then sends text only.
 */
export async function resolveAiMedia(
  kind: AiMediaKind,
  opts: { industry?: string; brandScope?: string; requestHint?: string } = {},
): Promise<MediaLibraryItem | null> {
  try {
    const items = await listMediaLibrary(opts.brandScope || 'global');
    if (items.length === 0) return null;

    const kindTags = KIND_TAGS[kind].map(norm);
    const industryWords = norm(opts.industry || '')
      .split(/[^\p{L}]+/u)
      .filter((w) => w.length > 2);

    // What the CLIENT actually asked for — the strongest signal we have. Without it, a client
    // who asked for Europass scored every CV-tagged item equally and usually got an ATS sample.
    const hint = norm(opts.requestHint || '');
    const wantedFamilies = familiesIn(hint);
    const wantsEnglish = ENGLISH_KEYS.some((k) => hint.includes(norm(k)));

    let best: { item: MediaLibraryItem; score: number } | null = null;
    for (const item of items) {
      // Type gate: a PDF is not a sample image, and an image is not the PDF template.
      if (kind === 'cv_template_pdf' && !isPdf(item)) continue;
      if ((kind === 'sample_cv' || kind === 'price_list') && !isImage(item)) continue;

      const haystack = norm([item.name, ...(item.tags || [])].join(' '));
      let score = 0;
      for (const t of kindTags) if (haystack.includes(t)) score += 2;
      // Industry match is what makes the sample feel hand-picked rather than generic.
      for (const w of industryWords) if (haystack.includes(w)) score += 5;

      // Service-family alignment (sample_cv only — the price list has no families).
      if (kind === 'sample_cv') {
        const itemFamilies = familiesIn(haystack);
        for (const f of wantedFamilies) {
          if (itemFamilies.has(f)) score += 8;                 // asked-for line → strong boost
          else if (itemFamilies.size > 0) score -= 6;          // a DIFFERENT exclusive line → worse than generic
        }
        // No family asked → prefer the generic ATS default over specialty lines, so a plain
        // "وريني شغلكم" doesn't randomly return the LinkedIn or Europass artwork.
        if (wantedFamilies.size === 0 && itemFamilies.size > 0) score -= 2;
        if (wantsEnglish && (haystack.includes('انجليزي') || haystack.includes('english'))) score += 4;
      }

      if (score > 0 && (!best || score > best.score)) best = { item, score };
    }
    return best?.item ?? null;
  } catch (err) {
    console.warn('[ai-media] resolve failed', err);
    return null;
  }
}

export interface AiMediaSendResult {
  waMessageId: string;
  item: MediaLibraryItem;
  type: 'image' | 'document';
}

/**
 * Send a resolved library item on the OFFICIAL Meta channel.
 * Uses the by-URL senders (the library already stores a public R2 url), so no upload round-trip.
 */
export async function sendAiMediaOfficial(
  waId: string,
  item: MediaLibraryItem,
  caption?: string,
): Promise<AiMediaSendResult | null> {
  try {
    const { sendImageMessage, sendDocumentMessage } = await import('./whatsapp-api');
    if (isImage(item)) {
      const waMessageId = await sendImageMessage(waId, item.r2Url, caption);
      return { waMessageId, item, type: 'image' };
    }
    const waMessageId = await sendDocumentMessage(waId, item.r2Url, item.name, caption);
    return { waMessageId, item, type: 'document' };
  } catch (err) {
    console.warn('[ai-media] official send failed', err);
    return null;
  }
}

/** Send a resolved library item on a WAHA gateway session. */
export async function sendAiMediaGateway(
  session: string,
  phone: string,
  item: MediaLibraryItem,
  caption?: string,
): Promise<AiMediaSendResult | null> {
  try {
    const { sendWahaMedia } = await import('./gateway/waha-client');
    const type: 'image' | 'document' = isImage(item) ? 'image' : 'document';
    const waMessageId = await sendWahaMedia(
      session, phone, type, item.r2Url, item.name, item.mimeType, caption,
    );
    if (!waMessageId) return null;
    return { waMessageId, item, type };
  } catch (err) {
    console.warn('[ai-media] gateway send failed', err);
    return null;
  }
}
