export const BRAND_FORMS = {
  promptmaster: {
    kind: 'service',
    label: 'برومبت ماستر',
    defaultDepositPercent: 50
  },
  'makkah-store': {
    kind: 'product',
    label: 'مكة ستور',
    defaultDepositPercent: 50
  },
} as const;
export type OrderBrand = keyof typeof BRAND_FORMS;
