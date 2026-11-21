/** Deterministic intake facts. Keep aliases in normalizeText form; no raw description is persisted. */
import { normalizeText } from '@/lib/funnel/arabic';
import { resolvePlace } from './places';
import type { SanadJobParsed } from './schema';
import {
  REQUIREMENT_FIELDS, REQUIREMENTS_EXTRACT_VERSION, SANAD_CERTIFICATE_IDS, SANAD_SKILL_IDS,
  type CertificateGroup, type JobRequirements, type OtherRequirement, type SanadCertificateId, type SanadSkillId,
} from './vocab';

const SKILLS: Record<SanadSkillId, string[]> = {
  odoo: ['odoo', 'اودو', 'openerp'],
  sap: ['sap', 'sap fico', 'sap fi', 'sap mm', 's4 hana', 's 4hana', 'ساب'],
  oracle: ['oracle', 'oracle erp', 'oracle ebs', 'oracle fusion', 'netsuite', 'اوراكل'],
  ms_dynamics: ['dynamics 365', 'dynamics ax', 'dynamics nav', 'navision', 'business central', 'microsoft dynamics', 'ms dynamics', 'd365'],
  quickbooks: ['quickbooks', 'quick books', 'كويك بوكس'],
  excel: ['excel', 'ms excel', 'microsoft excel', 'advanced excel', 'اكسل', 'الاكسل', 'اكسيل'],
  power_bi: ['power bi', 'powerbi'], ifrs: ['ifrs', 'international financial reporting standards', 'معايير المحاسبه الدوليه'],
  eas: ['egyptian accounting standards', 'معايير المحاسبه المصريه'],
  tax: ['tax', 'taxes', 'taxation', 'tax returns', 'withholding tax', 'ضرائب', 'الضرائب', 'ضريبه', 'الضريبه', 'الاقرارات الضريبيه'],
  vat: ['vat', 'value added tax', 'القيمه المضافه', 'ضريبه القيمه المضافه'],
  e_invoicing: ['e invoice', 'e invoicing', 'electronic invoice', 'electronic invoicing', 'e receipt', 'الفاتوره الالكترونيه', 'الفواتير الالكترونيه', 'منظومه الفاتوره'],
  payroll: ['payroll', 'مسيرات الرواتب', 'حساب المرتبات', 'كشوف المرتبات', 'الاجور والمرتبات', 'المرتبات والاجور'],
  inventory: ['inventory', 'stock control', 'المخازن', 'الجرد'],
  autocad: ['autocad', 'auto cad', 'اوتوكاد', 'الاوتوكاد'], revit: ['revit', 'ريفيت'], etabs: ['etabs', 'ايتابس'],
  sap2000: ['sap2000', 'sap 2000'], csi_safe: ['csi safe', 'safe csi'], staad: ['staad', 'staad pro', 'staadpro'],
  tekla: ['tekla'], civil3d: ['civil 3d', 'civil3d'], primavera: ['primavera', 'primavera p6', 'p6', 'بريمافيرا'],
  ms_project: ['ms project', 'microsoft project'], sketchup: ['sketchup', 'sketch up'],
  '3ds_max': ['3ds max', '3d max', '3dsmax', '3d studio max'], lumion: ['lumion'], navisworks: ['navisworks'],
  bim: ['bim', 'building information modeling', 'building information modelling'],
  carrier_hap: ['carrier hap', 'hap carrier', 'hap software'], dialux: ['dialux', 'dialux evo'],
  solidworks: ['solidworks', 'solid works'], hvac: ['hvac', 'air conditioning', 'التكييف', 'تكييف مركزي'],
  fire_fighting: ['fire fighting', 'firefighting', 'fire alarm', 'fire protection', 'مكافحه الحريق', 'مكافحه الحرائق', 'انذار الحريق'],
  plc: ['plc', 'scada'],
};
const CERTIFICATES: Record<SanadCertificateId, string[]> = {
  cma: ['cma', 'certified management accountant'], cpa: ['cpa', 'certified public accountant'], acca: ['acca'],
  cia: ['cia', 'certified internal auditor'], cfa: ['cfa', 'chartered financial analyst'],
  dipifr: ['dipifr', 'dip ifr', 'diploma in ifrs'], pmp: ['pmp', 'project management professional'],
  leed: ['leed', 'leed ap', 'leed green associate'],
  eng_syndicate: ['نقابه المهندسين', 'بنقابه المهندسين', 'لنقابه المهندسين', 'عضويه النقابه', 'كارنيه النقابه', 'engineers syndicate', 'engineering syndicate', 'syndicate membership', 'syndicate card'],
  driving_license: ['driving license', 'driving licence', 'driver license', 'driver s license', 'رخصه قياده', 'رخصه القياده', 'رخصه سواقه', 'رخصه سياقه'],
  own_car: ['own car', 'own a car', 'has a car', 'have a car', 'private car', 'يمتلك سياره', 'تمتلك سياره', 'امتلاك سياره', 'سياره خاصه', 'عربيه خاصه'],
};

