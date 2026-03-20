import {
  collection,
  addDoc,
  updateDoc,
  doc,
  query,
  where,
  getDocs,
  serverTimestamp,
  Firestore,
  Timestamp,
  getDoc,
  orderBy
} from 'firebase/firestore';
import type { Client, Experience, Task, User } from './types';

/**
 * نوع بيانات العميل مع معلومات آخر مهمة
 */
export interface ClientWithTaskInfo extends Client {
  latestTask?: Task;
  moderatorName?: string;
  designerName?: string;
  taskCount?: number;
}

/**
 * البحث عن عميل بواسطة رقم الهاتف
 */
export async function findClientByPhone(
  firestore: Firestore,
  phone: string
): Promise<Client | null> {
  try {
    const clientsRef = collection(firestore, 'clients');
    const q = query(clientsRef, where('phone', '==', phone));
    const snapshot = await getDocs(q);

    if (snapshot.empty) {
      return null;
    }

    const doc = snapshot.docs[0];
    return { id: doc.id, ...doc.data() } as Client;
  } catch (error) {
    console.error('Error finding client by phone:', error);
    throw error;
  }
}

/**
 * البحث عن عميل بواسطة الاسم
 */
export async function findClientsByName(
  firestore: Firestore,
  name: string
): Promise<Client[]> {
  try {
    const clientsRef = collection(firestore, 'clients');
    const snapshot = await getDocs(clientsRef);



    // Filter by name (case insensitive)
    const clients = snapshot.docs
      .map(doc => ({ id: doc.id, ...doc.data() } as Client))
      .filter(client =>
        client.name.toLowerCase().includes(name.toLowerCase())
      );

    return clients;
  } catch (error) {
    console.error('Error finding clients by name:', error);
    throw error;
  }
}

/**
 * إنشاء عميل جديد
 */
export async function createClient(
  firestore: Firestore,
  clientData: {
    name: string;
    phone: string;
    email?: string;
    whatsapp?: string;
    address?: string;
    education?: string;
    jobTitle?: string;
    skills?: string;
    skillsList?: string[];
    experience?: string;
    experienceList?: Experience[];
    notes?: string;
    // حقول جديدة
    linkedIn?: string;
    country?: string;
    birthYear?: number;
    campaignId?: string;
  }
): Promise<string> {
  try {
    const clientsRef = collection(firestore, 'clients');

    // Remove undefined fields (Firestore doesn't accept undefined values)
    const cleanedData: any = {
      name: clientData.name,
      phone: clientData.phone,
      totalTasks: 0,
      completedTasks: 0,
      totalSpent: 0,
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    };

    // Only add optional fields if they have values
    if (clientData.email) cleanedData.email = clientData.email;
    if (clientData.whatsapp) cleanedData.whatsapp = clientData.whatsapp;
    if (clientData.address) cleanedData.address = clientData.address;
    if (clientData.education) cleanedData.education = clientData.education;
    if (clientData.jobTitle) cleanedData.jobTitle = clientData.jobTitle;
    if (clientData.skills) cleanedData.skills = clientData.skills;
    if (clientData.skillsList?.length) cleanedData.skillsList = clientData.skillsList;
    if (clientData.experience) cleanedData.experience = clientData.experience;
    if (clientData.experienceList?.length) cleanedData.experienceList = clientData.experienceList;
    if (clientData.notes) cleanedData.notes = clientData.notes;
    // حقول جديدة
    if (clientData.linkedIn) cleanedData.linkedIn = clientData.linkedIn;
    if (clientData.country) cleanedData.country = clientData.country;
    if (clientData.birthYear) cleanedData.birthYear = clientData.birthYear;
    if (clientData.campaignId) cleanedData.campaignId = clientData.campaignId;

    const docRef = await addDoc(clientsRef, cleanedData);

    return docRef.id;
  } catch (error) {
    console.error('Error creating client:', error);
    throw error;
  }
}

/**
 * تحديث معلومات العميل
 */
export async function updateClient(
  firestore: Firestore,
  clientId: string,
  updates: Partial<Client>
): Promise<void> {
  try {
    const clientRef = doc(firestore, 'clients', clientId);

    // Remove undefined fields
    const cleanedUpdates: any = { updatedAt: serverTimestamp() };

    Object.keys(updates).forEach((key) => {
      const value = (updates as any)[key];
      if (value !== undefined) {
        cleanedUpdates[key] = value;
      }
    });

    await updateDoc(clientRef, cleanedUpdates);
  } catch (error) {
    console.error('Error updating client:', error);
    throw error;
  }
}

/**
 * تحديث إحصائيات العميل بعد إضافة مهمة
 */
export async function updateClientStats(
  firestore: Firestore,
  clientId: string,
  taskTotal: number,
  isCompleted: boolean = false
): Promise<void> {
  try {
    const clientRef = doc(firestore, 'clients', clientId);
    const clientSnap = await getDoc(clientRef);

    if (!clientSnap.exists()) {
      console.error('Client not found:', clientId);
      return;
    }

    const client = clientSnap.data() as Client;

    await updateDoc(clientRef, {
      totalTasks: (client.totalTasks || 0) + 1,
      completedTasks: isCompleted ? (client.completedTasks || 0) + 1 : client.completedTasks,
      totalSpent: (client.totalSpent || 0) + taskTotal,
      lastTaskDate: serverTimestamp(),
      updatedAt: serverTimestamp(),
    });
  } catch (error) {
    console.error('Error updating client stats:', error);
    throw error;
  }
}

