import { NextRequest, NextResponse } from 'next/server';
import { requireOperator } from '@/lib/api-auth';
import { getAdminDb } from '@/lib/firebase-admin';
import { createQaHandlers, QA_RESULTS_COLLECTION } from '@/lib/sanad/qa/api';
import { CORRECTION_CORPUS } from '@/lib/sanad/qa/correction-corpus';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';
// Sequential items: provider fallback/retry + production Chromium + both gate engines.
export const maxDuration = 1200;

const handlers = createQaHandlers({
  env: process.env,
  // Secret-bearer requests are accepted in createQaHandlers before this runs; browsers must be admins.
  async operator(request) {
    const op = await requireOperator(request as NextRequest, { checkRevoked: true });
    if (op instanceof NextResponse) return op;
    if (op.role !== 'admin') return NextResponse.json({ error: 'forbidden' }, { status: 403 });
    return op;
  },
  async candidates() {
    const { archiveCandidateIds } = await import('@/lib/sanad/qa/archive-files');
    return archiveCandidateIds(getAdminDb());
  },
  async correction(id) {
    const { runCorrectionCase } = await import('@/lib/sanad/qa/run-correction-case');
    const { privateR2Store } = await import('@/lib/sanad/storage/r2-private');
    return runCorrectionCase({ db: getAdminDb(), blobStore: privateR2Store() }, CORRECTION_CORPUS.find(c => c.id === id)!);
  },
  async archive(id, salt, twin) {
    const { runArchiveCase } = await import('@/lib/sanad/qa/run-archive-case');
    return runArchiveCase(getAdminDb(), id, salt, twin);
  },
  async fuzz(seed, index) {
    const { runFuzzCase } = await import('@/lib/sanad/qa/run-fuzz-case');
    return runFuzzCase(seed, index);
  },
  async persist(id, doc) { await getAdminDb().collection(QA_RESULTS_COLLECTION).doc(id).set(doc); },
  async readRun(runId) {
    const snapshot = await getAdminDb().collection(QA_RESULTS_COLLECTION).where('runId', '==', runId).limit(20).get();
    return snapshot.docs.map(d => d.data());
  },
});
export const GET = handlers.GET;
export const POST = handlers.POST;
