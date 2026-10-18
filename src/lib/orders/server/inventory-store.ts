import { z } from 'zod';
import { randomUUID } from 'node:crypto';
import { Timestamp, type Transaction, type Firestore } from 'firebase-admin/firestore';
import { getAdminDb } from '@/lib/firebase-admin';
import type { Operator } from '@/lib/api-auth';
import { applyStockDelta, inventoryId, legacyVariant, nextExpiry, receiveStock, restoreStock, stockLines, stockAction, takeStock, type Batch, type StockLine } from '../inventory';
import { expiryAttribute, liveAttributes, qtyError, unitOf, validateValues, validateVariant, variantKey, variantOptions } from '../attributes';
import { normalizeCatalogItem } from '../catalog';
import { ApiError, serialize, validId } from './common';
import { brandAccess } from './brand-common';
import { loadBrandAttributes } from './attributes-store';
export async function listInventory(brand: string, op: Operator, low = false) {
  await brandAccess(brand, op);
  let query = getAdminDb().collection('inventory').where('brandId', '==', brand);
  if (low) query = query.where('qty', '<=', 5).orderBy('qty', 'asc');
  const snap = await query.get();
  return snap.docs.map(d => ({ id: d.id, ...serialize(d.data()) }));
}
export const adjustmentSchema = z.object({
  itemId: z.string().min(1),
  variant: z.record(z.string().max(100)).default({}),
  delta: z.number().finite().refine(n => n !== 0, 'الكمية لازم تكون غير صفر'),
  reason: z.enum(['restock', 'adjust']),
  /** Batch property values of a delivery (positive delta). */
  batch: z.record(z.string().max(2000)).default({}),
  /** Take a negative adjustment from this batch instead of earliest-expiry first. */
  batchId: z.string().max(60).optional(),
  note: z.string().trim().min(1, 'السبب مطلوب').max(2000)
});
export async function adjustInventory(brand: string, raw: unknown, op: Operator) {
  await brandAccess(brand, op, 'inventory.manage');
  const a = adjustmentSchema.parse(raw);
  if (a.reason === 'restock' && a.delta < 0) throw new ApiError('التوريد يجب أن يكون موجباً');
  const template = await loadBrandAttributes(brand);
  const db = getAdminDb();
  await db.runTransaction(async tx => {
    const raw = (await tx.get(db.collection('brand_catalog').doc(brand).collection('items').doc(validId(a.itemId)))).data();
    if (!raw || raw.kind !== 'product' || raw.archivedAt) throw new ApiError('صنف مخزون غير صحيح');
    const model = normalizeCatalogItem(raw);
    const unit = unitOf(template, model.unit);
    let variant, values;
    try {
      variant = validateVariant(template, model, a.variant);
      const error = qtyError(Math.abs(a.delta), unit.decimals);
      if (error) throw new Error(error);
      values = a.delta > 0 ? validateValues(liveAttributes(template, 'batch'), a.batch, a.reason === 'restock') : {};
    } catch (e) { throw new ApiError((e as Error).message); }
    const ref = db.collection('inventory').doc(validId(inventoryId(brand, a.itemId, variant)));
    const old = (await tx.get(ref)).data();
    const total = old?.qty || 0;
    const at = Timestamp.now();
    let qty: number, batches: Batch[], taken: Batch[] = [];
    try {
      if (a.delta > 0) {
        const expiry = expiryAttribute(template);
        batches = receiveStock(old?.batches || [], a.delta, values, expiry && values[expiry.id], at.toMillis(), () => randomUUID().slice(0, 8));
      } else ({ batches, taken } = takeStock(total, old?.batches || [], -a.delta, a.batchId));
      qty = applyStockDelta(total, a.delta);
    } catch (e) { throw new ApiError((e as Error).message); }
    tx.set(ref, { brandId: brand, itemId: a.itemId, itemName: model.name, unit: unit.label, variant, variantKey: variantKey(variant), options: variantOptions(template, variant), qty, batches, nextExpiry: nextExpiry(batches), updatedAt: at, updatedBy: op.uid });
    tx.create(db.collection('inventory_movements').doc(), { brandId: brand, itemId: a.itemId, variant, delta: a.delta, reason: a.reason, note: a.note, ...(Object.keys(values).length ? { batch: values } : {}), ...(taken.length ? { batches: taken } : {}), by: op.uid, at });
  });
  return { ok: true };
}
export async function orderStock(tx: Transaction, order: any, orderId: string, to: string, op: Operator, dependencies: { db: Firestore; at: Timestamp } = { db: getAdminDb(), at: Timestamp.now() }) {
  const reason = stockAction(to, !!order.stockApplied, !!order.stockRestored);
  if (!reason || order.kind !== 'product' || order.trackStock === false) return {};
  const lines: StockLine[] = reason === 'order' ? stockLines(order.items || []) : order.stockLines || [];
  const db = dependencies.db;
  // Read every variant before making any writes (Firestore transaction requirement).
  const changes = [];
  for (const line of lines) {
    const variant = legacyVariant(line as StockLine & { color?: string; size?: string });
    const ref = db.collection('inventory').doc(validId(inventoryId(order.brandId, line.itemId, variant)));
    const old = (await tx.get(ref)).data();
    const delta = line.qty * (reason === 'order' ? -1 : 1);
    let qty, batches: Batch[], taken = line.taken || [];
    try {
      if (reason === 'order') ({ batches, taken } = takeStock(old?.qty || 0, old?.batches || [], line.qty));
      else batches = restoreStock(old?.batches || [], taken);
      qty = applyStockDelta(old?.qty || 0, delta);
    } catch(e) { throw new ApiError((e as Error).message); }
    changes.push({ ref, line: { itemId: line.itemId, variant, qty: line.qty, taken }, delta, qty, batches });
  }
  const at = dependencies.at;
  for (const {ref, line, delta, qty, batches} of changes) {
    // merge: keep the row's item name / unit / labels written by the last adjustment.
    tx.set(ref, { brandId: order.brandId, itemId: line.itemId, variant: line.variant, variantKey: variantKey(line.variant), qty, batches, nextExpiry: nextExpiry(batches), updatedAt: at, updatedBy: op.uid }, { merge: true });
    tx.create(db.collection('inventory_movements').doc(), { brandId: order.brandId, itemId: line.itemId, variant: line.variant, delta, reason, orderId, ...(line.taken.length ? { batches: line.taken } : {}), by: op.uid, at });
  }
  return reason === 'order' ? { stockApplied: true, stockRestored: false, stockLines: changes.map(c => c.line) } : { stockRestored: true };
}
