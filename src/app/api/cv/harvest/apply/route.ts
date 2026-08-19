/**
 * POST /api/cv/harvest/apply — write the moderator's approved harvest onto the task.
 *
 * Exists because the obvious approach — a client-side `updateDoc` from the
 * review dialog — is DENIED for the exact people the feature is built for.
 *
 * firestore.rules allows a task update only for an admin, a team leader, or the
 * uid stored in that task's `moderatorId` / `designerId`. Two consequences:
 *
 *   1. A moderator covering someone else's task can read it and press harvest,
 *      then fails at save.
 *   2. Worse and more common: tasks created by the funnel, a night sale, or a
 *      revision are born with `moderatorId: ''` (unlock-core, revision.ts,
 *      night-sale.ts — the AI owns 16:00-08:00 traffic, and an AI-owned thread
 *      has no moderator uid). `'' == uid` is never true, so on the feature's
 *      HEADLINE use case — a task that arrives with every client field null —
 *      no plain moderator could ever save. Nor could they self-assign, since
 *      writing `moderatorId` needs the same permission they lack.
 *
 * So the write goes through the Admin SDK, re-authorised here against the task
 * with the same predicate the rest of the codebase uses. Same reason
 * /api/tasks/link-conversation is an Admin-SDK route.
 */

import { NextRequest, NextResponse } from 'next/server';
import { requireTaskActorOrSecret } from '@/lib/api-auth';
import { getAdminDb } from '@/lib/firebase-admin';
import { rateLimit, getClientIp } from '@/lib/rate-limiter';
import { FieldValue } from 'firebase-admin/firestore';

export const runtime = 'nodejs';

/**
 * The ONLY fields this route may write.
 *
 * An allowlist, not a denylist, and deliberately not "whatever the client
 * sent minus the dangerous ones". `tasks` carries the payment gate's inputs
 * (financialPaid, deliveryUrls, status…), and the whole point of that gate is
 * that no client-supplied payload can move them. A route that writes a caller's
 * object with a few keys removed is one forgotten key away from being the hole.
 */
const WRITABLE = new Set([
  'clientName', 'clientJobTitle', 'clientIndustry', 'clientPhone', 'clientEmail',
  'clientLinkedIn', 'clientCountry', 'clientExperience', 'clientEducation',
  'clientSkills', 'englishLevel', 'achievements',
  // The client's OWN summary, kept as raw material for the writer. Not
  // rendered onto the CV — to-profile still refuses to print a summary no
  // human approved.
  'clientSummary',
]);

/** A CV field is prose, not a novel. Bounds a malicious or runaway payload. */
const MAX_FIELD_CHARS = 8_000;

export async function POST(req: NextRequest) {
  const limited = rateLimit(getClientIp(req), { maxRequests: 30, windowMs: 60_000 });
  if (limited) return limited;

  let body: { taskId?: string; fields?: Record<string, unknown> };
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ error: 'bad_json' }, { status: 400 });
  }

  const taskId = (body.taskId || '').trim();
  if (!taskId) return NextResponse.json({ error: 'taskId مطلوب' }, { status: 400 });

  const actor = await requireTaskActorOrSecret(req, taskId);
  if (actor instanceof NextResponse) return actor;

  const patch: Record<string, unknown> = {};
  const rejected: string[] = [];
  for (const [k, v] of Object.entries(body.fields || {})) {
    if (!WRITABLE.has(k)) {
      rejected.push(k);
      continue;
    }
    if (typeof v !== 'string') continue;
    const t = v.trim();
    if (!t) continue;
    patch[k] = t.slice(0, MAX_FIELD_CHARS);
  }

  if (Object.keys(patch).length === 0) {
    return NextResponse.json({ error: 'مفيش حقول صالحة للحفظ' }, { status: 400 });
  }

  const db = getAdminDb();
  const ref = db.collection('tasks').doc(taskId);
  if (!(await ref.get()).exists) {
    return NextResponse.json({ error: 'المهمة غير موجودة' }, { status: 404 });
  }

  await ref.update({
    ...patch,
    updatedAt: FieldValue.serverTimestamp(),
    // Provenance. Without it, "who put this wrong job title on the task?" has
    // no answer — harvest writes look identical to a moderator's own typing.
    harvestedAt: FieldValue.serverTimestamp(),
    harvestedBy: actor.uid,
    harvestedByName: actor.name,
    harvestedFields: Object.keys(patch),
  });

  return NextResponse.json({
    ok: true,
    written: Object.keys(patch),
    // Surfaced rather than silently dropped: a rejected key means the client
    // and this allowlist have drifted, and that is a bug worth seeing.
    rejected,
  });
}
