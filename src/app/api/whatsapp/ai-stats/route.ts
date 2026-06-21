import { NextRequest, NextResponse } from 'next/server';
import { initializeApp, getApps, cert } from 'firebase-admin/app';
import { getAuth } from 'firebase-admin/auth';
import { getFirestore, Timestamp } from 'firebase-admin/firestore';

function getAdmin() {
  if (getApps().length > 0) return getApps()[0];
  const json = process.env.FIREBASE_SERVICE_ACCOUNT;
  if (json) return initializeApp({ credential: cert(JSON.parse(json)) });
  let privateKey = process.env.FIREBASE_PRIVATE_KEY || '';
  if (privateKey.includes('\\n')) privateKey = privateKey.replace(/\\n/g, '\n');
  privateKey = privateKey.replace(/^["']|["']$/g, '');
  return initializeApp({
    credential: cert({
      projectId: process.env.FIREBASE_PROJECT_ID!,
      clientEmail: process.env.FIREBASE_CLIENT_EMAIL!,
      privateKey,
    }),
  });
}

export async function GET(req: NextRequest) {
  const authHeader = req.headers.get('authorization') || '';
  const token = authHeader.startsWith('Bearer ') ? authHeader.slice(7) : null;
  if (!token) return NextResponse.json({ error: 'unauthorized' }, { status: 401 });

  let app, decoded;
  try {
    app = getAdmin();
    decoded = await getAuth(app).verifyIdToken(token);
  } catch (err) {
    return NextResponse.json({ error: 'auth_failed', detail: String(err) }, { status: 401 });
  }
  if (!decoded?.uid) return NextResponse.json({ error: 'invalid_token' }, { status: 401 });

  const db = getFirestore(app);

  // Role check (lenient — return basic stats even on role read failure)
  try {
    const userDoc = await db.collection('users').doc(decoded.uid).get();
    const role = userDoc.data()?.role;
    if (role !== 'admin' && role !== 'team_leader') {
      return NextResponse.json({ error: 'forbidden' }, { status: 403 });
    }
  } catch (err) {
    return NextResponse.json({ error: 'role_check_failed', detail: String(err) }, { status: 500 });
  }

  const days = Number(req.nextUrl.searchParams.get('days') || 30);
  const since = Timestamp.fromMillis(Date.now() - days * 24 * 60 * 60 * 1000);

  const result: Record<string, unknown> = {
    days,
    aiRepliesCount: 0,
    uniqueConversationsWithAi: 0,
    ratings: { up: 0, down: 0, total: 0, positiveRate: null as number | null },
    successfulPatterns: 0,
    negativeExamples: 0,
    conversionRate: 0,
    conversionSample: 0,
    purchasedAfterAi: 0,
    topIntents: [] as [string, number][],
    errors: [] as string[],
  };

  // 1. AI replies — try with composite filter; fall back to single filter if index missing
  const aiConvIds = new Set<string>();
  try {
    const snap = await db.collection('whatsapp_messages')
      .where('sentBy', 'in', ['ai-auto-reply', 'ai-hybrid-reply'])
      .where('timestamp', '>=', since)
      .limit(2000)
      .get();
    result.aiRepliesCount = snap.size;
    snap.forEach((d) => {
      const cid = d.data().conversationId;
      if (cid) aiConvIds.add(cid);
    });
  } catch {
    // Fallback: query without timestamp filter, then filter in memory
    try {
      const snap = await db.collection('whatsapp_messages')
        .where('sentBy', 'in', ['ai-auto-reply', 'ai-hybrid-reply'])
        .limit(2000)
        .get();
      let count = 0;
      snap.forEach((d) => {
        const ts = d.data().timestamp as Timestamp | undefined;
        if (ts && ts.toMillis() >= since.toMillis()) {
          count++;
          const cid = d.data().conversationId;
          if (cid) aiConvIds.add(cid);
        }
      });
      result.aiRepliesCount = count;
    } catch (e) {
      (result.errors as string[]).push(`ai_replies: ${String(e).slice(0, 100)}`);
    }
  }
  result.uniqueConversationsWithAi = aiConvIds.size;

  // 2. Ratings
  try {
    const snap = await db.collection('ai_message_ratings').orderBy('createdAt', 'desc').limit(500).get();
    let ups = 0, downs = 0;
    snap.forEach((d) => {
      const data = d.data();
      const ts = data.createdAt as Timestamp | undefined;
      if (ts && ts.toMillis() < since.toMillis()) return;
      if (data.rating === 'up') ups++;
      else if (data.rating === 'down') downs++;
    });
    const total = ups + downs;
    result.ratings = {
      up: ups,
      down: downs,
      total,
      positiveRate: total > 0 ? (ups / total) * 100 : null,
    };
  } catch (e) {
    (result.errors as string[]).push(`ratings: ${String(e).slice(0, 100)}`);
  }

  // 3. Successful patterns
  try {
    const snap = await db.collection('successful_sales_examples').orderBy('createdAt', 'desc').limit(500).get();
    let count = 0;
    const intentCounts: Record<string, number> = {};
    snap.forEach((d) => {
      const ts = d.data().createdAt as Timestamp | undefined;
      if (ts && ts.toMillis() < since.toMillis()) return;
      count++;
      const intent = d.data().intent || 'other';
      intentCounts[intent] = (intentCounts[intent] || 0) + 1;
    });
    result.successfulPatterns = count;
    result.topIntents = Object.entries(intentCounts).sort((a, b) => b[1] - a[1]).slice(0, 5);
  } catch (e) {
    (result.errors as string[]).push(`success: ${String(e).slice(0, 100)}`);
  }

  // 4. Negative examples
  try {
    const snap = await db.collection('negative_examples').orderBy('createdAt', 'desc').limit(500).get();
    let count = 0;
    snap.forEach((d) => {
      const ts = d.data().createdAt as Timestamp | undefined;
      if (ts && ts.toMillis() < since.toMillis()) return;
      count++;
    });
    result.negativeExamples = count;
  } catch (e) {
    (result.errors as string[]).push(`negative: ${String(e).slice(0, 100)}`);
  }

  // 5b. Funnel stats — drop-off analysis
  try {
    const { getFunnelStats } = await import('@/lib/funnel-tracker');
    const funnel = await getFunnelStats(days);
    result.funnel = funnel;
  } catch (e) {
    (result.errors as string[]).push(`funnel: ${String(e).slice(0, 100)}`);
  }

  // 5. Conversion rate (sample of 100)
  try {
    const sampleIds = [...aiConvIds].slice(0, 100);
    let purchased = 0;
    for (const cid of sampleIds) {
      try {
        const c = await db.collection('whatsapp_conversations').doc(cid).get();
        const tags = (c.data()?.tags || []) as string[];
        if (tags.includes('purchased')) purchased++;
      } catch { /* skip */ }
    }
    result.conversionSample = sampleIds.length;
    result.purchasedAfterAi = purchased;
    result.conversionRate = sampleIds.length > 0 ? (purchased / sampleIds.length) * 100 : 0;
  } catch (e) {
    (result.errors as string[]).push(`conversion: ${String(e).slice(0, 100)}`);
  }

  // 6. Provider breakdown + recent failures — makes silent AI degradation
  //    (Gemini down → Claude/canned) visible on the dashboard.
  try {
    const snap = await db.collection('whatsapp_ai_suggestions')
      .where('createdAt', '>=', since)
      .limit(3000)
      .get();
    const byProvider: Record<string, number> = { gemini: 0, 'diffgemma-fallback': 0, 'minimax-fallback': 0, 'zen-fallback': 0, 'groq-fallback': 0, 'nvidia-fallback': 0, 'claude-fallback': 0, deterministic: 0, unknown: 0 };
    let confSum = 0, confN = 0, autoSent = 0, total = 0;
    snap.forEach((d) => {
      const x = d.data();
      total++;
      const p = (x.aiProvider as string) || 'unknown';
      byProvider[p] = (byProvider[p] || 0) + 1;
      if (typeof x.confidence === 'number') { confSum += x.confidence; confN++; }
      if (x.status === 'auto_sent' || x.shouldAutoSend === true) autoSent++;
    });
    const fallbackCount = (byProvider['diffgemma-fallback'] || 0) + (byProvider['minimax-fallback'] || 0) + (byProvider['zen-fallback'] || 0) + (byProvider['groq-fallback'] || 0) + (byProvider['nvidia-fallback'] || 0) + (byProvider['claude-fallback'] || 0) + (byProvider['deterministic'] || 0);
    result.providerStats = {
      total,
      byProvider,
      fallbackPct: total ? Math.round((fallbackCount / total) * 1000) / 10 : 0,
      avgConfidence: confN ? Math.round((confSum / confN) * 100) / 100 : null,
      autoSendPct: total ? Math.round((autoSent / total) * 1000) / 10 : 0,
    };
  } catch (e) {
    (result.errors as string[]).push(`providerStats: ${String(e).slice(0, 100)}`);
  }

  try {
    const snap = await db.collection('ai_health_events').orderBy('createdAt', 'desc').limit(5).get();
    result.recentAiFailures = snap.docs.map((d) => {
      const x = d.data();
      return {
        severity: x.severity || 'warning',
        provider: x.provider || 'gemini',
        message: String(x.message || '').slice(0, 140),
        at: (x.createdAt as Timestamp | undefined)?.toDate?.()?.toISOString?.() || null,
      };
    });
  } catch (e) {
    (result.errors as string[]).push(`aiFailures: ${String(e).slice(0, 100)}`);
  }

  // 7. Campaign attribution — purchased clients per ad campaign (CTWA).
  try {
    const snap = await db.collection('whatsapp_conversations')
      .where('entryPoint', '==', 'ctwa')
      .limit(5000)
      .get();
    const camp: Record<string, { leads: number; purchased: number }> = {};
    snap.forEach((d) => {
      const x = d.data();
      const name = x.campaign?.campaignName;
      if (!name) return;
      camp[name] = camp[name] || { leads: 0, purchased: 0 };
      camp[name].leads++;
      if ((x.tags || []).includes('purchased')) camp[name].purchased++;
    });
    result.campaignAttribution = Object.entries(camp)
      .map(([name, v]) => ({ campaign: name, leads: v.leads, purchased: v.purchased }))
      .sort((a, b) => b.purchased - a.purchased || b.leads - a.leads);
  } catch (e) {
    (result.errors as string[]).push(`campaign: ${String(e).slice(0, 100)}`);
  }

  return NextResponse.json(result);
}
