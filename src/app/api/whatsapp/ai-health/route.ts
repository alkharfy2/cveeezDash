// AI health probe — live-pings Gemini + Claude with a 1-token prompt so an
// outage (like the GCP-project key break) is detectable in seconds instead
// of "after a customer complains". Also surfaces recent ai_health_events.
//
// GET /api/whatsapp/ai-health  → { ok, gemini:{ok,ms,error?}, claude:{...}, recentFailures }

import { NextRequest, NextResponse } from 'next/server';
import { initializeApp, getApps, cert } from 'firebase-admin/app';
import { getFirestore } from 'firebase-admin/firestore';
import Anthropic from '@anthropic-ai/sdk';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
export const maxDuration = 30;

const CLAUDE_MODEL = 'claude-haiku-4-5-20251001';

function ensureAdmin() {
  if (getApps().length > 0) return;
  let pk = process.env.FIREBASE_PRIVATE_KEY || '';
  if (pk.includes('\\n')) pk = pk.replace(/\\n/g, '\n');
  pk = pk.replace(/^["']|["']$/g, '');
  if (process.env.FIREBASE_PROJECT_ID && process.env.FIREBASE_CLIENT_EMAIL && pk) {
    initializeApp({ credential: cert({
      projectId: process.env.FIREBASE_PROJECT_ID,
      clientEmail: process.env.FIREBASE_CLIENT_EMAIL,
      privateKey: pk,
    }) });
  }
}

async function probeGemini(): Promise<{ ok: boolean; ms: number; error?: string; model?: string }> {
  const key = process.env.GOOGLE_GENAI_API_KEY || process.env.GEMINI_API_KEY || '';
  const t0 = Date.now();
  if (!key) return { ok: false, ms: 0, error: 'GEMINI_API_KEY missing' };
  // Mirror the reply path: gemini-2.5-flash flaps with 503 "high demand", so the real
  // service stays up via the lite fallback. Report healthy if EITHER model answers, so
  // a transient primary 503 doesn't raise a false "Gemini down" alarm.
  const models = ['gemini-2.5-flash', 'gemini-2.5-flash-lite'];
  let lastErr = '';
  for (const model of models) {
    try {
      const ctrl = new AbortController();
      const to = setTimeout(() => ctrl.abort(), 12_000);
      const res = await fetch(
        `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent?key=${key}`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ contents: [{ parts: [{ text: 'Reply with: OK' }] }] }),
          signal: ctrl.signal,
        },
      );
      clearTimeout(to);
      if (res.ok) return { ok: true, ms: Date.now() - t0, model };
      const body = await res.text();
      lastErr = `${model} → HTTP ${res.status}: ${body.slice(0, 120)}`;
    } catch (e) {
      lastErr = `${model} → ${e instanceof Error ? e.message : String(e)}`;
    }
  }
  return { ok: false, ms: Date.now() - t0, error: lastErr };
}

async function probeClaude(): Promise<{ ok: boolean; ms: number; error?: string }> {
  const key = process.env.ANTHROPIC_API_KEY;
  const t0 = Date.now();
  if (!key) return { ok: false, ms: 0, error: 'ANTHROPIC_API_KEY missing' };
  try {
    const client = new Anthropic({ apiKey: key });
    await client.messages.create({
      model: CLAUDE_MODEL,
      max_tokens: 5,
      messages: [{ role: 'user', content: 'Reply with: OK' }],
    });
    return { ok: true, ms: Date.now() - t0 };
  } catch (e) {
    return { ok: false, ms: Date.now() - t0, error: e instanceof Error ? e.message : String(e) };
  }
}

