import * as functions from 'firebase-functions';
import * as admin from 'firebase-admin';

// Initialize Firebase Admin
admin.initializeApp();

/**
 * Cloud Function: Send Push Notification
 * Triggered when a new notification document is created in Firestore
 */
export const sendNotification = functions.firestore
  .document('notifications/{notificationId}')
  .onCreate(async (snapshot, context) => {
    try {
      const notification = snapshot.data();
      const userId = notification.userId;

      functions.logger.info('Processing notification for user:', userId);

      // Get user's FCM token from Firestore
      const userDoc = await admin.firestore()
        .collection('users')
        .where('uid', '==', userId)
        .limit(1)
        .get();

      if (userDoc.empty) {
        functions.logger.warn('User not found:', userId);
        return null;
      }

      const userData = userDoc.docs[0].data();
      const fcmToken = userData?.fcmToken;

      if (!fcmToken) {
        functions.logger.info('No FCM token for user:', userId);
        return null;
      }

      // Prepare the message
      const message: admin.messaging.Message = {
        notification: {
          title: notification.title || 'إشعار جديد',
          body: notification.message || notification.body || '',
        },
        data: {
          link: notification.link || '/dashboard/notifications',
          type: notification.type || 'general',
          taskId: notification.taskId || '',
          notificationId: snapshot.id,
        },
        token: fcmToken,
        android: {
          notification: {
            icon: 'notification_icon',
            color: '#673AB7',
            clickAction: 'FLUTTER_NOTIFICATION_CLICK',
          },
        },
        apns: {
          payload: {
            aps: {
              badge: 1,
              sound: 'default',
            },
          },
        },
        webpush: {
          notification: {
            icon: '/icon-192.png',
            badge: '/badge-72.png',
          },
          fcmOptions: {
            link: notification.link || '/dashboard/notifications',
          },
        },
      };

      // Send the message
      const response = await admin.messaging().send(message);
      functions.logger.info('Successfully sent message:', response);

      return response;
    } catch (error) {
      functions.logger.error('Error sending notification:', error);
      return null;
    }
  });

/**
 * Cloud Function: Check Overdue Tasks — 3-Level Delay Alerts
 * Runs every hour. Levels are based on the FRACTION of the promised delivery
 * window elapsed (dueDate = taskDate + max(deliveryTime hours)), so a 3h task and
 * a 72h task escalate fairly:
 *   warning  (>=50% of window): designer only
 *   urgent   (>=80% of window): designer + team_leader
 *   critical (>=100%, overdue): designer + team_leader + moderator, marks "delayed"
 * Falls back to createdAt+24h when dueDate is missing.
 * Duplicate prevention via task.delayAlertLevel field.
 */
