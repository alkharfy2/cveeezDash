import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { mergeAttendanceSettings } from '../attendance/settings-types';
import { optionalWhatsappCheckIn } from '../attendance/whatsapp-checkin-gate';

async function main() {
  const rules = readFileSync('firestore.rules', 'utf8');
  for (const channel of ['whatsapp', 'sales_whatsapp', 'gateway', 'messenger']) {
    for (const kind of ['conversations', 'messages']) {
      const collection = channel + '_' + kind;
      const block = rules.match(new RegExp('match /' + collection + '/\\{[^}]+\\} \\{([\\s\\S]*?)\\n    \\}'))?.[1];
      assert.ok(block, collection);
      assert.ok(block.includes('allow create, delete: if false;'), collection);
      assert.ok(block.includes(kind === 'messages' ? 'allow update: if false;' : 'affectedKeys().hasOnly([])'), collection);
      assert.ok(block.includes('allow read: if ' + (channel === 'gateway' ? 'isGatewayReader()' : 'isPiiReader()') + ';'));
      assert.ok(!/allow write:/.test(block));
    }
  }
  const send = readFileSync('src/app/api/whatsapp/send/route.ts', 'utf8');
  assert.ok(send.indexOf('requireOperator(request)') < send.indexOf('sendTextMessage(to,'));
  assert.ok(send.includes('sentBy: op.uid'));
  assert.ok(send.includes('content?.text !== DELIVERY_POLICY_MESSAGE'));
  const messages = readFileSync('src/lib/whatsapp/messages.ts', 'utf8');
  assert.ok(messages.indexOf('await msgRef.set') < messages.indexOf('if (data.deliveryPolicy === true) updateData.policySentAt = now;'));
  const dialog = readFileSync('src/components/whatsapp/register-sale-dialog.tsx', 'utf8');
  assert.ok(!dialog.includes('updateDoc('));
  assert.ok(dialog.includes('if (!policyRes.ok) throw new Error'));
  const settingsRoute = readFileSync('src/app/api/attendance/settings/route.ts', 'utf8');
  assert.ok(settingsRoute.includes("!can(op.access ?? op, 'settings.whatsapp') && body.whatsappCheckInEnabled !== current.whatsappCheckInEnabled"));
  assert.ok(settingsRoute.includes("typeof body.whatsappCheckInEnabled !== 'boolean'"));

  let calls = 0;
  const intercept = async () => { calls++; return { handled: true }; };
  for (const raw of [null, {}, { whatsappCheckInEnabled: false }]) {
    const result = await optionalWhatsappCheckIn(async () => mergeAttendanceSettings(raw), intercept);
    assert.equal(result, null);
  }
  assert.equal(calls, 0, 'disabled attendance must fall through without interception');
  assert.deepEqual(await optionalWhatsappCheckIn(async () => mergeAttendanceSettings({ whatsappCheckInEnabled: true }), intercept), { handled: true });
  assert.equal(calls, 1);
  assert.deepEqual(await optionalWhatsappCheckIn(async () => mergeAttendanceSettings({ whatsappCheckInEnabled: true }), async () => ({ handled: false })), { handled: false });
  await assert.rejects(() => optionalWhatsappCheckIn(async () => mergeAttendanceSettings({ whatsappCheckInEnabled: true }), async () => { throw new Error('failure'); }), /failure/);
  console.log('PASS: inventory-derived rules intent, trusted send path, and attendance DI gate');
}
main().catch(error => { console.error(error); process.exitCode = 1; });
