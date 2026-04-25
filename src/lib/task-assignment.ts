import { Firestore, collection, query, where, getDocs, Timestamp } from 'firebase/firestore';
import type { ServiceType } from './types';

// ──────────────────────────────────────────────
//  أنواع خوارزمية التوزيع الذكي
// ──────────────────────────────────────────────

export interface DesignerScore {
  uid: string;
  name: string;
  score: number;
  breakdown: ScoreBreakdown;
  blocked: boolean;
  blockReason?: string;
  // بيانات خام
  currentLoad: number;
  rejectionRate: number;
  avgDeliveryHours: number;
  isTrainee: boolean;
  maxDailyTasks: number;
  todayTasks: number;
  serviceExpertise: string[];
  priorityWeight: number;
}

export interface ScoreBreakdown {
  expertiseBonus: number;    // +30 لو متخصص بنوع الخدمة
  rejectionPenalty: number;  // -50 لكل 10%
  loadPenalty: number;       // -10 لكل تاسك نشط
  speedBonus: number;        // +20 لو أقل من 12 ساعة
  priorityBonus: number;     // 0-100 أولوية يدوية من الأدمن
  baseScore: number;         // 100 (البداية)
}

export interface AssignmentResult {
  designers: DesignerScore[];
  recommended: DesignerScore | null;
}

// ──────────────────────────────────────────────
//  الدالة الرئيسية: حساب أفضل مصمم
// ──────────────────────────────────────────────

