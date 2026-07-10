// Pure, SDK-agnostic user helpers — safe to import from both client (web SDK)
// and server (admin SDK) code.

/**
 * A user is considered active when `isActive !== false`.
 * A missing/undefined field means active (matches the existing semantics in
 * src/app/dashboard/users/page.tsx and all user-creation paths that set
 * `isActive: true`).
 */
export function isActiveUser(u: { isActive?: boolean }): boolean {
  return u.isActive !== false;
}

/**
 * Filter an array of users down to active ones only.
 * Use this for DISPLAY lists after a Firestore role query — client-side
 * filtering avoids the Firestore `==` trap where docs missing the field
 * would be wrongly hidden by `where('isActive', '==', true)`.
 */
export function filterActiveUsers<T extends { isActive?: boolean }>(users: T[]): T[] {
  return users.filter(isActiveUser);
}
