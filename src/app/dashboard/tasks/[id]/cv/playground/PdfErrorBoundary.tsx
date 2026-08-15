'use client';

/**
 * Error boundary that wraps the react-pdf PDFViewer.
 *
 * Without this, a font-load failure or render exception inside react-pdf
 * produces a blank white area with zero feedback. With this, we show a
 * user-friendly message + retry, and stash the technical detail inside
 * <details> for engineers.
 */

import React from 'react';

interface State {
  error: Error | null;
  resetKey: number;
}

export class PdfErrorBoundary extends React.Component<
  { children: React.ReactNode },
  State
> {
  state: State = { error: null, resetKey: 0 };

  static getDerivedStateFromError(error: Error): Partial<State> {
    return { error };
  }

  componentDidCatch(error: Error, info: React.ErrorInfo) {
     
    console.error('[PdfErrorBoundary] react-pdf threw:', error, info);
  }

  private reset = () => {
    this.setState((s) => ({ error: null, resetKey: s.resetKey + 1 }));
  };

  render() {
    if (this.state.error) {
      return (
        <div className="flex h-full w-full flex-col items-center justify-center gap-3 bg-gray-50 p-6 text-center">
          <div className="flex h-12 w-12 items-center justify-center rounded-full bg-red-100 text-2xl">
            ⚠
          </div>
          <h2 className="text-base font-bold text-gray-900">
            تعذّر عرض الـ PDF — Couldn't render PDF
          </h2>
          <p className="max-w-sm text-xs text-gray-600">
            في الغالب الـ fonts لسه بتتحمّل، أو حصلت مشكلة وقتية. جرّب تاني بعد ثانيتين.
          </p>
          <button
            type="button"
            onClick={this.reset}
            className="rounded border border-cvteal-300 bg-cvteal-50 px-4 py-1.5 text-sm font-semibold text-cvteal-700 hover:bg-cvteal-100"
          >
            ↻ Retry
          </button>
          {process.env.NODE_ENV !== 'production' && (
            <details className="mt-2 max-w-md text-start text-[11px] text-gray-500">
              <summary className="cursor-pointer">Dev: stack trace</summary>
              <pre className="mt-1 max-h-40 overflow-auto whitespace-pre-wrap wrap-break-word rounded bg-red-50 p-2 font-mono text-[10px] text-red-900">
                {this.state.error.message}
                {'\n\n'}
                {this.state.error.stack}
              </pre>
            </details>
          )}
        </div>
      );
    }
    return (
      <React.Fragment key={this.state.resetKey}>
        {this.props.children}
      </React.Fragment>
    );
  }
}
