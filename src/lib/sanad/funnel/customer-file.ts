/**
 * The customer's file (#176): what was said in the chat and what is worth remembering about them, kept in the conversation and gone with it (an erasure, or the
 * 90 days). Every model that reads or answers them gets this, so nobody has to tell Sanad anything twice.
 */
import { normalizeLoose } from '../../funnel/arabic';
import { GOVERNORATE_LABEL_AR, METRO_LABEL_AR, ROLE_LABEL_AR } from '../match/reasons';
import { SANAD_TRACK_LABEL_AR } from '../tracks';
import { scrubContacts } from './scrub';
import type { FunnelState } from './types';

export interface CustomerFile {
  /** The last things both sides said, oldest first; phones, e-mails and links are taken out. */
  talk: { by: 'customer' | 'sanad'; text: string; atMs: number; /** The length and a sum of a message of ours that is kept shortened. */ whole?: string }[];
  /** One line each, in Arabic, newest last. */
  notes: string[];
  /** Readings used in the current 24 hours. */
  read?: { sinceMs: number; count: number };
  /** Our last answers in a model's own words, in a row. */
  answered?: number;
}
const MAX_TALK = 14, MAX_NOTES = 10, THEIR_CHARS = 260, OUR_HEAD = 170, OUR_TAIL = 150;
/** A long message of ours: how it began and the question it ended with. */
function inTalk(text: string): { text: string; whole?: string } {
  const flat = scrubContacts(text.replace(/\s+/gu, ' '));
  if (flat.length <= OUR_HEAD + OUR_TAIL) return { text: flat };
  return { text: `${flat.slice(0, OUR_HEAD).trim()} … ${flat.slice(-OUR_TAIL).trim()}`, whole: `${flat.length}.${[...flat].reduce((sum, char) => (sum * 31 + char.codePointAt(0)!) % 2_147_483_647, 7)}` };
}
/** Is this, word for word, the last thing we said to them? */
export function saidLast(file: CustomerFile | null | undefined, text: string): boolean {
  const last = file?.talk.filter(({ by }) => by === 'sanad').at(-1), now = inTalk(text);
  return !!last && last.text === now.text && last.whole === now.whole;
}
export function fileTurn(file: CustomerFile | null | undefined, said: string | null, replies: readonly string[], atMs: number): CustomerFile {
  const talk = [...file?.talk ?? []], theirs = said?.trim() ? scrubContacts(said).slice(0, THEIR_CHARS) : '';
  if (theirs) talk.push({ by: 'customer', text: theirs, atMs });
  for (const text of replies) if (text.trim()) talk.push({ by: 'sanad', ...inTalk(text), atMs });
  return { ...(file ?? { notes: [] }), talk: talk.slice(-MAX_TALK) };
}
/** Words every second note has: two notes that share only these are not the same. */
const COMMON = /^(?:عايز|عاوز|محتاج|شغل|يشتغل|تشتغل|بيشتغل|بتشتغل|وظيف|دلوقت|حالي|معا|عند|عنده|لازم|ممكن|مناسب|يناسب|ينفع|هينفع|مينفع|مينفعش|علي|عشان|علشان|جدا|اوي|كمان|برضو|قبل|بعد|ساع|كان|اللي|حاج)$/u;
const wordsOf = (note: string): Set<string> => new Set(normalizeLoose(note).split(/[^\p{L}\p{N}]+/u)
  .map(word => word.replace(/^و(?=\p{L}{3})/u, '').replace(/^(?:[بفك]?ال|لل)(?=\p{L}{3})/u, '').replace(/(?:ها|ه|ي|ت)$/u, '')).filter(word => (word.length > 2 || /^\d+$/u.test(word)) && !COMMON.test(word)));
const refuses = (note: string): boolean => /(?:^| )(?:مش|بلاش|من غير|رافض\S*|م\S{2,}ش)(?= |$)/u.test(normalizeLoose(note));
/** «معاها ولدين ولازم ترجع قبل 4» comes back later as «ظروفها صعبة، ومحتاجة ترجع قبل الساعة 4 عشان ولادها»: each thing is kept once, in its fuller wording. What they say now wins over what they said before. */
export function fileNote(file: CustomerFile, note: string): CustomerFile {
  let notes = file.notes;
  for (const thing of note.split(/[،,؛;.\n]/u).map(part => part.trim().replace(/^و(?=\p{L}{3})/u, '')).filter(part => part.length > 3)) {
    const words = wordsOf(thing);
    const same = notes.filter(old => { const others = wordsOf(old), shared = [...words].filter(word => others.has(word)).length; return old === thing || shared > 0 && shared / Math.min(words.size, others.size) >= 0.6; });
    const fuller = same.find(old => wordsOf(old).size > words.size && refuses(old) === refuses(thing));
    notes = [...notes.filter(old => !same.includes(old)), fuller ?? thing];
  }
  return { ...file, notes: notes.slice(-MAX_NOTES) };
}
export const talkLines = (file: CustomerFile | null | undefined, count = 6): string[] => (file?.talk ?? []).slice(-count).map(({ by, text }) => `${by === 'customer' ? 'customer' : 'Sanad'}: ${text}`);
/** The same as questions and answers, for whoever answers next. */
export function talkPairs(file: CustomerFile | null | undefined, count = 4): { q: string; a: string }[] {
  const pairs: { q: string; a: string }[] = [];
  for (const { by, text } of file?.talk ?? []) {
    if (by === 'customer') pairs.push({ q: text, a: '' });
    else { const last = pairs.at(-1); if (last) last.a = [last.a, text].filter(Boolean).join(' ').slice(0, 400); }
  }
  return pairs.filter(pair => pair.a).slice(-count);
}

/** What is known about them, in lines. The code says it, never a model. */
export function fileLines(s: FunnelState): string[] {
  const js = s.jobSearch, g = s.guided, p = s.profile, field = js?.field ?? s.wantedField ?? null, place = js?.place;
  const wants = p?.roleIds.length ? p.roleIds.map(id => ROLE_LABEL_AR[id]).join('، ') : field ? field.roleId ? ROLE_LABEL_AR[field.roleId] : SANAD_TRACK_LABEL_AR[field.track] : js?.any ? 'أي شغل متاح' : null;
  const where = p?.cityText ?? (js?.remoteOnly ? 'من البيت' : place?.governorate ? GOVERNORATE_LABEL_AR[place.governorate] : place?.metro ? METRO_LABEL_AR[place.metro] : null);
  const years = p?.years ?? g?.years, gender = p?.gender ?? s.heardGender;
  return [
    wants && `المجال: ${wants}`, where && `المدينة: ${where}`, years != null && `الخبرة: ${years === 0 ? 'من غير خبرة' : `${years} سنة`}`, g?.age && `السن: ${g.age}`,
    gender && (gender === 'female' ? 'female' : 'male'), g?.minSalary && `أقل مرتب يناسبه: ${g.minSalary}`,
    s.avoid && [...s.avoid.tracks ?? [], ...s.avoid.roleIds ?? []].length > 0 && `قال إنه مش عايز: ${[...(s.avoid.tracks ?? []).map(id => SANAD_TRACK_LABEL_AR[id]), ...(s.avoid.roleIds ?? []).map(id => ROLE_LABEL_AR[id])].join('، ')}`,
    ...(s.file?.notes ?? []),
  ].filter((line): line is string => !!line);
}
