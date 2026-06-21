/**
 * Moderator Co-Pilot — Real-time AI assistance for human moderators.
 *
 * Provides:
 *   1. ONE suggested reply (from the same low-pressure generateAutoReply engine the
 *      auto-webhook uses) for the moderator to review/edit/send
 *   2. Live hints (lead score, signals, alerts) derived from conversation state
 *   3. Quick snippets (top successful replies + objection-playbook entries)
 *   4. Mistake guard (validates moderator-typed message before send)
 */

import { getFirestore } from 'firebase-admin/firestore';
import { getApps } from 'firebase-admin/app';
import { validateAiReply, type GuardResult } from '@/lib/hallucination-guard';
import { OBJECTION_PLAYBOOK } from '@/lib/objection-playbook';

// ─── Types ─────────────────────────────────────────────────────────────────

// Single suggestion now (was warm/value/closing). One context-aware reply that picks
// the right move for the moment — matching how the real winning moderators talk — is
// less likely to nudge toward a pushy "closing/value" variant than a 3-style menu.
export type VariantStyle = 'reply';

export interface CopilotVariant {
  style: VariantStyle;
  label: string;       // UI label in Arabic
  emoji: string;       // visual marker
  reply: string;       // the AI-generated reply
  description: string; // short hint about when to use this variant
}

export type HintLevel = 'critical' | 'warning' | 'info' | 'success';

export interface CopilotHint {
  id: string;
  level: HintLevel;
  icon: string;        // emoji
  title: string;       // short headline
  detail?: string;     // optional explanation
  suggestedAction?: string; // what the moderator should do
}

export interface CopilotSnippet {
  id: string;
  label: string;       // short button label
  text: string;        // full text to inject
  category: 'sample' | 'pricing' | 'objection' | 'closing' | 'trust' | 'discovery';
}

export interface ModeratorMessageValidation {
  ok: boolean;
  warnings: string[];
  blocking: boolean;   // true if user should be hard-blocked
}

// ─── 1. Variants ───────────────────────────────────────────────────────────

export const VARIANT_META: Record<VariantStyle, { label: string; emoji: string; description: string }> = {
  reply: {
    label: 'الرد المقترح',
    emoji: '💬',
    description: 'مقترح حسب سياق المحادثة — راجعه وعدّله قبل الإرسال',
  },
};

// ─── 2. Live Hints ─────────────────────────────────────────────────────────

export interface HintsContext {
  leadScore?: number;
  leadLevel?: 'cold' | 'warm' | 'hot' | 'on_fire';
  clientProfile?: string;
  clientIndustry?: string;
  conversationStage?: string;
  emotionalTone?: string;
  isReturningClient?: boolean;
  hasPurchasedBefore?: boolean;
  minutesSinceLastInbound?: number;
  pricingObjectionCount?: number;
  inboundCount?: number;
  hasVoiceNote?: boolean;
  lastInboundText?: string;
}

/**
 * Compute live hints by reading the conversation document + recent messages.
 */
