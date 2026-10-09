import { can } from '@/lib/access/capabilities';
import { Timestamp, type Query } from 'firebase-admin/firestore';
import { getAdminDb } from '@/lib/firebase-admin';
import type { Operator } from '@/lib/api-auth';
import { recordAudit } from '@/lib/audit/audit-log';
import {
  contactSchema,
  entityKey,
  duplicateOwner,
  prActionSchema,
  validContactDate,
  CONTACT_DATE_ERROR
} from '../logic';
import { ApiError, validId, cycleFilterBounds, clean, serialize, encodeCursor, decodeCursor } from '@/lib/orders/server/common';
// ق18: an entity lock serializes contact creation and approval to prevent races.
function entityRef(key: string) {
  return getAdminDb().collection('pr_entity_locks').doc(Buffer.from(key).toString('base64url'));
}
export async function createContact(raw: unknown, op: Operator) {
  const c = contactSchema.parse(raw);
  if (!validContactDate(Date.parse(c.contactedAt))) {
    throw new ApiError(CONTACT_DATE_ERROR);
  }
  const key = entityKey(c.entityName);
  if (!key || Buffer.byteLength(key) > 900) {
    throw new ApiError('اسم الجهة غير صحيح أو طويل جداً');
  }
  const ref = getAdminDb().collection('pr_contacts').doc();
  const lock = entityRef(key);
  await getAdminDb().runTransaction(async (tx) => {
    const owner = (await tx.get(lock)).data();
    const approved = await tx.get(getAdminDb().collection('pr_contacts').where('entityKey', '==', key).where('agreement.status', '==', 'approved'));
    const conflict = duplicateOwner(approved.docs.map(d => d.data() as {
      createdBy: string;
      createdByName: string;
      agreement: {
        status: string;
      };
    }), op.uid);
    if (conflict || (owner?.ownerUid && owner.ownerUid !== op.uid)) {
      throw new ApiError('الجهة لديها اتفاق مع ' + (conflict || owner?.ownerName), 409);
    }
    tx.set(lock, {
      touchedAt: Timestamp.now()
    }, {
      merge: true
    });
    tx.create(ref, {
      ...clean(c),
      entityKey: key,
      contactedAt: Timestamp.fromDate(new Date(c.contactedAt)),
      createdBy: op.uid,
      createdByName: op.name,
      createdAt: Timestamp.now()
    });
  });
  await recordAudit({
    action: 'pr.created',
    actorUid: op.uid,
    actorName: op.name,
    target: {
      collection: 'pr_contacts',
      id: ref.id
    }
  });
  return {
    id: ref.id
  };
}
export async function listContacts(params: URLSearchParams, op: Operator) {
  let q: Query = getAdminDb().collection('pr_contacts');
  if (!can(op.access ?? op, 'pr.approve') || params.get('mine') === '1') {
    q = q.where('createdBy', '==', op.uid);
  }
  if (params.get('pending') === '1') {
    if (!can(op.access ?? op, 'pr.approve')) {
      throw new ApiError('قائمة الاتفاقيات للمدير فقط', 403);
    }
    q = q.where('agreement.status', '==', 'pending');
  }
  const range = cycleFilterBounds(params.get('cycle'));
  if (range) {
    q = q.where('contactedAt', '>=', range.start).where('contactedAt', '<', range.end);
  }
  const field = params.get('pending') === '1' && !range ? 'createdAt' : 'contactedAt';
  q = q.orderBy(field, 'desc').orderBy('__name__', 'desc');
  const cursor = params.get('cursor');
  if (cursor) {
    const { at, id } = decodeCursor(cursor);
    q = q.startAfter(at, id);
  }
  const snap = await q.limit(50).get();
  const last = snap.docs.at(-1);
  return {
    contacts: snap.docs.map(d => ({
      id: d.id,
      ...serialize(d.data())
    })),
    nextCursor: snap.size === 50 && last ? encodeCursor(last.data()[field], last.id) : null
  };
}
export async function updateContact(id: string, raw: unknown, op: Operator) {
  const action = prActionSchema.parse(raw);
  const ref = getAdminDb().collection('pr_contacts').doc(validId(id));
  const outcome = await getAdminDb().runTransaction(async (tx) => {
    const c = (await tx.get(ref)).data();
    if (!c) {
      throw new ApiError('التواصل غير موجود', 404);
    }
    const now = Timestamp.now();
    let agreement;
    if (action.action === 'request-agreement') {
      if (c.createdBy !== op.uid) {
        throw new ApiError('طلب الاتفاق للمنشئ فقط', 403);
      }
      if (c.agreement && c.agreement.status !== 'rejected') {
        throw new ApiError('الاتفاق مسجل بالفعل');
      }
      agreement = {
        status: 'pending',
        details: action.details,
        ...(action.accountData ? {
          accountData: action.accountData
        } : {}),
        requestedAt: now
      };
    }
    else {
      if (!can(op.access ?? op, 'pr.approve')) {
        throw new ApiError('الموافقة للمدير فقط', 403);
      }
      if (c.agreement?.status !== 'pending') {
        throw new ApiError('الاتفاق ليس في انتظار القرار');
      }
      if (action.decision === 'approved') {
        const lock = entityRef(c.entityKey);
        const owner = (await tx.get(lock)).data();
        const approved = await tx.get(
          getAdminDb().collection('pr_contacts').where('entityKey', '==', c.entityKey).where('agreement.status', '==', 'approved'));
        const conflict = duplicateOwner(approved.docs.map(d => d.data() as {
          createdBy: string;
          createdByName: string;
          agreement: {
            status: string;
          };
        }), c.createdBy);
        if (conflict || (owner?.ownerUid && owner.ownerUid !== c.createdBy)) {
          throw new ApiError('الجهة لديها اتفاق مع ' + (conflict || owner?.ownerName), 409);
        }
        tx.set(lock, {
          ownerUid: c.createdBy,
          ownerName: c.createdByName,
          touchedAt: now
        }, {
          merge: true
        });
      }
      agreement = {
        ...c.agreement,
        status: action.decision,
        decidedBy: op.uid,
        decidedAt: now,
        ...(action.reason ? {
          reason: action.reason
        } : {})
      };
    }
    tx.update(ref, {
      agreement,
      ...(action.action === 'request-agreement' && c.agreement ? {
        agreementHistory: [
          ...(c.agreementHistory || []), c.agreement
        ]
      } : {})
    });
    return {
      before: {
        status: c.agreement?.status || null
      },
      after: {
        status: agreement.status
      }
    };
  });
  await recordAudit({
    action: 'pr.' + action.action,
    actorUid: op.uid,
    actorName: op.name,
    target: {
      collection: 'pr_contacts',
      id
    },
    ...outcome,
    reason: 'reason' in action ? action.reason : undefined
  });
  return {
    ok: true
  };
}
