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

const checkedMessages = new WeakSet<object>();
export const mcpMessageParentChecked = (snap: object): boolean => checkedMessages.has(snap);

/** Also covers subcollections so notes cannot bypass their parent thread's boundary. */
export function createMcpVisibilityChecker(db?: FirebaseFirestore.Firestore): (snap: FirebaseFirestore.DocumentSnapshot) => Promise<boolean> {
  // Keep this memo local to one tool call, including all its pagination windows.
  const parents = new Map<string, Promise<boolean>>();
  const parentVisible = (path: string): Promise<boolean> => {
    let found = parents.get(path);
    if (!found) {
      found = (db ?? getAdminDb()).doc(path).get().then(parent => {
        const data = parent.data();
        return !!data && !isSanadProtectedConversation(data);
      }).catch(() => false);
      parents.set(path, found);
    }
    return found;
  };
  return async (snap) => {
    checkedMessages.delete(snap);
    const parts = snap.ref.path.split('/');
    if (!mcpJobVisible(parts.at(-2) ?? '', snap.data())) return false;
    if (parts.includes('gateway_messages')) {
      const messagePath = parts.slice(0, parts.indexOf('gateway_messages') + 2).join('/');
      let data = snap.data();
      if (messagePath !== snap.ref.path) {
        try { data = (await (db ?? getAdminDb()).doc(messagePath).get()).data(); } catch { return false; }
      }
      const id = data?.conversationId;
      if (data?.privacy === 'sanad' || typeof id !== 'string' || !id || id.includes('/')
        || !await parentVisible(`gateway_conversations/${id}`)) return false;
      checkedMessages.add(snap);
    }
    for (let i = 0; i < parts.length; i += 2) {
      if (parts[i] !== 'gateway_conversations') continue;
      if (i + 2 === parts.length) {
        const data = snap.data();
        if (data && isSanadProtectedConversation(data)) return false;
      } else {
        const path = parts.slice(0, i + 2).join('/');
        if (!await parentVisible(path)) return false;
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
