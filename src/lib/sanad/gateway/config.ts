import type { Firestore } from 'firebase-admin/firestore';
import { getAdminDb } from '@/lib/firebase-admin';
import { getSanadRuntime, type SanadRuntime } from '../config';
import { sanadIdKey } from '../funnel/ids';
import { sanadLog } from '../redact';

type Env = Record<string, string | undefined>;
export interface SanadGatewaySessionDoc {
  mode?: unknown;
  goLiveAtMs?: unknown;
  inventory?: { status?: unknown } | null;
}
export type SanadGatewayGate = { routing: 'off' | 'transfer_only' | 'live'; goLiveAtMs: number | null };
export const OFF_GATE: SanadGatewayGate = Object.freeze({ routing: 'off', goLiveAtMs: null });
export const SANAD_GATEWAY_SESSIONS_COLLECTION = 'sanad_gateway_sessions';
export function parseGatewaySessions(env: Env = process.env): Set<string> {
  return new Set((env.SANAD_GATEWAY_SESSIONS ?? '').split(',').map(s => s.trim()).filter(Boolean));
}
export function resolveGatewayGate(input: {
  runtime: SanadRuntime; allowlisted: boolean; doc: SanadGatewaySessionDoc | null; idKeyOk: boolean;
}): SanadGatewayGate {
  const { runtime, allowlisted, doc, idKeyOk } = input;
  if (!runtime.enabled || !allowlisted || !idKeyOk || !doc || (doc.mode !== 'transfer_only' && doc.mode !== 'live')) return OFF_GATE;
  const goLiveAtMs = typeof doc.goLiveAtMs === 'number' && Number.isFinite(doc.goLiveAtMs) ? doc.goLiveAtMs : null;
  const live = doc.mode === 'live' && doc.inventory?.status === 'complete' && goLiveAtMs !== null && runtime.dryRun === false;
  return { routing: live ? 'live' : 'transfer_only', goLiveAtMs };
}
const cache = new Map<string, { at: number; value: SanadGatewayGate }>();
export function resetSanadGatewayGateCache(): void { cache.clear(); }
export async function getSanadGatewayGate(session: string, opts?: {
  env?: Env; db?: Firestore; runtime?: SanadRuntime;
}): Promise<SanadGatewayGate> {
  const env = opts?.env ?? process.env;
  // The production default must not even read Sanad's runtime document.
  if (!parseGatewaySessions(env).has(session)) return OFF_GATE;
  try {
    const runtime = opts?.runtime ?? await getSanadRuntime(env);
    if (!runtime.enabled) return OFF_GATE;
    let idKeyOk = false;
    try { sanadIdKey(env); idKeyOk = true; } catch { return OFF_GATE; }
    const cached = cache.get(session);
    if (cached && Date.now() - cached.at < 30_000) {
      // A newly dry runtime must not inherit an earlier live routing decision.
      return cached.value.routing === 'live' && runtime.dryRun !== false
        ? { ...cached.value, routing: 'transfer_only' } : cached.value;
    }
    const snap = await (opts?.db ?? getAdminDb()).collection(SANAD_GATEWAY_SESSIONS_COLLECTION).doc(session).get();
    const value = resolveGatewayGate({ runtime, allowlisted: true, idKeyOk,
      doc: snap.exists ? snap.data() as SanadGatewaySessionDoc : null });
    cache.set(session, { at: Date.now(), value });
    return value;
  } catch (error) {
    sanadLog.error('gateway-gate', 'Gateway gate unreadable — failing closed', error);
    cache.set(session, { at: Date.now(), value: OFF_GATE });
    return OFF_GATE;
  }
}
