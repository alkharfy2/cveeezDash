export const runtime = 'nodejs';
export const maxDuration = 60;

import { NextResponse } from 'next/server';
import { FieldValue } from 'firebase-admin/firestore';
import type { Firestore, DocumentReference } from 'firebase-admin/firestore';
import { getAdminDb } from '@/lib/firebase-admin';
import { getCandidate } from '@/lib/academy/guard';
import { runAcademyGrader } from '@/ai/flows/academy-grader';
import { checkHardFails } from '@/lib/academy/hard-fails';
import { buildGrade, type SimGrade } from '@/lib/academy/grading';
import {
  avgLatency, formatHistory, aggregateCoaching, evaluateStage2Unlock, classifyExam,
  type SimTurn, type ExamResultLite,
} from '@/lib/academy/sim';
import { GRADER_MODEL, GRADER_VERSION, getEffectiveThresholds } from '@/lib/academy/thresholds';
import type { AcademyPrincipal, ExamGradedEntry, ExamOutcome } from '@/lib/types/academy';

function tsMs(v: unknown): number {
  if (!v) return 0;
  if (typeof v === 'number') return v;
  const o = v as { toMillis?: () => number; seconds?: number; toDate?: () => Date };
  if (typeof o.toMillis === 'function') return o.toMillis();
  if (typeof o.seconds === 'number') return o.seconds * 1000;
  if (typeof o.toDate === 'function') return o.toDate().getTime();
  return 0;
}

function buildCorrection(grade: SimGrade, closeReference: string) {
  const weak = grade.dimensions.filter((d) => d.score <= 1).sort((a, b) => a.score - b.score);
  const whatWasWrong = weak.length
    ? weak.map((d) => `${d.label}: ${d.note || 'محتاج تحسين'}`).join(' · ')
    : 'أداء مقبول، بس فيه مجال للتحسين في سرعة الإغلاق ووضوح القيمة.';
  const quotedTraineeLine = weak.find((d) => d.evidenceQuote)?.evidenceQuote || '';
  const idealModel = closeReference || 'اقفل بسؤال فعّال: «تمام نبدأ؟ أبعتلك خطوات الدفع؟».';
  return { idealModel, whatWasWrong, quotedTraineeLine };
}

type SimDoc = {
  userId: string; status: string; stage?: number; personaId: string; label?: string;
  turns: SimTurn[]; grade?: unknown;
};

// POST { simId } — grade the simulation. Stage 2 = formative inline (fail-safe) + orchestration.
// Stage 3 = summative, fail-CLOSED, no candidate feedback (manager is the final authority).
export async function POST(request: Request) {
  const c = await getCandidate();
  if (!c) return NextResponse.json({ error: 'unauthenticated' }, { status: 401 });

  const body = await request.json().catch(() => ({}));
  const simId = String(body?.simId || '');
  if (!simId) return NextResponse.json({ error: 'bad_request' }, { status: 400 });

  const db = getAdminDb();
  const ref = db.collection('academy_sim').doc(simId);
  const snap = await ref.get();
  if (!snap.exists) return NextResponse.json({ error: 'not_found' }, { status: 404 });
  const sim = snap.data() as SimDoc;
  if (sim.userId !== c.uid) return NextResponse.json({ error: 'forbidden' }, { status: 403 });

  const stage = sim.stage || 2;
  const turns = sim.turns || [];
  const traineeText = turns.filter((t) => t.role === 'trainee').map((t) => t.text).join('\n');
  const transcript = formatHistory(turns);

  // Grading ground truth: the real winning close (redacted).
  let closeReference = '';
  try {
    const p = await db.collection('academy_personas').doc(sim.personaId).get();
    closeReference = ((p.data()?.closeReference as string[]) || []).join(' / ');
  } catch { /* ignore */ }

  if (stage === 3) {
    return gradeStage3({ db, ref, sim, c, simId, turns, traineeText, transcript, closeReference });
  }

  // ══ STAGE 2: formative, inline, fail-SAFE + orchestration ══
  if (sim.status === 'graded' && sim.grade) return NextResponse.json(sim.grade);

  const hardFails = checkHardFails(traineeText);
  let graderOut = null;
  try { graderOut = await runAcademyGrader({ transcript, closeReference }); }
  catch { graderOut = null; } // grader down → deterministic-only grade (formative fail-safe)
  const grade = buildGrade(graderOut, hardFails, avgLatency(turns));
  await ref.update({ status: 'graded', grade, gradedAt: FieldValue.serverTimestamp() });

  let coaching: unknown = null;
  let unlockedStage3 = false;
  try {
    const t = await getEffectiveThresholds();
    const simsSnap = await db.collection('academy_sim').where('userId', '==', c.uid).limit(500).get();
    const stage2 = simsSnap.docs.map((d) => d.data()).filter((s) => s.stage === 2 && s.status === 'graded');
    stage2.sort((a, b) => tsMs(a.gradedAt) - tsMs(b.gradedAt));
    const grades = stage2.map((s) => s.grade as SimGrade).filter(Boolean);
    const N = grades.length;
    const cadence = t.coachingCadence;

    if (N > 0 && N % cadence === 0) {
      const batchIndex = N / cadence;
      const agg = aggregateCoaching(grades.slice(-cadence));
      coaching = { batchIndex, ...agg };
      await db.collection('academy_coaching').doc(`${c.uid}_${batchIndex}`)
        .set({ userId: c.uid, batchIndex, ...agg, createdAt: FieldValue.serverTimestamp() });
    }

    if (c.currentStage === 2) {
      const ev = evaluateStage2Unlock(grades, N, t);
      if (ev.unlock) {
        await db.collection('academy_users').doc(c.uid).update({ currentStage: 3 });
        await db.collection('academy_results').add({
          userId: c.uid, stage: 2, score: Math.round(ev.avgWeighted) / 100, passed: true,
          gradedBy: { model: 'academy-orchestrator', version: '1' }, gradedAt: FieldValue.serverTimestamp(),
        });
        unlockedStage3 = true;
      }
    }
  } catch { /* orchestration is best-effort; the grade is already recorded + returned */ }

  return NextResponse.json({ ...grade, coaching, unlockedStage3 });
}