export async function computeLiveHints(conversationId: string): Promise<{ hints: CopilotHint[]; context: HintsContext }> {
  const empty = { hints: [], context: {} as HintsContext };
  if (getApps().length === 0) return empty;

  try {
    const db = getFirestore();
    const convDoc = await db.collection('whatsapp_conversations').doc(conversationId).get();
    if (!convDoc.exists) return empty;
    const conv = convDoc.data() || {};

    // Recent inbound messages (for time-since-last + objection counting)
    const inboundSnap = await db.collection('whatsapp_messages')
      .where('conversationId', '==', conversationId)
      .where('direction', '==', 'inbound')
      .orderBy('timestamp', 'desc')
      .limit(15)
      .get();

    const inboundDocs = inboundSnap.docs.map((d) => d.data());
    const lastInboundTs = inboundDocs[0]?.timestamp?.toMillis?.();
    const minutesSinceLastInbound = lastInboundTs
      ? Math.round((Date.now() - lastInboundTs) / 60000)
      : undefined;
    const lastInboundText = (inboundDocs[0]?.content?.text as string | undefined) || '';

    // Count price objections in recent inbound
    const PRICE_OBJECTION_RE = /(غالي|مكلف|كتير|متطوي|مرتفع|خصم|أرخص|رخيص|مش قادر)/i;
    const pricingObjectionCount = inboundDocs.filter((m) =>
      typeof m.content?.text === 'string' && PRICE_OBJECTION_RE.test(m.content.text)
    ).length;

    const hasVoiceNote = inboundDocs.some((m) => m.type === 'audio');

    // Returning-client signal — check for past conversations with same phone
    let isReturningClient = false;
    let hasPurchasedBefore = false;
    try {
      const phone = conv.clientPhone as string | undefined;
      if (phone) {
        const pastSnap = await db.collection('whatsapp_conversations')
          .where('clientPhone', '==', phone)
          .limit(6)
          .get();
        const past = pastSnap.docs.filter((d) => d.id !== conversationId);
        isReturningClient = past.length > 0;
        hasPurchasedBefore = past.some((d) => {
          const tags = (d.data().tags || []) as string[];
          return tags.includes('purchased') || tags.includes('completed');
        });
      }
    } catch { /* non-fatal */ }

    const context: HintsContext = {
      leadScore: typeof conv.leadScore === 'number' ? conv.leadScore : undefined,
      leadLevel: conv.leadLevel,
      clientProfile: conv.clientProfile,
      clientIndustry: conv.clientIndustry,
      conversationStage: conv.lastConversationStage || conv.conversationStage,
      emotionalTone: conv.lastEmotionalTone || conv.emotionalTone,
      isReturningClient,
      hasPurchasedBefore,
      minutesSinceLastInbound,
      pricingObjectionCount,
      inboundCount: inboundDocs.length,
      hasVoiceNote,
      lastInboundText,
    };

    const hints = deriveHintsFromContext(context);
    return { hints, context };
  } catch (err) {
    console.warn('[copilot] computeLiveHints failed', err);
    return empty;
  }
}

