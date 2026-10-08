import type { Task, TaskPriority } from './types';
import { effectiveDueMs } from './sla';
import { countsAsRevenue } from './payroll';
import { WALLET_NUMBERS } from './constants';

export interface ListActor { uid: string; role: string }
/** Ignore page changes, but reject late select-all/export results from another filter/account. */
export function assertListSelectionScope(startedScope: string, currentScope: string): void {
  if (startedScope !== currentScope) throw new Error('التصفية اتغيّرت — حدّد النتائج من جديد');
}
export interface ListStaff { id: string; uid: string; name: string; email?: string; role: string; isActive?: boolean }
export const BROAD_TASK_ROLES = new Set(['admin', 'moderator', 'team_leader', 'designer_manager', 'moderator_manager']);
export const CLIENT_LIST_ROLES = new Set(['admin', 'team_leader', 'designer_manager', 'moderator_manager']);

export interface TaskListFilters {
  searchQuery?: string; jobTitleFilter?: string;
  statusFilter?: string[]; priorityFilter?: string[]; paymentFilter?: string[];
  unlinkedOnly?: boolean; designerFilter?: string; moderatorFilter?: string; feedbackFilter?: string;
  dateFromMs?: number; dateToMs?: number; createdFromMs?: number; createdToMs?: number;
  sortBy?: 'created_desc' | 'due_asc' | 'due_desc' | 'priority' | 'remaining_desc';
}
export interface ClientListFilters {
  searchQuery?: string; statusFilter?: string; moderatorFilter?: string; designerFilter?: string;
  paymentMethodFilter?: string; minAmount?: string; maxAmount?: string;
  dateFromMs?: number; dateToMs?: number; sortOrder?: string;
}
export interface ClientRow {
  taskId: string; clientId: string; clientName: string; clientPhone: string; clientEmail?: string;
  moderatorName: string; designerName: string;
  clientCreatedAt: number | null; taskDate: number | null;
  payment1Urls: string[]; payment2Urls: string[]; deliveryUrls: string[]; services: Task['services'];
  status: string; hasPrice: boolean; financialTotal: number; financialPaid: number;
  financialRemaining: number; currency: string; paymentMethod?: string;
}
export interface ListPage<T> {
  items: T[]; totalMatched: number; page: number; totalPages: number; users: ListStaff[];
  generatedAt: number;
}
export interface TaskListPage extends ListPage<Task> {
  view: 'tasks'; stats: Record<string, number>;
  financialTotals: { total: number; remaining: number };
  filteredSummary: { clients: number; new: number; in_progress: number; done: number };
}
export interface ClientListPage extends ListPage<ClientRow> {
  view: 'clients'; statistics: { total: number; new: number; inProgress: number; done: number; totalRevenue: number };
}

/** Accept both SDK Timestamps and the numeric dates sent by the list API. */
export function listDateMs(value: unknown): number {
  if (value == null || value === '') return 0;
  if (value instanceof Date) return Number.isFinite(value.getTime()) ? value.getTime() : 0;
  const stamp = value as { toMillis?: () => number; toDate?: () => Date };
  const ms = typeof stamp.toMillis === 'function' ? stamp.toMillis()
    : typeof stamp.toDate === 'function' ? stamp.toDate().getTime()
      : new Date(value as string | number).getTime();
  return Number.isFinite(ms) ? ms : 0;
}
const text = (value: unknown) => String(value ?? '');
const number = (value: unknown) => Number(value) || 0;
const dueMs = (task: Task) => effectiveDueMs(task) ?? 0;
const normalizeText = (value: string) => value.toLowerCase().normalize('NFKD')
  .replace(/[\u064B-\u065F\u0610-\u061A\u06D6-\u06ED]/g, '')
  .replace(/[^\p{L}\p{N}\s]/gu, ' ').replace(/\s+/g, ' ').trim();
const JOB_TITLE_SYNONYMS = [
  ['مهندس', 'engineer'], ['مهندسة', 'engineer'], ['مصمم', 'designer'], ['مصممة', 'designer'],
  ['مدير', 'manager'], ['إداري', 'administrator'], ['مسؤول موارد بشرية', 'hr'],
  ['موارد بشرية', 'human resources'], ['محاسب', 'accountant'], ['مسوق', 'marketer'],
  ['مسؤول تسويق', 'marketing'], ['مطور', 'developer'], ['مبرمج', 'developer'],
  ['كاتب', 'writer'], ['مترجم', 'translator'], ['محلل', 'analyst'],
];

/** The API always scopes BEFORE filtering, counting, exporting or selecting IDs. */
export function scopeListTasks(tasks: readonly Task[], actor: ListActor): Task[] {
  if (BROAD_TASK_ROLES.has(actor.role)) return [...tasks];
  if (actor.role === 'designer') return tasks.filter(task => task.designerId === actor.uid);
  if (actor.role === 'client') return tasks.filter(task => task.clientId === actor.uid);
  throw new Error('forbidden');
}

