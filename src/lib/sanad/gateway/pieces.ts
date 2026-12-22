import * as grammar from '../funnel/grammar';
import { experienceDetail, saysSearch } from '../funnel/job-search';
import type { GatewayWorkItem } from './work';

/** Stages where a customer describes the job or their experience in several short messages. */
const STAGES: ReadonlySet<string | undefined> = new Set([undefined, 'new', 'routing', 'job_search', 'awaiting_cv', 'collecting']);
const NEAR_MS = 10 * 60_000;
const OTHER_INTENTS: ReadonlySet<string | null> = new Set(['cv', 'no_cv', 'both', 'mixed', 'price']);

/** «كول سنتر» … «من الجيزة» … «معنديش خبرة»: a piece of one request. Anything with an answer of its own (a question, a
 * price, a yes/no, a command, an advert) is not a piece: it always gets its own turn. */
export function requestPiece(text: string): boolean {
  return !!text.trim() && text.length <= 400 && !/[?؟]/u.test(text)
    && grammar.controlMention(text) === null && grammar.yesNo(text) === null && grammar.paywallIntent(text) === null
    && !OTHER_INTENTS.has(grammar.routingIntent(text)) && !grammar.humanHandoffRequest(text) && !grammar.complaintRequest(text)
    && !grammar.collectDone(text) && !grammar.looksLikeJobPost(text)
    && (saysSearch(text) || experienceDetail(text));
}
type Piece = Pick<GatewayWorkItem, 'kind' | 'control' | 'quotedRef' | 'atMs'>;
/** Read `item` together with the message right after it instead of answering each one. */
export function joinsNext(stage: string | undefined, item: Piece, text: string, next: Piece, nextText: string): boolean {
  return STAGES.has(stage) && [item, next].every(p => p.kind === 'text' && p.control === null && !p.quotedRef)
    && next.atMs - item.atMs <= NEAR_MS && requestPiece(text) && requestPiece(nextText);
}
