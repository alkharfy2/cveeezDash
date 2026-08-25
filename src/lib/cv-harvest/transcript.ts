/**
 * Last-resort source: infer the client's details from the chat itself.
 *
 * Deliberately the LOWEST-precedence collector. Everything above it is
 * something a person actually wrote into a field; this is a model reading a
 * conversation, and it is the only source capable of inventing a fact that was
 * never stated. It earns its place because the common real case — a client who
 * typed their history in three long WhatsApp messages and never uploaded
 * anything — is invisible to every other source.
 *
 * Structured with the SAME reader a CV file goes through, so a client who typed
 * their history into WhatsApp gets the same shape as one who uploaded a PDF —
 * roles with their own bullets, one skill per line. It used to run only
 * `extractClientInfo`, the sales webhook's general reader, whose contract is a
 * "brief summary" and one comma-separated line of skills; a task with no
 * uploaded CV therefore received none of the structural work the file path got.
 *
 * `extractClientInfo` remains the fallback. It is tuned for a sales thread that
 * may barely discuss a CV, and it is better than nothing when the structurer
 * finds no career in the conversation at all.
 */

import { extractClientInfo } from '@/ai/flows/whatsapp-ai';
import { structureCVFromPDFText } from '@/ai/flows/cv-from-pdf-text';
import { looksLikeCvExtraction, structuredToCvData } from './structured-to-cv-data';
import { clean } from './sources';
import type { HarvestCandidates, HarvestField, HarvestNotice } from './types';

/**
 * Cap on the transcript handed to the model.
 *
 * A real client thread is ~8 messages; the known pathological funnel case is
 * 107. This is a character budget rather than a message count because one
 * pasted CV in a single message can be longer than fifty normal turns.
 */
const MAX_TRANSCRIPT_CHARS = 24_000;

export async function fromTranscript(
  transcript: string,
  notices: HarvestNotice[],
): Promise<HarvestCandidates> {
  const out: HarvestCandidates = {};
  if (transcript.trim().length < 20) return out;

  // Trim from the FRONT. The end of a conversation holds the corrections
  // ("لا الاسم غلط، اسمي…") and the most recent state of every answer; the
  // opening is greetings and pricing. Cutting the tail would preferentially
  // discard the truth.
  let text = transcript;
  if (text.length > MAX_TRANSCRIPT_CHARS) {
    text = text.slice(-MAX_TRANSCRIPT_CHARS);
    notices.push({
      level: 'info',
      message: 'المحادثة طويلة — حلّلنا آخر جزء منها فقط',
    });
  }

  // 0.6 across the board — visibly below every human-entered source, so the
  // dialog pre-selects a transcript guess ONLY when nothing better exists.
  const push = (field: HarvestField, value: string | undefined) => {
    // Through the SAME normalised filter as every other collector. Without it
    // the model's own placeholders leak straight into the CV: extractClientInfo
    // is free to answer «غير محدد» for a field the chat never mentioned, and
    // since transcript is often the ONLY source for that field, that placeholder
    // becomes the pre-selected value and gets written to the task.
    const v = clean(value);
    if (!v) return;
    // The extractor's explicit "not specified" sentinel — an answer about the
    // absence of an answer, never a value.
    if (v === 'غير محدد') return;
    (out[field] ||= []).push({
      value: v,
      source: 'transcript',
      origin: 'مستخرج من نص المحادثة',
      confidence: 0.6,
    });
  };

  /**
   * STRUCTURE the chat, the same way a CV file is structured.
   *
   * `extractClientInfo` is the sales webhook's general-purpose reader: it
   * returns `experience` as a "brief summary" and `skills` as one
   * comma-separated line. That is the flat shape every structural fix this
   * month was made to escape — pipe headers, per-role bullets, one skill per
   * line — so a task WITHOUT an uploaded CV silently received none of them.
   *
   * That is not a rare corner. Measured on a live order (an ATS CV, English,
   * paid): no `oldCvUrls` at all, everything harvested from WhatsApp, and the
   * result was one collapsed role plus a skills field that ran courses,
   * computer literacy, languages, soft skills and HOBBIES together in a single
   * blob.
   *
   * A transcript is text, and `structureCVFromPDFText` structures CV text — so
   * both sources now produce the same shape, and everything downstream stops
   * caring where the data came from. `extractClientInfo` stays the fallback:
   * it is tuned for a sales chat that may barely mention a CV, and it is
   * better than nothing when the structurer finds no career in the thread.
   */
  let info: Awaited<ReturnType<typeof extractClientInfo>> | null = null;
  try {
    const structured = await structureCVFromPDFText({ cvText: text, language: 'en' } as never);
    if (structured && looksLikeCvExtraction(structured)) {
      const asData = structuredToCvData(structured);
      for (const [field, value] of Object.entries(asData)) {
        push(field as HarvestField, typeof value === 'string' ? value : undefined);
      }
      /**
       * Return only on a RESULT WORTH KEEPING, not merely on a call that
       * returned.
       *
       * The structurer covers a superset of the fields the chat reader does, so
       * a rich result makes the second call pure cost. But `looksLikeCvExtraction`
       * asks whether the output is CV-SHAPED, not whether it is full — a thread
       * where the client mentioned one job title and their city passes it and
       * yields two fields. Returning there threw away the reader that is
       * actually tuned for conversational asides ("أنا من السعودية", an email
       * typed mid-chat), for no reason other than that the first call did not
       * throw.
       *
       * Both sets of candidates can coexist: `push` appends, the dialog shows
       * each with its origin, and a moderator picks. So the only thing at stake
       * is one model call, spent solely on the thin results that need it.
       */
      const filled = Object.keys(out).length;
      if (filled >= 5 && out.clientName && out.clientExperience) return out;
    }
  } catch (e) {
    notices.push({
      level: 'info',
      message: `الهيكلة من المحادثة فشلت — رجعنا للقراءة المبسّطة (${e instanceof Error ? e.message.slice(0, 60) : 'خطأ'})`,
    });
  }

  try {
    info = await extractClientInfo({ messages: text });
  } catch (e) {
    notices.push({
      level: 'warn',
      message: `تعذّر تحليل المحادثة: ${e instanceof Error ? e.message.slice(0, 80) : 'خطأ غير معروف'}`,
    });
    return out;
  }


  push('clientName', info.name);
  push('clientJobTitle', info.jobTitle);
  push('clientEducation', info.education);
  push('clientExperience', info.experience);
  push('clientSkills', info.skills);
  push('clientCountry', info.country);
  push('clientEmail', info.email);
  push('clientLinkedIn', info.linkedIn);

  return out;
}

/**
 * The service/language/urgency the chat points at.
 *
 * Kept separate from the field candidates because these are not CV CONTENT —
 * they are order metadata, they map onto `Task.services[]` rather than onto the
 * profile, and conflating them would put a service type in a review table whose
 * every other row is a line of the client's CV.
 */
export async function serviceHintFromTranscript(
  transcript: string,
): Promise<{ service?: string; language?: string; urgency?: string; summary?: string } | null> {
  if (transcript.trim().length < 20) return null;
  try {
    const info = await extractClientInfo({ messages: transcript.slice(-MAX_TRANSCRIPT_CHARS) });
    return {
      service: info.requestedService && info.requestedService !== 'غير محدد' ? info.requestedService : undefined,
      language: info.language && info.language !== 'غير محدد' ? info.language : undefined,
      urgency: info.urgency,
      summary: info.summary,
    };
  } catch {
    return null;
  }
}
