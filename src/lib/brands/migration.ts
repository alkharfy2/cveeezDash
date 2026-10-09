import { normalizeBrand } from './registry';
// Owner names are reporting labels, never a source of invented ids.
export const OWNER_BRANDS = [
  { name: 'cveeez', aliases: ['cveeez','سيفيز'] },
  { name: 'cveeez Hire', aliases: ['cveeez hire'] },
  { name: 'Prompt Master', aliases: ['promptmaster','prompt master','برومبت ماستر'] },
  { name: 'Mazbot', aliases: ['mazbot','مظبوط'] },
  { name: 'Dukkana', aliases: ['dukkana','دكانة','دُكّانة'] },
  { name: 'Mahalk', aliases: ['mahalk','محلك'] },
  { name: 'Makka Store', aliases: ['makkah-store','makka store','مكة ستور'] },
  { name: 'Muhkam Digital', aliases: ['muhkam digital','محكم ديجيتال'] },
];
export type MigrationSource = { id: string; data?: Parameters<typeof normalizeBrand>[1]; source: string };
export function planBrandsMigration(sources: MigrationSource[]) {
  const byId = new Map<string, { id: string; data: ReturnType<typeof normalizeBrand>; sources: string[] }>();
  for (const source of sources) {
    if (!source.id || source.id === 'global' || source.id === 'unknown') continue;
    const id = source.id;
    const previous = byId.get(id);
    const data = normalizeBrand(id, { ...previous?.data, ...source.data });
    if (id === 'cveeez') data.serviceLines = [...new Set([...data.serviceLines, 'cveeez', 'cveeez شركات'])];
    byId.set(id, { id, data, sources: [...new Set([...(previous?.sources || []), source.source])] });
  }
  const documents = [...byId.values()].sort((a,b) => a.id.localeCompare(b.id));
  const missingOwnerBrands = OWNER_BRANDS.filter(owner => !documents.some(d => owner.aliases.includes(d.id.toLowerCase()) || owner.aliases.includes(d.data.label.toLowerCase()))).map(b => b.name);
  return { documents, missingOwnerBrands };
}
