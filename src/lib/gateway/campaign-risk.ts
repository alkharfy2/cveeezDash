/**
 * مؤشر «خطر الحظر» لكل رقم في حملات البوابة — الجزء اللي بيقرا من Firestore.
 *
 * القواعد نفسها (العتبات والرسايل) في `campaign-risk-rules.ts` كدوال نقية؛ هنا بس
 * بنجمع المدخلات: حالة كل رقم، حِمل النهارده، وعدّادات الحملة.
 *
 * التكلفة مقصودة تفضل صغيرة لأن صفحة الحملات بتتفتح كتير: قراءة واحدة لمجموعة
 * `gateway_sessions` (~6 مستندات) + `getAll` لحدود النهارده وصحة الأرقام + عدّ مجمّع
 * بس للأرقام الواقعة. العدّادات نفسها جوّه مستند الحملة (اتقرا أصلاً).
 */

import { getAdminDb } from '@/lib/firebase-admin';
import { sanadOutreachHoldUntil } from './outreach-hold';
import { Timestamp } from 'firebase-admin/firestore';
import { dayKey, LIMITS_COLLECTION, HEALTH_COLLECTION, type DayDocData, type HealthDocData } from './gateway-autosend';
import { CAMPAIGNS_COLLECTION, RECIPIENTS_SUBCOLLECTION } from './campaign-store';
import {
  numberRiskFlags, numberStatsKey, settingsRiskFlags, worstLevel,
  type RiskFlag, type RiskLevel,
} from './campaign-risk-rules';
import type { CampaignNumberStats, GatewayCampaign } from '../types/gateway-campaigns';

export interface SessionHealth {
  bySession: Map<string, { status: string; label: string | null; outreachHoldUntilMs?: number }>;
  /** `working` = فيه جلسة واحدة على الأقل WORKING بالليبل ده. */
  byLabel: Map<string, { working: boolean; status: string; sessions: string[] }>;
}

/** حالات معناها إن واتساب فصل الجهاز — مش ريستارت عابر (STARTING/STOPPED). */
export function isLoggedOutStatus(status: string | null | undefined): boolean {
  return status === 'SCAN_QR_CODE' || status === 'FAILED';
}

export async function loadSessionHealth(): Promise<SessionHealth> {
  const snap = await getAdminDb().collection('gateway_sessions').get();
  const bySession: SessionHealth['bySession'] = new Map();
  const grouped = new Map<string, Array<{ name: string; status: string; at: number }>>();
  for (const d of snap.docs) {
    const x = d.data() as { label?: string; status?: string; updatedAt?: { toMillis?: () => number };
      sanadRestriction?: { active?: boolean; endsAtMs?: number } };
    const status = String(x.status || '').toUpperCase();
    const label = x.label ? String(x.label).trim() : null;
    bySession.set(d.id, { status, label, outreachHoldUntilMs: sanadOutreachHoldUntil(x, Date.now()) ?? 0 });
    if (!label) continue;
    const list = grouped.get(label) || [];
    list.push({ name: d.id, status, at: x.updatedAt?.toMillis?.() ?? 0 });
    grouped.set(label, list);
  }
  const byLabel: SessionHealth['byLabel'] = new Map();
  for (const [label, list] of grouped) {
    const working = list.some((s) => s.status === 'WORKING');
    // الحالة المعروضة: WORKING لو فيه، وإلا حالة أحدث جلسة بالليبل ده
    const newest = list.slice().sort((a, b) => b.at - a.at)[0];
    byLabel.set(label, { working, status: working ? 'WORKING' : newest?.status || '', sessions: list.map((s) => s.name) });
  }
  return { bySession, byLabel };
}

/**
 * عدّادات لكل رقم للحملات اللي اتبنت **قبل** ما العدّادات تتضاف — بتتحسب مرة
 * واحدة من المستلمين وبتتعلّم بـ`numberStatsAt`. الحملات الجديدة بتتولد بيها.
 */
export async function ensureNumberStats(
  campaign: GatewayCampaign,
): Promise<Record<string, CampaignNumberStats> | undefined> {
  if (campaign.numberStatsAt || !((campaign.stats?.sent || 0) > 0)) return campaign.numberStats;
  const ref = getAdminDb().collection(CAMPAIGNS_COLLECTION).doc(campaign.id);
  const snap = await ref.collection(RECIPIENTS_SUBCOLLECTION).where('status', '==', 'sent').limit(2500).get();
  const out: Record<string, CampaignNumberStats> = {};
  for (const d of snap.docs) {
    const r = d.data() as {
      numberLabel?: string; sessionAssigned?: string; repliedAt?: unknown;
      deliveryState?: string | null; stoppedAt?: unknown;
    };
    const label = r.numberLabel || r.sessionAssigned || 'unknown';
    const s = (out[numberStatsKey(label)] ||= { label, sent: 0, replied: 0, delivered: 0, undelivered: 0, stops: 0 });
    s.sent++;
    if (r.repliedAt) s.replied++;
    if (r.deliveryState === 'delivered') s.delivered++;
    else if (r.deliveryState === 'undelivered') s.undelivered++;
    if (r.stoppedAt) s.stops++;
  }
  await ref.update({ numberStats: out, numberStatsAt: Timestamp.now() });
  return out;
}

