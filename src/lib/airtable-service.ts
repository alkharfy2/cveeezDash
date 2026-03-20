import Airtable from 'airtable';
import type { Task, Service, Experience } from './types';
import { getFirestore, doc, getDoc } from 'firebase/firestore';

// Airtable Configuration
const AIRTABLE_API_KEY = process.env.NEXT_PUBLIC_AIRTABLE_API_KEY || process.env.AIRTABLE_API_KEY || '';
const AIRTABLE_BASE_ID = process.env.NEXT_PUBLIC_AIRTABLE_BASE_ID || process.env.AIRTABLE_BASE_ID || '';
const AIRTABLE_TABLE_NAME = process.env.NEXT_PUBLIC_AIRTABLE_TABLE_NAME || process.env.AIRTABLE_TABLE_NAME || 'task';

// Initialize Airtable
const base = new Airtable({ apiKey: AIRTABLE_API_KEY }).base(AIRTABLE_BASE_ID);

/**
 * الحصول على اسم المستخدم من Firebase
 */
export async function getUserName(userId: string): Promise<string> {
  if (!userId) return '';

  try {
    const firestore = getFirestore();
    const userDoc = await getDoc(doc(firestore, 'users', userId));

    if (userDoc.exists()) {
      const userData = userDoc.data();
      return userData?.name || userData?.displayName || '';
    }

    return '';
  } catch (error) {
    console.error('Error fetching user name:', error);
    return '';
  }
}

/**
 * تقسيم الاسم الكامل إلى اسم أول وأخير
 */
function splitName(fullName: string): { firstName: string; lastName: string } {
  if (!fullName || !fullName.trim()) {
    return { firstName: '', lastName: '' };
  }

  const nameParts = fullName.trim().split(' ').filter(part => part.length > 0);

  if (nameParts.length === 0) {
    return { firstName: '', lastName: '' };
  }

  if (nameParts.length === 1) {
    return { firstName: nameParts[0], lastName: '' };
  }

  // الاسم الأول = الكلمة الأولى
  const firstName = nameParts[0];
  // الاسم الأخير = باقي الكلمات
  const lastName = nameParts.slice(1).join(' ');

  return { firstName, lastName };
}

/**
 * تحويل بيانات المهمة إلى صيغة Airtable
 */
export function formatTaskForAirtable(taskData: any) {
  // تقسيم اسم العميل إلى اسم أول وأخير
  const { firstName: clientFirstName, lastName: clientLastName } = splitName(taskData.clientName || '');

  return {
    // معرف المهمة
    taskId: taskData.taskId || '',
    firestoreId: taskData.id || '', // ID من Firebase

    // بيانات العميل
    clientName: taskData.clientName || '',
    clientFirstName,
    clientLastName,
    clientPhone: taskData.clientPhone || '',
    clientEmail: taskData.clientEmail || '',
    clientJobTitle: taskData.clientJobTitle || '',
    clientWhatsapp: taskData.clientWhatsapp || '',
    clientAddress: taskData.clientAddress || '',
    clientEducation: taskData.clientEducation || '',
    clientSkills: taskData.clientSkills || '',
    clientExperience: taskData.clientExperience || '',

    // قوائم معقدة (Arrays)
    clientSkillsList: taskData.clientSkillsList || [],
    clientExperienceList: taskData.clientExperienceList || [],

    // الخدمات
    services: taskData.services || [],

    // التعيين
    designerId: taskData.designerId || '',
    moderatorId: taskData.moderatorId || '',
    designerName: taskData.designerName || '',
    moderatorName: taskData.moderatorName || '',

    // الحالة والأولوية
    status: taskData.status || 'new',
    priority: taskData.priority || 'medium',
    paymentStatus: taskData.paymentStatus || 'unpaid',

    // المالية
    financialTotal: taskData.financialTotal || 0,
    financialPaid: taskData.financialPaid || 0,
    financialRemaining: taskData.financialRemaining || 0,
    financialCurrency: taskData.financialCurrency || 'EGP',
    whatsappSource: taskData.whatsappSource || '',
    paymentMethod: taskData.paymentMethod || '',
    paymentMethod2: taskData.paymentMethod2 || '',

    // المرفقات (URLs)
    cvUrls: taskData.cvUrls || [],
    oldCvUrls: taskData.oldCvUrls || [],
    certificatesUrls: taskData.certificatesUrls || [],
    imagesUrls: taskData.imagesUrls || [],
    payment1Urls: taskData.payment1Urls || [],
    payment2Urls: taskData.payment2Urls || [],
    deliveryUrls: taskData.deliveryUrls || [],

    // ملاحظات
    notes: taskData.notes || '',
    conversation: taskData.conversation || '',
    deliveryLink: taskData.deliveryLink || '',

    // التواريخ
    taskDate: taskData.taskDate ? (taskData.taskDate.toDate ? taskData.taskDate.toDate().toISOString() : taskData.taskDate.toISOString()) : new Date().toISOString(),
    dueDate: taskData.dueDate ? (taskData.dueDate.toDate ? taskData.dueDate.toDate().toISOString() : taskData.dueDate.toISOString()) : new Date().toISOString(),
    createdAt: taskData.createdAt ? (taskData.createdAt.toDate ? taskData.createdAt.toDate().toISOString() : taskData.createdAt.toISOString()) : new Date().toISOString(),
    updatedAt: taskData.updatedAt ? (taskData.updatedAt.toDate ? taskData.updatedAt.toDate().toISOString() : taskData.updatedAt.toISOString()) : new Date().toISOString(),
    completedAt: taskData.completedAt ? (taskData.completedAt.toDate ? taskData.completedAt.toDate().toISOString() : taskData.completedAt.toISOString()) : '',
    cvGeneratedAt: taskData.cvGeneratedAt ? (taskData.cvGeneratedAt.toDate ? taskData.cvGeneratedAt.toDate().toISOString() : taskData.cvGeneratedAt.toISOString()) : '',

    // معلومات إدارية
    createdBy: taskData.createdBy || '',
    clientId: taskData.clientId || '',
  };
}

