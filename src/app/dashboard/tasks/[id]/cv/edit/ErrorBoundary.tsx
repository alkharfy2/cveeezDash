'use client';

/**
 * Generic editor error boundary.
 *
 * Wraps individual panels (AI modals, live preview, etc.) so a render
 * failure inside one panel doesn't kill the whole editor. Shows a friendly
 * message + retry, and logs to PostHog so we can spot pattern failures.
 *
 * For development we also surface the stack inside a <details> so engineers
 * can dig. In production we hide it.
 */

import React from 'react';

interface Props {
  /** What component crashed — used in the UI message and analytics tag. */
  label: string;
  /** Optional language for the user-facing strings. */
  isAr?: boolean;
  children: React.ReactNode;
}

interface State {
  error: Error | null;
  resetKey: number;
}

export class ErrorBoundary extends React.Component<Props, State> {
  state: State = { error: null, resetKey: 0 };

  static getDerivedStateFromError(error: Error): Partial<State> {
    return { error };
  }

  componentDidCatch(error: Error, info: React.ErrorInfo) {
     
    console.error(`[ErrorBoundary:${this.props.label}]`, error, info);
    // Best-effort analytics — don't crash the boundary if posthog is missing.
    try {
      const w = window as unknown as { posthog?: { capture: (event: string, props: Record<string, unknown>) => void } };
      w.posthog?.capture?.('cv_v2_error_boundary', {
        label: this.props.label,
        message: error.message,
        stack: error.stack?.slice(0, 600),
      });
    } catch {
      // ignore
    }
  }

  private reset = () => {
    this.setState((s) => ({ error: null, resetKey: s.resetKey + 1 }));
  };

  render() {
    if (this.state.error) {
      const isAr = this.props.isAr ?? true;
      return (
        <div className="rounded-lg border border-red-200 bg-red-50 p-4 text-sm" dir={isAr ? 'rtl' : 'ltr'}>
          <p className="font-semibold text-red-800">
            {isAr ? '⚠ حصل خطأ في تحميل هذا الجزء' : '⚠ Something went wrong in this panel'}
          </p>
          <p className="mt-1 text-xs text-red-700">
            {isAr
              ? 'تقدر تجرّب تاني، أو تتجاهل وتكمل بياناتك في الباقي.'
              : 'You can retry, or keep working on the rest of the editor.'}
          </p>
          <button
            type="button"
            onClick={this.reset}
            className="mt-2 rounded border border-red-300 bg-white px-3 py-1 text-xs font-semibold text-red-700 hover:bg-red-100"
          >
            {isAr ? '↻ جرّب تاني' : '↻ Retry'}
          </button>
          {process.env.NODE_ENV !== 'production' && (
            <details className="mt-3 text-[11px] text-red-600">
              <summary className="cursor-pointer">Dev: stack trace</summary>
              <pre className="mt-1 max-h-40 overflow-auto whitespace-pre-wrap break-words rounded bg-red-100 p-2 font-mono text-[10px]">
                {this.state.error.message}
                {'\n\n'}
                {this.state.error.stack}
              </pre>
            </details>
          )}
        </div>
      );
    }
    return <React.Fragment key={this.state.resetKey}>{this.props.children}</React.Fragment>;
  }
}
