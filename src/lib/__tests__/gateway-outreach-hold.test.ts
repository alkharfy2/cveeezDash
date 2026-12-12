import './sanad-test-guard';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { resolve } from 'node:path';
import { Timestamp, FieldValue } from 'firebase-admin/firestore';
import { SupplyMemory } from './sanad-supply-memory';
import { holdRestriction } from '../sanad/gateway/restrictions';
import { persistReachoutTimelock } from '../gateway/waha-timelock';
import type { GatewaySendKind } from '../gateway/gateway-autosend';

class CampaignMemory extends SupplyMemory {
  override doc(path: string) {
    return { ...super.doc(path), collection: (name: string) => this.collection(`${path}/${name}`),
      set: async (data: Record<string, unknown>, opts?: { merge?: boolean }) => this.write(path, data, !!opts?.merge) };
  }
}

async function main() {
  const m = new CampaignMemory(), require = createRequire(resolve('package.json'));
  const realNow = Date.now, originals = new Map<string, NodeModule | undefined>(), sends: string[] = [];
  let now = 1_800_000_000_000;
  Date.now = () => now;
  function mock(path: string, exports: object) {
    const id = require.resolve(resolve(`src/lib/${path}.ts`)); originals.set(id, require.cache[id]);
    require.cache[id] = { id, filename: id, loaded: true, exports: { __esModule: true, ...exports } } as NodeModule;
  }
  mock('firebase-admin', { getAdminDb: () => m.db });
  mock('whatsapp/db', { getDb: () => m.db, Timestamp, FieldValue });
  mock('brands/server', { getBrandRegistry: async () => [{ id: 'synthetic-brand', status: 'active' }] });
  mock('gateway/waha-client', { isWahaConfigured: () => true,
    wahaSessionApi: async () => ({ ok: true, data: [] }),
    sendWahaTextGuarded: async (session: string, _address: string, _text: string, guard: () => Promise<boolean>) => {
      assert(await guard()); sends.push(session); return 'synthetic-message';
    } });
  mock('gateway/save', { saveGatewayOutboundMessage: async () => undefined });
  mock('gateway/campaign-delivery', { checkCampaignDelivery: async () => undefined });
  mock('gateway/campaign-store', { CAMPAIGNS_COLLECTION: 'gateway_campaigns', RECIPIENTS_SUBCOLLECTION: 'recipients',
    bumpCampaignStats: async () => undefined, setCampaignStatus: async () => undefined });
  try {
    const { runCampaignTick } = require(resolve('src/lib/gateway/campaign-engine.ts')) as typeof import('../gateway/campaign-engine');
    const { resolveSessionsForLabels } = require(resolve('src/lib/gateway/campaign-audience.ts')) as typeof import('../gateway/campaign-audience');
    const { computeCampaignsRisk } = require(resolve('src/lib/gateway/campaign-risk.ts')) as typeof import('../gateway/campaign-risk');
    const { claimNumberSendSlot } = require(resolve('src/lib/gateway/gateway-autosend.ts')) as typeof import('../gateway/gateway-autosend');
    const { runStageFollowUps, DUE_FIELD } = require(resolve('src/lib/whatsapp/stage-follow-up-run.ts')) as typeof import('../whatsapp/stage-follow-up-run');
    const { DEFAULT_STAGE_FOLLOW_UP } = require(resolve('src/lib/whatsapp/stage-follow-up.ts')) as typeof import('../whatsapp/stage-follow-up');
    for (const session of ['held', 'other']) m.seed(`gateway_sessions/${session}`, { status: 'WORKING', label: session });
    const end = now + 24 * 60 * 60_000;
    await holdRestriction(m.db, 'held', 475, now, end);
    const campaign = { id: 'synthetic', brandId: 'synthetic-brand', status: 'running', sessions: ['held'],
      audience: { numberLabels: ['held', 'other'] }, stats: { sent: 0, failed: 0 },
      pacing: { allowedHours: { start: 0, end: 24 }, minGapSec: 60, maxGapSec: 60,
        perNumberDailyCap: 20, perNumberMinGapSec: 0 },
      variants: [{ text: 'Synthetic campaign', buttons: [] }], salutations: [], rotationIndex: 0 };
    m.seed('gateway_campaigns/synthetic', campaign);
    for (const session of ['held', 'other']) m.seed(`gateway_campaigns/synthetic/recipients/${session}`, {
      sessionAssigned: session, status: 'pending', address: '201000000001@c.us', phone: '201000000001',
      conversationId: `synthetic-${session}`, numberLabel: session, name: 'Synthetic', seed: `synthetic-${session}` });

    const audience = await resolveSessionsForLabels(['held', 'other']);
    assert.equal(audience.get('held')![0].live, false);
    assert.equal(audience.get('other')![0].live, true);
    const risk = await computeCampaignsRisk([campaign as unknown as Parameters<typeof computeCampaignsRisk>[0][number]]);
    assert(risk.synthetic.numbers.find(n => n.label === 'held')!.flags.some(f => f.code === 'number_halted'));
    assert(!risk.synthetic.numbers.find(n => n.label === 'other')!.flags.some(f => f.code === 'number_halted'));
    assert.equal((await runCampaignTick()).reason, 'slot_denied_number_halted_after_failures');
    assert.equal((await m.doc('gateway_campaigns/synthetic/recipients/held').get()).data()!.status, 'pending');
    assert.deepEqual(sends, []);
    assert.equal((await m.collection('gateway_autosend_limits').get()).size, 0, 'deferred campaign consumes no slot');
    for (const kind of ['ai', 'sanad_reply'] as const)
      assert.equal((await claimNumberSendSlot({ session: 'held', kind, dailyCap: 80, minGapMs: 0 })).allowed, true);
    assert.equal((await m.doc('gateway_number_health/held').get()).exists, false);

    // Owner decision Dec 12: sales AI replies continue during a pure reach-out hold; outreach stays held.
    {
      const claim = (session: string, kind: GatewaySendKind = 'ai', nowMs = now) =>
        claimNumberSendSlot({ session, kind, dailyCap: 80, minGapMs: 0, nowMs });
      const denied = { allowed: false, reason: 'number_halted_after_failures' };
      const pure = 'synthetic-pure-reachout';
      await persistReachoutTimelock(m.db, pure, { isActive: true, endsAtMs: end }, now);
      const pureHealth = (await m.doc(`gateway_number_health/${pure}`).get()).data();
      assert.deepEqual(await claim(pure), { allowed: true, reason: 'ok' });
      for (const kind of ['campaign', 'followup', 'sanad_proactive'] as const)
        assert.deepEqual(await claim(pure, kind), denied, `${kind} stays held`);
      assert.deepEqual((await m.doc(`gateway_number_health/${pure}`).get()).data(), pureHealth,
        'reply and outreach claims never edit shared health');

      const prior = 'synthetic-prior-failure-halt', priorUntilMs = now + 60_000;
      // A success reset the old streak; its independently active halt still has to expire.
      m.seed(`gateway_number_health/${prior}`, { haltedUntilMs: priorUntilMs, consecutiveFailures: 0,
        lastFailureAtMs: now - 1000, haltedByKind: 'campaign' });
      await persistReachoutTimelock(m.db, prior, { isActive: true, endsAtMs: end }, now);
      const priorHealth = (await m.doc(`gateway_number_health/${prior}`).get()).data();
      assert.deepEqual(await claim(prior), denied);
      assert.deepEqual(await claim(prior, 'ai', priorUntilMs - 1), denied);
      assert.deepEqual(await claim(prior, 'ai', priorUntilMs), { allowed: true, reason: 'ok' });
      assert.deepEqual((await m.doc(`gateway_number_health/${prior}`).get()).data(), priorHealth);

      const streak = 'synthetic-reachout-failure-streak';
      m.seed(`gateway_number_health/${streak}`, { consecutiveFailures: 3, lastFailureAtMs: now - 1000 });
      await persistReachoutTimelock(m.db, streak, { isActive: true, endsAtMs: end }, now);
      assert.deepEqual(await claim(streak), denied, 'a matching proof never bypasses a failure streak');

      const changed = 'synthetic-reachout-new-failure';
      await persistReachoutTimelock(m.db, changed, { isActive: true, endsAtMs: end }, now);
      await m.doc(`gateway_number_health/${changed}`).update({ lastFailureAtMs: now + 1, consecutiveFailures: 1 });
      assert.deepEqual(await claim(changed, 'ai', now + 1), denied, 'a later failure invalidates the proof');
      assert.deepEqual(await claim(changed, 'ai', end - 1), denied, 'the next AI claim stays blocked for the hold');
      assert.deepEqual(await claim(changed, 'ai', end), { allowed: true, reason: 'ok' });

      const manual = 'synthetic-reachout-manual-halt';
      await persistReachoutTimelock(m.db, manual, { isActive: true, endsAtMs: end }, now);
      await m.doc(`gateway_number_health/${manual}`).update({ haltedByKind: 'manual' });
      assert.deepEqual(await claim(manual), denied, 'a manual halt invalidates the proof');
    }
    await m.doc('gateway_campaigns/synthetic').update({ sessions: ['other'] });
    assert.equal((await runCampaignTick()).sent, 1, 'a different session keeps sending during the hold');
    assert.deepEqual(sends, ['other']);

    now += 20 * 60_000; // The healthy number's campaign gap elapses before the follow-up run.
    m.seed('gateway_brands/synthetic-brand', { followUp: { ...DEFAULT_STAGE_FOLLOW_UP, enabled: true,
      steps: DEFAULT_STAGE_FOLLOW_UP.steps.slice(0, 1) } });
    for (const session of ['held', 'other']) m.seed(`gateway_conversations/follow-${session}`, {
      brandId: 'synthetic-brand', channelNumberId: session, clientPhone: '201000000002',
      stageOverride: 'thinking', stageSource: 'moderator', lastMessageAt: now - 13 * 3_600_000,
      lastMessageDirection: 'outbound', [DUE_FIELD]: 0 });
    const followed: string[] = [], followSlots: string[] = [];
    const followDeps = () => ({ db: m.db, now, cairoHour: 13,
      claimSlot: async (p: { session: string; dailyCap: number; minGapMs: number }) => {
        followSlots.push(p.session); return claimNumberSendSlot({ ...p, kind: 'followup' });
      },
      sendText: async (session: string, _address: string, _text: string, guard?: () => Promise<void>) => {
        await guard?.(); followed.push(session); return 'synthetic-followup';
      }, saveOutbound: async () => undefined, isNumberDown: () => false });
    const heldFollow = await runStageFollowUps(followDeps());
    assert.equal(heldFollow.skipped.number_halted_after_failures, 1); assert.equal(heldFollow.sent, 1);
    assert.deepEqual(followed, ['other']); assert.deepEqual(followSlots, ['other']);
    const deferred = (await m.doc('gateway_conversations/follow-held').get()).data()!;
    assert.equal(deferred[DUE_FIELD], end); assert.equal(deferred.stageFollowUp, undefined, 'deferral preserves progress');

    now = end;
    await m.doc('gateway_campaigns/synthetic').update({ sessions: ['held'] });
    assert.equal((await resolveSessionsForLabels(['held'])).get('held')![0].live, true);
    const resumedRisk = await computeCampaignsRisk([campaign as unknown as Parameters<typeof computeCampaignsRisk>[0][number]]);
    assert(!resumedRisk.synthetic.numbers.find(n => n.label === 'held')!.flags.some(f => f.code === 'number_halted'));
    const resumedFollow = await runStageFollowUps(followDeps());
    assert.equal(resumedFollow.sent, 1, `the deferred follow-up resumes at endsAtMs: ${JSON.stringify(resumedFollow)}`);
    assert.deepEqual(followed, ['other', 'held']);
    assert.equal((await runCampaignTick()).sent, 1, 'the same pending campaign resumes at endsAtMs');
    assert.deepEqual(sends, ['other', 'held']);
  } finally {
    Date.now = realNow;
    for (const [id, original] of originals) { if (original) require.cache[id] = original; else delete require.cache[id]; }
  }
  console.log('PASS Sanad outreach hold: campaign audience/risk/tick, follow-ups, isolated sessions, AI replies and expiry');
}
void main().catch(error => { console.error(error); process.exitCode = 1; });