function deriveHintsFromContext(ctx: HintsContext): CopilotHint[] {
  const hints: CopilotHint[] = [];

  // 🔥 Lead temperature
  if (ctx.leadLevel === 'on_fire' || (ctx.leadScore !== undefined && ctx.leadScore >= 80)) {
    hints.push({
      id: 'on_fire',
      level: 'critical',
      icon: '🔥',
      title: 'عميل ساخن جداً — رد فوراً',
      detail: `Lead score: ${ctx.leadScore ?? '?'}/100`,
      suggestedAction: 'اعرض السعر المناسب + خطوة الدفع بهدوء',
    });
  } else if (ctx.leadLevel === 'hot') {
    hints.push({
      id: 'hot',
      level: 'warning',
      icon: '🟠',
      title: 'عميل ساخن — رد بسرعة',
      detail: `Lead score: ${ctx.leadScore ?? '?'}/100`,
      suggestedAction: 'اعرض السعر + سؤال إغلاق',
    });
  }

  // 🔄 Returning client
  if (ctx.hasPurchasedBefore) {
    hints.push({
      id: 'returning_buyer',
      level: 'success',
      icon: '🏆',
      title: 'عميل عائد سبق له الشراء',
      suggestedAction: 'اشكره على الثقة + اعرض خدمة جديدة',
    });
  } else if (ctx.isReturningClient) {
    hints.push({
      id: 'returning',
      level: 'info',
      icon: '🔄',
      title: 'عميل عائد (بدون شراء سابق)',
      suggestedAction: 'حاول تعرف ليه ما اشتراش قبل كده',
    });
  }

  // ⚠️ Multiple price objections
  if ((ctx.pricingObjectionCount || 0) >= 2) {
    hints.push({
      id: 'repeated_price_objection',
      level: 'warning',
      icon: '⚠️',
      title: `اعترض على السعر ${ctx.pricingObjectionCount} مرات`,
      suggestedAction: 'استخدم Risk Reversal: ضمان استرداد + تعديل مجاني',
    });
  }

  // 🚫 Long silence
  if (typeof ctx.minutesSinceLastInbound === 'number' && ctx.minutesSinceLastInbound >= 30 && ctx.minutesSinceLastInbound < 1440) {
    hints.push({
      id: 'long_silence',
      level: 'warning',
      icon: '🚫',
      title: `مر ${ctx.minutesSinceLastInbound} دقيقة بدون رد`,
      suggestedAction: 'ابعت رسالة قصيرة قبل ما يبرد (نموذج CV أو تذكير بالقيمة)',
    });
  }

  // 💼 Profile-specific hints
  if (ctx.clientProfile === 'fresh_grad' && ctx.clientIndustry === 'IT') {
    hints.push({
      id: 'fresh_grad_it',
      level: 'info',
      icon: '💼',
      title: 'خريج جديد + مجال IT',
      suggestedAction: 'اعرض ATS بـ 250ج + ركز على keywords للمجال',
    });
  } else if (ctx.clientProfile === 'fresh_grad') {
    hints.push({
      id: 'fresh_grad',
      level: 'info',
      icon: '🎓',
      title: 'خريج جديد',
      suggestedAction: 'اعرض الباقة الأرخص + ركز على ATS',
    });
  } else if (ctx.clientProfile === 'executive') {
    hints.push({
      id: 'executive',
      level: 'info',
      icon: '👔',
      title: 'تنفيذي / مدير',
      suggestedAction: 'استخدم لغة فصحى + اعرض باقة Standard أو premium',
    });
  } else if (ctx.clientProfile === 'student') {
    hints.push({
      id: 'student',
      level: 'info',
      icon: '🎒',
      title: 'طالب جامعي',
      suggestedAction: 'باقة أساسية + اذكر أهمية CV للتدريب',
    });
  }

  // 🎤 Voice note signal
  if (ctx.hasVoiceNote) {
    hints.push({
      id: 'voice',
      level: 'info',
      icon: '🎤',
      title: 'العميل بعت voice note',
      suggestedAction: 'فكّر في رد بـ voice — بيرفع conversion',
    });
  }

  // 😟 Hesitant tone
  if (ctx.emotionalTone === 'hesitant') {
    hints.push({
      id: 'hesitant',
      level: 'info',
      icon: '😟',
      title: 'العميل متردد',
      suggestedAction: 'طمّنه بضمان الاسترداد + التعديلات المجانية + نموذج من مجاله، واعرض دفع 50/50',
    });
  } else if (ctx.emotionalTone === 'frustrated') {
    hints.push({
      id: 'frustrated',
      level: 'critical',
      icon: '😡',
      title: 'العميل غاضب',
      suggestedAction: 'حوّل لخدمة العملاء فوراً — لا ترد بـ AI',
    });
  } else if (ctx.emotionalTone === 'ready_to_buy') {
    hints.push({
      id: 'ready_to_buy',
      level: 'critical',
      icon: '💰',
      title: 'العميل جاهز للشراء',
      suggestedAction: 'اطلب رابط الدفع فوراً — لا تأخر',
    });
  }

  return hints;
}

// ─── 3. Quick Snippets ─────────────────────────────────────────────────────

