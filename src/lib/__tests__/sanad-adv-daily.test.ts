import './sanad-test-guard';
import assert from 'node:assert/strict';
import { FieldValue, type Firestore } from 'firebase-admin/firestore';
import { z } from 'zod';
import { validationMaster, validationBrief } from './sanad-cv-validation-helpers';
import { tinyPdf } from './sanad-funnel-fixtures';
import { JOB_POST_FIXTURES } from '../sanad/cv/fixtures-posts';
import { prepareApplication, type ApplicationDeps } from '../sanad/cv/application';
import { finishMaster, makeClause, validateMaster } from '../sanad/cv/master';
import { clauseNeedsTranslation } from '../sanad/cv/clause-language';
import { approvedMasterTranslations, checkTranslatedClause, ensureMasterTranslation, TRANSLATION_PROMPT_VERSION } from '../sanad/cv/translate';
import type { MasterDoc } from '../sanad/cv/store';
import { memoryBlobStore } from '../sanad/storage/blob-store';
import { initialFunnelState } from '../sanad/funnel/engine';
import { storedConversation } from '../sanad/funnel/store';
import { cairoAt, DEFAULT_ALLOC_CONFIG } from '../sanad/alloc/config';
import { loadAllocationSnapshot } from '../sanad/alloc/snapshot';
import { DEFAULT_MATCH_POLICY } from '../sanad/match/policy';
import { buildFreePreview } from '../sanad/funnel/preview';
import { cardTextAr, handoffNoteAr, toMatchProfile } from '../sanad/funnel/profile';
import { DEFAULT_DAILY_CONFIG } from '../sanad/daily/config';
import { runDigests } from '../sanad/daily/digest';
import { runMasterReminders } from '../sanad/daily/master-reminders';
import { alertDailyStalled } from '../sanad/daily/stalled-alerts';
import { applyKitDelivery, recordSummaryDelivery } from '../sanad/daily/summary-delivery';
import { appliedKey } from '../sanad/alloc/keys';
import { deliverKit, releaseAllocation } from '../sanad/alloc/ledger';
import { withLlmBudget } from '../sanad/llm/budgeted';
import { reserveBudget } from '../sanad/budget/ledger';
import { callStructured, type SanadLlmProvider, type SanadStructuredRequest } from '../sanad/llm/types';

/** Adversarial contracts (all assertions describe the desired behavior):
 * - DECISIONS #37/#38 and translate.ts prompt: preserve every customer claim.
 * - review/config.ts: humanReview makes first-three/sampled applications wait for a person.
 * - application.ts: revalidate before send; tolerate absent legacy fields consistently with readTailored.
 * - digest.ts: bounded pagination lets later ticks advance beyond immutable customers.
 * - master-reminders.ts: a failed turn keeps the day open for retry.
 * - stalled-alerts.ts: surface daily stalls to the owner, even after a definite transport failure.
 * - summary-delivery.ts: durable document acks recover delivery bookkeeping after a crash.
 * - budget/ledger.ts: free previews cannot starve paid work; emu-llm-budget expects race denials to be cap denials.
 * Other scoped promises checked in the code/existing tests: allocation and send caps; an unoffered
 * ack-timeout refunds its original day exactly once; ambiguous sends stay held for review; reads
 * precede Firestore writes; master/subject/posting fences guard cache reuse and publication; input
 * validation is detached; translations require complete clause IDs/current hashes; Cairo working
 * days/holidays gate sends; paid renewals stack and guarantees count successful deliveries once.
 * Synthetic fixtures only. No real SDK client, credentials, providers or transport.
 */
type Data = Record<string, unknown>;
type Ref = { path: string; id: string; get(): Promise<Snap>; set(data: object, opts?: { merge?: boolean }): Promise<void>;
  update(data: object): Promise<void>; collection(name: string): Query };
type Snap = { id: string; ref: Ref; exists: boolean; data(): Data | undefined };
const clone = <T>(value: T): T => structuredClone(value);
const getField = (data: Data, path: string): unknown => path.split('.').reduce<unknown>((value, key) =>
  value && typeof value === 'object' ? (value as Data)[key] : undefined, data);
