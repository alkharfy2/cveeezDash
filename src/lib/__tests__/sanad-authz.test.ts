import './sanad-test-guard';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import ts from 'typescript';
import { runInNewContext } from 'node:vm';
import { z } from 'zod';
import { NextRequest, NextResponse } from 'next/server';
import type { Firestore } from 'firebase-admin/firestore';
import { DEFAULT_REVIEW_CONFIG, REVIEW_CONFIG_PATCH_SCHEMA, saveReviewConfig } from '../sanad/review/config';
import { KILL_REASONS, RUNTIME_SWITCHES } from '../sanad/safety/kill';
import { REVIEW_REJECT_REASONS } from '../sanad/review/decide';
import { JOB_AUDIT_REASONS, JOB_AUDIT_VERDICTS } from '../sanad/review/queue';
import { SANAD_ENTRY_POINTS, SANAD_PRIVATE_COLLECTIONS } from '../sanad/authz-matrix';
import { getCollectionMeta, assertReadable, assertWritable } from '../mcp/registry';
import * as cronAuth from '../server/cron-auth';
import { can } from '../access/capabilities';

for (const collection of SANAD_PRIVATE_COLLECTIONS) {
  assert.equal(getCollectionMeta(collection), undefined);
  assert.throws(() => assertReadable(collection));
  assert.throws(() => assertWritable(collection));
}

const HTTP_METHODS = new Set(['GET', 'HEAD', 'OPTIONS', 'POST', 'PUT', 'PATCH', 'DELETE']);

function walk(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap(entry => {
    const path = join(dir, entry.name);
    return entry.isDirectory() ? walk(path) : [relative(process.cwd(), path).replace(/\\/g, '/')];
  });
}

function nodesOf(source: ts.Node): ts.Node[] {
  const nodes: ts.Node[] = [];
  function visit(node: ts.Node): void {
    nodes.push(node);
    ts.forEachChild(node, visit);
  }
  visit(source);
  return nodes;
}

function exportedMethods(source: ts.SourceFile): string[] {
  const names: string[] = [];
  for (const statement of source.statements) {
    if (ts.isExportDeclaration(statement)) {
      // A wildcard re-export could introduce a handler without a local declaration to inspect.
      assert(statement.exportClause && ts.isNamedExports(statement.exportClause), `${source.fileName}: use explicit exports`);
      names.push(...statement.exportClause.elements.map(element => element.name.text));
    } else if (ts.canHaveModifiers(statement)
      && ts.getModifiers(statement)?.some(modifier => modifier.kind === ts.SyntaxKind.ExportKeyword)) {
      if (ts.isFunctionDeclaration(statement) && statement.name) names.push(statement.name.text);
      if (ts.isVariableStatement(statement)) {
        for (const declaration of statement.declarationList.declarations) {
          assert(ts.isIdentifier(declaration.name), `${source.fileName}: use named handler declarations`);
          names.push(declaration.name.text);
        }
      }
    }
  }
  return names.filter(name => HTTP_METHODS.has(name)).sort();
}

function calls(node: ts.Node, name: string): node is ts.CallExpression {
  return ts.isCallExpression(node)
    && ((ts.isIdentifier(node.expression) && node.expression.text === name)
      || (ts.isPropertyAccessExpression(node.expression) && node.expression.name.text === name));
}

function importedModules(nodes: ts.Node[]): string[] {
  const modules: string[] = [];
  for (const node of nodes) {
    if ((ts.isImportDeclaration(node) || ts.isExportDeclaration(node))
      && node.moduleSpecifier && ts.isStringLiteralLike(node.moduleSpecifier)) modules.push(node.moduleSpecifier.text);
    if (ts.isImportEqualsDeclaration(node) && ts.isExternalModuleReference(node.moduleReference)
      && node.moduleReference.expression && ts.isStringLiteralLike(node.moduleReference.expression)) {
      modules.push(node.moduleReference.expression.text);
    }
    if (ts.isCallExpression(node) && (node.expression.kind === ts.SyntaxKind.ImportKeyword || calls(node, 'require'))
      && node.arguments[0] && ts.isStringLiteralLike(node.arguments[0])) modules.push(node.arguments[0].text);
  }
  return modules;
}

function isSanadEntryPoint(path: string): boolean {
  return path === 'src/app/s/[token]/page.tsx' || path === 'src/app/google-review/route.ts' || (/\/route\.(?:ts|tsx|js|mjs)$/.test(path) && path.includes('/sanad'))
    || ((path.startsWith('src/app/dashboard/sanad/') || path.startsWith('src/app/connect/') || path.startsWith('src/app/google-review/') || path.startsWith('src/app/sanad/'))
      && /\/page\.(?:tsx|ts|js|jsx)$/.test(path));
}
for (const extension of ['ts', 'tsx', 'js', 'mjs']) assert(isSanadEntryPoint(`src/app/api/sanad/new/route.${extension}`));
for (const extension of ['tsx', 'ts', 'js', 'jsx']) assert(isSanadEntryPoint(`src/app/dashboard/sanad/new/page.${extension}`));
const discovered = walk('src/app').filter(isSanadEntryPoint).sort();
const listed = SANAD_ENTRY_POINTS.map(entry => entry.path);
assert.equal(new Set(listed).size, listed.length, 'each Sanad entry point must have exactly one matrix row');
assert.deepEqual([...listed].sort(), discovered, 'every Sanad route/page must exist and be listed in the authorisation matrix');

