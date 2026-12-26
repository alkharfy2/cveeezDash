import { createHash } from 'node:crypto';
import { textHash } from '../gateway/ownership';
import * as copy from './copy';
import { CARD_CHOICES, CARD_HEAD } from './profile';
import { consentNoticeVersion, noticeCovers } from './question-dispatch';

/** The question a reply ends with. The send queue needs it apart from the answer above it: an answer always reaches the customer, a question only
 * while it is still the one to ask. */
export interface OpenAsk {
  /** Two asks with one topic wait for the same thing, however they are worded. */
  topic: string;
  /** Where the question starts in the text; its length when the question cannot be taken off (a price list with accounts, a menu inside an answer). */
  at: number;
  /** 2: the whole question (the consent notice, the card). 1: a short repeat that only makes sense under it. */
  weight: 1 | 2;
  /** The wording or the content they answer: another notice, another card. */
  version?: string;
}
/** Kept on the gateway conversation for each message that reached the customer, newest last. */
export interface SentAsk { h: string; atMs: number; subjectId?: string; ref?: string; ask?: OpenAsk }
export const SENT_KEPT = 4;

/** One message, with the line about the AI or without it. */
export const sentHash = (text: string): string => textHash(copy.withoutAiNotice(text));
/** They have read that line under an earlier reply: this one, written before that arrived, goes without it. */
export function withoutNotice<R extends { text: string; ask?: OpenAsk }>(reply: R): Pick<R, 'text' | 'ask'> {
  const text = copy.withoutAiNotice(reply.text), { ask } = reply, cut = reply.text.length - text.length;
  return { text, ...(ask ? { ask: ask.at > reply.text.indexOf(copy.AI_NOTICE) ? { ...ask, at: ask.at - cut } : ask } : {}) };
}

export const askHash = (text: string): string => createHash('sha256').update(text).digest('hex').slice(0, 12);
const SEARCH_NOW = '\nأدوّرلك دلوقتي؟ ابعت 1.';
/** Under «وصلني الملف ✅»: that the file arrived is an answer, the choices are not. */
const FILE_CHOICES = copy.CONSENT_FILE_WAITING.slice(copy.CONSENT_FILE_WAITING.indexOf('\n'));
/** The question as the last thing in the text. The longest wins, so a list is not read as its last line. */
const ENDINGS: readonly (readonly [topic: string, text: string, weight: 1 | 2])[] = ([
  ['start', copy.ROUTING_QUESTION, 2], ['start', copy.ROUTING_ASK, 2], ['start', copy.ROUTING_REASK, 1],
  ['search', copy.ASK_JOB_SEARCH, 1], ['search', copy.JOB_SEARCH_HELP, 2],
  ['place', copy.ASK_JOB_PLACE, 1], ['place', copy.ASK_JOB_PLACE_HELP, 1],
  ['field', copy.ASK_JOB_FIELD, 1], ['field', copy.ASK_JOB_FIELD_LIST, 1], ['kind', copy.ASK_ENGINEERING, 1],
  ['consent', copy.CONSENT_REASK, 1], ['consent', FILE_CHOICES, 1],
  ['work', copy.ASK_CV, 1], ['work', copy.ASK_EXPERIENCE, 1], ['work', copy.ASK_EXPERIENCE_REASK, 1], ['work', copy.ASK_CV_REASK, 1],
  ['other_field', copy.PICK_FIELD_AGAIN, 1], ['pages', copy.PHOTO_ACK, 1], ['pages', copy.COLLECT_HINT, 1],
  ['card', copy.CARD_REASK, 1], ['card', SEARCH_NOW, 1], ['edit', copy.EDIT_ASK, 1],
  ['offer', copy.PAYWALL_MENU, 1], ['offer', copy.START_PROMPT, 1], ['reason', copy.ASK_REASON, 1],
] as [string, string, 1 | 2][]).sort((a, b) => b[1].length - a[1].length);
/** One question however it is worded: the open one and the list after it wait for the same words. */
const ANY_WORDING: ReadonlySet<string> = new Set(['search', 'place', 'field', 'kind', 'work', 'other_field', 'pages', 'edit', 'reason']);
/** Answers that hold a question inside them: they stand for a newer question, and nothing of theirs is ever cut. */
const ASKS_INSIDE: readonly string[] = [copy.JOB_FIELDS_MENU, copy.RECEIPT_PROMPT, copy.PICK_METHOD_AGAIN, copy.METHOD_NOTED, copy.VOICE_NEEDS_CONSENT];

/** Null: nothing in the text is known to wait for an answer. The text then always leaves as it is. */
export function openAsk(text: string): OpenAsk | null {
  const card = text.indexOf(CARD_HEAD);
  if (card >= 0 && text.endsWith(CARD_CHOICES)) return { topic: 'card', at: card, weight: 2, version: askHash(text.slice(card)) };
  const notice = consentNoticeVersion(text);
  if (notice !== null) {
    // The details are the answer to a question about privacy: only the question under them can be old.
    const whole = text === copy.CONSENT_DETAILS ? copy.CONSENT_DETAILS.slice(copy.PRIVACY_DETAILS.length) : text.endsWith(copy.CONSENT_NOTICE) ? copy.CONSENT_NOTICE : text;
    return { topic: 'consent', at: text.length - whole.length, weight: 2, version: notice };
  }
  const end = ENDINGS.find(([, ask]) => text.endsWith(ask) && (ask !== FILE_CHOICES || text.endsWith(copy.CONSENT_FILE_WAITING)));
  if (end) return { topic: end[0], at: text.length - end[1].length, weight: end[2], ...(end[0] === 'offer' ? { version: 'word' } : {}) };
  if (copy.paymentListOf(text) !== null || ASKS_INSIDE.some(one => text.includes(one))) return { topic: 'inside', at: text.length, weight: 1 };
  if (copy.isOfferQuestion(text)) {
    const last = text.lastIndexOf('\n') + 1, apart = copy.isOfferQuestion(text.slice(last)) && !text.startsWith(copy.CHOOSE_PLAN);
    return { topic: 'offer', at: apart ? last : text.startsWith(copy.CHOOSE_PLAN) ? 0 : text.length, weight: 1, version: copy.offerVersion(text) };
  }
  return null;
}

