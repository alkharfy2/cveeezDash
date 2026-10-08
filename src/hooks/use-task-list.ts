'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { Timestamp } from 'firebase/firestore';
import { apiFetch } from '@/lib/api-client';
import type { ClientListFilters, ListPage, TaskListFilters } from '@/lib/task-list';

interface ListRequest {
  view: 'tasks' | 'clients'; filters: TaskListFilters | ClientListFilters;
  page?: number; pageSize?: number; mode?: 'page' | 'all' | 'ids' | 'selected'; selectedIds?: string[];
}
export async function requestTaskList<T>(input: ListRequest, signal?: AbortSignal): Promise<T> {
  const response = await apiFetch('/api/dashboard/task-list', {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(input), signal,
  });
  const result = await response.json();
  if (!response.ok) throw new Error(result.error || 'تعذّر تحميل القائمة');
  // The API transports timestamps as milliseconds. Existing task renderers/dialogs use
  // web-SDK Timestamps; restore those only for the bounded page (or an explicit export).
  if (input.view === 'tasks' && Array.isArray(result.items)) for (const item of result.items) {
    for (const field of ['createdAt', 'taskDate', 'dueDate', 'updatedAt']) {
      if (typeof item[field] === 'number') item[field] = Timestamp.fromMillis(item[field]);
    }
    if (typeof item.clientFeedback?.createdAt === 'number') {
      item.clientFeedback.createdAt = Timestamp.fromMillis(item.clientFeedback.createdAt);
    }
  }
  return result as T;
}

/** Server-filtered pages; no browser listener downloads the whole tasks/users collection. */
export function useTaskList<T extends ListPage<unknown>>(
  view: 'tasks' | 'clients', filters: TaskListFilters | ClientListFilters,
  identity: string | null, page: number, pageSize: number,
) {
  const bodyKey = JSON.stringify({ view, filters, page, pageSize });
  const [state, setState] = useState<{ identity: string; key: string; data: T } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [refreshing, setRefreshing] = useState(false);
  const requestNumber = useRef(0);
  const controller = useRef<AbortController | null>(null);
  const lastLoadedAt = useRef(0);
  const active = useRef(false);
  const latestRequest = useRef({ bodyKey, identity });
  latestRequest.current = { bodyKey, identity };
  const data = state?.identity === identity ? state.data : null;
  const refresh = useCallback(async () => {
    const { bodyKey, identity } = latestRequest.current;
    if (!identity || !active.current) return;
    const requestId = ++requestNumber.current;
    controller.current?.abort();
    const activeController = controller.current = new AbortController();
    setRefreshing(true);
    setError(null);
    try {
      const loaded = await requestTaskList<T>(JSON.parse(bodyKey), activeController.signal);
      if (requestId !== requestNumber.current || latestRequest.current.bodyKey !== bodyKey
        || latestRequest.current.identity !== identity) return;
      setState({ identity, key: bodyKey, data: loaded });
      lastLoadedAt.current = Date.now();
    } catch (failure) {
      if (requestId !== requestNumber.current || activeController.signal.aborted) return;
      setError(failure instanceof Error ? failure.message : 'تعذّر تحميل القائمة');
    } finally {
      if (requestId === requestNumber.current) setRefreshing(false);
    }
  }, []);

  useEffect(() => {
    if (!identity) return;
    active.current = true;
    // Debounce typing without dropping input focus or briefly replacing the whole page.
    const start = setTimeout(() => { void refresh(); }, 200);
    const interval = setInterval(() => {
      if (document.visibilityState === 'visible') void refresh();
    }, 60_000);
    const onVisible = () => {
      if (document.visibilityState === 'visible' && Date.now() - lastLoadedAt.current > 15_000) void refresh();
    };
    document.addEventListener('visibilitychange', onVisible);
    return () => {
      active.current = false;
      clearTimeout(start); clearInterval(interval);
      document.removeEventListener('visibilitychange', onVisible);
      ++requestNumber.current;
      controller.current?.abort();
    };
  }, [identity, bodyKey, refresh]);
  return { data, error, refreshing, refresh, isCurrent: state?.identity === identity && state?.key === bodyKey,
    loading: !!identity && !data && !error };
}
