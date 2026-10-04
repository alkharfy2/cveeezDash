// الرقمين الرسميين (Meta Cloud API) — سيفيز وبرومبت ماستر — بيشتغلوا بنفس قواعد الإنبوكس
// بالحرف: حفظ الرسايل، الملكية، التغطية، التوزيع، واسم اللي بعت.
//
// برومبت ماستر كان عنده نسخة لوحده (`whatsapp-sales-firestore.ts`) اتكتبت قبل الحصرية
// والتوزيع، ومحدش حدّثها بعدهم: مكانتش بتسجّل مين بعت، وما بتوزّعش، والتحويل كان بيكتب
// حقل محدش بيقراه (`assignedModeratorId`). الفرق الحقيقي بين الرقمين هو المجموعات ورقم
// الهاتف والبراند بس — فدول اللي بيتمرروا، والقواعد نفسها بقت مكتوبة مرة واحدة.

import { CHANNELS } from '../channel-config';

export type OfficialLineId = 'cveeez' | 'promptmaster';

export interface OfficialLine {
  id: OfficialLineId;
  /** مفتاح البراند في `brand-access.ts` — بيحدد مين من المودريتورز ينفع يستلم. */
  brand: OfficialLineId;
  conversations: string;
  messages: string;
  /** رقم الهاتف في Meta — بيتسجّل في `from` و`metadata.phoneNumberId` للرسايل الصادرة. */
  phoneNumberId: () => string;
}

const LINES: Record<OfficialLineId, OfficialLine> = {
  cveeez: {
    id: 'cveeez',
    brand: 'cveeez',
    conversations: CHANNELS.cveeez.conversationsCollection,
    messages: CHANNELS.cveeez.messagesCollection,
    phoneNumberId: () => process.env.WHATSAPP_PHONE_NUMBER_ID || '',
  },
  promptmaster: {
    id: 'promptmaster',
    brand: 'promptmaster',
    conversations: CHANNELS.promptmaster.conversationsCollection,
    messages: CHANNELS.promptmaster.messagesCollection,
    phoneNumberId: () => process.env.SALES_WHATSAPP_PHONE_NUMBER_ID || '',
  },
};

/** الخط الرسمي. الافتراضي سيفيز — كل النداءات القديمة بتفضل زي ما هي بالظبط. */
export function officialLine(id: OfficialLineId = 'cveeez'): OfficialLine {
  return LINES[id];
}

/** الخط اللي مجموعة المحادثات دي بتاعته، أو `null` لو مش رسمية (بوابة/ماسنجر). */
export function officialLineForCollection(conversations: string): OfficialLine | null {
  return Object.values(LINES).find((l) => l.conversations === conversations) ?? null;
}
