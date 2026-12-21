import { normalizeLoose } from '../../funnel/arabic';
import { extractSkills } from '../jobs/requirements-extract';
import type { SanadSkillId } from '../jobs/vocab';

/** Owner 4-أ (Dec 21): skills print as labelled groups, decided by code (no model), texts verbatim. */
export type SkillGroupKind = 'software' | 'technical' | 'soft';
export const SKILL_GROUP_ORDER: readonly SkillGroupKind[] = ['software', 'technical', 'soft'];
export const SKILL_GROUP_LABELS: Readonly<Record<SkillGroupKind, { ar: string; en: string }>> = Object.freeze({
  software: Object.freeze({ ar: 'البرامج والأدوات:', en: 'Software & Tools:' }),
  technical: Object.freeze({ ar: 'مهارات فنية:', en: 'Technical Skills:' }),
  soft: Object.freeze({ ar: 'مهارات شخصية:', en: 'Soft Skills:' }),
});

// Domain ids in the shared vocabulary that are knowledge, not a program.
const DOMAIN_IDS = new Set<SanadSkillId>(['ifrs', 'eas', 'tax', 'vat', 'e_invoicing', 'payroll', 'inventory', 'hvac', 'fire_fighting', 'plc', 'bim']);
// Programs the job vocabulary does not carry (it only lists what job posts are matched on).
const SOFTWARE = /(?:^|[^\p{L}\p{N}])(?:ms ?office|microsoft office|office 365|ms word|microsoft word|ms access|microsoft access|powerpoint|power point|outlook|google (?:sheets|docs|workspace)|photoshop|illustrator|indesign|premiere|after effects|figma|canva|coreldraw|corel|matlab|sql|mysql|python|javascript|typescript|java|c\+\+|c#|html|css|git|jira|trello|salesforce|hubspot|zoho|tally|peachtree|sage|erp|crm|safe|staad\.?pro|robot structural|rhino|archicad|3d ?max|v-?ray|enscape|twinmotion|ansys|catia|autodesk inventor|creo|cype|prokon|carrier hap|revit mep|planswift|cubit|bluebeam|ms project|primavera|p6|power bi|tableau|spss|ورد|اكسل|إكسل|اكسيل|باوربوينت|اوتلوك|فوتوشوب|اوتوكاد|أوتوكاد|ريفيت|بريمافيرا|اوفيس|أوفيس)(?![\p{L}\p{N}])/iu;
const SOFT = /(?:^|[^\p{L}\p{N}])(?:communication|teamwork|team work|team player|leadership|problem[- ]solving|time management|negotiation|presentation|adaptability|flexibility|critical thinking|attention to detail|interpersonal|organi[sz]ation(?:al)?|multitasking|multi-tasking|work(?:ing)? under pressure|self[- ]motivated|decision[- ]making|creativity|punctuality|التواصل|الاتصال|العمل الجماعي|العمل ضمن فريق|العمل في فريق|روح الفريق|القياده|القيادة|حل المشكلات|حل المشاكل|اداره الوقت|إدارة الوقت|التفاوض|العرض والتقديم|مهارات العرض|العمل تحت ضغط|تحمل ضغط|الالتزام|الدقه|الدقة|التنظيم|المرونه|المرونة|اتخاذ القرار|الابداع|الإبداع)(?![\p{L}\p{N}])/iu;

// Ambiguous everyday words count as software only when they are the whole skill («Word», «Access»).
const SOFTWARE_EXACT = new Set(['word', 'access', 'excel', 'office'].map(normalizeLoose));
export function skillGroupOf(text: string): SkillGroupKind {
  const value = normalizeLoose(text);
  if (SOFTWARE_EXACT.has(value)) return 'software';
  if (SOFT.test(text) || SOFT.test(value)) return 'soft';
  if (extractSkills(text).some(id => !DOMAIN_IDS.has(id)) || SOFTWARE.test(text) || SOFTWARE.test(value)) return 'software';
  return 'technical';
}

/** Non-empty groups in fixed order; each id exactly once, customer order kept inside a group. */
export function groupSkills(items: { id: string; text: string }[]): { kind: SkillGroupKind; ids: string[] }[] {
  const by = new Map<SkillGroupKind, string[]>(SKILL_GROUP_ORDER.map(kind => [kind, []]));
  const seen = new Set<string>();
  for (const item of items) {
    if (seen.has(item.id)) continue;
    seen.add(item.id); by.get(skillGroupOf(item.text))!.push(item.id);
  }
  return SKILL_GROUP_ORDER.filter(kind => by.get(kind)!.length).map(kind => ({ kind, ids: by.get(kind)! }));
}