export function filterListTasks(tasks: readonly Task[], f: TaskListFilters): Task[] {
  // The old tasks query ordered on createdAt, which excludes missing createdAt documents.
  let result = tasks.filter(task => !task.archived && task.createdAt != null);
  if (f.searchQuery?.trim()) {
    const q = f.searchQuery.toLowerCase();
    result = result.filter(task => [task.clientName, task.clientPhone, task.clientEmail,
      task.clientJobTitle, task.taskId, task.notes,
      (Array.isArray(task.services) ? task.services : []).map(s => `${s.type || ''} ${s.language || ''}`).join(' '),
    ].some(value => text(value).toLowerCase().includes(q)));
  }
  if (f.jobTitleFilter?.trim()) {
    const base = normalizeText(f.jobTitleFilter);
    const variants = new Set([base]);
    for (const [ar, en] of JOB_TITLE_SYNONYMS) {
      if (base.includes(normalizeText(ar)) || base.includes(normalizeText(en))) {
        variants.add(normalizeText(ar)); variants.add(normalizeText(en));
      }
    }
    result = result.filter(task => [...variants].some(v => normalizeText(text(task.clientJobTitle)).includes(v)));
  }
  if (f.statusFilter?.length) result = result.filter(task => f.statusFilter!.includes(task.status));
  if (f.priorityFilter?.length) result = result.filter(task => f.priorityFilter!.includes(task.priority || 'medium'));
  if (f.paymentFilter?.length) result = result.filter(task => f.paymentFilter!.includes(task.paymentStatus || 'unpaid'));
  if (f.unlinkedOnly) result = result.filter(task => number(task.financialPaid) > 0 && !task.linkedSmsPaymentId);
  if (f.designerFilter && f.designerFilter !== 'all') result = result.filter(task => task.designerId === f.designerFilter);
  if (f.moderatorFilter && f.moderatorFilter !== 'all') result = result.filter(task => task.moderatorId === f.moderatorFilter);
  if (f.feedbackFilter && f.feedbackFilter !== 'all') result = result.filter(task => {
    const rating = task.clientFeedback?.rating;
    if (f.feedbackFilter === 'excellent') return !!rating && rating >= 5;
    if (f.feedbackFilter === 'good') return !!rating && rating >= 3 && rating < 5;
    if (f.feedbackFilter === 'poor') return rating !== undefined && rating < 3;
    if (f.feedbackFilter === 'none') return !rating;
    return true;
  });
  if (f.dateFromMs !== undefined) result = result.filter(task => dueMs(task) >= f.dateFromMs!);
  if (f.dateToMs !== undefined) result = result.filter(task => dueMs(task) > 0 && dueMs(task) <= f.dateToMs!);
  if (f.createdFromMs !== undefined) result = result.filter(task => listDateMs(task.createdAt) >= f.createdFromMs!);
  if (f.createdToMs !== undefined) result = result.filter(task => listDateMs(task.createdAt) <= f.createdToMs!);
  return result.sort((a, b) => {
    let difference: number;
    if (f.sortBy === 'due_asc') difference = dueMs(a) - dueMs(b);
    else if (f.sortBy === 'due_desc') difference = dueMs(b) - dueMs(a);
    else if (f.sortBy === 'priority') {
      const order: TaskPriority[] = ['high', 'medium', 'low'];
      difference = order.indexOf(a.priority || 'medium') - order.indexOf(b.priority || 'medium');
    } else if (f.sortBy === 'remaining_desc') difference = number(b.financialRemaining) - number(a.financialRemaining);
    else difference = listDateMs(b.createdAt) - listDateMs(a.createdAt);
    // Stable across pagination and server restart, including equal dates/priority.
    return difference || listDateMs(b.createdAt) - listDateMs(a.createdAt) || b.id.localeCompare(a.id);
  });
}

export function toClientRows(tasks: readonly Task[], users: readonly ListStaff[]): ClientRow[] {
  const names = new Map(users.map(user => [user.uid, user.name]));
  return tasks.map(task => {
    const financialTotal = number(task.financialTotal), financialPaid = number(task.financialPaid);
    return {
      taskId: task.id, clientId: task.clientId || '', clientName: task.clientName || '-',
      clientPhone: text(task.clientPhone), clientEmail: task.clientEmail || undefined,
      moderatorName: names.get(task.moderatorId) || 'غير محدد', designerName: names.get(task.designerId) || 'غير محدد',
      clientCreatedAt: listDateMs(task.createdAt) || null, taskDate: listDateMs(task.taskDate) || null,
      payment1Urls: Array.isArray(task.payment1Urls) ? task.payment1Urls : [],
      payment2Urls: Array.isArray(task.payment2Urls) ? task.payment2Urls : [],
      deliveryUrls: Array.isArray(task.deliveryUrls) ? task.deliveryUrls : [],
      services: Array.isArray(task.services) ? task.services : [], status: task.status,
      hasPrice: task.financialTotal != null, financialTotal, financialPaid,
      financialRemaining: task.financialRemaining != null ? number(task.financialRemaining) : Math.max(0, financialTotal - financialPaid),
      currency: task.financialCurrency || 'EGP', paymentMethod: task.paymentMethod,
    };
  });
}

