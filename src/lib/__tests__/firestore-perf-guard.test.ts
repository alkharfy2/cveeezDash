import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { join, relative } from 'node:path';
import ts from 'typescript';

const TARGETS = new Set(['tasks', 'whatsapp_conversations', 'whatsapp_messages', 'activities', 'taskComments', 'reply_events', 'money_events']);
const ALLOWED: Readonly<Record<string, string>> = {
  'src/components/dashboard/moderator-dashboard.tsx': 'Intentional full-history salary and KPI math.',
  'src/components/dashboard/sidebar.tsx': 'Validated realtime badges mitigated by limit(50).',
  'src/components/dashboard/team-leader-dashboard.tsx': 'Legacy team history and salary comparisons require all tasks; bounding changes totals.',
  'src/app/dashboard/unverified-payments/page.tsx': 'Legacy receipt verification and monthly bank comparison require historical tasks; bounding hides payments.',
};

// Inject source text so guard behavior can be tested without fixture files or Firestore.
function violations(source: string): number[] {
  const file = 'client.tsx';
  const host = ts.createCompilerHost({ noResolve: true });
  const ast = ts.createSourceFile(file, source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
  host.getSourceFile = name => name === file ? ast : undefined;
  const program = ts.createProgram([file], { noResolve: true, noLib: true }, host);
  const checker = program.getTypeChecker();
  const failures: number[] = [];
  function queryFacts(node: ts.Node, seen = new Set<ts.Node>()): { target: boolean; bounded: boolean } {
    if (seen.has(node)) return { target: false, bounded: false };
    seen.add(node);
    let target = false;
    let bounded = false;
    if (ts.isIdentifier(node)) {
      for (const declaration of checker.getSymbolAtLocation(node)?.declarations ?? []) {
        if (ts.isVariableDeclaration(declaration) && declaration.initializer) {
          const facts = queryFacts(declaration.initializer, seen);
          target ||= facts.target; bounded ||= facts.bounded;
        }
      }
    }
    if (ts.isCallExpression(node)) {
      const name = ts.isPropertyAccessExpression(node.expression) ? node.expression.name.text : node.expression.getText(ast);
      // Firestore modular constraints, SDK chained queries, and exact document listeners.
      bounded ||= ['where', 'limit', 'limitToLast', 'doc'].includes(name);
      if (name === 'collection') target ||= node.arguments.some(arg => ts.isStringLiteralLike(arg) && TARGETS.has(arg.text));
    }
    ts.forEachChild(node, child => {
      const facts = queryFacts(child, seen);
      target ||= facts.target; bounded ||= facts.bounded;
    });
    return { target, bounded };
  }
  function visit(node: ts.Node) {
    if (ts.isCallExpression(node) && /^(useCollection|onSnapshot)$/.test(node.expression.getText(ast).split('.').pop()!)) {
      const facts = node.arguments[0] && queryFacts(node.arguments[0]);
      if (facts?.target && !facts.bounded) failures.push(ast.getLineAndCharacterOfPosition(node.getStart(ast)).line + 1);
    }
    ts.forEachChild(node, visit);
  }
  visit(ast);
  return failures;
}
assert.equal(violations("onSnapshot(collection(db, 'tasks'), callback)").length, 1);
assert.equal(violations("const q = collection(db, 'tasks'); useCollection(q)").length, 1);
assert.equal(violations("const q = query(collection(db, 'tasks'), where('uid', '==', uid)); useCollection(q)").length, 0);
assert.equal(violations("onSnapshot(query(collection(db, 'money_events'), limit(50)), callback)").length, 0);
assert.equal(violations("onSnapshot(collection(db, 'tasks'), () => limit(50))").length, 1);
assert.equal(violations("// onSnapshot(collection(db, 'tasks'))").length, 0);
assert.equal(violations("const q = useMemo(() => collection(db, 'tasks'), []); useCollection(q)").length, 1);
assert.equal(violations("const q = collection(db, 'tasks'); const other = query(collection(db, 'users'), limit(5)); useCollection(q)").length, 1);

function files(dir: string, list = readdirSync): string[] {
  return list(dir, { withFileTypes: true }).flatMap(entry => entry.isDirectory() ? files(join(dir, entry.name), list) : /\.tsx?$/.test(entry.name) ? [join(dir, entry.name)] : []);
}
const failures: string[] = [];
for (const file of [...files('src/app'), ...files('src/components')]) {
  const path = relative(process.cwd(), file).replace(/\\/g, '/');
  const source = readFileSync(file, 'utf8');
  // API routes/server actions are not client listeners. No src/lib/server scan.
  if (path.startsWith('src/app/api/') || /^['"]use server['"];?/m.test(source) || ALLOWED[path]) continue;
  for (const line of violations(source)) failures.push(path + ':' + line);
}
assert.deepEqual(failures, [], 'Unbounded client listeners: ' + failures.join(', '));
console.log('✓ Firestore performance guard: client scope, query expressions, explicit legacy allowances');