/**
 * تنظيف وإعداد البيانات للحفظ في Airtable
 * يحذف الحقول الفارغة لتجنب أخطاء Airtable
 */
function cleanAirtableData(data: any): any {
  const cleaned: any = {};

  for (const [key, value] of Object.entries(data)) {
    // تجاهل القيم الفارغة أو null أو undefined
    if (value !== null && value !== undefined && value !== '') {
      cleaned[key] = value;
    }
  }

  return cleaned;
}

/**
 * إنشاء مهمة جديدة في Airtable
 */
export async function createTaskInAirtable(taskData: any): Promise<string> {
  try {
    const formattedData = formatTaskForAirtable(taskData);

    // تحويل Arrays إلى JSON strings لأن Airtable قد لا يدعم Arrays مباشرة في بعض أنواع الحقول
    const airtableRecord: any = {};

    // إضافة الحقول فقط إذا كانت موجودة وغير فارغة
    if (formattedData.taskId) airtableRecord.taskId = formattedData.taskId;
    if (formattedData.firestoreId) airtableRecord.firestoreId = formattedData.firestoreId;

    // بيانات العميل
    if (formattedData.clientName) airtableRecord.clientName = formattedData.clientName;
    if (formattedData.clientFirstName) airtableRecord.clientFirstName = formattedData.clientFirstName;
    if (formattedData.clientLastName) airtableRecord.clientLastName = formattedData.clientLastName;
    if (formattedData.clientPhone) airtableRecord.clientPhone = formattedData.clientPhone;
    if (formattedData.clientEmail) airtableRecord.clientEmail = formattedData.clientEmail;
    if (formattedData.clientJobTitle) airtableRecord.clientJobTitle = formattedData.clientJobTitle;
    if (formattedData.clientWhatsapp) airtableRecord.clientWhatsapp = formattedData.clientWhatsapp;
    if (formattedData.clientAddress) airtableRecord.clientAddress = formattedData.clientAddress;
    if (formattedData.clientEducation) airtableRecord.clientEducation = formattedData.clientEducation;
    if (formattedData.clientSkills) airtableRecord.clientSkills = formattedData.clientSkills;
    if (formattedData.clientExperience) airtableRecord.clientExperience = formattedData.clientExperience;

    // قوائم معقدة كـ JSON
    if (formattedData.clientSkillsList && formattedData.clientSkillsList.length > 0) {
      airtableRecord.clientSkillsList = JSON.stringify(formattedData.clientSkillsList);
    }
    if (formattedData.clientExperienceList && formattedData.clientExperienceList.length > 0) {
      airtableRecord.clientExperienceList = JSON.stringify(formattedData.clientExperienceList);
    }
    if (formattedData.services && formattedData.services.length > 0) {
      airtableRecord.services = JSON.stringify(formattedData.services);
    }

    // التعيين
    if (formattedData.designerId) airtableRecord.designerId = formattedData.designerId;
    if (formattedData.moderatorId) airtableRecord.moderatorId = formattedData.moderatorId;
    if (formattedData.designerName) airtableRecord.designerName = formattedData.designerName;
    if (formattedData.moderatorName) airtableRecord.moderatorName = formattedData.moderatorName;

    // الحالة
    if (formattedData.status) airtableRecord.status = formattedData.status;
    if (formattedData.priority) airtableRecord.priority = formattedData.priority;
    if (formattedData.paymentStatus) airtableRecord.paymentStatus = formattedData.paymentStatus;

    // المالية
    if (formattedData.financialTotal !== undefined) airtableRecord.financialTotal = formattedData.financialTotal;
    if (formattedData.financialPaid !== undefined) airtableRecord.financialPaid = formattedData.financialPaid;
    if (formattedData.financialRemaining !== undefined) airtableRecord.financialRemaining = formattedData.financialRemaining;
    if (formattedData.financialCurrency) airtableRecord.financialCurrency = formattedData.financialCurrency;
    if (formattedData.whatsappSource) airtableRecord.whatsappSource = formattedData.whatsappSource;
    if (formattedData.paymentMethod) airtableRecord.paymentMethod = formattedData.paymentMethod;
    if (formattedData.paymentMethod2) airtableRecord.paymentMethod2 = formattedData.paymentMethod2;

    // المرفقات
    if (formattedData.cvUrls && formattedData.cvUrls.length > 0) {
      airtableRecord.cvUrls = JSON.stringify(formattedData.cvUrls);
    }
    if (formattedData.oldCvUrls && formattedData.oldCvUrls.length > 0) {
      airtableRecord.oldCvUrls = JSON.stringify(formattedData.oldCvUrls);
    }
    if (formattedData.certificatesUrls && formattedData.certificatesUrls.length > 0) {
      airtableRecord.certificatesUrls = JSON.stringify(formattedData.certificatesUrls);
    }
    if (formattedData.imagesUrls && formattedData.imagesUrls.length > 0) {
      airtableRecord.imagesUrls = JSON.stringify(formattedData.imagesUrls);
    }
    if (formattedData.payment1Urls && formattedData.payment1Urls.length > 0) {
      airtableRecord.payment1Urls = JSON.stringify(formattedData.payment1Urls);
    }
    if (formattedData.payment2Urls && formattedData.payment2Urls.length > 0) {
      airtableRecord.payment2Urls = JSON.stringify(formattedData.payment2Urls);
    }
    if (formattedData.deliveryUrls && formattedData.deliveryUrls.length > 0) {
      airtableRecord.deliveryUrls = JSON.stringify(formattedData.deliveryUrls);
    }

    // ملاحظات
    if (formattedData.notes) airtableRecord.notes = formattedData.notes;
    if (formattedData.conversation) airtableRecord.conversation = formattedData.conversation;
    if (formattedData.deliveryLink) airtableRecord.deliveryLink = formattedData.deliveryLink;

    // التواريخ
    if (formattedData.taskDate) airtableRecord.taskDate = formattedData.taskDate;
    if (formattedData.dueDate) airtableRecord.dueDate = formattedData.dueDate;
    if (formattedData.createdAt) airtableRecord.createdAt = formattedData.createdAt;
    if (formattedData.updatedAt) airtableRecord.updatedAt = formattedData.updatedAt;
    if (formattedData.completedAt) airtableRecord.completedAt = formattedData.completedAt;
    if (formattedData.cvGeneratedAt) airtableRecord.cvGeneratedAt = formattedData.cvGeneratedAt;

    // معلومات إدارية
    if (formattedData.createdBy) airtableRecord.createdBy = formattedData.createdBy;
    if (formattedData.clientId) airtableRecord.clientId = formattedData.clientId;

    const records = await base(AIRTABLE_TABLE_NAME).create([
      {
        fields: airtableRecord,
      },
    ], { typecast: true }); // typecast: true يساعد في تحويل البيانات تلقائياً

    if (records && records.length > 0) {
      return records[0].id;
    }

    throw new Error('Failed to create record in Airtable');
  } catch (error: any) {
    console.error('Error creating task in Airtable:', error);

    // رسالة خطأ أكثر تفصيلاً
    let errorMessage = error.message || 'خطأ غير معروف';
    if (error.statusCode) {
      errorMessage = `خطأ ${error.statusCode}: ${errorMessage}`;
    }

    throw new Error(`فشل حفظ المهمة في Airtable: ${errorMessage}`);
  }
}

