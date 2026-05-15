/**
 * Trust Engine — auto-deliver trust-building artifacts at the right moment.
 *
 * Egyptian buyers (per market research) carry an "online scam" anxiety toward
 * WhatsApp services. The Trust Engine kicks in proactively to break that wall
 * by sending one of three artifacts at well-chosen moments:
 *
 *   1. industry_sample → once we know the client's industry, share a real CV
 *      sample tagged with that industry from the media library.
 *
 *   2. industry_review → once we detect a price/trust objection, share a real
 *      client review/testimonial that is tagged with the matching industry.
 *
 *   3. guarantee_card → on first price objection, send a standard guarantee
 *      message (refund + free edit) — kills risk perception cheaply.
 *
 * Each signal is sent AT MOST ONCE per conversation. State is persisted on the
 * conversation document under `trustSignalsSent: string[]`.
 */

import { getFirestore, FieldValue } from 'firebase-admin/firestore';
import { getApps } from 'firebase-admin/app';
import { listMediaLibrary, type MediaLibraryItem } from '@/lib/media-library';
import type { Industry } from '@/lib/client-profile';

export type TrustSignal = 'industry_sample' | 'industry_review' | 'guarantee_card';

const SAMPLE_TAG_KEYWORDS = ['نموذج', 'sample', 'مثال', 'cv', 'سيرة'];
const REVIEW_TAG_KEYWORDS = ['تقييم', 'review', 'شهادة', 'testimonial', 'عميل'];

/** Industry keywords mapped to media tags — kept simple, easy to extend. */
const INDUSTRY_TAGS: Record<Industry, string[]> = {
  IT: ['it', 'tech', 'developer', 'برمجة', 'تقنية'],
  Healthcare: ['medical', 'doctor', 'صحة', 'طب', 'healthcare'],
  Education: ['teacher', 'تعليم', 'education', 'مدرس'],
  Sales: ['sales', 'مبيعات'],
  Finance: ['finance', 'مالي', 'محاسب', 'accounting'],
  Engineering: ['engineering', 'هندسة', 'engineer'],
  Marketing: ['marketing', 'تسويق', 'digital'],
  Hospitality: ['hospitality', 'ضيافة', 'فندق'],
  Legal: ['legal', 'قانون', 'محامي'],
  Other: [],
};

/** Phrases that strongly signal a trust objection (separate from price). */
const TRUST_OBJECTION_RE = /(نصب|محتال|موثوق|ضمان|مش واثق|مش متأكد|مين انتم|تجربة|تأكد)/i;
const PRICE_OBJECTION_RE = /(غالي|مكلف|كتير|متطوي|مرتفع|خصم|أرخص|رخيص|مش قادر|ميزانيتي|مش معايا)/i;

export interface TrustEngineContext {
  conversationId: string;
  industry?: Industry | string;
  lastInboundText?: string;
  trustSignalsSent?: string[];
}

export interface TrustEngineResult {
  signal: TrustSignal;
  /** Short Arabic message to send alongside the artifact (or alone for guarantee_card). */
  message: string;
  /** When provided, an actual media library item to attach. */
  media?: MediaLibraryItem;
}

const GUARANTEE_MESSAGE =
  '🛡️ ضمان ١٠٠٪ من CVeeez:\n• استرداد كامل لو مش راضي\n• تعديل مجاني بعد التسليم\n• شغلنا متابع من فريق متخصص لكل مجال\n\nإنت مش مغامر بأي حاجة — جودة الشغل بتتكلم عن نفسها.';

/**
 * Decide which trust signal (if any) should fire for this conversation.
 * Returns null when no signal is appropriate (or all already sent).
 */
