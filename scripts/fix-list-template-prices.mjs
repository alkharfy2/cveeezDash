// One-off maintenance: refresh the pricing/delivery list_templates docs in Firestore
// to match the official 2026 guide. The seed route skips templates whose NAME already
// exists, so already-seeded docs need this direct update.
//
// Usage:
//   node scripts/fix-list-template-prices.mjs <service-account.json>           # dry-run (check only)
//   node scripts/fix-list-template-prices.mjs <service-account.json> --apply   # write changes
//
// Example:
//   node scripts/fix-list-template-prices.mjs migration-data/new-service-account.json --apply

import { initializeApp, cert } from 'firebase-admin/app';
import { getFirestore, Timestamp } from 'firebase-admin/firestore';
import { readFile } from 'node:fs/promises';

const saPath = process.argv[2];
const apply = process.argv.includes('--apply');
if (!saPath) {
  console.error('Missing service-account path. Usage: node scripts/fix-list-template-prices.mjs <sa.json> [--apply]');
  process.exit(1);
}

const key = JSON.parse(await readFile(saPath, 'utf8'));
initializeApp({ credential: cert(key), projectId: key.project_id });
const db = getFirestore();
console.log(`Project: ${key.project_id}  |  mode: ${apply ? 'APPLY (writes)' : 'DRY-RUN (no writes)'}\n`);

// Corrected sections — must mirror src/app/api/list-templates/seed/route.ts
const UPDATES = {
  'قائمة الخدمات الرئيسية': [
    {
      title: 'السير الذاتية',
      rows: [
        { id: 'svc_ats', title: '⭐ سيرة ATS — 250ج', description: 'متوافقة مع أنظمة التوظيف، الأكثر مبيعاً' },
        { id: 'svc_standard', title: 'سيرة تصميم — 200ج', description: 'تصميم احترافي عادي + Cover Letter' },
        { id: 'svc_gulf', title: 'سيرة خليجية — 500ج', description: 'مزدوجة اللغة (عربي + إنجليزي في نفس الصفحة) — مخصصة للسوق السعودي' },
      ],
    },
    {
      title: 'خدمات إضافية',
      rows: [
        { id: 'svc_linkedin', title: 'تحسين LinkedIn — 500ج', description: 'بروفايل احترافي يجذب الـ Recruiters' },
        { id: 'svc_apply', title: 'تنسيق 10 مواقع توظيف — 700ج', description: 'بنجهّز ونظبط حساباتك على 10 مواقع توظيف' },
      ],
    },
  ],
  'باقات السعر الذكية': [
    {
      title: '⭐ الباقات الموصى بها',
      rows: [
        { id: 'pkg_integrated', title: 'VIP — 980ج', description: 'ATS ع+إن + Cover + Standard + LinkedIn + كارد أونلاين' },
        { id: 'pkg_shamla', title: '⭐ الشاملة — 750ج', description: 'ATS + Standard + LinkedIn (الأكثر طلباً)' },
        { id: 'pkg_basic', title: 'الأساسية — 250ج', description: 'CV احترافي بنمط ATS — للبداية السريعة' },
      ],
    },
    {
      title: 'خدمات إضافية',
      rows: [
        { id: 'pkg_edit', title: 'تعديل CV — 150ج', description: 'تحسين سيرة موجودة عندك' },
        { id: 'pkg_gulf', title: 'Gulf CV — 500ج', description: 'سيرة مزدوجة اللغة (عربي + إنجليزي في نفس الصفحة)' },
      ],
    },
  ],
  'مدة التسليم': [
    {
      title: 'خيارات التسليم',
      rows: [
        { id: 'speed_normal', title: 'عادي — 24 ساعة', description: 'بدون رسوم إضافية' },
        { id: 'speed_express', title: '⚡ مستعجل — 12 ساعة', description: '+350ج' },
        { id: 'speed_urgent', title: '🚀 فوري — 3 ساعات', description: '+400ج (نفس اليوم)' },
      ],
    },
  ],
};

const snap = await db.collection('list_templates').get();
console.log(`Found ${snap.size} list_templates docs:\n`);
const byName = new Map();
snap.forEach((d) => {
  const n = d.data().name || '(no name)';
  byName.set(n, d);
  console.log(`  - ${n}  [${d.id}]`);
});
console.log('');

let changed = 0;
for (const [name, sections] of Object.entries(UPDATES)) {
  const doc = byName.get(name);
  if (!doc) {
    console.log(`⚠️  "${name}" NOT FOUND — re-run the /api/list-templates/seed endpoint to create it.`);
    continue;
  }
  console.log(`→ "${name}" [${doc.id}]`);
  console.log(`   new sections: ${JSON.stringify(sections)}`);
  if (apply) {
    await doc.ref.update({ sections, updatedAt: Timestamp.now() });
    console.log('   ✅ updated');
    changed++;
  } else {
    console.log('   (dry-run — not written)');
  }
}

console.log(`\nDone. ${apply ? `${changed} doc(s) updated.` : 'Dry-run only — re-run with --apply to write.'}`);
process.exit(0);
