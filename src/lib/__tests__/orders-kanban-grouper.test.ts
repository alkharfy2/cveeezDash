import assert from 'node:assert/strict';
import { groupOrdersByStatus, kanbanStatuses } from '../../app/dashboard/orders/kanban-grouper';
const orders = Object.keys(kanbanStatuses).map((status, id) => ({ status, id }));
const snapshot = JSON.stringify(orders);
const groups = groupOrdersByStatus(orders);
for (const [status, label] of Object.entries(kanbanStatuses)) {
  assert.deepEqual(groups[label], orders.filter(order => order.status === status));
}
assert.equal(JSON.stringify(orders), snapshot);
assert.deepEqual(groupOrdersByStatus([])['اتطلب'], []);
assert.equal(groupOrdersByStatus([{ status: 'active' }]).active.length, 1);
assert.equal(groupOrdersByStatus([{ status: 'refunded' }]).refunded.length, 1);
assert.equal(groupOrdersByStatus([{ status: 'ordered' }, { status: 'ordered' }])['اتطلب'].length, 2);
console.log('✓ Status buckets preserve rows and service statuses');
