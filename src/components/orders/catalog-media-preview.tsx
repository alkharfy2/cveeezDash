import React from 'react';
import { FileText } from 'lucide-react';
import type { MediaLibraryItem } from '@/lib/media-library';

export function CatalogMediaPreview({ item }: { item: MediaLibraryItem }) {
  return <a href={item.r2Url} target="_blank" rel="noreferrer">{item.mimeType?.startsWith('image/')
    ? <img src={item.r2Url} alt={item.name} className="w-full h-28 object-cover" />
    : <span aria-label={item.name} className="flex h-28 items-center justify-center"><FileText aria-hidden="true" /></span>}</a>;
}

