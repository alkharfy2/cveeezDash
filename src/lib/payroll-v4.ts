export interface PayrollV4Input {
  workingDays: number;
  baseSalary?: number;
  collected: number;
  totalCollected: number;
  adSpend?: number;
  refunds?: number;
  score: number | null;
  lateStartMinutes: number;
  replyDelayMinutes: number;
  targetActive: number;
  activeMinutes: number;
  presentDays: number;
  absenceDays: number;
  manualNet: number;
}
export function absenceDeductionDays(absence: number) {
  return absence <= 0 ? 0 : 2 + (absence - 1) * 4;
}
export function payrollV4(i: PayrollV4Input) {
  const round = (n: number) => Math.round((n + Number.EPSILON) * 100) / 100;
  const base = (i.baseSalary ?? 3000) * i.workingDays / 26;
  const dayValue = i.workingDays > 0 ? base / i.workingDays : 0;
  const missing = ['adSpend', 'refunds'].filter(k => i[k as 'adSpend' | 'refunds'] === undefined);
  if (i.score === null) {
    missing.push('score');
  }
  if (i.totalCollected <= 0 && i.collected > 0) {
    missing.push('totalCollected');
  }
  const adShare = i.adSpend === undefined || (i.totalCollected <= 0 && i.collected > 0) ? 'missing' as const : i.totalCollected > 0 ? i.adSpend * i.collected / i.totalCollected : 0;
  const netProfit = adShare === 'missing' || i.refunds === undefined ? 'missing' as const : i.collected - i.refunds - adShare * 1.18;
  const commission = netProfit === 'missing' ? 'missing' as const : Math.max(0, netProfit) * .03;
  const ratingBonus = i.score === null ? 'missing' as const : i.score >= 90 ? 300 : i.score >= 75 ? 150 : i.score >= 60 ? 0 : -150;
  const lateMinutes = Math.max(0, i.lateStartMinutes) + Math.max(0, i.replyDelayMinutes);
  const timeDeductionDays = Math.min(Math.max(0, i.presentDays), Math.floor(lateMinutes / 180) + Math.floor(Math.max(0, i.targetActive - i.activeMinutes) / 300));
  const absenceDays = absenceDeductionDays(i.absenceDays);
  // Round the payable day rate and components to cents, matching the approved worked example.
  const totalDeduction = round((timeDeductionDays + absenceDays) * round(dayValue));
  const finalSalary = commission === 'missing' || ratingBonus === 'missing' ? 'missing' as const : round(Math.max(0, round(base) + round(commission) + ratingBonus - totalDeduction + i.manualNet));
  return { preview: true, missing, base: round(base), dayValue: round(dayValue), adShare: adShare === 'missing' ? adShare : round(adShare), netProfit: netProfit === 'missing' ? netProfit : round(netProfit), commission: commission === 'missing' ? commission : round(commission), ratingBonus, lateMinutes, timeDeductionDays, absenceDeductionDays: absenceDays, totalDeduction: round(totalDeduction), manualNet: i.manualNet, finalSalary };
}
