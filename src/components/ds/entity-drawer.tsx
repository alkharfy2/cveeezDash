'use client';
import type { ReactNode } from 'react';
import { Sheet, SheetContent, SheetHeader, SheetTitle, SheetDescription } from '@/components/ui/sheet';
export function EntityDrawer({ open, onOpenChange, title, description = 'مؤشرات الدورة والتطور الأسبوعي', children }: { open: boolean; onOpenChange: (open: boolean) => void; title: string; description?: ReactNode; children: ReactNode }) {
  return <Sheet open={open} onOpenChange={onOpenChange}><SheetContent dir="rtl" className="w-full overflow-y-auto bg-background text-text sm:max-w-2xl">
    <SheetHeader className="pr-16 text-start sm:text-start"><SheetTitle className="text-xl">{title}</SheetTitle><SheetDescription>{description}</SheetDescription></SheetHeader>
    <div className="mt-4 space-y-4">{children}</div>
  </SheetContent></Sheet>;
}
