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

// ===== Weighted completeness score (designer-facing) =====
// Unlike checkDataCompleteness (equal-weight, string-only), this weights the
// fields that actually matter for writing a CV and coalesces the structured
// list fields (clientExperienceList / clientSkillsList) so they count as filled.

export const FIELD_WEIGHTS: Record<string, number> = {
  clientExperience: 30,
  clientJobTitle: 15,
  clientEducation: 15,
  clientSkills: 15,
  clientCountry: 10,
  clientLinkedIn: 10,
  clientEmail: 7,
  clientName: 5,
  clientPhone: 3,
};

export const FIELD_LABELS: Record<string, string> = {
  clientName: 'اسم العميل',
  clientPhone: 'رقم الهاتف',
  clientEmail: 'البريد الإلكتروني',
  clientJobTitle: 'المسمى الوظيفي',
  clientExperience: 'الخبرات',
  clientEducation: 'التعليم',
  clientSkills: 'المهارات',
  clientCountry: 'الجنسية / البلد',
  clientLinkedIn: 'رابط لينكدإن',
};

const DEFAULT_REQUIRED = ['clientName', 'clientPhone', 'clientEmail', 'clientJobTitle', 'clientExperience', 'clientEducation', 'clientSkills'];

export type CompletenessBucket = 'high' | 'medium' | 'low';

export interface ScoredField {
  key: string;
  label: string;
  filled: boolean;
  weight: number;
}

export interface CompletenessScore {
  score: number; // 0-100 weighted
  bucket: CompletenessBucket; // >=85 high / 60-84 medium / <60 low
  fields: ScoredField[];
  topMissing: ScoredField | null; // highest-weight missing field
  missingFields: { field: string; label: string }[];
  hasOldCv: boolean;
  hasCertificates: boolean;
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
function isFieldFilled(field: string, data: Record<string, any>): boolean {
  const strOk = (v: any) => typeof v === 'string' && v.trim().length > 0;
  if (field === 'clientExperience') {
    return strOk(data.clientExperience) || (Array.isArray(data.clientExperienceList) && data.clientExperienceList.length > 0);
  }
  if (field === 'clientSkills') {
    return strOk(data.clientSkills) || (Array.isArray(data.clientSkillsList) && data.clientSkillsList.length > 0);
  }
  return strOk(data[field]);
}

export function getCompletenessBucket(score: number): CompletenessBucket {
  if (score >= 85) return 'high';
  if (score >= 60) return 'medium';
  return 'low';
}

/**
 * Weighted client-data completeness for a task. `data` can be the whole task
 * object (reads client* string fields + clientExperienceList/clientSkillsList +
 * oldCvUrls/certificatesUrls).
 */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export function scoreClientCompleteness(services: Service[] | undefined, data: Record<string, any>): CompletenessScore {
  const required = new Set<string>();
  for (const s of services || []) {
    const cfg = REQUIRED_FIELDS_BY_SERVICE[s.type];
    if (cfg) cfg.fields.forEach((f) => required.add(f));
  }
  if (required.size === 0) DEFAULT_REQUIRED.forEach((f) => required.add(f));

  const fields: ScoredField[] = [];
  let totalW = 0;
  let filledW = 0;
  for (const key of required) {
    const weight = FIELD_WEIGHTS[key] ?? 5;
    const filled = isFieldFilled(key, data);
    totalW += weight;
    if (filled) filledW += weight;
    fields.push({ key, label: FIELD_LABELS[key] || key, filled, weight });
  }

  const score = totalW > 0 ? Math.round((filledW / totalW) * 100) : 100;
  const missing = fields.filter((f) => !f.filled).sort((a, b) => b.weight - a.weight);

  return {
    score,
    bucket: getCompletenessBucket(score),
    fields: fields.sort((a, b) => b.weight - a.weight),
    topMissing: missing[0] || null,
    missingFields: missing.map((f) => ({ field: f.key, label: f.label })),
    hasOldCv: Array.isArray(data.oldCvUrls) && data.oldCvUrls.length > 0,
    hasCertificates: Array.isArray(data.certificatesUrls) && data.certificatesUrls.length > 0,
  };
}