const STATIC_SNIPPETS: CopilotSnippet[] = [
  {
    id: 'send_sample',
    label: '📎 طلب CV الحالية',
    text: 'تمام، ابعتلي CV الحالية أو الـ profile على لينكدإن، ونرشحلك الباقة الأنسب لمجالك.',
    category: 'discovery',
  },
  {
    id: 'industry_sample',
    label: '🎯 نموذج من مجاله',
    text: 'هبعتلك نموذج CV من نفس مجالك — تشوف الـ format والـ keywords قبل ما تقرر.',
    category: 'sample',
  },
  {
    id: 'guarantee',
    label: '🛡️ ضمان استرداد',
    text: 'بنوفرلك ضمان استرداد كامل + تعديل مجاني لو مش عاجبك. إنت مش مغامر بأي حاجة.',
    category: 'trust',
  },
  {
    id: 'real_proof',
    label: '🌟 إثبات حقيقي',
    text: 'نسيب الشغل يتكلم 🌟 فيه ضمان استرداد كامل وتعديلات مجانية لحد ما حضرتك ترضى. تحب أبعتلك نماذج وتقييمات حقيقية من عملائنا؟',
    category: 'trust',
  },
  {
    id: 'pricing_options',
    label: '💰 الباقات والأسعار',
    text: 'CV Ats 250 ج + Cover letter مجاني. ولو حابب تجمّع خدمات: ATS + LinkedIn 650، أو الباقة الشاملة (ATS + Standard + LinkedIn) 750. تحب نبدأ بإيه؟',
    category: 'pricing',
  },
  {
    id: 'closing_today',
    label: '✅ نبدأ الشغل',
    text: 'تمام، نبدأ الشغل أول ما يتم الدفع. ابعتلي بياناتك الأساسية + الوظيفة المستهدفة، وفي انتظار اسكرين الدفع عشان نبدأ.',
    category: 'closing',
  },
  {
    id: 'family_consult',
    label: '👨‍👩‍👧 هسأل الأهل',
    text: 'اكيد، خد وقتك وكلم اللي تحبه. أبعتلك تذكير بكره الصبح، ولو حابب نتكلم تاني نكون جاهزين 👌',
    category: 'objection',
  },
  {
    id: 'compare_cheap',
    label: '🆚 رد على المقارنة',
    text: 'صح فيه ناس بأسعار أقل. الفرق إن CV الـ ATS محتاج keywords محددة لمجالك بالظبط — لو الـ CV ما عداش فلتر ATS، الـ recruiter ما هيشوفه أصلاً.',
    category: 'objection',
  },
];

// Firestore doc holding admin-managed custom Co-Pilot snippets.
const COPILOT_SNIPPETS_DOC = { collection: 'whatsapp_settings', doc: 'copilot_snippets' };

/** Read admin-added custom snippets (returns [] on any error / when none exist). */
export async function getCustomSnippets(): Promise<CopilotSnippet[]> {
  try {
    if (getApps().length === 0) return [];
    const snap = await getFirestore().collection(COPILOT_SNIPPETS_DOC.collection).doc(COPILOT_SNIPPETS_DOC.doc).get();
    const arr = snap.exists ? (snap.data()?.snippets as CopilotSnippet[] | undefined) : undefined;
    return Array.isArray(arr) ? arr : [];
  } catch {
    return [];
  }
}

/** Overwrite the full custom-snippets array (CRUD via full-array save, like quick-replies). */
export async function saveCustomSnippets(snippets: CopilotSnippet[]): Promise<void> {
  if (getApps().length === 0) throw new Error('admin not initialized');
  await getFirestore().collection(COPILOT_SNIPPETS_DOC.collection).doc(COPILOT_SNIPPETS_DOC.doc).set({
    snippets,
    updatedAt: new Date().toISOString(),
  });
}

/**
 * Returns top snippets — admin custom snippets first, then static high-value
 * snippets, then objection-playbook entries.
 */
export async function getQuickSnippets(filter?: { intent?: string }): Promise<CopilotSnippet[]> {
  const custom = await getCustomSnippets();
  const out: CopilotSnippet[] = [...custom, ...STATIC_SNIPPETS];

  // Add top 4 objection-playbook entries as snippets
  for (const entry of OBJECTION_PLAYBOOK.slice(0, 4)) {
    out.push({
      id: `playbook_${entry.id}`,
      label: `💬 ${entry.triggerKeywords.slice(0, 2).join(' / ')}`,
      text: entry.recommendedReply,
      category: entry.category === 'price' ? 'objection' : entry.category === 'trust' ? 'trust' : 'objection',
    });
  }

  // Optional filtering by inferred intent
  if (filter?.intent) {
    const intent = filter.intent.toLowerCase();
    if (intent === 'pricing') return out.filter((s) => ['pricing', 'objection', 'closing', 'trust'].includes(s.category));
    if (intent === 'objection') return out.filter((s) => ['objection', 'trust'].includes(s.category));
    if (intent === 'closing') return out.filter((s) => ['closing', 'pricing'].includes(s.category));
    if (intent === 'greeting') return out.filter((s) => ['discovery', 'sample'].includes(s.category));
  }

  return out;
}

