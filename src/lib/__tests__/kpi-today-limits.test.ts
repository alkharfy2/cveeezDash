import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import ts from 'typescript';
import { TEAM_MONEY_CAP, TEAM_READ_CAP } from '../kpi/cycle';
import { DAILY_CAP, MONEY_CAP } from '../kpi/server/today-sources';
import { ASSESSMENT_READ_CAP } from '../kpi/server/assessment-store';

const FIRESTORE_QUERY_LIMIT = 10000;
for (const [name, cap] of Object.entries({ TEAM_MONEY_CAP, TEAM_READ_CAP, DAILY_CAP, MONEY_CAP, ASSESSMENT_READ_CAP })) {
  assert.ok(cap + 1 <= FIRESTORE_QUERY_LIMIT, `${name} must leave room for an overflow row`);
}

// Parse literals so numeric separators are covered and comments/strings are ignored.
function scan(dir: string): void {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) {
      scan(path);
    } else if (/\.[cm]?[jt]sx?$/.test(entry.name)) {
      const source = ts.createSourceFile(path, readFileSync(path, 'utf8'), ts.ScriptTarget.Latest, true);
      function visit(node: ts.Node): void {
        if (ts.isCallExpression(node) && ts.isPropertyAccessExpression(node.expression)
          && node.expression.name.text === 'limit' && node.arguments.length === 1) {
          const arg = node.arguments[0];
          if (ts.isNumericLiteral(arg)) {
            assert.ok(Number(arg.text) <= FIRESTORE_QUERY_LIMIT, `${path}: ${node.getText(source)} exceeds Firestore's query limit`);
          }
        }
        ts.forEachChild(node, visit);
      }
      visit(source);
    }
  }
}
scan(join(process.cwd(), 'src', 'lib', 'kpi'));
console.log('kpi-today-limits tests passed');