function putField(data: Data, path: string, value: unknown): void {
  const keys = path.split('.'); let target = data;
  for (const key of keys.slice(0, -1)) target = (target[key] ??= {}) as Data;
  const key = keys.at(-1)!;
  if (value instanceof FieldValue && value.isEqual(FieldValue.delete())) delete target[key];
  else if (value instanceof FieldValue && value.isEqual(FieldValue.increment(1))) target[key] = Number(target[key] ?? 0) + 1;
  else target[key] = clone(value);
}
const fieldName = (field: unknown): string => typeof field === 'string' ? field : '__name__';
class Query {
  constructor(readonly store: MemoryStore, readonly path: string,
    readonly filters: [string, string, unknown][] = [], readonly ordering: string[] = [], readonly take = Infinity,
    readonly after?: string, readonly projection?: string[]) {}
  doc(id: string): Ref { return this.store.doc(`${this.path}/${id}`); }
  where(field: unknown, op: string, value: unknown): Query {
    return new Query(this.store, this.path, [...this.filters, [fieldName(field), op, value]], this.ordering, this.take, this.after, this.projection);
  }
  orderBy(field: unknown): Query { return new Query(this.store, this.path, this.filters, [...this.ordering, fieldName(field)], this.take, this.after, this.projection); }
  limit(n: number): Query { return new Query(this.store, this.path, this.filters, this.ordering, n, this.after, this.projection); }
  startAfter(row: Snap | string): Query {
    return new Query(this.store, this.path, this.filters, this.ordering, this.take, typeof row === 'string' ? row : row.id, this.projection);
  }
  select(...fields: string[]): Query { return new Query(this.store, this.path, this.filters, this.ordering, this.take, this.after, fields); }
  async get() {
    this.store.queryReads.push(this.path);
    let rows = [...this.store.docs.keys()].filter(path => path.startsWith(`${this.path}/`) && path.split('/').length === this.path.split('/').length + 1)
      .map(path => this.store.snapshot(this.store.doc(path)));
    rows = rows.filter(row => this.filters.every(([field, op, expected]) => {
      const value = field === '__name__' ? row.id : getField(row.data()!, field);
      if (value === undefined) return false; // Firestore inequalities exclude missing fields.
      if (op === '==') return value === expected;
      if (op === '!=') return value !== expected;
      if (op === '<=') return (value as number) <= (expected as number);
      if (op === '>=') return (value as number) >= (expected as number);
      if (op === '<') return (value as number) < (expected as number);
      throw new Error(`Unsupported fake operator ${op}`);
    }));
    rows.sort((a, b) => {
      for (const field of this.ordering) {
        const x = field === '__name__' ? a.id : getField(a.data()!, field) as number;
        const y = field === '__name__' ? b.id : getField(b.data()!, field) as number;
        if (x !== y) return x! < y! ? -1 : 1;
      }
      return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
    });
    if (this.after) rows = rows.filter(row => row.id > this.after!);
    rows = rows.slice(0, this.take).map(row => {
      if (!this.projection) return row;
      const projected: Data = {};
      for (const field of this.projection) { const value = getField(row.data()!, field); if (value !== undefined) putField(projected, field, value); }
      return { ...row, data: () => clone(projected) };
    });
    return { docs: rows, size: rows.length, empty: rows.length === 0 };
  }
}
/** Detached snapshots, atomic buffered writes, and Firestore's all-reads-before-writes rule. */
class MemoryStore {
  readonly docs = new Map<string, Data>();
  readonly reads: string[] = [];
  readonly queryReads: string[] = [];
  readonly writePaths = new Set<string>();
  failRead?: (path: string) => boolean;
  readonly db = this as unknown as Firestore;
  seed(path: string, data: object): void { this.docs.set(path, clone(data) as Data); }
  snapshot(ref: Ref): Snap { const value = clone(this.docs.get(ref.path)); return { ref, id: ref.id, exists: value !== undefined, data: () => clone(value) }; }
  doc(path: string): Ref {
    const ref: Ref = { path, id: path.split('/').at(-1)!, get: async () => {
      this.reads.push(path); if (this.failRead?.(path)) throw new Error('synthetic read unavailable'); return this.snapshot(ref);
    }, set: async (data, opts) => { this.write(ref, data, !!opts?.merge); },
    update: async data => { this.write(ref, data, true); }, collection: name => this.collection(`${path}/${name}`) };
    return ref;
  }
  collection(path: string): Query { return new Query(this, path); }
  getAll(...refs: (Ref | { fieldMask: string[] })[]): Promise<Snap[]> {
    return Promise.all(refs.filter((ref): ref is Ref => 'path' in ref).map(ref => this.doc(ref.path).get()));
  }
  write(ref: Ref, input: object, merge: boolean): void {
    const data = merge ? clone(this.docs.get(ref.path) ?? {}) : {};
    for (const [key, value] of Object.entries(input)) putField(data, key, value);
    this.docs.set(ref.path, data); this.writePaths.add(ref.path);
  }
  async runTransaction<T>(work: (tx: {
    get(target: Ref): Promise<Snap>; get(target: Query): ReturnType<Query['get']>;
    getAll(...refs: Ref[]): Promise<Snap[]>; set(ref: Ref, value: object, opts?: { merge?: boolean }): void;
    update(ref: Ref, value: object): void; create(ref: Ref, value: object): void; delete(ref: Ref): void;
  }) => Promise<T>): Promise<T> {
    const writes: (() => void)[] = [];
    const read = (target: Ref | Query) => {
      assert.equal(writes.length, 0, 'Firestore read after write');
      return target instanceof Query ? target.get() : this.doc(target.path).get();
    };
    const tx = {
      get: read as { (ref: Ref): Promise<Snap>; (query: Query): ReturnType<Query['get']> },
      getAll: (...refs: Ref[]) => Promise.all(refs.map(ref => read(ref) as Promise<Snap>)),
      set: (ref: Ref, value: object, opts?: { merge?: boolean }) => { writes.push(() => this.write(ref, value, !!opts?.merge)); },
      update: (ref: Ref, value: object) => { writes.push(() => { assert(this.docs.has(ref.path)); this.write(ref, value, true); }); },
      create: (ref: Ref, value: object) => { writes.push(() => { assert(!this.docs.has(ref.path)); this.write(ref, value, false); }); },
      delete: (ref: Ref) => { writes.push(() => { this.docs.delete(ref.path); this.writePaths.add(ref.path); }); },
    };
    const result = await work(tx); writes.forEach(write => write()); return result;
  }
}

