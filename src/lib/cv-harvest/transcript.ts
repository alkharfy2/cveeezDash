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
 * Reuses the existing `extractClientInfo` flow rather than adding a second
 * extraction prompt: it already knows the CVeeez service list, already runs on
 * the rotating Gemini key pool, and already returns Arabic-aware output. A
 * parallel prompt would be a second thing to keep in sync with the service
 * catalogue, and the catalogue is a closed union that pricing and payroll match
 * literally.
 */

import { extractClientInfo } from '@/ai/flows/whatsapp-ai';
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

  let info: Awaited<ReturnType<typeof extractClientInfo>>;
  try {
    info = await extractClientInfo({ messages: text });
  } catch (e) {
    notices.push({
      level: 'warn',
      message: `تعذّر تحليل المحادثة: ${e instanceof Error ? e.message.slice(0, 80) : 'خطأ غير معروف'}`,
    });
    return out;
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
