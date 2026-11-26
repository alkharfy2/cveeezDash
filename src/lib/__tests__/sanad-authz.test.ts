import './sanad-test-guard';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import ts from 'typescript';
import { SANAD_ENTRY_POINTS, SANAD_PRIVATE_COLLECTIONS } from '../sanad/authz-matrix';
import { getCollectionMeta, assertReadable, assertWritable } from '../mcp/registry';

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

function nodesOf(source: ts.SourceFile): ts.Node[] {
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
  return path === 'src/app/s/[token]/page.tsx' || (/\/route\.(?:ts|tsx|js|mjs)$/.test(path) && path.includes('/sanad'))
    || ((path.startsWith('src/app/dashboard/sanad/') || path.startsWith('src/app/connect/') || path.startsWith('src/app/sanad/'))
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
  const kind = /\/page\.(?:tsx|ts|js|jsx)$/.test(entry.path) ? 'page'
    : entry.path.startsWith('src/app/api/cron/sanad-') ? 'cron' : 'api';
  assert.equal(entry.kind, kind, entry.path);
  assert(entry.note.trim(), `${entry.path}: document why this guard authorises access`);
  assert.deepEqual(exportedMethods(source), [...entry.methods].sort(), `${entry.path}: exported HTTP methods`);

  switch (entry.guard) {
    case 'conversation-access':
      assert.equal(entry.kind, 'api', entry.path);
      assert(nodes.some(node => calls(node, 'requireOperator')), `${entry.path}: must call requireOperator`);
      {
        const accessNodes = nodes.some(node => calls(node, 'sanadConversationAccess'))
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
      assert(nodes.some(node => ts.isIfStatement(node) && ts.isBinaryExpression(node.expression)
        && node.expression.operatorToken.kind === ts.SyntaxKind.ExclamationEqualsEqualsToken
        && ts.isPropertyAccessExpression(node.expression.left) && node.expression.left.name.text === 'role'
        && ts.isStringLiteralLike(node.expression.right) && node.expression.right.text === 'admin'),
      `${entry.path}: must reject role !== 'admin'`);
      break;
    case 'reviewer':
      // Customer CVs: an authenticated operator who is an admin OR on the configured reviewer list, nobody else.
      assert.equal(entry.kind, 'api', entry.path);
      assert(nodes.some(node => calls(node, 'requireOperator')), `${entry.path}: must call requireOperator`);
      assert(nodes.some(node => calls(node, 'readReviewConfig')) && nodes.some(node => calls(node, 'isReviewer')),
        `${entry.path}: must check the configured reviewer list`);
      assert(text.includes("if (op.role !== 'admin' && !isReviewer(config, op.uid)) return NextResponse.json({ error: 'forbidden' }, { status: 403 });"),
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