export const checkOverdueTasks = functions.pubsub
  .schedule('every 1 hours')
  .timeZone('Africa/Cairo')
  .onRun(async (context) => {
    try {
      functions.logger.info('Starting 3-level delay alerts check');

      const now = admin.firestore.Timestamp.now();
      const nowMs = now.toMillis();

      // Tasks in active statuses
      const activeTasks = await admin.firestore()
        .collection('tasks')
        .where('status', 'in', ['new', 'in_progress', 'submitted', 'to_review'])
        .get();

      functions.logger.info(`Checking ${activeTasks.size} active tasks for delays`);

      // Get all team_leader user IDs (for urgent/critical)
      const teamLeaders = await admin.firestore()
        .collection('users')
        .where('role', '==', 'team_leader')
        .get();
      const leaderIds = teamLeaders.docs.map((d) => d.data().uid);

      const promises: Promise<any>[] = [];

      for (const taskDoc of activeTasks.docs) {
        const task = taskDoc.data();
        const createdAtMs = task.createdAt?.toMillis?.() ?? 0;
        const dueMs = task.dueDate?.toMillis?.() ?? 0;

        // SLA window length (hours) from the requested services — same parser as
        // create-task (dueDate = taskDate + max(deliveryTime hours)).
        const slaHours = Array.isArray(task.services) && task.services.length
          ? Math.max(...task.services.map((s: any) => {
              const m = String(s?.deliveryTime ?? '').match(/\d+/);
              return m ? parseInt(m[0], 10) : 24;
            }))
          : 24;

        // Escalate by FRACTION of the promised delivery window (dueDate basis) so
        // a 3h task and a 72h task are treated fairly. Fall back to createdAt+24h
        // only when dueDate is missing.
        let ratio: number;
        if (dueMs) {
          const windowMs = slaHours * 60 * 60 * 1000;
          ratio = windowMs > 0 ? 1 - (dueMs - nowMs) / windowMs : 1;
        } else if (createdAtMs) {
          ratio = (nowMs - createdAtMs) / (24 * 60 * 60 * 1000);
        } else {
          continue;
        }
        const pct = Math.max(0, Math.round(ratio * 100));

        const currentLevel: string = task.delayAlertLevel || 'none';
        const taskLink = `/dashboard/tasks/${taskDoc.id}`;
        const taskLabel = `"${task.clientName}" #${(task.taskId || taskDoc.id).slice(-8)}`;

        // Determine new level: warning@50% urgent@80% critical@100% (overdue)
        let newLevel: string | null = null;
        if (ratio >= 1 && currentLevel !== 'critical') {
          newLevel = 'critical';
        } else if (ratio >= 0.8 && currentLevel !== 'critical' && currentLevel !== 'urgent') {
          newLevel = 'urgent';
        } else if (ratio >= 0.5 && currentLevel === 'none') {
          newLevel = 'warning';
        }

        if (!newLevel) continue;

        // ── warning (50% of window): designer only ──
        if (newLevel === 'warning') {
          promises.push(
            admin.firestore().collection('notifications').add({
              userId: task.designerId,
              title: '⏰ تنبيه تأخر — مهمة قاربت الموعد',
              message: `المهمة ${taskLabel} استهلكت ${pct}% من وقت التسليم. يرجى الإسراع.`,
              link: taskLink, taskId: taskDoc.id,
              type: 'task', isRead: false, createdAt: now,
            })
          );
        }

        // ── urgent (80% of window): designer + team_leaders ──
        if (newLevel === 'urgent') {
          promises.push(
            admin.firestore().collection('notifications').add({
              userId: task.designerId,
              title: '🟠 تأخر عاجل!',
              message: `المهمة ${taskLabel} استهلكت ${pct}% من وقت التسليم — يجب التسليم قريباً!`,
              link: taskLink, taskId: taskDoc.id,
              type: 'task', isRead: false, createdAt: now,
            })
          );
          for (const lid of leaderIds) {
            promises.push(
              admin.firestore().collection('notifications').add({
                userId: lid,
                title: '🟠 تأخر عاجل — تحتاج متابعة',
                message: `المهمة ${taskLabel} استهلكت ${pct}% من وقت التسليم بدون تسليم.`,
                link: taskLink, taskId: taskDoc.id,
                type: 'task', isRead: false, createdAt: now,
              })
            );
          }
        }

        // ── critical (deadline passed): designer + team_leaders + moderator + mark delayed ──
        if (newLevel === 'critical') {
          const recipients = [task.designerId, task.moderatorId, ...leaderIds];
          const uniqueRecipients = [...new Set(recipients.filter(Boolean))];
          for (const uid of uniqueRecipients) {
            promises.push(
              admin.firestore().collection('notifications').add({
                userId: uid,
                title: '🔴 تأخر حرج — تجاوزت موعد التسليم!',
                message: `المهمة ${taskLabel} تجاوزت موعد التسليم المتفق عليه. تم تصنيفها "متأخرة".`,
                link: taskLink, taskId: taskDoc.id,
                type: 'task', isRead: false, createdAt: now,
              })
            );
          }
        }

        // Update task with new delay level (+ mark delayed at critical)
        const updateData: Record<string, any> = {
          delayAlertLevel: newLevel,
          delayAlertAt: now,
        };
        if (newLevel === 'critical') {
          updateData.isDelayed = true;
        }
        promises.push(
          admin.firestore().collection('tasks').doc(taskDoc.id).update(updateData)
        );
      }

      await Promise.all(promises);
      functions.logger.info(`Processed delay alerts, ${promises.length} operations`);

      return null;
    } catch (error) {
      functions.logger.error('Error checking delay alerts:', error);
      return null;
    }
  });

/**
 * Cloud Function: Send Welcome Notification
 * Triggered when a new user is created
 */
