import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { runInNewContext } from 'node:vm';
import ts from 'typescript';
import { capabilitiesForPath } from '../access/routes';

// Evaluate only the actual configuration declarations. Inject icon names so the
// snapshot covers icons without loading Next, React contexts or Firebase listeners.
function readSidebarConfiguration(source: string, icons: Record<string, string>) {
  const ast = ts.createSourceFile('sidebar.tsx', source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
  const names = ['ALL', 'STAFF', 'MANAGEMENT', 'SIDEBAR_SECTIONS'];
  const declarations = ast.statements.filter((statement): statement is ts.VariableStatement =>
    ts.isVariableStatement(statement) && statement.declarationList.declarations.some(declaration =>
      names.includes(declaration.name.getText(ast))
    )
  ).map(statement => statement.getText(ast)).join('\n');
  assert.equal(declarations.includes('SIDEBAR_SECTIONS'), true, 'Sidebar schema must exist');
  const { outputText } = ts.transpileModule(declarations + '\nSIDEBAR_SECTIONS;', {
    compilerOptions: { target: ts.ScriptTarget.ES2017 },
  });
  const sections = JSON.parse(JSON.stringify(runInNewContext(outputText, { ...icons }, { timeout: 1000 })));
  // Who sees an item comes from its page's capability in src/lib/access/routes.ts — snapshot that too.
  return sections.map((section: { items: { href: string }[] }) => ({
    ...section,
    items: section.items.map(item => ({ ...item, capabilities: capabilitiesForPath(item.href) })),
  }));
}

const source = readFileSync(join(process.cwd(), 'src/components/dashboard/sidebar.tsx'), 'utf8');
const snapshot = JSON.parse(readFileSync(join(process.cwd(), 'src/lib/__tests__/snapshots/sidebar.json'), 'utf8'));
const icons = Object.fromEntries(snapshot.flatMap((section: { items: { icon: string }[] }) =>
  section.items.map(item => [item.icon, item.icon])
));
assert.deepEqual(readSidebarConfiguration(source, icons), snapshot,
  'Sidebar items, order, labels, icons, roles, capabilities, links, badges and section rules must remain unchanged');

// Prove the guard catches a permission change, rather than merely saving a new baseline.
assert.notDeepEqual(readSidebarConfiguration(source.replace("href: '/dashboard/orders'", "href: '/dashboard/team'"), icons), snapshot);
console.log('  ✓ sidebar configuration matches the original snapshot; permission mutation is detected');