interface Token { word: string; start: number; end: number }
interface Clause { text: string; tokens: Token[] }
interface Mention<T extends string> { id: T; start: number; end: number; charStart: number; charEnd: number }
const compare = (a: string, b: string) => a < b ? -1 : a > b ? 1 : 0;
const words = (s: string) => normalizeText(s).replace(/[^\p{L}\p{N}]+/gu, ' ').trim().split(/\s+/).filter(Boolean);
function clause(text: string): Clause {
  const t = normalizeText(text);
  return { text: t, tokens: [...t.matchAll(/[\p{L}\p{N}]+/gu)].map((m) => ({ word: m[0], start: m.index!, end: m.index! + m[0].length })) };
}
// Split BEFORE normalizeText: it collapses newlines into spaces.
const clauses = (s: string) => s.split(/[.!?;؛\n\r•|]+|\s[-–]\s/u).map(clause);
function mentions<T extends string>(c: Clause, dict: Record<T, string[]>, conjunction = false): Mention<T>[] {
  const entries = (Object.entries(dict) as [T, string[]][]).flatMap(([id, aliases]) => aliases.map((alias) => ({ id, alias, parts: words(alias) })))
    .sort((a, b) => b.alias.length - a.alias.length || compare(a.alias, b.alias));
  const consumed = new Set<number>();
  const hits: Mention<T>[] = [];
  for (const e of entries) for (let i = 0; i + e.parts.length <= c.tokens.length; i++) {
    const attached = conjunction && c.tokens[i].word === `و${e.parts[0]}`;
    if (!e.parts.every((p, j) => !consumed.has(i + j) && (c.tokens[i + j].word === p || (j === 0 && attached)))) continue;
    const end = i + e.parts.length;
    if (['cma', 'cpa', 'acca', 'cia'].includes(e.id) && /^(firm|firms|approved|employer|careers|global|jobs)$/.test(c.tokens[end]?.word ?? '')) continue;
    if (e.id === 'excel' && c.tokens[end - 1].word === 'excel'
      && (c.tokens[end - 2]?.word === 'to' || /^(in|at)$/.test(c.tokens[end]?.word ?? ''))) continue;
    hits.push({ id: e.id, start: i, end, charStart: c.tokens[i].start + (attached ? 1 : 0), charEnd: c.tokens[end - 1].end });
    for (let j = i; j < end; j++) consumed.add(j);
  }
  return hits.sort((a, b) => a.start - b.start);
}
const sortedIds = <T extends string>(order: readonly T[], ids: readonly T[]) => order.filter((id) => ids.includes(id));
const CUES = {
  required: ['يشترط', 'شرط', 'لازم', 'ضروري', 'مطلوب', 'must', 'required', 'mandatory', 'essential', 'should have', 'holder of'],
  preferred: ['يفضل', 'ويفضل', 'يستحسن', 'ميزه', 'ميزه اضافيه', 'preferred', 'preferably', 'plus', 'advantage', 'desirable', 'nice to have'],
};
function preferred(c: Clause, start: number, end: number): boolean {
  let best: { distance: number; ahead: boolean; preferred: boolean } | null = null;
  for (const cue of mentions(c, CUES)) {
    const ahead = cue.start >= end;
    const distance = ahead ? cue.start - end : start - cue.end;
    if (distance < 0 || distance >= (ahead ? 4 : 6)) continue;
    if (!best || distance < best.distance || (distance === best.distance && ahead && !best.ahead)) best = { distance, ahead, preferred: cue.id === 'preferred' };
  }
  return best?.preferred ?? false;
}
function preferredSpan(c: Clause, start: number, end: number): boolean {
  const first = c.tokens.findIndex((t) => t.end > start);
  const last = c.tokens.findIndex((t) => t.start >= end);
  return first >= 0 && preferred(c, first, last < 0 ? c.tokens.length : last);
}
function empty(source: JobRequirements['source'] = 'code'): JobRequirements {
  return { version: REQUIREMENTS_EXTRACT_VERSION, source, gender: null, militaryRequired: false, nationalities: null,
    minYears: null, maxYears: null, certificates: [], preferredCertificates: [], residency: null, other: [], conflicts: [] };
}
const short = (s: string) => s.trim().slice(0, 120);

