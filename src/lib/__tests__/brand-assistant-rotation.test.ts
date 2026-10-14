// Brand lock + «مساعد» distribution (Oct-2026 owner decisions).
//   npx tsx src/lib/__tests__/brand-assistant-rotation.test.ts
import assert from 'node:assert/strict';
import { planPick, stateAfterPick, type DistributionState, type ModeratorSlot } from '../whatsapp/distribution-pick';
import { assistantRatio, canAccessBrand, canAccessConversationBrand, ownsConversation } from '../whatsapp/brand-access';
import { resolveChatFeatures, resolveRegistryBrand } from '../brands/registry';
import { brandRole, brandScopeChanges, readBrandScope, setBrandRole, type BrandScope } from '../brands/brand-roles';

const now = Date.UTC(2026, 9, 14, 9);
const primary = (uid: string): ModeratorSlot => ({ uid, name: uid, role: 'moderator', allowedBrands: ['cveeez'] });
const assistant = (uid: string, n: number, brand = 'cveeez'): ModeratorSlot => ({ uid, name: uid, role: 'moderator', allowedBrands: [brand], assistantBrands: { [brand]: n } });

/** Run `picks` new conversations; `rosterAt(i)` = who is available at pick i. */
function run(picks: number, rosterAt: (i: number) => ModeratorSlot[], start: Partial<DistributionState> = {}, brand = 'cveeez') {
  let state: Partial<DistributionState> = start;
  const order: string[] = [];
  for (let i = 0; i < picks; i++) {
    const plan = planPick(rosterAt(i), state, brand);
    if (!plan.chosen) { order.push('-'); continue; }
    order.push(plan.chosen.uid);
    state = stateAfterPick(state, plan.chosen.uid, plan.rotation, now + i);
  }
  return { order, state };
}

// 1. The owner's example: أبرار + آيات primaries, آية assistant «1 كل 4», 10 new customers.
{
  const team = [primary('abrar'), primary('ayat'), assistant('aya', 4)];
  const { order } = run(10, () => team);
  assert.deepEqual(order, ['abrar', 'ayat', 'abrar', 'ayat', 'abrar', 'ayat', 'abrar', 'ayat', 'aya', 'abrar']);
  // and it keeps the cycle: every 9 → 4 / 4 / 1
  const long = run(90, () => team).order;
  assert.deepEqual([long.filter(u => u === 'abrar').length, long.filter(u => u === 'ayat').length, long.filter(u => u === 'aya').length], [40, 40, 10]);
}

// 2. Two assistants (آية + مروة) on the same ratio: one each, then the primaries start again.
{
  const team = [primary('abrar'), primary('ayat'), assistant('aya', 4), assistant('marwa', 4)];
  assert.deepEqual(run(12, () => team).order,
    ['abrar', 'ayat', 'abrar', 'ayat', 'abrar', 'ayat', 'abrar', 'ayat', 'aya', 'marwa', 'abrar', 'ayat']);
}

// 3. A ratio per assistant: 1/4 and 1/6 over 24 rounds of two primaries.
{
  const team = [primary('abrar'), primary('ayat'), assistant('aya', 4), assistant('marwa', 6)];
  const order = run(48 + 10, () => team).order;
  assert.equal(order.filter(u => u === 'aya').length, 6);
  assert.equal(order.filter(u => u === 'marwa').length, 4);
  assert.equal(order.filter(u => u === 'abrar').length, 24);
}

// 4. Only the assistant is available → she takes everything (10-أ); two assistants alternate.
{
  assert.deepEqual(run(3, () => [assistant('aya', 4)]).order, ['aya', 'aya', 'aya']);
  assert.deepEqual(run(4, () => [assistant('aya', 4), assistant('marwa', 4)]).order, ['aya', 'marwa', 'aya', 'marwa']);
  // when a primary comes back the assistant does not get an extra turn right away
  const back = run(6, i => (i < 3 ? [assistant('aya', 2)] : [primary('abrar'), assistant('aya', 2)])).order;
  assert.deepEqual(back, ['aya', 'aya', 'aya', 'abrar', 'abrar', 'aya']);
}

// 5. No compensation (11-أ): a primary away for a while gets their normal turn back, not a burst.
{
  const all = [primary('a'), primary('b'), primary('c')];
  const order = run(30, i => (i < 20 ? all.filter(u => u.uid !== 'c') : all)).order;
  // pick #19 went to b → c (back now) is next in the round, then the plain rotation — one each.
  assert.deepEqual(order.slice(20, 26), ['c', 'a', 'b', 'c', 'a', 'b']);
}

// 6. …and an assistant returning after missing whole rounds starts counting from her return.
{
  const p = [primary('abrar'), primary('ayat')];
  const order = run(30, i => (i >= 6 && i < 20 ? p : [...p, assistant('aya', 2)])).order;
  // present at the start: due after 2 rounds (pick #5); away from pick 6 to 19 (7 rounds); back
  // mid-round at 20 → her count restarts: 1 after the 2nd round end from her return, then every 2.
  assert.equal(order[4], 'aya');
  assert.deepEqual(order.slice(20), ['ayat', 'abrar', 'ayat', 'aya', 'abrar', 'ayat', 'abrar', 'ayat', 'aya', 'abrar']);
}

