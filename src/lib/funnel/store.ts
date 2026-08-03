/**
 * Firestore persistence for funnel flows.
 *
 *   funnel_flows/{flowId}                  — the live flow
 *   funnel_flows/{flowId}/versions/{n}     — every previously-published version
 *
 * Versions are kept because the flow IS the sales script: an edit that quietly
 * drops a branch costs real conversations, and "put it back the way it was" has
 * to be one click rather than an archaeology exercise. The AI editor makes that
 * more likely, not less.
 *
 * Every write re-validates through parseFlow(), so an invalid flow cannot reach
 * Firestore even if a caller skips the API layer.
 */

import { getAdminDb } from '@/lib/firebase-admin';
import { parseFlow, type FunnelFlow, type FlowValidationIssue } from './schema';
import { DEFAULT_FLOW, DEFAULT_FLOW_ID } from './default-flow';

const COLLECTION = 'funnel_flows';
const VERSIONS = 'versions';
/** Cap on retained versions per flow — enough to undo, not enough to bloat. */
const MAX_VERSIONS = 30;

/**
 * In-process cache. The webhook reads the active flow on EVERY inbound message;
 * without this that is one Firestore read per message, which is precisely the
 * pattern that blew the daily quota before. The TTL bounds how long a published
 * edit takes to reach live conversations.
 */
let cache: { flow: FunnelFlow | null; at: number } | null = null;
const CACHE_TTL_MS = 60_000;

export function invalidateFlowCache(): void {
  cache = null;
}

function stripUndefined<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T;
}

/** Read a flow by id. Returns null when absent or unparseable. */
export async function getFlow(flowId = DEFAULT_FLOW_ID): Promise<FunnelFlow | null> {
  try {
    const snap = await getAdminDb().collection(COLLECTION).doc(flowId).get();
    if (!snap.exists) return null;
    const parsed = parseFlow({ ...snap.data(), id: snap.id });
    if (!parsed.ok) {
      // A stored flow that no longer validates (schema tightened, bad manual
      // edit) must not crash the webhook — better no funnel than a broken one.
      console.error('[funnel/store] stored flow is invalid', flowId, parsed.issues);
      return null;
    }
    return parsed.flow;
  } catch (err) {
    console.error('[funnel/store] getFlow failed', err);
    return null;
  }
}

/**
 * The stored flow, cached, REGARDLESS of its enabled state.
 *
 * The enabled check lives in the gate rather than here because "disabled" is
 * not absolute: staff test numbers run the flow while it is off, which is the
 * only way to walk the whole funnel before exposing it to customers. Caching
 * the raw document keeps that decision in one place instead of splitting it
 * across a cache that has already thrown the answer away.
 *
 * Returns null — never the built-in default — when nothing is stored: shipping
 * code must not start messaging clients with a script nobody reviewed. The
 * default only reaches Firestore through an explicit seed from the settings page.
 */
export async function getCachedFlow(): Promise<FunnelFlow | null> {
  if (cache && Date.now() - cache.at < CACHE_TTL_MS) return cache.flow;
  const flow = await getFlow(DEFAULT_FLOW_ID);
  // Only cache a SUCCESSFUL read. getFlow() returns null both for "no flow" and
  // for a caught Firestore error, so caching null meant one transient read blip
  // disabled the funnel for a full minute after Firestore had already recovered.
  // A null is cheap to retry; a wrongly-cached one is a minute of downtime.
  if (flow) cache = { flow, at: Date.now() };
  return flow;
}

/** The flow the webhook should run for a NORMAL customer, or null when off. */
export async function getActiveFlow(): Promise<FunnelFlow | null> {
  const flow = await getCachedFlow();
  return flow?.enabled ? flow : null;
}

export async function listFlows(): Promise<FunnelFlow[]> {
  try {
    const snap = await getAdminDb().collection(COLLECTION).limit(50).get();
    return snap.docs
      .map((d) => parseFlow({ ...d.data(), id: d.id }))
      .filter((r): r is { ok: true; flow: FunnelFlow } => r.ok)
      .map((r) => r.flow);
  } catch (err) {
    console.error('[funnel/store] listFlows failed', err);
    return [];
  }
}

export interface SaveResult {
  ok: boolean;
  version?: number;
  issues?: FlowValidationIssue[];
  /** Set when the caller's baseVersion was stale — another admin saved first. */
  conflict?: { currentVersion: number };
}

/**
 * Publish a flow.
 *
 * `baseVersion` is optimistic concurrency: two admins editing the settings page
 * at once would otherwise silently overwrite each other, and the loser would
 * have no idea their branch vanished. Pass the version the editor loaded; a
 * mismatch returns a conflict instead of writing.
 */