const ymd = '2026-12-03', nowMs = cairoAt(ymd, '11:45');
const runtime = { enabled: true, killed: false, dryRun: false };
function appFixture() {
  const store = new MemoryStore(), master = validationMaster(), brief = { ...validationBrief(3), requestedFields: [] };
  const state = initialFunnelState({ nowMs }); state.stage = 'active';
  state.onboarding = { step: 'notice', retries: 0, answers: { noticePeriod: 'two_weeks' } };
  const convId = 'synthetic_app', subjectId = 'synthetic_subject';
  store.seed(`sanad_conversations/${convId}`, { convId, subjectId, transport: 'gateway', state });
  store.seed(`sanad_cv_masters/${convId}`, { convId, subjectId, current: master, status: 'approved', answers: {},
    approval: { version: master.version, hash: master.hash, atMs: nowMs, inboundId: 'synthetic_approval' } });
  store.seed('sanad_postings/synthetic_post', { ...JOB_POST_FIXTURES[3], applyUrl: 'https://example.test/apply' });
  store.seed('sanad_allocations/synthetic_alloc', { allocId: 'synthetic_alloc', applicationId: 'synthetic_alloc_v1', convId,
    sourcePostingId: 'synthetic_post', vacancyId: 'synthetic_vacancy', scope: 'live', channel: 'email', version: 1, state: 'reserved' });
  let renders = 0;
  const deps: ApplicationDeps = { db: store.db, blobStore: memoryBlobStore(), providers: [], clock: () => nowMs,
    buildBrief: async () => brief,
    render: async () => { renders++; return { pdf: Buffer.from(tinyPdf()), pages: 1, squeezed: false, overPageLimit: false }; },
    gate: async () => ({ ok: true, pages: 1, problems: [], missing: [], extra: [], minFontPt: 10, warnings: [], disagreement: false,
      engines: { pdfjs: { ok: true, pages: 1, problems: [], missing: [], extra: [], minFontPt: 10, warnings: [] },
        poppler: { ok: true, pages: 1, problems: [], missing: [], extra: [], engine: 'poppler', version: 'synthetic' } } }),
  };
  return { store, deps, convId, renderCount: () => renders, prepare: () => prepareApplication(deps, { allocId: 'synthetic_alloc', nowMs }) };
}

const cases: { name: string; run: () => Promise<void> }[] = [];
const test = (name: string, run: () => Promise<void>) => cases.push({ name, run });

test('S4: civil preview and daily allocation agree on discipline, workplace and experience', async () => {
  const store = new MemoryStore(), convId = 'synthetic_engineer';
  const state = initialFunnelState({ nowMs });
  state.stage = 'active';
  state.owner = 'sanad';
  state.profileConfirmedAtMs = nowMs;
  state.profile = {
    track: 'engineering', roleIds: ['eng_site', 'eng_civil', 'eng_technical_office'], years: 6.5,
    cityText: 'الجيزة', governorate: 'giza', metro: 'greater_cairo', gender: 'male', militaryStatus: null,
    nationality: null, certificates: [], skills: [], currentEmployer: null, facts: [],
    summaryAr: 'مهندس موقع، عنده 7 سنين خبرة', // previously stored, rounded suffix
  };
  state.master = { status: 'approved', hash: 'synthetic-master', version: 1, editRounds: 0, failures: 0 };
  store.seed(`sanad_conversations/${convId}`, { state });
  store.seed(`sanad_subscriptions/${convId}`, { status: 'active', endsAtMs: nowMs + 86_400_000 });
  const profile = toMatchProfile(state, convId);
  assert.ok(profile);
  assert.equal(profile.years, 6.5);
  assert.match(cardTextAr(state.profile), /• الخبرة: 6 سنين ونص/);
  for (const text of [cardTextAr(state.profile), handoffNoteAr(state, 'subscribe')]) {
    assert.match(text, /عنده 6 سنين ونص خبرة/);
    assert.doesNotMatch(text, /7 سنين/);
  }
  const member = { disposition: 'kit', channel: 'site' };
  for (const [id, title, description] of [
    ['arch', 'Architectural Technical Office Engineer', ''],
    ['duct', 'Technical Office Engineer – Ductwork', ''],
    ['foreign', 'Façade Site Engineer - Libya', ''],
    ['abroad', 'Site Engineer', 'Cairo interviews. Work in Dubai.'],
    ['local', 'Technical Office Engineer', 'Experience in Saudi Arabia preferred.'],
  ]) {
    store.seed(`sanad_employers/${id}`, { provisional: false });
    store.seed(`sanad_vacancies/${id}`, {
      title, roleId: 'eng_technical_office', governorate: 'cairo', metro: 'greater_cairo', nonEgypt: false, placeConflict: false,
      lastSeenMs: nowMs, earliestMs: nowMs, eligible: true, eligibleKit: true, ambiguousIdentity: false,
      employerId: id, employerNameKeys: [`synthetic beams ${id}`], members: { [id]: member },
      requirements: { version: 'req-v1', source: 'code', gender: null, militaryRequired: false, nationalities: null,
        minYears: 5, maxYears: null, certificates: [], preferredCertificates: [], residency: null, other: [], conflicts: [] },
    });
    store.seed(`sanad_postings/${id}`, { ...member, vacancyId: id, title, description, applyUrl: 'https://example.test/apply' });
  }
  const preview = await buildFreePreview({ db: store.db, nowMs, pool: 'free' }, profile);
  assert.deepEqual(preview.items.map(i => i.vacancyId), ['local'], 'no cross-discipline or foreign top-ups');
  assert.ok(preview.items[0].reasonsAr.includes('خبرتك 6 سنين ونص والمطلوب 5+ سنين'));
  const daily = await loadAllocationSnapshot(store.db, { nowMs, config: DEFAULT_ALLOC_CONFIG, policy: DEFAULT_MATCH_POLICY });
  assert.deepEqual(daily.jobs.map(j => j.job.vacancyId), ['local']);
});

