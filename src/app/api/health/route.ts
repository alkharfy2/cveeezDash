import { NextResponse } from 'next/server';
import { existsSync } from 'node:fs';
import { hostname } from 'node:os';

/**
 * GET /api/health — liveness for the container healthcheck, Caddy's upstream
 * health check and the VPS alert script. No auth, no Firestore, no I/O beyond
 * one stat(): it must stay cheap and must never depend on a third party.
 *
 * Draining (blue-green rollout, deploy/vps/rollout.sh): touching
 * /tmp/draining inside the container flips this to 503, which makes Caddy stop
 * routing NEW requests here while in-flight ones finish. The old container is
 * only stopped after that window — the deploy no longer drops requests.
 */
export const dynamic = 'force-dynamic';

const DRAIN_FLAG = '/tmp/draining';
const startedAt = Date.now();

export async function GET() {
  const draining = existsSync(DRAIN_FLAG);
  return NextResponse.json(
    { ok: !draining, draining, instance: hostname(), uptimeSec: Math.round((Date.now() - startedAt) / 1000) },
    { status: draining ? 503 : 200, headers: { 'Cache-Control': 'no-store' } },
  );
}
