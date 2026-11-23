import { compositionParts, type CompositionInput } from './email';
import { composed, template, wordCount, type ComposedText } from './segments';

/** The application orchestrator catches all composition errors and fails closed. */
export function composeKit(input: CompositionInput): { cover: ComposedText } {
  const p = compositionParts(input);
  if (!p.name) throw new Error('Kit name unavailable in target language');
  const coverFor = (skills: boolean) => composed([template(`greeting.${p.lang}`), ...p.application, ...p.identity,
    ...(skills ? p.skills : []), template(`attached.${p.lang}`), ...p.closing]);
  let cover = coverFor(true);
  if (wordCount(cover.text) > 80) cover = coverFor(false);
  if (wordCount(cover.text) > 80) throw new Error('Kit too long');
  return { cover };
}
/** Display labels are supplied from the posting by Phase J. Strip contacts even if they occur in a title. */
export function kitMessageAr(record: { kit: { cover: ComposedText; applyUrl: string } | null;
  title?: string; employerName?: string | null; postingId?: string }, itemNumber: number): string {
  if (!record.kit || !Number.isInteger(itemNumber) || itemNumber < 1) throw new Error('Invalid kit item');
  const clean = (s: string) => s.replace(/https?:\/\/\S+|www\.\S+|\S+@\S+|(?:[\w-]+\.)+[a-z]{2,}(?:\/\S*)?|\+?[\d\u0660-\u0669][\d\u0660-\u0669\s().-]{5,}[\d\u0660-\u0669]/giu, '').replace(/\s+/gu, ' ').trim();
  const job = record.title ?? record.kit.cover.segments.find(s => s.kind === 'job' && s.field === 'title')?.text ?? 'الوظيفة';
  const employer = record.employerName ?? record.kit.cover.segments.find(s => s.kind === 'job' && s.field === 'employer')?.text;
  const cover = record.kit.cover.segments.map(s => s.kind === 'job' ? clean(s.text) : s.text).join('');
  return `${clean(job)}${employer ? ` — ${clean(employer)}` : ''}، الملف المفصّل مرفق.\n${record.kit.applyUrl}\nلو الموقع طلب خطاب تقديم، انسخ النص ده:\nلما تقدّم ابعتلي «قدّمت ${itemNumber}»\n\n${cover}`;
}
