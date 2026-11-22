/**
 * The four places a client's CV data can already be hiding, and how to get it.
 *
 * Every collector returns CANDIDATES, never a decision — see ./types.ts for why.
 * Every collector degrades: a source that fails contributes nothing and records
 * a notice, because a harvest that throws because one PDF was corrupt is a
 * harvest nobody will press twice.
 */

import { answeredAsNone, type CvDataInput } from '@/lib/funnel/completeness';
import { varsToCvData } from '@/lib/funnel/runtime';
import { structureCVFromDocument } from '@/ai/flows/cv-from-document';
import { importCvFromFile } from '@/ai/flows/cv-import-from-file';
import { looksLikeCvExtraction, structuredToCvData } from './structured-to-cv-data';
import { R2_PUBLIC_URL } from '@/lib/r2';
import type { HarvestCandidates, HarvestField, HarvestNotice, HarvestSource } from './types';

/**
 * Latin-only placeholders. The Arabic ones are NOT listed here on purpose.
 *
 * An earlier version kept an Arabic list and matched it with
 * `JUNK.has(t.toLowerCase())` — which is wrong twice over: `toLowerCase()` does
 * nothing to Arabic, and Arabic refusals arrive in many orthographies (مفيش /
 * مافيش, لا يوجد / لايوجد, أ/ا/إ, ة/ه). A hand-written set matches one spelling
 * and lets the rest through, so a client's refusal becomes their "answer" and
 * gets pre-selected into the CV.
 *
 * The project already maintains that lexicon properly, in one place, with
 * normalisation: `answeredAsNone` in funnel/completeness.ts. Use it — CLAUDE.md
 * also forbids duplicating helpers that already live in src/lib.
 */
const JUNK_LATIN = new Set(['', '-', '--', 'na', 'n/a', 'null', 'undefined', 'none']);

/**
 * Any letter or digit, in any script we handle.
 *
 * A value made only of punctuation carries nothing, and enumerating the
 * punctuation is a losing game — the first real run of this feature wrote
 * `clientLinkedIn: ".."` onto a live task, because the placeholder list had '-'
 * and '--' but not '..'. It would equally have accepted '...', '_', '/', '—'.
 * Ask the question the other way round: does it contain a single character that
 * could carry meaning?
 */
const HAS_CONTENT = /[\p{L}\p{N}]/u;

/**
 * TEMPLATE PLACEHOLDERS a client never replaced.
 *
 * Clients download a CV template, fill in some of it, and send it. Measured on
 * a live task: the extractor faithfully read `YOUR NAME` off the page and it
 * became this client's name. Faithful is exactly the problem — the placeholder
 * really is what the document says, so nothing downstream has any reason to
 * doubt it, and it prints on a CV that goes to a paying customer.
 *
 * Matched whole-value only. A CV legitimately containing the words "your name"
 * inside a sentence is not a placeholder, and a substring match would eat it.
 */
const PLACEHOLDER = new RegExp(
  '^(?:'
  + 'your\\s*(?:full\\s*)?name(?:\\s*here)?|full\\s*name|first\\s*last|name\\s*here'
  + '|your\\s*(?:job\\s*)?title(?:\\s*here)?|job\\s*title|position\\s*here'
  + '|your\\s*email(?:\\s*here)?|email(?:\\s*address)?\\s*here|email@example\\.com|example@(?:example|email)\\.com'
  + '|your\\s*phone(?:\\s*number)?|phone\\s*(?:number\\s*)?here|123[-\\s]?456[-\\s]?7890|0{6,}'
  + '|lorem\\s*ipsum.*'
  + '|اسمك(?:\\s*هنا)?|الاسم\\s*هنا|اكتب\\s*اسمك|المسمى\\s*الوظيفي\\s*هنا|بريدك\\s*الإلكتروني'
  + ')$',
  'iu',
);

