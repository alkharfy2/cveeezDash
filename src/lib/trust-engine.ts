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
/**
 * A bare `كتير` used to sit in this list, and Arabic has no word boundary the regex
 * engine can see — so «يعنى مش كتير» (the client saying his current CV does not get
 * him MANY interviews) was read as "too expensive" and answered with a guarantee
 * card about refunds. That happened live on 2026-08-06 at 07:18, mid-discovery,
 * before any price had even been mentioned.
 *
 * `كتير` now only counts when it is actually attached to money — a price noun in
 * front of it, or the «كتير عليا / كتير أوي» complaint form. Everything else in the
 * list is unambiguous on its own.
 */
const PRICE_OBJECTION_RE =
  /(غالي|مكلف|متطوي|مرتفع|عالي|عالية|خصم|أرخص|رخيص|مش قادر|ميزانيتي|مش معايا|(?:السعر|سعره|سعرها|الرقم|المبلغ|التمن|التكلفة|الفلوس)\s*(?:ده|دي|دى|كده)?\s*كتير|كتير\s*(?:عليا|علي|عليّ|قوي|أوي|اوي))/i;

export interface TrustEngineContext {
  conversationId: string;
  industry?: Industry | string;
  lastInboundText?: string;
  trustSignalsSent?: string[];
  /**
   * True only when THIS conversation is a CV sale (the preview-before-pay flow).
   * The guarantee below promises "you see it before you pay", which is true for
   * the CV pipeline and FALSE for LinkedIn/portfolio/packages — the prompt sends
   * those clients payment methods immediately. Defaults to false: a guarantee we
   * cannot keep is worse than a weaker one we can.
   */
  isCvDeal?: boolean;
}

export interface TrustEngineResult {
  signal: TrustSignal;
  /** Short Arabic message to send alongside the artifact (or alone for guarantee_card). */
  message: string;
  /** When provided, an actual media library item to attach. */
  media?: MediaLibraryItem;
}

/**
 * The guarantee must match the POLICY THE COMPANY ACTUALLY HONOURS.
 *
 * It used to open with "استرداد كامل لو مش راضي" — a blanket money-back promise
 * that the official policy card (sent by moderators in the same threads) flatly
 * contradicts: refunds are ✅ before work starts and ✅ on a late delivery that
 * is our fault, and ❌ once work has started or if the client changes their
 * mind. Selling on a guarantee the business then refuses is worse than not
 * having one — the client feels cheated at exactly the moment they paid.
 *
 * What is left is what is TRUE and still kills the risk: they see the CV before
 * paying, edits are free after delivery, and the money is refundable up to the
 * moment work begins.
 */
/** CV sales only — the preview line is a real promise the pipeline keeps. */
const GUARANTEE_MESSAGE_CV =
  '🛡️ ضمانك معانا:\n'
  + '• تشوف سيرتك الأول وتقول رأيك، وتدفع بعدين\n'
  + '• تعديلات مجانية بعد التسليم لحد ما تظبط\n'
  + '• لو غيّرت رأيك قبل ما نبدأ الشغل، فلوسك ترجعلك كاملة\n\n'
  + 'يعني إنت شايف قبل ما تدفع — مش مغامر بحاجة.';

/** Everything else (LinkedIn, portfolio, packages) — those are pay-first, so the
 *  preview line would be a fresh lie. Only claims that hold for every service. */
const GUARANTEE_MESSAGE_GENERAL =
  '🛡️ ضمانك معانا:\n'
  + '• تعديلات مجانية بعد التسليم لحد ما تظبط\n'
  + '• لو غيّرت رأيك قبل ما نبدأ الشغل، فلوسك ترجعلك كاملة\n'
  + '• شغلنا متابع من فريق متخصص لكل مجال\n\n'
  + 'إحنا معاك لحد ما تطلع بالشكل اللي يرضيك.';

const guaranteeFor = (isCvDeal?: boolean): string =>
  (isCvDeal ? GUARANTEE_MESSAGE_CV : GUARANTEE_MESSAGE_GENERAL);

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
        // Present tense — the artifact rides along as this message's caption.
        message: knownIndustry
          ? `فاهم قلقك ١٠٠٪. ده تقييم حقيقي من عميل اشتغل معانا في نفس مجالك (${describeIndustry(industry)}) ⭐`
          : 'فاهم قلقك ١٠٠٪. ده تقييم حقيقي من عميل اشتغل معانا الشهر اللي فات ⭐',
        media: review,
      };
    }
    // Fallback: still send a guarantee card if no review available
    if (!sent.has('guarantee_card')) {
      return { signal: 'guarantee_card', message: guaranteeFor(ctx.isCvDeal) };
    }
  }

  // Priority 2 — Price objection without trust panic: send guarantee first.
  if (isPriceObjection && !sent.has('guarantee_card')) {
    return { signal: 'guarantee_card', message: guaranteeFor(ctx.isCvDeal) };
  }

  // Priority 3 — Industry detected but no sample sent yet: deliver an industry-tagged sample.
  if (knownIndustry && !sent.has('industry_sample')) {
    const sample = await findIndustryArtifact(industry, 'sample');
    if (sample) {
      return {
        signal: 'industry_sample',
        // PRESENT TENSE, deliberately. This copy used to read "هبعتلك نموذج …
        // 📎" — a future promise — while the caller only wrote the file id into
        // a `suggestedMedia*` field for a moderator to send by hand. At 7am,
        // with the AI covering the shift, nobody ever sent it: the client was
        // told a sample was coming and got nothing (live case 201554499107,
        // 2026-08-06). The artifact is now attached to THIS message, so the
        // wording describes what the client is already looking at.
        message: `ده نموذج CV حقيقي من نفس مجالك (${describeIndustry(industry)}) — بص على الـ format والـ keywords 📎\nشغل عميل سابق، تشوفه وتقرر.`,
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
