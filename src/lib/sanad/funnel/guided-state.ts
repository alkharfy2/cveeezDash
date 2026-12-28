/**
 * The guided conversation (owner, 2026-12-25, DECISIONS #171): one question at a time, the three jobs before anything about
 * consent or price, and the CV questions asked in the chat before the payment. New customers only, on a share the owner sets
 * (`sanad_config/chat`); everybody else keeps the classic flow in engine.ts.
 */
import type { MilitaryStatus } from '../match/types';
import type { SanadRoleId, SanadTrack } from '../jobs/roles';
import type { Degree, JobAd, Licence } from './ad-details';
import type { QuestionDispatch } from './types';

export type ChatStyle = 'guided' | 'classic';

/** What a list may use besides the field and the place, and which ads were already shown. */
export interface JobGuide { exclude?: string[]; years?: number | null; age?: number | null; degree?: Degree | null; licence?: Licence | null; minSalary?: number | null }
/** The ad behind a listed job, for the questions asked about it and for the job they choose. */
export interface FoundJob { vacancyId: string; track: SanadTrack; roleId: SanadRoleId | null; ad: JobAd }

export interface GuidedJob extends FoundJob {
  titleAr: string;
  employerAr: string | null;
  placeAr: string | null;
  onlyFor?: 'male' | 'female';
}

/** `ask` … `offer` come before the consent; `method` is the consent itself; from `questions` on the customer's data is collected. */
export type GuidedStep = 'ask' | 'closed' | 'confirm' | 'jobs' | 'why' | 'none' | 'offer' | 'plans' | 'method' | 'questions' | 'together' | 'old_cv' | 'pay' | 'done';

/** The one thing the step waits for. */
export type GuidedAsk = 'work' | 'kind' | 'licence' | 'years' | 'place' | 'salary'
  | 'name' | 'age' | 'home' | 'education' | 'job' | 'lasted' | 'duties' | 'check' | 'more' | 'military' | 'phone';

export interface PastJob { work: string; lasted?: string; duties?: string[] }
export interface GuidedCv {
  name?: string; age?: number; home?: string; education?: string; military?: MilitaryStatus; phone?: string;
  jobs: PastJob[];
  /** Lines Sanad wrote for the last job; they count once the customer says they are true. */
  draft?: string[];
  /** «كل الأسئلة مرة واحدة»: their messages as they wrote them. */
  notes?: string[];
}

export interface GuidedState {
  step: GuidedStep;
  ask?: GuidedAsk;
  /** The message that asked it: a bare number answers only a question that arrived. */
  question?: (QuestionDispatch & { version: string }) | null;
  /** The question (its `atMs`) whose number typed too early was already passed over once. */
  earlyFor?: number;
  /** Asked once each; without an answer the search goes on. */
  told?: GuidedAsk[];
  /** Sanad said who it is. */
  greeted?: true;
  /** Counted once as a new customer, whatever their first message was. */
  started?: true;
  /** They named work or a place: the search began. */
  routed?: true;
  /** The CV question they are at, the one before it, and whether it was asked again. */
  at?: GuidedAsk;
  /** How they chose to give their data. */
  method?: 1 | 2 | 3;
  before?: GuidedAsk;
  retried?: true;
  years?: number;
  age?: number;
  /** Only what they said for sure: «دبلوم», «بكالوريوس», «معنديش شهادة». */
  degree?: Degree;
  licence?: Licence;
  minSalary?: number;
  /** The name of a field Sanad does not search, in their own words. */
  closed?: string;
  jobs?: GuidedJob[];
  /** Nothing in their own place: the list came from the nearest one. */
  farther?: boolean;
  /** They turned the farther ones down: only their own place counts, until they name another. */
  near?: true;
  seen?: string[];
  chosen?: GuidedJob;
  cv?: GuidedCv;
  /** Everything the CV needs is here. */
  ready?: true;
  /** The last file before the questions, and the step it came at: the next pages of it get no answer of their own. */
  fileSaid?: GuidedStep;
  fileAtMs?: number;
  /** The way to apply for the chosen job went out after they approved the CV. */
  routeSent?: true;
  /** One reminder after the greeting, or the daily look for a job that fits (`untilMs`). */
  nudge?: { kind: 'greeting' | 'watch'; dueAtMs: number; untilMs?: number } | null;
}

/** The field they pay for: of their profile, or of the job they chose when the money comes before the data. */
export const customerTrack = (state: { profile?: { track: SanadTrack | null } | null; guided?: GuidedState | null } | null | undefined): SanadTrack | null =>
  state?.profile?.track ?? state?.guided?.chosen?.track ?? null;
