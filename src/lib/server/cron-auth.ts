import { timingSafeEqual } from 'node:crypto';

export function isSecretEqual(actual: string, expected: string): boolean {
  const actualBytes = Buffer.from(actual);
  const expectedBytes = Buffer.from(expected);
  return actualBytes.length === expectedBytes.length && timingSafeEqual(actualBytes, expectedBytes);
}

export function isCronAuthorized(authorization: string | null | undefined, secret: string | undefined): boolean {
  const trimmedSecret = secret?.trim();
  if (!trimmedSecret || !authorization?.trim()) return false;

  return isSecretEqual(authorization.trim(), `Bearer ${trimmedSecret}`);
}
