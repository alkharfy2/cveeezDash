/**
 * هوية العميل على الخط الرسمي — أرقام مقابل معرّفات BSUID (أسماء المستخدمين).
 *
 * Run: npx tsx src/lib/__tests__/whatsapp-identity.test.ts
 *
 * البؤرة: 3 حاجات لو غلطت الرسالة بتضيع أو بتروح لحد تاني:
 *  1. قراءة الهوية من حمولة Meta لما `from`/`wa_id` غايبين (من الوثائق حرفيًا).
 *  2. تشكيل جسم الإرسال: BSUID في `recipient`، رقم في `to`، مش الاتنين.
 *  3. دوال الأرقام ما تشوّهش الـBSUID (`+EG.…` أو نزع النقطة).
 */

import assert from 'node:assert';
import { isBsuid, isValidRecipient, officialSendAddress, resolveInboundIdentity, withCloudApiRecipient } from '../whatsapp/identity';
import { normalizePhone, stripPlus } from '../whatsapp/db';

let passed = 0;
function ok(name: string, fn: () => void) { fn(); passed++; console.log(`  ✓ ${name}`); }

ok('isBsuid: real shapes yes, phones/junk no', () => {
  assert.equal(isBsuid('EG.1631911825207478'), true);
  assert.equal(isBsuid('US.13491208655302741918'), true);
  assert.equal(isBsuid('US.ENT.11815799212886844830'), true);   // parent BSUID
  assert.equal(isBsuid('201012345678'), false);
  assert.equal(isBsuid('+201012345678'), false);
  assert.equal(isBsuid('eg.123'), false);                        // lowercase country
  assert.equal(isBsuid('EG.'), false);
  assert.equal(isBsuid(''), false);
  assert.equal(isBsuid(undefined), false);
  assert.equal(isBsuid('EG.163/191'), false);                    // never a doc-id breaker
});

ok('isValidRecipient: phone or BSUID only', () => {
  assert.equal(isValidRecipient('201012345678'), true);
  assert.equal(isValidRecipient('EG.1631911825207478'), true);
  assert.equal(isValidRecipient(''), false);
  assert.equal(isValidRecipient('12345'), false);
  assert.equal(isValidRecipient('+201012345678'), false);        // routes always wanted digits only
});

ok('phone helpers pass a BSUID through untouched', () => {
  assert.equal(normalizePhone('EG.1631911825207478'), 'EG.1631911825207478');
  assert.equal(stripPlus('EG.1631911825207478'), 'EG.1631911825207478');
  assert.equal(normalizePhone('201012345678'), '+201012345678');
  assert.equal(stripPlus('+201012345678'), '201012345678');
});

ok('resolveInboundIdentity: username-only payload (Meta docs shape)', () => {
  const id = resolveInboundIdentity({
    contacts: [{ profile: { name: 'أحمد', username: 'ahmed.cv' }, user_id: 'EG.1631911825207478' }],
    messages: [{ from_user_id: 'EG.1631911825207478', id: 'wamid.X', type: 'text', text: { body: 'مرحبا' }, timestamp: '1' }],
  });
  assert.deepEqual(id, { phone: null, userId: 'EG.1631911825207478', username: 'ahmed.cv', profileName: 'أحمد', address: 'EG.1631911825207478' });
});

ok('resolveInboundIdentity: phone + BSUID → phone wins as address, BSUID kept', () => {
  const id = resolveInboundIdentity({
    contacts: [{ profile: { name: 'سارة' }, wa_id: '201012345678', user_id: 'EG.999' }],
    messages: [{ from: '201012345678', from_user_id: 'EG.999', id: 'w', type: 'text' }],
  });
  assert.equal(id.phone, '201012345678');
  assert.equal(id.userId, 'EG.999');
  assert.equal(id.address, '201012345678');
  assert.equal(id.username, null);
});

ok('resolveInboundIdentity: legacy payload (no user_id at all) unchanged', () => {
  const id = resolveInboundIdentity({ contacts: [{ profile: { name: 'x' }, wa_id: '+201000000000' }], messages: [{ from: '201000000000', id: 'w', type: 'text' }] });
  assert.equal(id.phone, '201000000000');
  assert.equal(id.userId, null);
  assert.equal(id.address, '201000000000');
});

ok('resolveInboundIdentity: nothing to address → empty address (caller skips, never 500s)', () => {
  const id = resolveInboundIdentity({ contacts: [{ profile: { name: 'x' } }], messages: [{ id: 'w', type: 'text' }] });
  assert.equal(id.address, '');
  assert.equal(id.phone, null);
  assert.equal(id.userId, null);
});

ok('officialSendAddress: phone first, then BSUID field, then a BSUID-keyed id, else empty', () => {
  assert.equal(officialSendAddress({ id: 'EG.1', clientPhone: '+201012345678', clientUserId: 'EG.1' }), '201012345678');
  assert.equal(officialSendAddress({ id: '201012345678', clientPhone: null, clientUserId: 'EG.2' }), 'EG.2');
  assert.equal(officialSendAddress({ id: 'EG.3', clientPhone: null }), 'EG.3');
  assert.equal(officialSendAddress({ id: 'gw_x__lid_123', clientPhone: null }), '');   // gateway thread: not ours
  assert.equal(officialSendAddress(null), '');
});

ok('withCloudApiRecipient: BSUID → recipient (to removed); phone → untouched', () => {
  const b = withCloudApiRecipient({ messaging_product: 'whatsapp', recipient_type: 'individual', to: 'EG.1631911825207478', type: 'text', text: { body: 'hi' } });
  assert.equal((b as Record<string, unknown>).recipient, 'EG.1631911825207478');
  assert.equal('to' in b, false);
  const p = withCloudApiRecipient({ messaging_product: 'whatsapp', to: '201012345678', type: 'text' });
  assert.equal(p.to, '201012345678');
  assert.equal('recipient' in p, false);
});

console.log(`\n${passed} passed`);