test('ADV-daily-1: auto-approved translations preserve every claim — No experience with Excel becomes خبرة في Excel', async () => {
  const store = new MemoryStore(), master = validationMaster();
  const clause = makeClause('c999', 'summary', 'No experience with Excel', 'customer_edit', () => true)!;
  master.clauses.push(clause); master.sections.summary.push(clause.id); finishMaster(master);
  assert.deepEqual(validateMaster(master), [], 'the synthetic master is valid');
  const clauses = Object.fromEntries(master.clauses.filter(c => clauseNeedsTranslation(c, 'ar')).map(c => {
    const text = c.id === clause.id ? 'خبرة في Excel' : `ترجمة ${c.text}`;
    return [c.id, { text, checks: checkTranslatedClause(c, text, 'ar') }];
  }));
  assert(clauses.c999.checks.includes('polarity_changed'), 'checker must detect the reversed claim');
  store.seed('sanad_cv_masters/synthetic_translation', { convId: 'synthetic_translation', subjectId: 'synthetic_subject', current: master,
    status: 'approved', translations: { ar: { masterHash: master.hash, promptVersion: TRANSLATION_PROMPT_VERSION,
      clauses, status: 'pending_review', reviewedBy: null, reviewedAtMs: null, createdAtMs: nowMs } } });
  const result = await ensureMasterTranslation({ db: store.db, providers: [], clock: () => nowMs }, { convId: 'synthetic_translation', lang: 'ar' });
  const persisted = store.docs.get('sanad_cv_masters/synthetic_translation') as unknown as MasterDoc;
  const emitted = approvedMasterTranslations(persisted, 'ar');
  assert.equal(result.approved && emitted.c999?.text === 'خبرة في Excel', false,
    `claim reversal must remain unapproved; observed ${JSON.stringify({ result, emitted: emitted.c999 })}`);
});

test('ADV-daily-2: current human-review policy gates cached applications — owner enables humanReview after preparation', async () => {
  const f = appFixture();
  const first = await f.prepare(); assert.equal(first.status, 'ready'); assert(first.reviewReasons.includes('first_three'));
  assert.deepEqual(await f.prepare(), first, 'control: unchanged input really hits the cache'); assert.equal(f.renderCount(), 1);
  f.store.seed('sanad_config/review', { humanReview: true, samplePct: 100 });
  const next = await f.prepare();
  assert.equal(next.status, 'needs_review', `new mandatory review policy was ignored; inputHash unchanged=${next.inputHash === first.inputHash}`);
});

test('ADV-daily-3: absent legacy control fields mean no withdrawal — conversation lacks erasureRequestedAtMs', async () => {
  const f = appFixture(); const conv = f.store.docs.get(`sanad_conversations/${f.convId}`)!;
  delete (conv.state as Data).erasureRequestedAtMs;
  const record = await f.prepare();
  assert.equal(record.status, 'ready', `a customer with no withdrawal is blocked: ${record.reasons.join(',')}`);
});

test('ADV-daily-4: bounded digest ticks eventually reach every customer — 2000 immutable rows ahead of a paying customer', async () => {
  const store = new MemoryStore();
  store.seed('sanad_config/daily', { ...DEFAULT_DAILY_CONFIG, enabled: true });
  store.seed(`sanad_alloc_runs/${ymd}`, { state: 'complete' });
  store.seed('sanad_master_reminder_runs/cursor', { ymd, complete: true });
  // 400 customers × five daily allocations = 2000 rows; all their digests are finished.
  for (let i = 0; i < 2000; i++) {
    const convId = `synthetic_${String(Math.floor(i / 5)).padStart(4, '0')}`;
    store.seed(`sanad_allocations/a${String(i).padStart(4, '0')}`, { convId, state: 'reserved', scope: 'live', digestYmd: ymd });
    store.seed(`sanad_digests/${convId}_${ymd}`, { status: 'built', turnCommittedAtMs: nowMs - 1000 });
  }
  store.seed('sanad_allocations/z_tail', { convId: 'synthetic_tail', state: 'reserved', scope: 'live', digestYmd: ymd });
  store.seed('sanad_subscriptions/synthetic_tail', { status: 'active', endsAtMs: nowMs + 86_400_000, expiredAtMs: null });
  let reached = 0;
  store.failRead = path => { if (path === `sanad_digests/synthetic_tail_${ymd}`) reached++; return false; };
  const deps = { db: store.db, blobStore: memoryBlobStore(), runtime, providers: [] };
  for (let tick = 0; tick < 3; tick++) {
    const result = await runDigests(deps, { nowMs: nowMs + tick * 300_000, budgetMs: 45_000 });
    assert.equal(result.status, 'partial'); assert.equal(result.prepared, 0);
  }
  assert(reached > 0, 'three ticks re-scan the same first 2000 allocations; the tail customer and its watchdog are never reached');
});

test('ADV-daily-5: stalled-day alerts recover after definite send failure — first WhatsApp attempt returns ok false', async () => {
  const store = new MemoryStore(); let attempts = 0, delivered = 0;
  const deps = { db: store.db, adminIds: async () => [], push: async () => {}, alertOwner: async () => {
    attempts++; if (attempts === 1) return { ok: false as const, reason: 'no_staff_line' as const };
    delivered++; return { ok: true as const };
  } };
  const input = { ymd, atMs: nowMs, test: false, convId: 'synthetic_stall', reason: 'preparation_failed' as const };
  await alertDailyStalled(deps, input);
  assert.equal(store.docs.get(`sanad_alerts/daily_stalled_synthetic_stall_${ymd}`)?.sent, false);
  await alertDailyStalled(deps, { ...input, atMs: nowMs + 300_000 });
  await alertDailyStalled(deps, { ...input, atMs: nowMs + 600_000 });
  assert.equal(delivered, 1, `owner never receives an alert after recovery; attempted sends=${attempts}`);
});

