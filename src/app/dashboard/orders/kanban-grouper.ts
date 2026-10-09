export const kanbanStatuses = { ordered: 'اتطلب', confirmed: 'اتأكد', shipped: 'اتشحن', delivered: 'اتوصل', returned: 'مرتجع', cancelled: 'ملغي' } as const;
export function groupOrdersByStatus<T extends { status: string }>(orders: T[]): Record<string, T[]> {
  const groups: Record<string, T[]> = Object.fromEntries(Object.values(kanbanStatuses).map(label => [label, []]));
  for (const order of orders) {
    const label = kanbanStatuses[order.status as keyof typeof kanbanStatuses] ?? order.status;
    (groups[label] ??= []).push(order);
  }
  return groups;
}
