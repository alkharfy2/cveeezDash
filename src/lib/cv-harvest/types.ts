/**
 * Harvest — pull a client's CV data out of everything we already hold.
 *
 * The moderator's first button. Today a task is created by reading the chat and
 * retyping the answers into a form, which is slow, lossy, and the reason tasks
 * born from QuickCreate / the funnel / a night sale arrive with every client
 * field null. Everything needed is already in Firestore and R2: the funnel's own
 * collected answers, the task's fields, the PDF or photo the client uploaded,
 * and the conversation itself.
 *
 * ── The design decision that shapes this whole module ──────────────────────
 *
 * Harvest does NOT merge sources into one answer and write it.
 *
 * Merging looks tidier and is wrong. Sources disagree in ways only a human can
 * settle: the funnel var says "محاسب", the uploaded CV says "Senior Accountant
 * at Sudatel", the transcript says "بشتغل في المحاسبة من ٥ سنين". A merge picks
 * one and silently destroys the other two — and it is not obvious which is
 * right, because it depends on what the client is applying for.
 *
 * So every source contributes a CANDIDATE, all candidates for a field are kept
 * with a label saying exactly where each came from, and the moderator picks. The
 * highest-precedence candidate is pre-selected so the common case is one click,
 * but nothing is written that a human did not see. An extraction that quietly
 * overwrites a moderator's correction is worse than no extraction at all.
 */

import type { CvDataInput } from '@/lib/funnel/completeness';

/** The fields harvest can fill. Deliberately the funnel's own contract. */
export type HarvestField = keyof CvDataInput;

/**
 * Where a value came from, in precedence order (highest first).
 *
 * - `funnel`     the client answered a direct question and the answer survived
 *                the funnel's own correction pass. The only source the CLIENT
 *                confirmed.
 * - `task`       a moderator already typed it. Human-entered, so trusted — but
 *                it may be a placeholder from a hurried QuickCreate.
 * - `file`       extracted from a CV/certificate the client uploaded. Usually
 *                the RICHEST source for experience and education, but an
 *                extraction, so it can misread a layout.
 * - `transcript` inferred from the chat by an LLM. Last, always: it is the only
 *                source that can invent something that was never said.
 */
export type HarvestSource = 'funnel' | 'task' | 'file' | 'transcript';

export const SOURCE_PRECEDENCE: HarvestSource[] = ['funnel', 'task', 'file', 'transcript'];

/** Arabic labels for the review table. */
export const SOURCE_LABEL: Record<HarvestSource, string> = {
  funnel: 'إجابة العميل',
  task: 'المهمة',
  file: 'ملف مرفوع',
  transcript: 'المحادثة',
};

export interface FieldCandidate {
  value: string;
  source: HarvestSource;
  /**
   * Precise, human-checkable provenance — "من ملف old_cv/1723.pdf",
   * "من رسالة العميل ٣/٨ ٩:١٢". A moderator asked to approve a value they
   * cannot trace will either approve everything or nothing; naming the exact
   * origin is what makes the review a real decision.
   */
  origin: string;
  /** 0-1. Drives ordering within a source and the UI's confidence hint. */
  confidence: number;
}

/** All candidates per field, best first. Empty/absent = nothing found. */
export type HarvestCandidates = Partial<Record<HarvestField, FieldCandidate[]>>;

/** Something the moderator must know that is NOT a field value. */
export interface HarvestNotice {
  level: 'info' | 'warn';
  message: string;
}

export interface HarvestReport {
  candidates: HarvestCandidates;
  /**
   * The pre-selected pick per field — the top candidate by precedence. What the
   * dialog checks by default, and what the moderator can override.
   */
  suggested: Partial<Record<HarvestField, string>>;
  notices: HarvestNotice[];
  stats: {
    messagesRead: number;
    filesRead: number;
    filesSkipped: number;
    fromCache: boolean;
  };
  /** Completeness of `suggested`, using the funnel's own gate. */
  completeness: {
    canGenerate: boolean;
    score: number;
    blocking: string[];
    soft: string[];
  };
}

/**
 * Order the review table follows. Not alphabetical and not the interface order:
 * this is roughly the order the information appears on a CV, so a moderator
 * scanning the dialog is scanning the document they are about to produce.
 */
export const FIELD_ORDER: HarvestField[] = [
  'clientName',
  'clientJobTitle',
  'clientIndustry',
  'clientPhone',
  'clientEmail',
  'clientLinkedIn',
  'clientCountry',
  'clientExperience',
  'clientEducation',
  'clientSkills',
  'englishLevel',
  'achievements',
];

export const FIELD_LABEL: Record<HarvestField, string> = {
  clientName: 'الاسم',
  clientJobTitle: 'المسمى الوظيفي',
  clientIndustry: 'المجال',
  clientPhone: 'التليفون',
  clientEmail: 'الإيميل',
  clientLinkedIn: 'لينكدإن',
  clientCountry: 'الدولة',
  clientExperience: 'الخبرة',
  clientExperienceList: 'الخبرة (مفصّلة)',
  clientEducation: 'التعليم',
  clientSkills: 'المهارات',
  englishLevel: 'مستوى الإنجليزي',
  achievements: 'الإنجازات',
};
