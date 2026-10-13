'use client';
import { useState, type ReactNode, type SelectHTMLAttributes } from 'react';
import { Button } from '@/components/ui/button';
import { cn } from '@/lib/utils';

/** Native select styled like <Input>: unstyled selects render as white boxes in dark mode. */
export function NativeSelect({ className, ...props }: SelectHTMLAttributes<HTMLSelectElement>) {
  return <select {...props} className={cn('flex h-11 w-full rounded-md border border-input bg-background px-3 py-2 text-base text-foreground md:text-sm disabled:cursor-not-allowed disabled:opacity-50', className)} />;
}

export function Field({ label, hint, children, className }: { label: ReactNode; hint?: ReactNode; children: ReactNode; className?: string }) {
  return <label className={cn('block space-y-1 text-sm', className)}>
    <span className="font-medium">{label}</span>
    {children}
    {hint && <span className="block text-xs text-text-muted">{hint}</span>}
  </label>;
}

/** Picks one of the model's own photos (its catalog folder) — no new upload. */
export function PhotoPicker({ value, photos, onChange, label, disabled }: { value?: string; photos: string[]; onChange: (url: string) => void; label: string; disabled?: boolean }) {
  const [open, setOpen] = useState(false);
  return <div className="space-y-2">
    <div className="flex flex-wrap items-center gap-2">
      {value ? <img src={value} alt={label} className="h-14 w-14 rounded-md border border-border object-cover" /> : <span className="flex h-14 w-14 items-center justify-center rounded-md border border-dashed border-border text-xs text-text-muted">بدون</span>}
      <Button type="button" size="sm" variant="outline" disabled={disabled || !photos.length} onClick={() => setOpen(v => !v)}>{open ? 'إغلاق' : 'اختيار صورة'}</Button>
      {value && <Button type="button" size="sm" variant="ghost" disabled={disabled} onClick={() => onChange('')}>إزالة</Button>}
      {!photos.length && <span className="text-xs text-text-muted">ارفع صور الموديل من «إدارة الصور» الأول</span>}
    </div>
    {open && <div className="grid grid-cols-5 gap-2 sm:grid-cols-6">
      {photos.map(url => <button type="button" key={url} disabled={disabled} onClick={() => { onChange(url); setOpen(false); }}
        className={cn('aspect-square overflow-hidden rounded-md border-2', url === value ? 'border-primary' : 'border-transparent')}>
        <img src={url} alt="" className="h-full w-full object-cover" />
      </button>)}
    </div>}
  </div>;
}
