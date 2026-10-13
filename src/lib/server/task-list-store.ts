import type { Firestore, Query } from 'firebase-admin/firestore';
import type { Task } from '../types';
import { BROAD_TASK_ROLES, listDateMs, type ListActor, type ListStaff } from '../task-list';
import { SharedQueryCache } from './shared-query-cache';

// One listener per scope per warm process, rather than one full-collection listener per browser.
// It stays up to date by document changes (including deletion/late creation). No timer rescans
// the collection.
//
// Kept warm for 12 idle hours (was 10 minutes): every (re)start downloads the WHOLE collection
// (~2,750 tasks, Oct 2026) while staying subscribed costs one read per changed task. With 10
// minutes, any lull — or every visit to a background tab, which stops polling — paid the full
// collection again. Now a restart happens once per deploy, or after a night nobody looked.
const IDLE_MS = 12 * 60 * 60_000;
const LIST_FIELDS = [
  'taskId', 'clientId', 'clientName', 'clientJobTitle', 'clientPhone', 'clientEmail', 'clientWhatsapp',
  'services', 'designerId', 'designerName', 'moderatorId', 'status', 'priority', 'paymentStatus',
  'financialTotal', 'financialPaid', 'financialRemaining', 'financialCurrency', 'paymentMethod',
  'payment1Urls', 'payment2Urls', 'deliveryUrls', 'notes', 'archived', 'taskDate', 'createdAt',
  'updatedAt', 'dueDate', 'linkedSmsPaymentId', 'hasUnlinkedPayment', 'clientFeedback',
] as const;

export function listTaskFromDocument(id: string, data: Record<string, unknown>): Task {
  const item: Record<string, unknown> = { id };
  for (const field of LIST_FIELDS) if (data[field] !== undefined) item[field] = data[field];
  for (const field of ['createdAt', 'taskDate', 'dueDate', 'updatedAt']) {
    if (item[field] != null) item[field] = listDateMs(item[field]);
  }
  if (item.clientFeedback && typeof item.clientFeedback === 'object') {
    const feedback = item.clientFeedback as Record<string, unknown>;
    item.clientFeedback = { rating: feedback.rating, comment: feedback.comment ?? null,
      createdAt: feedback.createdAt ? listDateMs(feedback.createdAt) : null };
  }
  return item as unknown as Task;
}

function liveStore<T>(makeQuery: () => Query, convert: (id: string, data: Record<string, unknown>) => T) {
  return new SharedQueryCache<T>({
    idleMs: IDLE_MS,
    subscribe: (receive, fail) => makeQuery().onSnapshot(snapshot => receive(snapshot.docChanges().map(change => ({
      type: change.type, id: change.doc.id,
      value: change.type === 'removed' ? undefined : convert(change.doc.id, change.doc.data()),
    }))), fail),
  });
}

/** Factory keeps tests independent of Admin SDK initialization/live credentials. */
export function createTaskListStore(db: Firestore) {
  const scopes = new Map<string, SharedQueryCache<Task>>();
  const staff = liveStore(() => db.collection('users').where('role', 'in',
    ['admin', 'moderator', 'designer', 'team_leader', 'designer_manager', 'moderator_manager']), (id, data): ListStaff => ({
    id, uid: String(data.uid || id), name: String(data.name || ''), email: String(data.email || ''), role: String(data.role || ''),
    isActive: data.isActive !== false,
  }));
  return {
    async read(actor: ListActor): Promise<{ tasks: Task[]; users: ListStaff[] }> {
      const broad = BROAD_TASK_ROLES.has(actor.role);
      const field = actor.role === 'client' ? 'clientId' : actor.role === 'designer' ? 'designerId' : null;
      if (!broad && !field) throw new Error('forbidden');
      const scopeKey = broad ? '*' : `${field}:${actor.uid}`;
      let tasks = scopes.get(scopeKey);
      if (!tasks) {
        tasks = liveStore(() => {
          const base = db.collection('tasks');
          return broad ? base : base.where(field!, '==', actor.uid);
        }, listTaskFromDocument);
        scopes.set(scopeKey, tasks);
      }
      const [taskSnapshot, staffSnapshot] = await Promise.all([
        tasks.read(), actor.role === 'client' ? Promise.resolve(new Map<string, ListStaff>()) : staff.read(),
      ]);
      return { tasks: [...taskSnapshot.values()], users: [...staffSnapshot.values()] };
    },
    dispose() { for (const cache of scopes.values()) cache.dispose(); scopes.clear(); staff.dispose(); },
  };
}
