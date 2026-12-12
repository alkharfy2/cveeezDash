import './sanad-test-guard';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { resolve } from 'node:path';
import { NextRequest } from 'next/server';
import { autopilotReply, autopilotStart, autopilotStop, autopilotCancel } from '../sanad/funnel/grammar';
import { initialFunnelState, upgradeFunnelState, step } from '../sanad/funnel/engine';
import { AUTOPILOT_CONSENT_VERSION, type FunnelServices } from '../sanad/funnel/types';
import { autopilotEffective, autopilotOfferEligible, autopilotItemEligible, AUTOPILOT_OFFER } from '../sanad/daily/autopilot-policy';
import { DEFAULT_DAILY_CONFIG } from '../sanad/daily/config';
import { autopilotSupplyAvailable } from '../sanad/daily/autopilot-supply';
import { digestTextAr } from '../sanad/funnel/copy';
import { digestItem } from '../sanad/daily/store';
import { previousWorkingDays } from '../sanad/daily/autopilot';
import { cairoAt } from '../sanad/alloc/config';
import { lastWorkingDayOfWeek } from '../sanad/daily/summary-store';
import type { Allocation } from '../sanad/alloc/types';

for (const text of ['وقّف التلقائي', 'وقف التلقائي', 'بطّل التلقائي', 'وَقّــف التلقائى']) assert(autopilotStop(text));
for (const text of ['شغّل التلقائي', 'شغل التلقائي', 'شَغّـل التلقائى']) assert(autopilotStart(text));
for (const text of ['1', '١', '۱', 'شغل التلقائي']) assert(autopilotReply(text));
for (const text of ['موافق', 'اه', 'تمام', 'ok']) assert.equal(autopilotReply(text), null);
for (const text of ['التلقائي ده ايه؟', 'شغل التلقائي؟ لا', 'موافق 2', '1 2', 'وقف التلقائي بكرة']) {
  assert.equal(autopilotReply(text), null); assert(!autopilotStart(text)); assert(!autopilotStop(text));
}
for (const text of ['الغي 2 4', 'ألغـي ٢ ٤', 'متبعتش ۲،۴', 'لا 2 و4']) assert.deepEqual(autopilotCancel(text), { numbers: [2, 4] });
for (const text of ['الغي كله', 'متبعتش الكل', 'الغي كله.', 'الغي الكل 👍']) assert.deepEqual(autopilotCancel(text), { all: true });
for (const text of ['الغي رقم 2', 'الغي رقم ٢']) assert.deepEqual(autopilotCancel(text), { numbers: [2] });
for (const text of ['الغي', 'لا', 'لا كله', 'الغي 0', 'الغي -2', 'الغي 2 بكرة', 'متبعتش', 'إلغاء 2']) assert.equal(autopilotCancel(text), null);

const nowMs = 2_000_000_000_000, state = initialFunnelState({ nowMs });
assert(!autopilotSupplyAvailable(undefined));
assert(!autopilotSupplyAvailable({ transport: 'gateway', state }));
assert(autopilotSupplyAvailable({ transport: 'gateway', state: initialFunnelState({ nowMs, synthetic: true }) }));
assert(autopilotSupplyAvailable({ transport: 'sim', state }));
assert.equal(DEFAULT_DAILY_CONFIG.autopilotEnabled, false);
assert.equal(state.autopilot, null);
const legacy = { ...state }; delete (legacy as Partial<typeof state>).autopilot;
assert.equal(upgradeFunnelState(legacy).autopilot, null);
Object.assign(state, { stage: 'active', paid: { atMs: nowMs, by: 'staff', activationId: 'fake' },
  consent: { version: 'fake', atMs: nowMs, inboundId: 'fake', reply: '1' },
  applyConsent: { decision: 'granted', version: 'fake', atMs: nowMs, inboundId: 'fake', reply: '1' } });