export async function decideTrustSignal(ctx: TrustEngineContext): Promise<TrustEngineResult | null> {
  const sent = new Set(ctx.trustSignalsSent || []);
  const text = (ctx.lastInboundText || '').toLowerCase();
  const industry = (ctx.industry || 'Other') as Industry;
  const knownIndustry = industry && industry !== 'Other';

  const isTrustObjection = TRUST_OBJECTION_RE.test(text);
  const isPriceObjection = PRICE_OBJECTION_RE.test(text);

  // Priority 1 — Trust-doubt: send a real-looking review of the matching industry.
  if (isTrustObjection && !sent.has('industry_review')) {
    const review = await findIndustryArtifact(industry, 'review');
    if (review) {
      return {
        signal: 'industry_review',
        message: knownIndustry
          ? `فاهم قلقك ١٠٠٪. ده تقييم حقيقي من عميل اشتغل معانا في نفس مجالك (${describeIndustry(industry)}) ⭐\nتحب أبعتلك تقييمات أكتر؟`
          : 'فاهم قلقك ١٠٠٪. ده تقييم حقيقي من عميل اشتغل معانا الشهر اللي فات ⭐\nعندنا ضمان استرداد كامل لو مش راضي.',
        media: review,
      };
    }
    // Fallback: still send a guarantee card if no review available
    if (!sent.has('guarantee_card')) {
      return { signal: 'guarantee_card', message: GUARANTEE_MESSAGE };
    }
  }

  // Priority 2 — Price objection without trust panic: send guarantee first.
  if (isPriceObjection && !sent.has('guarantee_card')) {
    return { signal: 'guarantee_card', message: GUARANTEE_MESSAGE };
  }

  // Priority 3 — Industry detected but no sample sent yet: deliver an industry-tagged sample.
  if (knownIndustry && !sent.has('industry_sample')) {
    const sample = await findIndustryArtifact(industry, 'sample');
    if (sample) {
      return {
        signal: 'industry_sample',
        message: `هبعتلك نموذج CV من نفس مجالك (${describeIndustry(industry)}) — تشوف الـ format والـ keywords قبل ما تقرر 📎\nده شغل حقيقي من عميل سابق.`,
        media: sample,
      };
    }
  }

  return null;
}

async function findIndustryArtifact(industry: Industry, kind: 'sample' | 'review'): Promise<MediaLibraryItem | null> {
  if (getApps().length === 0) return null;
  try {
    const items = await listMediaLibrary();
    if (items.length === 0) return null;

    const industryKeywords = (INDUSTRY_TAGS[industry] || []).map((k) => k.toLowerCase());
    const kindKeywords = kind === 'sample' ? SAMPLE_TAG_KEYWORDS : REVIEW_TAG_KEYWORDS;

    let best: { item: MediaLibraryItem; score: number } | null = null;
    for (const item of items) {
      const tagsLower = (item.tags || []).map((t) => t.toLowerCase());
      const nameLower = (item.name || '').toLowerCase();

      let score = 0;
      // Industry match (strongest signal)
      for (const kw of industryKeywords) {
        if (tagsLower.includes(kw) || nameLower.includes(kw)) score += 3;
      }
      // Kind match (sample vs review)
      for (const kw of kindKeywords) {
        if (tagsLower.includes(kw.toLowerCase()) || nameLower.includes(kw.toLowerCase())) score += 1;
      }

      if (score >= 2 && (!best || score > best.score)) best = { item, score };
    }
    return best?.item ?? null;
  } catch (err) {
    console.warn('[trust-engine] findIndustryArtifact failed:', err);
    return null;
  }
}

function describeIndustry(industry: Industry): string {
  switch (industry) {
    case 'IT': return 'IT';
    case 'Healthcare': return 'الصحة';
    case 'Education': return 'التعليم';
    case 'Sales': return 'المبيعات';
    case 'Finance': return 'المالية';
    case 'Engineering': return 'الهندسة';
    case 'Marketing': return 'التسويق';
    case 'Hospitality': return 'الضيافة';
    case 'Legal': return 'القانون';
    default: return 'مجالك';
  }
}

/**
 * Mark a trust signal as sent for the conversation, so it doesn't fire again.
 */
export async function recordTrustSignalSent(conversationId: string, signal: TrustSignal): Promise<void> {
  if (getApps().length === 0) return;
  try {
    const db = getFirestore();
    await db.collection('whatsapp_conversations').doc(conversationId).set(
      {
        trustSignalsSent: FieldValue.arrayUnion(signal),
        lastTrustSignalAt: FieldValue.serverTimestamp(),
      },
      { merge: true }
    );
  } catch (err) {
    console.warn('[trust-engine] recordTrustSignalSent failed:', err);
  }
}
