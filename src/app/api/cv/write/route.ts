/**
 * POST /api/cv/write — «اكتب السيرة»
 *
 * The full writing pipeline in one request: STRUCTURE the client's raw text
 * into roles, WRITE the summary/bullets/skills from them, then VERIFY the
 * result against the source before anyone sees it.
 *
 * Returns a PROPOSAL. Nothing is written to the task or the document until the
 * moderator approves it in the review dialog — the same contract the harvest
 * button keeps, for the same reason: this output goes to a paying client.
 */

import { NextRequest, NextResponse } from 'next/server';
import { requireTaskActorOrSecret } from '@/lib/api-auth';
import { getAdminDb } from '@/lib/firebase-admin';
import { rateLimit, getClientIp } from '@/lib/rate-limiter';
import { structureCvFromText } from '@/ai/flows/cv-structure-from-text';
import { writeCvContent } from '@/ai/flows/cv-write-content';
import { verifyNoFabrication } from '@/lib/cv-v2/ai/verify-no-fabrication';
import { flattenTranscript } from '@/lib/cv-harvest/sources';
import { resolveConversation } from '@/lib/cv-harvest/resolve-conversation';

export const runtime = 'nodejs';
/**
 * TWO sequential model operations (structure, then write), each with a key
 * rotation and a fallback ladder behind it.
 *
 * At 120 the platform killed the function mid-write with a 504. Pro allows 300,
 * and the two stages divide it between themselves from the clock rather than
 * from fixed constants — see the budget note below. The page runs this in the
 * background behind its own progress line, so a high ceiling costs nothing when
 * the models are fast.
 */
export const maxDuration = 300;

const MAX_MESSAGES = 200;
const MAX_RAW_CHARS = 30_000;

