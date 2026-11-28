/** Public synthetic fixtures matching the two trial actor schemas; no live service is used. */
export const APIFY_NOW = Date.parse('2026-11-29T10:00:00Z');
export const WUZZUF_ITEM = {
  jobId: 'w-123', title: 'Accountant', titleArabic: 'محاسب',
  description: 'Prepare financial statements and reports.', descriptionArabic: 'إعداد التقارير المالية',
  company: '', location: 'Nasr City, Cairo, Egypt', locationCity: 'Cairo', locationCountry: 'Egypt',
  postedAt: '2026-11-29T09:00:00Z', validThrough: '2026-12-29T09:00:00Z',
  applyUrl: 'https://wuzzuf.net/jobs/p/w-123', canonicalUrl: 'https://wuzzuf.net/jobs/p/canonical-123',
  sourceUrl: 'https://wuzzuf.net/search/jobs', careerLevel: 'Experienced', employmentType: 'Full Time',
  workplaceArrangement: 'On-site', vacancies: 1, keywords: ['accounting'],
};
export const BAYT_ITEM = {
  jobId: 'b-456', title: 'Civil Engineer', company: 'Synthetic Nile Construction',
  location: 'Cairo, Egypt', city: 'Cairo', description: 'Civil engineering work and site supervision.',
  careerLevel: 'Mid Career', industry: 'Construction', url: 'https://www.bayt.com/en/egypt/jobs/b-456/',
  applyUrl: 'https://www.bayt.com/en/egypt/jobs/b-456/apply/', postedAt: '2026-11-29T09:00:00Z',
  directApply: true, isExternal: false, isRemote: false, contentHash: 'synthetic-hash',
};