export const sendWelcomeNotification = functions.firestore
  .document('users/{userId}')
  .onCreate(async (snapshot, context) => {
    try {
      const user = snapshot.data();
      const now = admin.firestore.Timestamp.now();

      // Create welcome notification
      await admin.firestore().collection('notifications').add({
        userId: user.uid,
        title: 'مرحباً بك في Cveeez! 🎉',
        message: `أهلاً ${user.name}، نحن سعداء بانضمامك إلى نظام Cveeez لإدارة السير الذاتية.`,
        body: 'يمكنك الآن البدء في استكشاف النظام والاستفادة من جميع المميزات المتاحة.',
        link: '/dashboard',
        type: 'system',
        isRead: false,
        createdAt: now,
      });

      functions.logger.info('Welcome notification sent to:', user.uid);

      return null;
    } catch (error) {
      functions.logger.error('Error sending welcome notification:', error);
      return null;
    }
  });

/**
 * Cloud Function: Auto Client Feedback
 * When task status changes to "done", waits 2 hours then sends moderator
 * a notification with a ready-to-copy WhatsApp message & direct link.
 */
export const autoClientFeedback = functions.firestore
  .document('tasks/{taskId}')
  .onUpdate(async (change, context) => {
    try {
      const before = change.before.data();
      const after = change.after.data();

      // Only trigger when status changes to "done" and feedback not already sent
      if (before.status === after.status || after.status !== 'done') return null;
      if (after.feedbackSent) return null;

      const taskId = context.params.taskId;
      const now = admin.firestore.Timestamp.now();

      // Mark feedbackSent immediately to prevent duplicates
      await change.after.ref.update({ feedbackSent: true });

      // Build WhatsApp message
      const clientName = after.clientName || 'العميل';
      const clientPhone = (after.clientPhone || after.clientWhatsapp || '').replace(/[^0-9]/g, '');
      const taskDisplayId = (after.taskId || taskId).slice(-8);

      const waMessage = encodeURIComponent(
        `مرحباً ${clientName} 👋\n` +
        `تم الانتهاء من خدمتك بنجاح ✅\n` +
        `نتمنى أن تكون راضي/ة عن العمل.\n\n` +
        `نقدّر لو تقيّم تجربتك معنا (من 1 لـ 5 ⭐):\n` +
        `1️⃣ 2️⃣ 3️⃣ 4️⃣ 5️⃣\n\n` +
        `وأي ملاحظات تانية نحب نسمعها 🙏\n` +
        `شكراً لاختيارك Cveeez! 💜`
      );

      const waLink = clientPhone
        ? `https://wa.me/${clientPhone}?text=${waMessage}`
        : '';

      // Create notification for moderator (after 2 hours delay via Cloud Tasks
      // — we use a simple timestamp approach: the notification is created now
      // but instructs moderator to send after 2 hours)
      await admin.firestore().collection('notifications').add({
        userId: after.moderatorId,
        title: '📋 وقت جمع تقييم العميل',
        message: `المهمة "${clientName}" (#${taskDisplayId}) اكتملت. يرجى التواصل مع العميل لجمع التقييم.`,
        body: waLink
          ? `رابط واتساب مباشر: ${waLink}`
          : `لم يتوفر رقم واتساب للعميل — تواصل يدوياً.`,
        link: `/dashboard/tasks/${taskId}`,
        taskId: taskId,
        type: 'task',
        isRead: false,
        // Note: createdAt is set 2 hours in the future so the notification
        // appears later in the moderator's feed, simulating a delayed reminder.
        createdAt: admin.firestore.Timestamp.fromMillis(now.toMillis() + 2 * 60 * 60 * 1000),
        feedbackData: {
          clientName,
          clientPhone: clientPhone || null,
          waLink: waLink || null,
          waMessageText: decodeURIComponent(waMessage),
        },
      });

      functions.logger.info(`Feedback notification queued for task ${taskId}`);
      return null;
    } catch (error) {
      functions.logger.error('Error in autoClientFeedback:', error);
      return null;
    }
  });

/**
 * Cloud Function: Award Gamification Points on task completion.
 * When a task transitions to "done", grant the designer points (base + on-time +
 * perfect-rating bonuses), update level + badges, and stamp task.pointsAwarded to
 * prevent double-award. Reads/writes users/{designerId}.points (the same shape the
 * leaderboard renders). Idempotent via the pointsAwarded flag + a transaction.
 */
