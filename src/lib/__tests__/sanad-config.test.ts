import './sanad-test-guard';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import ts from 'typescript';
import { liveDeliveryEnabled, resolveSanadRuntime } from '../sanad/config';

const OFF = { enabled: false, killed: false, dryRun: true };
const prod = { NODE_ENV: 'production', SANAD_ENABLED: 'true', SANAD_DRY_RUN: 'false' };

for (const [value, expected] of [['true', true], [' TRUE ', true], ['1', false], ['yes', false], ['', false], [undefined, false]] as const) {
  assert.equal(liveDeliveryEnabled({ SANAD_LIVE_DELIVERY: value }), expected, `live delivery: ${String(value)}`);
}
assert.equal(liveDeliveryEnabled({}), false);
console.log('✓ live delivery defaults OFF and requires trimmed, case-insensitive true');

// Default: nothing set → off and dry.
assert.deepEqual(resolveSanadRuntime({}, null), OFF);
assert.deepEqual(resolveSanadRuntime({ NODE_ENV: 'production' }, { dryRun: false }), OFF);
// Only the exact string "true" enables (trimmed, case-insensitive) — "1"/"yes" do not.
assert.equal(resolveSanadRuntime({ SANAD_ENABLED: '1' }, null).enabled, false);
assert.equal(resolveSanadRuntime({ SANAD_ENABLED: 'yes' }, null).enabled, false);
assert.equal(resolveSanadRuntime({ SANAD_ENABLED: ' TRUE\r\n' }, null).enabled, true);
console.log('✓ off and dry unless SANAD_ENABLED=true');

// Enabled is still dry unless ALL four conditions hold.
assert.equal(resolveSanadRuntime({ SANAD_ENABLED: 'true' }, null).dryRun, true);
assert.equal(resolveSanadRuntime(prod, null).dryRun, true, 'no runtime doc → dry');
assert.equal(resolveSanadRuntime(prod, {}).dryRun, true, 'doc without dryRun → dry');
assert.equal(resolveSanadRuntime(prod, { dryRun: 'false' }).dryRun, true, 'string "false" in doc is not false');
assert.equal(resolveSanadRuntime({ ...prod, NODE_ENV: 'development' }, { dryRun: false }).dryRun, true, 'dev → dry');
assert.equal(resolveSanadRuntime({ ...prod, SANAD_DRY_RUN: undefined }, { dryRun: false }).dryRun, true, 'env unset → dry');
assert.equal(resolveSanadRuntime({ ...prod, SANAD_DRY_RUN: '0' }, { dryRun: false }).dryRun, true);
assert.deepEqual(resolveSanadRuntime(prod, { dryRun: false }), { enabled: true, killed: false, dryRun: false });
console.log('✓ real sends need production + SANAD_DRY_RUN=false + runtime doc dryRun:false');

// Kill switch wins over everything, from env or doc.
assert.deepEqual(resolveSanadRuntime({ ...prod, SANAD_KILL: 'true' }, { dryRun: false }), { enabled: false, killed: true, dryRun: true });
assert.deepEqual(resolveSanadRuntime(prod, { dryRun: false, killed: true }), { enabled: false, killed: true, dryRun: true });
assert.equal(resolveSanadRuntime(prod, { dryRun: false, killed: 'true' }).killed, false, 'only boolean true kills from the doc');
console.log('✓ kill switch overrides enable and real-send');

const configSource = ts.createSourceFile('next.config.ts', readFileSync('next.config.ts', 'utf8'), ts.ScriptTarget.Latest, true);
let runtimeCaching: ts.ArrayLiteralExpression | undefined;
function visit(node: ts.Node): void {
  if (ts.isPropertyAssignment(node) && node.name.getText(configSource) === 'runtimeCaching'
    && ts.isArrayLiteralExpression(node.initializer)) runtimeCaching = node.initializer;
  ts.forEachChild(node, visit);
}
visit(configSource);
assert(runtimeCaching);
const first = runtimeCaching.elements[0];
assert(ts.isObjectLiteralExpression(first));
const matcher = first.properties.find((node): node is ts.PropertyAssignment => ts.isPropertyAssignment(node) && node.name.getText(configSource) === 'urlPattern');
const handler = first.properties.find((node): node is ts.PropertyAssignment => ts.isPropertyAssignment(node) && node.name.getText(configSource) === 'handler');
assert(matcher && handler);
assert.equal(handler.initializer.getText(configSource), "'NetworkOnly'");
const matches = new Function(ts.transpile(`return (${matcher.initializer.getText(configSource)});`))() as (input: { url: URL }) => boolean;
assert.equal(matches({ url: new URL('https://dash.example/api/sanad/files/bearer?x=cv.png') }), true);
assert.equal(matches({ url: new URL('https://dash.example/api/sanad/status') }), true);
assert.equal(matches({ url: new URL('https://dash.example/icons/cv.png') }), false);

const mediaProxyUrl = new URL('https://dash.example/api/whatsapp/media-proxy?url=https%3A%2F%2Fexample.invalid%2Fphoto.png');
const mediaProxyRequest = new Request(mediaProxyUrl);
const mediaProxyRule = runtimeCaching.elements.find((rule) => {
  assert(ts.isObjectLiteralExpression(rule));
  const pattern = rule.properties.find((node): node is ts.PropertyAssignment => ts.isPropertyAssignment(node) && node.name.getText(configSource) === 'urlPattern');
  assert(pattern);
  const match = new Function(ts.transpile(`return (${pattern.initializer.getText(configSource)});`))() as RegExp | ((input: { request: Request; url: URL }) => boolean);
  return match instanceof RegExp
    ? match.test(mediaProxyUrl.href)
    : match({ request: mediaProxyRequest, url: mediaProxyUrl });
});
assert(mediaProxyRule && ts.isObjectLiteralExpression(mediaProxyRule));
const mediaProxyHandler = mediaProxyRule.properties.find((node): node is ts.PropertyAssignment => ts.isPropertyAssignment(node) && node.name.getText(configSource) === 'handler');
assert(mediaProxyHandler);
assert.equal(mediaProxyHandler.initializer.getText(configSource), "'NetworkOnly'");
console.log('✓ media-proxy image URLs hit NetworkOnly before asset caching rules');

const caddy = readFileSync('deploy/vps/Caddyfile', 'utf8');
// The private-file paths stay out of the access log (they carry signed tokens); since LOG-1 they
// share one matcher with the status, connect and OAuth paths.
assert.match(caddy, /@sensitive path [^\n]*\/api\/sanad\/files\/\*[^\n]*\r?\n\s*log_skip @sensitive/);