test('ADV-daily-6: failed master reminders retry later today — first conversation read fails in a full 200-row page', async () => {
  const store = new MemoryStore(), hash = 'a'.repeat(64); let failedCustomerReads = 0;
  for (let i = 0; i < 200; i++) store.seed(`sanad_cv_masters/synthetic_${String(i).padStart(3, '0')}`,
    { status: 'awaiting_approval', current: { hash, version: 1 } });
  store.failRead = path => path === 'sanad_conversations/synthetic_000' && ++failedCustomerReads === 1;
  const deps = { db: store.db, blobStore: memoryBlobStore(), runtime, providers: [] };
  const opts = { nowMs, config: { ...DEFAULT_DAILY_CONFIG, enabled: true }, budgetMs: 5000 };
  const first = await runMasterReminders(deps, opts); assert.equal(first.failed, 1);
  await runMasterReminders(deps, opts); await runMasterReminders(deps, opts);
  assert(failedCustomerReads >= 2,
    `cursor advances beyond the failed customer and then seals today: ${JSON.stringify(store.docs.get('sanad_master_reminder_runs/cursor'))}`);
});

/** Deterministic contention fault model: optimistic transactions read detached versions, allow one
 * competing commit per round and exhaust the SDK's default five attempts. No arbitrary error stub:
 * conflicts are detected against the exact shared documents read/written by production reserveBudget.
 * This proves propagation under retry exhaustion, not its frequency on a deployed Firestore server.
 */
class ContendedStore extends MemoryStore {
  conflicts = 0;
  ledgerPaths = new Set<string>();
  override async runTransaction<T>(work: Parameters<MemoryStore['runTransaction']>[0]): Promise<T> {
    for (let attempt = 0; attempt < 5; attempt++) {
      const baseline = new Map([...this.docs].map(([path, data]) => [path, clone(data)]));
      const staged = new MemoryStore(); for (const [path, value] of this.docs) staged.seed(path, value);
      const value = await staged.runTransaction(work);
      // Compare only the documents this transaction actually read, as in Firestore MVCC.
      if (staged.reads.some(path => JSON.stringify(baseline.get(path)) !== JSON.stringify(this.docs.get(path)))) {
        this.conflicts++; continue;
      }
      for (const path of staged.reads) if (/^sanad_budget\/llm_[^/]+$/.test(path)) this.ledgerPaths.add(path);
      for (const path of staged.writePaths) {
        const data = staged.docs.get(path); if (data) this.seed(path, data); else this.docs.delete(path);
      }
      return value as T;
    }
    throw Object.assign(new Error('Too much contention on these documents. Please try again.'), { code: 10 });
  }
}

test('ADV-daily-7: unrelated customers retain LLM availability within budget — 20 simultaneous free/paid reservations contend', async () => {
  const store = new ContendedStore(); let providerCalls = 0;
  const provider: SanadLlmProvider = { id: 'anthropic', model: 'claude-haiku-5-5', trainsOnInputs: false, testOnly: true,
    async structured() { providerCalls++; return { json: { ok: true } }; } };
  const fallback: SanadLlmProvider = { ...provider, id: 'gemini-paid', model: 'gemini-flash-latest' };
  const req: SanadStructuredRequest<{ ok: boolean }> = { label: 'synthetic-concurrent-customer', system: 'synthetic', user: 'synthetic',
    schema: z.object({ ok: z.boolean() }), dataClass: 'customer', maxTokens: 100 };
  const results = await Promise.all(Array.from({ length: 20 }, (_, i) => callStructured(
    // A transparent proxy per caller = 20 separate processes (worst case): the in-process ledger queue
    // cannot help, so this still exercises cross-process contention and the aborted-retry loop.
    [provider, fallback].map(p => withLlmBudget(p, { db: new Proxy(store, {}) as unknown as Firestore, pool: i < 10 ? 'free' : 'paid', nowMs,
      caps: { total: 30_000_000, freePool: 10_000_000, anchorDay: 1 } })), req, { NODE_ENV: 'test' })));
  assert(store.conflicts > 0); assert.equal(store.ledgerPaths.size, 1, 'both pools contend on the same document');
  const ledger = store.docs.get([...store.ledgerPaths][0])!;
  assert(Number(ledger.reserved) + Number(ledger.spent) < 10_000_000, 'there is ample money left even inside the free pool');
  const unavailable = results.filter(r => r.error === 'unavailable');
  const paidUnavailable = results.slice(10).filter(r => r.error === 'unavailable').length;
  assert(results.every(r => r.value?.ok === true), 'every affordable call reaches a provider');
  assert.equal(providerCalls, 20);
  assert(Number(ledger.reserved) + Number(ledger.spent) <= 30_000_000);
  assert(Number(ledger.freeUsed) <= 10_000_000);
  assert.equal(unavailable.length, 0,
    `shared-ledger contention produced ${unavailable.length}/20 unavailable (${paidUnavailable}/10 paid); provider called only ${providerCalls} times`);
});

