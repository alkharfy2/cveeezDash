import { KPI_DICTIONARY } from './kpi/dictionary';

export interface PayrollTimeDay {
  activeMinutes: number;
  lateStartMinutes: number;
  replyDelayMinutes: number;
  targetActive: number;
  absent?: boolean;
}
export interface PayrollV4Input {
  timeDays?: PayrollTimeDay[];
  workingDays: number;
  baseSalary?: number;
  collected: number;
  totalCollected: number;
  adSpend?: number;
  refunds?: number;
  previousCommissionCarry?: number;
  afterPayrollRefunds?: number;
  previousUnrecoveredCarry?: number;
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
export function payrollV4(i: PayrollV4Input, ratingThresholds = KPI_DICTIONARY.ratingThresholds) {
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
  const grossCommission = netProfit === 'missing' ? 'missing' as const : round(Math.max(0, netProfit) * .03);
  const previousCommissionCarry = Math.max(0, i.previousCommissionCarry ?? 0);
  const commissionCarryApplied = grossCommission === 'missing' ? 0 : Math.min(previousCommissionCarry, grossCommission);
  const commission = grossCommission === 'missing' ? grossCommission : round(grossCommission - commissionCarryApplied);
  // ب5: the refund deficit is money carried against future commissions only.
  const commissionDeficit = round(previousCommissionCarry - commissionCarryApplied + Math.max(0, (i.refunds ?? 0) - i.collected));
  const afterPayrollRefunds = Math.max(0, i.afterPayrollRefunds ?? 0);
  const previousUnrecoveredCarry = Math.max(0, i.previousUnrecoveredCarry ?? 0);
  const [excellent, good, acceptable] = ratingThresholds;
  const ratingBonus = i.score === null ? 'missing' as const : i.score >= excellent ? 300 : i.score >= good ? 150 : i.score >= acceptable ? 0 : -150;
  const lateMinutes = Math.max(0, i.lateStartMinutes) + Math.max(0, i.replyDelayMinutes);
  // 5.3 / ق40 / ج8: lateness and shortfall ACCUMULATE over the cycle (floor(Σlate/180) + floor(Σshortfall/300));
  // a late-start minute already charged as lateness is not also missing activity; one day contributes at most one
  // day of time deduction; absent days are charged by the absence ladder only.
  const shortfallOf = (d: { targetActive: number; activeMinutes: number; lateStartMinutes: number }) =>
    Math.max(0, d.targetActive - d.activeMinutes - Math.max(0, d.lateStartMinutes));
  let timeDeductionDays: number;
  if (i.timeDays) {
    let late = 0, shortfall = 0;
    for (const d of i.timeDays) {
      if (d.absent) continue;
      const lateDay = Math.min(180, Math.max(0, d.lateStartMinutes) + Math.max(0, d.replyDelayMinutes));
      late += lateDay;
      shortfall += Math.min(shortfallOf(d), 300 * (1 - lateDay / 180));
    }
    timeDeductionDays = Math.floor(late / 180) + Math.floor(shortfall / 300);
  } else {
    timeDeductionDays = Math.min(Math.max(0, i.presentDays), Math.floor(lateMinutes / 180) + Math.floor(shortfallOf(i) / 300));
  }
  const absenceDays = absenceDeductionDays(i.absenceDays);
  // Round the payable day rate and components to cents, matching the approved worked example.
  const totalDeduction = round((timeDeductionDays + absenceDays) * round(dayValue));
  const rawSalary = commission === 'missing' || ratingBonus === 'missing' ? 'missing' as const : round(round(base) + round(commission) + ratingBonus - totalDeduction + i.manualNet - afterPayrollRefunds - previousUnrecoveredCarry);
  const finalSalary = rawSalary === 'missing' ? rawSalary : Math.max(0, rawSalary);
  const unrecoveredCarry = rawSalary === 'missing' ? 'missing' as const : round(Math.max(0, -rawSalary));
  return { preview: true, missing, grossCommission, commissionCarryApplied, commissionDeficit, afterPayrollRefunds, previousUnrecoveredCarry, unrecoveredCarry, base: round(base), dayValue: round(dayValue), adShare: adShare === 'missing' ? adShare : round(adShare), netProfit: netProfit === 'missing' ? netProfit : round(netProfit), commission: commission === 'missing' ? commission : round(commission), ratingBonus, lateMinutes, timeDeductionDays, absenceDeductionDays: absenceDays, totalDeduction: round(totalDeduction), manualNet: i.manualNet, finalSalary };
}
