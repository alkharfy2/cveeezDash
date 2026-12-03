import { makeClause, finishMaster, validateMaster } from '../cv/master';
import type { ClauseKind, MasterCv } from '../cv/types';
import { jobTextHash, type JobBrief } from '../cv/job-brief';
import { ARABIC_DUAL, ARABIC_RIGHT } from './structural-twin';

export const FUZZ_GENERATOR_VERSION = 'qa-fuzz-v1';
export const FUZZ_SHAPES = ['arabic_classes', 'harakat', 'tatweel', 'mixed_tools', 'prefix_waw', 'prefix_ba',
  'prefix_lam', 'prefix_al', 'prefix_ba_tatweel', 'acronyms', 'slashes', 'digits', 'date_hyphen', 'date_en_dash',
  'date_em_dash', 'date_ila', 'date_hatta', 'date_li', 'duration_years', 'duration_hours', 'percent_currency',
  'contacts', 'comma_wrap', 'long_bullet', 'arabic_names'] as const;
export type FuzzShape = typeof FUZZ_SHAPES[number];

/** Mulberry32, mixed with index before the first draw. No clock, models, customer
 * fixtures, storage or ambient randomness: (version, seed, index) owns every byte. */
function random(seed: number, index: number) {
  let state = ((seed >>> 0) ^ Math.imul(index + 1, 0x9e3779b1)) >>> 0;
  return () => {
    let n = state += 0x6d2b79f5;
    n = Math.imul(n ^ n >>> 15, n | 1);
    n ^= n + Math.imul(n ^ n >>> 7, n | 61);
    return ((n ^ n >>> 14) >>> 0) / 4294967296;
  };
}

