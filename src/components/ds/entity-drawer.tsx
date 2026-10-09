'use client';
import type { ReactNode } from 'react';
import { Sheet, SheetContent, SheetHeader, SheetTitle, SheetDescription } from '@/components/ui/sheet';
export function EntityDrawer({ open, onOpenChange, title, children }: { open: boolean; onOpenChange: (open: boolean) => void; title: string; children: ReactNode }) {
  return <Sheet open={open} onOpenChange={onOpenChange}><SheetContent dir="rtl" className="overflow-y-auto bg-surface text-text">
    <SheetHeader><SheetTitle>{title}</SheetTitle><SheetDescription>مؤشرات الدورة والتطور الأسبوعي</SheetDescription></SheetHeader>
    <div className="mt-4 space-y-4">{children}</div>
  </SheetContent></Sheet>;
}