// ─── 4. Mistake Guard ──────────────────────────────────────────────────────

interface ValidationContext {
  isFirstReplyInConversation?: boolean;
  clientName?: string;
  conversationStage?: string;
}

/**
 * Validate a moderator-typed message before sending.
 * Returns warnings + a hard-block flag for unsafe content.
 */
export function validateModeratorMessage(
  text: string,
  context: ValidationContext = {}
): ModeratorMessageValidation {
  const warnings: string[] = [];
  let blocking = false;

  if (!text || text.trim().length === 0) {
    return { ok: false, warnings: ['الرسالة فاضية'], blocking: true };
  }

  // 1. Hallucination guard (price/forbidden phrases) — same as AI checks
  const guard: GuardResult = validateAiReply(text);
  if (!guard.ok) {
    blocking = true;
    if (guard.reason === 'price_out_of_range' && guard.flaggedPrice) {
      warnings.push(`⚠️ السعر اللي كتبته (${guard.flaggedPrice}ج) خارج النطاق المسموح (100-4500ج)`);
    } else if (guard.reason === 'forbidden_claim' && guard.flaggedPhrase) {
      warnings.push(`🚫 ممنوع تذكر: "${guard.flaggedPhrase}" — وعد مش مضمون`);
    } else if (guard.reason === 'reply_too_long') {
      warnings.push('⚠️ الرسالة طويلة جداً — اقصرها لأقل من 1500 حرف');
    } else if (guard.reason === 'unknown_payment_number' && guard.flaggedPhrase) {
      warnings.push(`🚫 الرقم ${guard.flaggedPhrase} مش رقم محفظة رسمي — أرقام الدفع المعتمدة: 01029010778 / 01065236963`);
    } else if (guard.reason === 'quality_block') {
      warnings.push(`🚫 الرد فيه نص غير لائق/مهلوس${guard.flaggedPhrase ? ` ("${guard.flaggedPhrase}")` : ''} — أعد صياغته قبل الإرسال`);
    }
  }

  // 2. Length check (soft) — too long for WhatsApp UX
  const lineCount = text.split('\n').length;
  if (text.length > 600 || lineCount > 8) {
    warnings.push('💡 الرسالة طويلة شوية — اقسمها لرسالتين أو اقصرها (اقل من 5 أسطر أفضل)');
  }

  // 3. Missing client name on personalized moments
  if (context.clientName && text.length > 80 && !text.includes(context.clientName.split(/\s+/)[0])) {
    if (context.conversationStage === 'closing' || context.conversationStage === 'pricing') {
      warnings.push(`💡 جرب تذكر اسم العميل (${context.clientName.split(/\s+/)[0]}) — بيرفع conversion`);
    }
  }

  // 4. First reply without a greeting
  if (context.isFirstReplyInConversation) {
    const hasGreeting = /(أهلاً|اهلا|مرحبا|السلام|hi|hello)/i.test(text);
    if (!hasGreeting) {
      warnings.push('💡 ده أول رد في المحادثة — جرب تبدأ بترحيب قصير');
    }
  }

  // 5. Closing question (soft hint, not blocking)
  const hasQuestion = /\?|؟/.test(text);
  if (!hasQuestion && text.length > 50) {
    warnings.push('💡 الرد بدون سؤال — سؤال إغلاق بيرفع نسبة الرد');
  }

  return {
    ok: !blocking,
    warnings,
    blocking,
  };
}
