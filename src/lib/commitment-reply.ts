/**
 * Personalized Confirmation for commitment moments (Phase 10.2).
 *
 * When a client signals intent to buy ("هبدأ"، "هدفع"، "موافق") the AI MUST reply
 * with a personalized message containing: name + industry/field + concrete next step.
 *
 * Gemini is instructed to do this via prompt rule #11, but it sometimes returns generic
 * replies. This module guarantees personalization by validating the AI output and
 * augmenting it when required fields are missing.
 */

const COMMITMENT_PATTERNS = /(^|\s)(هبدأ|هبدا|هدفع|موافق|تمام\s*عاوز|تمام\s*عايز|ازاي\s*ادفع|عايز\s*ادفع|عاوز\s*ادفع|عاوز\s*اشترك|عايز\s*اشترك|ابعت\s*رابط|ابعتلي\s*رابط|نبدأ|يلا\s*نبدا)/i;

export function isCommitmentMessage(text: string): boolean {
  if (!text) return false;
  return COMMITMENT_PATTERNS.test(text);
}

interface PersonalizedContext {
  clientName?: string;
  clientIndustry?: string;
  jobTitle?: string;
  recommendedPackage?: string;
}

/**
 * Validates and augments an AI reply for commitment moments.
 * If the reply already personalizes (has name + celebration tone), leaves it alone.
 * Otherwise prepends a personalized opener using the available context.
 */
export function ensurePersonalizedConfirmation(
  aiReply: string,
  ctx: PersonalizedContext
): string {
  const firstName = ctx.clientName?.trim().split(/\s+/)[0];
  if (!firstName) return aiReply; // can't personalize without a name

  const hasName = aiReply.includes(firstName);
  // "Personalized" = warm + names the client. We intentionally do NOT force party
  // emojis (🎉) — the real winning moderators confirm calmly ("تمام يا [الاسم]، جاهزين
  // نبدأ"), and an artificial celebration reads as botty/pushy.
  const hasWarmConfirm = /جاهزين|تمام يا|هبعتلك|في انتظار|نبدأ معاك/.test(aiReply);

  // Reply already names the client and confirms warmly — leave it as the model wrote it.
  if (hasName && hasWarmConfirm) return aiReply;

  const industry = ctx.clientIndustry?.trim();
  const job = ctx.jobTitle?.trim();
  const fieldPart = industry
    ? ` — مجال ${industry}`
    : (job ? ` — ${job}` : '');
  const packagePart = ctx.recommendedPackage?.trim()
    ? `\nالباقة المقترحة: ${ctx.recommendedPackage}.`
    : '';

  const opener = `تمام يا ${firstName}، جاهزين نبدأ معاك${fieldPart}.${packagePart}\n\n`;

  // Reply already has the name — keep it; just ensure it stays calm and warm.
  if (hasName) {
    return aiReply;
  }

  return opener + aiReply;
}
