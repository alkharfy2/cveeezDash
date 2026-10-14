// الدور في البراند — المنطق المشترك بين تاب «البراندات» في صفحة المستخدم ونافذة «الفريق» في صفحة
// البراندات (قرار المالك أكتوبر 2026: المكانين بيعدّلوا نفس البيانات).
//
// البيانات على مستند المستخدم:
//   allowedBrands   — فاضية = كل البراندات (والجديدة كمان)، غير كده البراندات المفتوحة بس.
//   assistantBrands — { brandId: N } = «مساعد» في البراند ده (1 كل N دورات). مفاتيحها جوّه allowedBrands دايمًا.
import { ASSISTANT_RATIO_DEFAULT, ASSISTANT_RATIO_MAX, ASSISTANT_RATIO_MIN } from '../whatsapp/brand-access';

export type BrandRole = 'off' | 'primary' | 'assistant';
export interface BrandScope { allowedBrands: string[]; assistantBrands: Record<string, number> }

export const BRAND_ROLE_LABELS: Record<BrandRole, string> = { off: 'مقفول', primary: 'أساسي', assistant: 'مساعد' };

export function readBrandScope(u: { allowedBrands?: unknown; assistantBrands?: unknown } | null | undefined): BrandScope {
  const allowedBrands = Array.isArray(u?.allowedBrands) ? (u!.allowedBrands as unknown[]).filter((b): b is string => typeof b === 'string') : [];
  const raw = u?.assistantBrands && typeof u.assistantBrands === 'object' ? u.assistantBrands as Record<string, unknown> : {};
  const assistantBrands = Object.fromEntries(Object.entries(raw)
    .filter(([b, n]) => typeof n === 'number' && Number.isFinite(n) && (!allowedBrands.length || allowedBrands.includes(b)))
    .map(([b, n]) => [b, clampRatio(n as number)]));
  return { allowedBrands, assistantBrands };
}

export function clampRatio(n: number): number {
  return Math.min(ASSISTANT_RATIO_MAX, Math.max(ASSISTANT_RATIO_MIN, Math.round(Number(n) || ASSISTANT_RATIO_DEFAULT)));
}

/** «كل البراندات» = no explicit list (new brands open automatically). */
export function isAllBrands(scope: BrandScope): boolean {
  return scope.allowedBrands.length === 0;
}

export function brandRole(scope: BrandScope, brand: string): BrandRole {
  if (scope.assistantBrands[brand] !== undefined) return 'assistant';
  return isAllBrands(scope) || scope.allowedBrands.includes(brand) ? 'primary' : 'off';
}

/**
 * Change one brand's role. From «كل البراندات», the list is first written out with every current brand
 * (what the screen shows) so closing one brand doesn't silently close the rest. Closing the LAST open
 * brand is refused — an empty list means ALL brands, the opposite of what was clicked.
 */
export function setBrandRole(scope: BrandScope, brand: string, role: BrandRole, allBrandIds: readonly string[], ratio?: number): BrandScope | { error: string } {
  if (brandRole(scope, brand) === role && (role !== 'assistant' || ratio === undefined)) return scope;
  let allowed = isAllBrands(scope) ? [...new Set([...allBrandIds, brand])] : [...scope.allowedBrands];
  const assistants = { ...scope.assistantBrands };
  if (role === 'off') {
    allowed = allowed.filter(b => b !== brand);
    delete assistants[brand];
    if (!allowed.length) return { error: 'لازم يفضل براند واحد مفتوح على الأقل — ولو عاوزه على كل البراندات اختار «كل البراندات».' };
  } else {
    if (!allowed.includes(brand)) allowed.push(brand);
    if (role === 'primary') delete assistants[brand];
    else assistants[brand] = clampRatio(ratio ?? assistants[brand] ?? ASSISTANT_RATIO_DEFAULT);
  }
  return { allowedBrands: allowed, assistantBrands: assistants };
}

/** Back to «كل البراندات» (and every new brand) as a primary everywhere. */
export function allBrandsScope(): BrandScope {
  return { allowedBrands: [], assistantBrands: {} };
}

/** Profile PATCH fields for a scope change (only what differs). */
export function brandScopeChanges(before: BrandScope, after: BrandScope): Partial<BrandScope> {
  const out: Partial<BrandScope> = {};
  if (JSON.stringify(before.allowedBrands) !== JSON.stringify(after.allowedBrands)) out.allowedBrands = after.allowedBrands;
  if (JSON.stringify(sortKeys(before.assistantBrands)) !== JSON.stringify(sortKeys(after.assistantBrands))) out.assistantBrands = sortKeys(after.assistantBrands);
  return out;
}

function sortKeys(o: Record<string, number>): Record<string, number> {
  return Object.fromEntries(Object.entries(o).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)));
}
