import assert from 'node:assert/strict';
import type { Firestore } from 'firebase-admin/firestore';
import { masterFromRaw } from '../sanad/cv/extract-master';
import { approvedMasterTranslations, ensureMasterTranslation, requestMasterTranslation } from '../sanad/cv/translate';
import type { MasterDoc } from '../sanad/cv/store';
import { fakeProvider, THROW } from '../sanad/llm/fake';
import type { SanadStructuredRequest } from '../sanad/llm/types';

export async function translationFidelityCases(db: Firestore) {
  const cases = [
    { source: 'كنت قائد فريق من 5 وخفضت وقت التنفيذ من 20 إلى 10 أيام', text: 'Led a team of 20 and reduced turnaround from 5 to 10 days', numericFactsChanged: true },
    { source: 'عملت بالموقع وأعددت التقارير اليومية', text: 'Worked on site', claimsOmitted: true },
    { source: 'عملت بالموقع', text: 'Worked on site and prepared daily reports', claimsAdded: true },
    { source: 'عملت من 2020 إلى 2024', text: 'Worked from 2024 to 2020', numericFactsChanged: true },
    { source: 'كنت قائد فريق من 5 وخفضت وقت التنفيذ من 20 إلى 10 أيام', text: 'Reduced turnaround from 20 to 10 days while leading a team of 5' },
    { source: 'عملت بالموقع وأعددت التقارير اليومية', text: 'Prepared daily reports and worked on site' },
    { source: 'Worked on site and prepared daily reports', text: 'عملت بالموقع', lang: 'ar' as const, claimsOmitted: true },
  ];
  for (const [index, example] of cases.entries()) {
    const lang = example.lang ?? 'en';
    const raw = { isCv: true, name: 'Synthetic Person', headline: null, summary: [example.source],
      contact: { email: 'synthetic@example.test', phone: null, location: null, links: [] },
      experiences: [], education: [], certifications: [], courses: [], activities: [], skills: [], languages: [], projects: [] };
    const extracted = masterFromRaw(raw, { kinds: ['text'], textLayer: true, promptVersion: 'fixture' }, JSON.stringify(raw), true);
    assert(extracted.ok);
    const master = extracted.master, convId = `synthetic_fidelity_${index}`, ref = db.doc(`sanad_cv_masters/${convId}`);
    await ref.set({ current: master, subjectId: 'synthetic_subject', translations: {} });
    let reviews = 0;
    const provider = fakeProvider((req: SanadStructuredRequest<unknown>) => {
      const data = JSON.parse(req.user) as { clauses: { clauseId: string; source?: string; translation?: string }[] };
      if (req.label === 'sanad.cv-translation-fidelity') {
        reviews++; assert.equal(req.dataClass, 'customer'); assert(req.system.includes('BOTH directions'));
        assert(req.system.includes('team 5')); assert(req.system.includes('start/end'));
        assert(data.clauses.every(c => c.source === example.source && c.translation === example.text));
        return { clauses: data.clauses.map(c => ({ clauseId: c.clauseId,
          claimsAdded: 'claimsAdded' in example, claimsOmitted: 'claimsOmitted' in example, numericFactsChanged: 'numericFactsChanged' in example })) };
      }
      return { clauses: data.clauses.map(c => ({ clauseId: c.clauseId, text: example.text })) };
    });
    const args = { convId, lang } as const;
    const requested = await requestMasterTranslation({ db, providers: [provider] }, args); assert(requested.ok);
    // Simulate a pre-deploy automatic approval with today's empty deterministic checks.
    const legacy = { ...requested.translation, status: 'approved', reviewedBy: 'sanad:auto', reviewedAtMs: 1 };
    await ref.update({ [`translations.${lang}`]: legacy });
    assert.deepEqual(approvedMasterTranslations((await ref.get()).data() as MasterDoc, lang), {}, 'legacy automatic approval needs semantic proof');
    const result = await ensureMasterTranslation({ db, providers: [provider], clock: () => 100 }, args);
    const expected = !('claimsAdded' in example || 'claimsOmitted' in example || 'numericFactsChanged' in example);
    assert.equal(result.approved, expected, example.text); assert.equal(reviews, 1);
    const doc = (await ref.get()).data() as MasterDoc;
    assert.equal(Object.keys(approvedMasterTranslations(doc, lang)).length > 0, expected);
    if (expected) {
      const id = master.sections.summary[0];
      doc.translations![lang]!.clauses[id].text = 'Worked on site';
      assert.deepEqual(approvedMasterTranslations(doc, lang), {}, 'changed text cannot reuse a semantic verdict');
    }
  }
  // Missing/malformed/outage verdicts fail closed without spending a repair attempt.
  const convId = 'synthetic_fidelity_5', ref = db.doc(`sanad_cv_masters/${convId}`), original = (await ref.get()).data() as MasterDoc;
  for (const output of [{ clauses: [] }, { clauses: [{ clauseId: 'unknown', claimsAdded: false, claimsOmitted: false, numericFactsChanged: false }] }, THROW]) {
    const doc = structuredClone(original), t = doc.translations!.en!;
    for (const clause of Object.values(t.clauses)) delete clause.fidelity;
    await ref.set(doc);
    const result = await ensureMasterTranslation({ db, providers: [fakeProvider(output)] }, { convId, lang: 'en' });
    assert.equal(result.approved, false); assert.equal(result.outcome, 'translation_fidelity_unavailable');
    assert.equal((await ref.get()).data()?.translations.en.repairAttempts?.length ?? 0, 0);
  }
}
