import './sanad-test-guard';
import assert from 'node:assert/strict';
import { summarizeFunnel, FUNNEL_REPORT_STEPS } from '../sanad/funnel/report';
import type { FunnelEventName } from '../sanad/funnel/types';
import { sanadLog } from '../sanad/redact';

const events: { convId: string; name: FunnelEventName; atMs: number }[] = [];
const add = (convId: string, name: FunnelEventName, atMs: number) => events.push({ convId, name, atMs });
// Three complete journeys, deliberately far apart: each gap must use its own start event.
for (const [index, cvGap] of [10, 30, 20].entries()) {
  const id = `c${index}`, base = index * 1_000_000;
  add(id, 'started', base); add(id, 'started', base + 1);
  add(id, 'consent_granted', base + 100); add(id, 'consent_granted', base + 105);
  add(id, 'cv_received', base + 100 + cvGap); add(id, 'cv_received', base + 200);
  add(id, 'card_shown', base + 100 + cvGap + 40 + index * 10);
  add(id, 'card_shown', base + 1000);
  add(id, 'card_confirmed', base + 2000);
  if (index < 2) {
    add(id, index === 0 ? 'preview_shown' : 'preview_none', base + 2000 + (index + 1) * 300_000);
  }
}
add('c0', 'preview_none', 400_000); // First preview is shown, not this later no-results event.
add('c0', 'subscribe_requested', 302_500); add('c0', 'subscribe_requested', 302_900);
add('c0', 'activated', 303_000);
add('c1', 'subscribe_requested', 1_700_000); add('c1', 'activated', 1_700_700);
add('c0', 'routed_cv', 2); add('c0', 'routed_cv', 3);
add('c1', 'routed_job', 1_000_002);
add('c2', 'preview_used_before', 2_003_000);
add('c2', 'consent_refused', 2_004_000); add('c2', 'erased', 2_005_000); add('c2', 'stopped', 2_006_000);
add('c0', 'onboarding_done', 304_000); add('c1', 'ad_lead', 1_000_003);
add('c0', 'renewed', 400_000); add('c0', 'renewed', 500_000); add('c1', 'expired', 1_900_000);
const summary = summarizeFunnel(events.reverse()); // Input order has no effect.
assert.deepEqual(summary.counts, {
  started: 3, ad_lead: 1, routed_job: 1, routed_cv: 1, consent_granted: 3, consent_refused: 1,
  cv_received: 3, card_shown: 3, card_confirmed: 3, preview_shown: 1, preview_none: 2,
  preview_used_before: 1, subscribe_requested: 2, activated: 2, renewed: 1, expired: 1, onboarding_done: 1, interview_answer_failed: 0, erased: 1, stopped: 1,
});
assert.equal(summary.counts.started, 3);
assert.equal(summary.counts.cv_received, 3);
assert.equal(summary.counts.card_shown, 3);
assert.equal(summary.counts.routed_cv, 1);
assert.equal(summary.counts.consent_refused, 1);
assert.equal(summary.counts.preview_used_before, 1);
assert.equal(summary.counts.erased, 1); assert.equal(summary.counts.stopped, 1);
assert.equal(summary.counts.onboarding_done, 1); assert.equal(summary.counts.ad_lead, 1);
assert.deepEqual(summary.mediansMs, { consentToCv: 20, cvToCard: 50, cardToPreview: 450_000,
  previewToSubscribe: 500, subscribeToActivation: 600 });
assert.equal(summary.previewWithin5Min, 1 / 3, 'denominator includes confirmed conversations without any preview');
assert.equal(summary.cvRouteShare, 1 / 3);
const empty = summarizeFunnel([]);
assert.deepEqual(empty.counts, Object.fromEntries(FUNNEL_REPORT_STEPS.map(step => [step, 0])));
assert.deepEqual(empty.mediansMs, { consentToCv: null, cvToCard: null, cardToPreview: null,
  previewToSubscribe: null, subscribeToActivation: null });
assert.equal(empty.previewWithin5Min, null); assert.equal(empty.cvRouteShare, null);
assert.equal(summarizeFunnel([{ convId: 'x', name: 'cv_received', atMs: 1 },
  { convId: 'x', name: 'consent_granted', atMs: 2 }]).mediansMs.consentToCv, null);
sanadLog.info('test', 'Passed distinct funnel counts, independent clocks, medians and shares');
