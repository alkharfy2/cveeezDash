import type {NextConfig} from 'next';

const nextConfig: NextConfig = {
  /* config options here */
  // output: 'export', // Disabled - using Firebase App Hosting instead
  typescript: {
    ignoreBuildErrors: false,
  },
  eslint: {
    ignoreDuringBuilds: false,
  },
  images: {
    remotePatterns: [
      {
        protocol: 'https',
        hostname: 'placehold.co',
        port: '',
        pathname: '/**',
      },
      {
        protocol: 'https',
        hostname: 'images.unsplash.com',
        port: '',
        pathname: '/**',
      },
    ],
  },
  // Security: Prevent access to sensitive files
  async headers() {
    return [
      {
        source: '/:path*',
        headers: [
          {
            key: 'X-DNS-Prefetch-Control',
            value: 'on'
          },
          {
            key: 'X-Frame-Options',
            value: 'SAMEORIGIN'
          },
          {
            key: 'X-Content-Type-Options',
            value: 'nosniff'
          },
          {
            key: 'Strict-Transport-Security',
            value: 'max-age=63072000; includeSubDomains; preload'
          },
          {
            key: 'Referrer-Policy',
            value: 'strict-origin-when-cross-origin'
          },
          {
            key: 'Permissions-Policy',
            value: 'camera=(), microphone=(), geolocation=()'
          }
        ]
      },
      {
        source: '/.git/:path*',
        headers: [
          {
            key: 'X-Robots-Tag',
            value: 'noindex, nofollow'
          }
        ]
      }
    ];
  },
  // Redirect .git requests to 404
  async redirects() {
    return [
      {
        source: '/.git/:path*',
        destination: '/404',
        permanent: true,
      },
      {
        source: '/dashboard/daily-profits',
        destination: '/dashboard/accounting',
        permanent: false,
      },
      {
        source: '/dashboard/sms-payments',
        destination: '/dashboard/payment-verification?tab=sms',
        permanent: false,
      },
      {
        source: '/dashboard/unverified-payments',
        destination: '/dashboard/payment-verification?tab=unverified',
        permanent: false,
      },
    ];
  },
};

export default nextConfig;
