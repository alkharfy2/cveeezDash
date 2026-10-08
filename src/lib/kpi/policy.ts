// No policy-v4 field existed before phase 8. Explicit opt-in, never inferred from salaryType.
export function usesPolicy4(user: { payrollPolicyVersion?: number; payrollPolicyEffectiveFrom?: string }, month: string) {
  return month >= '2026-10' && user.payrollPolicyVersion === 4 && month >= (user.payrollPolicyEffectiveFrom ?? '2026-10');
}
