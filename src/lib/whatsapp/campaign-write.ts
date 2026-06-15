// Persists ad-campaign attribution onto a conversation + its linked client.
// Runs in the webhook's after() (post-response) so it never delays the 200.
// Idempotent and fully guarded — attribution must never break the webhook.

import { FieldPath } from 'firebase-admin/firestore';
import { getDb, normalizePhone } from './db';
import { findClientByPhone } from './conversations';
import { resolveAdToCampaign } from '../campaign-attribution';

/* eslint-disable @typescript-eslint/no-explicit-any */
export async function attributeCampaign(
  conversationId: string,
  phone: string,
  referral: any,
): Promise<void> {
  try {
    const adId = referral?.source_id || referral?.sourceId;
    if (!adId) return;

    const db = getDb();
    const convRef = db.collection('whatsapp_conversations').doc(conversationId);
    const snap = await convRef.get();
    // Already attributed to this exact ad → nothing to do.
    if (snap.exists && snap.data()?.campaign?.adId === adId) return;

    const info = await resolveAdToCampaign(adId);
    if (!info) return; // unresolved (e.g. expired token + unknown ad) — skip silently

    const campaign = {
      adId: info.adId,
      adName: info.adName ?? null,
      adsetId: info.adsetId ?? null,
      adsetName: info.adsetName ?? null,
      campaignId: info.campaignId,
      campaignName: info.campaignName,
    };

    await convRef.set({ campaign }, { merge: true });

    // Mirror onto the client so "this client came from campaign X" persists
    // across conversations and is available at purchase time.
    const clientId = snap.data()?.clientId || (await findClientByPhone(normalizePhone(phone)));
    if (clientId) {
      await db.collection('clients').doc(clientId).set({ campaign }, { merge: true });
    }
  } catch (e) {
    console.warn('[campaign-write] attribution failed (non-fatal):', e instanceof Error ? e.message : e);
  }
}

/**
 * Pushes the conversation's resolved campaign onto the client record + that
 * client's tasks, and syncs both to Airtable. Called at purchase/completion
 * (and client creation) so "this client bought via campaign X" is saved in
 * the client/task details — closing the gap where a brand-new lead has no
 * client doc at first ad-click. Fully guarded; never throws.
 */
export async function propagateCampaignFromConversation(conversationId: string): Promise<void> {
  try {
    const db = getDb();
    const convSnap = await db.collection('whatsapp_conversations').doc(conversationId).get();
    const conv = convSnap.data();
    if (!conv) return;
    const campaign = conv.campaign;
    if (!campaign?.campaignId) return;

    const phone = conv.clientPhone || conversationId;
    const clientId = conv.clientId || (await findClientByPhone(normalizePhone(phone)));
    const { syncToAirtable } = await import('../airtable/sync');

    // True when the stored campaign differs from the resolved one in ANY of the
    // hierarchy fields — so a campaign-only record gets UPGRADED to the full
    // hierarchy (ad set + ad), not just left when campaignId already matches.
    const campDiffers = (cur: { campaignId?: string; adsetId?: string; adName?: string } | undefined) =>
      cur?.campaignId !== campaign.campaignId || cur?.adsetId !== campaign.adsetId || cur?.adName !== campaign.adName;

    if (clientId) {
      const cRef = db.collection('clients').doc(clientId);
      const cSnap = await cRef.get();
      if (cSnap.exists) {
        if (campDiffers(cSnap.data()?.campaign)) await cRef.set({ campaign }, { merge: true });
        // Always sync with the full campaign so Airtable Campaign/Ad Set/Ad fill.
        syncToAirtable('clients', clientId, { ...cSnap.data(), campaign } as Record<string, unknown>).catch(() => {});
      }
    }

    // Stamp the client's tasks + sync. Tasks store clientPhone in several
    // formats (20…, +20…, local 0…) so try each variant.
    const normalized = normalizePhone(phone);
    const digits = normalized.replace(/\D/g, '');
    const variants = [...new Set([normalized, digits, '+' + digits, '0' + digits.slice(-10)])];
    const seenTask = new Set<string>();
    for (const v of variants) {
      const tasksSnap = await db.collection('tasks').where('clientPhone', '==', v).limit(25).get();
      for (const t of tasksSnap.docs) {
        if (seenTask.has(t.id)) continue;
        seenTask.add(t.id);
        if (campDiffers(t.data().campaign)) await t.ref.set({ campaign }, { merge: true });
        // Always sync with the FULL campaign so Airtable Ad Set/Ad get populated
        // (the old code re-synced stale task data when campaignId already matched).
        syncToAirtable('tasks', t.id, { ...t.data(), campaign } as Record<string, unknown>).catch(() => {});
      }
    }
  } catch (e) {
    console.warn('[campaign-write] propagate failed (non-fatal):', e instanceof Error ? e.message : e);
  }
}

