'use server';

/**
 * cveeez 2.0 — AI Template Recipe Generator.
 *
 * Given an admin brief (target role + industry + vibe + optional color
 * hints), returns 1-3 fully-formed TemplateRecipe shapes the admin
 * can preview and save. Built on the curated MOODS + PALETTES primitives
 * so the output is always renderable — the LLM only chooses dimensions
 * from a closed set, never invents schema-invalid values.
 *
 * Why bounded choices: free-form recipe generation would let the LLM
 * hallucinate enum values that Zod rejects, then return broken results
 * to the admin. Constraining to (moodId, basePresetId, primary hex,
 * accent hex) gives the LLM creative latitude WHERE IT MATTERS (color
 * + layout family) while pinning everything else to validated defaults.
 */

import { ai } from '@/ai/genkit';
import { z } from 'genkit';
import { runStructuredPrompt } from '@/ai/gateway';
import type { Layout, DensityId, Decorations } from '@/lib/cv-v2/schema';
import { AVAILABLE_PRESET_IDS, getPreset } from '@/lib/cv-v2/presets';

const MOOD_IDS = ['bold', 'creative', 'corporate', 'elegant', 'soft', 'tech', 'formal', 'minimal'] as const;

// ── C3: the LLM's optional design-control surface ──────────────────────────
// Each list mirrors the canonical schema enum (compile-checked via `satisfies`
// so a schema rename breaks the build here instead of at runtime). All fields
// are OPTIONAL overrides — when omitted, the base preset + mood decide, which
// keeps old prompts/outputs valid. `bilingual-side-by-side` is deliberately
// NOT offered as an override (same reason the Random generator excludes it:
// it needs deliberate AR+EN authoring — the bilingual-diplomat preset is the
// sanctioned route to that layout).
const WIZARD_LAYOUTS = [
  'single-column',
  'sidebar-left',
  'sidebar-right',
  'two-column-equal',
  'three-column',
  'grid-4',
] as const satisfies readonly Layout[];
const WIZARD_DENSITIES = ['compact', 'comfortable', 'spacious'] as const satisfies readonly DensityId[];
const WIZARD_HEADER_SHAPES = ['flat', 'wave', 'curve'] as const satisfies readonly NonNullable<Decorations['headerShape']>[];
const WIZARD_TITLE_STYLES = ['underline', 'pill', 'dot-line', 'bar', 'full-bar', 'plain'] as const satisfies readonly NonNullable<Decorations['sectionTitleStyle']>[];
const WIZARD_BULLET_SHAPES = ['disc', 'square', 'dash'] as const satisfies readonly NonNullable<Decorations['bulletShape']>[];
const WIZARD_NAME_STYLES = ['inline', 'block-accent'] as const satisfies readonly NonNullable<Decorations['nameStyle']>[];
const BASE_PRESET_IDS = [
  'classic-professional',
  'modern-two-column',
  'executive',
  'tech-startup',
  'saudi-formal',
  'academic',
  'creative',
  'creative-modern',
  'executive-bars',
  'rose-soft',
  'side-stripe-blue',
  'minimal-pro',
  'eu-format',
  // Hybrid layouts (three-column / grid-4). Added so the wizard can reach
  // dense multi-column and card-grid designs instead of only the 13
  // single/two-column families — otherwise the LLM can never produce a
  // three-column or grid-4 recipe. Keep in sync with AVAILABLE_PRESET_IDS.
  'trio-corporate',
  'portfolio-grid',
  'split-magazine',
  'monaco-elite',
  // New presets (2026-07-04)
  'canadian-clean',
  'bilingual-diplomat',
  'editorial-gazette',
  'night-onyx',
] as const;

// Drift guard (F31): BASE_PRESET_IDS is a 4th hand-maintained preset list. If a
// preset is renamed/removed from the registry but left here, the wizard can
// return a basePresetId that getPreset() can't resolve → buildRecipeFromPick()
// returns null and the "generate" flow silently produces a dead pick. Assert at
// import that every wizard preset actually exists, so a mismatch surfaces in the
// server log immediately instead of as a mystery empty result in production.
{
  const missing = BASE_PRESET_IDS.filter(
    (id) => !AVAILABLE_PRESET_IDS.includes(id) || !getPreset(id),
  );
  if (missing.length > 0) {
    // eslint-disable-next-line no-console
    console.error('[cv-v2 wizard] BASE_PRESET_IDS references unknown presets:', missing);
  }
}

