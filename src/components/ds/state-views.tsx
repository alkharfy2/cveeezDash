import type { ReactNode } from 'react';

/** Shared request states; retained rows stay visible during refreshes. */
export function StateViews({ loading, error, children }: { loading?: boolean; error?: string; children?: ReactNode }) {
  return <>{loading && <p role="status" className="p-4 text-text-muted">جاري التحميل…</p>}{error && <p role="alert" className="text-danger">{error}</p>}{children}</>;
}