export function generateFuzzCase(seed: number, index: number) {
  const rng = random(seed, index), pick = <T>(items: readonly T[]): T => items[Math.floor(rng() * items.length)];
  const lang = rng() < 0.5 ? 'ar' as const : 'en' as const;
  const word = (script = lang) => Array.from({ length: 3 }, () => pick(script === 'ar'
    ? ['زف', 'بش', 'ظق', 'ثن', 'غت', 'حم', 'خض', 'ؤر', 'ئى', 'اد']
    : ['zav', 'qep', 'vux', 'nib', 'fom', 'taz', 'xel', 'wug'])).join('');
  const prose = (n: number, script = lang) => Array.from({ length: n }, () => word(script)).join(' ');
  const tool = () => pick(['Excel', 'SQL', 'C++', 'Power BI', '.NET']);
  const values: Record<FuzzShape, string> = {
    arabic_classes: `${ARABIC_DUAL} ${ARABIC_RIGHT} ء لا لأ لإ لآ`,
    harakat: 'بِتٌّ ثًجٍ حُخَ شْصٰ', tatweel: 'زفـبشـظق',
    mixed_tools: `${prose(3, 'ar')} Excel SQL C++ Power BI .NET ${prose(3, 'ar')}`,
    prefix_waw: `${prose(2, 'ar')} و${tool()}`, prefix_ba: `${prose(2, 'ar')} ب${tool()}`,
    prefix_lam: `${prose(2, 'ar')} ل${tool()}`, prefix_al: `${prose(2, 'ar')} ال${tool()}`,
    prefix_ba_tatweel: `${prose(2, 'ar')} بـ${tool()}`, acronyms: `${prose(2)} (AP), (AR), (KPI)`,
    slashes: `${prose(2, 'ar')} Excel / Google Sheets`, digits: '0123456789 ٠١٢٣٤٥٦٧٨٩',
    date_hyphen: '2021 - 2024', date_en_dash: '٢٠٢١ – ٢٠٢٤', date_em_dash: '01/2021 — 12/2024',
    date_ila: '٢٠٢١ إلى ٢٠٢٤', date_hatta: '2021 حتى 2024', date_li: '٢٠٢١ لـ٢٠٢٤',
    duration_years: '٢٠٢١ - ٢٠٢٤ (٣ سنوات و١١ شهراً)', duration_hours: '(75 ساعة تدريبية)',
    percent_currency: `${prose(2, 'ar')} ٥٠٪ 50% ٥٠٠٠ جنيه $5,000`,
    contacts: `fuzz${index}@example.invalid https://example.invalid/fuzz/${seed}/${index}`,
    comma_wrap: Array.from({ length: 32 }, () => word()).join(lang === 'ar' ? '، ' : ', '),
    long_bullet: `${prose(28)} ${tool()} ${prose(10)}`.slice(0, 395),
    arabic_names: `${word('ar')} ${word('ar')}`,
  };
  // Independently selected features create combinations, rather than cycling canned CVs.
  const shapes = FUZZ_SHAPES.filter(() => rng() < 0.24).slice(0, 10);
  if (!shapes.length) shapes.push(pick(FUZZ_SHAPES));
  const clauses: MasterCv['clauses'] = [];
  const add = (kind: ClauseKind, text: string) => {
    const c = makeClause(`c${clauses.length + 1}`, kind, text, 'extracted', () => true);
    if (!c || c.text !== text) throw new Error('invalid_fuzz_clause');
    clauses.push(c); return c.id;
  };
  const dateShape = pick(['date_hyphen', 'date_en_dash', 'date_em_dash', 'date_ila', 'date_hatta', 'date_li'] as const);
  if (!shapes.includes(dateShape)) shapes.push(dateShape);
  // Every CV has contacts and all sections. English CVs always include invented Arabic names.
  for (const shape of ['contacts', ...(lang === 'en' ? ['arabic_names' as const] : [])] as FuzzShape[])
    if (!shapes.includes(shape)) shapes.push(shape);
  const bullets = shapes.filter(s => s !== 'contacts' && s !== dateShape).map(s => add('exp_bullet', values[s]));
  const name = add('name', prose(2));
  const headline = add('headline', prose(2));
  const master = finishMaster({ schemaVersion: 1, version: 1, hash: '', lang: 'mixed', clauses,
    sections: { name, headline, summary: [add('summary', prose(12))],
      contact: { email: add('email', `fuzz${index}@example.invalid`), phone: add('phone', '+20 100 000 0000'),
        location: add('location', prose(2)), links: [add('link', `https://example.invalid/fuzz/${seed}/${index}`)] },
      experiences: [{ id: 'x1', title: add('exp_title', prose(2)), company: add('exp_company', prose(2)),
        location: add('exp_location', prose(2)), dates: add('exp_dates', values[dateShape]), start: null, end: null,
        bullets: bullets.slice(0, 12) }],
      education: [{ id: 'e1', degree: add('edu_degree', word()), field: add('edu_field', word()),
        institution: add('edu_institution', prose(2)), dates: add('edu_dates', '2020'), end: null, notes: [add('edu_note', prose(3))] }],
      certifications: [{ id: 't1', name: add('cert_name', word()), issuer: add('cert_issuer', prose(2)), date: add('cert_date', '2023') }],
      courses: [{ id: 'r1', name: add('course_name', word()), provider: add('course_provider', word()), date: add('course_date', '2022') }],
      activities: [{ id: 'a1', name: add('activity_name', word()), organization: add('activity_organization', word()), date: add('activity_date', '2024') }],
      skills: Array.from({ length: 7 }, () => add('skill', word())),
      languages: [{ id: 'l1', name: add('language_name', word()), level: add('language_level', word()) }],
      projects: [{ id: 'p1', name: add('project_name', word()), description: add('project_desc', prose(8)) }] },
    source: { kinds: ['text'], textLayer: true, promptVersion: FUZZ_GENERATOR_VERSION }, reviewRequired: false, reviewReasons: [] });
  if (validateMaster(master).length) throw new Error('invalid_fuzz_master');
  const title = clauses.find(c => c.id === headline)!.text;
  const brief: JobBrief = { postingId: 'qa-fuzz', textHash: jobTextHash(title), briefVersion: 'brief-v1', parseVersion: null,
    language: lang, title, employerName: null, confidential: false, roleIds: [], track: null, subjectInstruction: null,
    requestedFields: [], keywords: { skillIds: [], certificateIds: [], roleTerms: [], terms: [title] }, parseOk: true, flags: [] };
  return { seed, index, lang, shapes, master, brief };
}