/**
 * الحصول على جميع العملاء
 */
export async function getAllClients(firestore: Firestore): Promise<Client[]> {
  try {
    const clientsRef = collection(firestore, 'clients');
    const snapshot = await getDocs(clientsRef);

    return snapshot.docs.map(doc => ({
      id: doc.id,
      ...doc.data()
    } as Client));
  } catch (error) {
    console.error('Error getting all clients:', error);
    throw error;
  }
}

/**
 * الحصول على عميل بواسطة ID
 */
export async function getClientById(
  firestore: Firestore,
  clientId: string
): Promise<Client | null> {
  try {
    const clientRef = doc(firestore, 'clients', clientId);
    const clientSnap = await getDoc(clientRef);

    if (!clientSnap.exists()) {
      return null;
    }

    return { id: clientSnap.id, ...clientSnap.data() } as Client;
  } catch (error) {
    console.error('Error getting client by ID:', error);
    throw error;
  }
}

/**
 * إنشاء أو تحديث عميل (upsert)
 * يبحث عن العميل بالهاتف، إن وُجد يُحدثه، وإلا يُنشئ جديد
 */
export async function upsertClient(
  firestore: Firestore,
  clientData: {
    name: string;
    phone: string;
    email?: string;
    whatsapp?: string;
    address?: string;
    education?: string;
    jobTitle?: string;
    skills?: string;
    skillsList?: string[];
    experience?: string;
    experienceList?: Experience[];
    notes?: string;
    // حقول جديدة
    linkedIn?: string;
    country?: string;
    birthYear?: number;
    campaignId?: string;
  }
): Promise<string> {
  try {
    // البحث عن العميل بالهاتف
    const existingClient = await findClientByPhone(firestore, clientData.phone);

    if (existingClient) {
      // تحديث العميل الموجود
      await updateClient(firestore, existingClient.id, clientData);
      return existingClient.id;
    } else {
      // إنشاء عميل جديد
      return await createClient(firestore, clientData);
    }
  } catch (error) {
    console.error('Error upserting client:', error);
    throw error;
  }
}

/**
 * جلب جميع العملاء مع معلومات مهامهم
 */
export async function getClientsWithTasks(
  firestore: Firestore
): Promise<ClientWithTaskInfo[]> {
  try {
    // جلب جميع العملاء
    const clientsRef = collection(firestore, 'clients');
    const clientsSnapshot = await getDocs(clientsRef);

    // جلب جميع المهام
    const tasksRef = collection(firestore, 'tasks');
    const tasksSnapshot = await getDocs(tasksRef);
    const allTasks = tasksSnapshot.docs.map(doc => ({
      id: doc.id,
      ...doc.data()
    } as Task));

    // جلب جميع المستخدمين للحصول على أسماء المودريتور والمصمم
    const usersRef = collection(firestore, 'users');
    const usersSnapshot = await getDocs(usersRef);
    const usersMap = new Map<string, User>();
    usersSnapshot.docs.forEach(doc => {
      const user = { id: doc.id, ...doc.data() } as User;
      usersMap.set(user.uid, user);
    });

    // دمج البيانات
    const clientsWithTasks: ClientWithTaskInfo[] = clientsSnapshot.docs.map(doc => {
      const client = { id: doc.id, ...doc.data() } as Client;

      // جلب مهام هذا العميل
      const clientTasks = allTasks.filter(task => task.clientId === client.id);

      // ترتيب المهام حسب التاريخ والحصول على آخر مهمة
      const latestTask = clientTasks.sort((a, b) => {
        const dateA = a.taskDate?.toMillis() || 0;
        const dateB = b.taskDate?.toMillis() || 0;
        return dateB - dateA;
      })[0];

      return {
        ...client,
        latestTask,
        moderatorName: latestTask ? usersMap.get(latestTask.moderatorId)?.name : undefined,
        designerName: latestTask ? usersMap.get(latestTask.designerId)?.name : undefined,
        taskCount: clientTasks.length
      };
    });

    return clientsWithTasks;
  } catch (error) {
    console.error('Error getting clients with tasks:', error);
    throw error;
  }
}

/**
 * جلب مهام عميل محدد
 */
export async function getClientTasks(
  firestore: Firestore,
  clientId: string
): Promise<Task[]> {
  try {
    const tasksRef = collection(firestore, 'tasks');
    const q = query(
      tasksRef,
      where('clientId', '==', clientId),
      orderBy('taskDate', 'desc')
    );
    const snapshot = await getDocs(q);

    return snapshot.docs.map(doc => ({
      id: doc.id,
      ...doc.data()
    } as Task));
  } catch (error) {
    console.error('Error getting client tasks:', error);
    throw error;
  }
}
