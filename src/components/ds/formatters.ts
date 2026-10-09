export const fmtNumber = (value: number, maximumFractionDigits = 0): string => value.toLocaleString('en-US', { maximumFractionDigits });
export const fmtMoney = (value: number): string => fmtNumber(value) + ' ج';
export function fmtDuration(seconds: number): string {
  const value = Math.max(0, Math.round(seconds));
  const minutes = Math.floor(value / 60);
  const remainder = value % 60;
  return fmtNumber(minutes) + (remainder ? ':' + String(remainder).padStart(2, '0') : '') + ' د';
}
export const fmtDate = (value: string): string => new Date(value).toLocaleDateString('en-US');
