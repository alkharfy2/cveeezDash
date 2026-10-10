import { NextResponse } from 'next/server';
import { z } from 'zod';
import { getAdminDb } from '@/lib/firebase-admin';
import { requireAuthenticatedUser } from '@/lib/api-auth';
import { can } from '@/lib/access/capabilities';
import { createTaskListStore } from '@/lib/server/task-list-store';
import {
  scopeListTasks, filterListTasks, toClientRows, filterClientRows,
  paginateList, taskListSummary, clientListSummary,
} from '@/lib/task-list';
import { isFirestoreQuotaError, FIRESTORE_QUOTA_MESSAGE } from '@/lib/firestore-errors';

export const runtime = 'nodejs';
export const maxDuration = 30;
let store: ReturnType<typeof createTaskListStore> | undefined;
const shortText = z.string().max(500).optional();
const date = z.number().finite().optional();
const taskFilters = z.object({
  searchQuery: shortText, jobTitleFilter: shortText,
  statusFilter: z.array(z.enum(['new', 'in_progress', 'submitted', 'to_review', 'done', 'cancelled', 'revision', 'rejected'])).max(8).optional(),
  priorityFilter: z.array(z.enum(['low', 'medium', 'high'])).max(3).optional(),
  paymentFilter: z.array(z.enum(['paid', 'partial', 'unpaid'])).max(3).optional(),
  unlinkedOnly: z.boolean().optional(), designerFilter: shortText, moderatorFilter: shortText,
  feedbackFilter: z.enum(['all', 'excellent', 'good', 'poor', 'none']).optional(),
  dateFromMs: date, dateToMs: date, createdFromMs: date, createdToMs: date,
  sortBy: z.enum(['created_desc', 'due_asc', 'due_desc', 'priority', 'remaining_desc']).optional(),
});
const clientFilters = z.object({
  searchQuery: shortText, statusFilter: shortText, moderatorFilter: shortText, designerFilter: shortText,
  paymentMethodFilter: z.enum(['all', 'vodafone_1', 'vodafone_2', 'instapay', 'other']).optional(),
  minAmount: shortText, maxAmount: shortText, dateFromMs: date, dateToMs: date,
  sortOrder: z.enum(['newest', 'oldest']).optional(),
});
const requestSchema = z.object({
  view: z.enum(['tasks', 'clients']), filters: z.record(z.unknown()).default({}),
  page: z.number().int().min(1).max(1_000_000).default(1),
  pageSize: z.number().int().min(1).max(100).default(12),
  mode: z.enum(['page', 'all', 'ids', 'selected']).default('page'),
  selectedIds: z.array(z.string().min(1).max(200)).max(50_000).optional(),
});

export async function POST(request: Request) {
  const actor = await requireAuthenticatedUser(request);
  if (actor instanceof NextResponse) return actor;
  const parsed = requestSchema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return NextResponse.json({ error: 'invalid_list_request' }, { status: 400 });
  const input = parsed.data;
  if (input.view === 'clients' && !can(actor.access ?? actor, 'clients.view')) {
    return NextResponse.json({ error: 'forbidden' }, { status: 403 });
  }
  const filters = input.view === 'tasks' ? taskFilters.safeParse(input.filters) : clientFilters.safeParse(input.filters);
  if (!filters.success) return NextResponse.json({ error: 'invalid_list_filters' }, { status: 400 });
  try {
    store ??= createTaskListStore(getAdminDb());
    const snapshot = await store.read(actor);
    const scoped = scopeListTasks(snapshot.tasks, actor);
    const common = { users: snapshot.users, generatedAt: Date.now() };
    const headers = { 'Cache-Control': 'private, no-store' };
    if (input.view === 'tasks') {
      const matched = filterListTasks(scoped, taskFilters.parse(input.filters));
      if (input.mode === 'ids') return NextResponse.json({ ids: matched.map(task => task.id) }, { headers });
      if (input.mode === 'all' || input.mode === 'selected') {
        const selected = new Set(input.selectedIds || []);
        const items = input.mode === 'all' ? matched : matched.filter(task => selected.has(task.id));
        return NextResponse.json({ items }, { headers });
      }
      return NextResponse.json({ view: 'tasks', ...common, ...paginateList(matched, input.page, input.pageSize),
        ...taskListSummary(scoped, matched) }, { headers });
    }
    const matched = filterClientRows(toClientRows(scoped, snapshot.users), clientFilters.parse(input.filters));
    if (input.mode === 'all') return NextResponse.json({ items: matched }, { headers });
    if (input.mode !== 'page') return NextResponse.json({ error: 'invalid_list_mode' }, { status: 400 });
    return NextResponse.json({ view: 'clients', ...common, ...paginateList(matched, input.page, input.pageSize),
      statistics: clientListSummary(matched) }, { headers });
  } catch (error) {
    console.error('[dashboard/task-list]', error);
    return NextResponse.json({ error: isFirestoreQuotaError(error) ? FIRESTORE_QUOTA_MESSAGE : 'تعذّر تحميل القائمة — حاول تاني' }, { status: 503 });
  }
}
