import assert from 'node:assert/strict';
import {
  averageModeratorMedianMinutes, isMeasuredNumber, measuredPercent,
  measuredResponseSeconds, percentLabel, responseLabel, responseMinutes,
} from '../moderator-metric-display';
import { REVIEW_CHANNELS, REVIEW_STATUSES } from '../quality/review-contract';
import {
  displayReviewScore, REVIEW_CHANNEL_LABELS, REVIEW_STATUS_LABELS,
  reviewConversationHref, reviewPurchaseLabel,
} from '../quality/review-display';

let passed = 0;
function test(name: string, run: () => void) { run(); passed++; console.log(`  ✓ ${name}`); }

test('missing and corrupt reply samples remain unknown, including a legacy zero', () => {
  for (const samples of [0, -1, NaN, Infinity]) {
    assert.equal(measuredResponseSeconds(0, samples), null);
    assert.equal(responseLabel(0, samples), 'غير متاح');
    assert.equal(responseMinutes(0, samples), null);
  }
  for (const seconds of [-1, NaN, Infinity]) assert.equal(measuredResponseSeconds(seconds, 1), null);
});

test('true zero and sub-minute replies survive charts and remain measured', () => {
  assert.equal(measuredResponseSeconds(0, 3), 0);
  assert.equal(responseLabel(0, 3), '≈0 ث');
  assert.equal(responseMinutes(20, 2), 1 / 3);
  assert.equal(responseLabel(20, 2), '≈20 ث');
  assert.deepEqual([null, undefined, NaN, Infinity, 0, 20 / 60, 10].filter(isMeasuredNumber), [0, 20 / 60, 10]);
});

test('no denominator means unavailable rather than a measured zero percent', () => {
  assert.equal(measuredPercent(0, 0), null);
  assert.equal(percentLabel(0, 0), 'غير متاح');
  assert.equal(measuredPercent(0, 12), 0);
  assert.equal(percentLabel(0, 12), '0%');
  assert.equal(measuredPercent(1, 3), 33);
  assert.equal(measuredPercent(-1, 3), null);
  assert.equal(measuredPercent(1, Infinity), null);
});

test('peer comparison includes measured zero and excludes unknown rather than claiming pooled median', () => {
  assert.equal(averageModeratorMedianMinutes([]), null);
  assert.equal(averageModeratorMedianMinutes([{ medianResponseSec: 0, responseSamples: 0 }]), null);
  assert.equal(averageModeratorMedianMinutes([
    { medianResponseSec: 0, responseSamples: 1 },
    { medianResponseSec: 60, responseSamples: 100 },
    { medianResponseSec: 0, responseSamples: 0 },
  ]), 0.5);
});

test('pending, failed and unanswerable conversations cannot be painted as numeric zero', () => {
  for (const status of REVIEW_STATUSES.filter((status) => status !== 'scored')) {
    assert.equal(displayReviewScore(status, 0), null);
    assert.equal(displayReviewScore(status, 100), null);
    assert.ok(REVIEW_STATUS_LABELS[status]);
  }
  for (const value of [null, undefined, '', '100', NaN, Infinity, -1, 101]) assert.equal(displayReviewScore('scored', value), null);
  assert.equal(displayReviewScore('scored', 0), 0);
  assert.equal(displayReviewScore('scored', 100), 100);
});

test('review links select the actual channel and preserve special conversation identifiers', () => {
  const expected = ['cveeez', 'promptmaster', 'gateway', 'messenger'];
  REVIEW_CHANNELS.forEach((channel, index) => {
    const url = new URL(reviewConversationHref(channel, 'id/معاينة?&x=1'), 'https://example.test');
    assert.equal(url.pathname, '/dashboard/whatsapp');
    assert.equal(url.searchParams.get('channel'), expected[index]);
    assert.equal(url.searchParams.get('conversation'), 'id/معاينة?&x=1');
    assert.ok(REVIEW_CHANNEL_LABELS[channel]);
  });
});

test('unreviewed purchase evidence is distinct from verified purchase or absence of purchase proof', () => {
  assert.equal(reviewPurchaseLabel(null), 'لم تُراجع نتيجة الشراء');
  assert.equal(reviewPurchaseLabel(undefined), 'لم تُراجع نتيجة الشراء');
  assert.equal(reviewPurchaseLabel(false), 'لا يوجد شراء مثبت');
  assert.equal(reviewPurchaseLabel(true), 'شراء مثبت');
});

console.log(`${passed} moderator/quality display groups passed`);
