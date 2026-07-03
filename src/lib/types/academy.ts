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
  /** Stage-3 AI recommendation (NOT authoritative — the manager's resolve sets `status`). */
  examOutcome?: ExamOutcome;
  /** Set once the manager provisions the real dashboard account (D8 handoff). */
  promotedUserUid?: string;
  promotedAt?: TsLike;
}

export type ExamOutcome = 'pass' | 'fail' | 'borderline';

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
  examOutcome?: ExamOutcome;
  promotedUserUid?: string;
}

// ── Stage-2 coaching + Stage-3 exam + manager review/audit (Admin-SDK-only writes) ──

/** One graded exam conversation, stored compactly on the ExamSession (candidate never sees scores). */
export interface ExamGradedEntry {
  simId: string;
  label: string;
  weightedScore: number;
  hardFailCount: number;
  reachedClose: boolean;
  graderError: boolean;
  verdict: 'excellent' | 'good' | 'needs_work' | 'fail';
  correction: { idealModel: string; whatWasWrong: string; quotedTraineeLine: string };
}

/** `academy_exam_session/{uid}` — one summative Stage-3 battery per candidate. */
export interface ExamSession {
  userId: string;
  status: 'active' | 'finalized';
  order: string[];               // battery persona ids, served by servedCount
  servedCount: number;
  gradedResults: ExamGradedEntry[];
  aiOutcome?: ExamOutcome;
  aiDetail?: { mean: number; margin: number; closeRate: number; hardFailConvos: number; n: number };
  startedAt?: TsLike;
  decidedAt?: TsLike;
}

/** `academy_coaching/{uid}_{batch}` — the every-10 pattern report. */
export interface CoachingReport {
  userId: string;
  batchIndex: number;
  perDimensionAvg: Record<string, number>;
  hardFailFrequency: number;
  reachedCloseRate: number;
  avgLatencyMs: number;
  patternNotes: string[];
  createdAt?: TsLike;
}

export type ReviewReason = 'borderline' | 'ai_fail' | 'ai_pass' | 'grader_error';

/** `academy_review/{id}` — the manager is the FINAL certification authority (spec H6). */
export interface ReviewItem {
  userId: string;
  examSessionId: string;
  reason: ReviewReason;
  aiVerdict: ExamOutcome;
  aiOutcomeDetail?: { mean: number; margin: number; closeRate: number; hardFailConvos: number; n: number };
  resolved: boolean;
  humanVerdict?: 'pass' | 'fail';
  reviewedBy?: string;
  reviewedByName?: string;
  at: TsLike;
  resolvedAt?: TsLike;
}

/** `academy_audit/{id}` — append-only. */
export interface AuditEntry {
  action: 'activate' | 'review_resolve' | 'retake';
  candidateId: string;
  userUid?: string;
  by: string;
  byName?: string;
  at: TsLike;
  meta?: Record<string, unknown>;
}

// ── Personas (P2 — built from `purchased` conversations, redacted) ──
export type PersonaArchetype =
  | 'objector_bought' | 'hesitant_bought' | 'urgent' | 'gulf' | 'upsell' | 'direct';

export interface PersonaTurn { role: 'customer' | 'moderator'; text: string; }

export interface AcademyPersona {
  archetype: PersonaArchetype;
  sourceMode: 'replay' | 'seeded' | 'synthetic';
  label: string;
  profile?: string | null;
  industry?: string | null;
  market?: string | null;
  difficulty: 1 | 2 | 3 | 4 | 5;
  openingMessage: string;
  replayTranscript: PersonaTurn[];    // real conversation (internal training only)
  redactedTranscript: PersonaTurn[];  // PII-stripped (for the LLM grader)
  closeReference: string[];           // the winning close (redacted) — grading ground truth
  sourceConversationId?: string;
  createdAt?: TsLike;
}