export const awardPointsOnTaskDone = functions.firestore
  .document('tasks/{taskId}')
  .onUpdate(async (change, context) => {
    try {
      const before = change.before.data();
      const after = change.after.data();
      if (before.status === after.status || after.status !== 'done') return null;
      if (after.pointsAwarded) return null;
      const designerId = after.designerId as string | undefined;
      if (!designerId) return null;

      // Stamp immediately so retries / the re-trigger from this very update no-op.
      await change.after.ref.update({ pointsAwarded: true });

      const onTime = after.completedAt?.toMillis && after.dueDate?.toMillis
        ? after.completedAt.toMillis() <= after.dueDate.toMillis()
        : false;
      const rating = after.clientFeedback?.rating || 0;
      const perfect = rating >= 5;

      const POINTS = { TASK_COMPLETED: 10, ON_TIME_BONUS: 5, PERFECT_RATING_BONUS: 15 };
      let earned = POINTS.TASK_COMPLETED;
      if (onTime) earned += POINTS.ON_TIME_BONUS;
      if (perfect) earned += POINTS.PERFECT_RATING_BONUS;

      const userRef = admin.firestore().collection('users').doc(designerId);
      await admin.firestore().runTransaction(async (tx) => {
        const snap = await tx.get(userRef);
        const p = (snap.data()?.points || {}) as Record<string, any>;

        const totalPoints = (p.totalPoints || 0) + earned;
        const currentMonthPoints = (p.currentMonthPoints || 0) + earned;
        const tasksCompleted = (p.tasksCompleted || 0) + 1;
        const onTimeDeliveries = (p.onTimeDeliveries || 0) + (onTime ? 1 : 0);
        const perfectRatings = (p.perfectRatings || 0) + (perfect ? 1 : 0);

        const level =
          totalPoints >= 10000 ? 'master'
          : totalPoints >= 4000 ? 'expert'
          : totalPoints >= 1500 ? 'senior'
          : totalPoints >= 500 ? 'mid'
          : totalPoints >= 100 ? 'junior'
          : 'beginner';

        const badges = new Set<string>(Array.isArray(p.badges) ? p.badges : []);
        if (tasksCompleted >= 1) badges.add('first_task');
        if (tasksCompleted >= 50) badges.add('task_master_50');
        if (tasksCompleted >= 100) badges.add('task_master_100');
        if (tasksCompleted >= 500) badges.add('task_master_500');
        if (onTimeDeliveries >= 10) badges.add('speed_demon');
        if (perfectRatings >= 10) badges.add('perfectionist');

        tx.set(userRef, {
          points: {
            ...p,
            totalPoints,
            currentMonthPoints,
            tasksCompleted,
            onTimeDeliveries,
            perfectRatings,
            level,
            badges: Array.from(badges),
            streak: p.streak || 0,
            lastActivityDate: admin.firestore.Timestamp.now(),
          },
        }, { merge: true });
      });

      functions.logger.info(`Awarded ${earned} points to designer ${designerId} (task ${context.params.taskId})`);
      return null;
    } catch (error) {
      functions.logger.error('Error in awardPointsOnTaskDone:', error);
      return null;
    }
  });

/**
 * Cloud Function: Clean Old Notifications (Scheduled)
 * Runs daily to delete read notifications older than 30 days
 */
export const cleanOldNotifications = functions.pubsub
  .schedule('every 24 hours')
  .timeZone('Africa/Cairo')
  .onRun(async (context) => {
    try {
      functions.logger.info('Starting old notifications cleanup');

      const thirtyDaysAgo = admin.firestore.Timestamp.fromMillis(
        Date.now() - (30 * 24 * 60 * 60 * 1000)
      );

      // Get old read notifications
      const oldNotifications = await admin.firestore()
        .collection('notifications')
        .where('isRead', '==', true)
        .where('createdAt', '<', thirtyDaysAgo)
        .get();

      functions.logger.info(`Found ${oldNotifications.size} old notifications to delete`);

      // Delete in batches of 500 (Firestore batch limit)
      const docs = oldNotifications.docs;
      for (let i = 0; i < docs.length; i += 500) {
        const chunk = docs.slice(i, i + 500);
        const batch = admin.firestore().batch();
        chunk.forEach((doc) => {
          batch.delete(doc.ref);
        });
        await batch.commit();
      }

      functions.logger.info(`Deleted ${oldNotifications.size} old notifications`);

      return null;
    } catch (error) {
      functions.logger.error('Error cleaning old notifications:', error);
      return null;
    }
  });