export function clean(v: unknown): string {
  if (typeof v !== 'string') return '';
  const t = v.trim();
  if (!t) return '';
  if (!HAS_CONTENT.test(t)) return '';
  if (JUNK_LATIN.has(t.toLowerCase())) return '';
  // A template's own filler, which reads as real data to everything downstream.
  if (PLACEHOLDER.test(t)) return '';
  // Normalised, Arabic-aware refusal detection — the shared lexicon.
  if (answeredAsNone(t)) return '';
  return t;
}

function add(
  into: HarvestCandidates,
  field: HarvestField,
  value: unknown,
  source: HarvestSource,
  origin: string,
  confidence: number,
) {
  const v = clean(value);
  if (!v) return;
  const list = (into[field] ||= []);
  // Same text from two places is corroboration, not a second option to choose
  // between — showing it twice would make the reviewer scroll past duplicates
  // to find a real alternative.
  if (list.some((c) => c.value.trim() === v)) return;
  list.push({ value: v, source, origin, confidence });
}

/** Pour a whole CvDataInput in under one source/origin. */
function addAll(
  into: HarvestCandidates,
  data: CvDataInput,
  source: HarvestSource,
  origin: string,
  confidence: number,
) {
  const fields: HarvestField[] = [
    'clientName', 'clientJobTitle', 'clientEmail', 'clientPhone', 'clientEducation',
    'clientExperience', 'clientSkills', 'clientLinkedIn', 'clientCountry',
    'clientIndustry', 'englishLevel', 'achievements', 'clientSummary',
  ];
  for (const f of fields) add(into, f, (data as Record<string, unknown>)[f], source, origin, confidence);
}

// ── 1. The funnel's own collected answers ───────────────────────────────────

/**
 * `funnelState.vars` on the conversation doc.
 *
 * The highest-value source in the system and, until now, thrown away: the
 * funnel asks the client each question directly, runs a correction pass when
 * they fix an earlier answer, and then uses the result once to generate. Nothing
 * ever copied it onto the task.
 */
export function fromFunnelVars(conv: Record<string, unknown> | null): HarvestCandidates {
  const out: HarvestCandidates = {};
  const state = conv?.funnelState as { vars?: Record<string, string> } | undefined;
  if (!state?.vars) return out;
  addAll(out, varsToCvData(state.vars), 'funnel', 'إجابة العميل في المحادثة', 0.95);
  return out;
}

// ── 2. What the task already holds ──────────────────────────────────────────

/**
 * What the task already holds — separating what a HUMAN put there from what a
 * previous run of this same feature put there.
 *
 * `harvestedFields` is written by the apply route and names exactly the fields
 * harvest itself filled. Those are echoes of an earlier extraction, not a
 * moderator's knowledge, so they are emitted as `task-echo` and rank below a
 * fresh read of the client's file. See SOURCE_PRECEDENCE for what this fixed.
 */
export function fromTask(task: Record<string, unknown>): HarvestCandidates {
  const out: HarvestCandidates = {};
  const harvested = new Set(
    Array.isArray(task.harvestedFields) ? (task.harvestedFields as unknown[]).map(String) : [],
  );

  // Split the task into two views so each half carries the right provenance.
  // Field-by-field rather than wholesale: a task routinely mixes both, with a
  // name typed at QuickCreate sitting beside an experience block harvest wrote.
  const human: Record<string, unknown> = {};
  const echo: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(task)) {
    (harvested.has(k) ? echo : human)[k] = v;
  }

  addAll(out, human as CvDataInput, 'task', 'مسجّل في المهمة', 0.9);
  addAll(out, echo as CvDataInput, 'task-echo', 'من سحب سابق للمهمة', 0.6);
  return out;
}

// ── 3. Files the client uploaded ────────────────────────────────────────────

/**
 * Mime types worth spending a Gemini call on.
 *
 * Deliberately NOT "anything the model might cope with". Every entry here is a
 * paid multimodal call against a key pool that has already been exhausted once
 * in this project's history, so an audio file or a 12MB video must not silently
 * become a CV-extraction attempt.
 */
const READABLE = /^(application\/pdf|image\/(jpeg|jpg|png|webp|heic|heif))$/i;

