/**
 * Script لإنشاء جميع الأعمدة في جدول Airtable
 *
 * كيفية الاستخدام:
 * 1. افتح Airtable في المتصفح
 * 2. اذهب إلى Base الخاص بك
 * 3. افتح جدول "task"
 * 4. افتح Console في المتصفح (F12)
 * 5. انسخ والصق هذا الكود في Console
 * 6. اضغط Enter
 *
 * ملاحظة: هذا الـ Script للمرجع فقط - يجب إنشاء الأعمدة يدوياً في Airtable
 */

const fields = [
  // معرفات المهمة
  { name: 'taskId', type: 'Single line text', description: 'معرف المهمة الفريد' },
  { name: 'firestoreId', type: 'Single line text', description: 'معرف المهمة في Firebase' },

  // بيانات العميل - النصوص
  { name: 'clientName', type: 'Single line text', description: 'اسم العميل الكامل' },
  { name: 'clientFirstName', type: 'Single line text', description: 'الاسم الأول للعميل' },
  { name: 'clientLastName', type: 'Single line text', description: 'الاسم الأخير للعميل' },
  { name: 'clientPhone', type: 'Phone number', description: 'رقم هاتف العميل' },
  { name: 'clientEmail', type: 'Email', description: 'البريد الإلكتروني للعميل' },
  { name: 'clientJobTitle', type: 'Single line text', description: 'المسمى الوظيفي' },
  { name: 'clientWhatsapp', type: 'Phone number', description: 'رقم واتساب' },
  { name: 'clientAddress', type: 'Single line text', description: 'عنوان العميل' },
  { name: 'clientEducation', type: 'Single line text', description: 'التعليم' },
  { name: 'clientSkills', type: 'Long text', description: 'المهارات (نص حر)' },
  { name: 'clientExperience', type: 'Long text', description: 'الخبرات (نص حر)' },

  // بيانات العميل - قوائم معقدة (JSON)
  { name: 'clientSkillsList', type: 'Long text', description: 'قائمة المهارات المنظمة (JSON)' },
  { name: 'clientExperienceList', type: 'Long text', description: 'قائمة الخبرات التفصيلية (JSON)' },
  { name: 'services', type: 'Long text', description: 'الخدمات المطلوبة (JSON)' },

  // التعيين
  { name: 'designerId', type: 'Single line text', description: 'معرف المصمم' },
  { name: 'moderatorId', type: 'Single line text', description: 'معرف المشرف' },
  { name: 'designerName', type: 'Single line text', description: 'اسم المصمم' },
  { name: 'moderatorName', type: 'Single line text', description: 'اسم المشرف' },

  // الحالة والأولوية
  {
    name: 'status',
    type: 'Single select',
    options: ['new', 'in_progress', 'submitted', 'to_review', 'done', 'cancelled'],
    description: 'حالة المهمة'
  },
  {
    name: 'priority',
    type: 'Single select',
    options: ['low', 'medium', 'high'],
    description: 'الأولوية'
  },
  {
    name: 'paymentStatus',
    type: 'Single select',
    options: ['unpaid', 'partial', 'paid'],
    description: 'حالة الدفع'
  },

  // المالية
  { name: 'financialTotal', type: 'Number (Decimal)', description: 'المبلغ الإجمالي' },
  { name: 'financialPaid', type: 'Number (Decimal)', description: 'المبلغ المدفوع' },
  { name: 'financialRemaining', type: 'Number (Decimal)', description: 'المبلغ المتبقي' },
  {
    name: 'financialCurrency',
    type: 'Single select',
    options: ['EGP'],
    description: 'العملة'
  },
  { name: 'whatsappSource', type: 'Single line text', description: 'مصدر واتساب' },
  { name: 'paymentMethod', type: 'Single line text', description: 'طريقة الدفع الأولى' },
  { name: 'paymentMethod2', type: 'Single line text', description: 'طريقة الدفع الثانية' },

  // المرفقات (URLs - JSON)
  { name: 'cvUrls', type: 'Long text', description: 'روابط السيرة الذاتية المُنشأة (JSON)' },
  { name: 'oldCvUrls', type: 'Long text', description: 'روابط السيرة الذاتية القديمة (JSON)' },
  { name: 'certificatesUrls', type: 'Long text', description: 'روابط الشهادات (JSON)' },
  { name: 'imagesUrls', type: 'Long text', description: 'روابط الصور (JSON)' },
  { name: 'payment1Urls', type: 'Long text', description: 'روابط إيصالات الدفعة الأولى (JSON)' },
  { name: 'payment2Urls', type: 'Long text', description: 'روابط إيصالات الدفعة الثانية (JSON)' },
  { name: 'deliveryUrls', type: 'Long text', description: 'روابط التسليم (JSON)' },

  // ملاحظات وروابط
  { name: 'notes', type: 'Long text', description: 'ملاحظات عامة' },
  { name: 'conversation', type: 'Long text', description: 'المحادثة مع العميل' },
  { name: 'deliveryLink', type: 'URL', description: 'رابط التسليم' },

  // التواريخ
  { name: 'taskDate', type: 'Date with time', description: 'تاريخ المهمة' },
  { name: 'dueDate', type: 'Date with time', description: 'موعد التسليم' },
  { name: 'createdAt', type: 'Date with time', description: 'تاريخ الإنشاء' },
  { name: 'updatedAt', type: 'Date with time', description: 'تاريخ آخر تحديث' },
  { name: 'completedAt', type: 'Date with time', description: 'تاريخ الاكتمال' },
  { name: 'cvGeneratedAt', type: 'Date with time', description: 'تاريخ إنشاء السيرة الذاتية' },

  // معلومات إدارية
  { name: 'createdBy', type: 'Single line text', description: 'معرف المستخدم الذي أنشأ المهمة' },
  { name: 'clientId', type: 'Single line text', description: 'معرف العميل في Firebase' },
];

