/**
 * POST /api/funnel/unlock — release the paid CV to a client who has paid.
 *
 * The STAFF trigger. The actual unlock — bridge render, WhatsApp delivery,
 * payment bookkeeping, and the unified task+sale+CAPI financial writes —
 * lives in src/lib/funnel/unlock-core.ts (performCvUnlock), because phase 2
 * of the sales-systems merge gave it a second caller: the funnel's own
 * receipt branch auto-unlocks verified night payments without waiting for a
 * human. This route is what remains: authentication, body parsing, and
 * mapping the core's outcome onto an HTTP response.
 *
 * All the hard-won validation rules (reject-don't-rewrite ids, the 100 EGP
 * "paid enough to receive the product" floor, the fat-finger ceiling, the
 * idempotency and cumulative-payment guarantees) moved with the core and
 * apply identically to both triggers.
 */

import { NextRequest, NextResponse } from 'next/server';
import { requireOperator, STAFF_ROLES } from '@/lib/api-auth';
import { performCvUnlock } from '@/lib/funnel/unlock-core';

export const runtime = 'nodejs';
export const maxDuration = 120;

export async function POST(request: NextRequest) {
  const op = await requireOperator(request);
  if (op instanceof NextResponse) return op;
  // Confirming money is a moderator action, not an admin-only one — they are
  // the people actually reading the transfer receipts.
  if (!STAFF_ROLES.includes(op.role || '')) {
    return NextResponse.json({ error: 'الصفحة دي لفريق العمل فقط' }, { status: 403 });
  }

  const body = await request.json().catch(() => null) as {
    conversationId?: unknown; paymentRef?: unknown; amountEgp?: unknown;
  } | null;

  const res = await performCvUnlock({
    conversationId: String(body?.conversationId || '').trim(),
    paymentRef: String(body?.paymentRef || '').trim(),
    amountEgp: Number(body?.amountEgp),
    byName: op.name,
    byUid: op.uid,   // الملكية بتتكتب من ده — الاسم للعرض بس
  });

  if (!res.ok) {
    return NextResponse.json(
      {
        error: res.error,
        ...(res.hint ? { hint: res.hint } : {}),
        ...(res.details ? { details: res.details } : {}),
        ...(res.deliveredAt !== undefined ? { deliveredAt: res.deliveredAt } : {}),
      },
      { status: res.status },
    );
  }

  return NextResponse.json({
    ok: true,
    docId: res.docId,
    delivered: res.delivered,
    balanceDueEgp: res.balanceDueEgp,
    // The moderator needs to know WHICH half failed: an unlock with no file
    // sent still means the client owns the CV and can open their magic link.
    renderError: res.renderError,
    sendError: res.sendError,
    magicLink: res.magicLink,
    // The NEGOTIATED price for this conversation (written at preview time).
    expectedPriceEgp: res.expectedPriceEgp,
  });
}
