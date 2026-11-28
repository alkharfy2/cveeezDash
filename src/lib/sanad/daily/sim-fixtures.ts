import type { Firestore } from 'firebase-admin/firestore';
import type { VacancyMember } from '../jobs/store';
import { SANAD_ROLES, type SanadRoleId } from '../jobs/roles';

const OFFERS: readonly [SanadRoleId, string, string, 'cairo' | 'giza', 'email' | 'site'][] = [
  ['eng_civil', 'Civil Engineer', 'Fictional Build Co.', 'cairo', 'email'],
  ['eng_mechanical', 'Mechanical Engineer', 'Fictional Machines Co.', 'giza', 'site'],
  ['eng_electrical', 'Electrical Engineer', 'Fictional Circuits Co.', 'cairo', 'email'],
  ['eng_architect', 'Architect', 'Fictional Designs Co.', 'giza', 'site'],
  ['acc_general', 'Accountant', 'Fictional Books Co.', 'cairo', 'email'],
  ['acc_cost', 'Cost Accountant', 'Fictional Costs Co.', 'giza', 'site'],
];

/** Fixed identities, no aliases into real employers, and no customer or external-source data. */
export function dailySimFixtures(nowMs: number) {
  return OFFERS.map(([roleId, title, employerName, governorate, channel]) => {
    const id = `simfx_${roleId}`, postingId = `${id}_post`, employerId = `${id}_employer`;
    const city = governorate === 'cairo' ? 'Cairo' : 'Giza', track = SANAD_ROLES[roleId].track;
    const common = { synthetic: true, dataClass: 'public', createdAt: new Date(nowMs), updatedAt: new Date(nowMs) };
    const requirements = { version: 'req-v1' as const, source: 'code' as const, gender: null, militaryRequired: false,
      nationalities: null, minYears: null, maxYears: null, certificates: [], preferredCertificates: [], residency: null, other: [], conflicts: [] };
    const member: VacancyMember = { disposition: channel === 'email' ? 'email_auto' : 'kit', channel,
      earliestMs: nowMs - 60_000, lastSeenMs: nowMs, ambiguous: false, requirements, seniority: 'unspecified',
      skills: [], employerNameKey: employerName.toLowerCase() };
    const members = { [postingId]: member }, applyEmail = channel === 'email' ? `jobs.${roleId}@example.com` : null;
    const applyUrl = channel === 'site' ? `https://example.com/sanad-simulator/${roleId}` : null;
    const description = `Entirely fictional simulator vacancy. ${employerName} is looking for a ${title} in ${city}, Egypt. `
      + 'No experience required. This job is for staff testing only. '
      + (applyEmail ? `To apply, send your CV to ${applyEmail}.` : `To apply, visit ${applyUrl}.`);
    return { id, postingId, employerId,
      employer: { ...common, names: [employerName.toLowerCase()], domains: [], applyDomains: [], provisional: false },
      vacancy: { ...common, employerId, roleId, track, title, governorate, metro: 'greater_cairo', titleSeniority: 'any',
        nonEgypt: false, placeConflict: false, publishers: ['simulator'], members,
        // Each fixture has one known eligible member; keep generation independent of the Firestore store module.
        memberCount: 1, earliestMs: member.earliestMs, lastSeenMs: nowMs, dispositions: [member.disposition],
        eligible: true, eligibleEmail: channel === 'email', eligibleKit: channel === 'site', ambiguousIdentity: false,
        requirements, seniority: 'unspecified', skills: [], employerNameKeys: [member.employerNameKey!], confidential: false,
        base: id, round: 1 },
      posting: { ...common, source: 'telegram', sourceJobId: postingId, title, description, roleId, track, seniority: 'unspecified',
        titleSeniority: 'any', governorate, metro: 'greater_cairo', city, nonEgypt: false, placeConflict: false,
        employerName, employerNameKey: member.employerNameKey, employerId, confidential: false, publisher: 'simulator',
        identityEvidence: { nameKey: member.employerNameKey, websiteDomains: [], applyDomain: applyEmail ? 'example.com' : null },
        applyUrl, applyEmail, applyContext: 'positive', deobfuscated: [], sameDomainJobPage: false, flags: [],
        disposition: member.disposition, channel, reasons: [], ageLabel: 'today', observedAtMs: nowMs,
        earliestMs: member.earliestMs, latestMs: member.earliestMs, judgedEarliestMs: member.earliestMs, lastSeenMs: nowMs,
        vacancyId: id, vacancyBase: id, ambiguousIdentity: false, requirements, skills: [], updatedAtMs: nowMs },
    };
  });
}

export async function loadDailySimFixtures(db: Firestore, nowMs: number): Promise<number> {
  const fixtures = dailySimFixtures(nowMs), batch = db.batch();
  for (const f of fixtures) {
    batch.set(db.doc(`sanad_employers/${f.employerId}`), f.employer);
    batch.set(db.doc(`sanad_vacancies/${f.id}`), f.vacancy);
    batch.set(db.doc(`sanad_postings/${f.postingId}`), f.posting);
  }
  await batch.commit();
  return fixtures.length;
}
