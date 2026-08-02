/**
 * POST /api/funnel/ai-edit — rewrite the funnel from a plain-Arabic instruction.
 *
 * Returns a CANDIDATE flow. It is never saved here: the settings page shows a
 * diff and the admin publishes through /api/funnel/flows. Keeping the model one
 * step away from the live sales script is the entire safety model.
 */

import { NextRequest, NextResponse } from 'next/server';
import { requireOperator } from '@/lib/api-auth';
import { getFlow } from '@/lib/funnel/store';
import { DEFAULT_FLOW_ID } from '@/lib/funnel/default-flow';
import { editFunnelWithAi } from '@/ai/flows/funnel-editor';

export const runtime = 'nodejs';
export const maxDuration = 60;

const MAX_INSTRUCTION_CHARS = 1000;

export async function POST(request: NextRequest) {
  const op = await requireOperator(request);
  if (op instanceof NextResponse) return op;
  if (op.role !== 'admin') {
    return NextResponse.json({ error: 'الصفحة دي للأدمن فقط' }, { status: 403 });
  }

  const body = await request.json().catch(() => null);
  const instruction = String((body as { instruction?: unknown })?.instruction || '').trim();
  const flowId = String((body as { id?: unknown })?.id || DEFAULT_FLOW_ID);

  if (!instruction) {
    return NextResponse.json({ error: 'اكتب التعديل اللي عايزه' }, { status: 400 });
  }
  if (instruction.length > MAX_INSTRUCTION_CHARS) {
    return NextResponse.json({ error: `التعليمات أطول من ${MAX_INSTRUCTION_CHARS} حرف` }, { status: 400 });
  }

  const current = await getFlow(flowId);
  if (!current) {
    return NextResponse.json({ error: 'الفلو مش موجود — اعمل seed الأول' }, { status: 404 });
  }

  const result = await editFunnelWithAi(instruction, current);
  if (!result.ok) {
    return NextResponse.json({ error: result.error || 'المساعد مقدرش يعدّل الفلو' }, { status: 502 });
  }

  return NextResponse.json({
    ok: true,
    // `flow` is a PROPOSAL. The client must POST it to /api/funnel/flows for it
    // to take effect, and baseVersion guards against a concurrent edit landing
    // between the proposal and the publish.
    flow: result.flow,
    summary: result.summary,
    warnings: result.warnings,
    baseVersion: current.version,
  });
}
