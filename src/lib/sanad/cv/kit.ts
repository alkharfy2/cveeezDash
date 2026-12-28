import { compositionParts, type CompositionInput } from './email';
import { composed, template, wordCount, type ComposedText } from './segments';

const cleanKitLabel = (s: string) => s.replace(/https?:\/\/\S+|www\.\S+|\S+@\S+|(?:[\w-]+\.)+[a-z]{2,}(?:\/\S*)?|\+?[\d\u0660-\u0669][\d\u0660-\u0669\s().-]{5,}[\d\u0660-\u0669]/giu, '').replace(/\s+/gu, ' ').trim();

const shortenerHosts = new Set(['bit.ly', 'tinyurl.com', 't.co', 'goo.gl', 'cutt.ly', 'rb.gy', 'is.gd', 'ow.ly', 'shorturl.at']);

function kitDestinationAr(applyUrl: string): string {
  try {
    const url = new URL(applyUrl);
    if (url.protocol !== 'http:' && url.protocol !== 'https:') return '';
    const host = url.hostname;
    const caution = shortenerHosts.has(host.replace(/^www\./u, ''))
      ? '\nخد بالك: ده لينك مختصر بيخفي الموقع النهائي؛ اتأكد منه قبل ما تبعت بياناتك.' : '';
    return `\nدومين لينك التقديم: ${host}${caution}`;
  } catch {
    return '';
  }
}

/** Keep the apply URL intact; oversized URLs go in the following cover text. */
export function kitCaptionAr(kit: { title: string; employerLabel: string; applyUrl: string }, itemNumber: number): string {
  const instruction = `\nلما تقدّم ابعتلي «قدّمت ${itemNumber}»`;
  const destination = kitDestinationAr(kit.applyUrl);
  const action = `${destination}\n${kit.applyUrl}${instruction}`;
  const job = `${itemNumber}. ${cleanKitLabel(kit.title).slice(0, 80)} — ${cleanKitLabel(kit.employerLabel).slice(0, 60)}، الملف المفصّل مرفق.`;
  if (action.length > 850) return job + destination + instruction;
  return job.slice(0, 900 - action.length) + action;
}

/** The application orchestrator catches all composition errors and fails closed. */
export function composeKit(input: CompositionInput): { cover: ComposedText } {
  const p = compositionParts(input);
  // A CV approved without a name still gets its kit: the cover closes without one (#183).
  // A name that exists but cannot be written in this language still stops here.
  if (!p.name && input.selection.sections.name) throw new Error('Kit name unavailable in target language');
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
  const clean = cleanKitLabel;
  const job = record.title ?? record.kit.cover.segments.find(s => s.kind === 'job' && s.field === 'title')?.text ?? 'الوظيفة';
  const employer = record.employerName ?? record.kit.cover.segments.find(s => s.kind === 'job' && s.field === 'employer')?.text;
  const cover = record.kit.cover.segments.map(s => s.kind === 'job' ? clean(s.text) : s.text).join('');
  return `${clean(job)}${employer ? ` — ${clean(employer)}` : ''}، الملف المفصّل مرفق.${kitDestinationAr(record.kit.applyUrl)}\n${record.kit.applyUrl}\nراجع شروط الإعلان قبل ما تقدّم؛ ممكن يكون طالب بيانات أو عنوان معيّن.\nلو الموقع طلب خطاب تقديم، انسخ النص ده:\nلما تقدّم ابعتلي «قدّمت ${itemNumber}»\n\n${cover}`;
}
