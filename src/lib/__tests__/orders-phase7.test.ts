import assert from 'node:assert/strict';
import {
  orderSchema,
  totals,
  canTransition,
  transitions,
  isCrossSell,
  answersSnapshot,
  type Kind
} from '../orders/logic';
import { resolveRegistryBrand } from '../brands/registry';
const service = orderSchema.parse({
  brandId: 'promptmaster',
  customer: {
    name: 'سارة',
    phone: '010'
  },
  service: {
    packageName: 'شهر',
    email: 's@example.com'
  },
  password: 'SECRET',
  price: 999.99,
  firstPayment: {
    amount: 100,
    method: 'cash'
  }
});
assert.deepEqual(totals(service), {
  subtotal: 999.99,
  total: 999.99,
  deposit: 500
});
const product = orderSchema.parse({
  brandId: 'makkah-store',
  customer: {
    name: 'منى',
    phone: '011'
  },
  items: [
    {
      name: 'فستان',
      color: 'أزرق',
      size: 'M',
      qty: 2,
      unitPrice: 120.5
    }
  ],
  shippingFee: 30,
  discount: 10
});
assert.deepEqual(totals(product), {
  subtotal: 241,
  total: 261,
  deposit: 130.5
});
assert.equal(totals({
  ...product,
  deposit: 80
}).deposit, 80);
assert.equal(totals({
  ...product,
  deposit: 0
}).deposit, 0);
assert.throws(() => totals({
  ...product,
  discount: 999
}));
assert.throws(() => totals({
  ...product,
  deposit: 999
}));
assert.equal(resolveRegistryBrand('promptmaster').defaultDepositPercent, 50);
for (const kind of [
  'product', 'service'
] as Kind[]) {
  const states = [
    ...new Set([
      ...Object.keys(transitions[kind]), 'nonexistent'
    ])
  ];
  for (const from of states)
    for (const to of states) {
      const expected = transitions[kind][from]?.includes(to) || false;
      assert.equal(canTransition(kind, from, to, 'سبب'), expected, kind + ':' + from + '→' + to);
      if (expected && [
        'returned', 'cancelled', 'refunded'
      ].includes(to)) {
        assert.equal(canTransition(kind, from, to), false);
        assert.equal(canTransition(kind, from, to, '  '), false);
      }
    }
}
assert.equal(canTransition('product', 'ordered', 'delivered'), false);
assert.equal(canTransition('service', 'ordered', 'shipped'), false);
assert.equal(isCrossSell('promptmaster', {
  brandId: 'cveeez'
}), true);
assert.equal(isCrossSell('promptmaster', {
  brandId: 'promptmaster'
}, true), false);
assert.equal(isCrossSell('makkah-store'), false);
assert.equal(isCrossSell('makkah-store', undefined, true), true);
const answers = answersSnapshot(service);
assert.ok(answers.some(a => a.label === 'المحصّل' && a.value === '100'));
assert.ok(answers.some(a => a.label === 'الباقة' && a.value === 'شهر'));
assert.ok(!JSON.stringify(answers).includes('SECRET'));
assert.ok(answersSnapshot(product).some(a => a.label === 'الكمية' && a.value === '2'));
assert.ok(answersSnapshot(product).some(a => a.label === 'اللون' && a.value === 'أزرق'));
assert.equal(orderSchema.safeParse({
  ...product,
  items: []
}).success, false);
assert.equal(orderSchema.safeParse({
  ...service,
  password: undefined
}).success, false);
assert.equal(orderSchema.safeParse({
  ...service,
  service: {
    ...service.service,
    email: 'bad'
  }
}).success, false);
assert.equal(orderSchema.safeParse({
  ...product,
  items: [
    {
      name: 'x',
      qty: 0,
      unitPrice: 1
    }
  ]
}).success, false);
assert.equal(orderSchema.safeParse({
  ...service,
  firstPayment: {
    amount: -1,
    method: 'cash'
  }
}).success, false);
assert.equal(orderSchema.safeParse({
  ...service,
  firstPayment: {
    amount: 1,
    method: 'made-up'
  }
}).success, false);
assert.equal(orderSchema.safeParse({
  ...service,
  price: Infinity
}).success, false);
assert.equal(orderSchema.safeParse({
  ...service,
  firstPayment: {
    amount: 0.001,
    method: 'cash'
  }
}).success, false);
assert.equal(orderSchema.safeParse({
  ...service,
  items: product.items
}).success, false);
assert.ok(!('closerUid' in orderSchema.parse({
  ...service,
  closerUid: 'forged'
})));
console.log('  ✓ order status matrices, totals, deposits, cross-sell, snapshots, validation');
const { involvedUids, paymentTotals, verifyPayment, canChangeStatus, orderCycleBounds } = require('../orders/logic');
assert.deepEqual(involvedUids('closer', [
  'assistant', 'closer', 'assistant'
]), [
  'closer', 'assistant'
]);
const payments = [
  {
    id: 'a',
    amount: 10.1,
    verified: false
  }, {
    id: 'b',
    amount: 20.2,
    verified: true
  }
];
assert.deepEqual(paymentTotals(payments, 30.3), {
  collected: 30.3,
  collectedVerified: 20.2
});
assert.throws(() => paymentTotals(payments, 30.29), /المبلغ أكبر من المتبقي/);
assert.deepEqual(paymentTotals([], 0), {
  collected: 0,
  collectedVerified: 0
});
assert.throws(() => verifyPayment(payments, 'a', false, {}), /للمدير/);
assert.throws(() => verifyPayment(payments, 'missing', true, {}), /غير موجودة/);
const confirmed = verifyPayment(payments, 'a', true, {
  verifiedBy: 'owner',
  verifiedAt: 123
});
assert.deepEqual(paymentTotals(confirmed, 30.3), {
  collected: 30.3,
  collectedVerified: 30.3
});
assert.equal(payments[0].verified, false);
assert.deepEqual(verifyPayment(confirmed, 'a', true, {
  verifiedBy: 'other',
  verifiedAt: 999
}), confirmed);
for (const kind of [
  'product', 'service'
] as Kind[]) {
  for (const [from, destinations] of Object.entries(transitions[kind])) {
    for (const to of [
      ...Object.keys(transitions[kind]), 'unknown'
    ]) {
      const valid = destinations.includes(to);
      assert.equal(canChangeStatus(kind, from, to, {
        admin: true,
        closer: false,
        creator: false
      }), valid);
      assert.equal(canChangeStatus(kind, from, to, {
        admin: false,
        closer: true,
        creator: false
      }), valid && ![
        'cancelled', 'returned', 'refunded'
      ].includes(to));
      assert.equal(canChangeStatus(kind, from, to, {
        admin: false,
        closer: false,
        creator: true
      }), valid && from === 'ordered' && to === 'cancelled');
      assert.equal(canChangeStatus(kind, from, to, {
        admin: false,
        closer: false,
        creator: false
      }), false);
    }
  }
}
assert.equal(orderCycleBounds(null), null);
assert.throws(() => orderCycleBounds('2026-09'));
assert.throws(() => orderCycleBounds('2026-13'));
assert.equal(orderCycleBounds('2026-10').start.toISOString(), '2026-09-30T21:00:00.000Z');
assert.equal(orderCycleBounds('2026-10').end.toISOString(), '2026-11-08T22:00:00.000Z');
assert.equal(orderCycleBounds('2026-11').start.toISOString(), '2026-11-08T22:00:00.000Z');
assert.equal(orderCycleBounds('2026-11').end.toISOString(), '2026-12-08T22:00:00.000Z');
