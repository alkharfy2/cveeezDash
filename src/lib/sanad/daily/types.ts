export interface DigestItem {
  n: number; applicationId: string; allocId: string; channel: 'email' | 'kit';
  title: string; employerLabel: string; city: string | null;
  contentHash: string;
}
/** The item mapping is created once. Only delivery/turn metadata may change afterwards. */
export interface Digest {
  convId: string; ymd: string; createdAtMs: number; subjectId: string; items: DigestItem[];
  status: 'built' | 'skipped'; reason?: string; turnCommittedAtMs?: number; deliveredAtMs?: number;
}
export type DigestSelection = { kind: 'numbers'; numbers: number[] } | { kind: 'all' } | { kind: 'none' };
export type DigestReply = { kind: 'clarify' } | { kind: 'result'; approved: number[]; refused: { n: number; reason: string }[]; declined: boolean };