/** Lines that only say «I heard you», or lead into the question under them: without it there is nothing left to send. */
const LEAD_INS: readonly string[] = [copy.DETAIL_NOTED, copy.SAME_SEARCH, copy.LATE_REPLY, copy.NEXT_STEP_FREE];
/** What is left to say once the question is taken off, or null when that is nothing. */
function withoutAsk(text: string, ask: OpenAsk): string | null {
  let body = text.slice(0, ask.at).trimEnd();
  for (const lead of LEAD_INS) if (body.endsWith(lead)) body = body.slice(0, -lead.length).trimEnd();
  return !body || /^(?:تمام|حاضر|ماشي)[\s.،!👍👌✅🙏]*$/u.test(body) ? null : body;
}

/** «لو يناسبك شغل هنا، …», a list whose last line is the question: one sentence, and half of it is never sent. */
const halfSaid = (text: string, ask: OpenAsk): boolean => /[•:،,-]$/u.test(text.slice(0, ask.at).trimEnd());

/** `seen` is on their screen: does it already ask what `next` asks? */
function asksAlready(seen: OpenAsk, next: OpenAsk): boolean {
  if (seen.topic !== next.topic || next.topic === 'inside') return false;
  if (ANY_WORDING.has(next.topic)) return true;
  if (next.topic === 'offer') return seen.version === next.version || seen.version === 'choice';
  // A short repeat is only ever written under the whole question. The whole question itself is another one when its wording or its content changed.
  return next.weight === 1 || seen.weight === 2 && (next.topic === 'consent' ? noticeCovers(seen.version, next.version) : seen.version === next.version);
}
/** The copy on their screen proves this very question was read, so an answer to it counts (`questionDispatchPatch`). */
const proves = (seen: OpenAsk | undefined, asked: OpenAsk): boolean => !!seen
  && asksAlready(seen, asked) && seen.weight >= asked.weight;

export interface QueuedReply { text: string; ask?: OpenAsk; stage?: string; subjectId?: string }
/** A question waiting to leave, while replies to what they wrote after it are waiting behind it: only the newest question goes. */
function overtaken(ask: OpenAsk, stage: string | undefined, later: readonly QueuedReply[]): boolean {
  return later.some(next => {
    // Another step: whatever this one asked was answered.
    if (next.stage && stage && next.stage !== stage) return true;
    if (!next.ask) return false;
    // The short repeat needs the whole question above it: the whole one goes, and the repeat is dropped as already on their screen.
    if (asksAlready(ask, next.ask)) return ask.weight === next.ask.weight && withoutAsk(next.text, next.ask) !== null;
    return true;
  });
}
/** Written before our last question reached them, and asking the same thing again: they are about to read it. */
function onScreen(reply: QueuedReply, triggerAtMs: number, sent: readonly SentAsk[]): { copy: boolean; seen: SentAsk } | null {
  const h = sentHash(reply.text);
  for (const seen of [...sent].reverse()) {
    if (seen.atMs < triggerAtMs || seen.subjectId !== reply.subjectId) return null;
    if (seen.h === h) return { copy: true, seen };
    if (seen.ask) return reply.ask && asksAlready(seen.ask, reply.ask) ? { copy: false, seen } : null;
  }
  return null;
}

export type ReplyDecision =
  /** `asks`: it holds a question that a message they just wrote may have answered. */
  | { send: 'whole'; asks: boolean }
  /** `text`: what is left without the question; null when that is nothing. `proof`: the message on their screen that asked this very question. */
  | { send: 'rest'; text: string | null; dropped: 'copy' | 'on_screen' | 'newer'; proof: SentAsk | null };
/** One live question. `triggerAtMs`: when they wrote what this reply answers. `later`: replies to newer messages, waiting behind it. `sent`: what reached them. */
export function decideReply(reply: QueuedReply, triggerAtMs: number, later: readonly QueuedReply[], sent: readonly SentAsk[]): ReplyDecision {
  const { ask } = reply, shown = onScreen(reply, triggerAtMs, sent);
  if (shown?.copy) return { send: 'rest', text: null, dropped: 'copy', proof: shown.seen };
  if (!ask || ask.at >= reply.text.length || halfSaid(reply.text, ask)) return { send: 'whole', asks: false };
  if (!shown && !overtaken(ask, reply.stage, later)) return { send: 'whole', asks: true };
  const rest = withoutAsk(reply.text, ask);
  // The same answer again, already read or about to be: once is enough.
  const said = rest === null || later.some(next => next.text.includes(rest)) || !!onScreen({ text: rest, subjectId: reply.subjectId }, triggerAtMs, sent)?.copy;
  return { send: 'rest', text: said ? null : rest, dropped: shown ? 'on_screen' : 'newer', proof: shown && proves(shown.seen.ask, ask) ? shown.seen : null };
}
