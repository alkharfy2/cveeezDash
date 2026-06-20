import { NextRequest, NextResponse } from 'next/server';
import { requireOperator } from '@/lib/api-auth';
import { getAbExperimentSettings, updateAbExperimentSettings } from '@/lib/whatsapp/ab-experiment';

// GET /api/whatsapp/experiment-settings — read the AI-only experiment kill-switch + bucket size.
export async function GET(request: NextRequest) {
  const op = await requireOperator(request);
  if (op instanceof NextResponse) return op;
  try {
    return NextResponse.json(await getAbExperimentSettings());
  } catch (e) {
    console.error('experiment-settings GET error:', e);
    return NextResponse.json({ aiOnlyEnabled: false, bucketSizePct: 20 });
  }
}

// PATCH /api/whatsapp/experiment-settings — flip the kill-switch / change the bucket size.
export async function PATCH(request: NextRequest) {
  const op = await requireOperator(request);
  if (op instanceof NextResponse) return op;
  // Flipping the AI-only experiment / price split affects 1-in-5 live conversations — admin only.
  if (op.role !== 'admin') {
    return NextResponse.json({ error: 'forbidden' }, { status: 403 });
  }
  try {
    const body = await request.json();
    const updates: Record<string, unknown> = {};
    if (typeof body.aiOnlyEnabled === 'boolean') updates.aiOnlyEnabled = body.aiOnlyEnabled;
    if (typeof body.bucketSizePct === 'number' && Number.isFinite(body.bucketSizePct)) {
      updates.bucketSizePct = Math.min(100, Math.max(0, Math.round(body.bucketSizePct)));
    }
    if (typeof body.priceStrategyEnabled === 'boolean') updates.priceStrategyEnabled = body.priceStrategyEnabled;
    if (typeof body.priceStrategyBucketSizePct === 'number' && Number.isFinite(body.priceStrategyBucketSizePct)) {
      updates.priceStrategyBucketSizePct = Math.min(100, Math.max(0, Math.round(body.priceStrategyBucketSizePct)));
    }
    if (Object.keys(updates).length === 0) {
      return NextResponse.json({ error: 'لا توجد إعدادات للتحديث' }, { status: 400 });
    }
    await updateAbExperimentSettings(updates);
    return NextResponse.json({ success: true, ...(await getAbExperimentSettings()) });
  } catch (e) {
    console.error('experiment-settings PATCH error:', e);
    return NextResponse.json({ error: 'فشل تحديث إعدادات التجربة' }, { status: 500 });
  }
}
