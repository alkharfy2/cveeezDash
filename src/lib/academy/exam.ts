// Stage-1 exam logic — SERVER ONLY.
// Builds an attempt (options shuffled per question so position carries no signal),
// serves an answer-free view to the client, and grades server-side.
import { QUESTION_BANK, STAGE1_PASS_THRESHOLD, type BankQuestion } from '@/lib/academy/question-bank';

/** Stored in the attempt doc (server-only): shuffled options + the correct index. */
export interface StoredQuestion { id: string; options: string[]; correctIndex: number; }
/** Sent to the client — NEVER includes correctIndex. */
export interface ServedQuestion {
  id: string; category: string; difficulty: number; text: string; options: string[];
}

function shuffle4(): number[] {
  const a = [0, 1, 2, 3];
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
}

/** Fresh stage-1 attempt: bank sorted by difficulty (progressive), options shuffled. */
export function buildStageOne(): StoredQuestion[] {
  const sorted = [...QUESTION_BANK].sort((a, b) => a.difficulty - b.difficulty);
  return sorted.map((q) => {
    const order = shuffle4();
    return {
      id: q.id,
      options: order.map((i) => q.options[i]),
      correctIndex: order.indexOf(0), // index 0 was the authored-correct option
    };
  });
}

const BY_ID = new Map<string, BankQuestion>(QUESTION_BANK.map((q) => [q.id, q]));

/** Answer-free view of the stored attempt questions, for the client. */
export function servedQuestions(stored: StoredQuestion[]): ServedQuestion[] {
  return stored.map((s) => {
    const q = BY_ID.get(s.id);
    return {
      id: s.id,
      category: q?.category ?? 'product',
      difficulty: q?.difficulty ?? 1,
      text: q?.text ?? '',
      options: s.options,
    };
  });
}

export interface Stage1Result { correct: number; total: number; score: number; passed: boolean; }

export function gradeStageOne(stored: StoredQuestion[], answers: Record<string, number>): Stage1Result {
  let correct = 0;
  for (const s of stored) if (answers[s.id] === s.correctIndex) correct++;
  const total = stored.length;
  const score = total ? correct / total : 0;
  return { correct, total, score, passed: score >= STAGE1_PASS_THRESHOLD };
}