/**
 * One-off backfill: re-resolve the FULL ad hierarchy (ad set + ad name) for
 * CTWA conversations that were attributed before we captured it, and propagate
 * onto their client + tasks + Airtable. Idempotent — skips convs that already
 * have an adsetId, and ones whose ad can't be resolved (e.g. deleted ad).
 */
export async function backfillAdHierarchy(
  opts: { maxDocs?: number; startAfter?: string; repropagate?: boolean } = {},
): Promise<{ scanned: number; resolved: number; updated: number; lastId: string | null; done: boolean }> {
  const db = getDb();
  const maxDocs = opts.maxDocs ?? 250;
  // Stable cursor pagination by document id so repeated calls cover EVERY CTWA
  // conversation (pass startAfter=lastId until done=true).
  let q = db.collection('whatsapp_conversations')
    .where('entryPoint', '==', 'ctwa')
    .orderBy(FieldPath.documentId())
    .limit(maxDocs);
  if (opts.startAfter) q = q.startAfter(opts.startAfter);
  const snap = await q.get();

  let scanned = 0, resolved = 0, updated = 0;
  let lastId: string | null = null;
  for (const doc of snap.docs) {
    lastId = doc.id;
    try {
      scanned++;
      const campaign = doc.data().campaign as { adId?: string; adsetId?: string; campaignId?: string } | undefined;
      const adId = campaign?.adId || (doc.data().referral?.sourceId as string | undefined);
      if (!adId) continue;
      if (campaign?.adsetId) {
        // Already resolved. Re-propagate (no Graph call) only when asked, to push
        // the full hierarchy onto existing client/tasks/Airtable retroactively.
        if (opts.repropagate) { await propagateCampaignFromConversation(doc.id); updated++; }
        continue;
      }
      const info = await resolveAdToCampaign(adId);
      if (!info) continue;
      const gotFull = !!info.adsetId;
      const hadNoCampaign = !campaign?.campaignId;
      // Update only when there's genuinely new info: a freshly-available full
      // hierarchy, OR a conv that had no campaign at all (deleted-ad convs that
      // already have campaign-only are left untouched → fast).
      if (!gotFull && !hadNoCampaign) continue;
      resolved++;
      const full = {
        adId: info.adId,
        adName: info.adName ?? null,
        adsetId: info.adsetId ?? null,
        adsetName: info.adsetName ?? null,
        campaignId: info.campaignId,
        campaignName: info.campaignName,
      };
      await doc.ref.set({ campaign: full }, { merge: true });
      await propagateCampaignFromConversation(doc.id); // → client + tasks + Airtable
      updated++;
    } catch { /* per-doc failure is non-fatal */ }
  }
  return { scanned, resolved, updated, lastId, done: snap.size < maxDocs };
}

/**
 * Targeted backfill: upgrade TASKS that already carry a (campaign-only) campaign
 * to the full hierarchy (ad set + ad), re-resolving from their stored adId and
 * re-syncing to Airtable. Direct query of tasks-with-campaign (≈ tens of rows),
 * so it's fast and doesn't touch the thousands of conversations.
 */
export async function backfillTaskAdHierarchy(): Promise<{ scanned: number; updated: number; synced: number; skippedDeleted: number }> {
  const db = getDb();
  const { syncToAirtable } = await import('../airtable/sync');
  const snap = await db.collection('tasks').where('campaign.campaignId', '!=', null).limit(2000).get();
  let scanned = 0, updated = 0, synced = 0, skippedDeleted = 0;
  for (const t of snap.docs) {
    try {
      scanned++;
      const c = t.data().campaign as { adId?: string; adsetId?: string; campaignId?: string } | undefined;
      if (!c?.campaignId) continue;
      let campaign: Record<string, unknown> = c as Record<string, unknown>;
      // Upgrade campaign-only tasks to the full hierarchy when their ad resolves.
      if (!c.adsetId && c.adId) {
        const info = await resolveAdToCampaign(c.adId);
        if (info?.adsetId) {
          campaign = {
            adId: info.adId, adName: info.adName ?? null,
            adsetId: info.adsetId, adsetName: info.adsetName ?? null,
            campaignId: info.campaignId, campaignName: info.campaignName,
          };
          await t.ref.set({ campaign }, { merge: true });
          updated++;
        } else { skippedDeleted++; }
      }
      // ALWAYS re-sync (awaited): a serverless backfill freezes after returning,
      // so fire-and-forget syncs get cut off. Awaiting sequentially also avoids
      // bursting Airtable's rate limit, and re-syncs rows a prior run missed.
      await syncToAirtable('tasks', t.id, { ...t.data(), campaign } as Record<string, unknown>).catch(() => {});
      synced++;
    } catch { /* per-doc non-fatal */ }
  }
  return { scanned, updated, synced, skippedDeleted };
}
