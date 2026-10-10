import assert from 'node:assert/strict';
import { handleManualAssignment } from '../whatsapp/manual-assignment';
import { assignConversation } from '../whatsapp/assign';
import type { Firestore } from 'firebase-admin/firestore';

const docs = new Map<string, Record<string, unknown>>();
const notes: string[] = [];
let role = 'admin';
let writes = 0;
const db = {
  collection: (col: string) => ({ doc: (id: string) => ({ path: `${col}/${id}`,
    get: async () => ({ exists: docs.has(`${col}/${id}`), data: () => docs.get(`${col}/${id}`) }),
  }) }),
  runTransaction: async (body: (tx: unknown) => Promise<unknown>) => body({
    get: async (ref: { path: string }) => ({ exists: docs.has(ref.path), data: () => docs.get(ref.path) }),
    update: (ref: { path: string }, fields: Record<string, unknown>) => { writes++; docs.set(ref.path, { ...docs.get(ref.path), ...fields }); },
  }),
} as unknown as Firestore;
const PATCH = (request: { json: () => Promise<any> }) => request.json().then(body => handleManualAssignment(body, { role, uid: 'verifiedOperator', name: 'Verified operator' }, 'whatsapp_conversations', {
  db: () => db,
  assignModerator: async (conversationId, uid, name, collection = 'whatsapp_conversations', reason = 'manual', by, transferLock) => {
    const result = await assignConversation(db, { conversationId, collection, to: uid, name, reason, by, transferLock });
    if (!result.changed) throw new Error(result.reason);
  },
  addConversationNote: async (_id, text) => { notes.push(text); return 'note'; },
}));
const request = (body: Record<string, unknown>) => ({ json: async () => ({ conversationId: 'c', moderatorId: 'new', moderatorName: 'New', ...body }) });
async function main() {
  docs.set('users/new', { role: 'moderator', isActive: true, allowedBrands: ['cveeez'] });
  docs.set('whatsapp_conversations/c', { assignedModerator: 'old', assignedModeratorName: 'Old', ownerLocked: true, ownerModerator: 'old', ownerModeratorName: 'Old' });
  let response = await PATCH(request({ action: 'transfer', transferredBy: 'forged', by: 'forged' }));
  assert.equal(response.status, 200);
  assert.equal(writes, 1, 'assignment, lock and provenance commit in one write');
  const current = docs.get('whatsapp_conversations/c')!;
  assert.equal(current.assignedModerator, 'new');
  assert.equal(current.ownerModerator, 'new');
  assert.equal(current.transferredFrom, 'old');
  assert.equal(current.assignedToAi, false);
  assert(current.assignmentLog);
  assert(notes[0].includes('Verified operator') && !notes[0].includes('forged'));
  role = 'moderator';
  response = await PATCH(request({ action: 'transfer' }));
  assert.equal(response.status, 403);
  assert.equal(writes, 1);
  role = 'admin';
  docs.set('whatsapp_conversations/c', {});
  response = await PATCH(request({ action: 'assign' }));
  assert.equal(response.status, 200);
  assert.equal(docs.get('whatsapp_conversations/c')!.assignedModerator, 'new', 'ordinary assign still writes');
  for (const action of ['assign', 'transfer']) {
    for (const target of [{ role: 'moderator', isActive: false }, { role: 'client', isActive: true }, { role: 'designer', isActive: true }]) {
      docs.set('users/invalid', { ...target, allowedBrands: ['cveeez'] });
      const before: number = writes;
      const rejected = await PATCH(request({ action, moderatorId: 'invalid' }));
      assert.equal(rejected.status, 400);
      assert.match((await rejected.json()).error, /موظف نشط/);
      assert.equal(writes, before);
    }
  }
  console.log('✓ manual assign writes, transfer is atomic with buyer lock/provenance, management guard and token-derived audit identity');
}
main().catch(error => { console.error(error); process.exitCode = 1; });
