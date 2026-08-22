// AI health probe — live-pings the text providers (Gemini + Zen + Groq) with a tiny
// prompt so an outage is detectable in seconds instead of "after a customer complains".
// Also surfaces recent ai_health_events.
//
// GET /api/whatsapp/ai-health  → { ok, gemini, zen, groq, zenModels, recentFailures }

import { NextRequest, NextResponse } from 'next/server';
import { GEMINI_MODELS } from '@/ai/genkit';
import { initializeApp, getApps, cert } from 'firebase-admin/app';
import { getFirestore } from 'firebase-admin/firestore';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
export const maxDuration = 30;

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
  /**
   * Mirror the reply path by READING its ladder, not by restating it.
   *
   * Hardcoding models here made this probe answer a different question than the
   * one being asked. It reported «gemini: ok» for hours while every real call
   * was returning 404, because it tested gemini-2.5-flash against the first key
   * while the rotation used newer keys that Google has already cut off from the
   * 2.5 line. A health check that does not exercise production's own
   * configuration is worse than no health check: it argues against the
   * evidence, and it was believed over the evidence for most of a day.
   *
   * Still healthy if ANY model in the ladder answers — a transient 503 on the
   * strongest one is not an outage.
   */
  const models = GEMINI_MODELS.map((m) => m.replace(/^googleai\//, ''));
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

async function probeNvidia(): Promise<{ ok: boolean; ms: number; error?: string; model?: string }> {
  const t0 = Date.now();
  if (!process.env.NVIDIA_API_KEY) return { ok: false, ms: 0, error: 'NVIDIA_API_KEY missing' };
  try {
    const { generateNvidiaReply } = await import('@/lib/ai-fallback');
    /**
     * Ask for something CONCRETE, and leave room to answer.
     *
     * This probed with `user: 'Reply with: OK', maxTokens: 5` and reported
     * `nvidia: false` while the provider was working perfectly. Measured on the
     * live key: the diffusion model returns an EMPTY completion for a trivial
     * instruction (HTTP 200, finish_reason stop, zero content) and answers the
     * same request phrased as a real task in 1.3 s.
     *
     * Second time this endpoint has argued against the evidence by testing
     * something production never does — the Gemini probe did it with a retired
     * model. A probe has to look like the work.
     */
    const r = await generateNvidiaReply({
      system: 'You return JSON only.',
      user: 'Return ONLY this JSON object, no prose: {"ok": true}',
      maxTokens: 64,
      timeoutMs: 12_000,
    });
    return r?.text
      ? { ok: true, ms: Date.now() - t0, model: r.model }
      : { ok: false, ms: Date.now() - t0, error: 'no reply (NVIDIA model failed)' };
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

  const [gemini, groq, zen, nvidia] = await Promise.all([probeGemini(), probeGroq(), probeZen(), probeNvidia()]);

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

  // Service is up if ANY text provider can answer (reply path: Gemini→Zen→Groq→NVIDIA).
  const ok = gemini.ok || groq.ok || zen.ok || nvidia.ok;
  const healthyProviders = [
    gemini.ok && 'gemini',
    zen.ok && 'zen',
    groq.ok && 'groq',
    nvidia.ok && 'nvidia',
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
        nvidia: { ok: nvidia.ok, model: nvidia.model },
        zenModels,
      },
      { status: ok ? 200 : 503 },
    );
  }

  return NextResponse.json(
    { ok, healthyProviders, gemini, zen, groq, nvidia, zenModels, recentFailures },
    { status: ok ? 200 : 503 },
  );
}
