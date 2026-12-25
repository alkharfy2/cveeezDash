export const SANAD_HANDOFF_SYNTHETIC_INBOUND = {
  cv_request: 'عايز أعمل CV',
  linkedin_request: 'عايز أظبط بروفايلي على LinkedIn',
  both: 'عايز أعمل CV وبدوّر على شغل كمان',
  no_cv: 'معنديش CV وعايز أعمل واحد',
  price_cv: 'بكام الـ CV؟',
  mixed: 'عايز أعمل CV وبدوّر على شغل كمان',
} as const;

export type SanadHandoffRoute = 'moderator' | 'sales_ai' | 'queue';
export function decideHandoffRoute(input: {
  reason: string; priority: 'normal' | 'high'; moderatorActive: boolean;
}): SanadHandoffRoute {
  if (input.moderatorActive) return 'moderator';
  if (input.priority === 'high') return 'queue';
  return Object.hasOwn(SANAD_HANDOFF_SYNTHETIC_INBOUND, input.reason) ? 'sales_ai' : 'queue';
}