/** Vercel gives the function ~1GB; a CV is never close. Guards a bad URL. */
const MAX_FILE_BYTES = 12 * 1024 * 1024;

export interface FileRef {
  url: string;
  /** Short human label, e.g. "old_cv/1723456.pdf". */
  label: string;
}

/**
 * Fetch a public R2 object and hand it to the CV importer.
 *
 * The URLs are public, unsigned and permanent by design (see src/lib/r2.ts), so
 * a plain fetch is the whole story — the same pattern visual-qc and the payment
 * analyser already use.
 */
/**
 * SSRF lock: only our OWN R2 objects may be fetched.
 *
 * These URLs are not trusted input. They come from `task.*Urls` and from
 * `message.content.mediaUrl`, and firestore.rules let an authenticated
 * moderator create `whatsapp_messages` documents client-side — so the value is
 * attacker-influenced. Without this, a crafted URL turns a staff-authenticated
 * route into a request forger against the cloud metadata endpoint or anything
 * else reachable from the function.
 *
 * A prefix lock on R2_PUBLIC_URL rather than a blocklist of private ranges,
 * because that is the guard this repo already uses for exactly this problem
 * (/api/whatsapp/media-proxy, /api/waha/send-media) and a blocklist is a
 * guessing game against DNS rebinding and redirects.
 */
function isOwnR2Url(raw: string): boolean {
  if (!R2_PUBLIC_URL) return false;
  try {
    const u = new URL(raw);
    if (u.protocol !== 'https:') return false;
    return raw.startsWith(`${R2_PUBLIC_URL}/`);
  } catch {
    return false;
  }
}

/** A CV download is a few MB from our own bucket; anything slower is stuck. */
const FETCH_TIMEOUT_MS = 20_000;

