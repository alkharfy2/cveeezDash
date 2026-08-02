/**
 * /api/funnel/kill-switch — the emergency stop for the whole funnel feature.
 *
 * Separate from /api/funnel/flows on purpose. Stopping the funnel must not
 * depend on loading, validating or re-saving the flow document: if the flow is
 * what is broken, the switch that turns it off cannot be the thing that reads
 * it. This route touches ONE tiny document and nothing else.
 *
 *   GET  → current state (killed / since / by / rollout cutoff)
 *   POST → { killed: boolean }
 *
 * Effect reaches every serverless instance within the gate's 10-second cache
 * window. Turning it back on does NOT restart anybody's conversation — clients
 * mid-funnel resume where they were, unless they have been idle long enough for
 * the gate to consider their position stale.
 */

import { NextRequest, NextResponse } from 'next/server';
import { requireOperator } from '@/lib/api-auth';
import { getFunnelRuntime, setFunnelKilled, setFunnelTestPhones } from '@/lib/funnel/gate';

export const runtime = 'nodejs';

export async function GET(request: NextRequest) {
  const op = await requireOperator(request);
  if (op instanceof NextResponse) return op;

  const state = await getFunnelRuntime();
  return NextResponse.json({
    ...state,
    // Surfaced so the UI can explain why the button appears to do nothing when
    // the env override is set — otherwise that is a baffling ten minutes.
    envKillSwitch: process.env.FUNNEL_KILL_SWITCH === '1',
  });
}

export async function POST(request: NextRequest) {
  const op = await requireOperator(request);
  if (op instanceof NextResponse) return op;
  if (op.role !== 'admin') {
    return NextResponse.json({ error: 'الأدمن فقط' }, { status: 403 });
  }

  const body = await request.json().catch(() => null);

  // ── Test numbers ───────────────────────────────────────────────────
  // Staff numbers that run the funnel while it is switched OFF. Handled here
  // rather than on the flow route because it is runtime state, not flow
  // content, and must not bump the flow version or its cutoff.
  const testPhones = (body as { testPhones?: unknown })?.testPhones;
  if (Array.isArray(testPhones)) {
    const cleaned = testPhones
      .filter((p): p is string => typeof p === 'string')
      .map((p) => p.replace(/\D/g, ''))
      .filter((p) => p.length >= 8 && p.length <= 15)
      .slice(0, 10);
    await setFunnelTestPhones(cleaned);
    console.log(`[funnel] test numbers set to ${cleaned.length} by ${op.name}`);
    return NextResponse.json({ ok: true, testPhones: cleaned });
  }

  const killed = (body as { killed?: unknown })?.killed;
  if (typeof killed !== 'boolean') {
    return NextResponse.json({ error: 'killed مطلوب (true/false)' }, { status: 400 });
  }

  await setFunnelKilled(killed, op.name);
  console.log(`[funnel] KILL SWITCH ${killed ? 'ENGAGED' : 'RELEASED'} by ${op.name}`);

  return NextResponse.json({
    ok: true,
    killed,
    // The env override wins, so say so rather than let the UI imply success.
    envOverride: process.env.FUNNEL_KILL_SWITCH === '1',
  });
}
