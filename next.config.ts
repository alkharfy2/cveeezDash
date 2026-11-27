import type { NextConfig } from 'next';
import withPWAInit from '@ducanh2912/next-pwa';

const withPWA = withPWAInit({
  dest: 'public',
  register: true,
  // next-pwa's navigation worker writes HTML directly to CacheStorage, ignoring no-store.
  // Keep runtime caching below, but disable that independent writer for signed bearer pages.
  cacheOnFrontEndNav: false,
  aggressiveFrontEndNavCaching: false,
  reloadOnOnline: true,
  disable: process.env.NODE_ENV === 'development',
  workboxOptions: {
    disableDevLogs: true,
    runtimeCaching: [
      {
        urlPattern: ({ url }: { request: Request; url: URL }) => url.pathname.startsWith('/api/sanad/'),
        handler: 'NetworkOnly',
      },
      {
        // Bearer pages (including RSC requests) must never enter the PWA's page cache.
        urlPattern: ({ url }: { request: Request; url: URL }) => url.pathname.startsWith('/s/'),
        handler: 'NetworkOnly',
      },
      // Don't cache API routes — always fresh
      {
        urlPattern: ({ url }: { request: Request; url: URL }) => url.pathname.startsWith('/api/'),
        handler: 'NetworkOnly',
      },
      // Firestore + Firebase Auth — never cache
      {
        urlPattern: /^https:\/\/(firestore|identitytoolkit|securetoken)\.googleapis\.com\/.*/i,
        handler: 'NetworkOnly',
      },
      {
        urlPattern: /^https:\/\/firebaseinstallations\.googleapis\.com\/.*/i,
        handler: 'NetworkOnly',
      },
      // Next.js static assets — long cache
      {
        urlPattern: /\/_next\/static\/.*/i,
        handler: 'CacheFirst',
        options: {
          cacheName: 'next-static',
          expiration: { maxEntries: 200, maxAgeSeconds: 30 * 24 * 60 * 60 },
        },
      },
      {
        urlPattern: /\/_next\/image\?url=.*/i,
        handler: 'StaleWhileRevalidate',
        options: {
          cacheName: 'next-images',
          expiration: { maxEntries: 100, maxAgeSeconds: 7 * 24 * 60 * 60 },
        },
      },
      // App icons / manifest / static images
      {
        urlPattern: /\.(?:png|jpg|jpeg|svg|gif|webp|ico)$/i,
        handler: 'StaleWhileRevalidate',
        options: {
          cacheName: 'images',
          expiration: { maxEntries: 100, maxAgeSeconds: 7 * 24 * 60 * 60 },
        },
      },
      // Fonts — long cache
      {
        urlPattern: /\.(?:eot|otf|ttc|ttf|woff|woff2|font.css)$/i,
        handler: 'CacheFirst',
        options: {
          cacheName: 'fonts',
          expiration: { maxEntries: 30, maxAgeSeconds: 365 * 24 * 60 * 60 },
        },
      },
      // CSS/JS not under _next/static
      {
        urlPattern: /\.(?:css|js)$/i,
        handler: 'StaleWhileRevalidate',
        options: {
          cacheName: 'static-resources',
          expiration: { maxEntries: 60, maxAgeSeconds: 24 * 60 * 60 },
        },
      },
      // App pages (HTML) — network-first with offline fallback
      {
        urlPattern: ({ request, url }: { request: Request; url: URL }) =>
          request.mode === 'navigate' && !url.pathname.startsWith('/api/'),
        handler: 'NetworkFirst',
        options: {
          cacheName: 'pages',
          networkTimeoutSeconds: 5,
          expiration: { maxEntries: 50, maxAgeSeconds: 24 * 60 * 60 },
        },
      },
    ],
  },
});

/**
 * Files every CV render/export function needs INSIDE its own bundle.
 *
 * Next traces per-route from what the bundler can see, and this render path is
 * built out of three things it cannot see. Each omission fails the same way —
 * a clean build, a clean typecheck, and a 500 the first time a moderator
 * clicks Download:
 *
 *  1. `public/fonts/cv-v2/**` — Next does not bundle public/ into functions
 *     (the CDN serves it). The renderer reads these TTFs from disk to inline
 *     them as data: URIs, because fetching them over HTTP is CORS-blocked
 *     under setContent and degrades silently to tofu.
 *
 *  2. `next/dist/compiled/react-dom/**` — imported through a computed
 *     specifier, the only way past Next's ban on a statically visible
 *     `react-dom/server`. A specifier the bundler cannot see is equally
 *     invisible to the tracer.
 *
 *  3. `next/dist/compiled/react/**` — the one that actually bit. react-dom's
 *     server build does `require('next/dist/compiled/react')` from inside a
 *     PRE-COMPILED CommonJS file, so shipping react-dom alone yields a
 *     function that dies with "Cannot find module 'next/dist/compiled/react'".
 *     Found only by reading the failing route's own response body — the sweep
 *     could see nothing but "500".
 *
 * One shared list, because four copies is four chances to fix three of them.
 */