/**
 * Cloud Function: Generate Daily Report (Scheduled)
 * Runs every day at 5:00 PM Cairo time (UTC+2)
 * Collects: completed tasks, rejection rate, avg delivery,
 * per-designer performance, trainee status, top rejection reason.
 * Saves to daily-reports collection and notifies admin + team_leader.
 */
export const generateDailyReport = functions.pubsub
  .schedule('0 17 * * *')  // 5:00 PM
  .timeZone('Africa/Cairo')
  .onRun(async (context) => {
    try {
      functions.logger.info('Generating daily report');

      const now = admin.firestore.Timestamp.now();
      const todayStart = new Date();
      todayStart.setHours(0, 0, 0, 0);
      const todayTs = admin.firestore.Timestamp.fromDate(todayStart);

      // Fetch data (tasks only from last 60 days for performance)
      const sixtyDaysAgo = admin.firestore.Timestamp.fromMillis(
        Date.now() - (60 * 24 * 60 * 60 * 1000)
      );
      const [tasksSnap, rejectionsSnap, designersSnap] = await Promise.all([
        admin.firestore().collection('tasks')
          .where('createdAt', '>=', sixtyDaysAgo).get(),
        admin.firestore().collection('rejections')
          .where('createdAt', '>=', todayTs).get(),
        admin.firestore().collection('users')
          .where('role', '==', 'designer')
          .where('isActive', '==', true).get(),
      ]);

      const allTasks = tasksSnap.docs.map((d) => d.data());
      const todayRejections = rejectionsSnap.docs.map((d) => d.data());

      // Today's completed
      const todayCompleted = allTasks.filter((t) => {
        if (t.status !== 'done') return false;
        const ms = t.completedAt?.toMillis?.() ?? 0;
        return ms >= todayTs.toMillis();
      });

      // Rejection rate
      const todayDelivered = todayCompleted.length + todayRejections.length;
      const rejectionRate = todayDelivered > 0
        ? (todayRejections.length / todayDelivered) * 100
        : 0;

      // Average delivery time (hours)
      let avgDelivery = 0;
      if (todayCompleted.length > 0) {
        const totalHours = todayCompleted.reduce((sum, t) => {
          const created = t.createdAt?.toMillis?.() ?? 0;
          const completed = t.completedAt?.toMillis?.() ?? 0;
          return sum + (completed - created) / (1000 * 60 * 60);
        }, 0);
        avgDelivery = totalHours / todayCompleted.length;
      }

      // Per-designer stats
      const designerStats = designersSnap.docs.map((d) => {
        const data = d.data();
        const uid = data.uid;
        const completed = todayCompleted.filter((t) => t.designerId === uid).length;
        const rejected = todayRejections.filter((r) => r.designerId === uid).length;
        return {
          uid,
          name: data.name || data.email || uid,
          isTrainee: data.isTrainee === true,
          completed,
          rejected,
          rejRate: (completed + rejected) > 0
            ? (rejected / (completed + rejected)) * 100
            : 0,
        };
      });

      // Top rejection reason
      const reasonCounts: Record<string, number> = {};
      todayRejections.forEach((r) => {
        const reason = r.category || 'غير محدد';
        reasonCounts[reason] = (reasonCounts[reason] || 0) + 1;
      });
      const topReason = Object.entries(reasonCounts)
        .sort((a, b) => b[1] - a[1])[0];

      // Active tasks
      const activeTasks = allTasks.filter((t) =>
        ['new', 'in_progress', 'submitted', 'to_review'].includes(t.status)
      ).length;

      // Delayed tasks
      const delayedTasks = allTasks.filter((t) => t.isDelayed && t.status !== 'done').length;

      // Build report
      const report = {
        date: todayStart.toISOString().split('T')[0],
        createdAt: now,
        totalCompleted: todayCompleted.length,
        totalRejections: todayRejections.length,
        rejectionRate: Math.round(rejectionRate * 10) / 10,
        avgDeliveryHours: Math.round(avgDelivery * 10) / 10,
        activeTasks,
        delayedTasks,
        activeDesigners: designersSnap.size,
        topRejectionReason: topReason ? { reason: topReason[0], count: topReason[1] } : null,
        designerStats,
        type: 'daily',
      };

      // Save report
      await admin.firestore().collection('daily-reports').add(report);

      // Notify admin + team_leader
      const leadersSnap = await admin.firestore()
        .collection('users')
        .where('role', 'in', ['admin', 'team_leader'])
        .get();

      const notifyPromises = leadersSnap.docs.map((d) =>
        admin.firestore().collection('notifications').add({
          userId: d.data().uid,
          title: '📊 التقرير اليومي جاهز',
          message: `مكتملة: ${todayCompleted.length} | رفض: ${todayRejections.length} (${rejectionRate.toFixed(0)}%) | متوسط تسليم: ${avgDelivery.toFixed(1)}h`,
          link: '/dashboard/reports/daily-auto',
          type: 'system',
          isRead: false,
          createdAt: now,
        })
      );

      await Promise.all(notifyPromises);

      functions.logger.info('Daily report generated and notifications sent');
      return null;
    } catch (error) {
      functions.logger.error('Error generating daily report:', error);
      return null;
    }
  });

