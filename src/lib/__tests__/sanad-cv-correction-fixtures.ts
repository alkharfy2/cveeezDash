import type { MasterRaw } from '../sanad/cv/wire';

export const dutyNote = 'بص يا باشمهندس، أنا كنت ماسك التنفيذ في الموقع. بتابع مقاولين الباطن، وبعمل حصر الكميات، وبراجع الرسومات مع المكتب الفني، وبطلّع تقرير يومي للإدارة.';
export const factDump = 'بص دي التفاصيل اللي عندي ضيفها في السي في انا مهندس مدنى موقع وخدت كورس بريمافيرا 2022 وكورس سلامه مهنيه OSHA سنة 2023 واشتغلت في كمبوند النخيل ف اكتوبر 12 عماره والعربي والانجليزي عندي كويس جدا والتعليم بكالوريوس هندسه مدنيه جامعة القاهره 2020 والمهارات ظبط شكلها ومتخترعش خبرات ولا كورسات ولا رقم تليفون ولا صوره من عندك';
export const vagueEdit = 'عايز الخبرات تبقي 5 خبرات والتعليم عايز تفاصيل اكتر من كده ومفيش رقم تليفون مكتوب في السي في ليه والمهارات شكلها مش حلو ظبطها وخلي في 4 كورسات وحط صوره';
export const siteJobs = [
  { title: 'Junior Site Engineer', company: 'Delta Structures Co.', location: null, dates: 'Jul 2020–Jul 2021', bullets: [] },
  { title: 'Site Engineer', company: 'Nile Build Contracting', location: null, dates: 'Aug 2021–Present', bullets: [] },
];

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