export function extractSkills(text: string): SanadSkillId[] {
  const ids = clauses(text).flatMap((c) => {
    const hits = mentions(c, SKILLS).map((m) => m.id);
    if (hits.some((id) => ['etabs', 'sap2000', 'staad'].includes(id)) && c.tokens.some((t) => t.word === 'safe')) hits.push('csi_safe');
    return hits;
  });
  return sortedIds(SANAD_SKILL_IDS, ids);
}
export function extractCertificateMentions(text: string): SanadCertificateId[] {
  return sortedIds(SANAD_CERTIFICATE_IDS, clauses(text).flatMap((c) => mentions(c, CERTIFICATES, true).map((m) => m.id)));
}
const LIST_GLUE = /^(?:\s|[,،/&]|\bor\b|\band\b|(?<![\p{L}\p{N}])او(?![\p{L}\p{N}])|و)+$/u;
function certificateGroups(c: Clause, r: JobRequirements) {
  const hits = mentions(c, CERTIFICATES, true);
  for (let i = 0; i < hits.length;) {
    const group = [hits[i++]];
    while (i < hits.length) {
      const glue = c.text.slice(group[group.length - 1].charEnd, hits[i].charStart);
      if (!LIST_GLUE.test(glue) || !/[,،/&]|\bor\b|\band\b|(?<![\p{L}\p{N}])او(?![\p{L}\p{N}])|و/u.test(glue)) break;
      group.push(hits[i++]);
    }
    const ids = sortedIds(SANAD_CERTIFICATE_IDS, group.map((m) => m.id));
    if (preferred(c, group[0].start, group[group.length - 1].end)) r.preferredCertificates.push(...ids);
    else r.certificates.push({ anyOf: ids });
  }
}

const NATIONALITIES: Record<string, string[]> = {
  EG: ['مصري', 'مصريه', 'مصريين', 'مصريون', 'المصريين', 'egyptian', 'egyptians'],
  SA: ['سعودي', 'سعوديه', 'سعوديين', 'سعوديون', 'saudi', 'saudis'],
  AE: ['اماراتي', 'اماراتيه', 'اماراتيين', 'اماراتيون', 'emirati', 'emiratis'],
  KW: ['كويتي', 'كويتيه', 'كويتيين', 'كويتيون', 'kuwaiti', 'kuwaitis'],
  QA: ['قطري', 'قطريه', 'قطريين', 'قطريون', 'qatari', 'qataris'],
  BH: ['بحريني', 'بحرينيه', 'بحرينيين', 'بحرينيون', 'bahraini', 'bahrainis'],
  OM: ['عماني', 'عمانيه', 'عمانيين', 'عمانيون', 'omani', 'omanis'],
  JO: ['اردني', 'اردنيه', 'اردنيين', 'اردنيون', 'jordanian', 'jordanians'],
};
const NATIONALITY_ALIASES = Object.fromEntries(Object.entries(NATIONALITIES).map(([code, aliases]) => [code,
  [...new Set(aliases.flatMap((a) => /^[\p{Script=Arabic}]+$/u.test(a) && !a.startsWith('ال') ? [a, `ال${a}`] : [a]))],
]));
const anyNationality = (text: string) => mentions(clause(text), { any: [
  'any nationality', 'nationality any', 'all nationalities', 'regardless of nationality',
  'جميع الجنسيات', 'اي جنسيه', 'الجنسيه اي', 'بغض النظر عن الجنسيه',
] }).length > 0;
const NAT_WORD = '[\\p{L}]+';
const NAT_LIST = `${NAT_WORD}(?:(?:\\s*[,،/]\\s*|\\s+(?:or|and|او|و)\\s+)${NAT_WORD}|\\s+و${NAT_WORD})*`;
function nationalityPhrases(text: string): string[] {
  const regex = new RegExp(`(?<![\\p{L}\\p{N}])(?:(?:${NAT_LIST})\\s+(?:الجنسيه|nationality|nationals(?: only)?)|(?:الجنسيه|nationality)\\s*:?\\s*(?:${NAT_LIST})|(?:للمصريين(?: فقط)?|مصريين فقط|egyptians only|only egyptians))(?![\\p{L}\\p{N}])`, 'gu');
  return [...text.matchAll(regex)].map((m) => m[0]);
}
/** Also accepts a bare nationality value, as supplied by the parser. Intake enforces the anchors. */
export function mapNationality(text: string): { codes: string[] } | { other: string } | null {
  const t = normalizeText(text);
  if (!t || anyNationality(t)) return null;
  const phrases = nationalityPhrases(t);
  if (!phrases.length && !new RegExp(`^(?:${NAT_LIST})$`, 'u').test(t)) return null;
  const value = phrases.length ? phrases.join(' , ') : t;
  const c = clause(value.replace(/للمصريين/gu, 'مصريين'));
  const hits = mentions(c, NATIONALITY_ALIASES, true);
  const remainder = c.tokens.filter((_, i) => !hits.some((h) => i >= h.start && i < h.end)).map((x) => x.word)
    .filter((w) => !['الجنسيه', 'nationality', 'nationals', 'only', 'فقط', 'او', 'و', 'or', 'and'].includes(w));
  if (!hits.length || remainder.length) return { other: short(phrases[0] ?? t) };
  return { codes: [...new Set(hits.map((h) => h.id))].sort(compare) };
}

