/**
 * /api/funnel/flows — CRUD for the configurable WhatsApp funnel.
 *
 *   GET    ?id=main          → the flow + its version history
 *   POST                     → publish a flow (optimistic-concurrency checked)
 *   POST   { seed: true }    → write the built-in default (only when absent)
 *   PATCH  { enabled }       → turn the funnel on/off without touching steps
 *   PUT    { rollbackTo }    → republish an archived version
 *
 * ADMIN ONLY. The flow is the live sales script and the on/off switch decides
 * whether an AI or a human talks to every inbound lead — that is not a
 * moderator-level control, so requireOperator (which includes moderators) is
 * deliberately not used here.
 */

import { NextRequest, NextResponse } from 'next/server';
import { requireOperator } from '@/lib/api-auth';
import {
  getFlow, listVersions, saveFlow, rollbackFlow, seedDefaultFlow, setFlowEnabled,
} from '@/lib/funnel/store';
import { DEFAULT_FLOW_ID } from '@/lib/funnel/default-flow';
import { markFunnelEnabledNow } from '@/lib/funnel/gate';

export const runtime = 'nodejs';

type Admin = { uid: string; name: string };

async function requireAdmin(request: NextRequest): Promise<Admin | NextResponse> {
  const op = await requireOperator(request);
  if (op instanceof NextResponse) return op;
  if (op.role !== 'admin') {
    return NextResponse.json({ error: 'الصفحة دي للأدمن فقط' }, { status: 403 });
  }
  return { uid: op.uid, name: op.name };
}

export async function GET(request: NextRequest) {
  const admin = await requireAdmin(request);
  if (admin instanceof NextResponse) return admin;

  const id = request.nextUrl.searchParams.get('id') || DEFAULT_FLOW_ID;
  const [flow, versions] = await Promise.all([getFlow(id), listVersions(id)]);
  return NextResponse.json({ flow, versions, exists: !!flow });
}

export async function POST(request: NextRequest) {
  const admin = await requireAdmin(request);
  if (admin instanceof NextResponse) return admin;

  const body = await request.json().catch(() => null);
  if (!body || typeof body !== 'object') {
    return NextResponse.json({ error: 'invalid_body' }, { status: 400 });
  }

  if ((body as { seed?: unknown }).seed === true) {
    const seeded = await seedDefaultFlow(admin);
    if (!seeded.ok) {
      return NextResponse.json({ error: seeded.issues?.[0]?.message || 'seed_failed' }, { status: 409 });
    }
    return NextResponse.json({ ok: true, version: seeded.version });
  }

  const { flow, baseVersion, note } = body as { flow?: unknown; baseVersion?: number; note?: string };
  const result = await saveFlow(flow, { ...admin, baseVersion, note });

  if (result.conflict) {
    // 409 + the live version so the editor can offer "reload and re-apply"
    // instead of silently clobbering the other admin's edit.
    return NextResponse.json(
      { error: 'حد تاني عدّل الفلو قبلك — حمّل النسخة الجديدة وطبّق تعديلك تاني', conflict: result.conflict },
      { status: 409 },
    );
  }
  if (!result.ok) {
    return NextResponse.json({ error: 'الفلو مش صالح', issues: result.issues }, { status: 400 });
  }
  return NextResponse.json({ ok: true, version: result.version });
}

export async function PATCH(request: NextRequest) {
  const admin = await requireAdmin(request);
  if (admin instanceof NextResponse) return admin;

  const body = await request.json().catch(() => null);
  const id = (body as { id?: string })?.id || DEFAULT_FLOW_ID;
  const enabled = (body as { enabled?: unknown })?.enabled;
  if (typeof enabled !== 'boolean') {
    return NextResponse.json({ error: 'enabled مطلوب (true/false)' }, { status: 400 });
  }

  const result = await setFlowEnabled(id, enabled, admin);
  if (!result.ok) {
    return NextResponse.json({ error: result.issues?.[0]?.message || 'toggle_failed' }, { status: 400 });
  }

  if (enabled) {
    // Stamp the rollout cutoff. "New conversations only" needs a moment to
    // measure from, and it has to be written HERE rather than derived from the
    // flow's updatedAt — every ordinary step edit bumps updatedAt, which would
    // silently re-draw the cutoff and strand clients who were mid-funnel.
    await markFunnelEnabledNow();
  }

  console.log(`[funnel] ${enabled ? 'ENABLED' : 'DISABLED'} by ${admin.name}`);
  return NextResponse.json({ ok: true, enabled, version: result.version });
}

export async function PUT(request: NextRequest) {
  const admin = await requireAdmin(request);
  if (admin instanceof NextResponse) return admin;

  const body = await request.json().catch(() => null);
  const id = (body as { id?: string })?.id || DEFAULT_FLOW_ID;
  const target = Number((body as { rollbackTo?: unknown })?.rollbackTo);
  if (!Number.isInteger(target) || target < 0) {
    return NextResponse.json({ error: 'rollbackTo مطلوب' }, { status: 400 });
  }

  const result = await rollbackFlow(id, target, admin);
  if (!result.ok) {
    return NextResponse.json({ error: result.issues?.[0]?.message || 'rollback_failed' }, { status: 400 });
  }
  return NextResponse.json({ ok: true, version: result.version });
}