assert(!autopilotOfferEligible(state, { enabled: true, weekly: false, nowMs, approvals: 5 }), 'no live curated supply: five approvals cannot enable an offer');
const offer = { simulation: true, enabled: true, weekly: false, nowMs, approvals: 5 };
assert(autopilotOfferEligible(state, offer));
for (const opts of [{ approvals: 4 }, { enabled: false }, { weekly: true }]) assert(!autopilotOfferEligible(state, { ...offer, ...opts }));
state.autopilot = { status: 'off', onAtMs: null, offAtMs: null, offeredAtMs: nowMs - 14 * 86_400_000 + 1, offerSummaryId: 'fake', consent: null };
assert(!autopilotOfferEligible(state, offer));
state.autopilot.offeredAtMs!--;
assert(autopilotOfferEligible(state, offer));
state.autopilot.onAtMs = nowMs - 100;
assert(!autopilotOfferEligible(state, offer), 'previously accepted never offered again');
const config = { enabled: true, autopilotEnabled: true };
state.autopilot.status = 'on'; state.autopilot.consent = { version: AUTOPILOT_CONSENT_VERSION, atMs: nowMs, inboundId: 'fake', reply: '1' };
assert(autopilotEffective(state, config));
for (const changes of [{ stoppedAtMs: nowMs }, { erasureRequestedAtMs: nowMs }, { handoff: { reason: 'moderator' } },
  { paid: null }, { owner: 'human' }, { expiredAtMs: nowMs }, { applyConsent: null }]) {
  assert(!autopilotEffective({ ...state, ...changes } as typeof state, config));
}
assert(!autopilotEffective(state, { ...config, autopilotEnabled: false }));
const a = { channel: 'email', needsApproval: false, needsReview: false, score: 80 } as Allocation;
assert(autopilotItemEligible(a, { status: 'ready' }, false, 80));
for (const changes of [{ channel: 'kit' }, { needsApproval: true }, { score: 79 }, { needsReview: true }]) {
  assert(!autopilotItemEligible({ ...a, ...changes } as Allocation, { status: 'ready' }, false, 80));
}
assert(!autopilotItemEligible(a, { status: 'needs_review' }, false, 80));
assert(!autopilotItemEligible(a, { status: 'ready' }, true, 80));
assert(!autopilotItemEligible(a, { status: 'ready' }, false, 90));
const text = digestTextAr([{ ...digestItem(a, { title: 'وظيفة'.repeat(40) }, 2), auto: true }]);
for (const copy of ['(هيتبعت تلقائي)', 'ساعتين', 'وصول الرسالة', 'الغي 2', '«لا»', 'أرقام الباقي']) assert(text.includes(copy));
assert(!text.includes('الساعة'));
for (const copy of ['5 وظايف', 'من إيميلك', 'من غير ما يستنى أرقامك', 'ساعتين', '«1»', 'وقّف التلقائي']) assert(AUTOPILOT_OFFER.includes(copy));
assert(lastWorkingDayOfWeek('2026-11-26'));
assert.deepEqual(previousWorkingDays('2026-11-22'), ['2026-11-19', '2026-11-18']);
assert.deepEqual(previousWorkingDays('2026-11-23', new Set(['2026-11-22'])), ['2026-11-19', '2026-11-18']);