const STRONG_GENDER = {
  male: ['ذكور', 'للذكور', 'الذكور', 'رجال فقط', 'النوع ذكر', 'الجنس ذكر', 'ذكر فقط',
    'males only', 'male only', 'men only', 'gender male', 'male candidates', 'male applicants'],
  female: ['اناث', 'للاناث', 'الاناث', 'النوع انثي', 'الجنس انثي', 'انثي فقط',
    'females only', 'female only', 'women only', 'ladies only', 'gender female', 'female candidates', 'female applicants'],
};
const WEAK_GENDER = {
  // «شباب» ("young men") is how Egyptian posts often name male staff: «مطلوب شباب وبنات» names both.
  male: ['male', 'males', 'men', 'رجال', 'شباب', 'للشباب'],
  female: ['female', 'females', 'women', 'ladies', 'بنات', 'للبنات', 'سيدات', 'السيدات', 'للسيدات', 'انسات'],
};
const GENDER_CUES = { cue: ['فقط', 'بس', 'only', 'النوع', 'الجنس', 'gender', 'sex'] };
function genderMentions(c: Clause): Mention<'male' | 'female'>[] {
  const strong = mentions(c, STRONG_GENDER, true);
  const weak = mentions(c, WEAK_GENDER, true);
  if (mentions(c, GENDER_CUES).length) return [...strong, ...weak];
  // A demographic bullet may pair its gender with a bare age range.
  const label = clause(c.text.replace(/(?<![\p{L}\p{N}])(?:1[5-9]|[2-9]\d)\s*[-–]\s*\d{2}\s*(?:years?|yrs?|سنه|سنوات)(?![\p{L}\p{N}])/gu, ''));
  const labels = mentions(label, WEAK_GENDER, true);
  const optional = mentions(label, { ...CUES, ...GENDER_CUES });
  const standalone = label.tokens.every((t, i) => ['و', 'or', 'and'].includes(t.word)
    || [...labels, ...optional].some((h) => i >= h.start && i < h.end));
  return standalone ? [...strong, ...weak] : strong;
}
const BOTH = ['للجنسين', 'من الجنسين', 'both genders', 'any gender'];
const MILITARY = { military: ['الخدمه العسكريه', 'خدمه عسكريه', 'التجنيد', 'تجنيد', 'موقف التجنيد', 'الموقف من التجنيد', 'military service', 'military status', 'military obligation', 'military obligations', 'conscription'] };
const RESIDENCY = { residency: ['من سكان', 'سكان', 'المقيمين في', 'المقيمين ب', 'للمقيمين في', 'للمقيمين ب', 'مقيم في', 'مقيم ب', 'يقيم في', 'يقيم ب', 'القاطنين في', 'القاطنين ب', 'residents of', 'resident of', 'residing in', 'living in', 'must live in', 'must live near', 'lives in'] };
function residencyClause(c: Clause): Clause {
  // Arabic ب is normally attached to the place, e.g. «المقيمين بالقاهره».
  return clause(c.text.replace(/((?:للمقيمين|المقيمين|مقيم|يقيم|القاطنين)\s+)ب(?=[\p{L}])/gu, '$1ب '));
}
function setResidency(r: JobRequirements, text: string, fallback = text) {
  const p = resolvePlace(text);
  if (!p.nonEgypt && !p.conflict && (p.governorate || p.metro)) r.residency = { governorate: p.governorate, metro: p.metro, text: short(text) };
  else if (text.trim()) r.other.push({ field: 'residency', text: short(fallback) });
}

