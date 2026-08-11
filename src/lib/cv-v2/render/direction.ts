/**
 * RTL direction helpers for @react-pdf/renderer.
 *
 * react-pdf does NOT support `dir="rtl"` natively (open issue since 2021). To render
 * Arabic correctly we must explicitly flip flexDirection, textAlign, and L/R margins
 * per-element. This helper centralises the flip logic so every block applies it
 * identically.
 *
 * RULE: every block must wrap its layout-affecting styles in `directedStyle(language, ...)`.
 * Body text styles (font, color) don't need it.
 */

import type { Style } from '@react-pdf/types';

/**
 * Mirror a Style object for RTL rendering.
 * - `flexDirection: 'row'` ↔ `'row-reverse'`
 * - `textAlign: 'left'` ↔ `'right'`
 * - `paddingLeft` ↔ `paddingRight`, `marginLeft` ↔ `marginRight`
 *
 * For Arabic without explicit textAlign, defaults to 'right'.
 */
export function directedStyle(language: 'ar' | 'en', style: Style = {}): Style {
  if (language === 'en') return style;

  const result: Style = { ...style };

  // flexDirection flip
  if (style.flexDirection === 'row') result.flexDirection = 'row-reverse';
  else if (style.flexDirection === 'row-reverse') result.flexDirection = 'row';

  // textAlign flip (+ default to right for Arabic)
  if (style.textAlign === 'left') result.textAlign = 'right';
  else if (style.textAlign === 'right') result.textAlign = 'left';
  else if (style.textAlign === undefined) result.textAlign = 'right';

  // padding L/R swap (only if at least one was specified)
  if ('paddingLeft' in style || 'paddingRight' in style) {
    result.paddingLeft = style.paddingRight;
    result.paddingRight = style.paddingLeft;
  }

  // margin L/R swap
  if ('marginLeft' in style || 'marginRight' in style) {
    result.marginLeft = style.marginRight;
    result.marginRight = style.marginLeft;
  }

  return result;
}

/**
 * Resolve a logical block alignment to a physical CSS textAlign for the given
 * language. Must be applied EXPLICITLY at each consumer: directedStyle stamps
 * textAlign:'right' on Arabic whenever it's unset, so container inheritance
 * can't carry alignment.
 *   start  → left (en) / right (ar)
 *   end    → right (en) / left (ar)
 *   center → center (both)
 *   (undefined align) → undefined (caller keeps its own default)
 */
export function resolveAlign(
  language: 'ar' | 'en',
  align: 'start' | 'center' | 'end' | undefined,
): 'left' | 'right' | 'center' | undefined {
  if (!align) return undefined;
  if (align === 'center') return 'center';
  const isStart = align === 'start';
  if (language === 'ar') return isStart ? 'right' : 'left';
  return isStart ? 'left' : 'right';
}