export async function calculateSmartAssignment(
  firestore: Firestore,
  serviceType?: ServiceType,
): Promise<AssignmentResult> {
  // 1. جلب المصممين النشطين
  const designersQuery = query(
    collection(firestore, 'users'),
    where('role', '==', 'designer'),
    where('isActive', '==', true),
  );
  const designersSnap = await getDocs(designersQuery);
  const designers = designersSnap.docs.map((doc) => ({
    id: doc.id,
    ...doc.data(),
  })) as any[];

  if (designers.length === 0) {
    return { designers: [], recommended: null };
  }

  // 2. جلب التاسكات النشطة لحساب الحمل
  const activeTasksQuery = query(
    collection(firestore, 'tasks'),
    where('status', 'in', ['new', 'in_progress', 'submitted', 'to_review', 'revision']),
  );
  const activeTasksSnap = await getDocs(activeTasksQuery);
  const activeTasks = activeTasksSnap.docs.map((d) => d.data());

  // 3. جلب التاسكات المكتملة (آخر 30 يوم) لحساب السرعة
  const thirtyDaysAgo = Timestamp.fromDate(new Date(Date.now() - 30 * 24 * 60 * 60 * 1000));
  const completedTasksQuery = query(
    collection(firestore, 'tasks'),
    where('status', '==', 'done'),
    where('completedAt', '>=', thirtyDaysAgo),
  );
  const completedTasksSnap = await getDocs(completedTasksQuery);
  const completedTasks = completedTasksSnap.docs.map((d) => d.data());

  // 4. جلب الرفض (آخر 30 يوم)
  const rejectionsQuery = query(
    collection(firestore, 'rejections'),
    where('createdAt', '>=', thirtyDaysAgo),
  );
  let rejections: any[] = [];
  try {
    const rejectionsSnap = await getDocs(rejectionsQuery);
    rejections = rejectionsSnap.docs.map((d) => d.data());
  } catch {
    // المجموعة قد لا تكون موجودة بعد
  }

  // 5. حساب بداية اليوم لحساب الحد اليومي
  const todayStart = new Date();
  todayStart.setHours(0, 0, 0, 0);
  const todayTimestamp = Timestamp.fromDate(todayStart);

  // 6. حساب الدرجات لكل مصمم
  const scores: DesignerScore[] = designers.map((designer) => {
    const uid = designer.uid;
    const isTrainee = designer.isTrainee === true;
    const maxDaily = designer.maxDailyTasks ?? (isTrainee ? 3 : 5);
    const expertise: string[] = designer.serviceExpertise ?? [];
    const priorityWeight: number = designer.priorityWeight ?? 0;

    // ─ الحمل الحالي ─
    const currentLoad = activeTasks.filter((t) => t.designerId === uid).length;

    // ─ تاسكات اليوم ─
    const todayTasks = activeTasks.filter((t) => {
      if (t.designerId !== uid) return false;
      const created = t.createdAt;
      if (!created) return false;
      const d = created.toDate ? created.toDate() : new Date(created);
      return d >= todayStart;
    }).length + completedTasks.filter((t) => {
      if (t.designerId !== uid) return false;
      const completed = t.completedAt;
      if (!completed) return false;
      const d = completed.toDate ? completed.toDate() : new Date(completed);
      return d >= todayStart;
    }).length;

    // ─ نسبة الرفض ─
    const designerRejections = rejections.filter((r) => r.designerId === uid).length;
    const designerCompleted = completedTasks.filter((t) => t.designerId === uid).length;
    const totalDelivered = designerCompleted + designerRejections;
    const rejectionRate = totalDelivered > 0 ? (designerRejections / totalDelivered) * 100 : 0;

    // ─ متوسط سرعة التسليم (بالساعات) ─
    const designerDoneTasks = completedTasks.filter((t) => t.designerId === uid);
    let avgDeliveryHours = 24; // افتراضي
    if (designerDoneTasks.length > 0) {
      const totalHours = designerDoneTasks.reduce((sum, t) => {
        if (!t.createdAt || !t.completedAt) return sum;
        const start = t.createdAt.toDate ? t.createdAt.toDate() : new Date(t.createdAt);
        const end = t.completedAt.toDate ? t.completedAt.toDate() : new Date(t.completedAt);
        return sum + (end.getTime() - start.getTime()) / (1000 * 60 * 60);
      }, 0);
      avgDeliveryHours = totalHours / designerDoneTasks.length;
    }

    // ──────── حساب الدرجة ────────
    const BASE = 100;

    // (3) التخصص: +30 لو متخصص
    const expertiseBonus = serviceType && expertise.includes(serviceType) ? 30 : 0;

    // (4) نسبة الرفض: -50 لكل 10%
    const rejectionPenalty = -Math.floor(rejectionRate / 10) * 50;

    // (5) الحمل: عقوبة نسبية من السعة اليومية (أقصى -50)
    const loadRatio = maxDaily > 0 ? currentLoad / maxDaily : 1;
    const loadPenalty = -Math.round(Math.min(loadRatio, 2) * 25);

    // (6) السرعة: +20 لو أقل من 12 ساعة
    const speedBonus = avgDeliveryHours < 12 ? 20 : 0;

    // (7) الأولوية اليدوية: 0-100 من الأدمن
    const priorityBonus = Math.min(Math.max(priorityWeight, 0), 100);

    const score = BASE + expertiseBonus + rejectionPenalty + loadPenalty + speedBonus + priorityBonus;

    // ──────── التحقق من الحظر ────────
    let blocked = false;
    let blockReason: string | undefined;

    // (1) الحد اليومي
    if (todayTasks >= maxDaily) {
      blocked = true;
      blockReason = `وصل الحد اليومي (${maxDaily})`;
    }

    // (2) المتدربين: ATS فقط في أول أسبوعين
    if (isTrainee && serviceType) {
      const createdAt = designer.createdAt;
      const twoWeeksAgo = new Date(Date.now() - 14 * 24 * 60 * 60 * 1000);
      const joinDate = createdAt?.toDate ? createdAt.toDate() : new Date(createdAt);
      const isNewTrainee = joinDate > twoWeeksAgo;

      if (isNewTrainee && !serviceType.includes('ATS')) {
        blocked = true;
        blockReason = 'متدرب جديد — ATS فقط';
      }
    }

    return {
      uid,
      name: designer.name || designer.email || uid,
      score,
      breakdown: {
        baseScore: BASE,
        expertiseBonus,
        rejectionPenalty,
        loadPenalty,
        speedBonus,
        priorityBonus,
      },
      blocked,
      blockReason,
      currentLoad,
      rejectionRate,
      avgDeliveryHours,
      isTrainee,
      maxDailyTasks: maxDaily,
      todayTasks,
      serviceExpertise: expertise,
      priorityWeight: priorityWeight,
    };
  });

  // 7. الترتيب: غير المحظورين أولاً، ثم بالدرجة تنازلياً
  scores.sort((a, b) => {
    if (a.blocked !== b.blocked) return a.blocked ? 1 : -1;
    return b.score - a.score;
  });

  const recommended = scores.find((s) => !s.blocked) ?? null;

  return { designers: scores, recommended };
}