async function readOneFile(
  ref: FileRef,
  notices: HarvestNotice[],
  /** Absolute stop time for the whole harvest, shared with fromFiles. */
  deadlineMs?: number,
): Promise<{ data: CvDataInput; label: string } | null> {
  if (!isOwnR2Url(ref.url)) {
    notices.push({ level: 'warn', message: `تخطّينا ${ref.label} — رابط من مصدر غير موثوق` });
    return null;
  }
  try {
    const res = await fetch(ref.url, {
      // A redirect off our bucket would defeat the prefix lock above.
      redirect: 'error',
      signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
    });
    if (!res.ok) {
      // Deliberately NOT echoing the upstream status: this response goes back
      // to the caller, and reflecting a fetched host's status code turns the
      // route into a probe. The server log keeps the detail.
      console.warn('[harvest] file fetch failed', ref.label, res.status);
      notices.push({ level: 'warn', message: `تعذّر تحميل ${ref.label}` });
      return null;
    }

    const mime = (res.headers.get('content-type') || '').split(';')[0].trim();
    if (!READABLE.test(mime)) {
      // Not a warning: a certificate photo in .tiff or a .docx is a perfectly
      // normal thing for a client to send. It is just not something this
      // extractor reads.
      notices.push({ level: 'info', message: `تخطّينا ${ref.label} — نوع غير مقروء (${mime || 'غير معروف'})` });
      return null;
    }

    const buf = Buffer.from(await res.arrayBuffer());
    if (buf.length > MAX_FILE_BYTES) {
      notices.push({ level: 'warn', message: `تخطّينا ${ref.label} — الملف أكبر من 12 ميجا` });
      return null;
    }

    /**
     * The STRUCTURED extractor, not the flat one.
     *
     * `structureCVFromDocument` reads the file visually (PDF or image, scanned,
     * Arabic or bilingual) and returns roles with their bullet points, skills
     * as a list, and the summary transcribed in full. The flat
     * `importCvFromFile` used here before returned comma-joined strings, and a
     * measured run on a real client's CV lost ~25 accomplishment bullets, the
     * entire summary, and the boundaries between skills.
     */
    const dataUrl = `data:${mime};base64,${buf.toString('base64')}`;

    /**
     * SHARE the remaining time with the fallback instead of spending it all.
     *
     * A fixed 55 s budget here was self-defeating: the harvest's whole window is
     * ~90 s, so a structured read that used its full allowance left the flat
     * fallback too little time to finish, and a run that should have degraded
     * gracefully reported "فشلت قراءة" and contributed nothing at all. Measured
     * twice on the same PDF — once it fell back successfully, once it did not.
     *
     * So the structured attempt gets at most HALF of what is actually left, and
     * is skipped entirely when there is not enough for both. A worse read beats
     * no read.
     */
    const remainingMs = deadlineMs ? deadlineMs - Date.now() : 90_000;
    const structuredMs = Math.min(35_000, Math.floor(remainingMs / 2));
    const worthTrying = structuredMs >= 15_000;

    let parsed: Awaited<ReturnType<typeof structureCVFromDocument>> | null = null;
    if (worthTrying) try {
      parsed = await structureCVFromDocument(
        {
          fileDataUrl: dataUrl,
          // Transcribe in the CV's OWN language. Harvest is a read: translating
          // here would put words on the task the client never wrote, and the
          // editor's language tools are where a deliberate switch belongs.
          language: 'en',
        },
        // Short attempts, several of them, inside whatever share was computed
        // above. The failure mode here is a DEAD KEY, not a slow model — so
        // three quick tries across different keys beat one long wait on the
        // first, which is how a 40 s default spent an entire budget proving one
        // key was still dead.
        {
          attemptTimeoutMs: Math.max(12_000, Math.floor(structuredMs / 3)),
          totalBudgetMs: structuredMs,
          maxAttempts: 4,
        },
      );
    } catch (e) {
      notices.push({
        level: 'warn',
        message: `القراءة المفصّلة فشلت لـ${ref.label} — رجعنا للقراءة المبسّطة`,
      });
      console.warn('[harvest] structured read failed', ref.label, e);
    }

    if (parsed && looksLikeCvExtraction(parsed)) {
      return { data: structuredToCvData(parsed), label: ref.label };
    }

    /**
     * FALL BACK RATHER THAN READ NOTHING.
     *
     * The structured extractor is the better reader — roles keep their bullets,
     * skills keep their boundaries, the summary survives. But it is Gemini-only
     * (a media prompt cannot run on the text-only fallback providers), so when
     * the key pool is exhausted it returns nothing at all. Without this the
     * switch to it made harvest strictly WORSE than the flat extractor it
     * replaced: measured on a live task, `filesRead: 0` where the old path had
     * read the same PDF successfully.
     *
     * Better data when we can get it; the old data when we cannot; never none.
     */
    const flat = await importCvFromFile(buf.toString('base64'), mime).catch(() => null);
    if (!flat) {
      notices.push({ level: 'warn', message: `فشلت قراءة ${ref.label}` });
      return null;
    }
    // A payment receipt or a national ID would otherwise contribute a "name"
    // and a "country" that belong to a document nobody asked us to read.
    if (!flat.isCv) {
      notices.push({ level: 'info', message: `${ref.label} مش سيرة ذاتية — اتجاهل` });
      return null;
    }
    return { data: flat as CvDataInput, label: ref.label };
  } catch (e) {
    notices.push({
      level: 'warn',
      message: `خطأ في ${ref.label}: ${e instanceof Error ? e.message.slice(0, 80) : 'غير معروف'}`,
    });
    return null;
  }
}

/**
 * Read every candidate file, newest first, and stop at `maxFiles`.
 *
 * Sequential, not parallel, and that is on purpose: each call burns a Gemini
 * key from a rotating pool, and firing six at once is how a pool gets rate
 * limited into the fallback chain for every other feature in the app.
 */
