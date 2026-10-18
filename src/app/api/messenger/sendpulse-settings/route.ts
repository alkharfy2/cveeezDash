import { NextRequest, NextResponse } from 'next/server';
import { verifyAdminAuth } from '@/lib/admin-utils';
import { getSpSettings, saveSpSettings, settingsRef, normalizeCleanup } from '@/lib/messenger/sendpulse-settings';
import { getSpAccountInfo, listSpBots, runSendpulseCleanup } from '@/lib/messenger/sendpulse-cleanup';
import { resetSpAccountCaches, isSendpulseConfigured } from '@/lib/messenger/sendpulse';
import { FieldValue } from '@/lib/whatsapp/db';

export const dynamic = 'force-dynamic';
export const maxDuration = 120;

const errMsg = (e: unknown) => (e instanceof Error ? e.message : String(e)).slice(0, 300);
const hint = (key: string) => (key ? `••••${key.slice(-4)}` : '');

// GET — admin: current account (live from SendPulse), bots, cleanup settings, last cleanup run.
export async function GET(request: NextRequest) {
  const auth = await verifyAdminAuth(request);
  if (!auth.ok) return auth.res;

  const s = await getSpSettings();
  const doc = (await settingsRef().get()).data() || {};
  const base = {
    source: s.source,
    keyHint: hint(s.apiKey || s.clientId),
    cleanup: s.cleanup,
    lastCleanup: doc.lastCleanup
      ? { ...doc.lastCleanup, at: doc.lastCleanup.at?.toDate?.()?.toISOString?.() || null }
      : null,
    updatedAt: doc.updatedAt?.toDate?.()?.toISOString?.() || null,
    webhookUrl: process.env.SENDPULSE_WEBHOOK_TOKEN
      ? `https://${process.env.DASH_DOMAIN || 'dash.cveeez.net'}/api/messenger/sendpulse-webhook?token=${process.env.SENDPULSE_WEBHOOK_TOKEN.trim()}`
      : null,
  };
  if (!(await isSendpulseConfigured())) return NextResponse.json({ ...base, account: null, bots: [] });

  try {
    const [account, bots] = await Promise.all([getSpAccountInfo(), listSpBots()]);
    return NextResponse.json({ ...base, account, bots });
  } catch (e) {
    return NextResponse.json({ ...base, account: null, bots: [], accountError: errMsg(e) });
  }
}

// PUT — admin: { apiKey?: string } switches account (tested before saving),
// { useEnv: true } drops the dashboard key, { cleanup?: {...} } updates cleanup settings.
export async function PUT(request: NextRequest) {
  const auth = await verifyAdminAuth(request);
  if (!auth.ok) return auth.res;
  const body = await request.json().catch(() => ({}));
  const patch: Record<string, unknown> = {};
  let accountChanged = false;

  const newKey = typeof body.apiKey === 'string' ? body.apiKey.trim() : '';
  if (newKey) {
    if (newKey.length < 10 || /\s/.test(newKey)) {
      return NextResponse.json({ error: 'المفتاح شكله غلط — انسخه تاني من SendPulse' }, { status: 400 });
    }
    try {
      const [account, bots] = await Promise.all([getSpAccountInfo(newKey), listSpBots(newKey)]);
      if (!bots.length) {
        return NextResponse.json({ error: 'المفتاح شغال بس الأكاونت ده مفيهوش صفحة فيسبوك متوصّلة — وصّل الصفحة في SendPulse الأول' }, { status: 400 });
      }
      patch.apiKey = newKey;
      patch.replyFlowId = FieldValue.delete(); // flow ids belong to the old account's bots
      patch.accountPlan = account.plan;
      accountChanged = true;
    } catch (e) {
      return NextResponse.json({ error: `SendPulse رفض المفتاح: ${errMsg(e)}` }, { status: 400 });
    }
  } else if (body.useEnv === true) {
    patch.apiKey = FieldValue.delete();
    patch.replyFlowId = FieldValue.delete();
    accountChanged = true;
  }

  if (body.cleanup && typeof body.cleanup === 'object') patch.cleanup = normalizeCleanup(body.cleanup);
  if (!Object.keys(patch).length) return NextResponse.json({ error: 'مفيش تغيير' }, { status: 400 });

  await saveSpSettings(patch, auth.uid);
  if (accountChanged) await resetSpAccountCaches();
  return NextResponse.json({ ok: true, accountChanged });
}

// POST { action: 'cleanup' } — admin: run the subscriber cleanup now (even if auto is off).
export async function POST(request: NextRequest) {
  const auth = await verifyAdminAuth(request);
  if (!auth.ok) return auth.res;
  const body = await request.json().catch(() => ({}));
  if (body.action !== 'cleanup') return NextResponse.json({ error: 'unknown action' }, { status: 400 });
  try {
    return NextResponse.json({ ok: true, result: await runSendpulseCleanup({ force: true }) });
  } catch (e) {
    return NextResponse.json({ error: `التنضيف فشل: ${errMsg(e)}` }, { status: 500 });
  }
}