console.log('='.repeat(80));
console.log('قائمة الأعمدة المطلوبة لجدول "task" في Airtable');
console.log('='.repeat(80));
console.log('\nإجمالي عدد الأعمدة:', fields.length);
console.log('\n');

// تصنيف الأعمدة حسب النوع
const fieldsByType = {};
fields.forEach(field => {
  const type = field.type;
  if (!fieldsByType[type]) {
    fieldsByType[type] = [];
  }
  fieldsByType[type].push(field.name);
});

console.log('الأعمدة مصنفة حسب النوع:');
console.log('-'.repeat(80));

for (const [type, names] of Object.entries(fieldsByType)) {
  console.log(`\n${type} (${names.length} عمود):`);
  names.forEach(name => console.log(`  - ${name}`));
}

console.log('\n' + '='.repeat(80));
console.log('تفاصيل كل عمود:');
console.log('='.repeat(80) + '\n');

fields.forEach((field, index) => {
  console.log(`${index + 1}. ${field.name}`);
  console.log(`   النوع: ${field.type}`);
  if (field.options) {
    console.log(`   الخيارات: ${field.options.join(', ')}`);
  }
  console.log(`   الوصف: ${field.description}`);
  console.log('');
});

console.log('='.repeat(80));
console.log('ملاحظات مهمة:');
console.log('='.repeat(80));
console.log(`
1. يجب إنشاء هذه الأعمدة يدوياً في Airtable
2. تأكد من مطابقة أسماء الأعمدة بالضبط (case-sensitive)
3. اختر نوع الحقل المناسب لكل عمود
4. بالنسبة لحقول "Single select"، أنشئ الخيارات المذكورة
5. حقول JSON (Long text) ستحتوي على نصوص JSON

خطوات الإنشاء:
1. افتح جدول "task" في Airtable
2. اضغط على "+" في أقصى يمين الأعمدة
3. اختر نوع الحقل
4. أدخل اسم الحقل بالضبط كما هو مذكور
5. أضف الوصف في حقل Description (اختياري)
6. بالنسبة لـ Single select، أضف الخيارات
7. احفظ

نصيحة: يمكنك البدء بالأعمدة الأساسية فقط:
- taskId
- clientName
- clientPhone
- status
- priority
- paymentStatus
- financialTotal
- financialPaid
- services

ثم أضف الأعمدة الأخرى تدريجياً حسب الحاجة.
`);

console.log('='.repeat(80));
