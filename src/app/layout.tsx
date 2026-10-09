import type { Metadata, Viewport } from 'next';
import './globals.css';
import { Inter, Tajawal } from 'next/font/google';
import { cn } from '@/lib/utils';
import { Toaster } from '@/components/ui/toaster';
import { FirebaseClientProvider } from '@/firebase';
import { ThemeProvider } from '@/contexts/ThemeContext';
import { LanguageProvider } from '@/contexts/LanguageContext';

// Single font (Inter) for body + headlines — saves ~300KB vs adding Space_Grotesk
const fontBody = Inter({
  subsets: ['latin'],
  variable: '--font-body',
  display: 'swap',
});

// Arabic typeface — Inter ships only the `latin` subset, so Arabic used to fall
// back to thin Arial/system sans. Tajawal is a clean, highly legible Arabic font;
// it's slotted AFTER Inter in the font stack (tailwind.config + globals.css) so
// Latin/numbers stay in Inter and only Arabic glyphs render in Tajawal.
const fontArabic = Tajawal({
  subsets: ['arabic'],
  weight: ['400', '500', '700'],
  variable: '--font-arabic',
  display: 'swap',
});

export const metadata: Metadata = {
  title: 'Cveeez - نظام إدارة السير الذاتية',
  description: 'نظام شامل ومتكامل لإدارة طلبات السير الذاتية',
  manifest: '/manifest.json',
  appleWebApp: {
    capable: true,
    statusBarStyle: 'default',
    title: 'Cveeez',
  },
};

export const viewport: Viewport = {
  width: 'device-width',
  initialScale: 1,
  maximumScale: 5,
  userScalable: true,
  themeColor: '#000000',
  viewportFit: 'cover',
};

export default function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  return (
    <html lang="ar" dir="rtl" suppressHydrationWarning>
      <head>
        <script dangerouslySetInnerHTML={{ __html: "(function(){var t;try{t=localStorage.getItem('cveeez-theme')}catch(e){}var d=t==='dark'||(t!=='light'&&matchMedia('(prefers-color-scheme: dark)').matches);document.documentElement.classList.add(d?'dark':'light')})()" }} />

        <link rel="apple-touch-icon" href="/icons/icon-192x192.png" />
        <meta name="apple-mobile-web-app-capable" content="yes" />
        <meta name="apple-mobile-web-app-status-bar-style" content="default" />
        <meta name="apple-mobile-web-app-title" content="Cveeez" />
      </head>
      <body className={cn("font-body antialiased", fontBody.variable, fontArabic.variable)} style={{ ['--font-headline' as string]: 'var(--font-body)' }}>
        <LanguageProvider>
          <ThemeProvider>
            <FirebaseClientProvider>
              {children}
            </FirebaseClientProvider>
            <Toaster />
          </ThemeProvider>
        </LanguageProvider>
      </body>
    </html>
  );
}
