/** Public posting data only. Parsing is lazy, free-pool and fenced against the current posting.
 * Hashes have no chronological order: the posting snapshot, not a worker's clock, owns freshness.
 */
import { createHash } from 'node:crypto';
import type { Firestore } from 'firebase-admin/firestore';
import { parseJobPost, MAX_POST_CHARS } from '../jobs/parse';
import { extractSkills, extractCertificateMentions } from '../jobs/requirements-extract';
import { SANAD_ROLES, classifyRole, type SanadRoleId } from '../jobs/roles';
import { getSanadLlmProviders } from '../llm/providers';
import type { SanadEnv, SanadLlmProvider } from '../llm/types';
import { collapseText, normalizeVerbatim } from './verbatim';

export const SANAD_JOB_BRIEFS_COLLECTION = 'sanad_job_briefs';
export const BRIEF_VERSION = 'brief-v1';
export interface JobBrief {
  postingId: string; textHash: string; briefVersion: 'brief-v1'; parseVersion: string | null;
  language: 'ar' | 'en' | 'mixed'; title: string; employerName: string | null; confidential: boolean;
  roleIds: string[]; track: string | null; subjectInstruction: string | null;
  requestedFields: { kind: 'expected_salary' | 'current_salary' | 'notice_period' | 'code' | 'other'; label: string; value: string | null }[];
  keywords: { skillIds: string[]; certificateIds: string[]; roleTerms: string[]; terms: string[] };
  parseOk: boolean; flags: ('parse_failed' | 'subject_not_verbatim' | 'field_not_verbatim' | 'truncated')[];
}
export interface BriefDeps {
  db: Firestore; env?: SanadEnv;
  /** Explicit injection for local fakes; production defaults always use the budgeted free pool. */
  providers?: readonly SanadLlmProvider[];
}
/** Normalize presentation whitespace/NFKC, preserving case and punctuation of literal application codes. */
export const jobTextHash = (description: string): string => createHash('sha256').update(collapseText(description.normalize('NFKC'))).digest('hex');
/** Letter counts exclude contacts/URLs. A minority script needs >=20% of letters to count as mixed. */
export function detectJobLanguage(text: string): JobBrief['language'] {
  const clean = stripContacts(text);
  const ar = (clean.match(/(?=\p{Script=Arabic})\p{L}/gu) ?? []).length;
  const en = (clean.match(/(?=\p{Script=Latin})\p{L}/gu) ?? []).length;
  if (!ar) return 'en';
  if (!en) return 'ar';
  return Math.min(ar, en) / (ar + en) >= .2 ? 'mixed' : ar > en ? 'ar' : 'en';
}
function stripContacts(text: string): string {
  return text.replace(/https?:\/\/\S+|www\.\S+|[\w.+-]+@[\w.-]+\.[a-z]{2,}|\b(?:[a-z\d-]+\.)+[a-z]{2,}(?:\/\S*)?/giu, ' ')
    .replace(/\+?[\d\u0660-\u0669\u06f0-\u06f9][\d\u0660-\u0669\u06f0-\u06f9\s().-]{6,}[\d\u0660-\u0669\u06f0-\u06f9]/gu, ' ');
}
const STOP = new Set(normalizeVerbatim(`a an the and or of to in on at for from with by as is are be we our you your this that
  it its not no do does did so than then there their these those also any all both if when where who which what
  will must have has should required preferred apply application applications email subject ref job jobs vacancy hiring looking
  experience years year skills requirements company please send cv include mention salary notice period
  في من على الي عن مع و او ان هذا هذه نحن انت هو هي كان يكون يجب مطلوب مطلوبه يشترط يفضل شركه كبري
  خبره سنوات سنه للعمل عمل وظيفه وظائف ارسال ارسل السيره الذاتيه البريد الالكتروني الايميل عنوان اكتب اسم الراتب المتوقع فتره الاخطار`).split(' '));
/** Title tokens first, then description tokens in first-occurrence order; never model-generated. */
export function distinctiveTerms(title: string, description: string): string[] {
  return [...new Set(normalizeVerbatim(stripContacts(`${title}\n${description}`)).split(' '))]
    .filter(t => t.length >= 3 && /\p{L}/u.test(t) && !/\p{N}/u.test(t) && !STOP.has(t)).slice(0, 40);
}
export function jobKeywords(title: string, description: string, roleIds: string[]): JobBrief['keywords'] {
  const text = `${title}\n${description}`;
  return { skillIds: extractSkills(text), certificateIds: extractCertificateMentions(text),
    roleTerms: [...new Set(roleIds.flatMap(id => SANAD_ROLES[id as SanadRoleId]?.aliases ?? []))],
    terms: distinctiveTerms(title, description) };
}
interface Posting { title: string; description: string; employerName?: string | null; confidential?: boolean;
  roleId?: string | null; track?: string | null }