const GenerateRecipeInputSchema = z.object({
  targetRole: z.string().min(2).max(120).describe('e.g. "Senior software engineer", "Marketing director"'),
  industry: z.string().min(2).max(80).describe('e.g. "Fintech", "Healthcare", "Government"'),
  vibe: z
    .string()
    .min(2)
    .max(200)
    .describe('Free-form vibe brief, e.g. "Modern, technical, confident, minimal decoration"'),
  colorHints: z.string().max(120).optional().describe('Optional color preferences in plain language'),
  count: z.number().min(1).max(3).default(3),
});

export type GenerateRecipeInput = z.infer<typeof GenerateRecipeInputSchema>;

const RecipePickSchema = z.object({
  moodId: z.enum(MOOD_IDS).describe('Curated mood from the 8 predefined options'),
  basePresetId: z.enum(BASE_PRESET_IDS).describe('Layout family — picks the block roster + structure'),
  primary: z
    .string()
    .regex(/^#[0-9a-fA-F]{6}$/)
    .describe('Primary color hex (e.g. "#1e3a5f"). Used for headings + name in inline mode.'),
  accent: z
    .string()
    .regex(/^#[0-9a-fA-F]{6}$/)
    .describe('Accent color hex. Used for bullets, dot-line decoration, pill backgrounds.'),
  nameAr: z.string().min(1).max(60).describe('Short Arabic display name, e.g. "تقني حديث"'),
  nameEn: z.string().min(1).max(60).describe('Short English display name, e.g. "Modern Tech"'),
  rationale: z
    .string()
    .min(10)
    .max(200)
    .describe('One sentence justifying why this combo fits the brief'),
  // ── Optional design overrides (C3). Omit any of them to inherit from the
  // base preset + mood. The client runs the same hygiene pipeline either way
  // (contrast guard, decoration harmonize, layout-aware block routing), so a
  // bold LLM choice can never ship a broken render.
  layout: z
    .enum(WIZARD_LAYOUTS)
    .optional()
    .describe('Optional page layout override. Omit to keep the base preset layout.'),
  density: z
    .enum(WIZARD_DENSITIES)
    .optional()
    .describe('Optional spacing density override (compact fits more; spacious breathes).'),
  headerShape: z
    .enum(WIZARD_HEADER_SHAPES)
    .optional()
    .describe('Optional top-of-page decoration: flat (none), wave, or curve.'),
  sectionTitleStyle: z
    .enum(WIZARD_TITLE_STYLES)
    .optional()
    .describe('Optional section-title treatment (underline/pill/dot-line/bar/full-bar/plain).'),
  bulletShape: z
    .enum(WIZARD_BULLET_SHAPES)
    .optional()
    .describe('Optional list bullet glyph (disc/square/dash).'),
  nameStyle: z
    .enum(WIZARD_NAME_STYLES)
    .optional()
    .describe('Optional name treatment: inline (quiet) or block-accent (big colored name).'),
});

const GenerateRecipeOutputSchema = z.object({
  picks: z.array(RecipePickSchema).min(1).max(3),
});

export type GenerateRecipeOutput = z.infer<typeof GenerateRecipeOutputSchema>;

const prompt = ai.definePrompt({
  name: 'cvV2GenerateRecipe',
  model: 'googleai/gemini-2.0-flash',
  input: { schema: GenerateRecipeInputSchema },
  output: { schema: GenerateRecipeOutputSchema },
  config: { temperature: 0.7 }, // some variety across variations
  prompt: `You are designing CV templates for a Saudi/GCC bilingual market. The admin
gave a brief; produce {{count}} template variations.

BRIEF
- Target role: {{targetRole}}
- Industry: {{industry}}
- Vibe: {{vibe}}
{{#if colorHints}}- Color hints: {{colorHints}}{{/if}}

For each variation:

1. Pick a MOOD from this exact list (bold / creative / corporate / elegant /
   soft / tech / formal / minimal). The mood bundles typography + layout
   intent + decoration density.

2. Pick a BASE_PRESET_ID from this list:
   classic-professional, modern-two-column, executive, tech-startup,
   saudi-formal, academic, creative, creative-modern, executive-bars,
   rose-soft, side-stripe-blue, minimal-pro, eu-format, trio-corporate,
   portfolio-grid, split-magazine, monaco-elite, canadian-clean,
   bilingual-diplomat, editorial-gazette, night-onyx

   Match the layout family to the vibe:
   - government/formal → saudi-formal or classic-professional
   - tech/startup → tech-startup or creative-modern
   - executive/leadership → executive or executive-bars
   - design/creative → creative or creative-modern or rose-soft
   - academic → academic
   - photographers/architects → side-stripe-blue
   - consultant/senior → minimal-pro
   - international → eu-format
   - dense, many-sections, consultant/manager → trio-corporate (three-column)
   - designer/product with a visual brand → portfolio-grid (2×2 card grid)
   - editor/journalist/communications → split-magazine (three-column editorial)
   - luxury/hospitality/premium personal brand → monaco-elite (2×2 grid, black & gold)
   - Canadian market / maximum ATS safety → canadian-clean (plain single column)
   - bilingual AR+EN required / government / NGO → bilingual-diplomat (AR+EN side-by-side)
   - editorial/journalism/newspaper feel → editorial-gazette (three-column serif)
   - dark luxury / standout executive brand → night-onyx (dark canvas, gold)

3. Pick a PRIMARY hex color matching the industry. Avoid pure red/yellow.
   Government → deep navy or saudi green. Tech → deep teal or slate.
   Creative → wine/rose/purple. Sales → warm coral. Healthcare → calm
   teal. Legal → forest green or wine.

4. Pick an ACCENT hex that contrasts with PRIMARY but reads on white.

5. Give the variation a SHORT Arabic + English name (max 6 words each).

6. Provide a one-sentence rationale.

7. OPTIONAL design overrides — use them when the brief calls for a specific
   structure or treatment; omit them to inherit the preset + mood defaults:
   - layout: single-column | sidebar-left | sidebar-right | two-column-equal |
     three-column | grid-4. E.g. "dense, many short sections" → three-column;
     "maximum ATS safety" → single-column; "visual portfolio" → grid-4.
   - density: compact (lots of content) | comfortable | spacious (senior,
     short CV that should breathe).
   - headerShape: flat | wave (playful/creative) | curve (soft/elegant).
   - sectionTitleStyle: underline | pill (friendly) | dot-line (modern) |
     bar (corporate) | full-bar (bold executive) | plain (minimal).
   - bulletShape: disc | square (technical/edgy) | dash (editorial).
   - nameStyle: inline | block-accent (big colored name — creative/executive).
   Keep the combination coherent: e.g. formal government briefs should NOT get
   wave headers or pill titles; creative briefs benefit from them.

Make the {{count}} variations meaningfully different from each other —
vary the mood across them, and vary at least one structural choice
(layout or density or title style) between variations when it fits the brief.
Don't return 3 near-identical results.`,
});

const cvV2GenerateRecipeFlow = ai.defineFlow(
  {
    name: 'cvV2GenerateRecipe',
    inputSchema: GenerateRecipeInputSchema,
    outputSchema: GenerateRecipeOutputSchema,
  },
  async (input) => {
    return runStructuredPrompt(prompt, input, GenerateRecipeOutputSchema, {
      operation: 'cv-v2-recipe',
      // The wizard wants VARIETY across the 3 variations. temperature:0.7 lives
      // on the definePrompt config, but the gateway's cross-provider fallback
      // (NVIDIA/Groq/OpenCode) ignores that and defaults to 0.3 — so on any
      // non-Gemini provider the variations converged. Thread it explicitly so
      // every provider gets the intended creativity.
      temperature: 0.7,
    });
  },
);

export async function cvV2GenerateRecipe(
  input: GenerateRecipeInput,
): Promise<GenerateRecipeOutput> {
  return await cvV2GenerateRecipeFlow(input);
}