// ── Stage-3 summative grading (fail-CLOSED; never sets user.status; manager confirms) ──
async function gradeStage3(args: {
  db: Firestore; ref: DocumentReference; sim: SimDoc; c: AcademyPrincipal;
  simId: string; turns: SimTurn[]; traineeText: string; transcript: string; closeReference: string;
}) {
  const { db, ref, sim, c, simId, turns, traineeText, transcript, closeReference } = args;
  const sessRef = db.collection('academy_exam_session').doc(c.uid);
  const t = await getEffectiveThresholds();

  const readState = async () => {
    const s = (await sessRef.get()).data() as { status?: string; gradedResults?: unknown[] } | undefined;
    const finalized = s?.status === 'finalized';
    return NextResponse.json({
      examConversationDone: true, examComplete: finalized, awaitingReview: finalized,
      done: (s?.gradedResults || []).length,
    });
  };

  // idempotency (no wasted grader call): skip if finalized or this conversation already counted.
  const pre = (await sessRef.get()).data() as { status?: string; gradedResults?: ExamGradedEntry[] } | undefined;
  if (pre?.status === 'finalized' || (pre?.gradedResults || []).some((r) => r.simId === simId)) {
    return readState();
  }

  const hardFails = checkHardFails(traineeText);
  let graderError = false;
  let graderOut = null;
  try { graderOut = await runAcademyGrader({ transcript, closeReference }); }
  catch { graderError = true; } // fail-CLOSED: a grader outage must NEVER auto-certify
  const grade = buildGrade(graderOut, hardFails, avgLatency(turns));
  await ref.update({ status: 'graded', grade, gradedAt: FieldValue.serverTimestamp() });

  const entry: ExamGradedEntry = {
    simId, label: sim.label || '', weightedScore: grade.weightedScore,
    hardFailCount: hardFails.length, reachedClose: grade.reachedClose, graderError,
    verdict: grade.verdict, correction: buildCorrection(grade, closeReference),
  };

  // Pre-allocate refs so finalization + its actionable writes commit atomically (fixes the
  // "session finalized but no review created → candidate stranded" gap).
  const resultRef = db.collection('academy_results').doc();
  const reviewRef = db.collection('academy_review').doc();
  const userRef = db.collection('academy_users').doc(c.uid);

  await db.runTransaction(async (tx) => {
    const s = await tx.get(sessRef);
    if (!s.exists) return;
    const data = s.data() as { status: string; gradedResults?: ExamGradedEntry[] };
    const existing = data.gradedResults || [];
    if (data.status === 'finalized' || existing.some((r) => r.simId === simId)) return;

    const gradedResults = [...existing, entry];
    const scored: ExamResultLite[] = gradedResults
      .filter((r) => !r.graderError)
      .map((r) => ({ weightedScore: r.weightedScore, hardFailCount: r.hardFailCount, reachedClose: r.reachedClose }));
    const cls = classifyExam(scored, t);
    const totalHardFailConvos = gradedResults.filter((r) => r.hardFailCount > 0).length;
    const graderErrorCount = gradedResults.filter((r) => r.graderError).length;

    let outcome: ExamOutcome | 'continue' = cls.outcome;
    let outage = false;
    if (totalHardFailConvos >= 2) outcome = 'fail';                       // deterministic & serious
    else if (outcome === 'pass' && graderErrorCount > 0) outcome = 'borderline'; // fail-closed
    // total grader-outage safety net: enough conversations attempted but too few could be scored.
    if (outcome === 'continue' && gradedResults.length >= t.stage3MaxBattery && scored.length < t.stage3MinBattery) {
      outcome = 'borderline';
      outage = true;
    }

    if (outcome === 'continue') {
      tx.update(sessRef, { gradedResults });
      return;
    }

    const detail = { mean: cls.mean, margin: cls.margin, closeRate: cls.closeRate, hardFailConvos: totalHardFailConvos, n: cls.n };
    const reason = outage ? 'grader_error'
      : outcome === 'borderline' ? 'borderline'
      : outcome === 'fail' ? 'ai_fail' : 'ai_pass';

    tx.update(sessRef, { gradedResults, status: 'finalized', aiOutcome: outcome, aiDetail: detail, decidedAt: FieldValue.serverTimestamp() });
    // ONE immutable result (the AI RECOMMENDATION) + examOutcome (NOT status) + ONE review item.
    tx.set(resultRef, {
      userId: c.uid, stage: 3, score: Math.round(detail.mean) / 100, passed: outcome === 'pass',
      outcome, examSessionId: c.uid, weightedScore: detail.mean,
      gradedBy: { model: GRADER_MODEL || 'genkit-default', version: GRADER_VERSION, temperature: 0 },
      gradedAt: FieldValue.serverTimestamp(),
    });
    tx.update(userRef, { examOutcome: outcome });
    tx.set(reviewRef, {
      userId: c.uid, examSessionId: c.uid, reason,
      aiVerdict: outcome, aiOutcomeDetail: detail, resolved: false, at: FieldValue.serverTimestamp(),
    });
  });

  return readState();
}
