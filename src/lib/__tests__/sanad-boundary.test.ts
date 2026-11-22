// L0: the guard blocks real services in tests, and no Sanad file imports a dashboard AI ladder (S6).
import './sanad-test-guard';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';
import http from 'node:http';
import https from 'node:https';
import net from 'node:net';
import tls from 'node:tls';
import dgram from 'node:dgram';
import dns from 'node:dns';
import childProcess from 'node:child_process';
import { spawnSync } from 'node:child_process';
import { createRequire } from 'node:module';
import ts from 'typescript';
import { allowGuardedChildProcess, isLoopbackUrl } from './sanad-test-guard';

const FORBIDDEN = [
  /['"]@\/ai\//, // any Genkit flow / src/ai gateway
  /src\/ai\/gateway/,
  /cv-v2\/ai/,
  /runStructuredWithFallback/,
  /cv-import-from-file/,
  /gateway\/gateway-ai/,
  /brands\/brand-ai/,
  /^@\/lib\/(?:audio-transcribe|gemini-keys|ai-fallback|payment-analyzer)(?:\/|$)/,
  /^(?:groq-sdk|@google\/generative-ai|@google\/genai|genkit)(?:\/|$)/,
  /^@genkit-ai\//,
  /^@\/lib\/r2$/,
  /^@\/lib\/whatsapp\/register-sale-core(?:\/|$)/,
];

function walk(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    if (name.startsWith('.') || ['node_modules', 'dist', 'build', 'coverage'].includes(name)) return [];
    const p = join(dir, name);
    return statSync(p).isDirectory() ? walk(p) : /\.[cm]?[jt]sx?$/.test(name) ? [p] : [];
  });
}

function importSpecifiers(source: ts.SourceFile): string[] {
  const specifiers: string[] = [];
  function visit(node: ts.Node): void {
    if ((ts.isImportDeclaration(node) || ts.isExportDeclaration(node))
      && node.moduleSpecifier && ts.isStringLiteralLike(node.moduleSpecifier)) {
      specifiers.push(node.moduleSpecifier.text);
    }
    if (ts.isCallExpression(node)
      && (node.expression.kind === ts.SyntaxKind.ImportKeyword || (ts.isIdentifier(node.expression) && node.expression.text === 'require'))
      && node.arguments[0] && ts.isStringLiteralLike(node.arguments[0])) specifiers.push(node.arguments[0].text);
    if (ts.isImportEqualsDeclaration(node) && ts.isExternalModuleReference(node.moduleReference)
      && node.moduleReference.expression && ts.isStringLiteralLike(node.moduleReference.expression)) {
      specifiers.push(node.moduleReference.expression.text);
    }
    ts.forEachChild(node, visit);
  }
  visit(source);
  return specifiers;
}

function forbiddenSpecifier(specifier: string, importingFile?: string): boolean {
  if (FORBIDDEN.some((pattern) => pattern.test(specifier) || pattern.test(`'${specifier}'`))) return true;
  if (!specifier.startsWith('.') || !importingFile) return false;
  const resolved = relative(process.cwd(), resolve(dirname(importingFile), specifier)).replace(/\\/g, '/')
    .replace(/\.(?:[cm]?[jt]sx?)$/, '');
  return [
    'src/ai', 'src/lib/ai/gateway', 'src/lib/cv-v2/ai', 'src/lib/gateway/gateway-ai',
    'src/lib/brands/brand-ai', 'src/lib/audio-transcribe', 'src/lib/gemini-keys',
    'src/lib/ai-fallback', 'src/lib/payment-analyzer', 'src/lib/cv-import-from-file', 'src/lib/whatsapp/register-sale-core',
  ].some((area) => resolved === area || resolved.startsWith(`${area}/`)) || resolved === 'src/lib/r2';
}

function consoleCalls(source: ts.SourceFile): boolean {
  let found = false;
  function visit(node: ts.Node): void {
    if (ts.isCallExpression(node)
      && (ts.isPropertyAccessExpression(node.expression) || ts.isElementAccessExpression(node.expression))
      && ts.isIdentifier(node.expression.expression) && node.expression.expression.text === 'console') found = true;
    ts.forEachChild(node, visit);
  }
  visit(source);
  return found;
}

