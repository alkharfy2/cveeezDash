import type { Service } from './types';

// الحقول المطلوبة حسب نوع الخدمة
export const REQUIRED_FIELDS_BY_SERVICE: Record<string, { fields: string[]; labels: Record<string, string> }> = {
  'سيرة ذاتية (ATS)': {
    fields: ['clientName', 'clientEmail', 'clientPhone', 'clientJobTitle', 'clientExperience', 'clientEducation', 'clientSkills'],
    labels: {
      clientName: 'اسم العميل',
      clientEmail: 'البريد الإلكتروني',
      clientPhone: 'رقم الهاتف',
      clientJobTitle: 'المسمى الوظيفي',
      clientExperience: 'الخبرات',
      clientEducation: 'التعليم',
      clientSkills: 'المهارات',
    },
  },
  'سيرة ذاتية (Standard)': {
    fields: ['clientName', 'clientEmail', 'clientPhone', 'clientJobTitle', 'clientExperience', 'clientEducation'],
    labels: {
      clientName: 'اسم العميل',
      clientEmail: 'البريد الإلكتروني',
      clientPhone: 'رقم الهاتف',
      clientJobTitle: 'المسمى الوظيفي',
      clientExperience: 'الخبرات',
      clientEducation: 'التعليم',
    },
  },
  'سيرة ذاتية بنمط Europass': {
    fields: ['clientName', 'clientEmail', 'clientPhone', 'clientJobTitle', 'clientExperience', 'clientEducation', 'clientCountry'],
    labels: {
      clientName: 'اسم العميل',
      clientEmail: 'البريد الإلكتروني',
      clientPhone: 'رقم الهاتف',
      clientJobTitle: 'المسمى الوظيفي',
      clientExperience: 'الخبرات',
      clientEducation: 'التعليم',
      clientCountry: 'الجنسية / البلد',
    },
  },
  'سيرة ذاتية بنمط الخليج': {
    fields: ['clientName', 'clientEmail', 'clientPhone', 'clientJobTitle', 'clientExperience', 'clientEducation'],
    labels: {
      clientName: 'اسم العميل',
      clientEmail: 'البريد الإلكتروني',
      clientPhone: 'رقم الهاتف',
      clientJobTitle: 'المسمى الوظيفي',
      clientExperience: 'الخبرات',
      clientEducation: 'التعليم',
    },
  },
  'تحسين بروفايل لينكدإن': {
    fields: ['clientName', 'clientJobTitle', 'clientExperience', 'clientEducation', 'clientSkills', 'clientLinkedIn'],
    labels: {
      clientName: 'اسم العميل',
      clientJobTitle: 'المسمى الوظيفي',
      clientExperience: 'الخبرات',
      clientEducation: 'التعليم',
      clientSkills: 'المهارات',
      clientLinkedIn: 'رابط لينكد إن',
    },
  },
  'بورتفوليو أعمال': {
    fields: ['clientName', 'clientJobTitle', 'clientSkills'],
    labels: {
      clientName: 'اسم العميل',
      clientJobTitle: 'المسمى الوظيفي',
      clientSkills: 'المهارات',
    },
  },
  'تنسيق وتجهيز 10 مواقع توظيف': {
    fields: ['clientName', 'clientEmail', 'clientPhone', 'clientJobTitle'],
    labels: {
      clientName: 'اسم العميل',
      clientEmail: 'البريد الإلكتروني',
      clientPhone: 'رقم الهاتف',
      clientJobTitle: 'المسمى الوظيفي',
    },
  },
  'تعديل/تحسين السيرة': {
    fields: ['clientName', 'clientPhone'],
    labels: {
      clientName: 'اسم العميل',
      clientPhone: 'رقم الهاتف',
    },
  },
};

// التحقق من اكتمال البيانات حسب الخدمات المحددة
export interface CompletenessResult {
  isComplete: boolean;
  missingFields: { field: string; label: string; service: string }[];
  score: number; // 0-100
}

export function checkDataCompleteness(
  services: Service[],
  data: Record<string, string | undefined>
): CompletenessResult {
  const missingFields: { field: string; label: string; service: string }[] = [];
  const allRequiredFields = new Set<string>();
  const allFilledFields = new Set<string>();

  for (const service of services) {
    const config = REQUIRED_FIELDS_BY_SERVICE[service.type];
    if (!config) continue;

    for (const field of config.fields) {
      allRequiredFields.add(field);
      const value = data[field];
      if (value && value.trim().length > 0) {
        allFilledFields.add(field);
      } else {
        // تجنب تكرار نفس الحقل لخدمات مختلفة
        if (!missingFields.some((m) => m.field === field)) {
          missingFields.push({
            field,
            label: config.labels[field] || field,
            service: service.type,
          });
        }
      }
    }
  }

  const totalRequired = allRequiredFields.size;
  const totalFilled = allFilledFields.size;
  const score = totalRequired > 0 ? Math.round((totalFilled / totalRequired) * 100) : 100;

  return {
    isComplete: missingFields.length === 0,
    missingFields,
    score,
  };
}

// رسالة الخطأ المنسقة
export function formatMissingFieldsMessage(missingFields: { field: string; label: string; service: string }[]): string {
  if (missingFields.length === 0) return '';

  const fieldLabels = missingFields.map((f) => f.label);
  return `الحقول التالية ناقصة: ${fieldLabels.join('، ')}. التاسك مش هيتوزع على المصممين قبل إكمالها.`;
}