export async function saveFlow(
  input: unknown,
  meta: {
    uid: string;
    name: string;
    baseVersion?: number;
    note?: string;
    /**
     * Permit this write to change `enabled`. ONLY setFlowEnabled passes it.
     *
     * Without this, `enabled` was writable through any publish — which meant
     * the AI flow-editor could switch the funnel ON (it forces `id` and
     * `version` back to the originals but not this), and a flow published with
     * enabled:true bypassed the PATCH handler that stamps the rollout cutoff,
     * so the gate would skip every conversation as "pre-existing" while the UI
     * showed a healthy green switch. Whether an AI talks to customers is not a
     * field that rides along with a content edit.
     */
    allowEnabledChange?: boolean;
  },
): Promise<SaveResult> {
  const parsed = parseFlow(input);
  if (!parsed.ok) return { ok: false, issues: parsed.issues };

  const db = getAdminDb();
  const ref = db.collection(COLLECTION).doc(parsed.flow.id);

  try {
    const version = await db.runTransaction(async (tx) => {
      const snap = await tx.get(ref);
      const currentVersion = snap.exists ? Number(snap.data()?.version) || 0 : 0;
      const storedEnabled = snap.exists ? snap.data()?.enabled === true : false;

      if (meta.baseVersion !== undefined && snap.exists && meta.baseVersion !== currentVersion) {
        throw Object.assign(new Error('VERSION_CONFLICT'), { currentVersion });
      }

      const nextVersion = currentVersion + 1;

      // Snapshot the OUTGOING version before overwriting, so "undo" restores
      // what was actually live rather than what someone remembers.
      if (snap.exists) {
        tx.set(ref.collection(VERSIONS).doc(String(currentVersion)), {
          ...snap.data(),
          archivedAt: Date.now(),
        });
      }

      tx.set(ref, stripUndefined({
        ...parsed.flow,
        // The on/off state is owned by setFlowEnabled, not by content edits.
        enabled: meta.allowEnabledChange ? parsed.flow.enabled : storedEnabled,
        version: nextVersion,
        updatedBy: meta.uid,
        updatedByName: meta.name,
        updatedAt: Date.now(),
        note: meta.note || parsed.flow.note || '',
      }));

      return nextVersion;
    });

    invalidateFlowCache();
    void pruneVersions(parsed.flow.id).catch(() => {});
    return { ok: true, version };
  } catch (err) {
    const conflict = err as { message?: string; currentVersion?: number };
    if (conflict?.message === 'VERSION_CONFLICT') {
      return { ok: false, conflict: { currentVersion: conflict.currentVersion || 0 } };
    }
    console.error('[funnel/store] saveFlow failed', err);
    return { ok: false, issues: [{ message: 'فشل الحفظ — حاول تاني' }] };
  }
}

export interface FlowVersionSummary {
  version: number;
  updatedByName?: string;
  updatedAt?: number;
  note?: string;
  stepCount: number;
}

export async function listVersions(flowId = DEFAULT_FLOW_ID): Promise<FlowVersionSummary[]> {
  try {
    const snap = await getAdminDb()
      .collection(COLLECTION).doc(flowId)
      .collection(VERSIONS)
      .get();
    return snap.docs
      .map((d) => {
        const data = d.data();
        return {
          version: Number(data.version) || Number(d.id) || 0,
          updatedByName: data.updatedByName as string | undefined,
          updatedAt: data.updatedAt as number | undefined,
          note: data.note as string | undefined,
          stepCount: Array.isArray(data.steps) ? data.steps.length : 0,
        };
      })
      // Numeric sort: version doc ids are strings, so "10" would sort before
      // "9" if this were left to Firestore's lexicographic ordering.
      .sort((a, b) => b.version - a.version);
  } catch (err) {
    console.error('[funnel/store] listVersions failed', err);
    return [];
  }
}

/**
 * Restore an archived version as a NEW version.
 *
 * Republishing forward rather than rewinding the counter keeps the history
 * append-only, so a rollback is itself undoable.
 */
export async function rollbackFlow(
  flowId: string,
  targetVersion: number,
  meta: { uid: string; name: string },
): Promise<SaveResult> {
  try {
    const snap = await getAdminDb()
      .collection(COLLECTION).doc(flowId)
      .collection(VERSIONS).doc(String(targetVersion))
      .get();
    if (!snap.exists) return { ok: false, issues: [{ message: `النسخة ${targetVersion} مش موجودة` }] };

    const data = snap.data() || {};
    return saveFlow(
      { ...data, id: flowId, version: 0 },
      { uid: meta.uid, name: meta.name, note: `رجوع للنسخة ${targetVersion}` },
    );
  } catch (err) {
    console.error('[funnel/store] rollbackFlow failed', err);
    return { ok: false, issues: [{ message: 'فشل الرجوع للنسخة' }] };
  }
}

/** Write the built-in default, but never over an existing flow. */
export async function seedDefaultFlow(meta: { uid: string; name: string }): Promise<SaveResult> {
  const existing = await getAdminDb().collection(COLLECTION).doc(DEFAULT_FLOW_ID).get();
  if (existing.exists) {
    return { ok: false, issues: [{ message: 'الفلو موجود بالفعل — استخدم الرجوع للنسخ لو عايز تلغي تعديل' }] };
  }
  return saveFlow(DEFAULT_FLOW, { ...meta, note: 'الفلو الافتراضي' });
}

/** Toggle the funnel on/off without touching the steps. */
export async function setFlowEnabled(
  flowId: string,
  enabled: boolean,
  meta: { uid: string; name: string },
): Promise<SaveResult> {
  const flow = await getFlow(flowId);
  if (!flow) return { ok: false, issues: [{ message: 'الفلو مش موجود' }] };
  return saveFlow(
    { ...flow, enabled },
    {
      ...meta,
      baseVersion: flow.version,
      note: enabled ? 'تشغيل الفلو' : 'إيقاف الفلو',
      // The one and only caller allowed to move this switch.
      allowEnabledChange: true,
    },
  );
}

/** Drop the oldest archived versions past MAX_VERSIONS. Best-effort. */
async function pruneVersions(flowId: string): Promise<void> {
  const versions = await listVersions(flowId);
  if (versions.length <= MAX_VERSIONS) return;
  const db = getAdminDb();
  const batch = db.batch();
  for (const v of versions.slice(MAX_VERSIONS)) {
    batch.delete(db.collection(COLLECTION).doc(flowId).collection(VERSIONS).doc(String(v.version)));
  }
  await batch.commit();
}
