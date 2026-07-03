import type { ReactNode } from 'react';

// Isolated shell for the Moderator Academy. Deliberately does NOT render the
// dashboard chrome or depend on Firebase auth — candidates authenticate via the
// separate academy cookie (see src/lib/academy/*).
export const metadata = {
  title: 'أكاديمية المودريتور — CVeeez',
  robots: { index: false, follow: false },
};

export default function AcademyLayout({ children }: { children: ReactNode }) {
  return (
    <div
      dir="rtl"
      className="min-h-screen bg-gradient-to-br from-emerald-50 via-white to-teal-100 dark:from-slate-950 dark:via-slate-950 dark:to-slate-900 text-slate-900 dark:text-slate-100"
    >
      {children}
    </div>
  );
}
