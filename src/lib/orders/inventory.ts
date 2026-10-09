import { z } from 'zod';
export const inventoryMovementSchema = z.object({
  brandId: z.string().min(1), itemId: z.string().min(1), color: z.string(), size: z.string(),
  delta: z.number().int().refine(n => n !== 0), reason: z.enum(['order', 'return', 'restock', 'adjust', 'cancel']),
  orderId: z.string().optional(), by: z.string().min(1), at: z.unknown()
});
export function applyStockDelta(currentQty: number, delta: number) {
  if (!Number.isSafeInteger(currentQty) || !Number.isSafeInteger(delta)) throw new Error('كمية المخزون غير صحيحة');
  const next = currentQty + delta;
  if (next < 0) throw new Error('رصيد المخزون لا يكفي');
  if (!Number.isSafeInteger(next)) throw new Error('كمية المخزون غير صحيحة');
  return next;
}
// Escape separators so variants cannot collide while preserving the brand__item__color__size layout.
export function inventoryId(brandId: string, itemId: string, color = '', size = '') {
  return [brandId, itemId, color, size].map(v => encodeURIComponent(v).replace(/_/g, '%5F')).join('__');
}
export type StockLine = { itemId: string; color: string; size: string; qty: number };
export function stockLines(items: { catalogItemId?: string; color?: string; size?: string; qty: number }[]): StockLine[] {
  const grouped = new Map<string, StockLine>();
  for (const i of items) {
    if (!i.catalogItemId) continue; // Historical free-text orders have no inventory identity.
    const key = inventoryId('', i.catalogItemId, i.color, i.size);
    const line = grouped.get(key) || { itemId: i.catalogItemId, color: i.color || '', size: i.size || '', qty: 0 };
    line.qty += i.qty;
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
