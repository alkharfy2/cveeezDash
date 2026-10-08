import type { ReviewChannel, ReviewStatus } from './review-contract';

export const REVIEW_STATUS_LABELS: Record<ReviewStatus, string> = {
  scored: 'متقيّمة', pending: 'بانتظار التقييم', unanswered: 'بلا رد بشري',
  insufficient: 'محتوى غير كافٍ للتقييم', unattributed: 'غير منسوبة لمودريتور',
  failed: 'تعذّر التقييم', automated: 'تواصل آلي فقط',
};
export const REVIEW_CHANNEL_LABELS: Record<ReviewChannel, string> = {
  official: 'واتساب CVeeez', sales: 'واتساب Prompt Master', gateway: 'البوابة', messenger: 'ماسنجر',
};
const INBOX_CHANNEL: Record<ReviewChannel, string> = {
  official: 'cveeez', sales: 'promptmaster', gateway: 'gateway', messenger: 'messenger',
};
export function reviewConversationHref(channel: ReviewChannel, conversationId: string): string {
  return `/dashboard/whatsapp?channel=${INBOX_CHANNEL[channel]}&conversation=${encodeURIComponent(conversationId)}`;
}
/** Legacy/malformed/missing review values must never acquire a numeric grade. */
export function displayReviewScore(status: ReviewStatus, total: unknown): number | null {
  return status === 'scored' && typeof total === 'number' && Number.isFinite(total) && total >= 0 && total <= 100
    ? total : null;
}

export function reviewPurchaseLabel(sold: boolean | null | undefined): string {
  return typeof sold !== 'boolean' ? 'لم تُراجع نتيجة الشراء' : sold ? 'شراء مثبت' : 'لا يوجد شراء مثبت';
}
