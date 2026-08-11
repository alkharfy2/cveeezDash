/**
 * Public API for cveeez 2.0 — the next-generation CV/Portfolio system.
 *
 * Phase 0 surface area:
 *   - Schemas (Profile, Document, Block, BilingualText)
 *   - Theme tokens (palettes, typography, density) + resolver
 *   - Block registry (metadata for the editor's block library)
 *   - Render pipeline (fonts, RTL helpers, CvDocument)
 *   - Sample fixtures
 *
 * This is intentionally separate from the legacy 12-template system in
 * src/components/cv-templates/. The legacy system continues to power /ai-cv-builder
 * until Phase 5 (cutover).
 */

// Schemas
export * from './schema';

// Theme tokens
export * from './tokens';

// Block registry
export * from './blocks/registry';

// Render pipeline
export { registerPdfFonts } from './render/fonts';
export { directedStyle } from './render/direction';
export { CvDocument } from './render/CvDocument';
export { renderBlock } from './render/blocks';

// Fixtures
export { SAMPLE_PROFILE } from './fixtures/sample-profile';
export { SAMPLE_DOCUMENT } from './fixtures/sample-document';

// Presets — starter Document configurations (Phase 2)
export {
  PRESETS,
  AVAILABLE_PRESET_IDS,
  getPreset,
  CLASSIC_PROFESSIONAL,
  MODERN_TWO_COLUMN,
  EXECUTIVE,
} from './presets';
