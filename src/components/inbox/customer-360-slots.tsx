'use client';
import { createContext, useContext, useMemo, useState, type ReactNode } from 'react';

/**
 * Where the chat's conversation controls (AI, stage, sale, ownership) render on xl+.
 * «ملف العميل» owns two mount points — `card` while expanded, `rail` while folded — and the
 * chat panel portals its controls into whichever exists, so the handlers and state stay in
 * ChatPanel. Neither exists (panel hidden below 1280px) → the chat header keeps them.
 */
export interface Customer360Slots { card: HTMLElement | null; rail: HTMLElement | null }
interface SlotSetters { setCard: (el: HTMLElement | null) => void; setRail: (el: HTMLElement | null) => void }

const SlotsContext = createContext<Customer360Slots>({ card: null, rail: null });
const SettersContext = createContext<SlotSetters | null>(null);

export function Customer360SlotProvider({ children }: { children: ReactNode }) {
  const [card, setCard] = useState<HTMLElement | null>(null);
  const [rail, setRail] = useState<HTMLElement | null>(null);
  const setters = useMemo(() => ({ setCard, setRail }), []);
  const slots = useMemo(() => ({ card, rail }), [card, rail]);
  return <SettersContext.Provider value={setters}><SlotsContext.Provider value={slots}>{children}</SlotsContext.Provider></SettersContext.Provider>;
}

export const useCustomer360Slots = () => useContext(SlotsContext);
export const useCustomer360SlotSetters = () => useContext(SettersContext);
