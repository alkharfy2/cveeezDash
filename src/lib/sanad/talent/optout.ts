/** People who said no to the sharing with companies outside the funnel: to staff, or in a chat that staff hold. Keyed by conversation; holds for that subject only. */
export const TALENT_OPTOUTS = 'sanad_talent_optouts';
export interface TalentOptOut { out: boolean; subjectId: string; byUid: string; atMs: number }
export const CUSTOMER_SAID_NO = 'customer';
