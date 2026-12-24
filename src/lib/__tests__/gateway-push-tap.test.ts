import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { pushTapUrl } from '../push-tap';

const chat = '/dashboard/whatsapp?conversation=gw_brand_1__201000000000&channel=gateway';
// The alert of Dec 24: Sanad sends a link and no conversationId.
assert.equal(pushTapUrl({ link: chat, event: 'whatsapp_escalation', audience: 'admin' }), chat);
assert.equal(pushTapUrl({ link: chat, conversationId: 'gw_brand_1__201000000000' }), chat, 'the link keeps the channel');
assert.equal(pushTapUrl({ link: '/dashboard/tasks/t1' }), '/dashboard/tasks/t1');
assert.equal(pushTapUrl({ link: '/dashboard' }), '/dashboard');
// Alerts that only name the chat still open it.
assert.equal(pushTapUrl({ conversationId: '201000000000' }), '/dashboard/whatsapp?conversation=201000000000');
assert.equal(pushTapUrl({ conversationId: 'a&b=c' }), '/dashboard/whatsapp?conversation=a%26b%3Dc');
// Never leave the dashboard.
for (const link of ['https://evil.example/dashboard', '//evil.example', 'javascript:alert(1)', '/dashboardx', '/login', '', 5, null]) {
  assert.equal(pushTapUrl({ link }), null, String(link));
  assert.equal(pushTapUrl({ link, conversationId: '1' }), '/dashboard/whatsapp?conversation=1');
}
for (const empty of [undefined, null, {}]) assert.equal(pushTapUrl(empty), null);

// Both ends of the tap: Sanad's alert sends a link, and the app opens what this function says.
const read = (path: string) => readFileSync(new URL(path, import.meta.url), 'utf8');
assert.match(read('../native/push.ts'), /pushNotificationActionPerformed[\s\S]{0,200}pushTapUrl\(action\.notification\.data\)/);
assert.match(read('../gateway/sanad-handoff.ts'), /\/dashboard\/whatsapp\?conversation=\$\{encodeURIComponent\(input\.gatewayId\)\}&channel=gateway/);
console.log('push-tap: ok');
