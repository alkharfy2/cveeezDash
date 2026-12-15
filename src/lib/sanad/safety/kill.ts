/**
 * K1 kill switches (brief R10). Two scopes, one rule: read uncached, right before a transport call.
 *
 *   Global:       `sanad_config/runtime.killed` (and env SANAD_KILL), see ../config.ts.
 *   Per customer: `sanad_customer_kills/{convId}.killed`.
 *
 * Both live in Firestore, so a flip made from either blue/green slot reaches the other one at its very next check;
 * nothing here is cached in a process. A killed customer gets no Sanad WhatsApp message, email or kit (DECISIONS #68):
 * queued WhatsApp entries are cancelled at dispatch, approved emails wait, builders and allocation skip the customer.
 * Inbound is still processed, so STOP and «امسح بياناتي» are still recorded.
 */
import type { Firestore, Transaction } from 'firebase-admin/firestore';
import { SANAD_RUNTIME_DOC } from '../config';

export const CUSTOMER_KILLS = 'sanad_customer_kills';
/** Fixed reasons only: an admin's free text could carry a name or a number, and this doc outlives erasure. */
export const KILL_REASONS = ['complaint', 'quality', 'payment', 'safety', 'other'] as const;
export type KillReason = typeof KILL_REASONS[number];
export interface CustomerKill {
  convId: string; killed: boolean; reason: KillReason; by: string; atMs: number;
  generation?: number; liftedBy: string | null; liftedAtMs: number | null;
}
export const customerKillRef = (db: Firestore, convId: string) => db.collection(CUSTOMER_KILLS).doc(convId);
const validConvId = (id: unknown): id is string => typeof id === 'string' && /^[A-Za-z0-9_-]{1,128}$/.test(id);

export async function customerKillState(db: Firestore, convId: string, tx?: Transaction) {
  if (!validConvId(convId)) return { killed: true, generation: 0, liftedAtMs: null };
  const ref = customerKillRef(db, convId), snap = tx ? await tx.get(ref) : await ref.get();
  const kill = snap.data() as CustomerKill | undefined;
  return { killed: kill?.killed === true, generation: kill?.generation ?? 0, liftedAtMs: kill?.liftedAtMs ?? null };
}

/** Approved mail checks only the live flag. WhatsApp entries cannot cross a kill, even after a lift. */
export async function readCustomerKill(db: Firestore, convId: string, tx?: Transaction,
  queued?: { createdAtMs: number; killGeneration?: number }): Promise<boolean> {
  const kill = await customerKillState(db, convId, tx);
  if (kill.killed || !queued) return kill.killed;
  return queued.killGeneration != null ? queued.killGeneration !== kill.generation
    : kill.liftedAtMs != null && queued.createdAtMs <= kill.liftedAtMs;
}
/** Batch form for builders: the killed subset of `convIds` (unknown ids count as killed). */
export async function readCustomerKills(db: Firestore, convIds: readonly string[]): Promise<Set<string>> {
  const killed = new Set<string>(), valid: string[] = [];
  for (const id of new Set(convIds)) { if (validConvId(id)) valid.push(id); else killed.add(id); }
  for (let i = 0; i < valid.length; i += 100) {
    const rows = await db.getAll(...valid.slice(i, i + 100).map(id => customerKillRef(db, id)), { fieldMask: ['killed'] });
    rows.forEach(row => { if (row.data()?.killed === true) killed.add(row.id); });
  }
  return killed;
}

export type SafetyResult = { ok: true } | { ok: false; error: 'invalid_input' | 'not_found' | 'unchanged' };

/** Admin only (the route checks the role). Audited in the same transaction as the flip. */
export async function setCustomerKill(db: Firestore, input: { convId: string; killed: boolean; reason?: KillReason; by: string; nowMs: number }): Promise<SafetyResult> {
  if (!validConvId(input.convId) || !input.by.trim() || !Number.isFinite(input.nowMs)
    || (input.killed && !KILL_REASONS.includes(input.reason as KillReason))) return { ok: false, error: 'invalid_input' };
  const ref = customerKillRef(db, input.convId), audit = db.collection('sanad_config_audit').doc();
  return db.runTransaction(async tx => {
    const [conv, current] = await tx.getAll(db.doc(`sanad_conversations/${input.convId}`), ref);
    if (!conv.exists) return { ok: false, error: 'not_found' } as const;
    const before = current.data() as CustomerKill | undefined;
    if ((before?.killed === true) === input.killed) return { ok: false, error: 'unchanged' } as const;
    const after: CustomerKill = input.killed
      ? { convId: input.convId, generation: (before?.generation ?? 0) + 1, killed: true, reason: input.reason!, by: input.by, atMs: input.nowMs, liftedBy: null, liftedAtMs: null }
      : { ...before!, killed: false, liftedBy: input.by, liftedAtMs: input.nowMs };
    tx.set(ref, after);
    tx.create(audit, { doc: 'customer_kill', convId: input.convId, by: input.by, atMs: input.nowMs, before: before ?? null, after });
    return { ok: true } as const;
  });
}

export const RUNTIME_SWITCHES = ['killed', 'dryRun'] as const;
export type RuntimeSwitch = typeof RUNTIME_SWITCHES[number];
/** The runtime doc alone never enables real sends: env SANAD_DRY_RUN=false and production are still required. */
export async function setRuntimeSwitch(db: Firestore, input: { key: RuntimeSwitch; value: boolean; by: string; nowMs: number }): Promise<SafetyResult> {
  if (!RUNTIME_SWITCHES.includes(input.key) || typeof input.value !== 'boolean' || !input.by.trim() || !Number.isFinite(input.nowMs)) {
    return { ok: false, error: 'invalid_input' };
  }
  const ref = db.doc(SANAD_RUNTIME_DOC), audit = db.collection('sanad_config_audit').doc();
  return db.runTransaction(async tx => {
    const before = (await tx.get(ref)).data() ?? {};
    // A missing dryRun means dry; a missing killed means not killed.
    const current = input.key === 'dryRun' ? before.dryRun !== false : before.killed === true;
    if (current === input.value) return { ok: false, error: 'unchanged' } as const;
    const after = { ...before, [input.key]: input.value, updatedBy: input.by, updatedAtMs: input.nowMs };
    tx.set(ref, after);
    tx.create(audit, { doc: 'runtime', by: input.by, atMs: input.nowMs, before, after });
    return { ok: true } as const;
  });
}