export interface CampaignNumberRisk {
  key: string;
  label: string;
  level: RiskLevel;
  flags: RiskFlag[];
  stats: Omit<CampaignNumberStats, 'label'>;
  status: string | null;
  todayAutomatedSends: number;
  removed: boolean;
  /** مستلمين مستنيين على رقم واقع — مش هيتبعتلهم لحد ما يرجع أو يتشال. */
  pendingWhileDown: number | null;
}

export interface CampaignRisk {
  level: RiskLevel;
  numbers: CampaignNumberRisk[];
  settings: RiskFlag[];
}

const TERMINAL = new Set(['completed', 'cancelled']);

/** المؤشر لكل الحملات الشغالة في القايمة — قراءات مجمّعة مرة واحدة. */
export async function computeCampaignsRisk(
  campaigns: GatewayCampaign[],
): Promise<Record<string, CampaignRisk>> {
  const active = campaigns.filter((c) => !TERMINAL.has(c.status));
  if (active.length === 0) return {};
  const db = getAdminDb();

  const health = await loadSessionHealth().catch((e) => {
    console.error('[campaign-risk] sessions read failed', e);
    return null;
  });

  // حدود النهارده والصحة الثابتة لكل جلسة — getAll واحدة لكل مجموعة
  const today = dayKey();
  const sessionNames = new Set<string>();
  for (const c of active) {
    for (const l of c.audience?.numberLabels || []) {
      for (const s of health?.byLabel.get(l)?.sessions || []) sessionNames.add(s);
    }
  }
  const limits = new Map<string, { count: number; consecutiveFailures: number; haltedUntilMs: number }>();
  if (sessionNames.size) {
    try {
      const names = [...sessionNames];
      const [docs, healthDocs] = await Promise.all([
        db.getAll(...names.map((s) => db.collection(LIMITS_COLLECTION).doc(`${s}_${today}`))),
        db.getAll(...names.map((s) => db.collection(HEALTH_COLLECTION).doc(s))),
      ]);
      docs.forEach((d, i) => {
        const x: DayDocData = d.data() ?? {};
        const h: HealthDocData = healthDocs[i].data() ?? {};
        limits.set(names[i], {
          count: x.count || 0,
          consecutiveFailures: h.consecutiveFailures || 0,
          haltedUntilMs: Math.max(h.haltedUntilMs ?? 0, x.haltedUntil?.toMillis() ?? 0,
            health?.bySession.get(names[i])?.outreachHoldUntilMs ?? 0),
        });
      });
    } catch (e) {
      console.error('[campaign-risk] limits read failed', e);
    }
  }

  const out: Record<string, CampaignRisk> = {};
  for (const c of active) {
    try {
      const numberStats = await ensureNumberStats(c).catch((e) => {
        console.error('[campaign-risk] number stats backfill failed', c.id, e);
        return c.numberStats;
      });
      const removed = new Set(c.removedNumberLabels || []);
      const labels = [...new Set([
        ...(c.audience?.numberLabels || []),
        ...(c.removedNumberLabels || []),
        ...Object.values(numberStats || {}).map((s) => s.label),
      ])];

      const numbers: CampaignNumberRisk[] = [];
      for (const label of labels) {
        const key = numberStatsKey(label);
        const st = numberStats?.[key];
        const h = health?.byLabel.get(label);
        let todaySends = 0, failures = 0, haltedUntilMs = 0;
        for (const s of h?.sessions || []) {
          const l = limits.get(s);
          if (!l) continue;
          todaySends += l.count;
          failures = Math.max(failures, l.consecutiveFailures);
          haltedUntilMs = Math.max(haltedUntilMs, l.haltedUntilMs);
        }
        const isRemoved = removed.has(label);
        const flags = isRemoved ? [] : numberRiskFlags(st, {
          status: h ? h.status : null,
          consecutiveFailures: failures,
          haltedUntilMs,
          todayAutomatedSends: todaySends,
        });

        let pendingWhileDown: number | null = null;
        if (!isRemoved && h && !h.working) {
          try {
            const agg = await db.collection(CAMPAIGNS_COLLECTION).doc(c.id)
              .collection(RECIPIENTS_SUBCOLLECTION)
              .where('numberLabel', '==', label)
              .where('status', '==', 'pending')
              .count().get();
            pendingWhileDown = agg.data().count;
          } catch { /* تحسين — مايوقفش المؤشر */ }
        }

        numbers.push({
          key,
          label,
          level: worstLevel(flags),
          flags,
          stats: {
            sent: st?.sent || 0, replied: st?.replied || 0, delivered: st?.delivered || 0,
            undelivered: st?.undelivered || 0, stops: st?.stops || 0,
          },
          status: h ? h.status : null,
          todayAutomatedSends: todaySends,
          removed: isRemoved,
          pendingWhileDown,
        });
      }

      const settings = settingsRiskFlags({
        pacing: c.pacing,
        variants: c.variants || [],
        source: c.audience?.source ?? 'gateway',
      });
      out[c.id] = { level: worstLevel([...numbers, ...settings]), numbers, settings };
    } catch (e) {
      console.error('[campaign-risk] compute failed', c.id, e);
    }
  }
  return out;
}
