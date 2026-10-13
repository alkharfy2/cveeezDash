import { z } from 'zod';
import { cleanVariant, roundQty, variantKey, type Variant } from './attributes';
export const inventoryMovementSchema = z.object({
  brandId: z.string().min(1), itemId: z.string().min(1), variant: z.record(z.string()),
  delta: z.number().finite().refine(n => n !== 0), reason: z.enum(['order', 'return', 'restock', 'adjust', 'cancel']),
  orderId: z.string().optional(), by: z.string().min(1), at: z.unknown()
});
export function applyStockDelta(currentQty: number, delta: number) {
  if (!Number.isFinite(currentQty) || !Number.isFinite(delta)) throw new Error('كمية المخزون غير صحيحة');
  const next = roundQty(currentQty + delta);
  if (next < 0) throw new Error('رصيد المخزون لا يكفي');
  return next;
}
// Escape separators so variants cannot collide while preserving the brand__item__variant layout.
// variantKey is already URI-encoded (only `_` survives it); encoding it twice would push four long Arabic
// values past Firestore's 1500-byte document id.
export function inventoryId(brandId: string, itemId: string, variant: Record<string, unknown> = {}) {
  return [encodeURIComponent(brandId), encodeURIComponent(itemId), variantKey(variant)].map(v => v.replace(/_/g, '%5F')).join('__');
}
/** Orders saved before the template carry `color` / `size` instead of a variant map. */
export const legacyVariant = (i: { variant?: Record<string, unknown>; color?: string; size?: string }): Variant => i.variant ? cleanVariant(i.variant) : cleanVariant({ color: i.color, size: i.size });

/**
 * One delivery of a stock row. Stock received without any batch value (or before the brand had
 * batch properties) is not listed: it is the row's qty minus the listed batches — «بدون دفعة».
 */
export type Batch = { id: string; qty: number; values: Record<string, string>; expiry?: string; receivedMs: number };
export const batchedQty = (batches: Batch[]) => roundQty(batches.reduce((s, b) => s + b.qty, 0));
const NO_EXPIRY = '9999-12-31';
const fefo = (a: Batch, b: Batch) => (a.expiry || NO_EXPIRY).localeCompare(b.expiry || NO_EXPIRY) || a.receivedMs - b.receivedMs;
/** Adds received stock; a delivery with the same batch values tops up that batch. */
export function receiveStock(batches: Batch[], qty: number, values: Record<string, string>, expiry: string | undefined, receivedMs: number, newId: () => string): Batch[] {
  const clean = cleanVariant(values);
  if (!Object.keys(clean).length) return batches;
  const same = batches.find(b => variantKey(b.values) === variantKey(clean));
  if (same) return batches.map(b => b === same ? { ...b, qty: roundQty(b.qty + qty) } : b);
  return [...batches, { id: newId(), qty, values: clean, ...(expiry ? { expiry } : {}), receivedMs }];
}
/**
 * Takes qty earliest-expiry first (owner decision 13-Oct). Unbatched stock has no known expiry and
 * counts as the oldest. Returns what was taken from each batch so a return can put it back.
 */
export function takeStock(total: number, batches: Batch[], qty: number, batchId?: string): { batches: Batch[]; taken: Batch[] } {
  if (roundQty(total - qty) < 0) throw new Error('رصيد المخزون لا يكفي');
  const unbatched = roundQty(total - batchedQty(batches));
  const pool = [...(unbatched > 0 ? [{ id: '', qty: unbatched, values: {}, receivedMs: -1 }] : []), ...batches]
    .filter(b => !batchId || b.id === batchId).sort(fefo);
  if (batchId && !pool.length) throw new Error('الدفعة غير موجودة');
  let left = roundQty(qty);
  const taken: Batch[] = [];
  for (const b of pool) {
    if (left <= 0) break;
    const take = roundQty(Math.min(b.qty, left));
    if (take <= 0) continue;
    taken.push({ ...b, qty: take });
    left = roundQty(left - take);
  }
  if (left > 0) throw new Error(batchId ? 'الدفعة دي مافيهاش الكمية دي' : 'رصيد المخزون لا يكفي');
  const next = batches.map(b => { const t = taken.find(x => x.id === b.id); return t ? { ...b, qty: roundQty(b.qty - t.qty) } : b; }).filter(b => b.qty > 0);
  return { batches: next, taken };
}
/** Puts back exactly what was taken; a batch emptied since then comes back from its snapshot. */
export function restoreStock(batches: Batch[], taken: Batch[]): Batch[] {
  const next = [...batches];
  for (const t of taken) {
    if (!t.id) continue; // unbatched: the row total grows, nothing else to track
    const i = next.findIndex(b => b.id === t.id);
    if (i >= 0) next[i] = { ...next[i], qty: roundQty(next[i].qty + t.qty) };
    else next.push({ ...t });
  }
  return next;
}
export const nextExpiry = (batches: Batch[]) => batches.filter(b => b.qty > 0 && b.expiry).map(b => b.expiry!).sort()[0] ?? null;

export type StockLine = { itemId: string; variant: Variant; qty: number; taken?: Batch[] };
export function stockLines(items: { catalogItemId?: string; variant?: Record<string, unknown>; color?: string; size?: string; qty: number }[]): StockLine[] {
  const grouped = new Map<string, StockLine>();
  for (const i of items) {
    if (!i.catalogItemId) continue; // Historical free-text orders have no inventory identity.
    const variant = legacyVariant(i);
    const key = inventoryId('', i.catalogItemId, variant);
    const line = grouped.get(key) || { itemId: i.catalogItemId, variant, qty: 0 };
    line.qty = roundQty(line.qty + i.qty);
    grouped.set(key, line);
  }
  return [...grouped.values()];
}
export function stockAction(to: string, applied: boolean, restored: boolean): 'order' | 'return' | 'cancel' | null {
  if (to === 'confirmed' && !applied) return 'order';
  if (applied && !restored && to === 'returned') return 'return';
  if (applied && !restored && to === 'cancelled') return 'cancel';
  return null;
}
