import './sanad-test-guard';
import assert from 'node:assert/strict';
import { buildMime, encodeHeaderWord, SanadMimeError } from '../sanad/gmail/mime';

// C3 (L1): the raw message Gmail receives — exact recipient, Arabic subject/body round-trip, one PDF, no injection.
const pdf = Buffer.from('%PDF-1.7\nsynthetic\n%%EOF');
const base = { to: 'HR@Example.TEST', subject: 'التقديم على وظيفة مهندس مدني — Civil Engineer', body: 'السلام عليكم\nمرفق الـ CV.\r\nشكراً',
  attachment: { fileName: 'CV.pdf', bytes: pdf, contentType: 'application/pdf' as const }, boundary: 'sanad_0123456789abcdef01234567' };
const mime = buildMime(base);
const decodeWords = (v: string) => v.replace(/\r\n /g, '').replace(/=\?UTF-8\?B\?([A-Za-z0-9+/=]+)\?=/g, (_, b) => Buffer.from(b, 'base64').toString('utf8'));

assert(!/(?<!\r)\n/.test(mime), 'CRLF line endings only');
const [head, ...rest] = mime.split('\r\n\r\n');
const headers = head.split(/\r\n(?! )/);
assert.equal(headers[0], 'To: HR@example.test', 'local part kept, domain lower-cased, nothing else in To');
assert(!headers.some(h => /^(From|Cc|Bcc|Reply-To):/i.test(h)), 'Gmail sets From; no other recipients');
const subjectHeader = headers.find(h => h.startsWith('Subject: '))!;
assert.equal(decodeWords(subjectHeader.slice(9)), base.subject);
assert(subjectHeader.split('\r\n').every(line => line.length <= 78), 'folded header lines');
assert(headers.includes('Content-Type: multipart/mixed; boundary="sanad_0123456789abcdef01234567"'));
const body = rest.join('\r\n\r\n');
const parts = body.split('--sanad_0123456789abcdef01234567');
assert.equal(parts.length, 4, 'preamble, text, pdf, closing');
assert.equal(parts[3], '--\r\n');
const text = parts[1].split('\r\n\r\n');
assert.match(text[0], /Content-Type: text\/plain; charset="UTF-8"\r\nContent-Transfer-Encoding: base64/);
assert.equal(Buffer.from(text[1].replace(/\s/g, ''), 'base64').toString('utf8'), 'السلام عليكم\r\nمرفق الـ CV.\r\nشكراً');
const file = parts[2].split('\r\n\r\n');
assert.match(file[0], /Content-Type: application\/pdf; name="CV.pdf"\r\nContent-Disposition: attachment; filename="CV.pdf"\r\n/);
assert.deepEqual(Buffer.from(file[1].replace(/\s/g, ''), 'base64'), pdf);
assert(file[1].split('\r\n').every(line => line.length <= 76));

const arabicName = buildMime({ ...base, attachment: { ...base.attachment, fileName: 'سيرة أحمد (CV).pdf' } });
assert.match(arabicName, /filename="_+ _+ _CV_.pdf"; filename\*=UTF-8''%D8%B3/);
assert(!/filename\*=[^\r]*[()']/.test(arabicName.split("UTF-8''")[1] ?? ''), 'RFC 5987 attr-chars only');

const code = (input: Partial<typeof base>) => { try { buildMime({ ...base, ...input }); return 'ok'; } catch (e) { return e instanceof SanadMimeError ? e.code : 'other'; } };
assert.equal(code({ to: 'hr@example.test\r\nBcc: x@evil.test' }), 'invalid_recipient');
assert.equal(code({ to: 'not an address' }), 'invalid_recipient');
assert.equal(code({ subject: 'Hi\r\nBcc: x@evil.test' }), 'invalid_subject');
assert.equal(code({ subject: 'Hi\nX: y' }), 'invalid_subject');
assert.equal(code({ subject: '   ' }), 'invalid_subject');
assert.equal(code({ body: '' }), 'invalid_body');
assert.equal(code({ attachment: { ...base.attachment, bytes: Buffer.from('<html>') } }), 'invalid_attachment');
assert.equal(code({ attachment: { ...base.attachment, fileName: 'a\r\nb.pdf' } }), 'invalid_file_name');
assert.equal(code({ boundary: 'x"; evil' }), 'invalid_boundary');
assert.equal(encodeHeaderWord('Plain ASCII subject'), 'Plain ASCII subject');
assert.match(encodeHeaderWord('looks =?like?= a word'), /^=\?UTF-8\?B\?/);
const generated = buildMime({ ...base, boundary: undefined });
assert.match(generated, /boundary="sanad_[0-9a-f]{24}"/);
console.log('✓ sanad-gmail-mime');
