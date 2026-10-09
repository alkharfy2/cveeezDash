import assert from 'node:assert/strict';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join, relative, sep } from 'node:path';
import ts from 'typescript';
import { ALLOWED_EXCEPTIONS, GATED_AUTOMATIONS } from '../automation-registry';

const outbound = /^(sendWaha\w*|sendTextMessage|salesSend\w*|sendPushToUsers|sendInteractive\w*|sendImageMessage|sendDocumentMessage|sendTemplateMessage|sendMediaByIdMessage|sendAudioMessage|sendVideoMessage|sendAiMedia\w*|sendMessenger\w*)$/;
function sends(source: string): boolean {
  const tree = ts.createSourceFile('scan.ts', source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
  const aliases = new Set<string>();
  // Destructured aliases such as sendTextMessage: sendFaq must also be inventoried.
  function bindings(node: ts.Node) {
    if (ts.isBindingElement(node) && node.propertyName && outbound.test(node.propertyName.getText(tree))) aliases.add(node.name.getText(tree));
    if (ts.isImportSpecifier(node) && outbound.test((node.propertyName || node.name).text)) aliases.add(node.name.text);
    ts.forEachChild(node, bindings);
  }
  bindings(tree);
  let found = false;
  function visit(node: ts.Node) {
    if (ts.isCallExpression(node)) {
      const name = ts.isPropertyAccessExpression(node.expression) ? node.expression.name.text : node.expression.getText(tree);
      if (outbound.test(name) || aliases.has(name) || /\bwahaClient\.send$/.test(node.expression.getText(tree))) found = true;
    }
    ts.forEachChild(node, visit);
  }
  visit(tree);
  return found;
}
assert(sends("const { sendTextMessage: sendHidden } = api; sendHidden('a', 'b');"));
assert(sends("wahaClient.send('a');"));
assert(!sends('// sendTextMessage(a);\nconst text = "sendWahaText(a)";'));
const problems: string[] = [];
function walk(dir: string) {
  for (const name of readdirSync(dir)) {
    const file = join(dir, name);
    if (statSync(file).isDirectory()) { if (name !== '__tests__') walk(file); continue; }
    if (!/\.(ts|tsx)$/.test(name)) continue;
    const source = readFileSync(file, 'utf8');
    const rel = relative(process.cwd(), file).split(sep).join('/');
    if (sends(source) && !ALLOWED_EXCEPTIONS[rel]
      && !(GATED_AUTOMATIONS.includes(rel as typeof GATED_AUTOMATIONS[number]) && /import[^;]+canAiAutoReply[^;]+ai-policy-gate/.test(source))) problems.push(rel);
  }
}
walk(join(process.cwd(), 'src'));
for (const file of GATED_AUTOMATIONS) {
  const source = readFileSync(file, 'utf8');
  assert(/\bcanAiAutoReply\(/.test(source), `${file} must call the gate`);
}
assert.deepEqual(problems, [], 'Unregistered outbound sender: gate it or record the owner decision');
console.log('✓ outbound calls and aliases are registered; sales paths call the policy; reviewed service/staff exceptions remain ungated');