export function filterClientRows(rows: readonly ClientRow[], f: ClientListFilters): ClientRow[] {
  let result = [...rows];
  if (f.searchQuery?.trim()) {
    const q = f.searchQuery.toLowerCase();
    result = result.filter(row => [row.clientName, row.clientPhone, row.clientEmail].some(v => text(v).toLowerCase().includes(q)));
  }
  if (f.statusFilter && f.statusFilter !== 'all') result = result.filter(row => row.status === f.statusFilter);
  if (f.moderatorFilter && f.moderatorFilter !== 'all') result = result.filter(row => row.moderatorName === f.moderatorFilter);
  if (f.designerFilter && f.designerFilter !== 'all') result = result.filter(row => row.designerName === f.designerFilter);
  if (f.paymentMethodFilter && f.paymentMethodFilter !== 'all') result = result.filter(row => {
    const method = text(row.paymentMethod).toLowerCase();
    if (f.paymentMethodFilter === 'vodafone_1') return method.includes(WALLET_NUMBERS.VODAFONE_1);
    if (f.paymentMethodFilter === 'vodafone_2') return method.includes(WALLET_NUMBERS.VODAFONE_2);
    if (f.paymentMethodFilter === 'instapay') return method.includes('انستا') || method.includes('instapay');
    if (f.paymentMethodFilter === 'other') return !method.includes(WALLET_NUMBERS.VODAFONE_1)
      && !method.includes(WALLET_NUMBERS.VODAFONE_2) && !method.includes('انستا') && !method.includes('instapay');
    return true;
  });
  if (f.minAmount) result = result.filter(row => row.financialTotal >= parseFloat(f.minAmount!));
  if (f.maxAmount) result = result.filter(row => row.financialTotal <= parseFloat(f.maxAmount!));
  if (f.dateFromMs !== undefined) result = result.filter(row => row.taskDate != null && row.taskDate >= f.dateFromMs!);
  if (f.dateToMs !== undefined) result = result.filter(row => row.taskDate != null && row.taskDate <= f.dateToMs!);
  return result.sort((a, b) => {
    const difference = (a.taskDate || 0) - (b.taskDate || 0);
    return (f.sortOrder === 'oldest' ? difference : -difference) || a.taskId.localeCompare(b.taskId);
  });
}

export function paginateList<T>(items: readonly T[], requestedPage: number, pageSize: number) {
  const totalPages = Math.max(1, Math.ceil(items.length / pageSize));
  const page = Math.min(totalPages, Math.max(1, requestedPage));
  return { items: items.slice((page - 1) * pageSize, page * pageSize), page, totalPages, totalMatched: items.length };
}

/** Summary is calculated BEFORE pagination; all-time cards deliberately ignore list filters. */
export function taskListSummary(all: readonly Task[], matched: readonly Task[]) {
  const stats: Record<string, number> = { total: 0, new: 0, in_progress: 0, submitted: 0, to_review: 0, done: 0, cancelled: 0 };
  for (const task of all) if (!task.archived && task.createdAt != null) {
    stats.total++; stats[task.status] = (stats[task.status] || 0) + 1;
  }
  const clients = new Set<string>();
  const filteredSummary = { clients: 0, new: 0, in_progress: 0, done: 0 };
  const financialTotals = { total: 0, remaining: 0 };
  for (const task of matched) {
    clients.add(text(task.clientId || task.clientPhone || task.clientEmail || task.clientName || task.id));
    if (task.status === 'new' || task.status === 'in_progress' || task.status === 'done') filteredSummary[task.status]++;
    financialTotals.total += number(task.financialTotal);
    financialTotals.remaining += number(task.financialRemaining);
  }
  filteredSummary.clients = clients.size;
  return { stats, financialTotals, filteredSummary };
}
export function clientListSummary(matched: readonly ClientRow[]) {
  return {
    total: matched.length, new: matched.filter(row => row.status === 'new').length,
    inProgress: matched.filter(row => row.status === 'in_progress').length,
    done: matched.filter(row => row.status === 'done').length,
    totalRevenue: matched.reduce((sum, row) => sum + (countsAsRevenue(row) ? row.financialPaid : 0), 0),
  };
}
