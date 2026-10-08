import assert from 'node:assert/strict';
import { entityKey, duplicateOwner, contactSchema, prActionSchema } from '../pr/logic';
import { prEvidence } from '../pr/kpis';
assert.equal(entityKey('  أكاديمية   الإيمان  '), entityKey('اكاديميه الايمان'));
assert.equal(entityKey('مَرْكَز الـهُدَى'), entityKey('مركز الهدي'));
assert.equal(entityKey('  ABC  School \n Cairo '), 'abc school cairo');
assert.equal(entityKey('آمال ٱلجامعة'), entityKey('امال الجامعه'));
const approved = {
  createdBy: 'a',
  createdByName: 'أمينة',
  agreement: {
    status: 'approved'
  }
};
assert.equal(duplicateOwner([
  approved
], 'b'), 'أمينة');
assert.equal(duplicateOwner([
  approved
], 'a'), undefined);
assert.equal(duplicateOwner([
  {
    ...approved,
    agreement: {
      status: 'pending'
    }
  }
], 'b'), undefined);
assert.equal(duplicateOwner([
  {
    ...approved,
    agreement: {
      status: 'rejected'
    }
  }
], 'b'), undefined);
assert.equal(duplicateOwner([], 'a'), undefined);
assert.equal(contactSchema.safeParse({
  entityName: '',
  entityType: 'company',
  channel: 'call',
  contactedAt: '2026-10-05T10:00:00Z'
}).success, false);
assert.equal(prActionSchema.safeParse({
  action: 'decide',
  decision: 'maybe'
}).success, false);
assert.equal(prActionSchema.safeParse({
  action: 'request-agreement',
  details: '  '
}).success, false);
const contacts = [
  {
    entityKey: 'one',
    createdBy: 'a',
    contactedAt: '2026-10-05T10:00:00Z',
    agreement: {
      status: 'approved',
      decidedAt: '2026-11-01T00:00:00Z'
    }
  },
  {
    entityKey: 'one',
    createdBy: 'a',
    contactedAt: '2026-10-06T10:00:00Z'
  },
  {
    entityKey: 'two',
    createdBy: 'a',
    contactedAt: '2026-09-30T10:00:00Z',
    agreement: {
      status: 'approved',
      decidedAt: '2026-10-08T00:00:00Z'
    }
  },
  {
    entityKey: 'three',
    createdBy: 'b',
    contactedAt: '2026-10-06T10:00:00Z',
    agreement: {
      status: 'approved',
      decidedAt: '2026-10-08T00:00:00Z'
    }
  },
];
assert.deepEqual(prEvidence(contacts, 'a', '2026-10-01T00:00:00Z', '2026-11-01T00:00:00Z'), {
  agreements: 1,
  entitiesContacted: 1
});
console.log('  ✓ Arabic normalization, PR duplicate decisions, validation, cycle evidence');
const { contactDateBounds, validContactDate } = require('../pr/logic');
const epoch = Date.parse('2026-09-30T21:00:00Z');
const earlyNow = Date.parse('2026-10-08T12:00:00Z');
assert.equal(contactDateBounds(earlyNow).min, epoch);
assert.equal(validContactDate(epoch, earlyNow), true);
assert.equal(validContactDate(epoch - 1, earlyNow), false);
const now = Date.parse('2026-11-01T12:00:00Z');
const bounds = contactDateBounds(now);
assert.equal(bounds.min, now - 10 * 86400000);
assert.equal(bounds.max, now + 600000);
for (const at of [
  bounds.min, now, bounds.max
]) {
  assert.equal(validContactDate(at, now), true);
}
for (const at of [
  bounds.min - 1, bounds.max + 1, NaN, Infinity
]) {
  assert.equal(validContactDate(at, now), false);
}
