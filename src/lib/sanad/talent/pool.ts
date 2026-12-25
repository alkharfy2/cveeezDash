/**
 * «مواهب سند», server side. Nothing is copied: the pool is read from the live conversations, so «امسح بياناتي», «وقف» and the 90-day
 * purge take a person out at once. Every export is written down first (who, which company, which people), then the file is made.
 */
import { createHmac } from 'node:crypto';
import type { DocumentSnapshot, Firestore } from 'firebase-admin/firestore';
import { extractPhoneFromDisplayName } from '@/lib/gateway/campaign-audience';
import { normalizePhoneForConversationId } from '@/lib/gateway/normalize';
import { erasureActive } from '../funnel/erasure';
import { SANAD_CONVERSATIONS_COLLECTION, type Conversation } from '../funnel/store';
import { SHARING_NOTICE_VERSIONS, sharesWithEmployers } from '../funnel/types';
import { CERTIFICATE_LABEL_AR, GOVERNORATE_LABEL_AR, ROLE_LABEL_AR, SKILL_LABEL } from '../match/reasons';
import { SANAD_TRACK_LABEL_AR } from '../tracks';
import { TALENT_OPTOUTS, type TalentOptOut } from './optout';
import { MILITARY_LABEL_AR, NOTICE_LABEL_AR, talentCard, yearsAr, type TalentCard, type TalentRow } from './row';

export const TALENT_SHARES = 'sanad_talent_shares';
export const TALENT_REQUESTS = 'sanad_talent_requests';
export const POOL_CAP = 3_000, SHARES_CAP = 500, EXPORT_CAP = 100;

const FIELDS = ['subjectId', 'purge', 'gateway', 'updatedAtMs', 'state.synthetic', 'state.consent', 'state.erasureRequestedAtMs', 'state.freshStartAtMs',
  'state.stoppedAtMs', 'state.noSharingAtMs', 'state.lastGenuineInboundMs', 'state.profile', 'state.profileConfirmedAtMs', 'state.onboarding.answers', 'state.guided.cv.education'] as const;
type PoolDoc = Pick<Conversation, 'subjectId' | 'purge' | 'gateway' | 'updatedAtMs' | 'state'>;
export interface TalentShare { company: string; jobTitle: string; byUid: string; atMs: number; convIds: string[]; subjectIds: string[] }

/** Agreed to the sharing notice, still here, and has something a company can read. */
export function talentRow(id: string, doc: Partial<PoolDoc> | undefined): TalentRow | null {
  const s = doc?.state, p = s?.profile;
  if (!doc?.gateway || !s || !p || s.synthetic || !s.consent || !sharesWithEmployers(s.consent.version)) return null;
  if (erasureActive(s, doc.purge) || s.stoppedAtMs != null || s.noSharingAtMs != null) return null;
  const facts = (type: string) => (p.facts ?? []).filter(fact => fact.type === type).map(fact => fact.valueAr).slice(0, 4);
  const answers = s.onboarding?.answers, education = facts('education');
  return {
    id, track: p.track ?? null, roleIds: p.roleIds ?? [], years: p.years ?? null, governorate: answers?.residency?.governorate ?? p.governorate ?? null,
    cityText: p.cityText ?? null, militaryStatus: answers?.militaryStatus ?? p.militaryStatus ?? null, certificates: p.certificates ?? [], skills: p.skills ?? [],
    education: education.length ? education : [s.guided?.cv?.education].flatMap(said => said ? [said] : []), languages: facts('language'), summaryAr: p.summaryAr ?? '', salaryFloorEgp: answers?.salaryFloorEgp ?? null,
    noticePeriod: answers?.noticePeriod ?? null, confirmed: s.profileConfirmedAtMs != null, consentAtMs: s.consent.atMs,
    lastSeenAtMs: s.lastGenuineInboundMs ?? doc.updatedAtMs ?? s.consent.atMs, gatewayConversationId: doc.gateway.conversationId ?? null, sharedWith: [],
  };
}

const subjectOf = (doc: DocumentSnapshot): string => String(doc.data()?.subjectId ?? '');
/** Staff took them out («مش عايز بياناتي تتبعت»). It holds for that yes only: after an erasure and a new yes they are a new subject. */
async function optedOut(db: Firestore): Promise<Map<string, string>> {
  const snap = await db.collection(TALENT_OPTOUTS).where('out', '==', true).limit(POOL_CAP).get();
  return new Map(snap.docs.map(doc => [doc.id, String(doc.data().subjectId)]));
}

