// Types for the isolated Moderator Academy (training + certification).
// Kept free of firebase SDK imports so it is safe to use on both server and client.
// See MODERATOR_ACADEMY_PLAN.md.

/** A Firestore timestamp as read back — kept loose to avoid admin/client SDK coupling. */
export type TsLike = Date | number | { toDate?: () => Date; seconds?: number } | null;

export type AcademyStage = 1 | 2 | 3;
export type AcademyStatus = 'invited' | 'in_progress' | 'passed' | 'failed' | 'locked';

/** Stored in `academy_users` (Admin-SDK-only writes; never readable by the Client SDK). */
export interface AcademyUser {
  name: string;
  username: string;
  /** scrypt "saltHex:hashHex" — NEVER sent to any client. */
  passwordHash: string;
  createdBy: string;        // operator uid who minted the candidate
  createdByName?: string;
  createdAt?: TsLike;
  status: AcademyStatus;
  currentStage: AcademyStage;
  retakeAllowed: boolean;
  retakeApprovedBy?: string;
  ndaAcceptedAt?: TsLike;
  lastLoginAt?: TsLike;
}

/** The candidate identity carried by the signed session cookie / returned by /api/academy/me. */
export interface AcademyPrincipal {
  uid: string;
  name: string;
  username: string;
  status: AcademyStatus;
  currentStage: AcademyStage;
}

/** Shape returned to the manager UI (never includes passwordHash). */
export interface AcademyStageResult { stage: number; score: number; passed: boolean; }

export interface AcademyCandidateSummary {
  id: string;
  name: string;
  username: string;
  status: AcademyStatus;
  currentStage: AcademyStage;
  createdByName?: string;
  retakeAllowed: boolean;
  results?: AcademyStageResult[];
}
