export const SANAD_ENTRY_POINTS: readonly {
  path: string;
  kind: 'api' | 'cron' | 'page';
  guard: 'cron-secret' | 'admin' | 'signed-link' | 'admin-api-only';
  methods: string[];
  note: string;
}[] = [
  { path: 'src/app/api/cron/sanad-purge/route.ts', kind: 'cron', guard: 'cron-secret', methods: ['GET'],
    note: 'CRON_SECRET bearer gates physical retention and erasure purges; disabled Sanad is inert.' },
  { path: 'src/app/api/cron/sanad-gateway-tick/route.ts', kind: 'cron', guard: 'cron-secret', methods: ['GET', 'POST'],
    note: 'A nonempty CRON_SECRET bearer gates resuming gateway work; zero Firestore reads without allowlisted sessions or with Sanad off.' },
  { path: 'src/app/api/sanad/funnel-report/route.ts', kind: 'api', guard: 'admin', methods: ['GET'],
    note: 'requireOperator plus explicit admin role gates the aggregate funnel report.' },
  { path: 'src/app/api/sanad/sim/route.ts', kind: 'api', guard: 'admin', methods: ['GET', 'POST'],
    note: 'Authenticated admins read and run only their own private simulator conversations.' },
  { path: 'src/app/api/sanad/sim/action/route.ts', kind: 'api', guard: 'admin', methods: ['POST'],
    note: 'Authenticated admins activate, return, configure and reset only their own simulator conversations.' },
  { path: 'src/app/dashboard/sanad/sim/page.tsx', kind: 'page', guard: 'admin-api-only', methods: [],
    note: 'All simulator data flows through admin APIs with apiFetch; no browser Firebase data access.' },
  {
    path: 'src/app/api/cron/sanad-jobs-refresh/route.ts',
    kind: 'cron',
    guard: 'cron-secret',
    methods: ['GET'],
    note: 'Requires a nonempty CRON_SECRET matching the Authorization bearer; otherwise returns 401.',
  },
  {
    path: 'src/app/api/sanad/collect-now/route.ts',
    kind: 'api',
    guard: 'admin',
    methods: ['POST'],
    note: 'requireOperator authenticates the caller, then an explicit admin role check gates manual collection.',
  },
  {
    path: 'src/app/api/sanad/supply-report/route.ts',
    kind: 'api',
    guard: 'admin',
    methods: ['GET'],
    note: 'requireOperator authenticates the caller, then an explicit admin role check gates supply reads.',
  },
  {
    path: 'src/app/api/sanad/match-preview/route.ts',
    kind: 'api',
    guard: 'admin',
    methods: ['GET'],
    note: 'Admin-only read of public job data and synthetic profiles; no customer data and no writes.',
  },
  {
    path: 'src/app/api/sanad/files/[token]/route.ts',
    kind: 'api',
    guard: 'signed-link',
    methods: ['GET'],
    note: 'No login is required: handleSanadFileRequest verifies the short-lived HMAC bearer token and checks active file metadata on every request.',
  },
  {
    path: 'src/app/dashboard/sanad/supply/page.tsx',
    kind: 'page',
    guard: 'admin-api-only',
    methods: [],
    note: 'The page uses apiFetch only for admin-protected /api/sanad/ endpoints; it has no direct Firebase data access.',
  },
];
