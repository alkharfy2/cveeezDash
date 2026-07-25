/**
 * Mistake Guard — validate a moderator-typed message before sending.
 *
 * Extracted out of `moderator-copilot.ts` on purpose: that module imports
 * `firebase-admin`, so it can never enter the client bundle. This check is pure
 * synchronous string work with zero I/O, and the chat panel used to pay a full
 * serverless round-trip for it on EVERY send (`/api/whatsapp/copilot`
 * action:'validate'), which is a large part of why sending felt slow.
 *
 * Its only dependency is `hallucination-guard`, which has no imports at all, so
 * this file is safe on both the client and the server. `moderator-copilot.ts`
 * re-exports it for the existing API route.
 */
import { validateAiReply, type GuardResult } from '@/lib/hallucination-guard';

export interface ModeratorMessageValidation {
  ok: boolean;
  warnings: string[];
  blocking: boolean;   // true if user should be hard-blocked
}

export interface ValidationContext {
  isFirstReplyInConversation?: boolean;
  clientName?: string;
  conversationStage?: string;
}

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
    // Never block with an empty explanation: the banner only renders when there is
    // at least one warning, so a blocked send with no message would abort silently
    // and look like the Send button is dead. Reachable today via a zero/short price
    // token, where `flaggedPrice` is 0 and the falsy check above skips the message.
    if (warnings.length === 0) {
      warnings.push(`🚫 الرسالة اتحجبت لسبب أمني (${guard.reason || 'غير محدد'}) — عدّلها وحاول تاني`);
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
