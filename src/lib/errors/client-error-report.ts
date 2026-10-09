export interface ClientErrorReport {
  message: string;
  name: string;
  stack: string;
  componentStack: string;
  path: string;
  chunk: boolean;
}

export function sanitizeClientErrorReport(body: unknown): ClientErrorReport | null {
  if (!body || typeof body !== 'object' || Array.isArray(body)) return null;
  const fields = body as Record<string, unknown>;
  const limits = { message: 500, name: 80, stack: 2000, componentStack: 2000, path: 2000 };
  const strings: Record<string, string> = {};
  for (const [field, limit] of Object.entries(limits)) {
    const value = fields[field];
    if (typeof value !== 'string') return null;
    strings[field] = value.trim().slice(0, limit);
  }
  if (typeof fields.chunk !== 'boolean') return null;
  // Only store the pathname, even if another client sends a query or fragment.
  const path = strings.path.split(/[?#]/, 1)[0];
  if (!path.startsWith('/')) return null;
  return {
    message: strings.message,
    name: strings.name,
    stack: strings.stack,
    componentStack: strings.componentStack,
    path,
    chunk: fields.chunk,
  };
}

interface OperatorReports {
  timestamps: number[];
  duplicates: Map<string, number>;
}

const HOUR_MS = 60 * 60 * 1000;
const DEDUPE_MS = 10 * 60 * 1000;

// Each instance owns its state; the route creates one at module scope.
export function createClientErrorLimiter(now: () => number = Date.now) {
  const operators = new Map<string, OperatorReports>();
  return (uid: string, path: string, message: string): boolean => {
    const at = now();
    for (const [key, entry] of operators) {
      entry.timestamps = entry.timestamps.filter(time => at - time < HOUR_MS);
      for (const [duplicate, time] of entry.duplicates) {
        if (at - time >= DEDUPE_MS) entry.duplicates.delete(duplicate);
      }
      if (entry.timestamps.length === 0) operators.delete(key);
    }
    let entry = operators.get(uid);
    if (!entry) {
      // Do not evict active limits: new identities cannot displace them.
      if (operators.size >= 500) return false;
      entry = { timestamps: [], duplicates: new Map() };
      operators.set(uid, entry);
    }
    const duplicate = JSON.stringify([path, message]);
    if (entry.timestamps.length >= 20 || entry.duplicates.has(duplicate)) return false;
    entry.timestamps.push(at);
    entry.duplicates.set(duplicate, at);
    return true;
  };
}
