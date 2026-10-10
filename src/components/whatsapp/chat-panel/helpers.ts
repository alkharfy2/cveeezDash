// Pure helpers + constants for the WhatsApp chat panel. Extracted verbatim
// from chat-panel.tsx (Phase 2 decomposition) — no behavior change.

export const LEAD_STAGE_CONFIG: Record<string, { label: string; color: string; bgColor: string }> = {
  new: { label: 'جديد', color: 'text-blue-600 dark:text-blue-400', bgColor: 'bg-blue-100 dark:bg-blue-900/40' },
  in_conversation: { label: 'في محادثة', color: 'text-amber-600 dark:text-amber-400', bgColor: 'bg-amber-100 dark:bg-amber-900/40' },
  thinking: { label: 'يفكر', color: 'text-purple-600 dark:text-purple-400', bgColor: 'bg-purple-100 dark:bg-purple-900/40' },
  sold: { label: 'تم البيع', color: 'text-green-600 dark:text-green-400', bgColor: 'bg-green-100 dark:bg-green-900/40' },
  lost: { label: 'خسارة', color: 'text-red-600 dark:text-red-400', bgColor: 'bg-red-100 dark:bg-red-900/40' },
};

export const LOST_REASONS = [
  'السعر مرتفع',
  'عدم الرد',
  'اختار منافس',
  'لم يعد مهتماً',
  'أخرى',
];

export function formatMessageTime(ts: { seconds: number }): string {
  if (!ts?.seconds) return '';
  return new Date(ts.seconds * 1000).toLocaleTimeString('ar-EG-u-nu-latn', {
    hour: '2-digit',
    minute: '2-digit',
  });
}

export function formatDate(ts: { seconds: number }): string {
  if (!ts?.seconds) return '';
  const date = new Date(ts.seconds * 1000);
  const now = new Date();
  const isToday = date.toDateString() === now.toDateString();
  const yesterday = new Date(now);
  yesterday.setDate(yesterday.getDate() - 1);
  const isYesterday = date.toDateString() === yesterday.toDateString();

  if (isToday) return 'اليوم';
  if (isYesterday) return 'أمس';
  return date.toLocaleDateString('ar-EG-u-nu-latn', {
    year: 'numeric',
    month: 'long',
    day: 'numeric',
  });
}
