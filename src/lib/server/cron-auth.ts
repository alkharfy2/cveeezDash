import { timingSafeEqual } from 'node:crypto';

export function isCronAuthorized(authorization: string | null | undefined, secret: string | undefined): boolean {
  const trimmedSecret = secret?.trim();
  if (!trimmedSecret || !authorization?.trim()) return false;

  const actual = Buffer.from(authorization.trim());
  const expected = Buffer.from(`Bearer ${trimmedSecret}`);
  return actual.length === expected.length && timingSafeEqual(actual, expected);
}
