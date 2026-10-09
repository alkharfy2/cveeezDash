export function formatCountdown(examMs: number, nowMs = Date.now()): string {
  const hours = Math.floor(Math.max(0, examMs - nowMs) / 3600000);
  if (examMs <= nowMs) return 'حان موعد الامتحان';
  const days = Math.floor(hours / 24), remaining = hours % 24;
  const unit = (n: number, one: string, two: string, plural: string) => n === 1 ? one : n === 2 ? two : n >= 3 && n <= 10 ? plural : one;
  return days + ' ' + unit(days, 'يوم', 'يومان', 'أيام') + ' و ' + remaining + ' ' + unit(remaining, 'ساعة', 'ساعتان', 'ساعات');
}
