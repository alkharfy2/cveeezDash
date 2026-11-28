import { getAdminDb } from '@/lib/firebase-admin';
import { McpToolError } from './errors';
import { mcpJobVisible } from './job-visibility';

/** Shared ownership boundary for both MCP servers, independent of Sanad flags. */
export function isSanadProtectedConversation(data: Record<string, unknown>): boolean {
  const sanad = data.sanad as { protected?: unknown; owner?: unknown } | undefined;
  return sanad?.protected === true || sanad?.owner === 'sanad';
}

export function assertConversationWritable(collection: string, data: Record<string, unknown>): void {
  if (collection === 'gateway_conversations' && isSanadProtectedConversation(data)) {
    throw new McpToolError('Sanad-protected conversations cannot be sent to or changed through MCP. Use the dashboard.');
  }
}

/** Also covers subcollections so notes cannot bypass their parent thread's boundary. */
export function createMcpVisibilityChecker(): (snap: FirebaseFirestore.DocumentSnapshot) => Promise<boolean> {
  // Keep this memo local to one tool call, including all its pagination windows.
  const parents = new Map<string, Promise<boolean>>();
  return async (snap) => {
    const parts = snap.ref.path.split('/');
    if (!mcpJobVisible(parts.at(-2) ?? '', snap.data())) return false;
    for (let i = 0; i < parts.length; i += 2) {
      if (parts[i] !== 'gateway_conversations') continue;
      if (i + 2 === parts.length) {
        const data = snap.data();
        if (data && isSanadProtectedConversation(data)) return false;
      } else {
        const path = parts.slice(0, i + 2).join('/');
        let visible = parents.get(path);
        if (!visible) {
          visible = getAdminDb().doc(path).get().then(parent => {
            const data = parent.data();
            return !data || !isSanadProtectedConversation(data);
          });
          parents.set(path, visible);
        }
        if (!await visible) return false;
      }
    }
    return true;
  };
}

export async function isMcpDocumentVisible(snap: FirebaseFirestore.DocumentSnapshot): Promise<boolean> {
  return createMcpVisibilityChecker()(snap);
}

export async function assertMcpDocumentWritable(snap: FirebaseFirestore.DocumentSnapshot): Promise<void> {
  if (!await isMcpDocumentVisible(snap)) {
    throw new McpToolError('Sanad-protected conversations and their notes cannot be changed through MCP. Use the dashboard.');
  }
}
