// L0: the guard blocks real services in tests, and no Sanad file imports a dashboard AI ladder (S6).
import './sanad-test-guard';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';
import http from 'node:http';
import https from 'node:https';
import { createRequire } from 'node:module';
import ts from 'typescript';
import { isLoopbackUrl } from './sanad-test-guard';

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
];

function walk(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const p = join(dir, name);
    return statSync(p).isDirectory() ? walk(p) : /\.(ts|tsx)$/.test(name) ? [p] : [];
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
  // ── Guard ──
  assert.equal(isLoopbackUrl('http://127.0.0.1:8080/x'), true);
  assert.equal(isLoopbackUrl('https://api.openwebninja.com/jsearch/search-v2'), false);
  await assert.rejects(fetch('https://api.openwebninja.com/jsearch/search-v2'), /L0 guard/);
  await assert.rejects(fetch('https://t.me/s/example'), /L0 guard/);
  assert.throws(() => https.request('https://example.com'), /\[sanad L0 guard\]/);
  assert.throws(() => http.get({ host: 'example.com' }), /\[sanad L0 guard\]/);
  assert.throws(() => http.request(new URL('http://example.com')), /\[sanad L0 guard\]/);
  assert.throws(() => https.get({ hostname: 'example.com' }), /\[sanad L0 guard\]/);
  assert.throws(() => http.request('http://127.0.0.1', { hostname: 'example.com' }), /\[sanad L0 guard\]/);
  const sharedHttp = createRequire(join(process.cwd(), 'package.json'))('node:http') as typeof http;
  assert.throws(() => sharedHttp.request('http://example.com'), /\[sanad L0 guard\]/);
  const server = http.createServer();
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  assert.ok(address && typeof address !== 'string');
  await new Promise<void>((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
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
  for (const name of Object.keys(process.env)) {
    assert.ok(!/(API_KEY|SECRET|TOKEN|PASSWORD|PRIVATE_KEY|ACCESS_KEY)/i.test(name)
      && !/^(SANAD_R2_|SANAD_FILE_LINK_KEY|GEMINI_API_KEY|GOOGLE_GENAI|FIREBASE_SERVICE_ACCOUNT)/i.test(name)
      && name !== 'GOOGLE_APPLICATION_CREDENTIALS', 'production credentials are stripped');
  }
  console.log('✓ L0 guard: tests can only reach loopback; provider keys are stripped');

  // ── Import boundary ──
  const root = join(process.cwd(), 'src', 'lib', 'sanad');
  const offenders: string[] = [];
  for (const file of walk(root)) {
    const src = readFileSync(file, 'utf8');
    const imports = src.split('\n').filter((l) => /^\s*(import|export)\b.*from\s+['"]|require\(/.test(l));
    for (const line of imports) if (FORBIDDEN.some((re) => re.test(line))) offenders.push(`${relative(process.cwd(), file)}: ${line.trim()}`);
    const parsed = ts.createSourceFile(file, src, ts.ScriptTarget.Latest, true);
    for (const specifier of importSpecifiers(parsed)) {
      if (FORBIDDEN.some((re) => re.test(specifier))) offenders.push(`${relative(process.cwd(), file)}: ${specifier}`);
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