const CV_RENDER_TRACED_FILES = [
  './public/fonts/cv-v2/**',
  './node_modules/next/dist/compiled/react-dom/**',
  './node_modules/next/dist/compiled/react/**',
];

/**
 * Sanad's PDF gate (src/lib/sanad/cv/pdf-gate.ts) loads pdf.js through a
 * dynamic import and resolves its worker, cmaps and standard fonts by file
 * path, so the tracer ships none of it. Production returned
 * "Cannot find module /app/node_modules/pdfjs-dist/legacy/build/pdf.mjs" and
 * every render failed closed as `pdfjs:unreadable` (found 2026-11-24).
 * pdf.js loads @napi-rs/canvas with a runtime require for its Node polyfills,
 * so that package and its platform binary (canvas-linux-x64-gnu in Docker)
 * ship too. Sanad routes also render through the cv-v2 engine, hence
 * CV_RENDER_TRACED_FILES.
 */
const SANAD_PDF_TRACED_FILES = [
  ...CV_RENDER_TRACED_FILES,
  './node_modules/pdfjs-dist/package.json',
  './node_modules/pdfjs-dist/legacy/build/**',
  './node_modules/pdfjs-dist/cmaps/**',
  './node_modules/pdfjs-dist/standard_fonts/**',
  './node_modules/@napi-rs/canvas*/**',
];