async function main() {
  assert.throws(() => dgram.createSocket('udp4'), /L0 guard/);
  for (const target of [dns, dns.promises, new dns.Resolver(), new dns.promises.Resolver()]) {
    const names = new Set([...Object.getOwnPropertyNames(target), ...Object.getOwnPropertyNames(Object.getPrototypeOf(target) as object)]);
    for (const name of [...names].filter((name) => name === 'lookup' || name.startsWith('resolve'))) {
      const method = (target as unknown as Record<string, unknown>)[name];
      if (typeof method === 'function') assert.throws(() => Reflect.apply(method, target, ['example.com']), /L0 guard/, name);
    }
  }
  assert(['::1', '127.0.0.1'].includes((await dns.promises.lookup('localhost')).address));
  assert.equal((await dns.promises.lookup('127.0.0.1')).address, '127.0.0.1');
  for (const name of ['spawn', 'spawnSync', 'exec', 'execSync', 'execFile', 'execFileSync', 'fork'] as const) {
    assert.throws(() => Reflect.apply(childProcess[name], childProcess, ['unused']), /L0 guard/, name);
  }
  await new Promise<void>((resolve, reject) => {
    const socket = new net.Socket();
    socket.once('error', (error) => {
      socket.destroy();
      try { assert.match(error.message, /L0 guard/); resolve(); }
      catch (failure) { reject(failure); }
    });
    socket.connect({ host: 'localhost', port: 443, lookup: (_h, _o, cb) => cb(null, '1.1.1.1', 4) });
  });
  // ── Guard ──
  assert.equal(isLoopbackUrl('http://127.0.0.1:8080/x'), true);
  assert.equal(isLoopbackUrl('https://api.openwebninja.com/jsearch/search-v2'), false);
  await assert.rejects(fetch('https://api.openwebninja.com/jsearch/search-v2'), /L0 guard/);
  await assert.rejects(fetch('https://t.me/s/example'), /L0 guard/);
  for (const url of ['/relative', 'http://[malformed']) {
    let pending!: Promise<Response>;
    assert.doesNotThrow(() => { pending = fetch(url); });
    assert.ok(pending instanceof Promise);
    await assert.rejects(pending, /\[sanad L0 guard\]/);
  }
  assert.throws(() => https.request('https://example.com'), /\[sanad L0 guard\]/);
  assert.throws(() => http.get({ host: 'example.com' }), /\[sanad L0 guard\]/);
  assert.throws(() => http.request(new URL('http://example.com')), /\[sanad L0 guard\]/);
  assert.throws(() => https.get({ hostname: 'example.com' }), /\[sanad L0 guard\]/);
  assert.throws(() => http.request('http://127.0.0.1', { hostname: 'example.com' }), /\[sanad L0 guard\]/);
  const sharedHttp = createRequire(join(process.cwd(), 'package.json'))('node:http') as typeof http;
  assert.throws(() => sharedHttp.request('http://example.com'), /\[sanad L0 guard\]/);
  assert.throws(() => net.connect(443, 'example.com'), /\[sanad L0 guard\]/);
  assert.throws(() => net.createConnection({ host: 'example.com', port: 443 }), /\[sanad L0 guard\]/);
  assert.throws(() => tls.connect({ host: 'example.com', port: 443 }), /\[sanad L0 guard\]/);
  // tls.connect(port, options) takes its host from the options object.
  assert.throws(() => tls.connect(443, { host: 'example.com' }), /\[sanad L0 guard\]/);
  const sharedNet = createRequire(join(process.cwd(), 'package.json'))('node:net') as typeof net;
  assert.throws(() => sharedNet.connect(443, 'example.com'), /\[sanad L0 guard\]/);
  const socket = new net.Socket();
  try {
    assert.throws(() => socket.connect({ host: 'example.com', port: 443,
      lookup() { throw new Error('external DNS must never run'); },
    }), /\[sanad L0 guard\]/);
    // A numeric-string port is a TCP port to Node, not a pipe path.
    assert.throws(() => Reflect.apply(socket.connect, socket, ['443', '1.1.1.1']), /\[sanad L0 guard\]/);
  } finally { socket.destroy(); }
  const redirect = http.createServer((_req, res) => {
    res.writeHead(307, { Location: 'http://example.com/' });
    res.end();
  });
  await new Promise<void>((resolve) => redirect.listen(0, '127.0.0.1', resolve));
  try {
    const address = redirect.address();
    assert.ok(address && typeof address !== 'string');
    await assert.rejects(fetch(`http://127.0.0.1:${address.port}`, { method: 'POST', body: 'x' }));
  } finally {
    redirect.closeAllConnections();
    await new Promise<void>((resolve, reject) => redirect.close((err) => err ? reject(err) : resolve()));
  }
  const server = http.createServer();
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  assert.ok(address && typeof address !== 'string');
  await new Promise<void>((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
  for (const connect of [
    (socket: net.Socket) => socket.connect({ port: address.port, host: '127.0.0.1' }),
    (socket: net.Socket) => socket.connect(address.port, '127.0.0.1', () => {}),
    (socket: net.Socket) => socket.connect({ port: address.port }),
    (socket: net.Socket) => socket.connect(address.port, () => {}),
    (socket: net.Socket) => socket.connect({ path: join(process.cwd(), `sanad-missing-${process.pid}.sock`) }),
    (socket: net.Socket) => socket.connect(join(process.cwd(), `sanad-missing-${process.pid}.sock`), () => {}),
  ]) {
    await new Promise<void>((resolve, reject) => {
      const socket = new net.Socket();
      socket.once('error', (error) => {
        socket.destroy();
        try { assert.doesNotMatch(error.message, /\[sanad L0 guard\]/); resolve(); }
        catch (failure) { reject(failure); }
      });
      try { connect(socket); }
      catch (failure) { socket.destroy(); reject(failure); }
    });
  }
  await new Promise<void>((resolve, reject) => {
    const req = http.request(`http://127.0.0.1:${address.port}`);
    req.on('error', (error) => {
      try {
        assert.doesNotMatch(error.message, /\[sanad L0 guard\]/);
        assert.equal((error as NodeJS.ErrnoException).code, 'ECONNREFUSED');
        resolve();
      } catch (failure) { reject(failure); }
    });
    req.end();
  });
  assert.equal(process.env.JSEARCH_API_KEY, undefined, 'production keys are removed from test processes');
  const tsxCli = createRequire(join(process.cwd(), 'package.json')).resolve('tsx/cli');
  const planted = ['WAHA_WEBHOOK_HMAC_KEY', 'X_SIGNING_SECRET', 'MY_PRIVATE_THING', 'SERVICE_CREDENTIALS_JSON', 'SMTP_PASS', 'DATABASE_URL', 'SOME_RANDOM_VAR'];
  const childEnv: NodeJS.ProcessEnv = { ...process.env, ...Object.fromEntries(planted.map((name) => [name, 'test-only-value'])),
    FIRESTORE_EMULATOR_HOST: '127.0.0.1:8080', FIREBASE_EMULATOR_HUB: '127.0.0.1:4400', GCLOUD_PROJECT: 'demo-sanad', NODE_ENV: 'test' };
  const script = "import './src/lib/__tests__/sanad-test-guard'; process.stdout.write(JSON.stringify(Object.keys(process.env)));";
  childEnv.DATABASE_URL = 'postgres://u:pw@h/db';
  allowGuardedChildProcess();
  const child = spawnSync(process.execPath, [tsxCli, '-e', script], { env: childEnv, encoding: 'utf8', timeout: 15_000 });
  assert.ifError(child.error);
  assert.equal(child.status, 0, child.stderr);
  const remaining = JSON.parse(child.stdout) as string[];
  for (const name of planted) assert.ok(!remaining.includes(name), `${name} must be stripped`);
  for (const name of ['FIRESTORE_EMULATOR_HOST', 'FIREBASE_EMULATOR_HUB', 'GCLOUD_PROJECT', 'NODE_ENV']) assert.ok(remaining.includes(name), name);
  const remoteEmulator = spawnSync(process.execPath, [tsxCli, '-e', script], {
    env: { ...childEnv, FIRESTORE_EMULATOR_HOST: 'example.com:8080' }, encoding: 'utf8', timeout: 15_000,
  });
  assert.ifError(remoteEmulator.error);
  assert.notEqual(remoteEmulator.status, 0);
  assert.match(remoteEmulator.stderr, /\[sanad L0 guard\]/);
  console.log('✓ L0 guard: tests can only reach loopback; provider keys are stripped');

  // ── Import boundary ──
  const root = join(process.cwd(), 'src', 'lib', 'sanad');
  for (const file of walk(join(process.cwd(), 'src/lib/__tests__')).filter((file) => /sanad-[^/\\]+\.test\.ts$/.test(file))) {
    const source = ts.createSourceFile(file, readFileSync(file, 'utf8'), ts.ScriptTarget.Latest, true);
    const first = source.statements.find(ts.isImportDeclaration);
    assert(first && ts.isStringLiteralLike(first.moduleSpecifier)
      && first.moduleSpecifier.text === './sanad-test-guard', `${file}: the guard must be the first import`);
  }
  const rawAdapters = new Set(['anthropic', 'gemini', 'groq-whisper'].map((name) => `src/lib/sanad/llm/providers/${name}`));
  function importsRawAdapter(file: string, specifier: string): boolean {
    const targetFile = specifier.startsWith('@/') ? resolve('src', specifier.slice(2))
      : specifier.startsWith('.') ? resolve(dirname(file), specifier) : undefined;
    const target = targetFile ? relative(process.cwd(), targetFile).replace(/\\/g, '/') : specifier;
    return rawAdapters.has(target.replace(/\.(?:[cm]?[jt]sx?)$/, '').replace(/\/index$/, ''));
  }
  const providerIndex = join(root, 'llm/providers/index.ts');
  assert(importsRawAdapter(providerIndex, './anthropic'));
  assert(importsRawAdapter(providerIndex, '@/lib/sanad/llm/providers/gemini.ts'));
  assert(importsRawAdapter(providerIndex, '@/lib/sanad/llm/providers/../providers/gemini'));
  assert(importsRawAdapter(providerIndex, './groq-whisper'));
  const testsRoot = join(process.cwd(), 'src/lib/__tests__');
  for (const file of walk(process.cwd()).filter((file) => !file.startsWith(`${testsRoot}/`) && !file.startsWith(`${testsRoot}\\`) && file !== providerIndex)) {
    const source = ts.createSourceFile(file, readFileSync(file, 'utf8'), ts.ScriptTarget.Latest, true);
    for (const specifier of importSpecifiers(source)) assert(!importsRawAdapter(file, specifier), `${file}: raw adapters must be imported through providers/index.ts`);
  }
  const multiline = ts.createSourceFile('regression.ts', "import {\n  runStructuredPrompt,\n} from '@/ai/gateway';", ts.ScriptTarget.Latest, true);
  assert.deepEqual(importSpecifiers(multiline).filter((specifier) => forbiddenSpecifier(specifier)), ['@/ai/gateway']);
  const virtualFile = join(root, 'x', 'regression.ts');
  const relativeMultiline = ts.createSourceFile(virtualFile, "import {\n  runStructuredPrompt,\n} from '../../ai/gateway';", ts.ScriptTarget.Latest, true);
  assert.deepEqual(importSpecifiers(relativeMultiline).filter((specifier) => forbiddenSpecifier(specifier, virtualFile)), ['../../ai/gateway']);
  for (const specifier of ['../../../ai/gateway', '../../cv-v2/ai', '../../gateway/gateway-ai', '../../brands/brand-ai',
    '../../audio-transcribe', '../../gemini-keys', '../../ai-fallback', '../../payment-analyzer', '../../cv-import-from-file', '../../r2', '../../r2.ts']) {
    assert.equal(forbiddenSpecifier(specifier, virtualFile), true, specifier);
  }
  assert.equal(forbiddenSpecifier('../../r2-private', virtualFile), false);
  assert.equal(forbiddenSpecifier('../../r2/other', virtualFile), false);
  assert.equal(forbiddenSpecifier('../llm/types', virtualFile), false);
  const offenders: string[] = [];
  for (const file of walk(root)) {
    const src = readFileSync(file, 'utf8');
    const imports = src.split('\n').filter((l) => /^\s*(import|export)\b.*from\s+['"]|require\(/.test(l));
    for (const line of imports) if (FORBIDDEN.some((re) => re.test(line))) offenders.push(`${relative(process.cwd(), file)}: ${line.trim()}`);
    const parsed = ts.createSourceFile(file, src, ts.ScriptTarget.Latest, true);
    for (const specifier of importSpecifiers(parsed)) {
      if (forbiddenSpecifier(specifier, file)) offenders.push(`${relative(process.cwd(), file)}: ${specifier}`);
    }
    const localPath = relative(root, file).replace(/\\/g, '/');
    if (/(api\.anthropic\.com|generativelanguage\.googleapis\.com|api\.groq\.com)/i.test(src)
      && !localPath.startsWith('llm/providers/')) offenders.push(`${localPath}: provider host outside llm/providers/`);
  }
  assert.deepEqual(offenders, [], `Sanad must not import a dashboard AI ladder:\n${offenders.join('\n')}`);
  console.log('✓ import boundary: no Sanad file imports the dashboard AI ladders');

  const routes = join(process.cwd(), 'src', 'app', 'api');
  const files = [
    ...walk(root), ...walk(join(routes, 'sanad')),
    ...readdirSync(join(routes, 'cron')).filter((name) => name.startsWith('sanad-'))
      .flatMap((name) => walk(join(routes, 'cron', name))),
  ];
  const consoleOffenders = files.filter((file) => file !== join(root, 'redact.ts')
    && consoleCalls(ts.createSourceFile(file, readFileSync(file, 'utf8'), ts.ScriptTarget.Latest, true)));
  assert.deepEqual(consoleOffenders, [], 'Sanad console calls must go through redact.ts');
  console.log('✓ logging boundary: all Sanad modules and routes use the redacting logger');
}

main().catch((err) => {
  console.error(err);
  process.exitCode = 1;
});
