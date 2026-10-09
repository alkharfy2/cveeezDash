import type { CSSProperties } from 'react';

/** Brand accents only; never replaces shared theme tokens. */
export function getBrandStyles(hex: string): CSSProperties {
  const match = /^#?([0-9a-f]{3}|[0-9a-f]{6})$/i.exec(hex);
  if (!match) {
    throw new Error('Invalid brand hex color');
  }
  const digits = match[1].length === 3 ? match[1].split('').map(c => c + c).join('') : match[1];
  const [r, g, b] = [0, 2, 4].map(i => parseInt(digits.slice(i, i + 2), 16) / 255);
  const max = Math.max(r, g, b);
  const min = Math.min(r, g, b);
  const delta = max - min;
  const lightness = (max + min) / 2;
  const saturation = delta === 0 ? 0 : delta / (1 - Math.abs(2 * lightness - 1));
  const hue = delta === 0 ? 0 : ((max === r ? (g - b) / delta : max === g ? (b - r) / delta + 2 : (r - g) / delta + 4) * 60 + 360) % 360;
  const hsl = (l: number) => hue.toFixed(1) + ' ' + (saturation * 100).toFixed(1) + '% ' + l.toFixed(1) + '%';
  return { '--brand': hsl(lightness * 100), '--brand-light': hsl(92), '--brand-dark': hsl(20), '--brand-surface': hsl(92) } as CSSProperties;
}