export async function fromFiles(
  refs: FileRef[],
  maxFiles: number,
  notices: HarvestNotice[],
  /**
   * Absolute time by which this must stop starting new work.
   *
   * Four sequential multimodal calls can outrun the function's 120s ceiling,
   * and a platform kill is the worst possible outcome: the moderator waits a
   * full minute, gets nothing, and every Gemini call and Firestore read already
   * spent is thrown away. Stopping early and returning what we have keeps the
   * spend and gives them a usable — if shorter — review table.
   */
  deadlineMs?: number,
): Promise<{ candidates: HarvestCandidates; read: number; skipped: number }> {
  const out: HarvestCandidates = {};
  let read = 0;

  const take = refs.slice(0, maxFiles);
  let skipped = refs.length - take.length;
  if (skipped > 0) {
    // Never truncate silently. A moderator who thinks all eight attachments
    // were read will not go looking in the two that were not.
    notices.push({ level: 'info', message: `فيه ${skipped} ملف زيادة مقرأناهمش (الحد ${maxFiles})` });
  }

  for (let i = 0; i < take.length; i++) {
    if (deadlineMs && Date.now() > deadlineMs) {
      const left = take.length - i;
      skipped += left;
      notices.push({
        level: 'warn',
        message: `وقفنا عند ${read} ملف — الوقت خلص وفاضل ${left}. اضغط تاني لو محتاج الباقي.`,
      });
      break;
    }
    const got = await readOneFile(take[i], notices, deadlineMs);
    if (!got) continue;
    read++;
    // 0.85: an extraction from the client's real CV is strong evidence, but it
    // is still a model reading a layout — below anything a human typed.
    addAll(out, got.data, 'file', `من ملف ${got.label}`, 0.85);
  }

  return { candidates: out, read, skipped };
}

// ── 4. The conversation itself ──────────────────────────────────────────────

/**
 * Turn message docs into the flattened transcript the extractor expects.
 *
 * Voice notes contribute their TRANSCRIPTION. Without this a client who
 * answered three questions by voice — completely normal here — reads as a
 * client who never answered, and the harvest quietly returns less than the
 * chat visibly contains.
 */
export function flattenTranscript(messages: Record<string, unknown>[]): string {
  const lines: string[] = [];
  for (const m of messages) {
    if (m.privacy === 'sanad') continue;
    const content = (m.content || {}) as Record<string, unknown>;
    const who = m.direction === 'inbound' ? 'العميل' : 'الموظف';

    const text = clean(content.text) || clean(content.caption) || clean(content.transcription);
    if (text) {
      lines.push(`${who}: ${text}`);
      continue;
    }
    // Name the attachment rather than dropping the turn. "العميل: [ملف]"
    // preserves the shape of the conversation, so the model does not read two
    // unrelated turns as one exchange.
    if (m.type === 'image' || m.type === 'document') {
      lines.push(`${who}: [${m.type === 'image' ? 'صورة' : 'ملف'}${clean(content.fileName) ? ` — ${clean(content.fileName)}` : ''}]`);
    }
  }
  return lines.join('\n');
}

/** Message docs that carry a fetchable image/PDF, newest first. */
export function mediaFromMessages(
  messages: Record<string, unknown>[],
  notices: HarvestNotice[],
): FileRef[] {
  const refs: FileRef[] = [];
  let unrecoverable = 0;

  for (const m of [...messages].reverse()) {
    if (m.privacy === 'sanad') continue;
    if (m.direction !== 'inbound') continue;
    if (m.type !== 'image' && m.type !== 'document') continue;
    const content = (m.content || {}) as Record<string, unknown>;
    const url = clean(content.storedMediaUrl) || clean(content.mediaUrl);
    if (!url) {
      // The sales line never re-hosts inbound media: it stores a bare Meta
      // mediaId, and Meta expires those. The bytes are simply gone. Say so —
      // an empty files section reads as "the client sent nothing", which would
      // send a moderator back to the chat to look for a file that no longer
      // exists anywhere.
      unrecoverable++;
      continue;
    }
    refs.push({ url, label: clean(content.fileName) || (m.type === 'image' ? 'صورة من المحادثة' : 'ملف من المحادثة') });
  }

  if (unrecoverable > 0) {
    notices.push({
      level: 'warn',
      message: `${unrecoverable} مرفق في المحادثة مش متخزّن عندنا ومش ممكن نقراه — لازم تشوفه بنفسك في الشات`,
    });
  }
  return refs;
}
