'use client';

import { createContext, useContext, useState, useEffect, useCallback, type ReactNode } from 'react';
import { QuickCreateModal } from '@/components/tasks/QuickCreateModal';
import { useUser } from '@/firebase';
import { canOpen } from '@/lib/access/routes';

export interface QuickCreatePrefill {
  clientName?: string;
  clientPhone?: string;
  expectedAmount?: number;
  serviceType?: string;
}

interface QuickCreateContextValue {
  openQuickCreate: (prefill?: QuickCreatePrefill) => void;
  /** Role allows it and «إنشاء المهام» wasn't taken away — the buttons that open it hide otherwise. */
  canCreate: boolean;
}

const QuickCreateContext = createContext<QuickCreateContextValue>({
  openQuickCreate: () => {},
  canCreate: false,
});

export const useQuickCreate = () => useContext(QuickCreateContext);

export function QuickCreateProvider({ children }: { children: ReactNode }) {
  const [open, setOpen] = useState(false);
  const [prefillData, setPrefillData] = useState<QuickCreatePrefill | undefined>();
  const { user } = useUser();

  const canCreate = !!user && canOpen(user, 'tasks.create');

  const openQuickCreate = useCallback((prefill?: QuickCreatePrefill) => {
    if (canCreate) {
      setPrefillData(prefill);
      setOpen(true);
    }
  }, [canCreate]);

  const handleOpenChange = useCallback((val: boolean) => {
    setOpen(val);
    if (!val) setPrefillData(undefined);
  }, []);

  // Keyboard shortcut: Ctrl+Shift+N (Cmd+Shift+N on Mac)
  useEffect(() => {
    if (!canCreate) return;

    const handleKeyDown = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.shiftKey && e.key === 'N') {
        e.preventDefault();
        setOpen(true);
      }
    };

    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [canCreate]);

  return (
    <QuickCreateContext.Provider value={{ openQuickCreate, canCreate }}>
      {children}
      {canCreate && <QuickCreateModal open={open} onOpenChange={handleOpenChange} prefill={prefillData} />}
    </QuickCreateContext.Provider>
  );
}
