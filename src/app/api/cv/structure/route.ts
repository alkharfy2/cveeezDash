/**
 * POST /api/cv/structure — «هيكِل الخبرة»
 *
 * Read everything known about a client and propose a STRUCTURED CV extraction:
 * roles split into title / company / dates, education parsed, skills flattened.
 *
 * Proposes only. Writes nothing. The moderator reviews and approves, exactly as
 * with harvest — a model that silently rewrites a paid deliverable is not a
 * feature, it is a liability.
 */

import { NextRequest, NextResponse } from 'next/server';
import { requireTaskActorOrSecret } from '@/lib/api-auth';
import { getAdminDb } from '@/lib/firebase-admin';
import { rateLimit, getClientIp } from '@/lib/rate-limiter';
import { structureCvFromText } from '@/ai/flows/cv-structure-from-text';
import { flattenTranscript } from '@/lib/cv-harvest/sources';
import { resolveConversation } from '@/lib/cv-harvest/resolve-conversation';

export const runtime = 'nodejs';
export const maxDuration = 60;

/** Same ceiling harvest uses; a real thread is ~8 messages, worst known 107. */
const MAX_MESSAGES = 200;

/**
 * Cap on the text handed to the model.
 *
 * Trimmed from the FRONT when it overflows: the end of a conversation holds the
 * corrections and the newest state of every answer, while the opening is
 * greetings and pricing. Cutting the tail would preferentially discard the
 * truth.
 */
const MAX_RAW_CHARS = 30_000;

export async function POST(req: NextRequest) {
  const limited = rateLimit(getClientIp(req), { maxRequests: 10, windowMs: 60_000 });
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

  // ── Everything we know, as one block ──────────────────────────────────────
  // The conversation is included deliberately and is where the real value is:
  // on the task that motivated this feature, the employer names were nowhere in
  // the experience field and only ever appeared in the chat.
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
  let trimmed = false;
  if (rawText.length > MAX_RAW_CHARS) {
    rawText = rawText.slice(-MAX_RAW_CHARS);
    trimmed = true;
  }

  if (rawText.trim().length < 40) {
    return NextResponse.json(
      { error: 'مفيش بيانات كفاية نهيكلها — اسحب البيانات الأول أو اربط المهمة بمحادثة' },
      { status: 422 },
    );
  }

  const language = body.language === 'ar' ? 'ar' : 'en';
  const result = await structureCvFromText({
    rawText,
    language,
    targetJobTitle: String(t.clientJobTitle || '') || undefined,
  });

  if (!result) {
    return NextResponse.json(
      { error: 'فشل التحليل — غالباً رصيد Gemini خلص. جرّب تاني بعد شوية.' },
      { status: 503 },
    );
  }

  // The model's own "this is not a career document" signal. Surfaced rather
  // than shown as an empty table, so the moderator knows the difference between
  // "found nothing" and "this was never a CV".
  if (result.confidence === 0) {
    return NextResponse.json(
      { error: 'البيانات دي مش سيرة ذاتية — مفيش خبرات أو تعليم نقدر نستخرجهم' },
      { status: 422 },
    );
  }

  return NextResponse.json({
    ok: true,
    result,
    stats: { messagesRead, rawChars: rawText.length, trimmed },
  });
}
