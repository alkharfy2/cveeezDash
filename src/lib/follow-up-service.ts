import {
  collection,
  addDoc,
  updateDoc,
  deleteDoc,
  doc,
  query,
  where,
  getDocs,
  getDoc,
  serverTimestamp,
  Firestore,
  orderBy,
  Timestamp,
} from 'firebase/firestore';
import type { Lead, LeadStage, LeadSource } from './types';

const COLLECTION = 'leads';

export async function createLead(
  firestore: Firestore,
  data: {
    clientName: string;
    clientPhone: string;
    clientEmail?: string;
    source: LeadSource;
    assignedModerator: string;
    assignedModeratorName?: string;
    expectedPackage?: string;
    expectedAmount?: number;
    notes?: string;
    createdBy: string;
  }
): Promise<string> {
  const docRef = await addDoc(collection(firestore, COLLECTION), {
    ...data,
    stage: 'new' as LeadStage,
    followUpCount: 0,
    createdAt: serverTimestamp(),
    updatedAt: serverTimestamp(),
  });
  return docRef.id;
}

export async function updateLead(
  firestore: Firestore,
  leadId: string,
  updates: Partial<Omit<Lead, 'id' | 'createdAt' | 'createdBy'>>
): Promise<void> {
  const ref = doc(firestore, COLLECTION, leadId);
  const cleaned: Record<string, unknown> = { updatedAt: serverTimestamp() };
  for (const [k, v] of Object.entries(updates)) {
    if (v !== undefined) cleaned[k] = v;
  }
  await updateDoc(ref, cleaned);
}

export async function moveLead(
  firestore: Firestore,
  leadId: string,
  newStage: LeadStage,
  extra?: { lostReason?: string; taskId?: string }
): Promise<void> {
  const updates: Record<string, unknown> = {
    stage: newStage,
    updatedAt: serverTimestamp(),
  };
  if (newStage === 'lost' && extra?.lostReason) {
    updates.lostReason = extra.lostReason;
  }
  if (newStage === 'sold' && extra?.taskId) {
    updates.taskId = extra.taskId;
  }
  if (newStage === 'in_conversation' || newStage === 'thinking') {
    updates.lastContactDate = serverTimestamp();
    updates.followUpCount = (await getLeadById(firestore, leadId))?.followUpCount
      ? (await getLeadById(firestore, leadId))!.followUpCount + 1
      : 1;
  }
  await updateDoc(doc(firestore, COLLECTION, leadId), updates);
}

export async function deleteLead(
  firestore: Firestore,
  leadId: string
): Promise<void> {
  await deleteDoc(doc(firestore, COLLECTION, leadId));
}

export async function getLeadById(
  firestore: Firestore,
  leadId: string
): Promise<Lead | null> {
  const snap = await getDoc(doc(firestore, COLLECTION, leadId));
  if (!snap.exists()) return null;
  return { id: snap.id, ...snap.data() } as Lead;
}

export async function getAllLeads(firestore: Firestore): Promise<Lead[]> {
  const q = query(
    collection(firestore, COLLECTION),
    orderBy('createdAt', 'desc')
  );
  const snap = await getDocs(q);
  return snap.docs.map((d) => ({ id: d.id, ...d.data() } as Lead));
}

export async function getLeadsByStage(
  firestore: Firestore,
  stage: LeadStage
): Promise<Lead[]> {
  const q = query(
    collection(firestore, COLLECTION),
    where('stage', '==', stage),
    orderBy('createdAt', 'desc')
  );
  const snap = await getDocs(q);
  return snap.docs.map((d) => ({ id: d.id, ...d.data() } as Lead));
}

export async function getLeadsByModerator(
  firestore: Firestore,
  moderatorId: string
): Promise<Lead[]> {
  const q = query(
    collection(firestore, COLLECTION),
    where('assignedModerator', '==', moderatorId),
    orderBy('createdAt', 'desc')
  );
  const snap = await getDocs(q);
  return snap.docs.map((d) => ({ id: d.id, ...d.data() } as Lead));
}
