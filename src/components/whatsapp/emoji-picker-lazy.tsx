'use client';

import dynamic from 'next/dynamic';
import { useEffect, useState } from 'react';

const Picker = dynamic(() => import('@emoji-mart/react'), {
  ssr: false,
  loading: () => (
    <div className="w-[min(352px,calc(100vw-2rem))] h-[435px] flex items-center justify-center bg-white dark:bg-slate-900 rounded-lg shadow-lg border border-slate-200 dark:border-slate-700">
      <div className="text-sm text-muted-foreground">جارٍ تحميل الإيموجي…</div>
    </div>
  ),
});

interface LazyEmojiPickerProps {
  onSelect: (emoji: { native: string }) => void;
}

export function LazyEmojiPicker({ onSelect }: LazyEmojiPickerProps) {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const [emojiData, setEmojiData] = useState<any>(null);

  useEffect(() => {
    import('@emoji-mart/data').then((mod) => {
      setEmojiData(mod.default || mod);
    });
  }, []);

  if (!emojiData) {
    return (
      <div className="w-[min(352px,calc(100vw-2rem))] h-[435px] flex items-center justify-center bg-white dark:bg-slate-900 rounded-lg shadow-lg border border-slate-200 dark:border-slate-700">
        <div className="text-sm text-muted-foreground">جارٍ تحميل الإيموجي…</div>
      </div>
    );
  }

  return (
    <Picker
      data={emojiData}
      onEmojiSelect={onSelect}
      theme="light"
      locale="ar"
      previewPosition="none"
      skinTonePosition="search"
      maxFrequentRows={2}
      set="native"
    />
  );
}
