// مصادر الواتساب المتاحة
export const WHATSAPP_SOURCES = [
  '1065236963',
  '1550363738',
  '1507178299',
  '1001482501',
];

// طرق الدفع المتاحة
export const PAYMENT_METHODS = [
  'instapay',
  'فودافون كاش 1065236963',
  'فودافون كاش 01029010778',
  'Payment request paysky',
  'لينك دفع كاشير',
  'تحويل بنكي',
];

// أرقام المحافظ (VF-Cash)
export const WALLET_NUMBERS = {
  VODAFONE_1: '01065236963',
  VODAFONE_2: '01029010778',
} as const;

// أرقام المحافظ المعروفة - ربط الشريحة بالمحفظة
export const KNOWN_WALLET_NUMBERS: Record<string, string> = {
  '01029010778': '01029010778',
  '01032110207': '01029010778',
  '01065236963': '01065236963',
  '01061891345': '01065236963',
};

// قائمة أرقام المحافظ فقط (للعرض)
export const WALLET_NUMBERS_LIST = [WALLET_NUMBERS.VODAFONE_1, WALLET_NUMBERS.VODAFONE_2];
