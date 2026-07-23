/**
 * OAuth 2.1 authorization endpoint (the consent gate) for both MCP servers.
 *
 * There is no Firebase session available here: the browser that lands on this
 * page is typically a fresh claude.ai tab with no cookies for this app. So
 * "consent" is proof-of-possession of the server's static token —
 * `MCP_ADMIN_TOKEN` for the admin server, `MCP_VIEWER_TOKEN` for the viewer.
 * The token is only ever compared inside `isStaticToken` (constant time) and is
 * never logged, stored, or echoed back into the HTML.
 *
 * GET  -> validate the request, render the consent page.
 * POST -> re-validate everything from scratch, check the token, mint a code,
 *         302 back to the client's redirect_uri.
 *
 * Security notes:
 *  - An unknown client_id or an unregistered redirect_uri renders an HTML error
 *    instead of redirecting: bouncing to an unvalidated URI would make this an
 *    open redirector and could leak the code/state to an attacker.
 *  - Every interpolated value in the HTML comes from attacker-controlled query
 *    params, so all of it goes through `escapeHtml`.
 *  - PKCE S256 is mandatory (this server advertises only S256).
 */

import {
  createAuthCode,
  getClient,
  isAllowedRedirectUri,
  isStaticToken,
  resourceToRole,
  type McpRole,
} from '@/lib/mcp/oauth';
import { getClientIp, rateLimit } from '@/lib/rate-limiter';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
export const maxDuration = 60;

/** Slows online guessing of the server token without hurting the honest flow. */
const WRONG_TOKEN_DELAY_MS = 400;

const HTML_HEADERS: Record<string, string> = {
  'Content-Type': 'text/html; charset=utf-8',
  'Cache-Control': 'no-store',
  Pragma: 'no-cache',
  'Referrer-Policy': 'no-referrer',
  'X-Robots-Tag': 'noindex, nofollow',
};

// ---------------------------------------------------------------------------
// helpers
// ---------------------------------------------------------------------------

function escapeHtml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

interface AuthorizeParams {
  responseType: string;
  clientId: string;
  redirectUri: string;
  codeChallenge: string;
  codeChallengeMethod: string;
  state: string;
  resource: string;
  scope: string;
}

function readParams(get: (key: string) => string | null): AuthorizeParams {
  const s = (key: string): string => (get(key) ?? '').trim();
  return {
    responseType: s('response_type'),
    clientId: s('client_id'),
    redirectUri: s('redirect_uri'),
    codeChallenge: s('code_challenge'),
    // Absent method historically means "plain"; we only accept S256 and say so.
    codeChallengeMethod: s('code_challenge_method') || 'S256',
    state: s('state'),
    resource: s('resource'),
    scope: s('scope'),
  };
}

/**
 * Role resolution order: RFC 8707 `resource` first, then the requested scope.
 * Defaults to the read-only viewer — never to admin.
 */
function resolveRole(params: AuthorizeParams): McpRole {
  if (params.resource) {
    const fromResource = resourceToRole(params.resource);
    if (fromResource) return fromResource;
  }
  const scopes = params.scope.split(/\s+/).filter(Boolean);
  if (scopes.includes('mcp:admin')) return 'admin';
  return 'viewer';
}

function isLoopbackHost(hostname: string): boolean {
  const host = hostname.toLowerCase();
  return host === 'localhost' || host === '127.0.0.1' || host === '::1';
}

/**
 * Registered-redirect comparison. Exact match on scheme + host + path; the port
 * is ignored for loopback addresses only, as required by RFC 8252 §7.3 (Claude
 * Code picks an ephemeral port at runtime).
 */
function redirectUriAllowed(candidate: string, registered: string[]): boolean {
  let want: URL;
  try {
    want = new URL(candidate);
  } catch {
    return false;
  }
  if (want.hash.length > 0) return false;

  return registered.some((entry) => {
    let have: URL;
    try {
      have = new URL(entry);
    } catch {
      return false;
    }
    if (have.protocol !== want.protocol) return false;
    if (have.hostname.toLowerCase() !== want.hostname.toLowerCase()) return false;
    if (have.pathname !== want.pathname) return false;
    if (!isLoopbackHost(want.hostname) && have.port !== want.port) return false;
    return true;
  });
}

type Validation =
  | { kind: 'fatal'; title: string; detail: string }
  | { kind: 'redirectable'; error: string; description: string }
  | { kind: 'ok'; role: McpRole; clientName: string };

