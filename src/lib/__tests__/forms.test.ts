import assert from 'node:assert/strict';
import { Timestamp, type DocumentReference, type Transaction } from 'firebase-admin/firestore';
import { brandFormSchema, nextFormVersion, validateCustomAnswers } from '../orders/forms';
import { writeFormVersion } from '../orders/server/form-store';
const form = brandFormSchema.parse({ version: 1, questions: [
  { id: 'note', label: 'ملاحظة', type: 'text', required: true },
  { id: 'choice', label: 'اختيار', type: 'choice', required: false, options: ['أ', 'ب'] },
  { id: 'yes', label: 'تأكيد', type: 'yesno', required: false }
] });
validateCustomAnswers({ note: 'نص', yes: 'لا', choice: 'أ' }, form);
assert.throws(() => validateCustomAnswers({ note: '  ' }, form), /مطلوب/);
assert.throws(() => validateCustomAnswers({ note: 'نص', yes: 'maybe' }, form));
assert.throws(() => validateCustomAnswers({ note: 'نص', choice: 'ج' }, form));
assert.throws(() => validateCustomAnswers({ note: 'نص', unknown: 'x' }, form));
assert.equal(brandFormSchema.safeParse({ ...form, questions: [form.questions[0],form.questions[0]] }).success, false);
assert.equal(nextFormVersion(null), 1);
assert.equal(nextFormVersion(form), 2);
async function main() {
  const writes = new Map<string, any>();
  const ref = { path: 'brand_forms/brand', collection: (name: string) => ({ doc: (id: string) => ({ path: 'brand_forms/brand/' + name + '/' + id }) }) } as unknown as DocumentReference;
  const tx = { get: async () => ({ data: () => form }), set: (r: any, data: any) => writes.set(r.path, data) } as unknown as Transaction;
  const result = await writeFormVersion(tx, ref, { ...form, questions: [] }, 'admin', Timestamp.fromMillis(10));
  assert.equal(result.version, 2);
  assert.deepEqual(writes.get('brand_forms/brand/versions/1'), form);
  assert.equal(writes.get('brand_forms/brand').version, 2);
  assert.deepEqual(writes.get('brand_forms/brand').questions, []);
  const staleTx = { get: async () => ({ data: () => ({ ...form, version: 2 }) }), set: () => assert.fail('stale form must not write') } as unknown as Transaction;
  await assert.rejects(writeFormVersion(staleTx, ref, form, 'admin', Timestamp.fromMillis(10)), /الفورم تغير/);
  console.log('✓ custom answers, archived form versions and stale-write rejection through injected transaction');
}
main().catch(e => { console.error(e); process.exitCode = 1; });
