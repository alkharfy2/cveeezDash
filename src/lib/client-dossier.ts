import { collection, query, where, getDocs, type Firestore } from 'firebase/firestore';
import type { Client, Task } from './types';
import { getClientById, findClientByPhone } from './clients-service';
import { scoreClientCompleteness, type CompletenessScore } from './data-completeness';

export interface ClientDossier {
  client: Client | null;
  completeness: CompletenessScore;
  currentTask: Task;
  /** Other tasks for the same client (most-recent first), excluding the current one. */
  pastTasks: Task[];
  attachments: {
    oldCv: string[];
    certificates: string[];
    images: string[];
    delivery: string[];
  };
  totals: {
    taskCount: number; // incl. current
    completedCount: number;
    totalSpent: number;
  };
}

function uniq(arr: (string | undefined | null)[]): string[] {
  return Array.from(new Set(arr.filter((x): x is string => !!x)));
}

function taskMs(t: Task): number {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const v: any = t.taskDate || t.createdAt;
  return v?.toMillis?.() ?? 0;
}

/**
 * One-shot aggregation of everything a designer needs about the task's client:
 * the reference client record, all of the client's tasks (by clientId, falling
 * back to phone), every attachment across those tasks, and a completeness score.
 * Reads on demand only — nothing runs while idle.
 */
export async function loadClientDossier(firestore: Firestore, task: Task): Promise<ClientDossier> {
  const completeness = scoreClientCompleteness(task.services, task as unknown as Record<string, unknown>);

  // 1) Reference client record.
  let client: Client | null = null;
  try {
    if (task.clientId) client = await getClientById(firestore, task.clientId);
    if (!client && task.clientPhone) client = await findClientByPhone(firestore, task.clientPhone);
  } catch {
    client = null;
  }

  // 2) The client's other tasks. Prefer clientId; no orderBy (avoids a composite
  //    index) — we sort in JS. Fall back to an exact phone match.
  let related: Task[] = [];
  const effectiveClientId = task.clientId || client?.id;
  try {
    const tasksRef = collection(firestore, 'tasks');
    if (effectiveClientId) {
      const snap = await getDocs(query(tasksRef, where('clientId', '==', effectiveClientId)));
      related = snap.docs.map((d) => ({ id: d.id, ...d.data() } as Task));
    } else if (task.clientPhone) {
      const snap = await getDocs(query(tasksRef, where('clientPhone', '==', task.clientPhone)));
      related = snap.docs.map((d) => ({ id: d.id, ...d.data() } as Task));
    }
  } catch {
    related = [];
  }

  // Ensure the current task is represented, then split current vs past.
  if (!related.some((t) => t.id === task.id)) related.push(task);
  const pastTasks = related
    .filter((t) => t.id !== task.id)
    .sort((a, b) => taskMs(b) - taskMs(a));

  // 3) Attachments across every task (current + past), deduped.
  const all = [task, ...pastTasks];
  const attachments = {
    oldCv: uniq(all.flatMap((t) => t.oldCvUrls || [])),
    certificates: uniq(all.flatMap((t) => t.certificatesUrls || [])),
    images: uniq(all.flatMap((t) => t.imagesUrls || [])),
    delivery: uniq(all.flatMap((t) => t.deliveryUrls || [])),
  };

  // 4) Totals.
  const completedCount = all.filter((t) => t.status === 'done').length;
  const totalSpent = client?.totalSpent ?? all.reduce((sum, t) => sum + (t.financialPaid || 0), 0);

  return {
    client,
    completeness,
    currentTask: task,
    pastTasks,
    attachments,
    totals: { taskCount: all.length, completedCount, totalSpent },
  };
}