const nextConfig: NextConfig = {
  // 'standalone' only inside the Docker build (Dockerfile sets DOCKER_BUILD=1):
  // it emits .next/standalone/server.js + a traced node_modules subset, which
  // is what the VPS runs. Left undefined everywhere else so the Vercel build
  // keeps its own output shape while both hosts run side by side.
  output: process.env.DOCKER_BUILD === '1' ? 'standalone' : undefined,
  // No `X-Powered-By: Next.js` — the one fingerprint header the app itself added.
  poweredByHeader: false,
  typescript: {
    ignoreBuildErrors: false,
  },
  /**
   * Keep the headless-Chromium pair OUT of the webpack bundle.
   *
   * @sparticuz/chromium ships a ~50MB brotli-packed binary that it unpacks to
   * /tmp at runtime and resolves by filesystem path. Bundling it rewrites those
   * paths and the launch fails at RUNTIME with an opaque executablePath error —
   * not at build time. puppeteer-core must stay external for the same reason.
   *
   * Next traces per-route, so this weight lands only in the one CV render
   * function, not in every serverless function in the app.
   */
  // pdfjs-dist: Sanad's PDF gate loads it natively (worker, cmaps and fonts by path), exactly as its tests do.
  serverExternalPackages: ['puppeteer-core', '@sparticuz/chromium', 'pdfjs-dist'],
  /** See CV_RENDER_TRACED_FILES above for what each entry is and why. */
  outputFileTracingIncludes: {
    '/api/cv-v2/render-pdf': CV_RENDER_TRACED_FILES,
    '/api/cv-v2/export-cover-letter': CV_RENDER_TRACED_FILES,
    '/api/cv-v2/export-docx': CV_RENDER_TRACED_FILES,
    '/api/cv/render': CV_RENDER_TRACED_FILES,
    '/api/sanad/**': SANAD_PDF_TRACED_FILES,
    '/api/waha/webhook': SANAD_PDF_TRACED_FILES,
    '/api/cron/sanad-*': SANAD_PDF_TRACED_FILES,
  },
  eslint: {
    ignoreDuringBuilds: false,
  },
  // Strip console.log / console.info / console.debug in production builds; keep error/warn for prod debugging.
  compiler: {
    removeConsole: process.env.NODE_ENV === 'production'
      ? { exclude: ['error', 'warn'] }
      : false,
  },
  // Tree-shake granular barrel imports of large packages — reduces initial JS sent to client.
  experimental: {
    optimizePackageImports: [
      'lucide-react',
      'date-fns',
      '@radix-ui/react-icons',
      'recharts',
    ],
  },
  images: {
    remotePatterns: [
      { protocol: 'https', hostname: 'placehold.co', port: '', pathname: '/**' },
      { protocol: 'https', hostname: 'images.unsplash.com', port: '', pathname: '/**' },
    ],
  },
  async headers() {
    return [
      {
        source: '/:path*',
        headers: [
          { key: 'X-DNS-Prefetch-Control', value: 'on' },
          { key: 'X-Frame-Options', value: 'SAMEORIGIN' },
          { key: 'X-Content-Type-Options', value: 'nosniff' },
          { key: 'Strict-Transport-Security', value: 'max-age=63072000; includeSubDomains; preload' },
          { key: 'Referrer-Policy', value: 'strict-origin-when-cross-origin' },
          // `(self)` not `()` — an empty allowlist disables the feature for OUR OWN page too,
          // which silently killed GPS check-in (48 of 50 dashboard check-ins landed with no
          // location) and the inbox voice recorder (getUserMedia rejected, only console.error).
          // Third-party iframes stay blocked; only this origin may ask the user.
          { key: 'Permissions-Policy', value: 'camera=(self), microphone=(self), geolocation=(self)' },
        ],
      },
      {
        source: '/.git/:path*',
        headers: [{ key: 'X-Robots-Tag', value: 'noindex, nofollow' }],
      },
      {
        source: '/s/:path*',
        headers: [
          { key: 'Cache-Control', value: 'private, no-store' },
          { key: 'X-Robots-Tag', value: 'noindex' },
          { key: 'Referrer-Policy', value: 'no-referrer' },
        ],
      },
      {
        // Sanad Gmail connect links carry a bearer token in the path (Phase C).
        source: '/connect/:path*',
        headers: [
          { key: 'Cache-Control', value: 'private, no-store' },
          { key: 'X-Robots-Tag', value: 'noindex' },
          // strict-origin keeps the form POST's Origin real (no-referrer sends `null`); path never leaks.
          { key: 'Referrer-Policy', value: 'strict-origin' },
        ],
      },
      // Service worker scope — ensure correct serving
      {
        source: '/sw.js',
        headers: [
          { key: 'Cache-Control', value: 'public, max-age=0, must-revalidate' },
          { key: 'Service-Worker-Allowed', value: '/' },
        ],
      },
    ];
  },
  async redirects() {
    return [
      { source: '/dashboard/designer-capacity', destination: '/dashboard/users', permanent: false },
      { source: '/dashboard/reports', destination: '/dashboard/daily-profits', permanent: false },
      { source: '/dashboard/templates', destination: '/dashboard/whatsapp', permanent: false },
      { source: '/dashboard/invoices/:path*', destination: '/dashboard/tasks', permanent: false },
      { source: '/dashboard/campaigns', destination: '/dashboard/whatsapp-broadcast', permanent: false },
      { source: '/dashboard/whatsapp/queue', destination: '/dashboard/whatsapp', permanent: false },
      { source: '/dashboard/follow-up', destination: '/dashboard/whatsapp', permanent: false },
      { source: '/.git/:path*', destination: '/404', permanent: true },
      { source: '/dashboard/daily-profits', destination: '/dashboard/accounting', permanent: false },
      { source: '/dashboard/sms-payments', destination: '/dashboard/payment-verification?tab=sms', permanent: false },
      { source: '/dashboard/unverified-payments', destination: '/dashboard/payment-verification?tab=unverified', permanent: false },
      // Was a mounted client component whose only job was a useEffect router.replace.
      // That shipped a React page, booted it, then bounced — so an old bookmark paid a
      // full page load to land on the inbox. Handled at the edge now instead.
      { source: '/dashboard/whatsapp-sales', destination: '/dashboard/whatsapp', permanent: false },
      // Same treatment for the two remaining redirect-only pages (moderators-attendance was a
      // client-side router.replace, my-earnings a server redirect()) and the orphan /admin
      // create-user page, whose only working successor is /dashboard/users/add.
      { source: '/dashboard/moderators-attendance', destination: '/dashboard/moderators-live?view=attendance', permanent: false },
      { source: '/dashboard/my-earnings', destination: '/dashboard/salary', permanent: false },
      { source: '/admin', destination: '/dashboard/users/add', permanent: false },
      // Public self-registration page removed (Sep 2026): the dashboard is staff-only and
      // customers live on WhatsApp; accounts are created by admins in /dashboard/users/add.
      { source: '/register', destination: '/login', permanent: false },
      // The admin sidebar linked here for months although no page ever existed (404 in prod).
      { source: '/dashboard/settings', destination: '/dashboard/whatsapp/settings', permanent: false },
      // Six report pages folded into the moderators cockpit (Sep 2026) — bookmarks land there.
      { source: '/dashboard/supervisor', destination: '/dashboard/moderator-performance', permanent: false },
      { source: '/dashboard/whatsapp-analytics', destination: '/dashboard/moderator-performance', permanent: false },
      { source: '/dashboard/ai-performance', destination: '/dashboard/moderator-performance', permanent: false },
      { source: '/dashboard/reports/daily-auto', destination: '/dashboard/moderator-performance', permanent: false },
      { source: '/dashboard/activity-log', destination: '/dashboard/moderator-performance', permanent: false },
    ];
  },
};

export default withPWA(nextConfig);
