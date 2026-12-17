/**
 * Deterministic derived requirements. Keep aliases in normalizeText form.
 * Public posting text is retained separately (capped by normalizePosting and persisted by the job store).
 */
import { normalizeText } from '@/lib/funnel/arabic';
import { SANAD_ROLES } from './roles';
import { GOVERNORATE_ALIASES, resolvePlace } from './places';
import type { SanadJobParsed } from './schema';
import {
  REQUIREMENT_FIELDS, REQUIREMENTS_EXTRACT_VERSION, SANAD_CERTIFICATE_IDS, SANAD_TEXT_SKILL_IDS,
  type CertificateGroup, type JobRequirements, type OtherRequirement, type SanadCertificateId, type SanadSkillId,
} from './vocab';

const SKILLS: Readonly<Record<(typeof SANAD_TEXT_SKILL_IDS)[number], readonly string[]>> = {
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
const CERTIFICATES: Readonly<Record<SanadCertificateId, readonly string[]>> = {
  cma: ['cma', 'certified management accountant'], cpa: ['cpa', 'certified public accountant'], acca: ['acca'],
  cia: ['cia', 'certified internal auditor'], cfa: ['cfa', 'chartered financial analyst'],
  dipifr: ['dipifr', 'dip ifr', 'diploma in ifrs'], pmp: ['pmp', 'project management professional'],
  leed: ['leed', 'leed ap', 'leed green associate'],
  eng_syndicate: ['نقابه المهندسين', 'بنقابه المهندسين', 'لنقابه المهندسين', 'عضويه النقابه', 'كارنيه النقابه', 'engineers syndicate', 'engineering syndicate', 'syndicate membership', 'syndicate card'],
  driving_license: ['driving license', 'driving licence', 'driver license', 'driver s license', 'رخصه قياده', 'رخصه القياده', 'رخصه سواقه', 'رخصه سياقه'],
  own_car: ['own car', 'own a car', 'has a car', 'have a car', 'private car', 'يمتلك سياره', 'تمتلك سياره', 'امتلاك سياره', 'سياره خاصه', 'عربيه خاصه'],
};

interface Token { word: string; start: number; end: number }
interface Clause { text: string; tokens: Token[]; preferredDefault?: boolean }
interface Mention<T extends string> { id: T; start: number; end: number; charStart: number; charEnd: number }
const compare = (a: string, b: string) => a < b ? -1 : a > b ? 1 : 0;
const words = (s: string) => normalizeText(s).replace(/[^\p{L}\p{N}]+/gu, ' ').trim().split(/\s+/).filter(Boolean);
function clause(text: string): Clause {
  const t = normalizeText(text);
  return { text: t, tokens: [...t.matchAll(/[\p{L}\p{N}]+/gu)].map((m) => {
    // Only detach one Arabic proclitic before Latin text; Arabic cue words stay intact.
    const prefix = /^[وفبلك](?=\p{Script=Latin})/u.test(m[0]) ? 1 : 0;
    return { word: m[0].slice(prefix), start: m.index! + prefix, end: m.index! + m[0].length };
  }) };
}
// Split BEFORE normalizeText: it collapses newlines into spaces.
const clauses = (s: string) => s.split(/[.!?;؛\n\r•|]+|\s[-–]\s/u).map(clause);
// Dictionaries are immutable after initialization; inline dictionaries are weakly held.
const aliasEntries = new WeakMap<object, readonly { id: string; alias: string; parts: string[] }[]>();
function mentions<T extends string>(c: Clause, dict: Readonly<Record<T, readonly string[]>>, conjunction = false): Mention<T>[] {
  let entries = aliasEntries.get(dict);
  if (!entries) {
    entries = (Object.entries(dict) as [T, readonly string[]][]).flatMap(([id, aliases]) => aliases.map((alias) => ({ id, alias, parts: words(alias) })))
      .sort((a, b) => b.alias.length - a.alias.length || compare(a.alias, b.alias));
    aliasEntries.set(dict, entries);
  }
  const consumed = new Set<number>();
  const hits: Mention<T>[] = [];
  for (const e of entries) for (let i = 0; i + e.parts.length <= c.tokens.length; i++) {
    const attached = conjunction && c.tokens[i].word === `و${e.parts[0]}`;
    if (!e.parts.every((p, j) => !consumed.has(i + j) && (c.tokens[i + j].word === p || (j === 0 && attached)))) continue;
    const end = i + e.parts.length;
    if (['cma', 'cpa', 'acca', 'cia'].includes(e.id) && /^(firm|firms|approved|employer|careers|global|jobs|cgm)$/.test(c.tokens[end]?.word ?? '')) continue;
    if (e.id === 'excel' && c.tokens[end - 1].word === 'excel'
      && (c.tokens[end - 2]?.word === 'to' || /^(in|at)$/.test(c.tokens[end]?.word ?? ''))) continue;
    hits.push({ id: e.id as T, start: i, end, charStart: c.tokens[i].start + (attached ? 1 : 0), charEnd: c.tokens[end - 1].end });
    for (let j = i; j < end; j++) consumed.add(j);
  }
  return hits.sort((a, b) => a.start - b.start);
}
const sortedIds = <T extends string>(order: readonly T[], ids: readonly T[]) => order.filter((id) => ids.includes(id));
const CUES = {
  required: ['يشترط', 'شرط', 'لازم', 'ضروري', 'مطلوب', 'must', 'required', 'mandatory', 'essential', 'should have', 'holder of'],
  preferred: ['يفضل', 'ويفضل', 'يستحسن', 'ميزه', 'ميزه اضافيه', 'يعتبر ميزه', 'افضليه', 'مميزات اضافيه', 'preferred', 'preferably', 'plus', 'pluses', 'bonus', 'advantage', 'advantages', 'desired', 'desirable', 'nice to have', 'good to have',
    'helpful', 'beneficial', 'an asset', 'a bonus', 'welcome', 'welcomed', 'would be good', 'is good'],
};
const NEGATION = { negation: ['not required', 'not a must', 'not mandatory', 'not necessary', 'optional',
  'لا يشترط', 'غير مطلوب', 'غير مطلوبه', 'مش شرط', 'مش مطلوب', 'مش مطلوبه', 'غير ضروري', 'مش ضروري', 'غير اساسي'] };
function itemBounds(c: Clause, start: number, end: number): [number, number] {
  let first = start, last = end;
  while (first > 0 && !/[,،]/u.test(c.text.slice(c.tokens[first - 1].end, c.tokens[first].start))) first--;
  while (last < c.tokens.length && !/[,،]/u.test(c.text.slice(c.tokens[last - 1].end, c.tokens[last].start))) last++;
  return [first, last];
}
function negated(c: Clause, start: number, end: number): boolean {
  const [first, last] = itemBounds(c, start, end);
  const negative = mentions(c, NEGATION).filter((h) => h.start >= first && h.end <= last
    && (h.start >= end ? h.start - end < 4 : h.end <= start ? start - h.end < 4 : true));
  if (!negative.length) return false;
  const qualifications = mentions(c, QUALIFICATIONS, true);
  return negative.some((h) => {
    const from = h.start >= end ? end : h.end, to = h.start >= end ? h.start : start;
    if (c.tokens.slice(from, to).some((t) => /^(?:and|or|but|و|او|لكن|بس)$/u.test(t.word))) return false;
    return !qualifications.some((q) => q.start >= from && q.end <= to && cuePreference(c, q.start, q.end) === false);
  });
}
/** Undefined means no local cue; callers then use the section default. */
function cuePreference(c: Clause, start: number, end: number,
  scope?: { first: number; last: number; back: number; ahead: number }): boolean | undefined {
  const [first, last] = scope ? [scope.first, scope.last] : itemBounds(c, start, end);
  const negative = mentions(c, NEGATION);
  let best: { distance: number; ahead: boolean; preferred: boolean } | null = null;
  for (const cue of mentions(c, CUES)) {
    if (cue.start < first || cue.end > last || negative.some((h) => cue.start < h.end && cue.end > h.start)) continue;
    const ahead = cue.start >= end;
    // «ويفضل» starts the next qualification, rather than qualifying the preceding one.
    if (scope && ahead && c.tokens[cue.start].word === 'ويفضل') continue;
    const distance = ahead ? cue.start - end : start - cue.end;
    if (distance < 0 || distance >= (ahead ? scope?.ahead ?? 4 : scope?.back ?? 6)) continue;
    if (!best || distance < best.distance || (distance === best.distance && ahead && !best.ahead)) best = { distance, ahead, preferred: cue.id === 'preferred' };
  }
  return best?.preferred;
}
function preferred(c: Clause, start: number, end: number): boolean {
  return cuePreference(c, start, end) ?? c.preferredDefault ?? false;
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
    const mentionsInClause = mentions(c, SKILLS);
    const hits = mentionsInClause.filter((m) => {
      const token = c.tokens[m.start].word;
      if (token !== 'p6' && token !== 'plc') return true;
      const [first, last] = itemBounds(c, m.start, m.end);
      const local = c.tokens.slice(first, last).map((t) => t.word);
      const skillsLabel = /(?:^| )(?:skills?|proficiency|مهارات|المهارات)(?: |$)/u.test(local.join(' '));
      if (token === 'p6') {
        return skillsLabel || local.some((w) => /^(?:primavera|scheduling|schedule|schedules|planning|planner|بريمافيرا|تخطيط|جدوله)$/u.test(w))
          || mentionsInClause.some((h) => h.start >= first && h.end <= last
            && (h.id === 'ms_project' || (h.id === 'primavera' && h !== m)))
          || (/[،,/]/u.test(c.text) && mentionsInClause.some((h) => h !== m)
            && c.tokens.every((t, i) => /^(?:and|or|و|او)$/u.test(t.word)
              || mentionsInClause.some((h) => i >= h.start && i < h.end)));
      }
      // A trailing PLC after a company name is a legal form, not a control-system skill.
      const technical = skillsLabel || local.some((w) => /^(?:programming|programmer|programmers|scada|automation|controls?|controllers?|ladder|siemens|allen|bradley|برمجه|تحكم)$/u.test(w));
      const before = c.tokens[m.start - 1]?.word;
      const after = c.tokens[m.end]?.word;
      const skillPrefix = /^(?:and|or|in|with|of|using|knowledge|experience|proficiency|skills?|و|او|في)$/u.test(before ?? '');
      if (m.start > first && !skillPrefix
        && /^(?:is|are|was|has|have|hiring|seeks|seeking|requires|recruiting|careers|jobs|company|group)$/u.test(after ?? '')) return false;
      const companySuffix = m.start > first && !skillPrefix && m.end === last;
      return technical || !companySuffix;
    }).map((m) => m.id);
    if (hits.some((id) => ['etabs', 'sap2000', 'staad'].includes(id)) && c.tokens.some((t) => t.word === 'safe')) hits.push('csi_safe');
    return hits;
  });
  return sortedIds(SANAD_TEXT_SKILL_IDS, ids);
}
export function extractCertificateMentions(text: string): SanadCertificateId[] {
  return sortedIds(SANAD_CERTIFICATE_IDS, clauses(text).flatMap((c) => certificateRuns(c).flatMap((run) => {
    if (sharedCertificateNegation(c, run)) return [];
    return run.hits.filter((m) => !negated(c, m.start, m.end)).map((m) => m.id);
  })));
}
// Strip descriptors before classifying each edge. Commas inherit the next explicit edge in the run.
function certificateEdge(glue: string): 'and' | 'or' | 'comma' | 'bare' | null {
  let t = normalizeText(glue);
  // Keep local cues in the run so they can override the shared cue without hiding later mentions.
  for (const cue of mentions(clause(t), CUES).reverse()) {
    t = t.slice(0, cue.charStart) + (t.slice(cue.charStart, cue.charEnd) === 'ويفضل' ? ' و ' : ' ') + t.slice(cue.charEnd);
  }
  t = t.replace(/\b(?:a|an|the|certifications?|certificates?|certified|holders?)\b|حاصل علي|شهاده|زماله/gu, ' ')
    .replace(/\band\s*\/\s*or\b|و\s*\/\s*او|و\s+او/gu, 'or');
  const connectors = t.match(/and\/or|\band\b|\bor\b|او|و|[,&/،]/gu) ?? [];
  if (t.replace(/and\/or|\band\b|\bor\b|او|و|[,&/،\s]/gu, '')) return null;
  if (connectors.some((x) => ['and', 'و', '&'].includes(x))) return 'and';
  if (connectors.some((x) => ['or', 'او', '/', 'and/or'].includes(x))) return 'or';
  return connectors.length ? 'comma' : 'bare';
}
interface CertificateRun { hits: Mention<SanadCertificateId>[]; edges: ('and' | 'or' | 'bare')[] }
function certificateRuns(c: Clause): CertificateRun[] {
  const hits = mentions(c, CERTIFICATES, true);
  const runs: CertificateRun[] = [];
  for (let i = 0; i < hits.length;) {
    const run = [hits[i++]];
    const edges: NonNullable<ReturnType<typeof certificateEdge>>[] = [];
    while (i < hits.length) {
      const edge = certificateEdge(c.text.slice(run[run.length - 1].charEnd, hits[i].charStart));
      if (edge === null) break;
      edges.push(edge); run.push(hits[i++]);
    }
    runs.push({ hits: run, edges: edges.map((edge, j) => edge === 'comma'
      ? edges.slice(j + 1).find((e) => e === 'and' || e === 'or') ?? 'or' : edge) });
  }
  return runs;
}
function certificateOwnCue(c: Clause, run: CertificateRun, i: number): boolean | undefined {
  const h = run.hits[i];
  const [first, last] = itemBounds(c, h.start, h.end);
  return cuePreference(c, h.start, h.end, {
    first: Math.max(first, run.hits[i - 1]?.end ?? 0), last: Math.min(last, run.hits[i + 1]?.start ?? c.tokens.length),
    back: 2, ahead: 2,
  });
}
function sharedCertificateNegation(c: Clause, run: CertificateRun): boolean {
  return run.hits.length > 1 && run.edges.every((e) => e === 'or')
    && run.hits.every((_, i) => certificateOwnCue(c, run, i) === undefined)
    && negated(c, run.hits[0].start, run.hits[run.hits.length - 1].end);
}
function certificateGroups(c: Clause, r: JobRequirements) {
  for (const run of certificateRuns(c)) {
    if (sharedCertificateNegation(c, run)) continue;
    let group: SanadCertificateId[] = [];
    // Internal commas belong to the run; itemBounds only limits cues outside its complete span.
    const runPreferred = preferred(c, run.hits[0].start, run.hits[run.hits.length - 1].end);
    const flush = () => { if (group.length) r.certificates.push({ anyOf: group }); group = []; };
    let previousPreferred: boolean | undefined;
    for (let j = 0; j < run.hits.length; j++) {
      const ownPreferred = certificateOwnCue(c, run, j) ?? runPreferred;
      if (j) {
        const edge = run.edges[j - 1];
        if (edge === 'and' || edge === 'bare' || ownPreferred !== previousPreferred) flush();
      }
      previousPreferred = ownPreferred;
      const h = run.hits[j];
      if (negated(c, h.start, h.end)) continue;
      if (ownPreferred) r.preferredCertificates.push(h.id);
      else group.push(h.id);
    }
    flush();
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
  // Review round 2, S2#9: nationalities Egyptian postings restrict to; a code fails a mismatching profile.
  SD: ['سوداني', 'سودانيه', 'سودانيين', 'سودانيون', 'sudanese'],
  SY: ['سوري', 'سوريه', 'سوريين', 'سوريون', 'syrian', 'syrians'],
  PS: ['فلسطيني', 'فلسطينيه', 'فلسطينيين', 'فلسطينيون', 'palestinian', 'palestinians'],
  IQ: ['عراقي', 'عراقيه', 'عراقيين', 'عراقيون', 'iraqi', 'iraqis'],
  YE: ['يمني', 'يمنيه', 'يمنيين', 'يمنيون', 'yemeni', 'yemenis'],
  LY: ['ليبي', 'ليبيه', 'ليبيين', 'ليبيون', 'libyan', 'libyans'],
  LB: ['لبناني', 'لبنانيه', 'لبنانيين', 'لبنانيون', 'lebanese'],
};
const NATIONALITY_ALIASES = Object.fromEntries(Object.entries(NATIONALITIES).map(([code, aliases]) => [code,
  [...new Set(aliases.flatMap((a) => /^[\p{Script=Arabic}]+$/u.test(a) && !a.startsWith('ال') ? [a, `ال${a}`] : [a]))],
]));
const anyNationality = (text: string) => mentions(clause(text), { any: [
  'any nationality', 'nationality any', 'all nationalities', 'regardless of nationality',
  'جميع الجنسيات', 'اي جنسيه', 'الجنسيه اي', 'بغض النظر عن الجنسيه',
] }).length > 0;
const ARAB_NATIONALITY = new Set(['عربي', 'عربيه', 'arab', 'arabic']);
const LANGUAGE_WORDS = new Set(['english', 'arabic', 'french', 'german', 'italian', 'spanish', 'chinese', 'russian', 'turkish',
  'انجليزي', 'انجليزيه', 'عربي', 'عربيه', 'فرنساوي', 'فرنسي', 'فرنسيه', 'الماني', 'المانيه', 'ايطالي', 'اسباني', 'تركي', 'روسي', 'صيني', 'لغه', 'اللغه']);
function nationalityWord(word: string): boolean {
  if (LANGUAGE_WORDS.has(word) || LANGUAGE_WORDS.has(word.replace(/^ال/u, ''))) return false;
  return ARAB_NATIONALITY.has(word) || Object.values(NATIONALITY_ALIASES).some((xs) => xs.includes(word))
    || /^[a-z]{3,}(?:an|ian|ese|i|ish)$/u.test(word) || /^[\p{Script=Arabic}]+(?:ي|يه|ين|يون)$/u.test(word);
}
function nationalityPhrases(text: string): string[] {
  const c = clause(text);
  const phrases: string[] = [];
  // Preserve the parser helper's explicit Arab wording; intake ignores it as before.
  const nat = (i: number) => ARAB_NATIONALITY.has(c.tokens[i]?.word ?? '') || nationalityWord(c.tokens[i]?.word ?? '')
    || (c.tokens[i]?.word.startsWith('و') && nationalityWord(c.tokens[i].word.slice(1)));
  const connector = (i: number) => ['or', 'and', 'او', 'و'].includes(c.tokens[i]?.word ?? '');
  for (const label of mentions(c, { label: ['الجنسيه', 'nationality', 'nationals'] })) {
    let first = label.start, last = label.end;
    // Lists stop at the first non-nationality item/word; never swallow age or other fields.
    const knownBefore = mentions(clause(c.tokens[first - 1]?.word ?? ''), NATIONALITY_ALIASES, true).length > 0;
    if (nat(last) && !knownBefore) {
      last++;
      while (last < c.tokens.length) {
        if (connector(last) && nat(last + 1)) last += 2;
        else if (nat(last) && (/[,،/]/u.test(c.text.slice(c.tokens[last - 1].end, c.tokens[last].start)) || c.tokens[last].word.startsWith('و'))) last++;
        else break;
      }
    } else if (nat(first - 1)) {
      first--;
      while (first > 0) {
        if (connector(first - 1) && nat(first - 2)) first -= 2;
        else if (nat(first - 1) && (/[,،/]/u.test(c.text.slice(c.tokens[first - 1].end, c.tokens[first].start)) || c.tokens[first].word.startsWith('و'))) first--;
        else break;
      }
    } else continue;
    phrases.push(c.text.slice(c.tokens[first].start, c.tokens[last - 1].end));
  }
  for (const h of mentions(c, { egypt: ['للمصريين فقط', 'للمصريين', 'مصريين فقط', 'egyptians only', 'only egyptians'] })) {
    phrases.push(c.text.slice(h.charStart, h.charEnd));
  }
  // S2#9: «Sudanese only», «للسوريين فقط», «only Egyptians or Jordanians» restrict without a nationality label.
  // Arabic needs a known plural nationality («للخريجين فقط» is not one); English also takes a nationality-shaped word
  // that is not a language or a place («Dokki only»).
  const only = (i: number) => ['only', 'فقط'].includes(c.tokens[i]?.word ?? '');
  const restricted = (i: number) => {
    const w = (c.tokens[i]?.word ?? '').replace(/^لل(?=\p{L}{3})/u, 'ال');
    return [w, w.replace(/^و(?=\p{L}{3})/u, '')].some((v) => !LANGUAGE_WORDS.has(v)
      // An Arabic singular after a noun is an adjective («السوق المصري فقط»): people are plural («مصريين فقط»).
      && (Object.values(NATIONALITY_ALIASES).some((xs) => xs.includes(v)) && (!/^\p{Script=Arabic}+$/u.test(v) || /(?:ين|يون)$/u.test(v))
        || (/^[a-z]{3,}(?:an|ian|ese|i|ish)$/u.test(v) && !resolvePlace(v).matched.length)));
  };
  for (let i = 0; i < c.tokens.length; i++) {
    let first = i, last = i + 1;
    if (restricted(i) && only(i + 1)) {
      while (connector(first - 1) && restricted(first - 2)) first -= 2;
      last = i + 2;
    } else if (only(i) && restricted(i + 1)) {
      last = i + 2;
      while (connector(last) && restricted(last + 1)) last += 2;
    } else continue;
    phrases.push(c.text.slice(c.tokens[first].start, c.tokens[last - 1].end));
  }
  return [...new Set(phrases)];
}
/** Also accepts a bare nationality value, as supplied by the parser. Intake enforces the anchors. */
export function mapNationality(text: string): { codes: string[] } | { other: string } | null {
  const t = normalizeText(text);
  if (!t || anyNationality(t)) return null;
  const phrases = nationalityPhrases(t);
  if (!phrases.length && !/^[\p{L}]+(?:(?:\s*[,،/]\s*|\s+(?:or|and|او|و)\s+)[\p{L}]+|\s+و[\p{L}]+)*$/u.test(t)) return null;
  const value = phrases.length ? phrases.join(' , ') : t;
  const c = clause(value.replace(/للمصريين/gu, 'مصريين'));
  const hits = mentions(c, NATIONALITY_ALIASES, true);
  const remainder = c.tokens.filter((_, i) => !hits.some((h) => i >= h.start && i < h.end)).map((x) => x.word)
    .filter((w) => !['الجنسيه', 'nationality', 'nationals', 'only', 'فقط', 'او', 'و', 'or', 'and'].includes(w));
  if (remainder.length && remainder.every((w) => ARAB_NATIONALITY.has(w))) return { other: short(phrases[0] ?? t) };
  if (remainder.some((w) => !nationalityWord(w.replace(/^و/u, '')) && !nationalityWord(w))) return null;
  if (!hits.length) return { other: short(phrases[0] ?? t) };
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
const TITLE_OCCUPATIONS = { occupation: [...Object.values(SANAD_ROLES).flatMap(role => role.aliases),
  'receptionist', 'موظف استقبال', 'موظفه استقبال'] };
const GENDER_CUES = { cue: ['فقط', 'بس', 'only', 'النوع', 'الجنس', 'gender', 'sex'] };
function genderMentions(c: Clause): Mention<'male' | 'female'>[] {
  const strong = mentions(c, STRONG_GENDER, true);
  const weak = mentions(c, WEAK_GENDER, true);
  return [...strong, ...weak.filter((h) => {
    const [first, last] = itemBounds(c, h.start, h.end);
    const cues = mentions(c, GENDER_CUES).filter((x) => x.start >= first && x.end <= last);
    if (cues.some((x) => {
      const distance = x.start >= h.end ? x.start - h.end : h.start - x.end;
      return distance >= 0 && distance < 2 && (c.tokens[x.start].word !== 'بس' || (x.end === last && x.start >= h.end));
    })) return true;
    // Keep demographic age bullets, while experience's per-number guards reject their ages.
    const label = clause(c.tokens.slice(first, last).map((t) => t.word).join(' ')
      .replace(/(?<![\p{L}\p{N}])(?:1[5-9]|[2-9]\d)\s+\d{2}\s*(?:years?|yrs?|سنه|سنوات)(?![\p{L}\p{N}])/gu, ''));
    const allowed = mentions(label, { ...WEAK_GENDER, ...CUES, ...GENDER_CUES, label: ['candidates', 'applicants'] }, true);
    return label.tokens.every((t, i) => ['و', 'or', 'and'].includes(t.word)
      || allowed.some((x) => i >= x.start && i < x.end));
  })];
}
const BOTH = ['للجنسين', 'من الجنسين', 'both genders', 'any gender', 'regardless of gender',
  'irrespective of gender', 'all genders', 'بغض النظر عن النوع', 'بغض النظر عن الجنس', 'ذكور واناث', 'شباب وبنات'];

const MILITARY = { military: ['الخدمه العسكريه', 'خدمه عسكريه', 'التجنيد', 'تجنيد', 'موقف التجنيد', 'الموقف من التجنيد', 'military service', 'military status', 'military obligation', 'military obligations', 'conscription',
  // S2#9: Egyptian postings say «الجيش»; only service phrases count («متقاعدين من الجيش» is not a requirement).
  'انهاء الجيش', 'منهي الجيش', 'خلص الجيش', 'مخلص الجيش', 'اداء الجيش', 'الانتهاء من الجيش', 'الاعفاء من الجيش',
  'معفي من الجيش', 'موقف الجيش', 'الموقف من الجيش', 'موقفه من الجيش', 'army service'] };
const RESIDENCY = { residency: ['من سكان', 'سكان', 'المقيمين في', 'المقيمين ب', 'للمقيمين في', 'للمقيمين ب', 'مقيم في', 'مقيم ب', 'يقيم في', 'يقيم ب', 'القاطنين في', 'القاطنين ب', 'residents of', 'resident of', 'residing in', 'living in', 'must live in', 'must live near', 'lives in'] };
const QUALIFICATIONS = {
  certificate: Object.values(CERTIFICATES).flat(), military: MILITARY.military, residency: RESIDENCY.residency,
  gender: [...STRONG_GENDER.male, ...STRONG_GENDER.female, ...WEAK_GENDER.male, ...WEAK_GENDER.female],
  nationality: [...Object.values(NATIONALITY_ALIASES).flat(), 'nationality', 'الجنسيه'], experience: ['experience', 'exp', 'خبره', 'خبرات'],
};
function residencyClause(c: Clause): Clause {
  // Arabic ب is normally attached to the place, e.g. «المقيمين بالقاهره».
  return clause(c.text.replace(/((?:للمقيمين|المقيمين|مقيم|يقيم|القاطنين)\s+)ب(?=[\p{L}])/gu, '$1ب '));
}
function setResidency(r: JobRequirements, text: string, fallback = text) {
  const p = resolvePlace(text);
  const greaterCairo = /(?<![\p{L}\p{N}])(?:القاهره الكبري|greater cairo)(?![\p{L}\p{N}])/u.test(text);
  if (!p.nonEgypt && !p.conflict && (greaterCairo || (p.governorate && p.matched.every((a) => GOVERNORATE_ALIASES.has(a))))) {
    const next = { governorate: greaterCairo ? null : p.governorate, metro: greaterCairo ? 'greater_cairo' as const : p.metro, text: short(text) };
    if (r.conflicts.includes('residency')) return;
    if (r.residency && (r.residency.governorate !== next.governorate || r.residency.metro !== next.metro)) {
      r.residency = null; r.conflicts.push('residency');
    } else r.residency = next;
  } else if (text.trim()) r.other.push({ field: 'residency', text: short(fallback) });
}

// Extend roles.ts's experience-before/after anchoring with spelled numbers and bound qualifiers.
const NUMBER_WORDS: Record<string, number> = {
  eleven: 11, twelve: 12, thirteen: 13, fourteen: 14, fifteen: 15, sixteen: 16, seventeen: 17, eighteen: 18, nineteen: 19, twenty: 20,
  one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10,
  واحده: 1, ثلاث: 3, ثلاثه: 3, تلات: 3, تلاته: 3, اربع: 4, اربعه: 4, خمس: 5, خمسه: 5,
  ست: 6, سته: 6, سبع: 7, سبعه: 7, ثمان: 8, ثماني: 8, تمن: 8, تسع: 9, تسعه: 9, عشر: 10, عشره: 10,
};
const COMPOUND_NUMBERS: Record<string, number> = {
  'احدي عشر': 11, 'احد عشر': 11, 'اثني عشر': 12, 'اثنا عشر': 12, اتناشر: 12,
  'ثلاثه عشر': 13, تلاتاشر: 13, 'اربعه عشر': 14, اربعتاشر: 14, 'خمسه عشر': 15, خمستاشر: 15,
  'سته عشر': 16, ستاشر: 16, 'سبعه عشر': 17, سبعتاشر: 17, 'ثمانيه عشر': 18, تمنتاشر: 18,
  'تسعه عشر': 19, تسعتاشر: 19, عشرين: 20, عشرون: 20,
};
const YEAR_UNIT = '(?:years?|yrs?|سنوات|سنين|سنه|اعوام|عام|عاما)';
const EXP = '(?<![\\p{L}\\p{N}])(?:experience|exp|خبره|خبرات)(?![\\p{L}\\p{N}])';
const MAX = '(?:up to|maximum(?: of)?|max|not more than|no more than|لا تزيد عن|حتي|بحد اقصي)';
const MIN = '(?:at least|minimum(?: of)?|min|لا تقل عن|علي الاقل|اكثر من)';
interface ExperienceStatement { index: number; end: number; min: number | null; max: number | null; explicit: boolean; preferred: boolean }
const COMPANY_HISTORY = { company: ['company', 'firm', 'group', 'established', 'founded', 'since', 'history', 'serving', 'market', 'we', 'our',
  'شركه', 'شركتنا', 'مجموعه', 'تاسست', 'منذ', 'تاريخ', 'عريقه', 'السوق', 'لديها', 'لها'] };
function experience(c: Clause): ExperienceStatement[] {
  let t = c.text;
  for (const [phrase, n] of Object.entries(COMPOUND_NUMBERS).sort(([a], [b]) => b.length - a.length)) {
    t = t.replace(new RegExp(`(?<![\\p{L}\\p{N}])${phrase}(?![\\p{L}\\p{N}])`, 'gu'), String(n));
  }
  t = t.replace(/[\p{L}]+/gu, (w) => w === 'سنتين' || w === 'عامين' ? '2 سنوات' : NUMBER_WORDS[w] !== undefined ? String(NUMBER_WORDS[w]) : w)
    .replace(/سنه 1/gu, '1 سنه');
  const results: ReturnType<typeof experience> = [];
  const numericClause = { ...clause(t), preferredDefault: c.preferredDefault };
  const companyHistory = mentions(numericClause, COMPANY_HISTORY).length > 0;
  const guarded = (at: number, end: number, anchored: boolean) => {
    const firstNumber = numericClause.tokens.findIndex((x) => x.start >= at && /^\d+$/u.test(x.word));
    if (firstNumber < 0) return true;
    const [first, last] = itemBounds(numericClause, firstNumber, firstNumber + 1);
    const item = numericClause.tokens.slice(first, last).map((x) => x.word).join(' ');
    if (!anchored && /(?<![\p{L}\p{N}])(?:established|founded|since|history|serving|in business|in the market|تاسست|منذ|تاريخ|في السوق|عريقه)(?![\p{L}\p{N}])/u.test(item)) return true;
    for (let i = firstNumber; i < last && numericClause.tokens[i].start < end; i++) {
      if (!/^\d+$/u.test(numericClause.tokens[i].word)) continue;
      // Age governs its numbers until a new conjunct or an experience anchor begins.
      let ageStart = Math.max(first, i - 4);
      for (let j = ageStart; j < i; j++) if (/^(?:and|و|experience|exp|خبره|خبرات)$/u.test(numericClause.tokens[j].word)) ageStart = j + 1;
      if (numericClause.tokens.slice(ageStart, i).some((x) => /^(?:السن|سن|العمر|عمر|عمره|عمرها|age|aged|ages)$/u.test(x.word))) return true;
      if (/^\s*(?:(?:years?|yrs?)\s+old|(?:سنه|سنوات|عاما?)?\s*من العمر)/u.test(t.slice(numericClause.tokens[i].end))) return true;
    }
    return false;
  };
  const re = new RegExp(`(?<![\\p{L}\\p{N}])(?:(?<bound>${MAX}|${MIN})\\s*)?(?<a>\\d{1,3})(?:\\s*(?<plus>\\+)|\\s*(?:-|–|to|الي|او)\\s*(?<b>\\d{1,3}))?\\s*(?<unit>${YEAR_UNIT})?(?![\\p{L}\\p{N}])`, 'gu');
  for (const m of t.matchAll(re)) {
    const g = m.groups!;
    if (companyHistory && (Number(g.a) >= 15 || (g.b && Number(g.b) >= 15))) continue;
    const before = t.slice(Math.max(0, m.index! - 60), m.index!);
    const after = t.slice(m.index! + m[0].length, m.index! + m[0].length + 60);
    const anchored = new RegExp(`${EXP}[^\\d.!?;]{0,45}$`, 'u').test(before)
      || new RegExp(`^\\s*['’]?\\s*(?:of\\s+|من\\s+)?${EXP}`, 'u').test(after);
    if (guarded(m.index!, m.index! + m[0].length, anchored)) continue;
    const trailingMin = /^\s*(?:علي الاقل|فاكثر|او اكثر|or more|فما فوق|at least|minimum(?: of)?|min)(?![\p{L}])/u.test(after);
    const unanchoredMin = g.plus || trailingMin || (g.bound && new RegExp(`^${MIN}$`, 'u').test(g.bound));
    if ((!anchored && (!g.unit || (!g.b && !unanchoredMin))) || (!g.unit && !g.bound && !g.plus && !trailingMin) || (!anchored && Number(g.a) >= 15)) continue;
    let min: number | null = Number(g.a), max: number | null = g.b ? Number(g.b) : null;
    if (g.bound && new RegExp(`^${MAX}$`, 'u').test(g.bound)) { max = min; min = null; }
    results.push({ index: m.index!, end: m.index! + m[0].length, min, max, explicit: true, preferred: preferredSpan(numericClause, m.index!, m.index! + m[0].length) });
  }
  const singular = new RegExp(`${EXP}\\s+سنه(?![\\p{L}])|سنه\\s+(?:من\\s+)?${EXP}`, 'gu');
  for (const m of t.matchAll(singular)) results.push({ index: m.index!, end: m.index! + m[0].length, min: 1, max: null, explicit: true, preferred: preferredSpan(numericClause, m.index!, m.index! + m[0].length) });
  const fresh = /(?<![\p{L}\p{N}])(?:fresh graduates?|fresh grad|حديث التخرج|حديثي التخرج|حديثي تخرج|بدون خبره|no experience required|لا يشترط خبره)(?![\p{L}\p{N}])/gu;
  for (const m of t.matchAll(fresh)) {
    const noExperience = /no experience required|لا يشترط خبره/u.test(m[0]);
    results.push({ index: m.index!, end: m.index! + m[0].length, min: 0, max: noExperience ? null : 1, explicit: false, preferred: preferredSpan(numericClause, m.index!, m.index! + m[0].length) });
  }
  const ordered = results.sort((a, b) => a.index - b.index || Number(b.explicit) - Number(a.explicit));
  const routes: ExperienceStatement[] = [];
  let previous: ExperienceStatement | undefined;
  for (const statement of ordered.filter((x) => x.explicit && !x.preferred)) {
    const glue = previous ? t.slice(previous.end, statement.index) : '';
    const connectors = [...glue.matchAll(/(?<![\p{L}\p{N}])(?:or(?!\s+more\b)|او(?!\s+اكثر)|and|و)(?![\p{L}\p{N}])|\//gu)];
    const connector = connectors.at(-1)?.[0];
    if (previous && connector && ['or', 'او', '/'].includes(connector)) {
      const route = routes[routes.length - 1];
      const mins = [route.min, statement.min].filter((n): n is number => n !== null);
      const maxs = [route.max, statement.max].filter((n): n is number => n !== null);
      route.min = mins.length ? Math.min(...mins) : null;
      route.max = maxs.length ? Math.max(...maxs) : null;
      route.end = statement.end;
    } else routes.push({ ...statement });
    previous = statement;
  }
  return [...ordered.filter((x) => !x.explicit || x.preferred), ...routes].sort((a, b) => a.index - b.index);
}

function setYears(r: JobRequirements, min: number | null, max: number | null) {
  r.minYears = min === null || !Number.isFinite(min) ? null : Math.max(0, Math.min(40, min));
  r.maxYears = max === null || !Number.isFinite(max) ? null : Math.max(0, Math.min(50, max));
  if (r.minYears !== null && r.maxYears !== null && r.minYears > r.maxYears) {
    r.minYears = r.maxYears = null; r.conflicts.push('experience');
  }
}

const HEADING_WORDS = new Set(words([
  ...CUES.preferred, 'requirements qualifications skills responsibilities duties benefits what we offer about us additional information how to apply certifications certificates',
  'المتطلبات الشروط الموهلات المهام المسووليات المسيوليات المميزات نقدم المطلوب طريقه التقديم',
].join(' ')));
const REQUIRED_HEADING = { required: ['required', 'requirements', 'requirement', 'must', 'mandatory', 'essential', 'basic', 'minimum',
  'الشروط', 'المطلوب', 'يشترط', 'المتطلبات', 'الاساسيه'] };
function typedHeading(c: Clause): 'required' | 'preferred' | null {
  if (!c.tokens.length || c.tokens.length > 6 || !c.text.endsWith(':')) return null;
  if (mentions(c, REQUIRED_HEADING).length) return 'required';
  return mentions(c, { preferred: CUES.preferred }).length ? 'preferred' : null;
}
function heading(c: Clause): boolean {
  if (!c.tokens.length || c.tokens.length > 6) return false;
  if (nationalityPhrases(c.text).length || experience(c).length) return false;
  if (mentions(c, { ...CERTIFICATES, ...SKILLS, ...MILITARY, ...RESIDENCY, ...NATIONALITY_ALIASES,
    gender: [...STRONG_GENDER.male, ...STRONG_GENDER.female, ...WEAK_GENDER.male, ...WEAK_GENDER.female], experience: ['خبره', 'experience'] }, true).length) return false;
  return c.text.endsWith(':') || c.tokens.every((t) => HEADING_WORDS.has(t.word));
}
export function extractJobRequirements(title: string, description: string): JobRequirements {
  const r = empty();
  const genders = new Set<'male' | 'female'>();
  // Weak modifiers attached to occupations are requirements in titles only. Adjacency
  // excludes product/possessive uses such as “Women's Wear Sales”.
  const tc = clause(title), occupations = mentions(tc, TITLE_OCCUPATIONS);
  // S2#9: «Accountant (Female) Cairo» / «Accountant - Female - Cairo»: a modifier alone in its own title segment.
  const segment = (h: Mention<'male' | 'female'>) => {
    const before = tc.text.slice(0, h.charStart).trimEnd(), after = tc.text.slice(h.charEnd).trimStart();
    return (/[([]$/u.test(before) && /^[)\]]/u.test(after)) || (/(?:^|\s)[-–—|]$/u.test(before) && (!after || /^[-–—|](?:\s|$)/u.test(after)));
  };
  for (const h of mentions(tc, WEAK_GENDER, true)) {
    if ((h.start === 0 || h.end === tc.tokens.length || segment(h))
      && occupations.some(o => o.end === h.start || o.start === h.end)
      && !negated(tc, h.start, h.end) && !preferred(tc, h.start, h.end)) genders.add(h.id);
  }
  let both = false, preferredDefault = false;
  const experiences: ReturnType<typeof experience> = [];
  for (const part of clauses(`${title}\n${description}`)) {
    const type = typedHeading(part);
    if (type) { preferredDefault = type === 'preferred'; continue; }
    if (heading(part)) { preferredDefault = mentions(part, { preferred: CUES.preferred }).length > 0; continue; }
    const c = { ...part, preferredDefault };
    const gh = genderMentions(c);
    for (const h of gh) {
      if (negated(c, h.start, h.end)) continue;
      const restrictive = /^(?:فقط|only|بس)$/u.test(c.tokens[h.end]?.word ?? '')
        || c.tokens.slice(h.start, h.end).some((x) => ['فقط', 'only', 'بس'].includes(x.word));
      if (restrictive || !preferred(c, h.start, h.end)) {
        genders.add(h.id);
        const [first, last] = itemBounds(c, h.start, h.end);
        if (mentions(c, WEAK_GENDER, true).some((x) => {
          if (x.id === h.id || x.start < first || x.end > last || negated(c, x.start, x.end)) return false;
          const from = x.start >= h.end ? h.charEnd : x.charEnd, to = x.start >= h.end ? x.charStart : h.charStart;
          const glue = c.text.slice(from, to).trim();
          return words(glue).length <= 2 && (glue.includes('/')
            || mentions(clause(glue), { connector: ['or', 'and', 'و', 'او'] }).length > 0);
        })) both = true;
      }
    }
    both ||= mentions(c, { both: BOTH }).length > 0;
    if (mentions(c, MILITARY).some((h) => !negated(c, h.start, h.end) && !preferred(c, h.start, h.end))) r.militaryRequired = true;
    certificateGroups(c, r);
    const rc = { ...residencyClause(c), preferredDefault };
    for (const h of mentions(rc, RESIDENCY)) {
      if (negated(rc, h.start, h.end) || preferred(rc, h.start, h.end)) continue;
      const [, last] = itemBounds(rc, h.start, h.end);
      const end = Math.min(last, h.end + 6);
      setResidency(r, rc.tokens.slice(h.end, end).map((t) => t.word).join(' '), rc.tokens.slice(h.start, end).map((t) => t.word).join(' '));
    }
    for (const phrase of nationalityPhrases(c.text)) {
      const mappedList = mapNationality(phrase);
      for (const span of mentions(c, { phrase: [phrase] })) for (let i = span.start; i < span.end; i++) {
        let word = c.tokens[i].word.replace(/^للمصريين$/u, 'مصريين').replace(/^لل(?=\p{L}{3})/u, 'ال');
        if (['الجنسيه', 'nationality', 'nationals', 'or', 'and', 'او', 'و', 'only', 'فقط'].includes(word)) continue;
        if (!nationalityWord(word) && word.startsWith('و')) word = word.slice(1);
        if (!nationalityWord(word) || ARAB_NATIONALITY.has(word) || negated(c, i, i + 1) || preferred(c, i, i + 1)) continue;
        const mapped = mapNationality(word);
        if (mapped && 'codes' in mapped) r.nationalities = [...new Set([...(r.nationalities ?? []), ...mapped.codes])].sort(compare);
        else if (mapped && !(mappedList && 'codes' in mappedList)) r.other.push({ field: 'nationality', text: short(phrase) });
      }
    }
    experiences.push(...experience(c));
  }
  if (!both && genders.size === 1) r.gender = [...genders][0];
  if (anyNationality(`${title} ${description}`)) { r.nationalities = null; r.other = r.other.filter((o) => o.field !== 'nationality'); }
  const mandatory = experiences.filter((x) => !x.preferred);
  const explicit = mandatory.filter((x) => x.explicit);
  const selected = explicit.length ? explicit : mandatory;
  const mins = selected.flatMap((x) => x.min === null ? [] : [x.min]);
  const maxs = selected.flatMap((x) => x.max === null ? [] : [x.max]);
  setYears(r, mins.length ? Math.max(...mins) : null, maxs.length ? Math.min(...maxs) : null);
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
