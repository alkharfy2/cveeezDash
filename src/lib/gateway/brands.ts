import type { GatewayBrand } from '../types/gateway';

// Seed brands for the multi-brand gateway (B1). These are the defaults that ship in
// code; the owner can add MORE at runtime from the dashboard → Firestore `gateway_brands`.
// AI co-pilot is enabled ONLY for cveeez + promptmaster (B2). Others = human-only.
// Colors are distinct from the OFFICIAL channels (blue/orange/purple) so gateway
// messages read as "different color" inline (R4): cyan / amber / emerald / pink.
export const GATEWAY_BRAND_SEEDS: GatewayBrand[] = [
  {
    id: 'cveeez',
    label: 'cveeez',
    color: '#06B6D4',
    bubbleClass: 'bg-cyan-100 dark:bg-cyan-900/40',
    badgeClass: 'bg-cyan-100 text-cyan-700 dark:bg-cyan-900/30 dark:text-cyan-300',
    aiEnabled: true,
    officialChannel: 'cveeez',
    isSeed: true,
  },
  {
    id: 'promptmaster',
    label: 'برومبت ماستر',
    color: '#F59E0B',
    bubbleClass: 'bg-amber-100 dark:bg-amber-900/40',
    badgeClass: 'bg-amber-100 text-amber-700 dark:bg-amber-900/30 dark:text-amber-300',
    aiEnabled: true,
    officialChannel: 'promptmaster',
    isSeed: true,
  },
  {
    id: 'makkah-store',
    label: 'مكة ستور',
    color: '#10B981',
    bubbleClass: 'bg-emerald-100 dark:bg-emerald-900/40',
    badgeClass: 'bg-emerald-100 text-emerald-700 dark:bg-emerald-900/30 dark:text-emerald-300',
    aiEnabled: false,
    officialChannel: null,
    isSeed: true,
  },
  {
    id: 'wazaef',
    label: 'الوظائف',
    color: '#EC4899',
    bubbleClass: 'bg-pink-100 dark:bg-pink-900/40',
    badgeClass: 'bg-pink-100 text-pink-700 dark:bg-pink-900/30 dark:text-pink-300',
    aiEnabled: false,
    officialChannel: null,
    isSeed: true,
  },
];

const SEED_BY_ID: Record<string, GatewayBrand> = Object.fromEntries(
  GATEWAY_BRAND_SEEDS.map((b) => [b.id, b]),
);

const FALLBACK_BRAND: GatewayBrand = {
  id: 'unknown',
  label: 'بوابة',
  color: '#64748B',
  bubbleClass: 'bg-slate-100 dark:bg-slate-800',
  badgeClass: 'bg-slate-100 text-slate-700 dark:bg-slate-800 dark:text-slate-300',
  aiEnabled: false,
  officialChannel: null,
};

export function getSeedBrand(id: string): GatewayBrand | undefined {
  return SEED_BY_ID[id];
}

/**
 * Resolve a brand for display. Prefers the runtime list (loaded from `gateway_brands`
 * once that collection exists), falls back to the code seeds, then a generic gateway
 * brand so the UI never crashes on an unknown brandId.
 */
export function resolveBrand(id: string, runtime?: GatewayBrand[]): GatewayBrand {
  const fromRuntime = runtime?.find((b) => b.id === id);
  return fromRuntime ?? SEED_BY_ID[id] ?? { ...FALLBACK_BRAND, id, label: id };
}

/** AI co-pilot gate (B2): only generate suggestions for brands flagged aiEnabled. */
export function isAiEnabledBrand(id: string, runtime?: GatewayBrand[]): boolean {
  return resolveBrand(id, runtime).aiEnabled === true;
}

/**
 * AI AUTO-SEND gate: may the AI actually SEND on this brand's gateway numbers, or only draft?
 *
 * Resolved through resolveBrand so a seed brand can be opted in by creating/updating its
 * `gateway_brands/{id}` document — the seeds above deliberately carry no `autoSendEnabled`, so
 * every brand is draft-only until someone turns it on explicitly. Drafting is harmless; sending
 * is what can get a moderator's personal WhatsApp banned, which is why it is a separate flag.
 */
export function isAutoSendEnabledBrand(id: string, runtime?: GatewayBrand[]): boolean {
  return resolveBrand(id, runtime).autoSendEnabled === true;
}
