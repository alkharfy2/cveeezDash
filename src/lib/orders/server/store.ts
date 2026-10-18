import { can } from '@/lib/access/capabilities';
import { shadowReceipt } from '@/lib/money/server/receipt';
import { orderPaymentReceipts } from '@/lib/money/server/order-receipts';
import { getBrandForm } from './form-store';
import { listCatalog } from './catalog-store';
import { validateCatalogSelection } from '../catalog';
import { cleanVariant, unitOf, variantImage, variantOptions } from '../attributes';
import { loadBrandAttributes } from './attributes-store';
import { validateCustomAnswers } from '../forms';
import { orderStock } from './inventory-store';
import { randomUUID } from 'node:crypto';
import { Timestamp, type Query } from 'firebase-admin/firestore';
import { NextResponse } from 'next/server';
import { z } from 'zod';
import { getAdminDb } from '@/lib/firebase-admin';
import type { Operator } from '@/lib/api-auth';
import { STAFF_ROLES } from '@/lib/api-auth';
import { recordAudit } from '@/lib/audit/audit-log';
import { getChannelById } from '@/lib/channel-config';
import { canAccessConversationBrand, conversationBrand } from '@/lib/whatsapp/brand-access';
import { registerSaleCore } from '@/lib/whatsapp/register-sale-core';
import { brandTracksStock } from '../../brands/registry';
import { getBrandRegistry, requireActiveBrand } from '../../brands/server';
import {
  createOrderSchema,
  totals,
  answersSnapshot,
  isCrossSell,
  canTransition,
  paymentSchema,
  roundMoney,
  involvedUids,
  paymentTotals,
  canChangeStatus,
  verifyPayment,
  type Kind
} from '../logic';
import { ApiError, assertBrand, assertBrandVia, brandUser, validId, cycleFilterBounds, clean, serialize, encodeCursor, decodeCursor } from './common';
export async function createOrder(raw: unknown, op: Operator) {
  const id = z.object({ brandId: z.string() }).parse(raw).brandId;
  const brand = await requireActiveBrand(id).catch(e => { throw new ApiError((e as Error).message, 409); });
  if (brand.features.registerSale === false) throw new ApiError('تسجيل البيع مغلق', 403);
  const resolve = () => brand;
  const o = createOrderSchema(resolve).parse(raw);
  const user = await brandUser(op);
  // The owner exception (brand taken away, their own customer) only for an order raised from that chat.
  const via = o.conversation ? { channel: o.conversation.channel, id: validId(o.conversation.id) } : undefined;
  await assertBrandVia(user, o.brandId, op.uid, via);
  const db = getAdminDb();
  for (const uid of [
    ...new Set(o.assistUids)
  ]) {
    validId(uid);
    const staff = (await db.collection('users').doc(uid).get()).data();
    if (!staff || staff.isActive === false || !STAFF_ROLES.includes(staff.role)) {
      throw new ApiError('المساعد يجب أن يكون موظفاً نشطاً');
    }
  }
  if (o.conversation) {
    const config = getChannelById(o.conversation.channel);
    if (!config || config.conversationsCollection !== o.conversation.collection) {
      throw new ApiError('قناة المحادثة غير صحيحة');
    }
    const conv = (await db.collection(config.conversationsCollection).doc(validId(o.conversation.id)).get()).data();
    if (!conv) {
      throw new ApiError('المحادثة غير موجودة', 404);
    }
    o.conversation.brandId = conversationBrand(o.conversation.channel, conv.brandId, await getBrandRegistry());
    if (!canAccessConversationBrand({ ...user, uid: op.uid }, o.conversation.brandId, conv)) throw new ApiError('ليس لديك صلاحية لهذا البراند', 403);
  }
  const form = await getBrandForm(o.brandId, op, undefined, via);
  const [catalog, template] = await Promise.all([listCatalog(o.brandId, op, false, via), brand.kind === 'product' ? loadBrandAttributes(o.brandId) : undefined]);
  try {
    if (form) {
      if (o.formVersion !== form.version) throw new Error('الفورم تغير، أعد فتح الطلب');
      validateCustomAnswers(o.customAnswers || {}, form);
    } else if (o.formVersion || Object.keys(o.customAnswers || {}).length) throw new Error('الفورم غير موجود');
    if (catalog.length || o.items?.some(i => i.catalogItemId) || o.serviceCatalogItemId) {
      const selected = o.items || [{ catalogItemId: o.serviceCatalogItemId, qty: 1, unitPrice: o.price! }];
      validateCatalogSelection(selected, catalog, o.discount, template);
      if (o.items) for (const item of o.items) {
        const model = catalog.find(c => c.id === item.catalogItemId)!;
        item.unitPrice = model.price;
        item.name = model.name;
        item.variant = cleanVariant(item.variant);
        // Snapshots: the order keeps its labels and unit if the template changes later.
        item.options = variantOptions(template!, item.variant);
        item.unit = unitOf(template!, model.unit).label;
        delete item.color; delete item.size;
        item.imageUrl = variantImage(template!, model, item.variant) || model.images[0];
      }
      if (o.service) {
        const model = catalog.find(c => c.id === o.serviceCatalogItemId)!;
        o.price = model.price;
        o.service.packageName = model.name;
      }
    }
    // Without a catalog nothing can vouch for variant snapshots; free-text colour/size stay as typed.
    else for (const item of o.items || []) { delete item.variant; delete item.options; delete item.unit; }
  } catch(e) { throw new ApiError((e as Error).message); }
  let amounts;
  try {
    amounts = totals(o, resolve);
  }
  catch (e) {
    throw new ApiError((e as Error).message);
  }
  const now = Timestamp.now();
  const payments = o.firstPayment ? [
    {
      ...clean(o.firstPayment),
      id: randomUUID(),
      amount: roundMoney(o.firstPayment.amount),
      by: op.uid,
      at: now,
      verified: can(op.access ?? op, 'payments.verify'),
      ...(can(op.access ?? op, 'payments.verify') ? {
        verifiedBy: op.uid,
        verifiedAt: now
      } : {})
    }
  ] : [];
  let collections;
  try {
    collections = paymentTotals(payments, amounts.total);
  }
  catch (e) {
    throw new ApiError((e as Error).message);
  }
  const ref = db.collection('orders').doc();
  const kind = brand.kind;
  const order = clean({
    brandId: o.brandId,
    kind,
    status: 'ordered',
    customer: o.customer,
    ...(kind === 'product' ? {
      trackStock: brandTracksStock(brand),
      items: o.items
    } : {
      service: o.service
    }),
    ...amounts,
    shippingFee: o.shippingFee,
    discount: o.discount,
    ...collections,
    conversation: o.conversation,
    closerUid: op.uid,
    closerName: op.name,
    assistUids: [
      ...new Set(o.assistUids)
    ],
    involvedUids: involvedUids(op.uid, o.assistUids),
    crossSell: isCrossSell(o.brandId, o.conversation),
    crossSellManual: !o.conversation ? o.crossSellManual : undefined,
    notes: o.notes || '',
    answersSnapshot: answersSnapshot(o, form || undefined, resolve),
    formVersion: form?.version || 1,
    customAnswers: o.customAnswers,
    serviceCatalogItemId: o.serviceCatalogItemId,
    createdBy: op.uid,
  });
  const persist = async (sale?: {
    id: string;
    data: Record<string, unknown>;
  }) => {
    await db.runTransaction(async batch => {
      const currentBrand = await batch.get(db.collection('gateway_brands').doc(o.brandId));
      if (currentBrand.data()?.status === 'stopped' || currentBrand.data()?.features?.registerSale === false) throw new ApiError('البراند موقوف أو تسجيل البيع مغلق', 409);
      batch.create(ref, {
        ...order,
        payments,
        createdAt: now,
        updatedAt: now,
        ...(sale ? {
          legacySaleId: sale.id
        } : {})
      });
      batch.create(ref.collection('events').doc(), {
        type: 'created',
        from: null,
        to: 'ordered',
        by: op.uid,
        at: now
      });
      if (o.firstPayment) {
        batch.create(ref.collection('events').doc(), {
          type: 'payment',
          from: 'ordered',
          to: 'ordered',
          amount: roundMoney(o.firstPayment.amount),
          by: op.uid,
          at: now
        });
      }
      if (kind === 'service') {
        batch.create(db.collection('service_credentials').doc(ref.id), {
          orderId: ref.id,
          email: o.service!.email,
          password: o.password,
          createdBy: op.uid,
          createdAt: now
        });
      } // ق55
      if (sale) {
        batch.create(db.collection('sales').doc(sale.id), sale.data);
      }
    });
    void Promise.allSettled(payments.map(payment => shadowReceipt(db, { source: 'order', sourceId: ref.id + '_' + payment.id, amount: payment.amount, allocatedAmount: payment.verified ? payment.amount : 0, target: { type: 'order', id: ref.id }, actor: op.uid, at: now.toDate(), payload: { method: payment.method }, method: payment.method })));
  };
  if (o.conversation) {
    const response = await registerSaleCore({
      json: async () => ({
        clientName: o.customer.name,
        clientPhone: o.customer.phone,
        conversationId: o.conversation!.id,
        channel: o.conversation!.channel,
        brandId: o.brandId,
        packageId: o.brandId,
        packageName: o.service?.packageName || o.items?.map(i => i.name).join('، '),
        originalPrice: amounts.subtotal,
        discount: o.discount,
        finalAmount: amounts.total,
        paymentStatus: order.collectedVerified >= amounts.total ? 'paid' : order.collectedVerified > 0 ? 'partial' : 'pending',
        paymentMethod: o.firstPayment?.method,
        notes: o.notes,
      })
    }, op, async (data) => {
      const sale = db.collection('sales').doc();
      await persist({
        id: sale.id,
        data
      });
      return sale;
    });
    if (!response.ok) {
      return response;
    }
  }
  else {
    await persist();
  }
  await recordAudit({
    action: 'orders.created',
    actorUid: op.uid,
    actorName: op.name,
    target: {
      collection: 'orders',
      id: ref.id
    },
    after: {
      status: 'ordered'
    }
  });
  return NextResponse.json({
    id: ref.id
  }, {
    status: 201
  });
}
export async function listOrders(params: URLSearchParams, op: Operator) {
  const user = await brandUser(op);
  let q: Query = getAdminDb().collection('orders');
  const brand = params.get('brand');
  if (brand) {
    assertBrand(user, brand);
    q = q.where('brandId', '==', brand);
  }
  if (!can(op.access ?? op, 'orders.manageStatus') || params.get('mine') === '1') {
    q = q.where('involvedUids', 'array-contains', op.uid);
  }
  if (params.get('status')) {
    q = q.where('status', '==', params.get('status'));
  }
  const range = cycleFilterBounds(params.get('cycle'));
  if (range) {
    q = q.where('createdAt', '>=', range.start).where('createdAt', '<', range.end);
  }
  q = q.orderBy('createdAt', 'desc').orderBy('__name__', 'desc');
  const cursor = params.get('cursor');
  if (cursor) {
    const { at, id } = decodeCursor(cursor);
    q = q.startAfter(at, id);
  }
  const snap = await q.limit(50).get();
  const rows = snap.docs.filter(d => {
    try {
      assertBrand(user, d.data().brandId);
      return true;
    }
    catch {
      return false;
    }
  }).map(d => ({
    id: d.id,
    ...serialize(d.data())
  }));
  const last = snap.docs.at(-1);
  return {
    orders: rows,
    nextCursor: snap.size === 50 && last ? encodeCursor(last.data().createdAt, last.id) : null
  };
}
async function readableOrder(id: string, op: Operator) {
  const ref = getAdminDb().collection('orders').doc(validId(id));
  const snap = await ref.get();
  const o = snap.data();
  if (!o) {
    throw new ApiError('الطلب غير موجود', 404);
  }
  assertBrand(await brandUser(op), o.brandId);
  if (!can(op.access ?? op, 'orders.manageStatus') && !o.involvedUids?.includes(op.uid)) {
    throw new ApiError('ليس لديك صلاحية', 403);
  }
  return {
    ref,
    o
  };
}
export async function getOrder(id: string, op: Operator) {
  const { ref, o } = await readableOrder(id, op);
  const events = await ref.collection('events').orderBy('at', 'asc').get();
  // The detail sheet shows who recorded/confirmed/changed what — names, not raw uids.
  const uids = [...new Set([
    o.createdBy, o.closerUid, ...(o.assistUids || []),
    ...(o.payments || []).flatMap((p: { by?: string; verifiedBy?: string }) => [p.by, p.verifiedBy]),
    ...events.docs.map(d => d.data().by)
  ].filter((u): u is string => typeof u === 'string' && /^[^/]{1,128}$/.test(u)))].slice(0, 50);
  const db = getAdminDb();
  const users = uids.length ? await db.getAll(...uids.map(u => db.collection('users').doc(u)), { fieldMask: ['name'] }) : [];
  return {
    id,
    ...serialize(o),
    names: Object.fromEntries(users.filter(d => d.get('name')).map(d => [d.id, String(d.get('name'))])),
    events: events.docs.map(d => ({
      id: d.id,
      ...serialize(d.data())
    }))
  };
}
const actionSchema = z.discriminatedUnion('action', [
  z.object({
    action: z.literal('status'),
    to: z.string(),
    reason: z.string().trim().max(4000).optional()
  }),
  paymentSchema.extend({
    action: z.literal('payment')
  }),
  z.object({
    action: z.literal('verify-payment'),
    paymentId: z.string().min(1).max(100)
  }),
  z.object({
    action: z.literal('approve-cross-sell')
  }),
]);
export async function updateOrder(id: string, raw: unknown, op: Operator) {
  const action = actionSchema.parse(raw);
  const { ref } = await readableOrder(id, op);
  const result = await getAdminDb().runTransaction(async (tx) => {
    const o = (await tx.get(ref)).data()!;
    const now = Timestamp.now();
    let patch: Record<string, unknown>;
    if (action.action === 'status') {
      if (!canChangeStatus(o.kind, o.status, action.to, {
        admin: can(op.access ?? op, 'orders.manageStatus'),
        creator: o.createdBy === op.uid,
        closer: o.closerUid === op.uid
      })) {
        throw new ApiError('ليس لديك صلاحية لتغيير الحالة', 403);
      }
      if (!canTransition(o.kind as Kind, o.status, action.to, action.reason)) {
        throw new ApiError('انتقال حالة غير مسموح أو السبب مطلوب');
      }
      const stockPatch = await orderStock(tx, o, ref.id, action.to, op);
      patch = {
        ...stockPatch,
        status: action.to,
        ...([
          'cancelled', 'refunded', 'returned'
        ].includes(action.to) ? {
          [action.to]: {
            by: op.uid,
            at: now,
            reason: action.reason
          }
        } : {})
      };
    }
    else if (action.action === 'payment') {
      if (!can(op.access ?? op, 'orders.manageStatus') && o.closerUid !== op.uid) {
        throw new ApiError('تسجيل الدفع للمدير أو القافل', 403);
      }
      const payment = {
        ...clean(paymentSchema.parse(action)),
        amount: roundMoney(action.amount),
        id: randomUUID(),
        at: now,
        by: op.uid,
        verified: can(op.access ?? op, 'payments.verify'),
        ...(can(op.access ?? op, 'payments.verify') ? {
          verifiedBy: op.uid,
          verifiedAt: now
        } : {})
      };
      const payments = [
        ...o.payments, payment
      ];
      try {
        patch = {
          payments,
          ...paymentTotals(payments, o.total)
        };
      }
      catch (e) {
        throw new ApiError((e as Error).message);
      }
    }
    else if (action.action === 'verify-payment') {
      if (!can(op.access ?? op, 'payments.verify')) {
        throw new ApiError('تأكيد الدفع للمدير فقط', 403);
      }
      const payment = o.payments.find((p: {
        id: string;
      }) => p.id === action.paymentId);
      if (!payment) {
        throw new ApiError('الدفعة غير موجودة', 404);
      }
      if (payment.verified) {
        return {
          before: {
            paymentId: action.paymentId,
            verified: true
          },
          after: {
            paymentId: action.paymentId,
            verified: true
          }
        };
      }
      const payments = verifyPayment(o.payments, action.paymentId, true, {
        verifiedBy: op.uid,
        verifiedAt: now
      });
      patch = {
        payments,
        ...paymentTotals(payments, o.total)
      };
    }
    else {
      if (!can(op.access ?? op, 'orders.approve')) {
        throw new ApiError('الموافقة للمدير فقط', 403);
      }
      if (o.conversation || !o.crossSellManual?.requested || o.crossSellManual.approvedBy) {
        throw new ApiError('لا يوجد طلب بيع متبادل للموافقة');
      }
      patch = {
        crossSell: true,
        crossSellManual: {
          requested: true,
          approvedBy: op.uid,
          approvedAt: now
        }
      };
    }
    tx.update(ref, {
      ...patch,
      updatedAt: now
    });
    tx.create(ref.collection('events').doc(), {
      type: action.action,
      from: o.status,
      to: patch.status || o.status,
      by: op.uid,
      at: now,
      ...('reason' in action && action.reason ? {
        reason: action.reason
      } : {}),
      ...(action.action === 'verify-payment' ? {
        paymentId: action.paymentId
      } : {}),
      ...(action.action === 'payment' ? {
        amount: roundMoney(action.amount)
      } : {})
    });
    return {
      ledgerReceipts: orderPaymentReceipts(id, o.payments, (patch.payments as typeof o.payments | undefined) ?? o.payments, op.uid, now.toDate()),
      before: {
        status: o.status,
        collected: o.collected,
        collectedVerified: o.collectedVerified,
        crossSell: o.crossSell
      },
      after: {
        status: patch.status || o.status,
        collected: patch.collected ?? o.collected,
        collectedVerified: patch.collectedVerified ?? o.collectedVerified,
        crossSell: patch.crossSell ?? o.crossSell
      }
    };
  });
  if ('ledgerReceipts' in result) void Promise.allSettled((result.ledgerReceipts || []).map(receipt => shadowReceipt(getAdminDb(), receipt)));
  await recordAudit({
    action: 'orders.' + action.action,
    actorUid: op.uid,
    actorName: op.name,
    target: {
      collection: 'orders',
      id
    },
    before: result.before,
    after: result.after,
    reason: 'reason' in action ? action.reason : undefined
  });
  return {
    ok: true
  };
}
export async function credentials(id: string, op: Operator, deps = {
  readOrder: readableOrder,
  db: getAdminDb,
  audit: recordAudit,
}) {
  const { o } = await deps.readOrder(id, op);
  if (op.role !== 'admin' && o.createdBy !== op.uid) {
    throw new ApiError('بيانات الدخول للمدير أو المنشئ فقط', 403);
  }
  const data = (await deps.db().collection('service_credentials').doc(id).get()).data();
  if (!data) {
    throw new ApiError('لا توجد بيانات دخول', 404);
  }
  await deps.audit({
    action: 'orders.credentials.read',
    actorUid: op.uid,
    actorName: op.name,
    target: {
      collection: 'orders',
      id
    }
  });
  return {
    email: data.email,
    password: data.password
  };
}
