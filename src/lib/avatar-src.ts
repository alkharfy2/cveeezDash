export function safeAvatarSrc(src: string | undefined): string | undefined {
  if (!src || src !== src.trim()) return undefined;
  if (/^(https:|data:|blob:)/i.test(src)) return src;
  return src.startsWith('/') && !src.startsWith('//') && !/[\u0000-\u001f\u007f\\]/.test(src) ? src : undefined;
}
