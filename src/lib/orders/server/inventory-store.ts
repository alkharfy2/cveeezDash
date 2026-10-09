import { z } from 'zod';
import { Timestamp, type Transaction, type Firestore } from 'firebase-admin/firestore';
import { getAdminDb } from '@/lib/firebase-admin';
import type { Operator } from '@/lib/api-auth';
import { applyStockDelta, inventoryId, stockLines, stockAction, type StockLine } from '../inventory';
import { ApiError, serialize, validId } from './common';
import { brandAccess } from './brand-common';
export async function listInventory(brand: string, op: Operator, low = false) {
  await brandAccess(brand, op);
  let query = getAdminDb().collection('inventory').where('brandId', '==', brand);
  if (low) query = query.where('qty', '<=', 5).orderBy('qty', 'asc');
  const snap = await query.get();
  return snap.docs.map(d => ({ id: d.id, ...serialize(d.data()) }));
}
export const adjustmentSchema = z.object({ itemId: z.string().min(1), color: z.string().max(100).default(''), size: z.string().max(100).default(''), delta: z.number().int().refine(n => n !== 0), reason: z.enum(['restock', 'adjust']), note: z.string().trim().min(1, 'السبب مطلوب').max(2000) });
export async function adjustInventory(brand: string, raw: unknown, op: Operator) {
  await brandAccess(brand, op, 'inventory.manage');
  const a = adjustmentSchema.parse(raw);
  if (a.reason === 'restock' && a.delta < 0) throw new ApiError('التوريد يجب أن يكون موجباً');
  const db = getAdminDb();
  const ref = db.collection('inventory').doc(validId(inventoryId(brand, a.itemId, a.color, a.size)));
  await db.runTransaction(async tx => {
    const model = (await tx.get(db.collection('brand_catalog').doc(brand).collection('items').doc(validId(a.itemId)))).data();
    const old = (await tx.get(ref)).data();
    if (!model || model.kind !== 'product') throw new ApiError('صنف مخزون غير صحيح');
    if ((model.colors.length ? !model.colors.includes(a.color) : !!a.color) || (model.sizes.length ? !model.sizes.includes(a.size) : !!a.size)) throw new ApiError('اللون أو المقاس غير صحيح');
    let qty;
    try { qty = applyStockDelta(old?.qty || 0, a.delta); } catch(e) { throw new ApiError((e as Error).message); }
    const at = Timestamp.now();
    tx.set(ref, { brandId: brand, itemId: a.itemId, color: a.color, size: a.size, qty, updatedAt: at, updatedBy: op.uid });
    tx.create(db.collection('inventory_movements').doc(), { ...a, brandId: brand, by: op.uid, at });
  });
  return { ok: true };
}
export async function orderStock(tx: Transaction, order: any, orderId: string, to: string, op: Operator, dependencies: { db: Firestore; at: Timestamp } = { db: getAdminDb(), at: Timestamp.now() }) {
  const reason = stockAction(to, !!order.stockApplied, !!order.stockRestored);
  if (!reason || order.kind !== 'product') return {};
  const lines: StockLine[] = reason === 'order' ? stockLines(order.items || []) : order.stockLines || [];
  const db = dependencies.db;
  // Read every variant before making any writes (Firestore transaction requirement).
  const changes = [];
  for (const line of lines) {
    const ref = db.collection('inventory').doc(validId(inventoryId(order.brandId, line.itemId, line.color, line.size)));
    const old = (await tx.get(ref)).data();
    const delta = line.qty * (reason === 'order' ? -1 : 1);
    let qty;
    try { qty = applyStockDelta(old?.qty || 0, delta); } catch(e) { throw new ApiError((e as Error).message); }
    changes.push({ ref, line, delta, qty });
  }
  const at = dependencies.at;
  for (const {ref, line, delta, qty} of changes) {
    tx.set(ref, { brandId: order.brandId, itemId: line.itemId, color: line.color, size: line.size, qty, updatedAt: at, updatedBy: op.uid });
    tx.create(db.collection('inventory_movements').doc(), { brandId: order.brandId, itemId: line.itemId, color: line.color, size: line.size, delta, reason, orderId, by: op.uid, at });
  }
  return reason === 'order' ? { stockApplied: true, stockRestored: false, stockLines: lines } : { stockRestored: true };
}
