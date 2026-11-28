/** Read-only staff guard explanations shared by the inbox controls. */
export function dogfoodReasonText(reason: string | undefined): string | null {
  if (reason === 'dogfood_admin_only') return 'تجربة الفريق شغّالة: الأدمن بس يقدر يحوّل أو يفعّل سند.';
  if (reason === 'dogfood_not_staff') return 'المحادثة دي مش في قائمة الفريق المسموح لها بتجربة سند.';
  return null;
}