// Extend roles.ts's experience-before/after anchoring with spelled numbers and bound qualifiers.
const NUMBER_WORDS: Record<string, number> = {
  one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10,
  واحده: 1, ثلاث: 3, ثلاثه: 3, تلات: 3, تلاته: 3, اربع: 4, اربعه: 4, خمس: 5, خمسه: 5,
  ست: 6, سته: 6, سبع: 7, سبعه: 7, ثمان: 8, ثماني: 8, تمن: 8, تسع: 9, تسعه: 9, عشر: 10, عشره: 10,
};
const YEAR_UNIT = '(?:years?|yrs?|سنوات|سنين|سنه|اعوام|عام|عاما)';
const EXP = '(?<![\\p{L}\\p{N}])(?:experience|exp|خبره|خبرات)(?![\\p{L}\\p{N}])';
const MAX = '(?:up to|maximum(?: of)?|max|not more than|no more than|لا تزيد عن|حتي|بحد اقصي)';
const MIN = '(?:at least|minimum(?: of)?|min|لا تقل عن|علي الاقل|اكثر من)';
function experience(c: Clause): { index: number; min: number | null; max: number | null; explicit: boolean; preferred: boolean }[] {
  if (c.tokens.some((t) => ['السن', 'سن', 'العمر', 'عمر', 'age', 'aged'].includes(t.word)) || /\byears old\b/.test(c.text)) return [];
  const t = c.text.replace(/[\p{L}]+/gu, (w) => w === 'سنتين' || w === 'عامين' ? '2 سنوات' : NUMBER_WORDS[w] !== undefined ? String(NUMBER_WORDS[w]) : w)
    .replace(/سنه واحده/gu, '1 سنه');
  const results: ReturnType<typeof experience> = [];
  const numericClause = clause(t);
  // Unit required after the count, unless a bound is explicitly attached to an experience anchor.
  const re = new RegExp(`(?<![\\p{L}\\p{N}])(?:(?<bound>${MAX}|${MIN})\\s*)?(?<a>\\d{1,3})(?:\\s*(?<plus>\\+)|\\s*(?:-|–|to|الي|او)\\s*(?<b>\\d{1,3}))?\\s*(?<unit>${YEAR_UNIT})?(?![\\p{L}\\p{N}])`, 'gu');
  for (const m of t.matchAll(re)) {
    const g = m.groups!;
    const before = t.slice(Math.max(0, m.index! - 45), m.index!);
    const after = t.slice(m.index! + m[0].length, m.index! + m[0].length + 45);
    const anchored = new RegExp(`${EXP}[^\\d.!?;]{0,30}$`, 'u').test(before) || new RegExp(`^\\s*(?:of\\s+|من\\s+)?${EXP}(?![\\p{L}])`, 'u').test(after);
    // A bare years range is a common qualifications bullet (also used by JSearch).
    if ((!anchored && !(g.b && g.unit)) || (!g.unit && !g.bound) || (!anchored && Number(g.a) >= 15)) continue;
    let min: number | null = Number(g.a), max: number | null = g.b ? Number(g.b) : null;
    if (g.bound && new RegExp(`^${MAX}$`, 'u').test(g.bound)) { max = min; min = null; }
    if (/^\s*علي الاقل/u.test(after)) max = null;
    results.push({ index: m.index!, min, max, explicit: true, preferred: preferredSpan(numericClause, m.index!, m.index! + m[0].length) });
  }
  // A singular Arabic year can carry its own count.
  const singular = new RegExp(`${EXP}\\s+سنه(?:\\s+1)?(?![\\p{L}])|سنه\\s+(?:من\\s+)?${EXP}`, 'gu');
  for (const m of t.matchAll(singular)) results.push({ index: m.index!, min: 1, max: null, explicit: true, preferred: preferredSpan(numericClause, m.index!, m.index! + m[0].length) });
  const fresh = /(?<![\p{L}\p{N}])(?:fresh graduates?|fresh grad|حديث التخرج|حديثي التخرج|حديثي تخرج|بدون خبره|no experience required|لا يشترط خبره)(?![\p{L}\p{N}])/gu;
  for (const m of t.matchAll(fresh)) {
    const noExperience = /no experience required|لا يشترط خبره/u.test(m[0]);
    if (!noExperience && results.some((r) => r.explicit)) continue;
    results.push({ index: m.index!, min: 0, max: noExperience ? null : 1, explicit: false, preferred: preferredSpan(numericClause, m.index!, m.index! + m[0].length) });
  }
  return results.sort((a, b) => a.index - b.index || Number(b.explicit) - Number(a.explicit));
}
function setYears(r: JobRequirements, min: number | null, max: number | null) {
  r.minYears = min === null || !Number.isFinite(min) ? null : Math.max(0, Math.min(40, min));
  r.maxYears = max === null || !Number.isFinite(max) ? null : Math.max(0, Math.min(50, max));
  if (r.minYears !== null && r.maxYears !== null && r.minYears > r.maxYears) {
    r.minYears = r.maxYears = null; r.conflicts.push('experience');
  }
}

