import type { GatewayBrand } from '../types/gateway';
import { BRAND_FORMS } from '../orders/brand-forms';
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


export type Brand = GatewayBrand & {
  status: 'active' | 'stopped'; kind: 'service' | 'product';
  channels: { type: 'official' | 'gateway' | 'messenger'; id: string }[];
  features: Record<string, boolean>; whoReplies: 'all' | string[];
  defaultDepositPercent: number; serviceLines: string[];
};
export function normalizeBrand(id: string, data: Partial<GatewayBrand> = {}): Brand {
  const seed = GATEWAY_BRAND_SEEDS.find(b => b.id === id);
  const form = BRAND_FORMS[id as keyof typeof BRAND_FORMS];
  const aiEnabled = data.aiEnabled ?? seed?.aiEnabled ?? false;
  return { label: form?.label || id, color: '#64748B',
    bubbleClass: 'bg-slate-100 dark:bg-slate-800',
    badgeClass: 'bg-slate-100 text-slate-700 dark:bg-slate-800 dark:text-slate-300',
    aiEnabled: false, officialChannel: null, ...seed,
    status: 'active', kind: form?.kind || 'service', channels: seed?.officialChannel ? [{ type: 'official', id: seed.officialChannel }] : [],

    whoReplies: 'all', defaultDepositPercent: form?.defaultDepositPercent ?? 50,
    serviceLines: id === 'cveeez' ? ['cveeez', 'cveeez شركات'] : [], ...data,
    features: { quickReplies: true, mediaLibrary: true, registerSale: true, ...data.features, aiSuggestions: data.aiEnabled ?? data.features?.aiSuggestions ?? aiEnabled }, id };
}
export function mergeBrands(docs: { id: string; data: Partial<GatewayBrand> }[]): Brand[] {
  const byId = new Map<string, Brand>();
  for (const id of new Set([...GATEWAY_BRAND_SEEDS.map(b => b.id), ...Object.keys(BRAND_FORMS)])) byId.set(id, normalizeBrand(id));
  for (const d of docs) byId.set(d.id, normalizeBrand(d.id, d.data));
  return [...byId.values()];
}
export const FALLBACK_BRANDS = mergeBrands([]);
export function resolveRegistryBrand(id: string, runtime?: GatewayBrand[]): Brand {
  const b = runtime?.find(b => b.id === id);
  return normalizeBrand(id, b);
}
export function activeBrands(brands: Brand[]): Brand[] { return brands.filter(b => b.status !== 'stopped'); }
/** Stock is counted for this brand (inventory screens, low-stock, orders taking stock). Default: product brands. */
export function brandTracksStock(brand: Pick<Brand, 'kind' | 'hasInventory'>): boolean {
  return brand.kind === 'product' && brand.hasInventory !== false;
}
export function brandForChannel(channel: string, brandId?: string | null, brands = FALLBACK_BRANDS): string {
  if (channel === 'gateway' || channel === 'messenger') return brandId || (channel === 'messenger' ? 'cveeez' : 'unknown');
  return brands.find(b => b.channels.some(c => c.type === 'official' && c.id === channel))?.id || 'cveeez';
}
/** `ownsConversation`: the user owns the open conversation — their customers stay workable in a
 *  brand taken away from them (owner decision Oct-2026, `canAccessConversationBrand`). */
export function resolveChatFeatures(brand: Brand, transport: string, user: { allowedBrands?: string[]; uid?: string; role?: string } | null, ownsConversation = false) {
  const allowed = !!user && (ownsConversation || !user.allowedBrands?.length || user.allowedBrands.includes(brand.id) || ['admin','team_leader','moderator_manager'].includes(user.role || ''));
  return Object.fromEntries(Object.entries(brand.features).map(([key, enabled]) => [key, enabled && allowed &&
    (key !== 'registerSale' || brand.status !== 'stopped') && (key !== 'templates' || transport !== 'gateway')]));
}
// DI cache: no SDK import in this shared module. Failed reads are never cached.
export function createRegistryCache(load: () => Promise<{ id: string; data: Partial<GatewayBrand> }[]>, now = Date.now) {
  let hit: { at: number; brands: Brand[] } | undefined;
  let pending: Promise<Brand[]> | undefined;
  return { invalidate() { hit = undefined; pending = undefined; }, async get() {
    if (hit && now() - hit.at < 300000) return hit.brands;
    if (!pending) pending = load().then(docs => { const brands = mergeBrands(docs); hit = { at: now(), brands }; return brands; }).finally(() => { pending = undefined; });
    return pending;
  } };
}

export const LEGACY_FORM_IDS = Object.keys(BRAND_FORMS);
