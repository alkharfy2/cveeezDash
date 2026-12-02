import { dailySimScope } from './sim-scope';
import { randomUUID } from 'node:crypto';
import { FieldPath, type Firestore, type QueryDocumentSnapshot } from 'firebase-admin/firestore';
import { businessYmd } from '@/lib/tz';
import { cairoAt, isWorkingDay } from '../alloc/config';
import { ALLOC_COL, type Allocation } from '../alloc/types';
import { prepareApplication, type ApplicationDeps } from '../cv/application';
import { ensureMasterTranslation } from '../cv/translate';
import { runFunnelTurn, type FunnelTurnDeps } from '../funnel/runner';
import type { Conversation } from '../funnel/store';
import { readSanadRuntimeFresh } from '../config';
import { readCustomerKills } from '../safety/kill';
import { safeErrorDetail, sanadLog } from '../redact';
import { readDailyConfigWithStatus } from './config';
import { DIGESTS, digestIdFor, digestItem } from './store';
import type { Digest, DigestItem } from './types';
import { loadMatchPolicy } from '../match/policy';
import { autopilotEffective, autopilotItemEligible } from './autopilot-policy';
import { runMasterReminders } from './master-reminders';

export interface DigestDeps extends ApplicationDeps {
  runtime?: FunnelTurnDeps['runtime'];
  /** Test seams keep all providers, rendering and storage local. */
  prepare?: typeof prepareApplication;
  ensureTranslation?: typeof ensureMasterTranslation;
}
export interface DigestRunResult {
  status: string; built: number; queued: number; skipped: number; prepared: number; failed: number;
  diagnostic?: string;
  masterReminders?: Awaited<ReturnType<typeof runMasterReminders>>;
}
/** Summary and digest share this fenced build-lease store and its single legal lease delete. */
export async function releaseDailyBuild(db: Firestore, id: string, token: string) {
  const buildRef = db.collection('sanad_digest_builds').doc(id);
  await db.runTransaction(async tx => {
    if ((await tx.get(buildRef)).data()?.token === token) tx.delete(buildRef);
  });
}
/** No transport call: the existing funnel commits proactive work for the dry dispatcher. */
export async function runDigests(deps: DigestDeps, opts: { nowMs: number; budgetMs?: number; holidays?: ReadonlySet<string>;
  loadHolidays?: () => Promise<ReadonlySet<string>>; onlyConvId?: string }): Promise<DigestRunResult> {
  const started = Date.now(), { db } = deps, now = () => opts.nowMs + Date.now() - started;
  const withinBudget = () => Date.now() - started < Math.min(opts.budgetMs ?? 45_000, 45_000);
  const counts = { built: 0, queued: 0, skipped: 0, prepared: 0, failed: 0 };
  // Exactly one config read while daily is off; do not instantiate providers or storage here.
  const simOnly = await dailySimScope(db, opts.onlyConvId);
  const { config, valid } = await readDailyConfigWithStatus(db);
  if (!config.enabled && !simOnly) return { status: 'daily_disabled', ...counts,
    ...(!valid ? { diagnostic: 'invalid_daily_config' } : {}) };
  const runtime = deps.runtime ?? await readSanadRuntimeFresh(deps.env, db);
  if (!runtime.enabled) return { status: 'disabled', ...counts };
  const ymd = businessYmd(opts.nowMs);
  if (!simOnly && !isWorkingDay(ymd, new Set())) return { status: 'not_a_working_day', ...counts };
  // Holidays before the time gate: a holiday reports not_a_working_day all day, as before.
  const holidays = opts.holidays ?? await opts.loadHolidays?.();
  if (!simOnly && !isWorkingDay(ymd, holidays)) return { status: 'not_a_working_day', ...counts };
  if (!simOnly && opts.nowMs < cairoAt(ymd, config.digestAtLocal)) return { status: 'too_early', ...counts };
  // Waiting masters have no allocations: remind them before the allocation-completion gate.
  const masterReminders = await runMasterReminders({ db, blobStore: deps.blobStore, env: deps.env, runtime }, {
    nowMs: opts.nowMs, config, holidays, onlyConvId: opts.onlyConvId,
    budgetMs: Math.min(5000, Math.max(0, (opts.budgetMs ?? 45_000) - (Date.now() - started))),
  });
  if (!simOnly && (await db.doc(`sanad_alloc_runs/${ymd}`).get()).data()?.state !== 'complete') return { status: 'allocation_pending', ...counts, masterReminders };

  // Stable pagination lets later ticks advance beyond customers whose digest is already immutable.
  // Only today's allocations are read; bound reads as well as expensive preparations.
  let cursor: QueryDocumentSnapshot | undefined;
  let scanned = 0, partial = false;
  let matchPolicy: ReturnType<typeof loadMatchPolicy> | undefined;
  let preparationMs = 0;
  while (withinBudget() && scanned < 2000 && counts.prepared < 200) {
    let query = db.collection(ALLOC_COL.allocations).where('digestYmd', '==', ymd).orderBy(FieldPath.documentId()).limit(200);
    if (opts.onlyConvId) query = query.where('convId', '==', opts.onlyConvId);
    if (cursor) query = query.startAfter(cursor);
    const page = await query.get();
    if (page.empty) break;
    scanned += page.size; cursor = page.docs.at(-1);
    const convIds = [...new Set(page.docs.map(d => d.data() as Allocation)
      .filter(a => a.state === 'reserved' && (a.scope === 'live' || config.testScope)).map(a => a.convId))];
    // K1: no digest (and no preparation spend) for a killed customer; lifting the kill lets a later tick build it.
    const killed = await readCustomerKills(db, convIds);
    for (const convId of convIds) {
      if (!withinBudget() || counts.prepared >= 200) { partial = true; break; }
      if (killed.has(convId)) { counts.skipped++; continue; }
      const ref = db.collection(DIGESTS).doc(digestIdFor(convId, ymd)), buildRef = db.collection('sanad_digest_builds').doc(ref.id);
      let digest = (await ref.get()).data() as Digest | undefined;
      if (digest?.turnCommittedAtMs !== undefined || digest?.status === 'skipped') continue;
      if (!digest) {
        const token = randomUUID();
        const claim = await db.runTransaction(async tx => {
          const [old, lease] = await tx.getAll(ref, buildRef);
          if (old.exists || (lease.data()?.untilMs ?? 0) > now()) return false;
          const conv = (await tx.get(db.doc(`sanad_conversations/${convId}`))).data();
          if (!conv) return false;
          tx.set(buildRef, { convId, subjectId: conv.subjectId, token, untilMs: now() + 5 * 60_000 }); return true;
        });
        if (!claim) continue;
        try {
          const conv = (await db.doc(`sanad_conversations/${convId}`).get()).data() as Conversation | undefined;
          if (!conv || (simOnly && conv.transport !== 'sim')) continue;
          const rows = await db.collection(ALLOC_COL.allocations).where('convId', '==', convId).where('digestYmd', '==', ymd).limit(100).get();
          const allocations = rows.docs.map(d => d.data() as Allocation).filter(a => a.state === 'reserved' && (a.scope === 'live' || config.testScope))
            .sort((a, b) => a.allocId.localeCompare(b.allocId)).slice(0, config.maxItems);
          // Never publish a partial per-customer mapping because this run exhausted its item/time budget.
          if (counts.prepared + allocations.length > 200) { partial = true; break; }
          const items: DigestItem[] = [];
          const minScore = config.autopilotEnabled ? (await (matchPolicy ??= loadMatchPolicy(db))).autopilotMinScore : 80;
          const subscription = config.autopilotEnabled ? (await db.doc(`sanad_subscriptions/${convId}`).get()).data() : null;
          const activeSubscription = subscription?.status === 'active' && subscription.endsAtMs != null && subscription.endsAtMs > now() && subscription.expiredAtMs == null;
          let translationTried = false, awaitingTranslation = false;
          for (const a of allocations) {
            if (!withinBudget()) { partial = true; break; }
            counts.prepared++;
            const preparationStarted = Date.now();
            let record: Awaited<ReturnType<typeof prepareApplication>>;
            try {
              const prepare = () => (deps.prepare ?? prepareApplication)(deps, { allocId: a.allocId, nowMs: now() });
              record = await prepare();
              // #75: an Arabic master + English post (or the reverse) gets its translation here, reviewed by Sanad,
              // once per customer per run; this item is then prepared again with it.
              if (record.status === 'needs_translation' && record.translationLang && !translationTried && withinBudget()) {
                translationTried = true;
                const t = await (deps.ensureTranslation ?? ensureMasterTranslation)({ db, env: deps.env,
                  providers: deps.modelProviders ?? deps.providers, clock: now }, { convId, lang: record.translationLang });
                sanadLog.info('daily:digest', 'master translation', { lang: record.translationLang, outcome: t.outcome });
                if (t.approved && withinBudget()) record = await prepare();
              }
            } finally { preparationMs += Date.now() - preparationStarted; }
            if (record.status === 'needs_translation') awaitingTranslation = true;
            if (!['ready', 'needs_review'].includes(record.status) || record.applicationId !== a.applicationId) continue;
            const [post, vacancy] = await db.getAll(db.doc(`sanad_postings/${a.sourcePostingId}`), db.doc(`sanad_vacancies/${a.vacancyId}`));
            if (post.exists) items.push({ ...digestItem(a, post.data()!, items.length + 1, vacancy.data()?.confidential === true, record.contentHash ?? ''),
              ...(a.scope === 'test' ? { test: true } : {}),
              auto: activeSubscription && !conv.purge && autopilotEffective(conv.state, { ...config, enabled: config.enabled || simOnly })
                && autopilotItemEligible(a, record, vacancy.data()?.confidential === true || post.data()?.confidential === true, minScore) });
          }
          if (!withinBudget()) partial = true;
          if (partial) break;
          digest = { convId, ymd, createdAtMs: now(), subjectId: conv.subjectId, items, status: 'built',
            ...(awaitingTranslation ? { awaitingTranslation: true as const } : {}) };
          const created = await db.runTransaction(async tx => {
            const [old, lease, current] = await tx.getAll(ref, buildRef, db.doc(`sanad_conversations/${convId}`));
            if (old.exists || lease.data()?.token !== token || lease.data()!.untilMs <= now()) return false;
            // Keep the old subject fence even when erasure raced preparation: the funnel will skip it.
            if (!current.exists) return false;
            const latest = items.length ? await tx.getAll(...items.map(i => db.doc(`sanad_allocations/${i.allocId}`))) : [];
            digest!.items = items.filter((item, index) => {
              const a = latest[index].data() as Allocation | undefined;
              return a?.state === 'reserved' && a.applicationId === item.applicationId && a.digestYmd === ymd
                && a.convId === convId && (a.scope === 'live' || config.testScope);
            }).map((item, index) => ({ ...item, n: index + 1 }));
            tx.create(ref, digest!); return true;
          });
          if (created) counts.built++;
        } catch (error) { counts.failed++; sanadLog.error('daily:digest', 'preparation failed', { convId, ...safeErrorDetail(error) }); }
        finally {
          await releaseDailyBuild(db, ref.id, token);
        }
      }
      if (!digest || !withinBudget()) continue;
      const conv = (await db.doc(`sanad_conversations/${convId}`).get()).data() as Conversation | undefined;
      if (!conv || (simOnly && conv.transport !== 'sim')) continue;
      const result = await runFunnelTurn({ db, blobStore: deps.blobStore, env: deps.env, nowMs: now(), runtime }, {
        transport: conv.transport, existingConvId: convId, chatKey: '', numberKey: '',
        input: { kind: 'digest', digestId: ref.id, atMs: now() },
        ...(conv.gateway ? { gateway: { gatewayConversationId: conv.gateway.conversationId, session: conv.gateway.session,
          workId: null, messageDocId: null, storedFileId: null } } : {}),
      });
      if (result.status === 'ok') {
        if ((await ref.get()).data()?.status === 'skipped') counts.skipped++; else counts.queued++;
      }
    }
    if (partial || page.size < 200) break;
  }
  const budgetExhausted = !withinBudget();
  sanadLog.info('daily:digest', 'preparation run', { preparationMs, prepared: counts.prepared, budgetExhausted });
  return { status: partial || budgetExhausted || counts.prepared >= 200 || scanned >= 2000 ? 'partial' : 'complete', ...counts, masterReminders };
}
