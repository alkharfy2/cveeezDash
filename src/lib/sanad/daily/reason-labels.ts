/** Shared by the daily dashboard and staff notifications. */
export const dailyReasonLabels: Record<string, string> = {
  erased: 'مسح البيانات', stopped: 'إيقاف', handoff: 'مع الفريق',
  not_active: 'غير نشط', not_opted_in: 'بدون موافقة نشطة', gateway_control: 'إيقاف من البوابة',
  no_ready_items: 'مفيش وظائف جاهزة', awaiting_translation: 'مستني ترجمة السيرة', no_reply: 'بدون رد جاهز', nothing_to_say: 'مفيش جديد',
  autopilot_disabled: 'التلقائي موقوف', unavailable: 'غير متاح', other: 'سبب آخر',
  preparation_failed: 'حصل عطل في تجهيز القايمة', allocation_pending: 'توزيع الوظائف متأخر أكتر من ساعة',
  held_by_team: 'المحادثة مع زميل من الفريق. خلّصها واضغط «رجّع لسند»',
  digest_missing: 'عدّى أكتر من ساعة على ميعاد القايمة ولسه ماتجهزتش',
};
