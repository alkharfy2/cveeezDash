import { brandFeatureGuard } from '@/lib/brands/feature-guard';
import { NextRequest, NextResponse } from 'next/server';
import crypto from 'crypto';
import { requireOperator } from '@/lib/api-auth';
import { getAdminDb } from '@/lib/firebase-admin';
import { generateGatewaySuggestion, saveGatewaySuggestion, loadRuntimeGatewayBrands } from '@/lib/gateway/gateway-ai';

export const dynamic = 'force-dynamic';
export const maxDuration = 30;

// POST /api/waha/ai — manual co-pilot actions for a gateway conversation. Phase 3 supports
// 'suggest-reply' (brand-gated to cveeez/promptmaster); other AI helpers are not wired for gateway.
export async function POST(request: NextRequest) {
  const auth = await requireOperator(request);
  if (auth instanceof NextResponse) return auth;

  let body: { action?: string; conversationId?: string; clientName?: string };
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ success: false, error: 'bad json' }, { status: 400 });
  }

  if (body.action !== 'suggest-reply') {
    return NextResponse.json({ success: false, error: 'الإجراء ده غير متاح على البوابة حاليًا' });
  }
  const conversationId = String(body.conversationId || '');
  if (!conversationId) return NextResponse.json({ success: false, error: 'conversationId required' }, { status: 400 });

  const conv = await getAdminDb().collection('gateway_conversations').doc(conversationId).get();
  if (!conv.exists) return NextResponse.json({ success: false, error: 'conversation not found' }, { status: 404 });
  const c = conv.data() as { brandId?: string; channelNumberId?: string; clientName?: string };
  const brandId = c.brandId || 'unknown';
  const denied = await brandFeatureGuard(brandId, 'aiSuggestions', 'gateway', auth, { data: conv.data() });
  if (denied) return denied;

  try {
    const runtimeBrands = await loadRuntimeGatewayBrands();
    const result = await generateGatewaySuggestion(conversationId, brandId, body.clientName || c.clientName, runtimeBrands);
    if (!result) return NextResponse.json({ success: false, error: 'مساعد الـ AI غير مفعّل لهذا البراند' });
    await saveGatewaySuggestion(
      conversationId,
      `manual_${Date.now()}_${crypto.randomUUID()}`,
      brandId,
      c.channelNumberId || '',
      result.messageTsMs,
      {
        suggestedReply: result.reply,
        intent: result.intent,
        confidence: result.confidence,
        suggestedAction: result.suggestedAction,
        aiProvider: result.aiProvider,
      },
    );
    return NextResponse.json({
      success: true,
      data: { reply: result.reply, intent: result.intent, confidence: result.confidence, suggestedAction: result.suggestedAction },
    });
  } catch (e) {
    console.error('[waha-ai] suggest failed', e);
    return NextResponse.json({ success: false, error: 'الخدمة مشغولة حاليًا. جرّب بعد دقيقة.' }, { status: 502 });
  }
}