async function main() {
  // Only the engine changes state and returns the consent/event for commitTurn.
  const input = (text: string) => ({ kind: 'inbound' as const, adLead: false, message: { id: 'fake-inbound', text, atMs: nowMs, kind: 'text' as const, file: null } });
  const off = structuredClone(state); off.autopilot!.status = 'off';
  const r = await step(off, input('١'), { replyToDaily: async () => ({ autopilot: 'on', text: 'fake confirmation' }) } as unknown as FunnelServices);
  assert.equal(off.autopilot!.status, 'off'); assert.equal(r.state.autopilot?.status, 'on');
  assert.deepEqual(r.consents, [{ kind: 'autopilot', version: AUTOPILOT_CONSENT_VERSION, decision: 'granted', atMs: nowMs, inboundId: 'fake-inbound', reply: '1' }]);
  assert.equal(r.events[0].name, 'autopilot_on');
  const stopped = await step(r.state, input('وقّف التلقائي'), { replyToDaily: async () => ({ autopilot: 'off', text: 'fake confirmation' }) } as unknown as FunnelServices);
  assert.equal(stopped.state.autopilot?.offAtMs, nowMs); assert.equal(stopped.state.autopilot?.status, 'off');
  assert.equal(stopped.consents.length, 0); assert.equal(stopped.events[0].name, 'autopilot_off');
  const unrelated = await step(off, input('1'), { replyToDaily: async () => null, replyToDigest: async () => ({ kind: 'clarify' }) } as unknown as FunnelServices);
  assert.equal(unrelated.state.autopilot?.status, 'off'); assert.equal(unrelated.consents.length, 0);
  console.log('✓ autopilot grammar, consent decisions, offer spacing, auto eligibility, copy and working days');
}
async function holidayCallerCases() {
  const require = createRequire(resolve('package.json')), saved = new Map<string, NodeModule | undefined>();
  const replace = (file: string, exports: Record<string, unknown>) => {
    const path = require.resolve(resolve(file)); saved.set(path, require.cache[path]);
    require.cache[path] = { id: path, filename: path, loaded: true, exports } as NodeModule;
  };
  const holidays = new Set(['2026-12-17']); let reads = 0;
  const db = { doc: (path: string) => ({ get: async () => {
    assert.equal(path, 'sanad_config/holidays'); reads++; return { data: () => ({ dates: [...holidays] }) };
  } }) };
  const calls: { name: string; holidays?: ReadonlySet<string> }[] = [];
  const run = (name: string) => async (_deps: unknown, opts: { holidays?: ReadonlySet<string>; loadHolidays?: () => Promise<ReadonlySet<string>> }) => {
    calls.push({ name, holidays: opts.holidays ?? await opts.loadHolidays?.() });
    return { status: 'complete', queued: 0, approved: 0, needsReview: 0 };
  };
  replace('src/lib/firebase-admin.ts', { getAdminDb: () => db });
  replace('src/lib/sanad/config.ts', { resolveSanadRuntime: () => ({ enabled: true, killed: false, dryRun: true }) });
  replace('src/lib/sanad/daily/digest.ts', { runDigests: run('digest') });
  replace('src/lib/sanad/daily/autopilot.ts', { runAutopilot: run('autopilot') });
  replace('src/lib/sanad/daily/send.ts', { runSendQueue: run('send') });
  replace('src/lib/sanad/daily/summary.ts', { runSummaries: run('summary') });
  replace('src/lib/sanad/gmail/config.ts', { readGmailConfig: () => null });
  replace('src/lib/sanad/daily/sender.ts', { dryMailSender: () => ({ kind: 'dry' }) });
  replace('src/lib/sanad/funnel/sim-api.ts', { ownSimConversation: async () => ({ transport: 'sim' }) });
  for (const file of ['src/app/api/cron/sanad-daily/route.ts', 'src/lib/sanad/daily/sim.ts']) {
    const path = require.resolve(resolve(file)); saved.set(path, require.cache[path]); delete require.cache[path];
  }
  const oldSecret = process.env.CRON_SECRET; process.env.CRON_SECRET = 'daily-unit';
  try {
    const cron = require(resolve('src/app/api/cron/sanad-daily/route.ts')) as typeof import('../../app/api/cron/sanad-daily/route');
    const response = await cron.GET(new NextRequest('http://localhost/api/cron/sanad-daily', { headers: { authorization: 'Bearer daily-unit' } }));
    assert.equal(response.status, 200);
    assert.deepEqual(calls.map(c => c.name), ['digest', 'autopilot', 'send', 'summary']);
    for (const call of calls) assert.deepEqual(call.holidays, holidays, `${call.name} receives the owner calendar`);
    assert.equal(reads, 1, 'all cron services reuse one holiday read');
    const sim = require(resolve('src/lib/sanad/daily/sim.ts')) as typeof import('../sanad/daily/sim');
    for (const action of ['summary_now', 'autopilot_tick'] as const) {
      await sim.runDailySimAction({ db: db as never, blobStore: {} as never }, { action, convId: 'sim_unit', uid: 'unit', nowMs: cairoAt('2026-12-16', '19:00') });
      assert.deepEqual(calls.at(-1)?.holidays, holidays, `${action} uses the same calendar for downstream date logic`);
    }
  } finally {
    if (oldSecret === undefined) delete process.env.CRON_SECRET; else process.env.CRON_SECRET = oldSecret;
    for (const [path, module] of saved) { if (module) require.cache[path] = module; else delete require.cache[path]; }
  }
}
main().then(holidayCallerCases).catch(error => { console.error(error); process.exitCode = 1; });