export async function recentShares(db: Firestore): Promise<(TalentShare & { id: string })[]> {
  const snap = await db.collection(TALENT_SHARES).orderBy('atMs', 'desc').limit(SHARES_CAP).get();
  return snap.docs.map(doc => ({ id: doc.id, ...doc.data() as TalentShare }));
}

async function loadSubjects(db: Firestore): Promise<{ rows: { row: TalentRow; subjectId: string }[]; truncated: boolean }> {
  const [snap, out] = await Promise.all([
    db.collection(SANAD_CONVERSATIONS_COLLECTION).where('state.consent.version', 'in', [...SHARING_NOTICE_VERSIONS]).select(...FIELDS).limit(POOL_CAP).get(),
    optedOut(db),
  ]);
  const rows = snap.docs.flatMap(doc => {
    const row = talentRow(doc.id, doc.data() as Partial<PoolDoc>), subjectId = subjectOf(doc);
    return row && out.get(doc.id) !== subjectId ? [{ row, subjectId }] : [];
  });
  return { rows, truncated: snap.size >= POOL_CAP };
}

export async function loadTalentPool(db: Firestore) {
  const [{ rows, truncated }, shares] = await Promise.all([loadSubjects(db), recentShares(db)]);
  const sent = new Map<string, TalentRow['sharedWith']>();
  for (const share of shares) share.convIds.forEach((id, i) => {
    const key = `${id}:${share.subjectIds[i]}`;
    sent.set(key, [...(sent.get(key) ?? []), { company: share.company, atMs: share.atMs }]);
  });
  return {
    rows: rows.map(({ row, subjectId }) => ({ ...row, sharedWith: sent.get(`${row.id}:${subjectId}`) ?? [] })).sort((a, b) => b.lastSeenAtMs - a.lastSeenAtMs),
    truncated, shares: shares.slice(0, 30).map(({ id, company, jobTitle, atMs, convIds }) => ({ id, company, jobTitle, atMs, count: convIds.length })),
  };
}

const EXPORT_COLUMNS = ['الاسم على واتساب', 'الموبايل', 'المجال', 'الوظيفة', 'سنين الخبرة', 'المحافظة', 'المدينة', 'المؤهل', 'المهارات', 'الشهادات', 'اللغات',
  'التجنيد', 'أقل مرتب مطلوب', 'يقدر يبدأ', 'نبذة'] as const;
export type TalentExport = { ok: true; rows: Record<(typeof EXPORT_COLUMNS)[number], string>[]; skipped: number; noPhone: number } | { ok: false; error: 'nobody' };

/** Read again at this moment: somebody who withdrew after the page was opened is not in the file. */
export async function exportTalent(db: Firestore, input: { ids: string[]; company: string; jobTitle: string; byUid: string; nowMs: number }): Promise<TalentExport> {
  const ids = [...new Set(input.ids)].slice(0, EXPORT_CAP);
  const [docs, out] = await Promise.all([
    db.getAll(...ids.map(id => db.collection(SANAD_CONVERSATIONS_COLLECTION).doc(id)), { fieldMask: [...FIELDS] }), optedOut(db)]);
  const people = docs.flatMap(doc => {
    const row = talentRow(doc.id, doc.data() as Partial<PoolDoc> | undefined), subjectId = subjectOf(doc);
    return row && out.get(doc.id) !== subjectId ? [{ row, subjectId }] : [];
  });
  if (!people.length) return { ok: false, error: 'nobody' };
  const chats = await db.getAll(...people.map(({ row }) => db.collection('gateway_conversations').doc(row.gatewayConversationId!)), { fieldMask: ['clientPhone', 'clientName'] });
  const share: TalentShare = { company: input.company, jobTitle: input.jobTitle, byUid: input.byUid, atMs: input.nowMs,
    convIds: people.map(({ row }) => row.id), subjectIds: people.map(({ subjectId }) => subjectId) };
  await db.collection(TALENT_SHARES).add(share);
  let noPhone = 0;
  const rows = people.map(({ row }, i) => {
    const chat = chats[i].data(), name = typeof chat?.clientName === 'string' ? chat.clientName : '';
    const named = extractPhoneFromDisplayName(name), phone = normalizePhoneForConversationId(typeof chat?.clientPhone === 'string' ? chat.clientPhone : null) ?? named;
    if (!phone) noPhone++;
    const cells = [named ? '' : name, phone ? `+${phone.replace(/^\+/, '')}` : '', row.track ? SANAD_TRACK_LABEL_AR[row.track] : 'مجال تاني', row.roleIds.map(id => ROLE_LABEL_AR[id]).join('، '),
      row.years === null ? '' : yearsAr(row.years), row.governorate ? GOVERNORATE_LABEL_AR[row.governorate] : '', row.cityText ?? '', row.education.join('، '),
      row.skills.map(id => SKILL_LABEL[id]).join('، '), row.certificates.map(id => CERTIFICATE_LABEL_AR[id]).join('، '), row.languages.join('، '),
      row.militaryStatus ? MILITARY_LABEL_AR[row.militaryStatus] : '', row.salaryFloorEgp === null ? '' : `${row.salaryFloorEgp} جنيه`,
      row.noticePeriod ? NOTICE_LABEL_AR[row.noticePeriod] : '', row.summaryAr];
    return Object.fromEntries(EXPORT_COLUMNS.map((column, c) => [column, cells[c]])) as Record<(typeof EXPORT_COLUMNS)[number], string>;
  });
  return { ok: true, rows, skipped: ids.length - people.length, noPhone };
}

