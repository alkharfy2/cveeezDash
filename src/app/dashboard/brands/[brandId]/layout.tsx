'use client';
import { Suspense, type ReactNode } from 'react';
import Link from 'next/link';
import { useParams, usePathname, useSearchParams } from 'next/navigation';
import { useUser } from '@/firebase';
import { StatusBadge } from '@/components/ds';
import { resolveRegistryBrand } from '@/lib/brands/registry';
import { useBrandRegistry } from '@/lib/brands/use-brand-registry';

const tabs = [
  ['', 'نظرة عامة'], ['settings', 'الأساسيات'], ['channels', 'الأرقام والفريق'],
  ['catalog', 'الكتالوج والمخزون'], ['ai', 'الذكاء الاصطناعي'], ['follow-up', 'المتابعة والعروض'],
  ['campaigns', 'الحملات'], ['ads', 'الإعلانات'], ['audiences', 'الاستبعاد'],
] as const;
const steps = tabs.slice(1, 7);
function SetupWalkthrough({ base }: { base: string }) {
  const search = useSearchParams();
  const pathname = usePathname();
  if (search.get('setup') !== '1') return null;
  const index = steps.findIndex(([slug]) => pathname === base + '/' + slug);
  if (index < 0) return null;
  return <aside className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-border bg-surface p-3 text-sm">
    <p>إعداد البراند الجديد — الخطوة {index + 1} من 6: {steps[index][1]}</p>
    <div className="flex gap-4 text-primary">
      {index > 0 && <Link href={base + '/' + steps[index - 1][0] + '?setup=1'}>السابق</Link>}
      {index < steps.length - 1 ? <Link href={base + '/' + steps[index + 1][0] + '?setup=1'}>التالي</Link> : <Link href={base}>خلّصت الإعداد</Link>}
    </div>
  </aside>;
}
export default function BrandLayout({ children }: { children: ReactNode }) {
  const { brandId } = useParams<{ brandId: string }>();
  const brand = resolveRegistryBrand(brandId, useBrandRegistry());
  const { user } = useUser();
  const pathname = usePathname();
  const base = '/dashboard/brands/' + encodeURIComponent(brandId);
  return <main dir="rtl" className="mx-auto max-w-6xl space-y-5 p-4 text-start text-text sm:p-6">
    <header className="flex flex-wrap items-center gap-3">
      <span aria-hidden className="h-3 w-3 shrink-0 rounded-full" style={{ backgroundColor: brand.color }} />
      <h1 className="min-w-0 break-words text-xl font-bold">{brand.label}</h1>
      <StatusBadge label={brand.status === 'stopped' ? 'موقوف' : 'نشط'} variant={brand.status === 'stopped' ? 'warning' : 'success'} />
      <span className="rounded-full border border-border px-2 py-1 text-xs">{brand.kind === 'product' ? 'منتج' : 'خدمة'}</span>
      <Link className="text-sm text-primary underline" href="/dashboard/brands">كل البراندات</Link>
    </header>
    {user?.role === 'admin' && <>
      <nav aria-label="إعدادات البراند" className="flex max-w-full flex-nowrap gap-2 overflow-x-auto border-b border-border pb-2">
        {tabs.map(([slug, label]) => { const href = base + (slug ? '/' + slug : ''); const active = pathname === href; return <Link key={slug} href={href} aria-current={active ? 'page' : undefined} className={active ? 'shrink-0 whitespace-nowrap rounded-lg bg-primary px-3 py-2 text-sm text-primary-foreground' : 'shrink-0 whitespace-nowrap rounded-lg px-3 py-2 text-sm text-text-muted'}>{label}</Link>; })}
      </nav>
      <Suspense fallback={null}><SetupWalkthrough base={base} /></Suspense>
    </>}
    {children}
  </main>;
}
