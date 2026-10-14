import { brandFeatureGuard } from '@/lib/brands/feature-guard';
import { getBrandRegistry } from '@/lib/brands/server';
import { NextRequest, NextResponse } from 'next/server';
import { requireOperator } from '@/lib/api-auth';
import { rateLimit } from '@/lib/rate-limiter';
import { generateMessengerSuggestion } from '@/lib/messenger/ai-suggestion';
import { getDb } from '@/lib/whatsapp/db';
import { isAiEnabledBrand } from '@/lib/gateway/brands';

// POST /api/messenger/ai — on-demand AI actions for Messenger.
// Phase 2 supports `suggest-reply` (the "generate suggestion" button). Returns
// the draft for the moderator to review — does NOT auto-send.
export async function POST(request: NextRequest) {
  try {
    const op = await requireOperator(request);
    if (op instanceof NextResponse) return op;

    const limited = rateLimit(`messenger-ai:${op.uid}`, { maxRequests: 60, windowMs: 60_000 });
    if (limited) return limited;

    const body = await request.json();
    const { action, conversationId, clientName } = body;
    if (!action || !conversationId) {
      return NextResponse.json({ error: 'action و conversationId مطلوبان' }, { status: 400 });
    }

    switch (action) {
      case 'suggest-reply': {
        // The AI drafts as Cveeez — a page of a brand without AI (e.g. مكة ستور) would get
        // a CV-sales reply. Legacy docs without brandId are the primary (Cveeez) page.
        const conv = (await getDb().collection('messenger_conversations').doc(String(conversationId)).get()).data();
        const brand = (conv?.brandId as string | undefined) || 'cveeez';
        const denied = await brandFeatureGuard(brand, 'aiSuggestions', 'messenger', op, { data: conv });
        if (denied) return denied;
        if (!isAiEnabledBrand(brand, await getBrandRegistry())) {
          return NextResponse.json({ error: 'اقتراحات الذكاء الاصطناعي مش مفعّلة لصفحة المحادثة دي' }, { status: 400 });
        }
        const result = await generateMessengerSuggestion(conversationId, clientName || undefined);
        if (!result) {
          return NextResponse.json({ error: 'لا توجد رسالة واردة للرد عليها' }, { status: 400 });
        }
        return NextResponse.json({ success: true, data: result });
      }
      default:
        return NextResponse.json({ error: `إجراء غير مدعوم على ماسنجر: ${action}` }, { status: 400 });
    }
  } catch (error) {
    console.error('Messenger AI error:', error);
    const text = error instanceof Error ? `${error.name} ${error.message}` : String(error);
    const isQuota = /RESOURCE_EXHAUSTED|429|Too Many Requests|quota|rate.?limit/i.test(text);
    return NextResponse.json(
      {
        error: isQuota
          ? 'خدمة AI وصلت للحد المؤقت. جرّب بعد دقيقة.'
          : 'تعذر تنفيذ طلب AI حاليًا.',
        code: isQuota ? 'ai_quota_exhausted' : 'ai_failed',
      },
      { status: isQuota ? 429 : 500 }
    );
  }
}
