import { NextRequest, NextResponse } from 'next/server';
import { rateLimit, getClientIp } from '@/lib/rate-limiter';
import { sendPurchaseEvent, sendLeadEvent } from '@/lib/facebook-conversions';
import { sendConversationPurchase } from '@/lib/whatsapp/purchase-capi';
import { syncPurchasedClientsAudience, syncPurchaseValueAudience } from '@/lib/facebook-audiences';
import { requireOperatorOrSecret } from '@/lib/api-auth';

export async function POST(request: NextRequest) {
  const limited = rateLimit(getClientIp(request), { maxRequests: 10, windowMs: 60_000 });
  if (limited) return limited;

  // Was open to the internet: anyone could push fake Purchase/Lead events into the pixel,
  // upload audiences, or trigger the Firestore backfills. Operators, or a cron/internal secret.
  const op = await requireOperatorOrSecret(request);
  if (op instanceof NextResponse) return op;

  try {
    const body = await request.json();
    const { action } = body;

    if (!action) {
      return NextResponse.json({ error: 'action مطلوب' }, { status: 400 });
    }

    switch (action) {
      case 'purchase': {
        const {
          phone, value, currency, ctwaClid, eventId, eventTime,
          email, firstName, lastName, externalId, contentName, contentIds,
          conversationId,
        } = body;

        // Preferred path: enrich + attribute server-side from the conversation,
        // and dedupe with the "completed" tag flow via the shared sale event_id.
        if (conversationId) {
          const result = await sendConversationPurchase(conversationId, {
            value, eventId, eventTime, contentName, contentIds,
          });
          return NextResponse.json(result);
        }

        if (!phone) {
          return NextResponse.json({ error: 'phone مطلوب' }, { status: 400 });
        }
        const result = await sendPurchaseEvent({
          phone, value, currency, ctwaClid, eventId, eventTime,
          email, firstName, lastName, externalId, contentName, contentIds,
        });
        return NextResponse.json(result);
      }

      case 'lead': {
        const { phone } = body;
        if (!phone) {
          return NextResponse.json({ error: 'phone مطلوب' }, { status: 400 });
        }
        const result = await sendLeadEvent({ phone });
        return NextResponse.json(result);
      }

      case 'sync-audience': {
        const result = await syncPurchasedClientsAudience();
        return NextResponse.json(result);
      }

      case 'backfill-ad-hierarchy': {
        // Paginated: re-resolve ad set + ad name for old CTWA conversations.
        // Chain with startAfter=lastId until done=true to cover everything.
        const { backfillAdHierarchy } = await import('@/lib/whatsapp/campaign-write');
        const result = await backfillAdHierarchy({
          maxDocs: typeof body.maxDocs === 'number' ? body.maxDocs : 250,
          startAfter: typeof body.startAfter === 'string' ? body.startAfter : undefined,
          repropagate: body.repropagate === true,
        });
        return NextResponse.json(result);
      }

      case 'sale-value-diagnostic': {
        const { diagnoseSaleValue } = await import('@/lib/whatsapp/purchase-capi');
        const info = await diagnoseSaleValue(String(body.conversationId || ''));
        return NextResponse.json(info);
      }

      case 'backfill-task-ad-hierarchy': {
        const { backfillTaskAdHierarchy } = await import('@/lib/whatsapp/campaign-write');
        const result = await backfillTaskAdHierarchy();
        return NextResponse.json(result);
      }

      case 'sync-value-audience': {
        // Phone+LTV custom audience → source for a VALUE-BASED lookalike that
        // targets people similar to the HIGHEST-value buyers, not just any buyer.
        const result = await syncPurchaseValueAudience();
        return NextResponse.json(result);
      }

      default:
        return NextResponse.json({ error: `إجراء غير معروف: ${action}` }, { status: 400 });
    }
  } catch (error) {
    console.error('Facebook conversions API error:', error);
    return NextResponse.json(
      { error: 'فشل في معالجة الطلب' },
      { status: 500 }
    );
  }
}
