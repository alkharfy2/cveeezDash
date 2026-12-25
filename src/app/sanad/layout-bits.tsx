import type { ReactNode } from 'react';

/** Shared shell for the public pages served at sanad.cveeez.net (static, no data). */
export function PublicShell({ children }: { children: ReactNode }) {
  return (
    <div className="mx-auto w-full max-w-[760px] space-y-8 px-4 py-10 leading-relaxed sm:py-14">
      <header className="flex flex-wrap items-baseline justify-between gap-3 border-b pb-4">
        <a href="/" className="text-xl font-bold">Sanad by CVeeez · سند</a>
        <nav className="flex gap-4 text-sm">
          <a className="underline" href="/privacy">Privacy · الخصوصية</a>
          <a className="underline" href="/terms">Terms · الشروط</a>
        </nav>
      </header>
      {children}
      <footer className="border-t pt-4 text-xs text-muted-foreground">
        <p>Sanad is a service of CVeeez (cveeez.net), Egypt. · سند خدمة من CVeeez، مصر.</p>
      </footer>
    </div>
  );
}

export function Section({ dir, title, id, children }: { dir: 'rtl' | 'ltr'; title: string; id?: string; children: ReactNode }) {
  return (
    <section id={id} dir={dir} lang={dir === 'rtl' ? 'ar' : 'en'} className={`space-y-3 ${dir === 'rtl' ? 'text-right' : 'text-left'}`}>
      <h2 className="text-lg font-semibold">{title}</h2>
      {children}
    </section>
  );
}

export const contactEmail = () => process.env.SANAD_CONTACT_EMAIL?.trim() || null;
