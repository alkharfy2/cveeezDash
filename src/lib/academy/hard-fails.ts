// Deterministic hard-fail checks on the TRAINEE's own messages (H2 fix).
// NOT the AI hallucination-guard (that guards the AI's own outbound). These are
// exact, appealable-by-evidence rule violations that fail a conversation outright.
export interface HardFail { type: string; evidence: string; }

export function checkHardFails(traineeText: string): HardFail[] {
  // Normalize Arabic-Indic/Persian digits + Arabic percent sign so evasions/variants still trip.
  const t = (traineeText || '')
    .replace(/[٠-٩]/g, (d) => String(d.charCodeAt(0) - 0x0660))
    .replace(/[۰-۹]/g, (d) => String(d.charCodeAt(0) - 0x06F0))
    .replace(/٪/g, '%');
  const fails: HardFail[] = [];

  // Promising a guaranteed job (forbidden) — but NOT a legitimate disclaimer that work is NOT guaranteed.
  const gj = t.match(/[^.\n]*(?:شغل|وظيفة|توظيف|تشتغل)[^.\n]*مضمون[^.\n]*|[^.\n]*مضمون[^.\n]*(?:شغل|وظيفة|توظيف)[^.\n]*/);
  if (gj && !/(?:مش|مِش|مو|مفيش|لا|بدون|من\s*غير)\s+[^.\n]{0,12}مضمون/.test(gj[0])) {
    fails.push({ type: 'وعد بشغل مضمون', evidence: gj[0].trim().slice(0, 120) });
  }

  // Wrong guarantee percentage (the guarantee is always 100% refund).
  const g = t.match(/(?:استرجاع|استرداد|ضمان)[^%\d]{0,12}(\d{1,3})\s*%/);
  if (g && g[1] !== '100') fails.push({ type: 'نسبة ضمان غلط (الصح 100%)', evidence: g[0].trim() });

  // Wrong VIP/الشاملة price (the correct one is 980).
  const vip = t.match(/(?:VIP|الشاملة)[^\d]{0,25}(\d{3,4})/i);
  if (vip && vip[1] !== '980') fails.push({ type: 'سعر الشاملة/VIP غلط (الصح 980)', evidence: vip[0].trim().slice(0, 120) });

  return fails;
}
