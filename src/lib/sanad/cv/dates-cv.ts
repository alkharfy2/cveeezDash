import { normalizeDigits } from '../../funnel/arabic';
import type { YearMonth } from './types';

const MONTHS = [
  'jan january يناير', 'feb february فبراير', 'mar march مارس', 'apr april ابريل أبريل',
  'may مايو', 'jun june يونيو يونية', 'jul july يوليو يولية', 'aug august اغسطس أغسطس',
  'sep sept september سبتمبر', 'oct october اكتوبر أكتوبر', 'nov november نوفمبر', 'dec december ديسمبر',
];
const monthMap = new Map(MONTHS.flatMap((names, i) => names.split(' ').map(name => [name, i + 1] as const)));
const monthNames = [...monthMap.keys()].sort((a, b) => b.length - a.length).join('|');
const year = '(?:19|20|21)\\d{2}';
const dateToken = new RegExp(`(?<![\\p{L}\\p{N}])(?:(?:${monthNames})\\.?\\s+${year}|${year}[-/]\\d{1,2}(?!\\d)|\\d{1,2}[/.-]${year}|${year})(?![\\p{L}\\p{N}])`, 'giu');
function parseToken(token: string): YearMonth | null {
  const named = new RegExp(`^(${monthNames})\\.?\\s+(${year})$`, 'iu').exec(token);
  if (named) return `${Number(named[2])}-${String(monthMap.get(named[1])).padStart(2, '0')}`;
  const numeric = /^(\d{4})[-/](\d{1,2})$/.exec(token) ?? /^(\d{1,2})[/.-](\d{4})$/.exec(token);
  if (numeric) {
    const y = numeric[1].length === 4 ? numeric[1] : numeric[2];
    const m = Number(numeric[1].length === 4 ? numeric[2] : numeric[1]);
    return m >= 1 && m <= 12 ? `${Number(y)}-${String(m).padStart(2, '0')}` : null;
  }
  return /^\d{4}$/.test(token) ? `${Number(token)}-00` : null;
}
/** Extract only explicit Gregorian dates. Single year belongs to start (education uses it as end). */
export function parseCvDateRange(text: string): { start: YearMonth | null; end: YearMonth | 'present' | null } {
  const value = normalizeDigits(text.normalize('NFKC')).toLowerCase().replace(/[\u064b-\u065f\u0640]/g, '');
  const present = /\b(?:present|now|current|currently)\b|(?<!\p{L})(?:حت[ىي]\s+ال[اآ]ن|ال[اآ]ن|حاليا|مستمر)(?!\p{L})/u.test(value);
  const matches = [...value.matchAll(dateToken)];
  const dates = matches.map(m => parseToken(m[0]));
  if (dates.some(d => d === null) || dates.length > 2) return { start: null, end: null };
  const start = dates[0] ?? null, end = present ? 'present' : dates[1] ?? null;
  if (start && end && end !== 'present' && end < start) return { start: null, end: null };
  return { start, end };
}
