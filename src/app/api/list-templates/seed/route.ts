import { NextRequest, NextResponse } from 'next/server';
import { initializeApp, getApps, cert } from 'firebase-admin/app';
import { getAuth } from 'firebase-admin/auth';
import { getFirestore } from 'firebase-admin/firestore';
import { upsertTemplate, type ListTemplate } from '@/lib/list-templates';

function getAdmin() {
  if (getApps().length > 0) return getApps()[0];
  const json = process.env.FIREBASE_SERVICE_ACCOUNT;
  if (json) return initializeApp({ credential: cert(JSON.parse(json)) });
  let privateKey = process.env.FIREBASE_PRIVATE_KEY || '';
  if (privateKey.includes('\\n')) privateKey = privateKey.replace(/\\n/g, '\n');
  privateKey = privateKey.replace(/^["']|["']$/g, '');
  return initializeApp({
    credential: cert({
      projectId: process.env.FIREBASE_PROJECT_ID!,
      clientEmail: process.env.FIREBASE_CLIENT_EMAIL!,
      privateKey,
    }),
  });
}

// Pro tier-based templates following sales conversion best practices:
// - 5 rows max per list (sweet spot, avoids choice paralysis)
// - Price in row title (no follow-up round-trip needed)
// - Anchoring: pricier tier first to make mid-tier feel reasonable
// - Footer: trust signals (delivery time, satisfied clients)
// - Arabic row titles ≤18 chars (safe for mobile rendering)
const SEED_TEMPLATES: Array<Omit<ListTemplate, 'id' | 'createdBy' | 'createdByName' | 'createdAt' | 'updatedAt'>> = [
  {
    name: 'قائمة الخدمات الرئيسية',
    trigger: 'services_inquiry',
    header: '🎯 خدمات CVeeez',
    body: 'اختر اللي محتاجه واحنا هنتواصل معاك على طول لتفاصيل أكتر:',
    footer: '✨ +1500 سيرة سلمناها بنجاح',
    buttonText: 'عرض الخدمات',
    enabled: true,
    sections: [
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
          { id: 'svc_apply', title: 'تنسيق وتجهيز 10 مواقع توظيف — 700ج', description: 'بنجهّز ونظبط حساباتك على 10 مواقع توظيف' },
        ],
      },
    ],
  },
  {
    name: 'باقات السعر الذكية',
    trigger: 'pricing_inquiry',
    header: '💰 اختار الباقة المناسبة',
    body: 'كل باقة فيها كل اللي محتاجه — اختار اللي يناسب هدفك:',
    footer: '🛡️ تعديل مجاني بعد التسليم',
    buttonText: 'الباقات',
    enabled: true,
    sections: [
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
  },
  {
    name: 'مدة التسليم',
    trigger: 'delivery_inquiry',
    header: '⏱️ سرعة التسليم',
    body: 'احنا بنقدر نسلّمك CV احترافي بسرعة. اختار السرعة المناسبة ليك:',
    footer: '⚡ كل الخيارات بنفس جودة التصميم',
    buttonText: 'اختار السرعة',
    enabled: true,
    sections: [
      {
        title: 'خيارات التسليم',
        rows: [
          { id: 'speed_normal', title: 'عادي — 24 ساعة', description: 'بدون رسوم إضافية' },
          { id: 'speed_express', title: '⚡ مستعجل — 12 ساعة', description: '+350ج' },
          { id: 'speed_urgent', title: '🚀 فوري — 3 ساعات', description: '+400ج (نفس اليوم)' },
        ],
      },
    ],
  },
  {
    name: 'قائمة المجالات (Discovery)',
    trigger: 'manual_only',
    header: '🎓 إيه مجالك؟',
    body: 'عشان نعمل CV مفصّل على مجالك بالظبط، قولنا أنت في أي مجال:',
    footer: 'كل CV بنفصّله حسب المجال',
    buttonText: 'اختار مجالك',
    enabled: true,
    sections: [
      {
        title: 'المجالات الأكثر طلباً',
        rows: [
          { id: 'field_tech', title: '💻 تكنولوجيا و IT', description: 'مبرمج، DevOps، Data، Cyber' },
          { id: 'field_marketing', title: '📈 تسويق ومبيعات', description: 'Digital، Content، Sales' },
          { id: 'field_finance', title: '💼 محاسبة ومالية', description: 'Accountant، Auditor، Banking' },
          { id: 'field_engineering', title: '⚙️ هندسة', description: 'مدني، ميكانيكا، كهرباء' },
          { id: 'field_other', title: '🌟 مجال آخر', description: 'قولي مجالك ونعمل CV مفصّل' },
        ],
      },
    ],
  },
  {
    name: 'تأكيد البدء (Closing)',
    trigger: 'manual_only',
    header: '🎉 جاهز نبدأ؟',
    body: 'دقايق بسيطة وهتكون عندك CV احترافي يفتحلك أبواب الوظائف. اختار طريقة الدفع:',
    footer: '💳 دفع آمن — استرجاع كامل لو مش راضي',
    buttonText: 'ابدأ الآن',
    enabled: true,
    sections: [
      {
        title: 'طرق الدفع',
        rows: [
          { id: 'pay_instapay', title: '⚡ InstaPay', description: 'تحويل فوري من تطبيق البنك' },
          { id: 'pay_vodafone', title: '📱 فودافون كاش', description: 'محفظة فودافون كاش' },
          { id: 'pay_orange', title: '📱 أورانج كاش', description: 'محفظة أورانج كاش' },
          { id: 'pay_visa', title: '💳 فيزا/ماستركارد', description: 'دفع آمن بالبطاقة' },
        ],
      },
    ],
  },
];

/**
 * Seeds the list_templates collection with 5 professional templates.
 * Idempotent: checks by name to avoid duplicates.
 * Auth: only admins can run this.
 */
export async function POST(request: NextRequest) {
  try {
    const authHeader = request.headers.get('authorization') || '';
    const token = authHeader.startsWith('Bearer ') ? authHeader.slice(7) : null;
    if (!token) return NextResponse.json({ error: 'unauthorized' }, { status: 401 });

    const app = getAdmin();
    const decoded = await getAuth(app).verifyIdToken(token).catch(() => null);
    if (!decoded?.uid) return NextResponse.json({ error: 'invalid_token' }, { status: 401 });

    const userDoc = await getFirestore(app).collection('users').doc(decoded.uid).get();
    const data = userDoc.data() || {};
    const role = data.role as string | undefined;
    if (role !== 'admin') {
      return NextResponse.json({ error: 'forbidden — admin only' }, { status: 403 });
    }

    const userName = (data.name as string) || (data.displayName as string) || (decoded.email as string) || 'admin';

    // Skip templates that already exist by name
    const existing = await getFirestore(app).collection('list_templates').get();
    const existingNames = new Set(existing.docs.map((d) => (d.data().name || '') as string));

    let added = 0;
    for (const tpl of SEED_TEMPLATES) {
      if (existingNames.has(tpl.name)) continue;
      await upsertTemplate({
        ...tpl,
        createdBy: decoded.uid,
        createdByName: userName,
      });
      added++;
    }

    return NextResponse.json({
      success: true,
      added,
      skipped: SEED_TEMPLATES.length - added,
      total: SEED_TEMPLATES.length,
    });
  } catch (err) {
    console.error('[list-templates seed] error', err);
    return NextResponse.json({ error: String(err) }, { status: 500 });
  }
}