/**
 * Full validation, run independently on GET and on POST — the POST body is
 * never assumed to have passed through the GET path.
 */
async function validate(params: AuthorizeParams): Promise<Validation> {
  if (!params.clientId) {
    return { kind: 'fatal', title: 'طلب غير صالح', detail: 'المعامل client_id مفقود.' };
  }
  if (!params.redirectUri) {
    return { kind: 'fatal', title: 'طلب غير صالح', detail: 'المعامل redirect_uri مفقود.' };
  }

  const client = await getClient(params.clientId);
  if (!client) {
    return {
      kind: 'fatal',
      title: 'تطبيق غير معروف',
      detail: `لم يتم تسجيل هذا التطبيق (client_id: ${params.clientId}). أعد المحاولة من البداية.`,
    };
  }
  // Belt-and-suspenders over the registered-URI check below: a URI that was
  // registered while the allowlist was laxer (or has since been disallowed) must
  // still be rejected now, before it is ever used as a redirect target.
  if (!isAllowedRedirectUri(params.redirectUri)) {
    return {
      kind: 'fatal',
      title: 'عنوان إعادة توجيه غير مسموح',
      detail: `العنوان ${params.redirectUri} غير مسموح به، ولن يتم التحويل إليه.`,
    };
  }
  if (!redirectUriAllowed(params.redirectUri, client.redirectUris)) {
    return {
      kind: 'fatal',
      title: 'عنوان إعادة توجيه غير مُسجَّل',
      detail: `العنوان ${params.redirectUri} غير مُسجَّل لهذا التطبيق، ولن يتم التحويل إليه.`,
    };
  }

  // From here on the redirect_uri is trusted, so protocol errors can be
  // reported to the client the way RFC 6749 §4.1.2.1 expects.
  if (params.responseType !== 'code') {
    return {
      kind: 'redirectable',
      error: 'unsupported_response_type',
      description: 'Only response_type=code is supported.',
    };
  }
  if (!params.codeChallenge) {
    return { kind: 'redirectable', error: 'invalid_request', description: 'PKCE code_challenge is required.' };
  }
  if (params.codeChallengeMethod !== 'S256') {
    return {
      kind: 'redirectable',
      error: 'invalid_request',
      description: 'Only code_challenge_method=S256 is supported.',
    };
  }

  // Show the registered client name so the user sees who is asking; fall back to
  // the raw client_id. It is attacker-supplied — rendered only through escapeHtml —
  // and truncated to keep the consent card readable.
  const rawName = client.clientName && client.clientName.length > 0 ? client.clientName : params.clientId;
  const clientName = rawName.slice(0, 80);

  return { kind: 'ok', role: resolveRole(params), clientName };
}

function redirectWithError(params: AuthorizeParams, error: string, description: string): Response {
  const url = new URL(params.redirectUri);
  url.searchParams.set('error', error);
  url.searchParams.set('error_description', description);
  if (params.state) url.searchParams.set('state', params.state);
  return new Response(null, {
    status: 302,
    headers: { Location: url.toString(), 'Cache-Control': 'no-store' },
  });
}

// ---------------------------------------------------------------------------
// HTML
// ---------------------------------------------------------------------------

