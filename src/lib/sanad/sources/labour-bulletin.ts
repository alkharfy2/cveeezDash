import { normalizeText } from '@/lib/funnel/arabic';
import { openPdf } from '../cv/pdf-gate';
import { resolvePlace } from '../jobs/places';
import type { RawPosting } from './types';

/**
 * The Ministry of Labour's «النشرة القومية للتشغيل» (#160): a PDF with one company a page, its jobs with how many people each needs, the
 * conditions, the address and the number to call. Mostly workers and technicians outside Cairo. The PDF carries its text, so it is read by
 * code from the position of each word: no model, no cost, and no number that is not in the file.
 */
export interface BulletinIssue { number: number; url: string; postedAtMs: number; validThroughMs: number }

/** The page where the ministry puts up every publication it has, one tab for each (#163). */
export const BULLETIN_LIST_URL = `https://www.labour.gov.eg/ar/${encodeURIComponent('الإصدارات')}/`;
const SECTION = 'النشرة القومية للتشغيل';
export interface ListedIssue { title: string; url: string; number: number | null }
const plainText = (html: string) => html.replace(/&#(?:x([\da-f]{1,6})|(\d{1,7}));/giu, (_, hex, dec) => String.fromCodePoint(Math.min(0x10ffff, hex ? parseInt(hex, 16) : Number(dec))))
  .replace(/&quot;/gu, '"').replace(/&amp;/gu, '&').replace(/\s+/gu, ' ').trim();
const issueNumber = (text: string): number | null => { const n = /العدد[\s_-]*(\d{1,3})(?!\d)/u.exec(normalizeText(text))?.[1]; return n ? Number(n) : null; };

/** The files under the bulletin's own tab, in the page's order. Null when the page is not laid out as we know it: never a guess from another tab. */
export function listedIssues(html: string): ListedIssue[] | null {
  const tabs = [...html.matchAll(/<li id="\d+"[^>]*>([^<]*)<\/li>/gu)].map(tab => plainText(tab[1])), panes = html.split('class="law-pane"').slice(1);
  const at = tabs.indexOf(SECTION);
  if (at < 0 || panes.length <= at) return null;
  const found = new Map<string, ListedIssue>();
  for (const [tag] of panes[at].matchAll(/<a\b[^>]*>/gu)) {
    const attribute = (name: string) => plainText(new RegExp(`\\s${name}="([^"]*)"`, 'u').exec(tag)?.[1] ?? '');
    const href = attribute('href'), title = attribute('title');
    // Whatever kind of file it is: one that is no PDF is reported, not passed over.
    if (!/^\/media\/[^?#]+\.\w{2,5}$/u.test(href)) continue;
    const url = new URL(href, BULLETIN_LIST_URL).href;
    found.set(url, { title, url, number: issueNumber(title) ?? issueNumber(href) });
  }
  return found.size ? [...found.values()] : null;
}

const MONTHS = ['يناير', 'فبراير', 'مارس', 'ابريل', 'مايو', 'يوني[وه]', 'يولي[وه]', 'اغسطس', 'سبتمبر', 'اكتوبر', 'نوفمبر', 'ديسمبر'];
const MONTH_RE = new RegExp(`(?<!\\p{L})[ولب]?(?:${MONTHS.map(month => `(${month})`).join('|')})(?!\\p{L})`, 'gu');
const endOfMonth = (year: number, month: number) => Date.UTC(year, month + 1, 0, 21, 59, 59);
/** Its last day to apply: the end of the last month its title names («تقديم شهر ديسمبر»). Inside, issue 38 still says November, so the title decides.
 * Without a year: the nearest such month to `aroundMs`. Null when the title names no month. */
export function titleDeadline(title: string, aroundMs: number): number | null {
  const text = normalizeText(title), named = [...text.matchAll(MONTH_RE)].at(-1);
  if (!named) return null;
  const month = named.slice(1).findIndex(Boolean), stated = [...text.matchAll(/(?<!\d)20\d\d(?!\d)/gu)].at(-1)?.[0], year = new Date(aroundMs).getUTCFullYear();
  return stated ? endOfMonth(Number(stated), month)
    : [year - 1, year, year + 1].map(y => endOfMonth(y, month)).sort((a, b) => Math.abs(a - aroundMs) - Math.abs(b - aroundMs))[0];
}
/** Every issue seen went up inside the month it was for. */
export const uploadDeadline = (uploadedMs: number): number => { const d = new Date(uploadedMs); return endOfMonth(d.getUTCFullYear(), d.getUTCMonth()); };
export interface BulletinJob { title: string; note: string; count: number }
export interface BulletinPage { page: number; employer: string; jobs: BulletinJob[]; conditions: string[]; address: string; contacts: string[] }
export type BulletinSkip = 'not_a_company' | 'unreadable' | 'interviews_dated';

/** A word with its place: x from the left, y of its middle from the top, and the size of its letters. */
export interface BulletinWord { text: string; x0: number; x1: number; y: number; height: number }
export interface BulletinSheet { width: number; height: number; /** Null when the page's letters and places do not agree. */ words: BulletinWord[] | null }
type Line = BulletinWord;
const MARKS = /[\u064B-\u0652\u0640\u200E\u200F\u202A-\u202E\u2066-\u2069]/gu, arabic = /\p{Script=Arabic}/u;

/** «لا» is one glyph, and the places come with the letters of a word turned around: «عملاء» as «عمالء». The glyphs themselves settle it, one by one. */
export async function bulletinSheets(pdf: Uint8Array): Promise<BulletinSheet[]> {
  const { pdfjs, task } = await openPdf(pdf, { maxImageSize: 1 }); // the drawings are not read
  try {
    const document = await task.promise, sheets: BulletinSheet[] = [];
    for (let n = 1; n <= document.numPages; n++) {
      const page = await document.getPage(n), { width, height } = page.getViewport({ scale: 1 });
      const content = await page.getTextContent({ disableNormalization: true }), operators = await page.getOperatorList();
      const glyphs = operators.fnArray.flatMap((fn, i) => fn === pdfjs.OPS.showText
        ? (operators.argsArray[i][0] as unknown[]).flatMap(glyph => glyph && typeof glyph === 'object' && 'unicode' in glyph && String(glyph.unicode).trim() ? [String(glyph.unicode)] : []) : []);
      let at = 0;
      let words: BulletinWord[] | null = [];
      for (const item of content.items) {
        if (!('str' in item) || !item.str.trim()) continue;
        const letters = item.str.replace(/\s/gu, ''), own: string[] = [];
        while (at < glyphs.length && own.join('').length < letters.length) own.push(glyphs[at++]);
        if ([...own.join('')].sort().join('') !== [...letters].sort().join('')) { words = null; break; }
        const text = (arabic.test(letters) ? own.reverse().join('').replace(/[\dA-Za-z]{2,}/g, run => [...run].reverse().join('')) : item.str.trim()).replace(MARKS, '');
        const [, , , , x, y] = item.transform as number[];
        if (text) words.push({ text, x0: x, x1: x + item.width, y: height - y - item.height / 2, height: item.height });
      }
      sheets.push({ width, height, words });
      page.cleanup();
    }
    return sheets;
  } finally { await task.destroy(); }
}

/** Words of one row, right to left. A gap wider than a space starts another line: «150   عامل نسيج» is a number and a title. */
function linesOf(words: readonly BulletinWord[]): Line[] {
  const rows: BulletinWord[][] = [];
  for (const word of [...words].sort((a, b) => a.y + a.height / 2 - b.y - b.height / 2 || b.x1 - a.x1)) {
    const row = rows.at(-1);
    if (row && Math.abs(row[0].y + row[0].height / 2 - word.y - word.height / 2) < 1.5) row.push(word); else rows.push([word]);
  }
  const lines: Line[] = [];
  for (const row of rows) {
    let last: Line | undefined;
    for (const word of row.sort((a, b) => b.x1 - a.x1)) {
      const gap = last ? last.x0 - word.x1 : Infinity;
      if (!last || gap > Math.min(last.height, word.height) * 0.6) lines.push(last = { ...word });
      // «ويزي» and «د» touch each other: one word, printed in two pieces.
      else { last.text += (gap > word.height * 0.08 ? ' ' : '') + word.text; last.x0 = Math.min(last.x0, word.x0); }
    }
  }
  return lines.map(line => ({ ...line, text: line.text.replace(/(?<=[\dA-Za-z])(?=\p{Script=Arabic})|(?<=\p{Script=Arabic})(?=[\dA-Za-z])/gu, ' ').replace(/ ([–-])(?=\S)/gu, ' $1 ')
    // Printed with the number on the wrong side of its mark: «مواقع العمل 6: أكتوبر», «12 • ساعة عمل», «26 + يوم عمل».
    .replace(/(\d+) ?([:+•]) ?(?=\p{Script=Arabic})/gu, '$2 $1 ').replace(/(\d+) ([–-]) (?=(?:يوم|أيام|ساعة|ساعات) )/gu, '$2 $1 ')
    .replace(/\s+([:،.])/gu, '$1').replace(/:(?=\S)/gu, ': ').replace(/\s+/gu, ' ').trim() }));
}
const byRow = (a: Line, b: Line) => a.y - b.y || b.x1 - a.x1;

const ISSUE_FOOTER = /العدد (\d{1,3})(?!\d)/u;
/** The number most of its pages carry at the foot, for an issue whose title and file name have none. */
export function printedNumber(sheets: readonly BulletinSheet[]): number | null {
  const votes = new Map<number, number>();
  for (const sheet of sheets) {
    const n = linesOf(sheet.words ?? []).filter(line => line.y > sheet.height * 0.93).map(line => ISSUE_FOOTER.exec(line.text)?.[1]).find(Boolean);
    if (n) votes.set(Number(n), (votes.get(Number(n)) ?? 0) + 1);
  }
  return [...votes].sort((a, b) => b[1] - a[1])[0]?.[0] ?? null;
}

/** A page is read in full or not at all: every number has its job and every job its number. */
export function readBulletin(sheets: readonly BulletinSheet[]): { pages: BulletinPage[]; skipped: { page: number; why: BulletinSkip }[] } {
  const pages: BulletinPage[] = [], skipped: { page: number; why: BulletinSkip }[] = [];
  sheets.forEach((sheet, index) => {
    const page = index + 1, all = linesOf(sheet.words ?? []), skip = (why: BulletinSkip) => void skipped.push({ page, why });
    if (!all.some(line => line.y > sheet.height * 0.93 && ISSUE_FOOTER.test(line.text))) return skip('unreadable');
    const { width, height } = sheet, lines = all.filter(line => line.y < height * 0.93 && !/^(?:إعادة نشر|الشروط والمزايا)$/u.test(line.text));
    const footer = lines.filter(line => line.y > height * 0.86).sort(byRow);
    const firstCondition = Math.min(...lines.filter(line => line.text.startsWith('•')).map(line => line.y - line.height / 2));
    if (!footer.length || !Number.isFinite(firstCondition)) return skip('not_a_company');
    const heading = lines.filter(line => line.y < height * 0.155).sort(byRow);
    const conditions = lines.filter(line => line.y > firstCondition && !footer.includes(line)).sort(byRow);
    const area = lines.filter(line => !heading.includes(line) && line.y < firstCondition);
    const counts = area.filter(line => /^\d{1,4}$/.test(line.text));
    const jobs = counts.map(count => ({ count, lines: [] as Line[] }));
    for (const line of area.filter(one => !counts.includes(one))) {
      // Its number is on the same row, on its right; with two columns, the nearer one.
      const own = jobs.filter(job => job.count.x0 > line.x1 - 10).sort((a, b) => cost(a.count, line) - cost(b.count, line))[0];
      if (!own) return skip('unreadable');
      own.lines.push(line);
    }
    const right = footer.filter(line => (line.x0 + line.x1) / 2 > width * 0.42), left = footer.filter(line => !right.includes(line));
    const contacts = [...new Set(left.flatMap(line => line.text.match(/[^\s@]+@[^\s@]+\.[a-z]{2,}|\d[\d/]{4,}\d/giu) ?? []))];
    if (!heading.length || !jobs.length || jobs.some(job => !job.lines.length) || !right.length || !contacts.length) return skip('unreadable');
    const terms = conditions.map(line => line.text).join(' ');
    // Interviews on named days: by the time a customer reads it, most are over.
    if (/مواعيد (?:ال)?مقابلات?/u.test(terms)) return skip('interviews_dated');
    pages.push({
      page, employer: heading.map(line => line.text).join(' '), address: right.map(line => line.text).join(' '), contacts,
      conditions: terms.split('•').map(part => part.trim()).filter(Boolean),
      jobs: jobs.map(({ count, lines: own }) => {
        const tallest = Math.max(...own.map(line => line.height)), ordered = own.sort(byRow);
        const join = (big: boolean) => ordered.filter(line => line.height > tallest * 0.7 === big).map(line => line.text).join(' ');
        // «سائق ريتش – العمل في موقع بالعين السخنة»: the second half is no part of the name.
        const [title, ...rest] = join(true).split(/ [–-] (?=العمل )/u);
        return { title, note: [...rest, join(false)].filter(Boolean).join(' | '), count: Number(count.text) };
      }),
    });
  });
  return { pages, skipped };
}
const cost = (count: Line, line: Line) => Math.abs(count.y - line.y) + (count.x0 - line.x1) * 0.1;

/** The 5% every large employer keeps for people with disabilities: Sanad does not ask about one, so it cannot offer them. */
export const forDisabled = (job: BulletinJob) => /إعاقة|ذوي|(?:^|\s)(?:5 ?%|% ?5)(?:\s|$)/u.test(`${job.title} ${job.note}`);

/** «مواقع العمل: 6 أكتوبر», «العمل بمحافظة الفيوم»: the address in the footer is then only the company's office. */
const WORK_AT = /(?:(?:مواقع|موقع|أماكن|مكان) العمل[\s:]*|العمل (?=ب|في )|(?=محافظة ))([^|]+)/u;
/** Where the work is, for the place reader: what the ad says about it, or the governorate its address ends with. */
function workplace(job: BulletinJob, page: BulletinPage): string {
  const stated = [job.note, ...page.conditions].map(text => WORK_AT.exec(text)?.[1].trim()).find(Boolean);
  const governorate = page.address.split(/ [–-] /u).at(-1)!;
  return stated ?? (resolvePlace(governorate).governorate ? governorate : page.address);
}

export function bulletinPostings(page: BulletinPage, issue: BulletinIssue, observedAtMs: number, pageUrl: string): RawPosting[] {
  return page.jobs.flatMap((job, index) => forDisabled(job) ? [] : [{
    source: 'bulletin' as const, sourceJobId: `${issue.number}-${page.page}-${index + 1}`, sourceUrl: `${issue.url}#page=${page.page}`, observedAtMs,
    title: job.title, employerName: page.employer, employerWebsite: null, publisher: 'نشرة وزارة العمل', locationText: `${workplace(job, page)}، مصر`,
    description: [`مطلوب ${job.title}${job.note ? ` (${job.note})` : ''}`, `الشركة: ${page.employer}`, job.count > 1 && `العدد المطلوب: ${job.count}`,
      ...page.conditions, `العنوان: ${page.address}`, `للتقديم: ${page.contacts.join(' - ')}`,
      `المصدر: النشرة القومية للتشغيل، وزارة العمل، العدد ${issue.number}، صفحة ${page.page}`].filter(Boolean).join('\n'),
    ageLabel: null, postedAtMs: issue.postedAtMs, validThroughMs: issue.validThroughMs,
    applyOptions: [{ publisher: 'نشرة وزارة العمل', url: pageUrl }], applyLink: pageUrl,
  }]);
}