export function extractJobRequirements(title: string, description: string): JobRequirements {
  const r = empty();
  const parts = clauses(`${title}\n${description}`);
  const genders = new Set<'male' | 'female'>();
  const allGenders = new Set<string>();
  let both = false, residencySeen = false;
  const experiences: ReturnType<typeof experience> = [];
  for (const c of parts) {
    const gh = genderMentions(c);
    for (const h of mentions(c, WEAK_GENDER, true)) allGenders.add(h.id);
    for (const h of gh) { allGenders.add(h.id); if (!preferred(c, h.start, h.end)) genders.add(h.id); }
    both ||= mentions(c, { both: BOTH }).length > 0;
    const mh = mentions(c, MILITARY);
    if (mh.some((h) => !preferred(c, h.start, h.end)) && !mentions(c, { negation: ['لا يشترط', 'غير مطلوب', 'مش شرط', 'not required', 'not a must'] }).length) r.militaryRequired = true;
    certificateGroups(c, r);
    if (!residencySeen) {
      const rc = residencyClause(c);
      const h = mentions(rc, RESIDENCY)[0];
      if (h) {
        residencySeen = true;
        if (!preferred(rc, h.start, h.end)) setResidency(r,
          rc.tokens.slice(h.end, h.end + 6).map((t) => t.word).join(' '),
          rc.tokens.slice(h.start, h.end + 6).map((t) => t.word).join(' '));
      }
    }
    for (const phrase of nationalityPhrases(c.text)) {
      const at = c.text.indexOf(phrase);
      if (preferredSpan(c, at, at + phrase.length)) continue;
      const mapped = mapNationality(phrase);
      if (mapped && 'codes' in mapped) r.nationalities = [...new Set([...(r.nationalities ?? []), ...mapped.codes])].sort(compare);
    }
    for (const segment of c.text.split(/[,،]/u)) experiences.push(...experience(clause(segment)));
  }
  if (!both && allGenders.size === 1) r.gender = [...genders][0] ?? null;
  if (anyNationality(`${title} ${description}`)) { r.nationalities = null; r.other = r.other.filter((o) => o.field !== 'nationality'); }
  const first = experiences[0];
  if (first && !first.preferred) setYears(r, first.min, first.max);
  return canonical(r);
}