for (const entry of SANAD_ENTRY_POINTS) {
  const text = readFileSync(entry.path, 'utf8');
  const source = ts.createSourceFile(entry.path, text, ts.ScriptTarget.Latest, true,
    entry.kind === 'page' ? ts.ScriptKind.TSX : ts.ScriptKind.TS);
  const nodes = nodesOf(source);
  if (entry.path.startsWith('src/app/api/sanad/')) {
    for (const node of nodes.filter(node => calls(node, 'requireOperator'))) {
      assert(ts.isCallExpression(node));
      const options = node.arguments[1];
      assert(options && ts.isObjectLiteralExpression(options) && options.properties.some(property =>
        ts.isPropertyAssignment(property) && property.name.getText(source) === 'checkRevoked'
        && property.initializer.kind === ts.SyntaxKind.TrueKeyword), `${entry.path}: must check revoked sessions`);
    }
  }
  const kind = /\/page\.(?:tsx|ts|js|jsx)$/.test(entry.path) ? 'page'
    : entry.path.startsWith('src/app/api/cron/sanad-') ? 'cron' : 'api';
  assert.equal(entry.kind, kind, entry.path);
  assert(entry.note.trim(), `${entry.path}: document why this guard authorises access`);
  assert.deepEqual(exportedMethods(source), [...entry.methods].sort(), `${entry.path}: exported HTTP methods`);

  switch (entry.guard) {
    case 'reviewer-entry':
      assert.equal(entry.kind, 'api');
      assert(nodes.some(node => calls(node, 'createReviewerSession')));
      assert(text.includes('httpOnly: true, secure: true'));
      assert(text.includes("sameSite: 'lax'"));
      assert.match(text, /status: 404/);
      break;
    case 'reviewer-session':
      if (entry.path === 'src/app/google-review/demo/page.tsx') {
        assert.equal(text.trim(), "export { default, metadata, dynamic, runtime } from '../../sanad/google-review/page';");
        break;
      }
      assert(!text.includes("'use client'"));
      assert(nodes.some(node => calls(node, 'readReviewerSession')), entry.path);
      if (entry.kind === 'page') assert(nodes.some(node => calls(node, 'notFound')));
      else {
        assert(nodes.some(node => calls(node, 'sameOriginForm')));
        assert.match(text, /status: 404/);
      }
      break;
    case 'conversation-access':
      assert.equal(entry.kind, 'api', entry.path);
      assert(nodes.some(node => calls(node, 'requireOperator')), `${entry.path}: must call requireOperator`);
      {
        if (entry.path === 'src/app/api/sanad/files/handoff/route.ts') {
          for (const name of ['issueHandoffLink', 'serveHandoffFile']) assert(nodes.some(node => calls(node, name)));
        }
        const accessNodes = entry.path === 'src/app/api/sanad/files/handoff/route.ts'
          ? nodesOf(ts.createSourceFile('handoff-media.ts', readFileSync('src/lib/gateway/handoff-media.ts', 'utf8'), ts.ScriptTarget.Latest, true))
          : nodes.some(node => calls(node, 'sanadConversationAccess'))
          ? nodesOf(ts.createSourceFile('access.ts', readFileSync('src/lib/gateway/sanad-conversation-access.ts', 'utf8'), ts.ScriptTarget.Latest, true))
          : nodes;
        for (const name of ['canSeeConversation', 'canAccessConversationBrand']) {
          assert(accessNodes.some(node => calls(node, name)), `${entry.path}: access must call ${name}`);
        }
      }
      break;
    case 'cron-secret':
      assert.equal(entry.kind, 'cron', entry.path);
      assert(nodes.some(node => ts.isPropertyAccessExpression(node) && node.getText(source) === 'process.env.CRON_SECRET'),
        `${entry.path}: must read CRON_SECRET`);
      assert(nodes.some(node => ts.isPropertyAssignment(node) && node.name.getText(source) === 'status'
        && ts.isNumericLiteral(node.initializer) && node.initializer.text === '401'), `${entry.path}: must answer 401`);
      break;
    case 'admin':
      assert.equal(entry.kind, 'api', entry.path);
      assert(nodes.some(node => calls(node, 'requireOperator')), `${entry.path}: must call requireOperator`);
      assert(nodes.some(node => ts.isIfStatement(node) && nodesOf(node.expression).some(expression => ts.isBinaryExpression(expression)
        && expression.operatorToken.kind === ts.SyntaxKind.ExclamationEqualsEqualsToken
        && ts.isPropertyAccessExpression(expression.left) && expression.left.name.text === 'role'
        && ts.isStringLiteralLike(expression.right) && expression.right.text === 'admin')),
      `${entry.path}: must reject role !== 'admin'`);
      break;
    case 'reviewer':
      // Customer CVs: an authenticated operator who is an admin OR on the configured reviewer list, nobody else.
      assert.equal(entry.kind, 'api', entry.path);
      assert(nodes.some(node => calls(node, 'requireOperator')), `${entry.path}: must call requireOperator`);
      assert(nodes.some(node => calls(node, 'readReviewConfig')) && nodes.some(node => calls(node, 'isReviewer')),
        `${entry.path}: must check the configured reviewer list`);
      assert(text.includes("if (op.role !== 'admin' && (!can(op.access ?? op, 'inbox.view') || !isReviewer(config, op.uid))) return NextResponse.json({ error: 'forbidden' }, { status: 403 });"),
        `${entry.path}: must refuse non-admin non-reviewers with 403`);
      break;
    case 'signed-link':
      if (entry.kind === 'page') {
        assert.equal(entry.path, 'src/app/s/[token]/page.tsx');
        assert(!text.includes("'use client'") && !text.includes('"use client"'), 'status page is server-only');
        assert(nodes.some(node => calls(node, 'loadStatusPage')), 'status page must use the signed loader');
        assert(nodes.some(node => calls(node, 'notFound')), 'unavailable status pages return 404');
        assert.match(text, /force-dynamic/);
        assert.match(text, /revalidate\s*=\s*0/);
        assert.deepEqual(exportedMethods(source), []);
        const loader = readFileSync('src/lib/sanad/daily/status-page.ts', 'utf8');
        assert.match(loader, /verifyStatusToken\(token, env, nowMs\)/);
        for (const module of importedModules(nodes)) assert(!/^firebase\//.test(module), 'no browser Firebase');
        break;
      }
      assert.equal(entry.kind, 'api', entry.path);
      assert(nodes.some(node => calls(node, 'handleSanadFileRequest') || calls(node, 'verifyFileToken')),
        `${entry.path}: must verify the signed file link`);
      assert.deepEqual(exportedMethods(source), ['GET'], `${entry.path}: signed links expose only GET`);
      break;
    case 'admin-api-only': {
      assert.equal(entry.kind, 'page', entry.path);
      for (const module of importedModules(nodes)) {
        assert(!/^(?:firebase\/(?:firestore|database)(?:\/|$)|@\/lib\/firebase(?:$|[-/]))/.test(module),
          `${entry.path}: no Firebase client data imports (${module})`);
      }
      const fetches = nodes.filter(node => calls(node, 'fetch') || calls(node, 'apiFetch'));
      assert(fetches.length > 0, `${entry.path}: data must come through the admin API`);
      for (const node of fetches) {
        assert(ts.isCallExpression(node));
        const target = node.arguments[0];
        // Dynamic query values are allowed only after a fixed Sanad API path and '?' (never a dynamic path).
        assert(target && ((ts.isStringLiteralLike(target) && target.text.startsWith('/api/sanad/'))
          || (ts.isTemplateExpression(target) && /^\/api\/sanad\/[^?]*\?/.test(target.head.text))),
          `${entry.path}: every fetch/apiFetch must target /api/sanad/`);
      }
      break;
    }
    case 'oauth-flow':
      assert(nodes.some(node => calls(node, 'readGmailConfig')), `${entry.path}: inert without a Gmail config`);
      assert(nodes.some(node => calls(node, 'resolveSanadRuntime')), `${entry.path}: inert while Sanad is off`);
      for (const module of importedModules(nodes)) assert(!/^firebase\//.test(module), `${entry.path}: no browser Firebase`);
      if (entry.kind === 'page') {
        assert(!text.includes("'use client'") && !text.includes('"use client"'), `${entry.path}: server-only`);
        assert(nodes.some(node => calls(node, 'inspectConnectLink')), `${entry.path}: must verify the signed connect link`);
        assert(nodes.some(node => calls(node, 'notFound')), `${entry.path}: unavailable → 404`);
        assert.match(text, /force-dynamic/);
      } else {
        assert(nodes.some(node => calls(node, 'startConnect') || calls(node, 'completeConnect')), `${entry.path}: must run the OAuth library`);
      }
      break;
    case 'public-static':
      assert.equal(entry.kind, 'page', entry.path);
      for (const module of importedModules(nodes)) {
        assert(!/^(?:firebase(?:-admin)?(?:\/|$)|@\/lib\/(?:firebase|sanad)(?:$|[-/]))/.test(module), `${entry.path}: static pages read no data (${module})`);
      }
      break;
    default:
      assert.fail(`${entry.path}: unknown guard`);
  }
}

const rules = readFileSync('firestore.rules', 'utf8').replace(/\/\*[\s\S]*?\*\/|\/\/[^\r\n]*/g, '');
assert.doesNotMatch(rules, /\bmatch\s+\/[^\s]*sanad_/, 'Sanad collections must stay closed to browser SDKs');
console.log('✓ Sanad entry point coverage, authorisation guards, HTTP methods and closed browser access');

const dailyRoute = SANAD_ENTRY_POINTS.find(e => e.path === 'src/app/api/sanad/daily/route.ts');
assert.equal(dailyRoute?.guard, 'admin');
assert.deepEqual(dailyRoute?.methods, ['GET', 'POST']);
const dailyPage = SANAD_ENTRY_POINTS.find(e => e.path === 'src/app/dashboard/sanad/daily/page.tsx');
assert.equal(dailyPage?.guard, 'admin-api-only');
const simAction = readFileSync('src/app/api/sanad/sim/action/route.ts', 'utf8');
assert(simAction.indexOf('ownSimConversation(ctx.db') < simAction.indexOf('runDailySimAction(ctx'));
const simScope = readFileSync('src/lib/sanad/daily/sim-scope.ts', 'utf8');
assert.match(simScope, /conv\?\.transport !== 'sim'/);

// Execute the route handlers with local auth/storage fakes. No transport or external service is loaded.
async function strictAdminInputs() {
  let mutations = 0;
  let stored = { ...DEFAULT_REVIEW_CONFIG, reviewerUids: ['reviewer'], samplePct: 17, jobSamplePct: 23,
    onDutyFromLocal: '08:00', onDutyUntilLocal: '16:00' };
  const db = {
    doc: (path: string) => ({ path }), collection: () => ({ doc: () => ({ path: 'audit' }) }),
    runTransaction: async (fn: (tx: unknown) => Promise<unknown>) => fn({
      get: async () => ({ exists: true, data: () => ({ ...stored }) }),
      set: (_ref: unknown, data: typeof stored) => { stored = data; mutations++; },
      create: () => { mutations++; },
    }),
  } as unknown as Firestore;
  const success = async () => { mutations++; return { ok: true, status: 'approved' }; };
  const mocks: Record<string, unknown> = {
    'next/server': { NextResponse }, zod: { z },
    '@/lib/access/capabilities': { can },
    '@/lib/api-auth': { requireOperator: async () => ({ uid: 'admin', role: 'admin' }) },
    '@/lib/firebase-admin': { getAdminDb: () => db },
    '@/lib/sanad/redact': { sanadLog: { error: () => assert.fail('unexpected handler failure') } },
    '@/lib/sanad/safety/admin': {},
    '@/lib/sanad/dogfood': { dogfoodSummary: () => ({ enabled: false, count: 0 }), staffTesterSummary: () => ({ count: 0 }) },
    '@/lib/sanad/safety/kill': { KILL_REASONS, RUNTIME_SWITCHES, setRuntimeSwitch: success, setCustomerKill: success },
    '@/lib/sanad/review/config': { REVIEW_CONFIG_PATCH_SCHEMA, readReviewConfig: async () => stored, isReviewer: () => false, saveReviewConfig },
    '@/lib/sanad/review/decide': { REVIEW_REJECT_REASONS, decideReview: success },
    '@/lib/sanad/review/queue': { JOB_AUDIT_REASONS, JOB_AUDIT_VERDICTS, recordJobAudit: success },
    '@/lib/sanad/metrics/view': { metricsView: async () => { mutations++; return {}; } },
  };
  function loadRoute(name: string) {
    const compiled = ts.transpileModule(readFileSync(`src/app/api/sanad/${name}/route.ts`, 'utf8'), {
      compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
    }).outputText;
    const exports = {} as Record<'POST' | 'GET', (request: NextRequest) => Promise<NextResponse>>;
    runInNewContext(compiled, { exports, Date, require: (id: string) => {
      assert(id in mocks, `unexpected route dependency: ${id}`); return mocks[id];
    } });
    return exports;
  }
  const safety = loadRoute('safety'), review = loadRoute('review'), metrics = loadRoute('metrics');
  const post = (route: typeof safety, body: unknown) => route.POST(new NextRequest('http://localhost/api/sanad/test', {
    method: 'POST', body: JSON.stringify(body), headers: { 'Content-Type': 'application/json' },
  }));
  const runtime = { action: 'runtime', key: 'killed', value: true };
  const customer = { action: 'customer', convId: 'c1', killed: false };
  for (const body of [null, [], 'runtime', { action: 'unknown' },
    { ...runtime, extra: true }, { ...runtime, key: 1 }, { ...runtime, value: 'true' },
    { ...runtime, confirm: 1 }, { ...runtime, confirm: 'wrong' },
    { ...runtime, key: 'dryRun', value: false },
    { ...customer, extra: true }, { ...customer, convId: 1 }, { ...customer, killed: 'false' },
    { ...customer, reason: 7 }, { ...customer, reason: 'misspelled' }, { ...customer, killed: true }]) {
    const before = mutations;
    assert.equal((await post(safety, body)).status, 400, JSON.stringify(body));
    assert.equal(mutations, before, 'refused safety input must not write');
  }
  assert.equal((await post(safety, runtime)).status, 200);
  assert.equal((await post(safety, customer)).status, 200);
  assert.equal((await post(safety, { action: 'runtime', key: 'dryRun', value: false, confirm: 'real-sends' })).status, 200);
  console.log('✓ safety refuses unknown keys, wrong types and malformed optional confirmations');

  const decide = { action: 'decide', applicationId: 'a1', contentHash: 'hash', verdict: 'approved' };
  const job = { action: 'job', postingId: 'p1', verdict: 'ok' };
  for (const body of [null, [], 'decide', { action: 'unknown' },
    { ...decide, extra: true }, { ...decide, applicationId: 1 }, { ...decide, contentHash: false }, { ...decide, verdict: 1 },
    { ...decide, reason: 'other' }, { ...decide, verdict: 'rejected' },
    { ...decide, verdict: 'rejected', reason: 'typo' }, { ...decide, verdict: 'rejected', reason: 1 },
    { ...job, extra: true }, { ...job, postingId: 1 }, { ...job, verdict: true }, { ...job, reason: 'other' },
    { ...job, verdict: 'wrong' }, { ...job, verdict: 'wrong', reason: 'typo' }, { ...job, verdict: 'wrong', reason: 1 },
    { action: 'config', samplePercent: 10 }, { action: 'config', samplePct: '10' },
    { action: 'config', reviewerUids: [1] }, { action: 'config', onDutyFromLocal: false },
    { action: 'config', updatedBy: 'spoofed' }]) {
    const before = mutations;
    assert.equal((await post(review, body)).status, 400, JSON.stringify(body));
    assert.equal(mutations, before, 'refused review input must not write');
  }
  for (const body of [decide, { ...decide, verdict: 'rejected', reason: 'other' }, job, { ...job, verdict: 'wrong', reason: 'other' }]) {
    assert.equal((await post(review, body)).status, 200);
  }
  console.log('✓ review refuses unknown keys, wrong types and reasons outside rejections');

  assert.equal((await post(review, { action: 'config', samplePct: 31 })).status, 200);
  assert.equal(stored.samplePct, 31); assert.equal(stored.jobSamplePct, 23);
  assert.deepEqual(stored.reviewerUids, ['reviewer']);
  assert.equal(stored.onDutyFromLocal, '08:00'); assert.equal(stored.onDutyUntilLocal, '16:00');
  const before = mutations;
  assert.equal((await post(review, { action: 'config', onDutyFromLocal: '17:00' })).status, 400);
  for (const input of [{ samplePercent: 5 }, { samplePct: '5' }, { updatedAtMs: 1 }]) {
    assert.equal((await saveReviewConfig(db, input, { by: 'admin', nowMs: 1 })).ok, false);
  }
  assert.equal(mutations, before);
  console.log('✓ review config rejects misspellings and merges partial updates onto current settings');

  for (const scope of ['', 'typo', 'LIVE']) {
    const before = mutations;
    assert.equal((await metrics.GET(new NextRequest(`http://localhost/api/sanad/metrics?scope=${scope}`))).status, 400);
    assert.equal(mutations, before);
  }
  for (const query of ['', '?scope=live', '?scope=test']) {
    assert.equal((await metrics.GET(new NextRequest(`http://localhost/api/sanad/metrics${query}`))).status, 200);
  }
  console.log('✓ metrics refuses every scope other than live or test');
}

async function privilegedAuthRevocation() {
  let nowMs = 1_000, userReads = 0, handlerAccesses = 0;
  const authState = new Map<string, string>();
  const checked = new Map<string, number>();
  const sessionChecks = new Map<string, number>();
  const tokens = new Map<string, { uid: string; auth_time: number }>();
  let pendingCheck: Promise<void> | undefined;
  const mocks: Record<string, unknown> = {
    'next/server': { NextResponse },
    '@/lib/server/cron-auth': cronAuth,
    '@/lib/access/guard': { createCapabilityGuard: () => undefined },
    '@/lib/firestore-errors': {},
    '@/lib/firebase-admin': {
      getAdminAuth: () => ({ verifyIdToken: async (token: string, checkRevoked?: boolean) => {
        const decoded = tokens.get(token);
        if (!decoded) throw new Error('invalid fake token');
        if (checkRevoked) {
          checked.set(decoded.uid, (checked.get(decoded.uid) ?? 0) + 1);
          const session = `${decoded.uid}:${decoded.auth_time}`;
          sessionChecks.set(session, (sessionChecks.get(session) ?? 0) + 1);
          await pendingCheck;
          const code = authState.get(session) ?? authState.get(decoded.uid);
          if (code) throw Object.assign(new Error('fake Auth rejection'), { code });
        }
        return decoded;
      } }),
      getAdminDb: () => ({ collection: (name: string) => {
        assert.equal(name, 'users');
        return { doc: (uid: string) => ({ get: async () => {
          userReads++;
          return { data: () => ({ role: uid === 'reviewer' ? 'moderator' : 'admin', isActive: true }) };
        } }) };
      } }),
    },
  };
  const guards = {} as Pick<typeof import('../api-auth'), 'requireOperator' | 'invalidateGuardUser'>;
  const compiled = ts.transpileModule(readFileSync('src/lib/api-auth.ts', 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  }).outputText;
  runInNewContext(compiled, { exports: guards, Date: { now: () => nowMs }, require: (id: string) => {
    assert(id in mocks, `unexpected auth dependency: ${id}`); return mocks[id];
  } });
  const request = (token: string) => new NextRequest('http://localhost/api/sanad/test', {
    headers: { authorization: `Bearer ${token}` },
  });
  const addToken = (token: string, uid = token, authTime = 100) => tokens.set(token, { uid, auth_time: authTime });
  const guard = (token: string) => guards.requireOperator(request(token), { checkRevoked: true });
  const expectActive = (result: Awaited<ReturnType<typeof guard>>) => assert(!(result instanceof NextResponse));
  const expectUnauthorized = (result: Awaited<ReturnType<typeof guard>>) => {
    assert(result instanceof NextResponse); assert.equal(result.status, 401);
    assert.equal(result.headers.get('x-auth-retryable'), '1');
  };

  // Exercise the actual sensitive route handlers with the real guard and inert dependencies.
  const routeMocks: Record<string, unknown> = {
    'next/server': { NextResponse }, zod: { z },
    '@/lib/access/capabilities': { can }, '@/lib/api-auth': guards,
    '@/lib/firebase-admin': { getAdminDb: () => { handlerAccesses++; return {}; } },
    '@/lib/sanad/redact': { sanadLog: { error: () => assert.fail('unexpected handler failure') } },
    '@/lib/sanad/safety/admin': { safetyAdminView: async () => ({ ok: true }) },
    '@/lib/sanad/dogfood': { dogfoodSummary: () => ({ enabled: false, count: 0 }), staffTesterSummary: () => ({ count: 0 }) },
    '@/lib/sanad/safety/kill': { KILL_REASONS, RUNTIME_SWITCHES },
    '@/lib/sanad/review/config': { REVIEW_CONFIG_PATCH_SCHEMA,
      readReviewConfig: async () => ({ ...DEFAULT_REVIEW_CONFIG, reviewerUids: ['reviewer'] }),
      isReviewer: (_config: unknown, uid: string) => uid === 'reviewer' },
    '@/lib/sanad/review/decide': { REVIEW_REJECT_REASONS, decideReview: async () => ({ ok: true, status: 'approved' }) },
    '@/lib/sanad/review/queue': { JOB_AUDIT_REASONS, JOB_AUDIT_VERDICTS },
  };
  function loadRoute(name: string) {
    const exports = {} as Record<'GET' | 'POST', (req: NextRequest) => Promise<NextResponse>>;
    const source = ts.transpileModule(readFileSync(`src/app/api/sanad/${name}/route.ts`, 'utf8'), {
      compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
    }).outputText;
    runInNewContext(source, { exports, Date, require: (id: string) => {
      if (id in routeMocks) return routeMocks[id];
      assert(id.startsWith('@/lib/') || id === 'node:crypto', `unexpected route dependency: ${id}`);
      return {}; // Never load real Gmail, gateway or storage dependencies.
    } });
    return exports;
  }
  const routes = ['safety', 'gmail', 'plans', 'daily', 'review', 'tailor', 'sim', 'gateway/session',
    'gateway/activate', 'gateway/conversation', 'allocations', 'collect-now', 'funnel-report',
    'match-preview', 'metrics', 'sim/action', 'supply-report', 'telegram', 'chat'].map(loadRoute);
  for (const code of ['auth/id-token-revoked', 'auth/user-disabled', 'auth/user-not-found']) {
    addToken(code); authState.set(code, code);
    const before = handlerAccesses;
    for (const route of routes) {
      if (route.GET) assert.equal((await route.GET(request(code))).status, 401, `${code}: GET`);
      if (route.POST) assert.equal((await route.POST(new NextRequest(request(code), { method: 'POST',
        body: JSON.stringify({ action: 'decide', applicationId: 'a1', contentHash: 'hash', verdict: 'approved' }),
      }))).status, 401, `${code}: POST`);
    }
    assert.equal(handlerAccesses, before, 'rejected Auth users cannot reach privileged storage or handlers');
    assert.equal(checked.get(code), 1, 'Auth rejection is shared across sensitive routes');
  }
  assert.equal(userReads, 0, 'active user documents cannot override Auth rejection');
  console.log('✓ revoked, disabled and missing Auth users receive cached 401 before sensitive GET/POST handlers');

  addToken('admin'); addToken('reviewer');
  assert.equal((await routes[0].GET(request('admin'))).status, 200);
  assert.equal((await routes[4].POST(new NextRequest(request('reviewer'), { method: 'POST',
    body: JSON.stringify({ action: 'decide', applicationId: 'a1', contentHash: 'hash', verdict: 'approved' }),
  }))).status, 200);
  console.log('✓ active admins and configured reviewers retain privileged access');

  addToken('cached');
  // A previous role-only check must not stand in for a revocation check.
  expectActive(await guards.requireOperator(request('cached')));
  expectActive(await guard('cached'));
  authState.set('cached', 'auth/user-disabled');
  nowMs += 59_999;
  expectActive(await guard('cached')); assert.equal(checked.get('cached'), 1);
  nowMs += 1;
  const readsBeforeExpiry = userReads;
  expectUnauthorized(await guard('cached')); assert.equal(checked.get('cached'), 2);
  assert.equal(userReads, readsBeforeExpiry, 'Auth denial requires no extra Firestore reads');
  expectUnauthorized(await guard('cached')); assert.equal(checked.get('cached'), 2);
  console.log('✓ role cache does not bypass Auth checks; disablement is noticed at the 60-second boundary');

  addToken('parallel');
  let release!: () => void;
  pendingCheck = new Promise<void>(resolve => { release = resolve; });
  const first = guard('parallel'), second = guard('parallel');
  await Promise.resolve();
  release(); pendingCheck = undefined;
  for (const result of await Promise.all([first, second])) expectActive(result);
  assert.equal(checked.get('parallel'), 1, 'concurrent requests share one Auth lookup');
  expectActive(await guard('parallel')); assert.equal(checked.get('parallel'), 1);
  nowMs += 60_000;
  expectActive(await guard('parallel')); assert.equal(checked.get('parallel'), 2);
  guards.invalidateGuardUser('parallel');
  expectActive(await guard('parallel')); assert.equal(checked.get('parallel'), 3);
  console.log('✓ successful Auth checks are shared, expire after 60 seconds and clear on explicit invalidation');

  addToken('new-login', 'sessions', 200); addToken('old-login', 'sessions', 100);
  expectActive(await guard('new-login'));
  expectActive(await guard('old-login'));
  addToken('refreshed-old-login', 'sessions', 100);
  expectActive(await guard('refreshed-old-login'));
  expectActive(await guard('new-login'));
  assert.equal(sessionChecks.get('sessions:200'), 1);
  assert.equal(sessionChecks.get('sessions:100'), 1);
  nowMs += 60_000;
  expectActive(await guard('new-login')); expectActive(await guard('old-login'));
  assert.equal(sessionChecks.get('sessions:200'), 2);
  assert.equal(sessionChecks.get('sessions:100'), 2);
  guards.invalidateGuardUser('sessions');
  authState.set('sessions:100', 'auth/id-token-revoked');
  expectActive(await guard('new-login'));
  expectUnauthorized(await guard('old-login'));
  expectUnauthorized(await guard('refreshed-old-login'));
  assert.equal(sessionChecks.get('sessions:200'), 3);
  assert.equal(sessionChecks.get('sessions:100'), 3);
  console.log('✓ devices share checks only within their session; TTL and user invalidation cover every session');

  for (const code of ['auth/network-request-failed', 'auth/quota-exceeded', 'ETIMEDOUT']) {
    addToken(code); authState.set(code, code);
    expectUnauthorized(await guard(code)); assert.equal(checked.get(code), 1);
    authState.delete(code);
    expectActive(await guard(code)); assert.equal(checked.get(code), 2);
    expectActive(await guard(code)); assert.equal(checked.get(code), 2);
  }
  console.log('✓ transient Auth failures deny one request and retry immediately after recovery');

  for (let session = 0; session <= 500; session++) {
    addToken(`bounded-${session}`, 'bounded', session);
    expectActive(await guard(`bounded-${session}`));
  }
  expectActive(await guard('bounded-500'));
  assert.equal(sessionChecks.get('bounded:500'), 1, 'recent sessions remain cached');
  expectActive(await guard('bounded-0'));
  assert.equal(sessionChecks.get('bounded:0'), 2, 'oldest session is evicted at the cache limit');
  console.log('✓ revocation cache stays bounded when more than 500 sessions arrive within one TTL');

  expectUnauthorized(await guard('invalid-token'));
  console.log('✓ invalid tokens remain unauthorized');
}

function loadMockRoute(name: string, mocks: Record<string, unknown>) {
  const exports = {} as Record<'GET' | 'POST', (request: NextRequest) => Promise<NextResponse>>;
  const compiled = ts.transpileModule(readFileSync(`src/app/api/sanad/${name}/route.ts`, 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  }).outputText;
  runInNewContext(compiled, { exports, Date, process: { env: {} }, require: (id: string) => {
    assert(id in mocks, `unexpected route dependency: ${id}`);
    return mocks[id];
  } });
  return exports;
}

async function routesAuthenticateFirst() {
  let authenticated = false, reviewer = false, hintReads = 0, configReads = 0, bodyReads = 0;
  const mocks: Record<string, unknown> = {
    'next/server': { NextResponse }, zod: { z },
    '@/lib/access/capabilities': { can },
    '@/lib/api-auth': { requireOperator: async () => authenticated
      ? { uid: 'operator', role: 'moderator' } : NextResponse.json({ error: 'unauthorized' }, { status: 401 }) },
    '@/lib/firebase-admin': { getAdminDb: () => ({}) },
    '@/lib/sanad/review/config': { REVIEW_CONFIG_PATCH_SCHEMA,
      readReviewConfig: async () => { configReads++; return DEFAULT_REVIEW_CONFIG; }, isReviewer: () => reviewer },
    '@/lib/sanad/review/decide': { REVIEW_REJECT_REASONS, decideReview: () => assert.fail('unexpected review operation') },
    '@/lib/sanad/review/queue': { JOB_AUDIT_REASONS, JOB_AUDIT_VERDICTS },
    '@/lib/sanad/gateway/config': { parseGatewaySessions: () => { hintReads++; return new Set(['allowed']); } },
    '@/lib/sanad/redact': { sanadLog: { error: () => assert.fail('unexpected handler failure') } },
  };
  // All remaining gateway imports are inert; rejected requests must never call them.
  for (const id of ['@/lib/whatsapp/ai-policy', '@/lib/sanad/config', '@/lib/sanad/gateway/action-rules',
    '@/lib/sanad/gateway/actions', '@/lib/sanad/storage/r2-private', '@/lib/gateway/sanad-bridge',
    '@/lib/gateway/sanad-conversation-access', '@/lib/gateway/sanad-sale', '@/lib/gateway/sanad-plan-deps',
    '@/lib/sanad/gateway/identity', '@/lib/sanad/funnel/ids', '@/lib/sanad/plans/config',
    '@/lib/sanad/plans/activate', '@/lib/sanad/plans/payment', '@/lib/sanad/plans/presentation', '@/lib/sanad/plans/store', '@/lib/sanad/plans/returning',
    '@/lib/sanad/dogfood', '@/lib/gateway/handoff-media', '@/lib/sanad/tracks', '@/lib/sanad/funnel/guided-state']) mocks[id] = {};
  const handoff = loadMockRoute('files/handoff', mocks);
  for (const method of ['GET', 'POST'] as const) {
    const response = await handoff[method](new NextRequest('http://localhost/api/sanad/files/handoff', { method }));
    assert.equal(response.status, 401, `private handoff ${method} authenticates first`);
    assert.deepEqual(await response.json(), { error: 'unauthorized' });
  }
  for (const name of ['gateway/activate', 'gateway/conversation']) {
    const route = loadMockRoute(name, mocks);
    for (const session of ['allowed', 'disallowed']) {
      const response = await route.GET(new NextRequest(`http://localhost/api/sanad/${name}?session=${session}&hasSanad=false`));
      assert.equal(response.status, 401);
      assert.deepEqual(await response.json(), { error: 'unauthorized' });
    }
    authenticated = true;
    const response = await route.GET(new NextRequest(`http://localhost/api/sanad/${name}?session=disallowed&hasSanad=false`));
    assert.equal(response.status, 200);
    assert.equal((await response.json()).reasonIfNot, 'session_not_allowed');
    authenticated = false;
  }
  assert.equal(hintReads, 2, 'only authenticated requests inspect session hints');
  console.log('✓ anonymous allowed and disallowed session hints receive the same authentication rejection');

  const review = loadMockRoute('review', mocks);
  for (const authorized of [false, true]) {
    authenticated = authorized;
    for (const body of ['{', '{}', JSON.stringify({ action: 'decide', applicationId: 'a1', contentHash: 'hash', verdict: 'approved' })]) {
      const request = new NextRequest('http://localhost/api/sanad/review', { method: 'POST', body });
      request.json = async () => { bodyReads++; return JSON.parse(body); };
      assert.equal((await review.POST(request)).status, authorized ? 403 : 401);
    }
  }
  assert.equal(bodyReads, 0, 'anonymous and non-reviewer bodies must not be parsed');
  assert.equal(configReads, 3, 'anonymous requests must not read review configuration');
  reviewer = true;
  for (const body of ['{', '{}']) {
    assert.equal((await review.POST(new NextRequest('http://localhost/api/sanad/review', { method: 'POST', body }))).status, 400);
  }
  console.log('✓ review authenticates and authorizes before parsing malformed or well-formed bodies');
}

async function boundedSimulatorReads() {
  const convId = 'sim-conversation';
  const handoffs = Array.from({ length: 125 }, (_, atMs) => ({ convId, atMs }));
  // Ascending insertion order at tied timestamps exposes limiting before all tie keys are ordered.
  const events = Array.from({ length: 150 }, (_, i) => ({ convId, atMs: Math.floor(i / 6),
    turnSeq: Math.floor((i % 6) / 2), eventIndex: i % 2 }));
  const queries: Array<{ name: string; orders: string[]; cap: number | undefined }> = [];
  const db = {
    doc: () => ({ get: async () => ({ data: () => undefined }) }),
    collection: (name: string) => {
      if (name === 'previews') return { doc: () => ({ get: async () => ({ data: () => undefined }) }) };
      assert(['sanad_handoffs', 'sanad_funnel_events'].includes(name));
      const query = { name, orders: [] as string[], cap: undefined as number | undefined };
      queries.push(query);
      const chain = {
        where: (field: string, op: string, value: string) => {
          assert.deepEqual([field, op, value], ['convId', '==', convId]); return chain;
        },
        orderBy: (field: string, direction: string) => {
          assert.equal(direction, 'desc'); query.orders.push(field); return chain;
        },
        limit: (cap: number) => { query.cap = cap; return chain; },
        get: async () => {
          assert.equal(query.cap, 100, 'the query must limit reads before get');
          const rows = name === 'sanad_handoffs' ? handoffs : events;
          const sorted = [...rows].sort((a, b) => {
            for (const field of query.orders) {
              const delta = Number((b as Record<string, number | string>)[field])
                - Number((a as Record<string, number | string>)[field]);
              if (delta) return delta;
            }
            return 0;
          }).slice(0, query.cap);
          return { docs: sorted.map(row => ({ data: () => row })) };
        },
      };
      return chain;
    },
  };
  const route = loadMockRoute('sim', {
    'node:crypto': {}, 'next/server': { NextResponse },
    '@/lib/access/capabilities': { can },
    '@/lib/api-auth': { requireOperator: async () => ({ uid: 'admin', role: 'admin' }) },
    '@/lib/sanad/redact': { sanadLog: { error: () => assert.fail('unexpected simulator failure') } },
    '@/lib/sanad/funnel/sim-api': { simContext: async () => ({ db }), simCapabilities: () => ({}),
      simLabel: (label: string) => label, simIdentity: () => ({ convId, numberHash: 'number' }),
      ownSimConversation: async () => ({ state: {}, sim: {} }), simStateView: () => ({}),
      simTranscriptView: () => [], simKnownError: () => null },
    '@/lib/sanad/funnel/store': { listSimConversations: async () => [], readTranscript: async () => [],
      SANAD_HANDOFFS_COLLECTION: 'sanad_handoffs', SANAD_FUNNEL_EVENTS_COLLECTION: 'sanad_funnel_events' },
    '@/lib/sanad/plans/config': { readSanadPlans: async () => ({}) },
    '@/lib/sanad/plans/presentation': { activePlans: () => [], subscriptionSummary: () => null },
    '@/lib/sanad/funnel/guided-state': { customerTrack: () => null },
    '@/lib/sanad/funnel/preview-claim': { SANAD_PREVIEWS_COLLECTION: 'previews' },
  });
  const response = await route.GET(new NextRequest('http://localhost/api/sanad/sim?label=test'));
  assert.equal(response.status, 200);
  const result = await response.json();
  assert.deepEqual(result.handoffs, [...handoffs].reverse().slice(0, 100));
  assert.deepEqual(result.events, [...events].sort((a, b) => b.atMs - a.atMs || b.turnSeq - a.turnSeq || b.eventIndex - a.eventIndex).slice(0, 100));
  assert.deepEqual(queries.map(q => q.orders), [['atMs'], ['atMs', 'turnSeq', 'eventIndex']]);
  const indexes = JSON.parse(readFileSync('firestore.indexes.json', 'utf8')).indexes as Array<{
    collectionGroup: string; queryScope: string; fields: Array<{ fieldPath: string; order: string }>;
  }>;
  for (const query of queries) {
    assert(indexes.some(index => index.collectionGroup === query.name && index.queryScope === 'COLLECTION'
      && JSON.stringify(index.fields) === JSON.stringify([{ fieldPath: 'convId', order: 'ASCENDING' },
        ...query.orders.map(fieldPath => ({ fieldPath, order: 'DESCENDING' }))])), `${query.name}: matching composite index`);
  }
  console.log('✓ simulator queries cap handoffs and events at the latest 100 with deterministic event ties');
}

async function sanadPageCapabilities() {
  let op = { uid: 'operator', role: 'admin', access: { role: 'admin', revokes: ['settings.funnel'] } };
  let privilegedReads = 0;
  const adminRoutes = ['allocations', 'collect-now', 'daily', 'funnel-report', 'gmail', 'match-preview',
    'metrics', 'plans', 'safety', 'sim', 'sim/action', 'supply-report', 'tailor', 'telegram', 'chat'];
  const load = (name: string) => {
    const exports = {} as Record<string, (request: NextRequest) => Promise<NextResponse>>;
    const compiled = ts.transpileModule(readFileSync(`src/app/api/sanad/${name}/route.ts`, 'utf8'), {
      compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
    }).outputText;
    runInNewContext(compiled, { exports, Date, process: { env: {} }, require: (id: string) => {
      if (id === 'next/server') return { NextResponse };
      if (id === 'zod') return { z };
      if (id === '@/lib/api-auth') return { requireOperator: async () => op };
      if (id === '@/lib/access/capabilities') return { can };
      if (id === '@/lib/firebase-admin') return { getAdminDb: () => { privilegedReads++; return {}; } };
      if (id === '@/lib/sanad/review/config') return { REVIEW_CONFIG_PATCH_SCHEMA,
        readReviewConfig: async () => ({ ...DEFAULT_REVIEW_CONFIG, reviewerUids: ['operator'] }),
        isReviewer: (config: typeof DEFAULT_REVIEW_CONFIG, uid: string) => config.reviewerUids.includes(uid) };
      if (id === '@/lib/sanad/review/decide') return { REVIEW_REJECT_REASONS,
        decideReview: async () => ({ ok: true, status: 'approved' }) };
      if (id === '@/lib/sanad/review/queue') return { JOB_AUDIT_REASONS, JOB_AUDIT_VERDICTS,
        reviewQueue: async () => [], jobAuditQueue: async () => [], reviewDetail: async () => ({ id: 'application' }) };
      if (id === '@/lib/sanad/redact') return { sanadLog: { error: () => {} } };
      if (id === '@/lib/sanad/safety/kill') return { KILL_REASONS, RUNTIME_SWITCHES };
      assert(id.startsWith('@/lib/') || id === 'node:crypto', id);
      return {}; // Denied requests must not invoke any service or read privileged storage.
    } });
    return exports;
  };
  for (const name of adminRoutes) {
    const route = load(name);
    for (const method of ['GET', 'POST']) {
      if (!route[method]) continue;
      const response = await route[method](new NextRequest(`http://localhost/api/sanad/${name}`, {
        method, ...(method === 'POST' ? { body: '{' } : {}),
      }));
      assert.equal(response.status, 403, `${name} ${method}: revoked settings.funnel`);
      assert.deepEqual(await response.json(), { error: 'forbidden' });
    }
  }
  assert.equal(privilegedReads, 0, 'page capability denial precedes data access and body parsing');
  const review = load('review');
  op = { uid: 'operator', role: 'moderator', access: { role: 'moderator', revokes: ['inbox.view'] } };
  for (const suffix of ['', '?id=application']) {
    assert.equal((await review.GET(new NextRequest(`http://localhost/api/sanad/review${suffix}`))).status, 403);
  }
  const decide = () => new NextRequest('http://localhost/api/sanad/review', { method: 'POST',
    body: JSON.stringify({ action: 'decide', applicationId: 'a1', contentHash: 'hash', verdict: 'approved' }) });
  assert.equal((await review.POST(decide())).status, 403, 'listed reviewer still needs inbox.view');
  op.access.revokes = [];
  assert.equal((await review.GET(new NextRequest('http://localhost/api/sanad/review'))).status, 200);
  assert.equal((await review.GET(new NextRequest('http://localhost/api/sanad/review?id=application'))).status, 200);
  assert.equal((await review.POST(decide())).status, 200);
  op.uid = 'not-listed';
  assert.equal((await review.GET(new NextRequest('http://localhost/api/sanad/review'))).status, 403,
    'inbox.view alone does not replace the reviewer list');
  console.log('✓ Sanad APIs enforce page capabilities alongside admin roles and the reviewer list');
}

async function main() {
  await sanadPageCapabilities();
  await strictAdminInputs();
  await privilegedAuthRevocation();
  await routesAuthenticateFirst();
  await boundedSimulatorReads();
}
main().catch(error => { console.error(error); process.exitCode = 1; });
