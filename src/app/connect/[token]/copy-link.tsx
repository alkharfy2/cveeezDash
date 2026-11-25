'use client';
import { useState } from 'react';

export function CopyLinkButton({ url }: { url: string }) {
  const [copied, setCopied] = useState(false);
  return (
    <button type="button" className="w-full rounded-md border px-5 py-3 font-semibold"
      onClick={() => { void navigator.clipboard?.writeText(url).then(() => setCopied(true), () => setCopied(false)); }}>
      {copied ? 'اتنسخ ✅ الصقه في المتصفح' : 'انسخ اللينك'}
    </button>
  );
}
