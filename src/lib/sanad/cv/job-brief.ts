/** Public posting data only. Parsing is lazy, free-pool and fenced against the current posting.
 * Hashes have no chronological order: the posting snapshot, not a worker's clock, owns freshness.
 */
import { createHash } from 'node:crypto';
import type { Firestore } from 'firebase-admin/firestore';
import { parseJobPost, MAX_POST_CHARS, SANAD_PARSE_PROMPT_VERSION } from '../jobs/parse';
import { extractSkills, extractCertificateMentions } from '../jobs/requirements-extract';
import { SANAD_ROLES, type SanadRoleId } from '../jobs/roles';
import { effectiveRoleId } from '../match/job';
import { getSanadLlmProviders } from '../llm/providers';
import type { SanadEnv, SanadLlmProvider } from '../llm/types';
import { collapseText, normalizeVerbatim } from './verbatim';

export const SANAD_JOB_BRIEFS_COLLECTION = 'sanad_job_briefs';
export const BRIEF_VERSION = 'brief-v1';
// Schema is unchanged; pre-stage-2 briefs discarded parser safety flags.
export const BRIEF_SAFETY_REVISION = 2;
export interface JobBrief {
  postingId: string; textHash: string; briefVersion: 'brief-v1'; parseVersion: string | null; safetyRevision?: number;
  language: 'ar' | 'en' | 'mixed'; title: string; employerName: string | null; confidential: boolean;
  roleIds: string[]; track: string | null; subjectInstruction: string | null;
  requestedFields: { kind: 'expected_salary' | 'current_salary' | 'notice_period' | 'code' | 'other'; label: string; value: string | null }[];
  keywords: { skillIds: string[]; certificateIds: string[]; roleTerms: string[]; terms: string[] };
  parseOk: boolean; flags: ('parse_failed' | 'subject_not_verbatim' | 'field_not_verbatim' | 'truncated' | 'fee_request' | 'scam_signals')[];
}
export interface BriefDeps {
  db: Firestore; env?: SanadEnv;
  /** Explicit injection for local fakes; production defaults always use the budgeted free pool. */
  providers?: readonly SanadLlmProvider[];
}
/** Normalize presentation whitespace/NFKC, preserving case and punctuation of literal application codes. */
export const jobTextHash = (description: string): string => createHash('sha256').update(collapseText(description.normalize('NFKC'))).digest('hex');
/** Explicit instructions win. Otherwise count prose, excluding vocabulary tokens and contacts. */
export function detectJobLanguage(text: string): JobBrief['language'] {
  const arInstruction = /بالعربي|بالعربى|باللغة العربية|باللغه العربيه|in Arabic|Arabic (?:CV|email)/iu.exec(text);
  const enInstruction = /بالانجليزي|بالإنجليزي|باللغة الإنجليزية|باللغه الانجليزيه|in English|English (?:CV|email)/iu.exec(text);
  if (arInstruction || enInstruction) return (arInstruction?.index ?? -1) > (enInstruction?.index ?? -1) ? 'ar' : 'en';
  const clean = stripContacts(text).replace(/[\p{L}\p{N}]+/gu, token =>
    /^[A-Z][A-Z\d]+$/.test(token) || extractSkills(token).length || extractCertificateMentions(token).length ? ' ' : token);
  const ar = (clean.match(/(?=\p{Script=Arabic})\p{L}/gu) ?? []).length;
  const en = (clean.match(/(?=\p{Script=Latin})\p{L}/gu) ?? []).length;
  return ar === en && ar > 0 ? 'mixed' : ar > en ? 'ar' : 'en';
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
  if (proposed && source.includes(proposed)) return proposed;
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
  if (!data?.textHash) return undefined;
  const { updatedAtMs: _time, parseAttemptAtMs: _attemptTime, parseAttemptDay: _day, parseAttempts: _attempts, ...brief } = data;
  return brief as JobBrief;
}
/** A code belongs to its instruction, never to an unrelated salary sentence nearby. */
export function codeValueBound(description: string, label: string, value: string | null): boolean {
  if (!value || !label) return false;
  const instruction = label.trim().replace(/[.!?؟؛;]+$/u, '').trimEnd();
  if (!instruction) return false;
  let at = description.indexOf(instruction);
  while (at >= 0) {
    if (instruction.includes(value)) return true;
    const after = description.slice(at + instruction.length, at + instruction.length + 60).split(/[.!?؟;؛\n\r]/u)[0];
    if (after.includes(value)) return true;
    at = description.indexOf(instruction, at + 1);
  }
  return false;
}
/** Subjects preserve punctuation and case. Normalized prose recovery cannot alter a literal. */
export function exactSubjectSpan(source: string, value: string): string | null {
  if (value && source.includes(value)) return value;
  if (value.trim()) {
    const pattern = value.trim().split(/\s+/u).map(part => part.replace(/[.*+?^${}()|[\]\\]/gu, '\\$&')).join('\\s+');
    const whitespaceMatch = new RegExp(pattern, 'u').exec(source)?.[0];
    if (whitespaceMatch && collapseText(whitespaceMatch) === collapseText(value)) return whitespaceMatch;
  }
  const span = postVerbatimSpan(source, value);
  return span && collapseText(span) === collapseText(value) ? span : null;
}
export function checkedInstructions(input: Pick<JobBrief, 'subjectInstruction' | 'requestedFields'>, description: string,
  flags: Set<JobBrief['flags'][number]>): Pick<JobBrief, 'subjectInstruction' | 'requestedFields'> {
  let subjectInstruction = input.subjectInstruction;
  if (subjectInstruction) {
    subjectInstruction = exactSubjectSpan(description, subjectInstruction);
    if (!subjectInstruction) flags.add('subject_not_verbatim');
  }
  const requestedFields = input.requestedFields.flatMap(field => {
    const label = postVerbatimSpan(description, field.label);
    // Identifiers require literal case/punctuation even on a normalization-equivalent cache hit.
    const valid = label && (field.kind !== 'code' || codeValueBound(description, label, field.value));
    if (!valid) flags.add('field_not_verbatim');
    return valid ? [{ ...field, label: label! }] : [];
  });
  return { subjectInstruction, requestedFields };
}

