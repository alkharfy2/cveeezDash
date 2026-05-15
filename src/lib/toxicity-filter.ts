/**
 * Toxicity / Aggression Filter
 * Detects angry/abusive client messages and triggers immediate human handoff.
 * Prevents AI from "arguing" with frustrated clients.
 */

// Strong negative signals — Arabic + English
const ANGRY_KEYWORDS = [
  // Direct anger
  'نصابين', 'حرامية', 'محتالين', 'كذابين', 'قرف', 'بشع',
  // Demanding refund / legal
  'هرفع شكوى', 'هبلغ عنكم', 'هاخد حقي', 'استرداد فلوسي', 'هرجع فلوسي',
  // Strong dissatisfaction
  'مش راضي خالص', 'زفت', 'فاشل', 'تافه', 'وحش',
  // Abuse / curses
  'ابن', 'يا حقير', 'يا قذر', 'fuck', 'shit', 'damn', 'wtf', 'asshole',
  // Cancellation
  'الغوا الطلب', 'انا الغيت', 'مش عاوز خالص',
];

const FRUSTRATION_KEYWORDS = [
  // Strong frustration but not abusive
  'تأخرتم', 'متأخر جدا', 'مالحقتش', 'مفيش رد', 'محدش بيرد',
  'وعدتوني', 'كذا مرة', 'نفس الكلام', 'مش نافع',
];

export interface ToxicityResult {
  isToxic: boolean;
  level: 'angry' | 'frustrated' | 'normal';
  matchedKeywords: string[];
  suggestedAction: 'handoff_immediate' | 'handoff_soft' | 'continue';
  calmingPrefix?: string; // suggested message to send before handoff
}

export function detectToxicity(message: string): ToxicityResult {
  if (!message) return { isToxic: false, level: 'normal', matchedKeywords: [], suggestedAction: 'continue' };

  const lower = message.toLowerCase();
  const angryHits = ANGRY_KEYWORDS.filter((kw) => lower.includes(kw.toLowerCase()));
  const frustHits = FRUSTRATION_KEYWORDS.filter((kw) => lower.includes(kw.toLowerCase()));

  if (angryHits.length > 0) {
    return {
      isToxic: true,
      level: 'angry',
      matchedKeywords: angryHits,
      suggestedAction: 'handoff_immediate',
      calmingPrefix:
        'أعتذر بشدة على أي إزعاج 🙏 حضرتك مهم جدًا بالنسبالنا، وحاسس بإحباطك. هحوّل حضرتك فورًا لمسؤول مختص يساعدك ويحل أي مشكلة. شكرًا على صبرك ❤️',
    };
  }

  if (frustHits.length > 0) {
    return {
      isToxic: true,
      level: 'frustrated',
      matchedKeywords: frustHits,
      suggestedAction: 'handoff_soft',
      calmingPrefix:
        'فاهمين تمامًا، ومعذرة لأي إزعاج. هحوّل حضرتك لمختص هيتابع موضوعك شخصيًا الآن.',
    };
  }

  return { isToxic: false, level: 'normal', matchedKeywords: [], suggestedAction: 'continue' };
}
