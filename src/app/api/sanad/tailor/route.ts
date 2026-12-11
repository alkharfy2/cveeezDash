import { NextRequest, NextResponse } from 'next/server';
import { z } from 'zod';
import { requireOperator } from '@/lib/api-auth';
import { can } from '@/lib/access/capabilities';
import { sanadLog } from '@/lib/sanad/redact';
import { getAdminDb } from '@/lib/firebase-admin';
import { MASTER_CV_FIXTURES } from '@/lib/sanad/cv/fixtures';
import { JOB_POST_FIXTURES } from '@/lib/sanad/cv/fixtures-posts';
import { buildTailorDemo, exitGatePairs, fixtureBrief } from '@/lib/sanad/cv/tailor-demo';
import { buildJobBrief, detectJobLanguage } from '@/lib/sanad/cv/job-brief';
import { reviewMasterTranslation } from '@/lib/sanad/cv/translate';
import { checkTranslationEdits, pendingTranslations, tailoredRecord, tailoredRecords, translationDetail, TAILORED_STATUSES } from '@/lib/sanad/cv/tailor-review';

export const dynamic = 'force-dynamic';
export const maxDuration = 120;
const id = z.string().regex(/^[A-Za-z0-9_-]{1,128}$/);
const bodySchema = z.discriminatedUnion('action', [
  z.object({ action: z.literal('demo'), fixtureId: id, post: z.object({ kind: z.enum(['fixture', 'posting']), id }).strict(), modelLayer: z.boolean() }).strict(),
  z.object({ action: z.literal('demo_batch') }).strict(),
  z.object({ action: z.literal('check_translation'), convId: id, lang: z.enum(['ar', 'en']), masterHash: z.string().regex(/^[a-f0-9]{64}$/),
    edits: z.record(z.string().regex(/^c[1-9]\d*$/), z.string().max(2000)) }).strict(),
  z.object({ action: z.literal('review_translation'), convId: id, lang: z.enum(['ar', 'en']), masterHash: z.string().regex(/^[a-f0-9]{64}$/),
    decision: z.enum(['approve', 'reject']), edits: z.record(z.string().regex(/^c[1-9]\d*$/), z.string().max(2000)).optional() }).strict(),
]);
const invalid = () => NextResponse.json({ error: 'invalid_input' }, { status: 400 });
const notFound = () => NextResponse.json({ error: 'not_found' }, { status: 404 });
function reply(value: unknown) { return NextResponse.json(value, { headers: { 'Cache-Control': 'private, no-store' } }); }
function failure() {
  sanadLog.error('sanad-tailor', 'request_failed');
  return NextResponse.json({ error: 'sanad_tailor_failed' }, { status: 500 });
}
export async function GET(request: NextRequest) {
  const op = await requireOperator(request, { checkRevoked: true });
  if (op instanceof NextResponse) return op;
  if (op.role !== 'admin' || !can(op.access ?? op, 'settings.funnel')) return NextResponse.json({ error: 'forbidden' }, { status: 403 });
  try {
    const params = request.nextUrl.searchParams, view = params.get('view'), db = getAdminDb();
    if (view === 'fixtures') {
      // Admin demo intentionally includes fictional simfx_ postings; these are not live supply or customer previews.
      const recent = await db.collection('sanad_postings').orderBy('createdAt', 'desc').limit(20)
        .select('title', 'employerName', 'confidential', 'description').get();
      return reply({ fixtures: MASTER_CV_FIXTURES.map(f => ({ id: f.id, label: f.golden.name ?? f.id })),
        posts: [...JOB_POST_FIXTURES.map(p => ({ id: p.id, kind: 'fixture', title: p.title, employer: p.employerName, language: p.golden.language })),
          ...recent.docs.map(d => { const p = d.data(); return { id: d.id, kind: 'posting', title: p.title ?? '',
            employer: p.confidential ? null : p.employerName ?? null, language: detectJobLanguage(`${p.title ?? ''}\n${p.description ?? ''}`) }; })] });
    }
    if (view === 'records') {
      const status = params.get('status'), limit = params.has('limit') ? Number(params.get('limit')) : 30;
      if ((status && !TAILORED_STATUSES.includes(status as typeof TAILORED_STATUSES[number])) || !Number.isInteger(limit) || limit < 1 || limit > 100) return invalid();
      return reply(await tailoredRecords(db, status, limit));
    }
    if (view === 'record') {
      const parsed = id.safeParse(params.get('id')); if (!parsed.success) return invalid();
      const record = await tailoredRecord(db, parsed.data); return record ? reply(record) : notFound();
    }
    if (view === 'translations') return reply(await pendingTranslations(db));
    if (view === 'translation') {
      const parsed = id.safeParse(params.get('convId')), lang = params.get('lang');
      if (!parsed.success || (lang !== 'en' && lang !== 'ar')) return invalid();
      const detail = await translationDetail(db, parsed.data, lang); return detail ? reply(detail) : notFound();
    }
    return invalid();
  } catch { return failure(); }
}
export async function POST(request: NextRequest) {
  const op = await requireOperator(request, { checkRevoked: true });
  if (op instanceof NextResponse) return op;
  if (op.role !== 'admin' || !can(op.access ?? op, 'settings.funnel')) return NextResponse.json({ error: 'forbidden' }, { status: 403 });
  let json: unknown;
  try { json = await request.json(); } catch { return invalid(); }
  const parsed = bodySchema.safeParse(json); if (!parsed.success) return invalid();
  try {
    const input = parsed.data, db = getAdminDb();
    if (input.action === 'check_translation') {
      const detail = await checkTranslationEdits(db, input);
      return detail ? reply(detail) : NextResponse.json({ error: 'stale_hash' }, { status: 409 });
    }
    if (input.action === 'review_translation') {
      const result = await reviewMasterTranslation(db, { ...input, by: op.uid });
      return result.ok ? reply(result) : NextResponse.json({ error: result.error }, { status: result.error === 'translation_not_found' ? 404 : 409 });
    }
    if (input.action === 'demo_batch') {
      const pairs = [];
      // Deliberately sequential: all ten renders share Sanad's single-render mutex.
      for (const pair of exitGatePairs()) {
        const post = JOB_POST_FIXTURES.find(p => p.id === pair.postId)!;
        pairs.push(await buildTailorDemo({ db }, { fixtureId: pair.fixtureId, brief: fixtureBrief(post),
          postText: `${post.title}\n${post.confidential ? '' : post.employerName ?? ''}\n${post.description}`, modelLayer: true, nowMs: Date.now() }));
      }
      return reply({ pairs });
    }
    if (!MASTER_CV_FIXTURES.some(f => f.id === input.fixtureId)) return invalid();
    const post = input.post.kind === 'fixture' ? JOB_POST_FIXTURES.find(p => p.id === input.post.id) : null;
    if (input.post.kind === 'fixture' && !post) return invalid();
    // Admin demo intentionally accepts fictional simfx_ postings here too.
    const posting = input.post.kind === 'posting' ? await db.collection('sanad_postings').doc(input.post.id).get() : null;
    if (posting && !posting.exists) return notFound();
    const data = posting?.data();
    const brief = post ? fixtureBrief(post) : await buildJobBrief({ db }, input.post.id, { nowMs: Date.now() });
    return reply(await buildTailorDemo({ db }, { fixtureId: input.fixtureId, brief,
      postText: post ? `${post.title}\n${post.confidential ? '' : post.employerName ?? ''}\n${post.description}` : `${data?.title ?? ''}\n${data?.confidential ? '' : data?.employerName ?? ''}\n${data?.description ?? ''}`,
      modelLayer: input.modelLayer, nowMs: Date.now() }));
  } catch { return failure(); }
}
