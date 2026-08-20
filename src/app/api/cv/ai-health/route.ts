/**
 * GET /api/cv/ai-health — why is the CV writer slow or failing?
 *
 * /api/whatsapp/ai-health answers "is the provider reachable", and it answered
 * YES while /api/cv/write was returning 503 and then 504. Both were true: the
 * providers were fine and this particular CALL was not. A reachability probe
 * cannot tell you that, because it sends a trivial prompt and the CV path sends
 * a 19-field nested schema.
 *
 * So this runs the REAL structuring call on a tiny fixture and reports which
 * stage failed, with timings. Three separate debugging rounds were spent
 * guessing at that answer — twice landing on "the quota is exhausted", which
 * was wrong both times.
 *
 * Deliberately small input: this is a health probe, not a load test, and it has
 * to finish well inside the function ceiling to be able to report anything.
 */

import { NextRequest, NextResponse } from 'next/server';
import { requireStaff } from '@/lib/api-auth';
import { structureCvFromText } from '@/ai/flows/cv-structure-from-text';
import { CV_STRUCTURE_MODELS, CV_WRITE_MODELS } from '@/lib/cv-v2/ai/models';

export const runtime = 'nodejs';
export const maxDuration = 120;

/** Enough to be a CV, small enough to answer fast. */
const FIXTURE = [
  'الاسم: Test Candidate',
  'المسمى الوظيفي: Civil Engineer',
  'الخبرة:',
  'Site Engineer | ACME Construction | Jan 2020 - Present',
  '- Supervised finishing works on two residential towers',
  '- Prepared shop drawings and material submittals',
  'المهارات:',
  'AutoCAD',
  'Primavera P6',
].join('\n');

export async function GET(req: NextRequest) {
  const op = await requireStaff(req);
  if (op instanceof NextResponse) return op;

  const t0 = Date.now();
  let structured: Awaited<ReturnType<typeof structureCvFromText>> = null;
  let threw: string | null = null;
  try {
    structured = await structureCvFromText({ rawText: FIXTURE, language: 'en' });
  } catch (e) {
    threw = e instanceof Error ? e.message.slice(0, 400) : String(e);
  }
  const ms = Date.now() - t0;

  return NextResponse.json({
    ok: !!structured,
    ms,
    // The ladders as CONFIGURED, so a wrong or unavailable model id is visible
    // here rather than inferred from a stack trace nobody can read in prod.
    structureModels: CV_STRUCTURE_MODELS,
    writeModels: CV_WRITE_MODELS,
    threw,
    // What actually came back, shallowly — enough to tell "the model answered
    // but the schema rejected it" from "nothing answered".
    result: structured
      ? {
          confidence: structured.confidence,
          roles: (structured.experiences || []).length,
          skills: (structured.skills || []).length,
          hasSummary: !!structured.summary,
        }
      : null,
    hint: structured
      ? `structuring works and took ${(ms / 1000).toFixed(1)}s — if /api/cv/write still 504s, the WRITE stage is the slow half`
      : 'structuring failed — check `threw`, and whether the first model id in structureModels exists on the direct Google API',
  });
}