const PAGE_CSS = `
:root{color-scheme:light dark}
*{box-sizing:border-box}
body{margin:0;min-height:100vh;display:flex;align-items:center;justify-content:center;padding:24px;
  font-family:system-ui,-apple-system,"Segoe UI",Tahoma,"Noto Kufi Arabic",sans-serif;
  background:#f4f5f7;color:#15181d}
.card{width:100%;max-width:460px;background:#fff;border:1px solid #e3e5ea;border-radius:16px;padding:28px;
  box-shadow:0 10px 30px rgba(15,20,30,.08)}
h1{margin:0 0 4px;font-size:20px;font-weight:700}
.sub{margin:0 0 20px;font-size:13px;color:#69707d;line-height:1.7}
.badge{display:inline-block;padding:6px 12px;border-radius:999px;font-size:13px;font-weight:700;margin-bottom:18px}
.badge.admin{background:#fdecec;color:#b3261e;border:1px solid #f3bdbd}
.badge.viewer{background:#e8f6ec;color:#1b6b34;border:1px solid #b9e2c6}
dl{margin:0 0 20px;padding:14px;border:1px solid #e3e5ea;border-radius:10px;background:#fafbfc;font-size:13px}
dt{color:#69707d;margin-bottom:2px}
dd{margin:0 0 12px;word-break:break-all;font-family:ui-monospace,SFMono-Regular,Menlo,monospace;font-size:12px}
dd:last-child{margin-bottom:0}
label{display:block;font-size:13px;font-weight:600;margin-bottom:6px}
input[type=password]{width:100%;padding:11px 12px;border:1px solid #ccd0d8;border-radius:10px;font-size:15px;
  background:#fff;color:inherit;direction:ltr;text-align:left}
input[type=password]:focus{outline:2px solid #3b6cf0;outline-offset:1px;border-color:#3b6cf0}
button{width:100%;margin-top:16px;padding:12px;border:0;border-radius:10px;background:#1f2937;color:#fff;
  font-size:15px;font-weight:700;cursor:pointer}
button:hover{background:#111827}
.err{margin:0 0 16px;padding:10px 12px;border-radius:10px;background:#fdecec;color:#b3261e;
  border:1px solid #f3bdbd;font-size:13px}
.foot{margin:18px 0 0;font-size:11px;color:#8b919c;line-height:1.7;text-align:center}
@media (prefers-color-scheme:dark){
  body{background:#0d1015;color:#e8eaee}
  .card{background:#161a21;border-color:#272c36;box-shadow:0 10px 30px rgba(0,0,0,.45)}
  .sub{color:#98a0ae}
  dl{background:#11151b;border-color:#272c36}
  dt{color:#98a0ae}
  .badge.admin{background:#3a1a1a;color:#ff9d97;border-color:#5c2a2a}
  .badge.viewer{background:#132a1c;color:#7fdca0;border-color:#26492f}
  input[type=password]{background:#0e1218;border-color:#333a46;color:#e8eaee}
  button{background:#3b6cf0}
  button:hover{background:#2f59cc}
  .err{background:#3a1a1a;color:#ff9d97;border-color:#5c2a2a}
  .foot{color:#6d7481}
}
`;

function shell(title: string, inner: string): string {
  return `<!doctype html>
<html lang="ar" dir="rtl">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<meta name="robots" content="noindex,nofollow">
<title>${escapeHtml(title)}</title>
<style>${PAGE_CSS}</style>
</head>
<body><main class="card">${inner}</main></body>
</html>`;
}

function errorPage(title: string, detail: string, status: number): Response {
  const html = shell(
    title,
    `<h1>${escapeHtml(title)}</h1>
     <p class="sub">${escapeHtml(detail)}</p>
     <p class="foot">CVeeez Dashboard — MCP OAuth</p>`,
  );
  return new Response(html, { status, headers: HTML_HEADERS });
}

function hiddenInput(name: string, value: string): string {
  if (!value) return '';
  return `<input type="hidden" name="${escapeHtml(name)}" value="${escapeHtml(value)}">`;
}

function consentPage(
  params: AuthorizeParams,
  role: McpRole,
  clientName: string,
  actionUrl: string,
  errorMessage: string | null,
  status: number,
): Response {
  const isAdmin = role === 'admin';
  const roleLabel = isAdmin ? 'الأدمن — قراءة وكتابة' : 'العارض — قراءة فقط';
  const roleHint = isAdmin
    ? 'هذا الاتصال يسمح بإنشاء وتعديل وحذف بيانات في قاعدة البيانات. لا تعتمده إلا إذا كنت أنت من بدأ العملية.'
    : 'هذا الاتصال يسمح بقراءة البيانات فقط، ولا يمكنه تعديل أو حذف أي شيء.';

  const html = shell(
    'اعتماد اتصال MCP',
    `<h1>اعتماد اتصال MCP</h1>
     <p class="sub">${escapeHtml(roleHint)}</p>
     <span class="badge ${isAdmin ? 'admin' : 'viewer'}">${escapeHtml(roleLabel)}</span>
     ${errorMessage ? `<p class="err">${escapeHtml(errorMessage)}</p>` : ''}
     <dl>
       <dt>التطبيق الطالب</dt><dd>${escapeHtml(clientName)}</dd>
       <dt>عنوان العودة</dt><dd>${escapeHtml(params.redirectUri)}</dd>
       ${params.resource ? `<dt>الخادم</dt><dd>${escapeHtml(params.resource)}</dd>` : ''}
     </dl>
     <form method="POST" action="${escapeHtml(actionUrl)}" autocomplete="off">
       ${hiddenInput('response_type', params.responseType || 'code')}
       ${hiddenInput('client_id', params.clientId)}
       ${hiddenInput('redirect_uri', params.redirectUri)}
       ${hiddenInput('code_challenge', params.codeChallenge)}
       ${hiddenInput('code_challenge_method', params.codeChallengeMethod)}
       ${hiddenInput('state', params.state)}
       ${hiddenInput('resource', params.resource)}
       ${hiddenInput('scope', params.scope)}
       <label for="mcp_token">رمز الخادم (${escapeHtml(isAdmin ? 'MCP_ADMIN_TOKEN' : 'MCP_VIEWER_TOKEN')})</label>
       <input id="mcp_token" name="mcp_token" type="password" required autocomplete="off"
              spellcheck="false" autocapitalize="off" placeholder="••••••••••••••••">
       <button type="submit">اعتماد الاتصال</button>
     </form>
     <p class="foot">لا يتم تخزين الرمز ولا تسجيله. صلاحية هذه الصفحة تنتهي بمجرد اعتمادها.</p>`,
  );

  return new Response(html, { status, headers: HTML_HEADERS });
}