/**
 * تحديث مهمة موجودة في Airtable
 */
export async function updateTaskInAirtable(airtableRecordId: string, taskData: any): Promise<void> {
  try {
    const formattedData = formatTaskForAirtable(taskData);

    // تحويل Arrays إلى JSON strings
    const airtableRecord: any = {};

    // إضافة الحقول فقط إذا كانت موجودة وغير فارغة
    if (formattedData.taskId) airtableRecord.taskId = formattedData.taskId;
    if (formattedData.firestoreId) airtableRecord.firestoreId = formattedData.firestoreId;

    // بيانات العميل
    if (formattedData.clientName) airtableRecord.clientName = formattedData.clientName;
    if (formattedData.clientFirstName) airtableRecord.clientFirstName = formattedData.clientFirstName;
    if (formattedData.clientLastName) airtableRecord.clientLastName = formattedData.clientLastName;
    if (formattedData.clientPhone) airtableRecord.clientPhone = formattedData.clientPhone;
    if (formattedData.clientEmail) airtableRecord.clientEmail = formattedData.clientEmail;
    if (formattedData.clientJobTitle) airtableRecord.clientJobTitle = formattedData.clientJobTitle;
    if (formattedData.clientWhatsapp) airtableRecord.clientWhatsapp = formattedData.clientWhatsapp;
    if (formattedData.clientAddress) airtableRecord.clientAddress = formattedData.clientAddress;
    if (formattedData.clientEducation) airtableRecord.clientEducation = formattedData.clientEducation;
    if (formattedData.clientSkills) airtableRecord.clientSkills = formattedData.clientSkills;
    if (formattedData.clientExperience) airtableRecord.clientExperience = formattedData.clientExperience;

    // قوائم معقدة كـ JSON
    if (formattedData.clientSkillsList && formattedData.clientSkillsList.length > 0) {
      airtableRecord.clientSkillsList = JSON.stringify(formattedData.clientSkillsList);
    }
    if (formattedData.clientExperienceList && formattedData.clientExperienceList.length > 0) {
      airtableRecord.clientExperienceList = JSON.stringify(formattedData.clientExperienceList);
    }
    if (formattedData.services && formattedData.services.length > 0) {
      airtableRecord.services = JSON.stringify(formattedData.services);
    }

    // التعيين
    if (formattedData.designerId) airtableRecord.designerId = formattedData.designerId;
    if (formattedData.moderatorId) airtableRecord.moderatorId = formattedData.moderatorId;
    if (formattedData.designerName) airtableRecord.designerName = formattedData.designerName;
    if (formattedData.moderatorName) airtableRecord.moderatorName = formattedData.moderatorName;

    // الحالة
    if (formattedData.status) airtableRecord.status = formattedData.status;
    if (formattedData.priority) airtableRecord.priority = formattedData.priority;
    if (formattedData.paymentStatus) airtableRecord.paymentStatus = formattedData.paymentStatus;

    // المالية
    if (formattedData.financialTotal !== undefined) airtableRecord.financialTotal = formattedData.financialTotal;
    if (formattedData.financialPaid !== undefined) airtableRecord.financialPaid = formattedData.financialPaid;
    if (formattedData.financialRemaining !== undefined) airtableRecord.financialRemaining = formattedData.financialRemaining;
    if (formattedData.financialCurrency) airtableRecord.financialCurrency = formattedData.financialCurrency;
    if (formattedData.whatsappSource) airtableRecord.whatsappSource = formattedData.whatsappSource;
    if (formattedData.paymentMethod) airtableRecord.paymentMethod = formattedData.paymentMethod;
    if (formattedData.paymentMethod2) airtableRecord.paymentMethod2 = formattedData.paymentMethod2;

    // المرفقات
    if (formattedData.cvUrls && formattedData.cvUrls.length > 0) {
      airtableRecord.cvUrls = JSON.stringify(formattedData.cvUrls);
    }
    if (formattedData.oldCvUrls && formattedData.oldCvUrls.length > 0) {
      airtableRecord.oldCvUrls = JSON.stringify(formattedData.oldCvUrls);
    }
    if (formattedData.certificatesUrls && formattedData.certificatesUrls.length > 0) {
      airtableRecord.certificatesUrls = JSON.stringify(formattedData.certificatesUrls);
    }
    if (formattedData.imagesUrls && formattedData.imagesUrls.length > 0) {
      airtableRecord.imagesUrls = JSON.stringify(formattedData.imagesUrls);
    }
    if (formattedData.payment1Urls && formattedData.payment1Urls.length > 0) {
      airtableRecord.payment1Urls = JSON.stringify(formattedData.payment1Urls);
    }
    if (formattedData.payment2Urls && formattedData.payment2Urls.length > 0) {
      airtableRecord.payment2Urls = JSON.stringify(formattedData.payment2Urls);
    }
    if (formattedData.deliveryUrls && formattedData.deliveryUrls.length > 0) {
      airtableRecord.deliveryUrls = JSON.stringify(formattedData.deliveryUrls);
    }

    // ملاحظات
    if (formattedData.notes) airtableRecord.notes = formattedData.notes;
    if (formattedData.conversation) airtableRecord.conversation = formattedData.conversation;
    if (formattedData.deliveryLink) airtableRecord.deliveryLink = formattedData.deliveryLink;

    // التواريخ
    if (formattedData.taskDate) airtableRecord.taskDate = formattedData.taskDate;
    if (formattedData.dueDate) airtableRecord.dueDate = formattedData.dueDate;
    if (formattedData.createdAt) airtableRecord.createdAt = formattedData.createdAt;
    if (formattedData.updatedAt) airtableRecord.updatedAt = formattedData.updatedAt;
    if (formattedData.completedAt) airtableRecord.completedAt = formattedData.completedAt;
    if (formattedData.cvGeneratedAt) airtableRecord.cvGeneratedAt = formattedData.cvGeneratedAt;

    // معلومات إدارية
    if (formattedData.createdBy) airtableRecord.createdBy = formattedData.createdBy;
    if (formattedData.clientId) airtableRecord.clientId = formattedData.clientId;

    await base(AIRTABLE_TABLE_NAME).update([
      {
        id: airtableRecordId,
        fields: airtableRecord,
      },
    ], { typecast: true });
  } catch (error: any) {
    console.error('Error updating task in Airtable:', error);

    // رسالة خطأ أكثر تفصيلاً
    let errorMessage = error.message || 'خطأ غير معروف';
    if (error.statusCode) {
      errorMessage = `خطأ ${error.statusCode}: ${errorMessage}`;
    }

    throw new Error(`فشل تحديث المهمة في Airtable: ${errorMessage}`);
  }
}

/**
 * البحث عن مهمة في Airtable بواسطة taskId
 */
export async function findTaskInAirtableByTaskId(taskId: string): Promise<string | null> {
  try {
    const records = await base(AIRTABLE_TABLE_NAME)
      .select({
        filterByFormula: `{taskId} = '${taskId}'`,
        maxRecords: 1,
      })
      .firstPage();

    if (records && records.length > 0) {
      return records[0].id;
    }

    return null;
  } catch (error: any) {
    console.error('Error finding task in Airtable:', error);
    return null;
  }
}

/**
 * البحث عن مهمة في Airtable بواسطة firestoreId
 */
export async function findTaskInAirtableByFirestoreId(firestoreId: string): Promise<string | null> {
  try {
    const records = await base(AIRTABLE_TABLE_NAME)
      .select({
        filterByFormula: `{firestoreId} = '${firestoreId}'`,
        maxRecords: 1,
      })
      .firstPage();

    if (records && records.length > 0) {
      return records[0].id;
    }

    return null;
  } catch (error: any) {
    console.error('Error finding task in Airtable:', error);
    return null;
  }
}