function canonical(r: JobRequirements): JobRequirements {
  const groups = new Map<string, CertificateGroup>();
  const otherRows = [...r.other];
  for (const g of r.certificates) {
    const ids = sortedIds(SANAD_CERTIFICATE_IDS, g.anyOf);
    // Preserve oversized OR lists for review: splitting them would incorrectly create AND demands.
    if (ids.length > 6) otherRows.push({ field: 'certificate', text: short(ids.join(' or ')) });
    else if (ids.length) groups.set(ids.join(','), { anyOf: ids });
  }
  const orderedGroups = [...groups.entries()].sort(([a], [b]) => compare(a, b));
  for (const [, g] of orderedGroups.slice(10)) otherRows.push({ field: 'certificate', text: short(g.anyOf.join(' or ')) });
  const other = new Map<string, OtherRequirement>();
  for (const o of otherRows) {
    const key = `${o.field}:${normalizeText(o.text)}`;
    const prior = other.get(key);
    if (!prior || compare(o.text, prior.text) < 0) other.set(key, { field: o.field, text: short(o.text) });
  }
  return { ...r, certificates: orderedGroups.slice(0, 10).map(([, g]) => g),
    preferredCertificates: sortedIds(SANAD_CERTIFICATE_IDS, r.preferredCertificates),
    other: [...other.entries()].sort(([a], [b]) => compare(a, b)).slice(0, 10).map(([, o]) => o),
    conflicts: REQUIREMENT_FIELDS.filter((f) => r.conflicts.includes(f)) };
}
export function unionRequirements(list: readonly JobRequirements[]): JobRequirements | null {
  if (!list.length) return null;
  const r = empty(list.every((x) => x.source === list[0].source) ? list[0].source : 'merged');
  r.version = list.every((x) => x.version === list[0].version) ? list[0].version : 'mixed';
  r.conflicts = list.flatMap((x) => x.conflicts);
  const genders = [...new Set(list.flatMap((x) => x.gender ? [x.gender] : []))];
  if (genders.length === 1) r.gender = genders[0];
  else if (genders.length > 1) r.conflicts.push('gender');
  r.militaryRequired = list.some((x) => x.militaryRequired);
  const nationalities = list.flatMap((x) => x.nationalities ? [x.nationalities] : []);
  if (nationalities.length) {
    const intersection = [...new Set(nationalities[0])].filter((code) => nationalities.every((ns) => ns.includes(code))).sort(compare);
    if (intersection.length) r.nationalities = intersection;
    else r.conflicts.push('nationality');
  }
  const mins = list.flatMap((x) => x.minYears === null ? [] : [x.minYears]);
  const maxs = list.flatMap((x) => x.maxYears === null ? [] : [x.maxYears]);
  setYears(r, mins.length ? Math.max(...mins) : null, maxs.length ? Math.min(...maxs) : null);
  const residences = list.flatMap((x) => x.residency ? [x.residency] : []);
  const keys = new Set(residences.map((x) => `${x.governorate}|${x.metro}`));
  if (keys.size === 1) r.residency = [...residences].sort((a, b) => compare(a.text, b.text))[0];
  else if (keys.size > 1) r.conflicts.push('residency');
  r.certificates = list.flatMap((x) => x.certificates);
  r.preferredCertificates = list.flatMap((x) => x.preferredCertificates);
  r.other = list.flatMap((x) => x.other);
  return canonical(r);
}
export function mergeParsedRequirements(code: JobRequirements, parsed: SanadJobParsed['requirements']): JobRequirements {
  const r = empty('llm');
  r.gender = parsed.gender;
  r.militaryRequired = parsed.militaryServiceRequired;
  setYears(r, parsed.minYears, parsed.maxYears);
  if (parsed.nationality) {
    const n = mapNationality(parsed.nationality);
    if (n && 'codes' in n) r.nationalities = n.codes;
    else if (n) r.other.push({ field: 'nationality', text: n.other });
    else if (!anyNationality(parsed.nationality)) r.other.push({ field: 'nationality', text: short(parsed.nationality) });
  }
  for (const text of parsed.certificates) {
    const ids = extractCertificateMentions(text);
    if (ids.length) r.certificates.push({ anyOf: ids });
    else r.other.push({ field: 'certificate', text: short(text) });
  }
  if (parsed.residency) setResidency(r, parsed.residency);
  return { ...unionRequirements([code, canonical(r)])!, source: 'merged' };
}