/** The role matching uses (the title re-classified with today's rules, as `effectiveRoleId`), and its track —
 * never a stale stored role/track the classifier now files elsewhere. */
function postingRole(post: Posting): { roleIds: SanadRoleId[]; track: string | null } {
  const role = effectiveRoleId({ title: post.title, roleId: post.roleId });
  return role ? { roleIds: [role], track: SANAD_ROLES[role].track } : { roleIds: [], track: null };
}
function currentMetadata(brief: JobBrief, post: Posting): JobBrief {
  const { roleIds, track } = postingRole(post);
  return { ...brief, title: post.title, employerName: post.confidential ? null : post.employerName ?? null,
    confidential: post.confidential ?? false, language: detectJobLanguage(`${post.title}\n${post.description}`),
    roleIds, track, keywords: jobKeywords(post.title, post.description, roleIds) };
}
const cacheValid = (brief: JobBrief | undefined, textHash: string) => brief?.textHash === textHash
  && brief.briefVersion === BRIEF_VERSION && brief.parseVersion === SANAD_PARSE_PROMPT_VERSION
  && brief.safetyRevision === BRIEF_SAFETY_REVISION;
const retryDue = (data: FirebaseFirestore.DocumentData | undefined, nowMs: number) =>
  nowMs - (data?.updatedAtMs ?? 0) >= 30 * 60_000
  && (data?.parseAttemptDay !== Math.floor(nowMs / 86_400_000) || (data?.parseAttempts ?? 0) < 3);