export async function POST(req: NextRequest) {
  const startedAt = Date.now();
  const limited = rateLimit(getClientIp(req), { maxRequests: 6, windowMs: 60_000 });
  if (limited) return limited;

  let body: { taskId?: string; language?: string };
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ error: 'bad_json' }, { status: 400 });
  }
  const taskId = (body.taskId || '').trim();
  if (!taskId) return NextResponse.json({ error: 'taskId مطلوب' }, { status: 400 });

  const actor = await requireTaskActorOrSecret(req, taskId);
  if (actor instanceof NextResponse) return actor;

  const db = getAdminDb();
  const snap = await db.collection('tasks').doc(taskId).get();
  if (!snap.exists) return NextResponse.json({ error: 'المهمة غير موجودة' }, { status: 404 });
  const t = snap.data() as Record<string, unknown>;

  // ── Gather the source of truth ────────────────────────────────────────────
  const parts: string[] = [];
  const add = (label: string, v: unknown) => {
    const s = typeof v === 'string' ? v.trim() : '';
    if (s) parts.push(`${label}: ${s}`);
  };
  add('الاسم', t.clientName);
  add('المسمى الوظيفي', t.clientJobTitle);
  add('المجال', t.clientIndustry);
  add('الإيميل', t.clientEmail);
  add('التليفون', t.clientPhone);
  add('الدولة', t.clientCountry);
  add('لينكدإن', t.clientLinkedIn);
  add('التعليم', t.clientEducation);
  add('الخبرة', t.clientExperience);
  add('المهارات', t.clientSkills);
  add('مستوى الإنجليزي', t.englishLevel);
  add('الإنجازات', t.achievements);
  // The summary from the client's OWN CV — source material to write a BETTER
  // one from, never to copy. The client is paying for an improvement on it.
  add('الملخص الحالي في سيرته (للاسترشاد، اكتب أفضل منه)', t.clientSummary);
  add('ملاحظات', t.notes);

  let messagesRead = 0;
  const convId = String(t.conversationId || '').trim();
  if (convId) {
    const resolved = await resolveConversation(db, convId);
    if (resolved) {
      const msgs = await db
        .collection(resolved.messagesCollection)
        .where('conversationId', '==', convId)
        .orderBy('timestamp', 'desc')
        .limit(MAX_MESSAGES)
        .get();
      messagesRead = msgs.size;
      const transcript = flattenTranscript(msgs.docs.reverse().map((d) => ({ id: d.id, ...d.data() })));
      if (transcript) parts.push(`\n--- المحادثة ---\n${transcript}`);
    }
  }

  let rawText = parts.join('\n');
  if (rawText.length > MAX_RAW_CHARS) rawText = rawText.slice(-MAX_RAW_CHARS);
  if (rawText.trim().length < 40) {
    return NextResponse.json(
      { error: 'مفيش بيانات كفاية — اسحب البيانات الأول أو اربط المهمة بمحادثة' },
      { status: 422 },
    );
  }

  const language: 'en' | 'ar' = body.language === 'ar' ? 'ar' : 'en';

  /**
   * SHARE the request's real remaining time between the two stages.
   *
   * A fixed per-stage budget cannot be right for both a warm key pool and a
   * contended one, and guessing at it cost three deploys. Measured against the
   * production keys, structuring takes 22-40 s and writing 34-56 s — but the
   * rotation needs longer when it has to walk past exhausted keys, and a 60 s
   * cap killed it mid-search while there was still a minute of function left.
   *
   * So: reserve a slice for Firestore, the fabrication check and the response,
   * then give STRUCTURE up to 45% of what remains and WRITE whatever is
   * actually left when it starts. Slow keys get the time they need; a stage
   * that overruns still cannot eat the whole function.
   */
  const RESERVE_MS = 25_000;
  const deadline = startedAt + (maxDuration * 1000) - RESERVE_MS;
  const structureBudget = Math.max(30_000, Math.floor((deadline - Date.now()) * 0.45));

  // ── 1. STRUCTURE ──────────────────────────────────────────────────────────
  const structured = await structureCvFromText({
    rawText,
    language,
    targetJobTitle: String(t.clientJobTitle || '') || undefined,
  }, { primaryBudgetMs: structureBudget });
  if (!structured) {
    /**
     * Do NOT name a cause this route cannot see.
     *
     * This used to read «غالباً رصيد Gemini خلص». It was wrong, confidently,
     * for a whole debugging session: the health endpoint reported Gemini and
     * Zen both healthy, and the real fault was that the fallback ladder called
     * a provider (Groq) with no key configured. A guessed cause in an error
     * message is worse than no cause — it sends whoever reads it to the wrong
     * place, and they trust it because the software said so.
     */
    return NextResponse.json(
      {
        error: 'فشلت صياغة السيرة. جرّب تاني بعد دقيقة — ولو فضلت تفشل، شوف /api/whatsapp/ai-health',
      },
      { status: 503 },
    );
  }
  if (structured.confidence === 0) {
    return NextResponse.json(
      { error: 'البيانات دي مش سيرة ذاتية — مفيش خبرات نقدر نكتب منها' },
      { status: 422 },
    );
  }

  // Stable ids so the writer's echo can be mapped back, and so the COUNT guard
  // has something to compare against.
  const roles = (structured.experiences || []).slice(0, 10).map((e, i) => ({
    id: `r${i}`,
    jobTitle: e.jobTitle ?? null,
    company: e.company ?? null,
    startDate: e.startDate ?? null,
    endDate: e.endDate ?? null,
    existing: (e.responsibilities || []).filter(Boolean).map(String).slice(0, 6),
  }));

  if (roles.length === 0) {
    return NextResponse.json(
      { error: 'ملقيناش أي خبرة عملية نكتب عنها — راجع بيانات المهمة' },
      { status: 422 },
    );
  }

  // ── 2. WRITE ──────────────────────────────────────────────────────────────
  const written = await writeCvContent({
    fullName: structured.fullName || String(t.clientName || ''),
    jobTitle: structured.jobTitle || String(t.clientJobTitle || ''),
    industry: String(t.clientIndustry || '') || undefined,
    language,
    roles,
    existingSkills: (structured.skills || []).map(String).slice(0, 60),
    sourceText: rawText,
  }, { primaryBudgetMs: Math.max(30_000, deadline - Date.now()) });
  if (!written) {
    // Same rule as the structuring failure above: report what happened, not a
    // guessed cause. "Gemini credit ran out" was wrong here too.
    return NextResponse.json(
      { error: 'الهيكلة نجحت لكن الصياغة فشلت. جرّب تاني — ولو فضلت، شوف /api/whatsapp/ai-health' },
      { status: 503 },
    );
  }

  // ── 3. VERIFY ─────────────────────────────────────────────────────────────
  // Prompts ask; this checks. Anything unverifiable reaches the moderator
  // flagged and pre-unchecked.
  const verdict = verifyNoFabrication({
    sourceText: rawText,
    knownEntities: roles.map((r) => r.company || '').filter(Boolean),
    knownRoleIds: roles.map((r) => r.id),
    rolesWithCompany: new Set(roles.filter((r) => !!r.company).map((r) => r.id)),
    knownRoles: roles.map((r) => ({ id: r.id, jobTitle: r.jobTitle, startDate: r.startDate, endDate: r.endDate })),
    knownBulletCounts: Object.fromEntries(roles.map((r) => [r.id, r.existing.length])),
    output: written,
  });

  return NextResponse.json({
    ok: true,
    structured: { roles, skills: structured.skills || [], education: structured.education || [], confidence: structured.confidence },
    written,
    violations: verdict.violations,
    flaggedPaths: [...verdict.flaggedPaths],
    stats: { messagesRead, rawChars: rawText.length, roleCount: roles.length },
  });
}
