'use client';

import React, { Component, ReactNode } from 'react';
import { AlertTriangle, RefreshCw, Home } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { apiFetch } from '@/lib/api-client';
import { isChunkLoadError } from '@/lib/errors/chunk-load';

const reportedMessages = new Set<string>();

interface Props {
  children: ReactNode;
  fallback?: ReactNode;
}

interface State {
  hasError: boolean;
  error: Error | null;
  errorInfo: React.ErrorInfo | null;
  reloading: boolean;
}

export class ErrorBoundary extends Component<Props, State> {
  constructor(props: Props) {
    super(props);
    this.state = {
      hasError: false,
      error: null,
      errorInfo: null,
      reloading: false,
    };
  }

  static getDerivedStateFromError(error: Error): State {
    return {
      hasError: true,
      error,
      errorInfo: null,
      reloading: false,
    };
  }

  componentDidCatch(error: Error, errorInfo: React.ErrorInfo) {
    console.error('Error Boundary caught an error:', error, errorInfo);
    this.setState({
      error,
      errorInfo,
    });

    const chunk = isChunkLoadError(error);
    try {
      if (!reportedMessages.has(error.message)) {
        reportedMessages.add(error.message);
        void apiFetch('/api/client-errors', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          keepalive: true,
          body: JSON.stringify({
            message: error.message.slice(0, 500),
            name: error.name.slice(0, 80),
            stack: (error.stack || '').slice(0, 2000),
            componentStack: (errorInfo.componentStack || '').slice(0, 2000),
            path: window.location.pathname,
            chunk,
          }),
        }).catch(() => {});
      }
    } catch {
      // Reporting must never interfere with the fallback or recovery.
    }

    if (chunk) {
      try {
        const key = 'cveeez-chunk-reload-at';
        const previous = window.sessionStorage.getItem(key);
        const at = Date.now();
        if (previous !== null && !(at - Number(previous) > 30_000)) return;
        window.sessionStorage.setItem(key, String(at));
        this.setState({ reloading: true }, () => {
          try {
            window.location.reload();
          } catch {
            this.setState({ reloading: false });
          }
        });
      } catch {
        // Storage unavailable: show the normal fallback without reloading.
      }
    }
  }

  handleReset = () => {
    this.setState({
      hasError: false,
      error: null,
      errorInfo: null,
      reloading: false,
    });
  };

  handleReload = () => {
    window.location.reload();
  };

  handleGoHome = () => {
    window.location.href = '/dashboard';
  };

  render() {
    if (this.state.hasError) {
      if (this.state.reloading) {
        return <p className="p-4 text-center text-sm" role="status">جاري تحميل النسخة الجديدة…</p>;
      }
      if (this.props.fallback) {
        return this.props.fallback;
      }

      return (
        <div className="min-h-screen flex items-center justify-center p-4 bg-gradient-to-br from-red-50 to-orange-50 dark:from-gray-900 dark:to-gray-800">
          <Card className="w-full max-w-2xl shadow-2xl">
            <CardHeader className="text-center">
              <div className="mx-auto w-16 h-16 bg-gradient-to-br from-red-500 to-orange-500 rounded-full flex items-center justify-center mb-4">
                <AlertTriangle className="w-8 h-8 text-white" />
              </div>
              <CardTitle className="text-2xl sm:text-3xl font-bold text-red-600 dark:text-red-400">
                عذراً، حدث خطأ غير متوقع!
              </CardTitle>
              <CardDescription className="text-lg mt-2">
                نعتذر عن الإزعاج. حدث خطأ أثناء تحميل هذه الصفحة.
              </CardDescription>
            </CardHeader>

            <CardContent className="space-y-6">
              {this.state.error && (
                <details className="text-sm">
                  <summary className="cursor-pointer">تفاصيل للدعم الفني</summary>
                  <p dir="ltr" className="mt-2 font-mono text-xs whitespace-pre-wrap break-words">
                    {`${this.state.error.name}: ${this.state.error.message}`.slice(0, 300)}
                  </p>
                </details>
              )}

              {/* User-friendly message */}
              <div className="bg-blue-50 dark:bg-blue-950 border border-blue-200 dark:border-blue-800 rounded-lg p-4">
                <h3 className="font-semibold text-blue-800 dark:text-blue-200 mb-2">
                  ماذا يمكنك فعله؟
                </h3>
                <ul className="text-sm text-blue-700 dark:text-blue-300 space-y-2 list-disc list-inside">
                  <li>حاول تحديث الصفحة باستخدام الزر أدناه</li>
                  <li>إذا استمرت المشكلة، ارجع إلى الصفحة الرئيسية</li>
                  <li>تحقق من اتصالك بالإنترنت</li>
                  <li>امسح ذاكرة التخزين المؤقت للمتصفح (Cache)</li>
                  <li>إذا استمرت المشكلة، تواصل مع الدعم الفني</li>
                </ul>
              </div>

              {/* Action Buttons */}
              <div className="flex flex-col sm:flex-row gap-3">
                <Button
                  onClick={this.handleReload}
                  className="flex-1 bg-gradient-to-r from-blue-600 to-purple-600 hover:from-blue-700 hover:to-purple-700"
                >
                  <RefreshCw className="mr-2 h-4 w-4" />
                  تحديث الصفحة
                </Button>
                <Button
                  onClick={this.handleGoHome}
                  variant="outline"
                  className="flex-1"
                >
                  <Home className="mr-2 h-4 w-4" />
                  العودة للرئيسية
                </Button>
              </div>

              {/* Reset Button (Development) */}
              {process.env.NODE_ENV === 'development' && (
                <Button
                  onClick={this.handleReset}
                  variant="ghost"
                  className="w-full text-gray-500"
                  size="sm"
                >
                  إعادة تعيين Error Boundary (Dev Only)
                </Button>
              )}
            </CardContent>
          </Card>
        </div>
      );
    }

    return this.props.children;
  }
}
