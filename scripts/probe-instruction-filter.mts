/** Does the shipped filter catch the real leaks without eating real bullets? */
const src = await import('node:fs').then((fs) => fs.readFileSync('src/lib/cv-harvest/to-profile.ts', 'utf8'));
// Evaluate the SHIPPED regexes, not retyped copies of them.
const asks = new RegExp(src.match(/const ASKS_US =\s*\n?\s*\/(.+)\/;/)![1]);
const doc  = new RegExp(src.match(/const MENTIONS_THE_DOCUMENT =\s*\n?\s*\/(.+)\/i;/)![1], 'i');
const drop = (s: string) => asks.test(s.trim()) || (s.trim().length <= 30 && doc.test(s.trim()));

const LEAKS = [
  'ده السي في',
  'في السيرة الذاتية',
  'عازي اعدل فيه اني حالياً construction manager في شركه astar international',
  'و عايز السي في يركز علي شغل الاستيل و الليفتينج و اني معاي شهاده ال LEEA',
  'و زودلي الكود السعودي في الاكواد اللي مكتوبه',
  'مع مراجعه ال Cv',
];
const REAL = [
  'Reviewed candidate CVs and shortlisted applicants for technical roles',
  'مراجعة السير الذاتية للمرشحين وفرز المتقدمين لوظائف الهندسة',
  'الإشراف على تنفيذ أعمال الاستيل وإدارة الموقع',
  'Managed a team of 12 site engineers across three Aramco projects',
  'Prepared bid documents, rules and specifications',
  'تجهيز مستندات المناقصات ومراجعتها قبل التقديم',
];
let ok = true;
console.log('--- must be DROPPED ---');
for (const s of LEAKS) { const d = drop(s); if (!d) ok = false; console.log(`${d ? 'drop ✅' : 'KEPT ❌'}  ${s.slice(0, 58)}`); }
console.log('--- must be KEPT ---');
for (const s of REAL) { const d = drop(s); if (d) ok = false; console.log(`${d ? 'DROPPED ❌' : 'kept ✅'}  ${s.slice(0, 58)}`); }
console.log(ok ? '\nALL CORRECT' : '\nFAILURES ABOVE');
