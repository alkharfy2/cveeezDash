/**
 * Converts a react-pdf/Yoga style object into a browser CSS style object.
 *
 * Why this exists: cveeez 2.0 renders every CV through ONE component tree
 * (CvDocument + render/blocks/*). That tree used @react-pdf primitives, which
 * cannot shape Arabic correctly (bug B — "محمد عبدالله" → "محمد عبححدالله")
 * and forced a flickering blob-iframe preview (bug C). We now render the SAME
 * tree as real DOM (browsers shape Arabic perfectly + no iframe) and print the
 * PDF from that same HTML via headless Chromium. This converter is the bridge
 * so the existing block code keeps working untouched.
 *
 * Geometry parity: react-pdf lengths are PostScript points (pt). We emit `pt`
 * units so an A4 page laid out in pt matches the old output closely.
 */

import type { CSSProperties } from 'react';
import type { Style } from '@react-pdf/types';

type AnyStyle = Record<string, unknown>;

/**
 * What the blocks pass: a react-pdf Style, a plain style record (directedStyle
 * widens enums to `string`), an array of those, or falsy. Kept loose on
 * purpose — the runtime converter handles arbitrary keys; over-narrowing here
 * just fights the existing block code for no safety benefit.
 */
type OneStyle = Style | Record<string, unknown>;
export type RNStyleInput =
  | OneStyle
  | Array<OneStyle | false | null | undefined>
  | false
  | null
  | undefined;

// Unitless in both react-pdf and CSS — never get a `pt` suffix.
const UNITLESS = new Set([
  'flex', 'flexGrow', 'flexShrink', 'opacity', 'zIndex', 'lineHeight',
  'fontWeight', 'aspectRatio', 'order', 'flexBasis',
]);

// Properties that are colors / enums / strings — passed through verbatim.
const PASSTHROUGH = new Set([
  'color', 'backgroundColor', 'borderColor', 'borderTopColor',
  'borderBottomColor', 'borderLeftColor', 'borderRightColor',
  'flexDirection', 'flexWrap', 'alignItems', 'alignSelf', 'alignContent',
  'justifyContent', 'position', 'display', 'textAlign', 'textDecoration',
  'textTransform', 'fontStyle', 'fontFamily', 'objectFit', 'overflow',
  'borderStyle', 'whiteSpace', 'direction', 'wordBreak', 'textOverflow',
  // CSS Fragmentation — used to stop the printed PDF from cutting a single
  // experience/education entry across two pages (the big white gaps the
  // user reported). Chromium honours the modern names AND the legacy
  // page-break-* aliases; we pass both through as-is.
  'breakInside', 'breakBefore', 'breakAfter',
  'pageBreakInside', 'pageBreakBefore', 'pageBreakAfter',
  // CSS Grid — required so the multi-column resume layout in
  // CvDocument can switch from flex (poor print pagination) to grid
  // (per-track pagination works correctly across pages). Strings
  // here so the en-quote / em-dash / fr units survive the
  // style-to-css pass without being treated as numeric lengths.
  'gridTemplate', 'gridTemplateColumns', 'gridTemplateRows',
  'gridTemplateAreas', 'gridAutoColumns', 'gridAutoRows',
  'gridAutoFlow', 'gridColumn', 'gridRow', 'gridArea',
  'gridColumnStart', 'gridColumnEnd', 'gridRowStart', 'gridRowEnd',
  // Page-level design (A3/A4): the design watermark is a rotated absolute
  // element, and a page-background image is a cover layer — these string values
  // must pass through verbatim (never be treated as pt lengths).
  'transform', 'transformOrigin',
  'backgroundImage', 'backgroundSize', 'backgroundPosition', 'backgroundRepeat',
]);

function len(v: unknown): string | number | undefined {
  if (v == null) return undefined;
  if (typeof v === 'number') return `${v}pt`;
  return v as string; // already '50%', '210mm', 'auto', etc.
}

/**
 * Expand react-pdf-only shorthands and normalise one [key,value] pair into
 * zero-or-more CSS pairs written onto `out`.
 */
function apply(out: AnyStyle, key: string, value: unknown) {
  if (value == null) return;

  switch (key) {
    case 'marginHorizontal':
      out.marginLeft = len(value); out.marginRight = len(value); return;
    case 'marginVertical':
      out.marginTop = len(value); out.marginBottom = len(value); return;
    case 'paddingHorizontal':
      out.paddingLeft = len(value); out.paddingRight = len(value); return;
    case 'paddingVertical':
      out.paddingTop = len(value); out.paddingBottom = len(value); return;
    case 'gap':
    case 'rowGap':
    case 'columnGap':
      out[key] = len(value); return;
    // react-pdf logical box props → CSS logical properties so they resolve
    // against the element's writing direction (RTL-correct). Previously these
    // fell through to `out.marginStart = '8pt'` which is not valid CSS and was
    // dropped — e.g. the section title bar/pill 8pt gutter silently vanished.
    case 'marginStart':
      out.marginInlineStart = len(value); return;
    case 'marginEnd':
      out.marginInlineEnd = len(value); return;
    case 'paddingStart':
      out.paddingInlineStart = len(value); return;
    case 'paddingEnd':
      out.paddingInlineEnd = len(value); return;
    default:
      break;
  }

  if (PASSTHROUGH.has(key)) { out[key] = value; return; }
  if (UNITLESS.has(key)) { out[key] = value; return; }

  // Everything else is treated as a length (margins, paddings, width, height,
  // top/left, fontSize, borderRadius, border*Width, flexBasis-as-number…).
  out[key] = len(value);
}

/**
 * Flatten react-pdf's `style={[a, b, false, c]}` array form too.
 */
export function rnStyleToCss(style: RNStyleInput): CSSProperties {
  if (!style) return {};
  const merged: AnyStyle = {};
  const list = (Array.isArray(style) ? style : [style]) as Array<
    Record<string, unknown> | false | null | undefined
  >;
  for (const s of list) {
    if (!s || typeof s !== 'object') continue;
    for (const [k, v] of Object.entries(s)) apply(merged, k, v);
  }

  // react-pdf/Yoga defaults that differ from CSS:
  //  - a border*Width with no border*Style still draws (Yoga default solid),
  //    CSS would hide it (style:none). Force solid when a width is present.
  const hasBorderWidth =
    'borderWidth' in merged || 'borderTopWidth' in merged ||
    'borderBottomWidth' in merged || 'borderLeftWidth' in merged ||
    'borderRightWidth' in merged;
  if (hasBorderWidth && merged.borderStyle == null) merged.borderStyle = 'solid';

  return merged as CSSProperties;
}