// 7. A primary joining mid-round slots into the uid order; nobody gets two in a row.
{
  const order = run(7, i => (i < 1 ? [primary('a'), primary('c')] : [primary('a'), primary('b'), primary('c')])).order;
  assert.deepEqual(order, ['a', 'b', 'c', 'a', 'b', 'c', 'a']);
}

// 8. The assistant ratio is per brand: assistant in cveeez = primary in promptmaster.
{
  const aya: ModeratorSlot = { uid: 'aya', name: 'aya', role: 'moderator', allowedBrands: ['cveeez', 'promptmaster'], assistantBrands: { cveeez: 4 } };
  assert.equal(assistantRatio(aya, 'cveeez'), 4);
  assert.equal(assistantRatio(aya, 'promptmaster'), null);
  assert.deepEqual(run(4, () => [primary('abrar'), aya], {}, 'promptmaster').order, ['abrar', 'aya', 'abrar', 'aya']);
  assert.equal(assistantRatio({ assistantBrands: { cveeez: 999 } }, 'cveeez'), 30, 'clamped');
}

// 9. Daily stats still count; the turn survives midnight.
{
  const team = [primary('abrar'), primary('ayat')];
  const { state } = run(3, () => team);
  assert.deepEqual(state.counts, { abrar: 2, ayat: 1 });
  const nextDay = planPick(team, { ...state, ymd: '2000-01-01' }, 'cveeez');
  assert.equal(nextDay.chosen!.uid, 'ayat');
}

// 10. Brand lock with the owner exception (1-ج / 2-ب / 3).
{
  const aya = { uid: 'aya', role: 'moderator', allowedBrands: ['promptmaster'] };
  const hers = { assignedModerator: 'aya' };
  const lockedHers = { assignedModerator: 'other', ownerLocked: true, ownerModerator: 'aya' };
  const colleague = { assignedModerator: 'abrar' };
  assert.equal(canAccessBrand(aya, 'cveeez'), false, 'never distributed cveeez again');
  assert.equal(canAccessConversationBrand(aya, 'cveeez', hers), true, 'keeps her own customer');
  assert.equal(canAccessConversationBrand(aya, 'cveeez', lockedHers), true, 'keeps her locked buyer');
  assert.equal(canAccessConversationBrand(aya, 'cveeez', colleague), false);
  assert.equal(canAccessConversationBrand(aya, 'cveeez', { assignedModerator: null }), false, 'unowned of another brand stays hidden');
  assert.equal(ownsConversation('aya', { ownerLocked: false, ownerModerator: 'aya' }), false, 'an unlocked old owner field is not ownership');
  assert.equal(canAccessConversationBrand({ uid: 'm', role: 'admin', allowedBrands: ['promptmaster'] }, 'cveeez', colleague), true);
  assert.equal(canAccessConversationBrand({ uid: 'x', role: 'moderator', allowedBrands: [] }, 'cveeez', colleague), true, 'empty = all (4-ب)');
  // chat tools follow the same rule
  const makkah = resolveRegistryBrand('makkah-store');
  assert.equal(resolveChatFeatures(makkah, 'gateway', aya).registerSale, false);
  assert.equal(resolveChatFeatures(makkah, 'gateway', aya, true).registerSale, true);
}

// 11. Brand-role editing shared by the user page and the brand team dialog.
{
  const all = ['cveeez', 'promptmaster', 'makkah-store'];
  const everyBrand = readBrandScope({});
  assert.equal(brandRole(everyBrand, 'cveeez'), 'primary', 'empty list = all brands, shown as primary');
  const closed = setBrandRole(everyBrand, 'makkah-store', 'off', all) as BrandScope;
  assert.deepEqual(closed, { allowedBrands: ['cveeez', 'promptmaster'], assistantBrands: {} }, 'closing one keeps the rest open');
  const helper = setBrandRole(closed, 'cveeez', 'assistant', all) as BrandScope;
  assert.deepEqual(helper.assistantBrands, { cveeez: 4 });
  assert.equal(brandRole(helper, 'cveeez'), 'assistant');
  assert.deepEqual((setBrandRole(helper, 'cveeez', 'assistant', all, 6) as BrandScope).assistantBrands, { cveeez: 6 });
  assert.deepEqual((setBrandRole(helper, 'cveeez', 'primary', all) as BrandScope).assistantBrands, {});
  const reopened = setBrandRole(helper, 'makkah-store', 'assistant', all) as BrandScope;
  assert.deepEqual(reopened.allowedBrands, ['cveeez', 'promptmaster', 'makkah-store']);
  const one = readBrandScope({ allowedBrands: ['promptmaster'] });
  assert.ok('error' in setBrandRole(one, 'promptmaster', 'off', all), 'never empties the list by closing (empty = ALL)');
  assert.deepEqual(brandScopeChanges(one, one), {});
  assert.deepEqual(brandScopeChanges(one, setBrandRole(one, 'cveeez', 'assistant', all) as BrandScope), { allowedBrands: ['promptmaster', 'cveeez'], assistantBrands: { cveeez: 4 } });
  assert.deepEqual(readBrandScope({ allowedBrands: ['promptmaster'], assistantBrands: { cveeez: 4 } }).assistantBrands, {}, 'assistant only where the brand is open');
}

console.log('✓ owner example 4/4/1, two assistants, per-assistant ratio, assistant-only, no catch-up, per-brand ratio, brand lock owner exception');
