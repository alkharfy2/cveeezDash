/**
 * Starter presets for cveeez 2.0.
 *
 * Each preset is a complete Document JSON — layout + theme + block arrangement.
 * Adding a new preset means adding one .ts file here; no template code anywhere.
 *
 * Phase 2 shipped 3 presets, Phase 3 added 3 more (6 total). Phase 17 adds 3
 * additional presets (creative, minimal-pro, eu-format) covering creative,
 * conservative-dense, and European/Gulf personal-info-heavy layouts.
 */

import type { Document, PresetId } from '../schema';
import { CLASSIC_PROFESSIONAL } from './classic-professional';
import { MODERN_TWO_COLUMN } from './modern-two-column';
import { EXECUTIVE } from './executive';
import { SAUDI_FORMAL } from './saudi-formal';
import { TECH_STARTUP } from './tech-startup';
import { ACADEMIC } from './academic';
import { CREATIVE } from './creative';
import { CREATIVE_MODERN } from './creative-modern';
import { EXECUTIVE_BARS } from './executive-bars';
import { ROSE_SOFT } from './rose-soft';
import { SIDE_STRIPE_BLUE } from './side-stripe-blue';
import { MINIMAL_PRO } from './minimal-pro';
import { EU_FORMAT } from './eu-format';
import { TRIO_CORPORATE } from './trio-corporate';
import { PORTFOLIO_GRID } from './portfolio-grid';
import { SPLIT_MAGAZINE } from './split-magazine';
import { MONACO_ELITE } from './monaco-elite';
import { CANADIAN_CLEAN } from './canadian-clean';
import { BILINGUAL_DIPLOMAT } from './bilingual-diplomat';
import { EDITORIAL_GAZETTE } from './editorial-gazette';
import { NIGHT_ONYX } from './night-onyx';

export const PRESETS: Record<string, Document> = {
  'classic-professional': CLASSIC_PROFESSIONAL,
  'modern-two-column': MODERN_TWO_COLUMN,
  'executive': EXECUTIVE,
  'saudi-formal': SAUDI_FORMAL,
  'tech-startup': TECH_STARTUP,
  'academic': ACADEMIC,
  'creative': CREATIVE,
  'creative-modern': CREATIVE_MODERN,
  'executive-bars': EXECUTIVE_BARS,
  'rose-soft': ROSE_SOFT,
  'side-stripe-blue': SIDE_STRIPE_BLUE,
  'minimal-pro': MINIMAL_PRO,
  'eu-format': EU_FORMAT,
  // Hybrid-layout presets shipped 2026-05-22 (Day 5-6 of the admin
  // template-builder roadmap). Demo the new three-column and grid-4
  // layouts so admins can clone them as starting points.
  'trio-corporate': TRIO_CORPORATE,
  'portfolio-grid': PORTFOLIO_GRID,
  'split-magazine': SPLIT_MAGAZINE,
  'monaco-elite': MONACO_ELITE,
  // New presets (2026-07-04): Canadian ATS, bilingual, editorial, dark luxury.
  'canadian-clean': CANADIAN_CLEAN,
  'bilingual-diplomat': BILINGUAL_DIPLOMAT,
  'editorial-gazette': EDITORIAL_GAZETTE,
  'night-onyx': NIGHT_ONYX,
};

/** Built-in preset IDs shipped in code. Matches BUILTIN_PRESET_IDS in schema. */
export const AVAILABLE_PRESET_IDS: PresetId[] = [
  'classic-professional',
  'modern-two-column',
  'executive',
  'saudi-formal',
  'tech-startup',
  'academic',
  'creative',
  'creative-modern',
  'executive-bars',
  'rose-soft',
  'side-stripe-blue',
  'minimal-pro',
  'eu-format',
  'trio-corporate',
  'portfolio-grid',
  'split-magazine',
  'monaco-elite',
  'canadian-clean',
  'bilingual-diplomat',
  'editorial-gazette',
  'night-onyx',
];

export function getPreset(id: PresetId): Document | undefined {
  return PRESETS[id];
}

export {
  CLASSIC_PROFESSIONAL,
  MODERN_TWO_COLUMN,
  EXECUTIVE,
  SAUDI_FORMAL,
  TECH_STARTUP,
  ACADEMIC,
  CREATIVE,
  CREATIVE_MODERN,
  EXECUTIVE_BARS,
  ROSE_SOFT,
  SIDE_STRIPE_BLUE,
  MINIMAL_PRO,
  EU_FORMAT,
  TRIO_CORPORATE,
  PORTFOLIO_GRID,
  SPLIT_MAGAZINE,
  MONACO_ELITE,
  CANADIAN_CLEAN,
  BILINGUAL_DIPLOMAT,
  EDITORIAL_GAZETTE,
  NIGHT_ONYX,
};