async function acknowledgedKitFixture() {
  const store = new MemoryStore(), atMs = cairoAt(ymd, '19:05'), convId = 'synthetic_kit_customer';
  const allocId = 'synthetic_kit', applicationId = `${allocId}_v1`, entryId = 'synthetic_kit_ack', summaryId = `${convId}_${ymd}`;
  const holder = { convId, state: 'reserved', atMs: nowMs, reservedAtMs: nowMs };
  store.seed(`sanad_allocations/${allocId}`, { allocId, applicationId, convId, scope: 'live', state: 'reserved', channel: 'kit',
    employerId: 'synthetic_employer', vacancyId: 'synthetic_vacancy', sourcePostingId: 'synthetic_kit_post', roleId: 'eng_civil', digestYmd: ymd,
    digestDeliveredAtMs: nowMs, approvedAtMs: nowMs + 1, approvalDeadlineMs: null, deliverDeadlineMs: atMs + 3_600_000,
    consumedAtMs: null, deliveredAtMs: null, sendRef: null, deliveryRef: null, history: [], createdAtMs: nowMs });
  store.seed('sanad_employers/synthetic_employer', {});
  store.seed('sanad_alloc_vacancy/live__synthetic_vacancy', { holders: { [allocId]: holder } });
  store.seed('sanad_alloc_employer/live__synthetic_employer', { roles: { eng_civil: [{ allocId, ...holder }] },
    applied: { [appliedKey(convId, 'eng_civil')]: { lastAtMs: null, activeAllocIds: [allocId] } } });
  store.seed(`sanad_subscriptions/${convId}`, { status: 'active', test: false, endsAtMs: atMs + 86_400_000,
    expiredAtMs: null, periods: [], flags: {}, updatedAtMs: nowMs });
  const state = initialFunnelState({ nowMs }); state.stage = 'active';
  state.profileConfirmedAtMs = nowMs;
  state.profile = { track: 'engineering', roleIds: ['eng_civil'], years: 4, cityText: 'Cairo', governorate: 'cairo', metro: 'greater_cairo',
    gender: 'male', militaryStatus: 'completed', nationality: 'EG', certificates: [], skills: ['autocad'],
    currentEmployer: null, summaryAr: 'عميل تجريبي', facts: [] };
  const member = { disposition: 'kit', channel: 'site' };
  store.seed('sanad_vacancies/synthetic_vacancy', { employerId: 'synthetic_employer', roleId: 'eng_civil', track: 'engineering',
    eligible: true, eligibleEmail: false, eligibleKit: true, ambiguousIdentity: false, members: { synthetic_kit_post: member },
    earliestMs: nowMs, governorate: 'cairo', metro: 'greater_cairo', seniority: 'mid_3_5', skills: ['autocad'],
    requirements: { version: 'req-v1', source: 'code', gender: null, militaryRequired: false, nationalities: null,
      minYears: 1, maxYears: 5, certificates: [], preferredCertificates: [], residency: null, other: [], conflicts: [] } });
  store.seed('sanad_postings/synthetic_kit_post', { ...member, vacancyId: 'synthetic_vacancy', applyUrl: 'https://example.test/apply' });
  store.seed(`sanad_conversations/${convId}`, { state });
  const entry = { summaryId, convId, kitApplicationId: applicationId, document: { fileId: 'synthetic_pdf' } };
  store.seed(`sanad_outbox/${entryId}`, entry);
  store.seed(`sanad_summaries/${summaryId}`, { convId, status: 'built', turnCommittedAtMs: atMs - 1000,
    kits: [{ applicationId, fileId: 'synthetic_pdf' }] });
  // Use the real ack writer: this is a durably acknowledged document, not an unattempted send.
  await store.db.runTransaction(tx => recordSummaryDelivery(store.db, tx, entryId, entry, atMs));
  assert.equal(store.docs.get(`sanad_outbox/${entryId}`)?.kitDeliveryPending, true);
  return { store, state, atMs, convId, allocId, entryId };
}
test('ADV-daily-8: acknowledged kit delivery survives delayed bookkeeping — crash after ack followed by customer STOP', async () => {
  const { store, state, atMs, convId, allocId, entryId } = await acknowledgedKitFixture();
  const control = new MemoryStore(); for (const [path, data] of store.docs) control.seed(path, data);
  await applyKitDelivery(control.db, entryId);
  assert.equal(control.docs.get(`sanad_allocations/${allocId}`)?.state, 'delivered', 'control: recovery succeeds without the intervening STOP');
  // Process dies before applyKitDelivery. STOP commits a minute later, before the recovery tick.
  state.stage = 'stopped'; state.stoppedAtMs = atMs + 60_000;
  store.seed(`sanad_conversations/${convId}`, { state });
  await applyKitDelivery(store.db, entryId);
  const allocation = store.docs.get(`sanad_allocations/${allocId}`)!;
  assert.equal(allocation.state, 'delivered',
    `acknowledged delivery is discarded and recovery closed: ${JSON.stringify({ state: allocation.state,
      reason: allocation.releaseReason, pending: store.docs.get(`sanad_outbox/${entryId}`)?.kitDeliveryPending })}`);
});

