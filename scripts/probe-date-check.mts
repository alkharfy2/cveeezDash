/** Does the date guard flag a date the client DID state, written differently? */
const { verifyNoFabrication } = await import('../src/lib/cv-v2/ai/verify-no-fabrication.ts');

const run = (label: string, sourceText: string, startDate: string) => {
  const v = verifyNoFabrication({
    sourceText,
    knownEntities: ['Astar International'],
    knownRoleIds: ['r0'],
    rolesWithCompany: new Set(['r0']),
    knownRoles: [{ id: 'r0', jobTitle: 'Construction Manager', startDate, endDate: 'Present' }],
    knownBulletCounts: { r0: 2 },
    output: {
      summary: { en: 'Construction manager on Aramco projects.', ar: 'مدير إنشاءات.' },
      roles: [{
        id: 'r0',
        jobTitle: { en: 'Construction Manager', ar: 'مدير إنشاءات' },
        company: { en: 'Astar International', ar: 'أستار إنترناشيونال' },
        bullets: [{ en: 'Led steel erection works', ar: 'قاد أعمال تركيب الاستيل' },
                  { en: 'Managed site teams', ar: 'أدار فرق الموقع' }],
      }],
      skills: [],
    } as never,
  });
  const dates = v.violations.filter((x) => x.kind === 'date');
  console.log(`${label.padEnd(46)} date violations: ${dates.length}${dates.length ? '  ❌ ' + dates[0].token : '  ✅'}`);
};

run('client wrote «١٠/٢٠٢٥», structurer "October 2025"', 'الخبرة: شهر ١٠ / ٢٠٢٥ حتي الان في شركه astar', 'October 2025');
run('client wrote «10/2025», structurer "Oct 2025"',     'الخبرة: 10/2025 حتى الآن في شركة astar',      'Oct 2025');
run('client wrote "October 2025" verbatim',              'Experience: October 2025 to present, astar',   'October 2025');
run('client wrote «أكتوبر ٢٠٢٥», structurer "October 2025"', 'الخبرة: أكتوبر ٢٠٢٥ حتى الآن',            'October 2025');

console.log('\n--- must STILL be caught (fabricated dates) ---');
run('year never mentioned',        'الخبرة: شهر ١٠ / ٢٠٢٥ حتي الان في شركه astar', 'March 2019');
run('right year, wrong month',     'الخبرة: شهر ١٠ / ٢٠٢٥ حتي الان في شركه astar', 'March 2025');
run('invented entirely',           'الخبرة: مهندس مدني في شركه astar',              'January 2020');