/**
 * Cloud Function: Generate Weekly Comparison Report (Scheduled)
 * Runs every Thursday at 4:00 PM Cairo time (UTC+2)
 * Compares this week vs last week stats and saves to daily-reports collection.
 */
export const generateWeeklyReport = functions.pubsub
  .schedule('0 16 * * 4')  // Thursday 4:00 PM
  .timeZone('Africa/Cairo')
  .onRun(async (context) => {
    try {
      functions.logger.info('Generating weekly comparison report');

      const now = admin.firestore.Timestamp.now();
      const today = new Date();

      // Calculate week boundaries (Sunday-Saturday)
      const dayOfWeek = today.getDay(); // 0=Sunday
      const thisWeekStart = new Date(today);
      thisWeekStart.setDate(today.getDate() - dayOfWeek);
      thisWeekStart.setHours(0, 0, 0, 0);

      const lastWeekStart = new Date(thisWeekStart);
      lastWeekStart.setDate(thisWeekStart.getDate() - 7);

      const lastWeekEnd = new Date(thisWeekStart);
      lastWeekEnd.setMilliseconds(-1);

      const thisWeekTs = admin.firestore.Timestamp.fromDate(thisWeekStart);
      const lastWeekTs = admin.firestore.Timestamp.fromDate(lastWeekStart);

      // Fetch tasks from last 60 days, rejections for both weeks, and designers
      const sixtyDaysAgo = admin.firestore.Timestamp.fromMillis(
        Date.now() - (60 * 24 * 60 * 60 * 1000)
      );
      const [tasksSnap, thisWeekRejSnap, lastWeekRejSnap, designersSnap] = await Promise.all([
        admin.firestore().collection('tasks')
          .where('createdAt', '>=', sixtyDaysAgo).get(),
        admin.firestore().collection('rejections')
          .where('createdAt', '>=', thisWeekTs).get(),
        admin.firestore().collection('rejections')
          .where('createdAt', '>=', lastWeekTs)
          .where('createdAt', '<', thisWeekTs).get(),
        admin.firestore().collection('users')
          .where('role', '==', 'designer')
          .where('isActive', '==', true).get(),
      ]);

      const allTasks = tasksSnap.docs.map((d) => d.data());
      const thisWeekRejections = thisWeekRejSnap.docs.map((d) => d.data());
      const lastWeekRejections = lastWeekRejSnap.docs.map((d) => d.data());

      // Helper: filter completed tasks in a date range
      const completedInRange = (start: Date, end: Date) =>
        allTasks.filter((t) => {
          if (t.status !== 'done') return false;
          const ms = t.completedAt?.toMillis?.() ?? 0;
          return ms >= start.getTime() && ms < end.getTime();
        });

      const thisWeekCompleted = completedInRange(thisWeekStart, today);
      const lastWeekCompleted = completedInRange(lastWeekStart, thisWeekStart);

      // Average delivery time (hours)
      const avgDelivery = (tasks: any[]) => {
        if (tasks.length === 0) return 0;
        const total = tasks.reduce((sum, t) => {
          const created = t.createdAt?.toMillis?.() ?? 0;
          const completed = t.completedAt?.toMillis?.() ?? 0;
          return sum + (completed - created) / (1000 * 60 * 60);
        }, 0);
        return Math.round((total / tasks.length) * 10) / 10;
      };

      // Delayed tasks this week
      const delayedThisWeek = allTasks.filter((t) =>
        t.isDelayed && t.status !== 'done'
      ).length;

      // Per-designer highlights (with rejection RATE, not raw count)
      const designerHighlights = designersSnap.docs.map((d) => {
        const data = d.data();
        const uid = data.uid;
        const cThis = thisWeekCompleted.filter((t) => t.designerId === uid).length;
        const cLast = lastWeekCompleted.filter((t) => t.designerId === uid).length;
        const rThis = thisWeekRejections.filter((r) => r.designerId === uid).length;
        const rLast = lastWeekRejections.filter((r) => r.designerId === uid).length;
        const rejRateThis = (cThis + rThis) > 0
          ? Math.round((rThis / (cThis + rThis)) * 100)
          : 0;
        const rejRateLast = (cLast + rLast) > 0
          ? Math.round((rLast / (cLast + rLast)) * 100)
          : 0;
        return {
          name: data.name || data.email || uid,
          isTrainee: data.isTrainee === true,
          completedThisWeek: cThis,
          completedLastWeek: cLast,
          rejRateThisWeek: rejRateThis,
          rejRateLastWeek: rejRateLast,
        };
      });

      // Top rejection reason this week
      const reasonCounts: Record<string, number> = {};
      thisWeekRejections.forEach((r) => {
        const reason = r.category || 'غير محدد';
        reasonCounts[reason] = (reasonCounts[reason] || 0) + 1;
      });
      const topReason = Object.entries(reasonCounts)
        .sort((a, b) => b[1] - a[1])[0];

      // Format dates for display
      const formatDate = (d: Date) => d.toISOString().split('T')[0];

      const stats = {
        completedThisWeek: thisWeekCompleted.length,
        completedLastWeek: lastWeekCompleted.length,
        rejectionsThisWeek: thisWeekRejections.length,
        rejectionsLastWeek: lastWeekRejections.length,
        avgDeliveryThisWeek: avgDelivery(thisWeekCompleted),
        avgDeliveryLastWeek: avgDelivery(lastWeekCompleted),
        delayedThisWeek,
        delayedLastWeek: 0, // historical delayed count not tracked
        activeDesigners: designersSnap.size,
        topRejectionReason: topReason ? topReason[0] : 'لا يوجد',
      };

      // Build weekly report document
      const weeklyReport = {
        type: 'weekly',
        createdAt: now,
        date: formatDate(today),
        weekLabel: `الأسبوع ${formatDate(thisWeekStart)} — ${formatDate(today)}`,
        periodStart: formatDate(thisWeekStart),
        periodEnd: formatDate(today),
        stats,
        designerHighlights,
        aiReport: '', // Will be filled by frontend via AI API route
      };

      // Save report
      await admin.firestore().collection('daily-reports').add(weeklyReport);

      // Notify admin + team_leader
      const leadersSnap = await admin.firestore()
        .collection('users')
        .where('role', 'in', ['admin', 'team_leader'])
        .get();

      const notifyPromises = leadersSnap.docs.map((d) =>
        admin.firestore().collection('notifications').add({
          userId: d.data().uid,
          title: '📊 التقرير الأسبوعي جاهز',
          message: `مكتملة: ${stats.completedThisWeek} (${stats.completedThisWeek - stats.completedLastWeek > 0 ? '+' : ''}${stats.completedThisWeek - stats.completedLastWeek}) | رفض: ${stats.rejectionsThisWeek}`,
          link: '/dashboard/reports/daily-auto',
          type: 'system',
          isRead: false,
          createdAt: now,
        })
      );

      await Promise.all(notifyPromises);

      functions.logger.info('Weekly report generated and notifications sent');
      return null;
    } catch (error) {
      functions.logger.error('Error generating weekly report:', error);
      return null;
    }
  });
