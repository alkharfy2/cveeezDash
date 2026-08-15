/**
 * Server layout for /cv-v2/editor — sets per-page metadata while letting the
 * actual editor stay a client component.
 */

import type { Metadata } from 'next';
import type { ReactNode } from 'react';

export const metadata: Metadata = {
  title: 'محرر السيرة الذاتية',
  description: 'محرر cveeez — حرر سيرتك الذاتية ثنائية اللغة مع أدوات الذكاء الاصطناعي.',
  alternates: { canonical: 'https://cveeez.net/cv-v2/editor' },
};

export default function EditorLayout({ children }: { children: ReactNode }) {
  return children;
}
