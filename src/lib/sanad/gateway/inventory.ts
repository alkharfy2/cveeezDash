import { randomUUID } from 'node:crypto';
import { FieldPath, type Firestore } from 'firebase-admin/firestore';
import type { SanadRuntime } from '../config';
import { aliasesFromChatId, aliasesFromConversation, aliasesFromLidPair, liveModeReason,
  type GatewayMode, type InventoryAlias } from './action-rules';
import { GatewayActionError } from './actions';
import { SANAD_GATEWAY_SESSIONS_COLLECTION, resetSanadGatewayGateCache } from './config';
import { gatewayAliasDocId } from './ids';

export interface GatewayInventory {
  status: 'running' | 'complete'; phase: 'waha_chats' | 'waha_lids' | 'firestore' | 'done';
  cursor: number | string | null; chats: number; aliases: number; startedAtMs: number;
  completedAtMs: number | null; notes: string[];
}
export interface InventoryDeps {
  db: Firestore; env?: Record<string, string | undefined>; now?: () => number;
  chatsPage(session: string, offset: number): Promise<{ ids: unknown[]; hasMore: boolean }>;
  lidsPage(session: string, offset: number): Promise<{ pairs: { lid?: unknown; pn?: unknown }[]; hasMore: boolean; unavailable?: boolean }>;
}
/** One source page per call. All alias writes precede the checkpoint; retries are idempotent. */
export async function inventoryStep(deps: InventoryDeps, session: string, uid: string, restart = false): Promise<GatewayInventory> {
  const { db } = deps, now = deps.now ?? Date.now, atMs = now(), lease = randomUUID();
  const ref = db.collection(SANAD_GATEWAY_SESSIONS_COLLECTION).doc(session);
  const inventory = await db.runTransaction(async tx => {
    const d = (await tx.get(ref)).data();
    if (d?.mode === 'live') throw new GatewayActionError('inventory_live');
    if (d?.inventoryLease?.untilMs > atMs) throw new GatewayActionError('inventory_busy');
    const inv: GatewayInventory = !restart && d?.inventory?.status === 'running' ? d.inventory : {
      status: 'running', phase: 'waha_chats', cursor: null, chats: 0, aliases: 0,
      startedAtMs: atMs, completedAtMs: null, notes: [],
    };
    tx.set(ref, { inventory: inv, inventoryLease: { owner: lease, untilMs: atMs + 40_000 },
      updatedBy: uid, updatedAtMs: atMs }, { merge: true });
    return inv;
  });
  try {
    const next = { ...inventory, notes: [...inventory.notes] };
    let aliases: InventoryAlias[] = [];
    if (inventory.phase === 'waha_chats') {
      const page = await deps.chatsPage(session, Number(inventory.cursor ?? 0));
      aliases = page.ids.flatMap(aliasesFromChatId);
      next.chats += page.ids.filter(id => aliasesFromChatId(id).length > 0).length;
      next.phase = page.hasMore ? 'waha_chats' : 'waha_lids';
      next.cursor = page.hasMore ? Number(inventory.cursor ?? 0) + 100 : null;
    } else if (inventory.phase === 'waha_lids') {
      const page = await deps.lidsPage(session, Number(inventory.cursor ?? 0));
      aliases = page.pairs.flatMap(aliasesFromLidPair);
      if (page.unavailable && !next.notes.includes('lids_unavailable')) next.notes.push('lids_unavailable');
      next.phase = page.hasMore && !page.unavailable ? 'waha_lids' : 'firestore';
      next.cursor = next.phase === 'waha_lids' ? Number(inventory.cursor ?? 0) + 100 : null;
    } else if (inventory.phase === 'firestore') {
      let q = db.collection('gateway_conversations').where('channelNumberId', '==', session)
        .orderBy(FieldPath.documentId()).limit(300);
      if (inventory.cursor) q = q.startAfter(inventory.cursor);
      const page = await q.get();
      aliases = page.docs.flatMap(doc => aliasesFromConversation(doc.data()));
      next.chats += page.size;
      next.cursor = page.docs.at(-1)?.id ?? null;
      if (page.size < 300) { next.phase = 'done'; next.status = 'complete'; next.completedAtMs = now(); next.cursor = null; }
    }
    const unique = new Map(aliases.map(a => [gatewayAliasDocId(session, a.kind, a.digits, deps.env), a]));
    const entries = [...unique];
    // 300 Firestore chats can yield 600 aliases. Never exceed 400 writes in a batch.
    for (let i = 0; i < entries.length; i += 400) {
      await db.runTransaction(async tx => {
        const current = (await tx.get(ref)).data();
        if (current?.inventoryLease?.owner !== lease || current.mode === 'live' || now() - atMs >= 39_000) {
          throw new GatewayActionError('inventory_retry');
        }
        for (const [id, a] of entries.slice(i, i + 400)) tx.set(db.collection('sanad_gateway_aliases').doc(id),
          { session, kind: a.kind, source: 'waha_chat', atMs: now() }, { merge: true });
      });
    }
    next.aliases += entries.length;
    await db.runTransaction(async tx => {
      const d = (await tx.get(ref)).data();
      if (d?.inventoryLease?.owner !== lease || now() - atMs >= 39_000) throw new GatewayActionError('inventory_retry');
      tx.update(ref, { inventory: next, inventoryLease: null, updatedBy: uid, updatedAtMs: now() });
    });
    return next;
  } catch (error) {
    await db.runTransaction(async tx => {
      if ((await tx.get(ref)).data()?.inventoryLease?.owner === lease) tx.update(ref, { inventoryLease: null });
    });
    throw error;
  }
}
export async function setGatewayMode(db: Firestore, session: string, mode: GatewayMode, uid: string,
  runtimeFresh: () => Promise<SanadRuntime>, nowMs = Date.now()) {
  const runtime = mode === 'live' ? await runtimeFresh() : null;
  await db.runTransaction(async tx => {
    const ref = db.collection(SANAD_GATEWAY_SESSIONS_COLLECTION).doc(session);
    const d = (await tx.get(ref)).data();
    const reason = mode === 'live' ? liveModeReason(d?.inventory, runtime!) : null;
    if (reason) throw new GatewayActionError(reason);
    tx.set(ref, { mode, updatedBy: uid, updatedAtMs: nowMs,
      ...(mode === 'live' && d?.mode !== 'live' ? { goLiveAtMs: nowMs } : {}) }, { merge: true });
  });
  resetSanadGatewayGateCache();
}
