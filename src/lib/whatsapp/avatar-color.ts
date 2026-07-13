import { CHANNELS, type WhatsAppChannel } from '@/lib/channel-config';

// Deterministic, brand-aware avatar colors. The AVATAR BACKGROUND is a solid color
// derived from the conversation's brand/channel HUE (so it reads as "this brand") with a
// per-contact hue-jitter + lightness shift, so every number gets its OWN distinct shade
// within the brand family — like WhatsApp/Gmail contact colors, but on-brand.
//
// We emit an inline `hsl()` (not a Tailwind class): per-contact colors can't be enumerated
// as static classes, and inline styles are never purged. Initials are always white on a
// mid-dark saturated fill → readable in BOTH themes.

function hexToHsl(hex: string): { h: number; s: number; l: number } {
  const m = /^#?([a-f\d]{2})([a-f\d]{2})([a-f\d]{2})$/i.exec((hex || '').trim());
  if (!m) return { h: 215, s: 15, l: 45 };
  const r = parseInt(m[1], 16) / 255, g = parseInt(m[2], 16) / 255, b = parseInt(m[3], 16) / 255;
  const max = Math.max(r, g, b), min = Math.min(r, g, b), d = max - min;
  const l = (max + min) / 2;
  const s = d === 0 ? 0 : d / (1 - Math.abs(2 * l - 1));
  let h = 0;
  if (d !== 0) {
    switch (max) {
      case r: h = ((g - b) / d) % 6; break;
      case g: h = (b - r) / d + 2; break;
      default: h = (r - g) / d + 4; break;
    }
    h *= 60;
    if (h < 0) h += 360;
  }
  return { h, s: s * 100, l: l * 100 };
}

// FNV-1a — stable across sessions/devices so a contact keeps the same color everywhere.
function hashSeed(str: string): number {
  let h = 2166136261;
  for (let i = 0; i < str.length; i++) {
    h ^= str.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
}

/**
 * @param brandColor  the gateway brand color (preferred), else null
 * @param channel     the conversation channel (for the official-channel fallback color)
 * @param seed        stable per-contact key (phone > name > id)
 */
export function avatarColor(opts: {
  brandColor?: string | null;
  channel?: WhatsAppChannel | null;
  seed: string;
}): { backgroundColor: string; color: string } {
  const base = opts.brandColor || (opts.channel ? CHANNELS[opts.channel]?.color : null) || '#64748B';
  const { h, s } = hexToHsl(base);
  const k = hashSeed(opts.seed || 'x');
  const hue = (h + ((k % 26) - 13) + 360) % 360;        // ±13° jitter → distinct per contact
  const sat = Math.min(80, Math.max(48, s || 55));      // stay colorful even for muted bases
  const light = 34 + ((k >>> 5) % 12);                  // 34–45% → white initials stay ≥ ~3.5:1
  return { backgroundColor: `hsl(${hue}deg ${sat}% ${light}%)`, color: '#ffffff' };
}