// ---------------------------------------------------------------------------
// GET — render consent
// ---------------------------------------------------------------------------

export async function GET(req: Request): Promise<Response> {
  const url = new URL(req.url);
  const params = readParams((key) => url.searchParams.get(key));

  const result = await validate(params);
  if (result.kind === 'fatal') return errorPage(result.title, result.detail, 400);
  if (result.kind === 'redirectable') return redirectWithError(params, result.error, result.description);

  return consentPage(params, result.role, result.clientName, url.pathname, null, 200);
}

// ---------------------------------------------------------------------------
// POST — verify the token, mint the code
// ---------------------------------------------------------------------------

async function readForm(req: Request): Promise<(key: string) => string | null> {
  const raw = await req.text();
  const contentType = (req.headers.get('content-type') ?? '').toLowerCase();

  if (contentType.includes('application/json')) {
    try {
      const parsed: unknown = raw.trim().length > 0 ? JSON.parse(raw) : {};
      if (typeof parsed === 'object' && parsed !== null && !Array.isArray(parsed)) {
        const obj = parsed as Record<string, unknown>;
        return (key) => (typeof obj[key] === 'string' ? (obj[key] as string) : null);
      }
    } catch {
      // fall through to form parsing
    }
  }

  const search = new URLSearchParams(raw);
  return (key) => search.get(key);
}

export async function POST(req: Request): Promise<Response> {
  const url = new URL(req.url);
  const get = await readForm(req);
  const params = readParams(get);

  // Throttle token-guessing on the consent POST (per IP + client_id). The 400ms
  // wrong-token delay below stays as defence in depth.
  const limited = rateLimit(`mcp:consent:${getClientIp(req)}:${params.clientId}`, {
    maxRequests: 5,
    windowMs: 60_000,
  });
  if (limited) return limited;

  // Never trust that GET already validated this — revalidate from scratch.
  const result = await validate(params);
  if (result.kind === 'fatal') return errorPage(result.title, result.detail, 400);
  if (result.kind === 'redirectable') return redirectWithError(params, result.error, result.description);

  const token = (get('mcp_token') ?? '').trim();
  if (!isStaticToken(token, result.role)) {
    await new Promise((resolve) => setTimeout(resolve, WRONG_TOKEN_DELAY_MS));
    return consentPage(
      params,
      result.role,
      result.clientName,
      url.pathname,
      'الرمز غير صحيح. تأكد من استخدام رمز الخادم المطلوب وحاول مرة أخرى.',
      401,
    );
  }

  let code: string;
  try {
    code = await createAuthCode({
      role: result.role,
      clientId: params.clientId,
      redirectUri: params.redirectUri,
      codeChallenge: params.codeChallenge,
      codeChallengeMethod: params.codeChallengeMethod,
      resource: params.resource || undefined,
      scope: params.scope || (result.role === 'admin' ? 'mcp:admin' : 'mcp:read'),
    });
  } catch (err) {
    // redirect_uri is already proven to be registered, so reporting back to the
    // client is safe here. The message never contains the token or a code.
    const description = err instanceof Error ? err.message : 'Could not issue an authorization code.';
    return redirectWithError(params, 'invalid_request', description);
  }

  const target = new URL(params.redirectUri);
  target.searchParams.set('code', code);
  if (params.state) target.searchParams.set('state', params.state);

  return new Response(null, {
    status: 302,
    headers: { Location: target.toString(), 'Cache-Control': 'no-store', Pragma: 'no-cache' },
  });
}