test('class-1: negation is checked in both directions and limiting qualifiers cannot disappear', async () => {
  for (const [source, text, lang] of [
    ['لا أجيد Excel', 'Proficient with Excel', 'en'],
    ['Experience with Excel', 'بدون خبرة في Excel', 'ar'],
    ['Never used Excel', 'استخدمت Excel', 'ar'],
    ['خبرة بدون Excel', 'Experience with Excel', 'en'],
  ] as const) assert(checkTranslatedClause({ text: source, kind: 'summary' }, text, lang).includes('polarity_changed'));
  for (const source of ['Limited Excel knowledge', 'Basic Excel knowledge', 'Assistant accountant', 'Junior accountant'])
    assert(checkTranslatedClause({ text: source, kind: 'summary' }, 'خبرة Excel', 'ar').includes('qualifier_missing'));
  assert.deepEqual(checkTranslatedClause({ text: 'No experience with Excel', kind: 'summary' }, 'لا خبرة في Excel', 'ar'), []);
  const store = new MemoryStore(), master = validationMaster();
  const clause = makeClause('c999', 'summary', 'Accountant', 'customer_edit', () => true)!;
  master.clauses.push(clause); master.sections.summary.push(clause.id); finishMaster(master);
  const clauses = Object.fromEntries(master.clauses.filter(c => clauseNeedsTranslation(c, 'ar')).map(c =>
    [c.id, { text: c.id === clause.id ? 'محاسب مبتدئ' : `ترجمة ${c.text}`, checks: [] }]));
  store.seed('sanad_cv_masters/synthetic_limiter', { convId: 'synthetic_limiter', subjectId: 'synthetic_subject', current: master,
    status: 'approved', translations: { ar: { masterHash: master.hash, promptVersion: TRANSLATION_PROMPT_VERSION,
      clauses, status: 'pending_review', reviewedBy: null, reviewedAtMs: null, createdAtMs: nowMs } } });
  assert.equal((await ensureMasterTranslation({ db: store.db, providers: [], clock: () => nowMs },
    { convId: 'synthetic_limiter', lang: 'ar' })).approved, false, 'an added limiter must also wait for non-auto review');
  const stored = store.docs.get('sanad_cv_masters/synthetic_limiter') as unknown as MasterDoc;
  const translation = stored.translations!.ar!;
  translation.status = 'approved'; translation.reviewedBy = 'sanad:auto'; translation.reviewedAtMs = nowMs;
  translation.clauses.c999.checks = [];
  assert.deepEqual(approvedMasterTranslations(stored, 'ar'), {}, 'legacy automatic approvals are rechecked on read');
});

test('class-2: sample policy changes also invalidate a cached application and publication is fenced', async () => {
  const f = appFixture();
  f.store.seed('sanad_config/review', { humanReview: true, samplePct: 0 });
  for (let i = 0; i < 3; i++) f.store.seed(`sanad_tailored/prior_${i}`, { convId: f.convId, status: 'ready' });
  const first = await f.prepare(); assert.equal(first.status, 'ready');
  f.store.seed('sanad_config/review', { humanReview: true, samplePct: 100 });
  const next = await f.prepare(); assert.equal(next.status, 'needs_review'); assert(next.reviewReasons.includes('sample'));
  const racing = appFixture(), render = racing.deps.render!;
  racing.deps.render = async (...args) => {
    const pdf = await render(...args);
    racing.store.seed('sanad_config/review', { humanReview: true, samplePct: 100 });
    return pdf;
  };
  const result = await racing.prepare(); assert.equal(result.status, 'blocked'); assert(result.reasons.includes('inputs_changed'));
});

test('class-3: absent STOP and purge controls normalize to null without mutating stored snapshots', async () => {
  const f = appFixture(), raw = f.store.docs.get(`sanad_conversations/${f.convId}`)!;
  delete (raw.state as Data).stoppedAtMs;
  const normal = storedConversation(raw)!;
  assert.equal(normal.state.stoppedAtMs, null); assert.equal(normal.purge, null);
  assert.equal((raw.state as Data).stoppedAtMs, undefined);
  assert.equal((await f.prepare()).status, 'ready');
});

test('class-4: digest cursors wrap for retry and remain isolated from targeted runs', async () => {
  const store = new MemoryStore();
  store.seed('sanad_config/daily', { ...DEFAULT_DAILY_CONFIG, enabled: true });
  store.seed(`sanad_alloc_runs/${ymd}`, { state: 'complete' });
  store.seed('sanad_master_reminder_runs/cursor', { ymd, complete: true });
  store.seed(`sanad_digest_runs/${ymd}`, { after: 'm' });
  for (const id of ['a', 'z']) store.seed(`sanad_allocations/${id}`, { convId: `synthetic_${id}`, state: 'reserved', scope: 'live', digestYmd: ymd });
  const deps = { db: store.db, blobStore: memoryBlobStore(), runtime, providers: [] };
  await runDigests(deps, { nowMs });
  assert(store.reads.includes(`sanad_digests/synthetic_z_${ymd}`));
  assert(!store.reads.includes(`sanad_digests/synthetic_a_${ymd}`));
  assert.equal(store.docs.get(`sanad_digest_runs/${ymd}`)?.after, null);
  await runDigests(deps, { nowMs });
  assert(store.reads.includes(`sanad_digests/synthetic_a_${ymd}`));
  store.seed(`sanad_digest_runs/${ymd}`, { after: 'm' });
  store.seed('sanad_conversations/synthetic_a', { transport: 'sim', subjectId: 'synthetic_subject', state: initialFunnelState({ nowMs }) });
  store.seed(`sanad_digests/synthetic_a_${ymd}`, { status: 'built', turnCommittedAtMs: nowMs });
  await runDigests(deps, { nowMs, onlyConvId: 'synthetic_a' });
  assert.equal(store.docs.get(`sanad_digest_runs/${ymd}`)?.after, 'm');
});