function postingData(data: FirebaseFirestore.DocumentData | undefined): Posting {
  if (!data || typeof data.title !== 'string' || typeof data.description !== 'string') throw new Error('Job posting unavailable');
  return data as Posting;
}
/** Recover the post's spelling/punctuation, even if the model changed case or Arabic letter forms. */
export function postVerbatimSpan(source: string, proposed: string): string | null {
  const needle = normalizeVerbatim(proposed);
  if (!needle) return null;
  // Retain original character offsets while normalizing. This also handles Arabic's attached و.
  const chars: { value: string; start: number; end: number }[] = [];
  for (const m of source.matchAll(/\P{M}\p{M}*|\p{M}+/gu)) {
    if (/^[\u0610-\u061a\u064b-\u065f\u0670\u06d6-\u06ed\u0640]+$/u.test(m[0])) continue;
    for (const value of (normalizeVerbatim(m[0]) || ' ').split('')) {
      if (value === ' ' && (!chars.length || chars.at(-1)!.value === ' ')) continue;
      chars.push({ value, start: m.index!, end: m.index! + m[0].length });
    }
  }
  const normalized = chars.map(c => c.value).join('');
  const at = normalized.indexOf(needle);
  if (at < 0) return null;
  const span = source.slice(chars[at].start, chars[at + needle.length - 1].end);
  return normalizeVerbatim(span) === normalizeVerbatim(proposed) ? span : null;
}
function storedBrief(data: FirebaseFirestore.DocumentData | undefined): JobBrief | undefined {
  if (!data) return undefined;
  const { updatedAtMs: _time, ...brief } = data;
  return brief as JobBrief;
}
export function checkedInstructions(input: Pick<JobBrief, 'subjectInstruction' | 'requestedFields'>, description: string,
  flags: Set<JobBrief['flags'][number]>): Pick<JobBrief, 'subjectInstruction' | 'requestedFields'> {
  let subjectInstruction = input.subjectInstruction;
  if (subjectInstruction) {
    subjectInstruction = postVerbatimSpan(description, subjectInstruction);
    if (!subjectInstruction) flags.add('subject_not_verbatim');
  }
  const requestedFields = input.requestedFields.flatMap(field => {
    const label = postVerbatimSpan(description, field.label);
    // Identifiers require literal case/punctuation even on a normalization-equivalent cache hit.
    const valid = label && (field.kind !== 'code' || (!!field.value && description.includes(field.value)));
    if (!valid) flags.add('field_not_verbatim');
    return valid ? [{ ...field, label: label! }] : [];
  });
  return { subjectInstruction, requestedFields };
}

export async function buildJobBrief(deps: BriefDeps, postingId: string, { nowMs }: { nowMs: number }): Promise<JobBrief> {
  if (!/^[A-Za-z0-9_-]{1,200}$/.test(postingId)) throw new Error('Invalid posting id');
  const postRef = deps.db.collection('sanad_postings').doc(postingId);
  const briefRef = deps.db.collection(SANAD_JOB_BRIEFS_COLLECTION).doc(postingId);
  // Bounded retry if the posting changes while a model call is in flight. Never return that stale parse.
  for (let attempt = 0; attempt < 3; attempt++) {
    const snap = await postRef.get(), post = postingData(snap.data()), textHash = jobTextHash(post.description);
    const cached = storedBrief((await briefRef.get()).data());
    if (cached?.textHash === textHash && cached.briefVersion === BRIEF_VERSION) {
      const flags = new Set(cached.flags);
      return { ...cached, ...checkedInstructions(cached, post.description, flags), flags: [...flags] };
    }
    const result = await parseJobPost({ rawText: post.description, env: deps.env,
      providers: deps.providers ?? getSanadLlmProviders(deps.env, { db: deps.db, pool: 'free' }) });
    const flags = new Set<JobBrief['flags'][number]>();
    if (!result.parsed) flags.add('parse_failed');
    if (result.flags.includes('truncated') || post.description.length > MAX_POST_CHARS) flags.add('truncated');
    const { subjectInstruction, requestedFields } = checkedInstructions({ subjectInstruction: result.parsed?.subjectInstruction ?? null,
      requestedFields: result.parsed?.requestedFields ?? [] }, post.description, flags);
    const role = post.roleId && Object.hasOwn(SANAD_ROLES, post.roleId) ? post.roleId : classifyRole(post.title);
    const roleIds = role ? [role] : [];
    const brief: JobBrief = { postingId, textHash, briefVersion: BRIEF_VERSION,
      parseVersion: result.promptVersion, language: detectJobLanguage(`${post.title}\n${post.description}`),
      title: post.title, employerName: post.confidential ? null : post.employerName ?? null,
      confidential: post.confidential ?? false, roleIds, track: post.track ?? null, subjectInstruction, requestedFields,
      keywords: jobKeywords(post.title, post.description, roleIds), parseOk: !!result.parsed, flags: [...flags] };
    const saved = await deps.db.runTransaction(async tx => {
      const [latest, old] = await Promise.all([tx.get(postRef), tx.get(briefRef)]);
      // Firestore's MVCC fence also catches A -> B -> A edits and metadata changes.
      if (!latest.exists || !latest.updateTime?.isEqual(snap.updateTime!)) return null;
      const existing = storedBrief(old.data());
      if (existing?.textHash === textHash && existing.briefVersion === BRIEF_VERSION) return existing;
      if (old.exists) tx.set(briefRef, { ...brief, updatedAtMs: nowMs });
      else tx.create(briefRef, { ...brief, updatedAtMs: nowMs });
      return brief;
    });
    if (saved) return saved;
  }
  throw new Error('Job posting changed during brief construction');
}
