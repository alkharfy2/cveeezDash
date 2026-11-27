import './sanad-test-guard';
import assert from 'node:assert/strict';
import { redactForLog, safeErrorDetail, sanadLog } from '../sanad/redact';
import { mintFileToken } from '../sanad/storage/links';

async function main() {
  // Builder diagnostics retain only allowlisted class/code, never provider/customer payloads.
  const diagnosticLines: string[] = [], originalError = console.error;
  try {
    console.error = (...args: unknown[]) => { diagnosticLines.push(args.map(String).join(' ')); };
    for (const error of [
      Object.assign(new TypeError('private customer prose'), { code: 429, body: 'private response body', token: 'private credential' }),
      { name: 'FirebaseError', code: 'unavailable', message: 'private customer prose' },
      { name: 'private customer prose', code: 'private credential', status: 503 },
    ]) sanadLog.error('daily:digest', 'preparation failed', safeErrorDetail(error));
  } finally { console.error = originalError; }
  const diagnostics = diagnosticLines.join('\n');
  assert.match(diagnostics, /"errorClass":"TypeError","errorCode":429/);
  assert.match(diagnostics, /"errorClass":"FirebaseError","errorCode":"unavailable"/);
  assert.match(diagnostics, /"errorClass":"unknown","errorCode":503/);
  for (const text of ['private customer prose', 'private response body', 'private credential']) assert(!diagnostics.includes(text));
  assert.deepEqual(safeErrorDetail({ name: 'Error', code: 123456789, status: Infinity }), { errorClass: 'Error' });
  assert.deepEqual(safeErrorDetail(Object.defineProperty({}, 'name', { get() { throw new Error('private getter'); } })), { errorClass: 'unknown' });
  assert.deepEqual(safeErrorDetail(null), { errorClass: 'unknown' });
  console.log('✓ builder diagnostics retain safe class/code and exclude private text and credentials');
  const pemBody = Buffer.from('planted multiline private key body for redaction regression only').toString('base64');
  const planted = {
    SANAD_GEMINI_API_KEY: 'AIzaPLANTEDplantedPLANTED1234567890',
    CRON_SECRET: 'planted-cron-secret-xyz',
    SANAD_ANTHROPIC_KEY: 'sk-ant-planted-ANTHROPIC-1234567890',
    SANAD_TEST_CREDENTIAL: 'literal.$+[]-credential-xyz',
    FIREBASE_PRIVATE_KEY: `-----BEGIN PRIVATE KEY-----\n${pemBody}\n${pemBody}\n-----END PRIVATE KEY-----\n`,
    SANAD_FILE_LINK_KEY: Buffer.alloc(32, 43).toString('base64'),
  };
  const previous = Object.fromEntries(Object.keys(planted).map((name) => [name, process.env[name]]));
  Object.assign(process.env, planted);
  const fileToken = mintFileToken('redaction-test-file', { audience: 'transport' });
  const originals = { log: console.log, warn: console.warn, error: console.error };
  const captured: string[] = [];
  const privateValues = [
    ...Object.values(planted), 'person@example.test', '01001234567', '٠١٠٠١٢٣٤٥٦٧', '۰۱۰۰۱۲۳۴۵۶۷',
    '+20 100 123 4567', '201001234567', '12345678901234', '29811211234567',
    'bearer-planted-value', 'header-planted-value', 'goog-header-value',
    'eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiJwbGFudGVkIn0.plantedSignature',
    'gsk_PLANTED1234567890', 'AIzaSHAPEDshapedSHAPED1234567890', 'sk-ant-shape-only-1234567890',
  ];
  try {
    const sensitive = [
      fileToken, `https://dash.cveeez.net/api/sanad/files/${fileToken}`,
      JSON.stringify(planted.FIREBASE_PRIVATE_KEY),
      '+20 (100) 123-4567', '0100.123.4567', '+20\u00a0100\u00a0123\u00a04567',
      ...Object.values(planted), 'person@example.test', '01001234567', '٠١٠٠١٢٣٤٥٦٧', '۰۱۰۰۱۲۳۴۵۶۷',
      '+20 100 123 4567', '201001234567@c.us', '12345678901234@lid',
      '201001234567@s.whatsapp.net', '201001234567-1234567890@g.us', '29811211234567',
      'https://files.example.test/cv.pdf?X-Amz-Signature=signed-planted&token=query-planted#private',
      'Bearer bearer-planted-value', 'x-api-key: header-planted-value', 'x-goog-api-key: goog-header-value',
      ...privateValues.slice(-4),
    ];
    const cyclic: { message: string; self?: unknown; count: bigint; symbol: symbol } = {
      message: sensitive.join('; '), count: BigInt(42), symbol: Symbol('test'),
    };
    cyclic.self = cyclic;
    console.log = (...args: unknown[]) => { captured.push(args.map(String).join(' ')); };
    console.warn = (...args: unknown[]) => { captured.push(args.map(String).join(' ')); };
    console.error = (...args: unknown[]) => { captured.push(args.map(String).join(' ')); };
    for (const value of sensitive) {
      sanadLog.info('redact', value);
      sanadLog.warn('redact', 'provider failed', new Error(value));
      sanadLog.error('redact', 'payload', { value });
    }
    sanadLog.error('redact', 'cyclic payload', cyclic);
    sanadLog.info('redact', 'محاسب تكاليف 2026 250 1,500 2026-11-21 06:30 HTTP 429');
    sanadLog.info('redact', 'explicit undefined', undefined);
    sanadLog.info(planted.CRON_SECRET, 'tag also redacts');

    const output = captured.join('\n');
    assert.equal(redactForLog(fileToken), '[secret]');
    assert.equal(redactForLog(mintFileToken('redaction-test-file', { audience: 'staff' }, { ...process.env, SANAD_FILE_LINK_KEY_ID: '-kid-' })), '[secret]');
    assert.equal(redactForLog(`https://dash.cveeez.net/api/sanad/files/${fileToken}`), 'https://dash.cveeez.net/api/sanad/files/[token]');
    assert.equal(redactForLog('/api/sanad/files/arbitrary-bearer?x=y'), '/api/sanad/files/[token]?[redacted]');
    assert.equal(redactForLog('+20[100]1234567'), '[phone]');
    assert.equal(redactForLog('user١٢٣@example.com'), '[email]');
    assert.equal(redactForLog('user۱۲۳@example.com'), '[email]');
    assert.equal(redactForLog('201001234567:12@s.whatsapp.net'), '[wa-id]');
    assert.equal(redactForLog('٢٠١٠٠١٢٣٤٥٦٧:١٢@s.whatsapp.net'), '[wa-id]');
    assert.equal(redactForLog('GET /api/candidates?name=Ahmed&search=x'), 'GET /api/candidates?[redacted]');
    assert.equal(redactForLog('request path=/api/candidates?email=alice%40example.com'), 'request path=/api/candidates?[redacted]');
    assert.equal(redactForLog('to alice%40example.com'), 'to [email]');
    assert.equal(redactForLog('00201012345678'), '[phone]');
    assert.equal(redactForLog('+201012345678'), '[phone]');
    assert.ok(!output.includes(fileToken));
    assert.ok(!output.includes(JSON.stringify(planted.FIREBASE_PRIVATE_KEY).slice(1, -1)));
    for (let i = 0; i <= pemBody.length - 20; i++) assert.ok(!output.includes(pemBody.slice(i, i + 20)), 'PEM body slices never survive');
    for (const phone of ['+20 (100) 123-4567', '0100.123.4567', '+20\u00a0100\u00a0123\u00a04567']) {
      assert.equal(redactForLog(phone), '[phone]');
    }
    assert.equal(redactForLog('-----BEGIN RSA PRIVATE KEY-----\nunlisted-pem-body\n-----END RSA PRIVATE KEY-----'), '[secret]');
    for (const value of [...privateValues, 'signed-planted', 'query-planted', '#private']) {
      assert.ok(!output.includes(value), 'sensitive values never appear in log output');
    }
    assert.ok(!output.includes('1001234567'), 'phone digits never appear in logs');
    for (const value of ['محاسب تكاليف', '2026', '250', '1,500', '2026-11-21', '06:30', 'HTTP 429']) {
      assert.ok(output.includes(value), 'benign context survives redaction');
    }
    assert.ok(output.includes('https://files.example.test/cv.pdf?[redacted]'));
    for (const marker of ['[secret]', '[wa-id]', '[email]', '[phone]', '[national-id]', 'Error:']) {
      assert.ok(output.includes(marker), 'redaction retains useful category markers');
    }
    assert.ok(output.includes(' — undefined'));
    assert.ok(captured.every((line) => line.startsWith('[sanad:')));
  } finally {
    Object.assign(console, originals);
    for (const [name, value] of Object.entries(previous)) {
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
  }
  console.log('✓ logs scrub late-bound secrets, credentials, signed URLs and personal identifiers');
  console.log('✓ Arabic role titles, dates, times, prices, years and HTTP status codes survive');

  const cycle: { self?: unknown } = {};
  cycle.self = cycle;
  const hostile = Object.defineProperty({}, 'value', { enumerable: true, get() { throw new Error('unreadable'); } });
  const revoked = Proxy.revocable({}, {});
  revoked.revoke();
  for (const value of [new Error('plain'), 'plain', {}, [null, BigInt(7), Symbol('test')], null, undefined,
    BigInt(42), Symbol('test'), cycle, hostile, revoked.proxy, 'x'.repeat(1000)]) {
    const result = redactForLog(value);
    assert.equal(typeof result, 'string');
    assert.ok(result.length <= 500);
  }
  assert.equal(redactForLog(new TypeError('plain')), 'TypeError: plain');
  assert.ok(redactForLog(cycle).includes('[circular]'));
  assert.equal(redactForLog('short id 12345; HTTP 500; 2026-11-21T06:30:00.000Z'), 'short id 12345; HTTP 500; 2026-11-21T06:30:00.000Z');
  for (const name of ['key', 'token', 'signature', 'sig', 'access_token', 'X-Amz-Signature', 'X-Amz-Credential']) {
    assert.equal(redactForLog(`?${name}=query-private&ok=yes`), '?[redacted]');
  }
  for (const prefix of ['', 'path=', 'query:', 'query ']) {
    assert.equal(redactForLog(`${prefix}?code=X&state=Y`), `${prefix}?[redacted]`);
  }
  const credentials = { password: 'Mango!Garden', refresh_token: '1//abc', 'x-api-key': 'Opaque' };
  assert.deepEqual(JSON.parse(redactForLog({ nested: [credentials] })), {
    nested: [{ password: '[secret]', refresh_token: '[secret]', 'x-api-key': '[secret]' }],
  });
  for (const name of ['pass', 'passwd', 'password', 'client_secret', 'refresh_token', 'api-key', 'api_key', 'authorization', 'cookie', 'private-key', 'credential', 'signature', 'code']) {
    for (const text of [`${name}: Mango!Garden`, `${name}=Mango!Garden`, `"${name}":"Mango!Garden"`]) {
      assert(!redactForLog(text).includes('Mango!Garden'), `${name} values must be scrubbed`);
    }
  }
  assert.equal(redactForLog('customer-01012345678'), 'customer-[phone]');
  assert.equal(redactForLog('+49 30/1234567'), '[phone]');
  assert.equal(redactForLog('https://user:pass@example.test/file#fragment'), 'https://example.test/file?[redacted]');
  assert.equal(redactForLog('https://example.test/file'), 'https://example.test/file');
  assert.ok(!redactForLog('x'.repeat(480) + ' Bearer abcdefghijklmnopqrstuvwxyz').includes('abcdefgh'),
    'truncation cannot expose a credential prefix');
  console.log('✓ every value yields a bounded string; errors omit stacks; cyclic and hostile objects are safe');
}

main().catch((err) => {
  console.error(err);
  process.exitCode = 1;
});
