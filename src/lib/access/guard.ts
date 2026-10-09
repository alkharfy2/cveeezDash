import { NextResponse } from 'next/server';
import { can, type AccessConfig } from './capabilities';
import type { Operator } from '../api-auth';
export interface GuardDependencies {
  verifyToken: (token: string) => Promise<{ uid?: string; name?: string }>;
  loadUser: (uid: string) => Promise<(AccessConfig & { name?: string; isActive?: boolean }) | NextResponse>;
}
export function createCapabilityGuard(deps: GuardDependencies) {
  return async (request: Request, capability: string | readonly string[]): Promise<Operator | NextResponse> => {
    const unauthorized = (error: string) => NextResponse.json({ error }, { status: 401, headers: { 'x-auth-retryable': '1' } });
    const header = request.headers.get('authorization') || '';
    const token = header.startsWith('Bearer ') ? header.slice(7) : '';
    if (!token) return unauthorized('unauthorized');
    const decoded = await deps.verifyToken(token).catch(() => null);
    if (!decoded?.uid) return unauthorized('invalid_token');
    const data = await deps.loadUser(decoded.uid);
    if (data instanceof NextResponse) return data;
    if (data.isActive === false) return NextResponse.json({ error: 'account_disabled' }, { status: 403 });
    if (!(typeof capability === 'string' ? [capability] : capability).some(cap => can(data, cap))) return NextResponse.json({ error: 'forbidden' }, { status: 403 });
    return { uid: decoded.uid, role: data.role || '', name: data.name || decoded.name || 'Unknown', access: data };
  };
}