export async function setTalentOut(db: Firestore, input: { id: string; out: boolean; byUid: string; nowMs: number }): Promise<boolean> {
  const conv = await db.collection(SANAD_CONVERSATIONS_COLLECTION).doc(input.id).get();
  if (!conv.exists) return false;
  const optOut: TalentOptOut = { out: input.out, subjectId: subjectOf(conv), byUid: input.byUid, atMs: input.nowMs };
  await db.collection(TALENT_OPTOUTS).doc(input.id).set(optOut);
  return true;
}

// ── cveeez.net ───────────────────────────────────────────────────────────────

/** The card id says nothing about the person and changes with their subject. */
export const cardId = (subjectId: string, secret: string): string => createHmac('sha256', secret).update(`talent-card ${subjectId}`).digest('hex').slice(0, 24);

export async function loadTalentCards(db: Firestore, secret: string): Promise<{ cards: TalentCard[]; people: Map<string, string> }> {
  const { rows } = await loadSubjects(db);
  const people = new Map<string, string>(), cards: TalentCard[] = [];
  for (const { row, subjectId } of rows.sort((a, b) => b.row.lastSeenAtMs - a.row.lastSeenAtMs)) {
    const id = cardId(subjectId, secret), card = subjectId ? talentCard(row, id) : null;
    if (card) { cards.push(card); people.set(id, row.id); }
  }
  return { cards, people };
}

export const REQUEST_STATUSES = ['new', 'done'] as const;
export interface TalentRequest {
  company: string; contactName: string; phone: string; jobTitle: string; place: string; salary: string; note: string;
  convIds: string[]; subjectIds: string[]; status: (typeof REQUEST_STATUSES)[number]; atMs: number; handledBy?: string; handledAtMs?: number;
}
export const REQUESTS_PER_DAY = 40;

/** A company asked for people on cveeez.net. It gets nothing back by itself: staff read the request, check the company and send the file. */
export async function saveTalentRequest(db: Firestore, secret: string, input: Omit<TalentRequest, 'convIds' | 'subjectIds' | 'status' | 'atMs'> & { cards: string[] },
  nowMs: number): Promise<{ ok: true; id: string } | { ok: false; error: 'too_many' }> {
  const today = await db.collection(TALENT_REQUESTS).where('atMs', '>', nowMs - 86_400_000).count().get();
  if (today.data().count >= REQUESTS_PER_DAY) return { ok: false, error: 'too_many' };
  const { cards, ...company } = input, wanted = new Set(cards);
  const people = wanted.size ? (await loadSubjects(db)).rows.filter(({ subjectId }) => wanted.has(cardId(subjectId, secret))) : [];
  const request: TalentRequest = { ...company, convIds: people.map(({ row }) => row.id), subjectIds: people.map(({ subjectId }) => subjectId), status: 'new', atMs: nowMs };
  return { ok: true, id: (await db.collection(TALENT_REQUESTS).add(request)).id };
}

export async function recentRequests(db: Firestore) {
  const snap = await db.collection(TALENT_REQUESTS).orderBy('atMs', 'desc').limit(50).get();
  return snap.docs.map(doc => {
    const { company, contactName, phone, jobTitle, place, salary, note, convIds, status, atMs } = doc.data() as TalentRequest;
    return { id: doc.id, company, contactName, phone, jobTitle, place, salary, note, convIds, status, atMs };
  });
}

export async function setRequestStatus(db: Firestore, input: { id: string; status: TalentRequest['status']; byUid: string; nowMs: number }): Promise<boolean> {
  const ref = db.collection(TALENT_REQUESTS).doc(input.id);
  if (!(await ref.get()).exists) return false;
  await ref.update({ status: input.status, handledBy: input.byUid, handledAtMs: input.nowMs });
  return true;
}
