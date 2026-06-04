// Single source of truth mapping a task status to its i18n translation key.
// Usage in a component:  const { t } = useLanguage();  t(statusLabelKey(status))
// Unknown statuses fall through to the raw value (t() returns the key as-is).
export const TASK_STATUS_KEYS: Record<string, string> = {
  new: 'tasks.new',
  in_progress: 'tasks.in_progress',
  submitted: 'tasks.submitted',
  to_review: 'tasks.to_review',
  done: 'tasks.done',
  completed: 'tasks.completed',
  cancelled: 'tasks.cancelled',
  revision: 'tasks.revision',
  rejected: 'tasks.rejected',
  pending: 'tasks.pending',
};

export function statusLabelKey(status: string): string {
  return TASK_STATUS_KEYS[status] ?? status;
}
