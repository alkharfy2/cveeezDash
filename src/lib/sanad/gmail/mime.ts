/**
 * C3 — one RFC 5322 / MIME message for the Gmail API `raw` field: a UTF-8 text body and one PDF.
 * No From header (Gmail sets the connected account and its display name). Header values that
 * could break out of their header (CR, LF, NUL) are refused, never stripped.
 */
import { randomBytes } from 'node:crypto';
import { parseMailbox } from '../jobs/verify';

export interface MimeInput {
  to: string; subject: string; body: string;
  attachment: { fileName: string; bytes: Uint8Array; contentType: 'application/pdf' };
  boundary?: string;
}
export class SanadMimeError extends Error { constructor(readonly code: string) { super(code); this.name = 'SanadMimeError'; } }

const UNSAFE = /[\r\n\0]/;
const wrap76 = (b64: string) => b64.replace(/.{1,76}/g, line => `${line}\r\n`);

/** RFC 2047 B-words of at most 39 UTF-8 bytes each (≤ 73 chars after "Subject: "), split on code points, folded with CRLF + space. */
export function encodeHeaderWord(value: string): string {
  if (/^[\x20-\x7e]*$/.test(value) && !/=\?/.test(value)) return value;
  const words: string[] = [];
  let chunk = '';
  for (const ch of value) {
    if (Buffer.byteLength(chunk + ch, 'utf8') > 39) { words.push(chunk); chunk = ''; }
    chunk += ch;
  }
  if (chunk) words.push(chunk);
  return words.map(w => `=?UTF-8?B?${Buffer.from(w, 'utf8').toString('base64')}?=`).join('\r\n ');
}

function safeFileName(name: string): { ascii: string; star: string | null } {
  const trimmed = name.trim().slice(0, 120) || 'CV.pdf';
  const ascii = trimmed.replace(/[^A-Za-z0-9 ._-]/g, '_').replace(/^[ .]+/, '') || 'CV.pdf';
  return { ascii: ascii.toLowerCase().endsWith('.pdf') ? ascii : `${ascii}.pdf`,
    star: ascii === trimmed ? null
      : `UTF-8''${encodeURIComponent(trimmed).replace(/['()*!~]/g, c => `%${c.charCodeAt(0).toString(16).toUpperCase()}`)}` };
}

export function buildMime(input: MimeInput): string {
  const to = parseMailbox(input.to);
  if (!to || UNSAFE.test(input.to)) throw new SanadMimeError('invalid_recipient');
  if (UNSAFE.test(input.subject) || !input.subject.trim() || input.subject.length > 300) throw new SanadMimeError('invalid_subject');
  if (UNSAFE.test(input.attachment.fileName)) throw new SanadMimeError('invalid_file_name');
  if (!input.body.trim() || input.body.length > 20_000) throw new SanadMimeError('invalid_body');
  if (input.attachment.contentType !== 'application/pdf' || !input.attachment.bytes.length
    || Buffer.from(input.attachment.bytes.subarray(0, 5)).toString('latin1') !== '%PDF-') throw new SanadMimeError('invalid_attachment');
  const boundary = input.boundary ?? `sanad_${randomBytes(12).toString('hex')}`;
  if (!/^sanad_[0-9a-f]{24}$/.test(boundary)) throw new SanadMimeError('invalid_boundary');
  const file = safeFileName(input.attachment.fileName);
  const body = input.body.replace(/\r\n?/g, '\n').replace(/\n/g, '\r\n');
  return [
    `To: ${to}`,
    `Subject: ${encodeHeaderWord(input.subject.trim())}`,
    'MIME-Version: 1.0',
    `Content-Type: multipart/mixed; boundary="${boundary}"`,
    '',
    `--${boundary}`,
    'Content-Type: text/plain; charset="UTF-8"',
    'Content-Transfer-Encoding: base64',
    '',
    wrap76(Buffer.from(body, 'utf8').toString('base64')),
    `--${boundary}`,
    `Content-Type: application/pdf; name="${file.ascii}"`,
    `Content-Disposition: attachment; filename="${file.ascii}"${file.star ? `; filename*=${file.star}` : ''}`,
    'Content-Transfer-Encoding: base64',
    '',
    wrap76(Buffer.from(input.attachment.bytes).toString('base64')),
    `--${boundary}--`,
    '',
  ].join('\r\n');
}
