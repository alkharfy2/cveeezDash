import type { MasterRaw } from '../sanad/cv/wire';

export const correctionRaw: MasterRaw = {
  isCv: true, activities: [], name: 'Omar Testperson', headline: 'Civil Engineer',
  summary: ['Four years of civil engineering experience with Fictional Construction Company.'],
  contact: { email: null, phone: null, location: '6th of October, Giza, Egypt', links: [] },
  experiences: [{ title: 'Civil Engineer', company: 'Fictional Construction Company', location: null,
    dates: 'Four years', bullets: ['Twenty-Four years in this quoted example.', 'Three years in another role.'] }],
  education: [], certifications: [], courses: [], skills: ['AutoCAD'], languages: [], projects: [],
};
export const correctionSource = [correctionRaw.name, correctionRaw.headline, ...correctionRaw.summary,
  correctionRaw.contact.location, ...correctionRaw.experiences.flatMap(x => [x.title, x.company, x.dates, ...x.bullets]), ...correctionRaw.skills].join('\n');
