/** Missing samples are unknown, while a measured zero-second reply is valid. */
export function measuredResponseSeconds(seconds: number, samples: number): number | null {
  return Number.isFinite(samples) && samples > 0 && Number.isFinite(seconds) && seconds >= 0 ? seconds : null;
}

export function measuredPercent(numerator: number, denominator: number): number | null {
  return denominator > 0 && numerator >= 0 && Number.isFinite(numerator) && Number.isFinite(denominator)
    ? Math.round(numerator / denominator * 100)
    : null;
}

export function responseMinutes(seconds: number, samples: number): number | null {
  const measured = measuredResponseSeconds(seconds, samples);
  return measured === null ? null : measured / 60;
}

export function responseLabel(seconds: number, samples: number): string {
  const measured = measuredResponseSeconds(seconds, samples);
  if (measured === null) return 'غير متاح';
  return measured < 60 ? `≈${Math.round(measured)} ث` : `≈${Math.round(measured / 60)} د`;
}

/** Keep unavailable chart values out without dropping real zero or fast replies. */
export function isMeasuredNumber(value: number | null | undefined): value is number {
  return typeof value === 'number' && Number.isFinite(value);
}

export function percentLabel(numerator: number, denominator: number): string {
  const value = measuredPercent(numerator, denominator);
  return value === null ? 'غير متاح' : `${value}%`;
}

/** This is an average of moderator medians, not the team's pooled median. */
export function averageModeratorMedianMinutes(rows: ReadonlyArray<{ medianResponseSec: number; responseSamples: number }>): number | null {
  const values = rows.map((row) => responseMinutes(row.medianResponseSec, row.responseSamples)).filter(isMeasuredNumber);
  return values.length ? values.reduce((sum, value) => sum + value, 0) / values.length : null;
}