// Probe the text-fallback providers using the SAME code the reply path uses, so this
// verifies they actually answer (not just that a key is set).
async function probeGroq(): Promise<{ ok: boolean; ms: number; error?: string; model?: string }> {
  const t0 = Date.now();
  if (!process.env.GROQ_API_KEY) return { ok: false, ms: 0, error: 'GROQ_API_KEY missing' };
  try {
    const { generateGroqReply } = await import('@/lib/ai-fallback');
    const r = await generateGroqReply({ system: 'You are a health probe.', user: 'Reply with: OK', maxTokens: 5, timeoutMs: 12_000 });
    return r?.text
      ? { ok: true, ms: Date.now() - t0, model: r.model }
      : { ok: false, ms: Date.now() - t0, error: 'no reply (all Groq models failed)' };
  } catch (e) {
    return { ok: false, ms: Date.now() - t0, error: e instanceof Error ? e.message : String(e) };
  }
}

async function probeZen(): Promise<{ ok: boolean; ms: number; error?: string; model?: string }> {
  const t0 = Date.now();
  if (!process.env.OPENCODE_ZEN_API_KEY) return { ok: false, ms: 0, error: 'OPENCODE_ZEN_API_KEY missing' };
  try {
    const { generateZenReply } = await import('@/lib/ai-fallback');
    const r = await generateZenReply({ system: 'You are a health probe.', user: 'Reply with: OK', maxTokens: 5, timeoutMs: 12_000 });
    return r?.text
      ? { ok: true, ms: Date.now() - t0, model: r.model }
      : { ok: false, ms: Date.now() - t0, error: 'no reply (all Zen models failed / $0 balance)' };
  } catch (e) {
    return { ok: false, ms: Date.now() - t0, error: e instanceof Error ? e.message : String(e) };
  }
}

export async function GET(req: NextRequest) {
  // Detailed upstream error bodies (which can carry project/billing/key
  // diagnostics) are only returned to an authenticated caller. Anonymous
  // callers get a minimal up/down status so the endpoint can't be used to
  // fingerprint infra or scrape outage details.
  const authed =
    !process.env.CRON_SECRET ||
    req.headers.get('authorization') === `Bearer ${process.env.CRON_SECRET}`;

  const [gemini, claude, groq, zen] = await Promise.all([probeGemini(), probeClaude(), probeGroq(), probeZen()]);

  // Models the Zen account actually exposes (discovered live) — diagnostic for the
  // self-healing fallback, and shows whether the catalog is reachable at all.
  let zenModels: string[] = [];
  try {
    const { listZenModels } = await import('@/lib/ai-fallback');
    zenModels = await listZenModels();
  } catch { /* best-effort */ }

  let recentFailures: { severity: string; provider: string; message: string; at: string }[] = [];
  try {
    ensureAdmin();
    if (getApps().length > 0) {
      const db = getFirestore();
      const snap = await db.collection('ai_health_events').orderBy('createdAt', 'desc').limit(5).get();
      recentFailures = snap.docs.map(d => {
        const x = d.data();
        return {
          severity: x.severity,
          provider: x.provider,
          message: String(x.message || '').slice(0, 160),
          at: x.createdAt?.toDate?.()?.toISOString?.() || null,
        };
      });
    }
  } catch { /* event log is best-effort */ }

  // Service is up if ANY text provider can answer (the reply path falls over Gemini→Zen→Groq).
  const ok = gemini.ok || groq.ok || zen.ok || claude.ok;
  const healthyProviders = [
    gemini.ok && 'gemini',
    zen.ok && 'zen',
    groq.ok && 'groq',
    claude.ok && 'claude',
  ].filter(Boolean);

  if (!authed) {
    // Minimal status only — no raw upstream error strings, no event log.
    return NextResponse.json(
      {
        ok,
        healthyProviders,
        gemini: { ok: gemini.ok },
        zen: { ok: zen.ok, model: zen.model },
        groq: { ok: groq.ok },
        claude: { ok: claude.ok },
        zenModels,
      },
      { status: ok ? 200 : 503 },
    );
  }

  return NextResponse.json(
    { ok, healthyProviders, gemini, zen, groq, claude, zenModels, recentFailures },
    { status: ok ? 200 : 503 },
  );
}