export async function buildJobBrief(deps: BriefDeps, postingId: string, { nowMs }: { nowMs: number }): Promise<JobBrief> {
  if (!/^[A-Za-z0-9_-]{1,200}$/.test(postingId)) throw new Error('Invalid posting id');
  const postRef = deps.db.collection('sanad_postings').doc(postingId);
  const briefRef = deps.db.collection(SANAD_JOB_BRIEFS_COLLECTION).doc(postingId);
  // Bounded retry if the posting changes while a model call is in flight. Never return that stale parse.
  for (let attempt = 0; attempt < 3; attempt++) {
    const snap = await postRef.get(), post = postingData(snap.data()), textHash = jobTextHash(post.description);
    const cacheData = (await briefRef.get()).data(), cached = storedBrief(cacheData);
    if (cacheValid(cached, textHash) && (cached!.parseOk || !retryDue(cacheData, nowMs))) {
      const flags = new Set(cached!.flags);
      return currentMetadata({ ...cached!, ...checkedInstructions(cached!, post.description, flags), flags: [...flags] }, post);
    }
    // Reserve an attempt transactionally, so concurrent workers cannot exceed the daily cap.
    const reserved = await deps.db.runTransaction(async tx => {
      const [latest, old] = await Promise.all([tx.get(postRef), tx.get(briefRef)]);
      if (!latest.exists || !latest.updateTime?.isEqual(snap.updateTime!)) return false;
      const data = old.data(), day = Math.floor(nowMs / 86_400_000);
      const attempts = data?.parseAttemptDay === day ? data.parseAttempts ?? 0 : 0;
      if (attempts >= 3) return false;
      tx.set(briefRef, { ...data, parseAttemptDay: day, parseAttempts: attempts + 1, parseAttemptAtMs: nowMs });
      return true;
    });
    const result = reserved ? await parseJobPost({ rawText: post.description, env: deps.env,
      // Only paid application preparation builds briefs: free-preview usage must not starve it (or vice versa).
      providers: deps.providers ?? getSanadLlmProviders(deps.env, { db: deps.db, pool: 'paid' }) })
      : { parsed: null, flags: [] as string[], promptVersion: SANAD_PARSE_PROMPT_VERSION };
    const flags = new Set<JobBrief['flags'][number]>();
    if (!result.parsed) flags.add('parse_failed');
    for (const flag of ['fee_request', 'scam_signals'] as const) if (result.flags.includes(flag)) flags.add(flag);
    if (result.flags.includes('truncated') || post.description.length > MAX_POST_CHARS) flags.add('truncated');
    const { subjectInstruction, requestedFields } = checkedInstructions({ subjectInstruction: result.parsed?.subjectInstruction ?? null,
      requestedFields: result.parsed?.requestedFields ?? [] }, post.description, flags);
    const { roleIds, track } = postingRole(post);
    const brief: JobBrief = { postingId, textHash, briefVersion: BRIEF_VERSION, safetyRevision: BRIEF_SAFETY_REVISION,
      parseVersion: result.promptVersion, language: detectJobLanguage(`${post.title}\n${post.description}`),
      title: post.title, employerName: post.confidential ? null : post.employerName ?? null,
      confidential: post.confidential ?? false, roleIds, track, subjectInstruction, requestedFields,
      keywords: jobKeywords(post.title, post.description, roleIds), parseOk: !!result.parsed, flags: [...flags] };
    const saved = await deps.db.runTransaction(async tx => {
      const [latest, old] = await Promise.all([tx.get(postRef), tx.get(briefRef)]);
      // Firestore's MVCC fence also catches A -> B -> A edits and metadata changes.
      if (!latest.exists || !latest.updateTime?.isEqual(snap.updateTime!)) return null;
      const existing = storedBrief(old.data());
      if (cacheValid(existing, textHash) && existing!.parseOk) return currentMetadata(existing!, post);
      tx.set(briefRef, { ...old.data(), ...brief, updatedAtMs: nowMs });
      return brief;
    });
    if (saved) return saved;
  }
  throw new Error('Job posting changed during brief construction');
}
