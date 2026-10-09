import type { GatewayBrand } from '../types/gateway';
import { GATEWAY_BRAND_SEEDS, resolveRegistryBrand } from '../brands/registry';
export { GATEWAY_BRAND_SEEDS } from '../brands/registry';
export function getSeedBrand(id: string): GatewayBrand | undefined { return GATEWAY_BRAND_SEEDS.find(b => b.id === id); }
export function resolveBrand(id: string, runtime?: GatewayBrand[]): GatewayBrand { return resolveRegistryBrand(id, runtime); }
export function isAiEnabledBrand(id: string, runtime?: GatewayBrand[]): boolean { return resolveBrand(id, runtime).aiEnabled === true; }
export function isAutoSendEnabledBrand(id: string, runtime?: GatewayBrand[]): boolean { return resolveBrand(id, runtime).autoSendEnabled === true; }