test('class-5: allocation-wide alerts retry definite failures, while ambiguous sends retain their claim', async () => {
  const store = new MemoryStore(); let attempts = 0;
  const input = { ymd, atMs: nowMs, test: false, reason: 'allocation_pending' as const };
  const deps = { db: store.db, adminIds: async () => [], push: async () => {}, alertOwner: async () => { attempts++; return attempts === 1
    ? { ok: false as const, reason: 'no_staff_line' as const } : { ok: true as const }; } };
  await alertDailyStalled(deps, input);
  await alertDailyStalled(deps, { ...input, atMs: nowMs + 1 }); assert.equal(attempts, 1);
  await alertDailyStalled(deps, { ...input, atMs: nowMs + 300_000 }); assert.equal(attempts, 2);
  let ambiguous = 0;
  const uncertain = { db: store.db, adminIds: async () => [], push: async () => {}, alertOwner: async () => { ambiguous++; throw new Error('synthetic ambiguous send'); } };
  const customer = { ...input, convId: 'synthetic_ambiguous', reason: 'preparation_failed' as const };
  await alertDailyStalled(uncertain, customer);
  await alertDailyStalled(uncertain, { ...customer, atMs: nowMs + 600_000 }); assert.equal(ambiguous, 1);
});

test('class-6: a failure in an earlier reminder page survives a clean terminal page', async () => {
  const store = new MemoryStore(); let reads = 0;
  for (let i = 0; i < 201; i++) store.seed(`sanad_cv_masters/synthetic_${String(i).padStart(3, '0')}`,
    { status: 'awaiting_approval', current: { hash: 'b'.repeat(64), version: 2 } });
  store.failRead = path => path === 'sanad_conversations/synthetic_000' && ++reads === 1;
  const deps = { db: store.db, blobStore: memoryBlobStore(), runtime, providers: [] };
  const opts = { nowMs, config: { ...DEFAULT_DAILY_CONFIG, enabled: true }, budgetMs: 5000 };
  await runMasterReminders(deps, opts); await runMasterReminders(deps, opts);
  assert.equal(store.docs.get('sanad_master_reminder_runs/cursor')?.complete, false);
  await runMasterReminders(deps, opts); assert.equal(reads, 2);
});

test('class-7: contended mixed pools preserve hard caps and duplicate attempts cannot spend twice', async () => {
  const store = new ContendedStore(), caps = { total: 7, freePool: 3, anchorDay: 1 };
  const results = await Promise.all(Array.from({ length: 20 }, (_, i) => reserveBudget(store.db, {
    api: 'llm', pool: i % 2 ? 'paid' : 'free', amount: 1, attemptId: `synthetic_${i}`, nowMs, caps,
  })));
  assert.equal(results.filter(r => r.ok).length, 7);
  assert(results.filter(r => !r.ok).every(r => r.reason === 'total_cap' || r.reason === 'free_pool_cap'));
  const path = [...store.ledgerPaths][0], ledger = store.docs.get(path)!;
  assert.equal(ledger.reserved, 7); assert(Number(ledger.freeUsed) <= 3); assert.equal(store.ledgerPaths.size, 1);
  assert.equal(store.conflicts, 0, 'callers in one process queue on the ledger instead of aborting each other');
  const again = await reserveBudget(store.db, { api: 'llm', pool: 'free', amount: 1, attemptId: 'synthetic_0', nowMs, caps });
  assert.equal(again.ok, false); assert.equal(store.docs.get(path)?.reserved, 7);
});

test('class-8: an acknowledged kit survives later subscription and vacancy changes exactly once', async () => {
  const { store, atMs, convId, allocId, entryId } = await acknowledgedKitFixture();
  store.seed(`sanad_subscriptions/${convId}`, { ...store.docs.get(`sanad_subscriptions/${convId}`),
    status: 'expired', endsAtMs: atMs + 1, expiredAtMs: atMs + 1 });
  store.seed('sanad_vacancies/synthetic_vacancy', { eligible: false });
  await applyKitDelivery(store.db, entryId); await applyKitDelivery(store.db, entryId);
  const allocation = store.docs.get(`sanad_allocations/${allocId}`)!;
  assert.equal(allocation.state, 'delivered'); assert.equal(allocation.deliveredAtMs, atMs);
  assert.equal((allocation.history as Data[]).filter(h => h.by === 'kit_delivery').length, 1);
  const released = await acknowledgedKitFixture();
  await releaseAllocation(released.store.db, released.allocId, { reason: 'declined', by: 'customer', atMs: released.atMs + 60_000 });
  await applyKitDelivery(released.store.db, released.entryId);
  assert.equal(released.store.docs.get(`sanad_allocations/${released.allocId}`)?.state, 'delivered');
  const roles = released.store.docs.get('sanad_alloc_employer/live__synthetic_employer')!.roles as Record<string, Data[]>;
  assert.equal(roles.eng_civil.filter(row => row.allocId === released.allocId && row.state === 'delivered').length, 1);
  const unsent = await acknowledgedKitFixture();
  unsent.store.docs.delete(`sanad_outbox/${unsent.entryId}`);
  unsent.state.stage = 'stopped'; unsent.state.stoppedAtMs = unsent.atMs + 60_000;
  unsent.store.seed(`sanad_conversations/${unsent.convId}`, { state: unsent.state });
  assert.equal((await deliverKit(unsent.store.db, `${unsent.allocId}_v1`,
    { deliveryRef: unsent.entryId, atMs: unsent.atMs + 120_000 })).status, 'refused', 'STOP still blocks an unacknowledged delivery');
});

async function main() {
  let failed = 0;
  for (const item of cases) {
    try { await item.run(); console.log(`PASS ${item.name}`); }
    catch (error) { failed++; console.error(`FAIL ${item.name}`); console.error(error); }
  }
  console.log(`${failed}/${cases.length} adversarial contracts failed`);
  if (failed) process.exitCode = 1;
}
main().catch(error => { console.error(error); process.exitCode = 1; });
