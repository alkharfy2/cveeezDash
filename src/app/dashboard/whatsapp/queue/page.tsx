'use client';

import { useEffect, useMemo, useState } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { collection, onSnapshot, orderBy, query, where, limit, type Timestamp } from 'firebase/firestore';
import { useFirestore, useUser } from '@/firebase';
import { Button } from '@/components/ui/button';
import { Badge } from '@/components/ui/badge';
import { Card } from '@/components/ui/card';
import { Skeleton } from '@/components/ui/skeleton';
import { ArrowRight, Flame, Zap, ThermometerSun, Snowflake, MessageCircle, RefreshCw, Clock, Building2, GraduationCap, Loader2 } from 'lucide-react';
import { cn } from '@/lib/utils';
import { canSeeConversation, type OwnableConversation, type Viewer } from '@/lib/whatsapp/ownership';

const ALLOWED_ROLES = ['admin', 'moderator', 'team_leader', 'moderator_manager'];

type LeadLevel = 'on_fire' | 'hot' | 'warm' | 'cold';

interface QueueConversation {
  id: string;
  clientName?: string;
  clientPhone?: string;
  lastMessage?: string;
  lastMessageAt?: Timestamp;
  lastMessageDirection?: 'inbound' | 'outbound';
  leadScore?: number;
  leadLevel?: LeadLevel;
  clientProfile?: string;
  clientIndustry?: string;
  assignedModeratorName?: string;
  assignedToAi?: boolean;
  experimentBucket?: 'ai_only' | 'control';
  escalated?: boolean;
  status?: string;
  tags?: string[];
  // حقول الملكية — لازمة عشان `canSeeConversation` تشتغل صح على الصفحة دي.
  assignedModerator?: string;
  ownerModerator?: string;
  ownerLocked?: boolean;
  needsCoverage?: boolean;
  coveredBy?: string[] | string;
}

const LEVEL_CONFIG: Record<LeadLevel, {
  label: string;
  icon: typeof Flame;
  color: string;
  bg: string;
  border: string;
  badge: string;
}> = {
  on_fire: {
    label: '🔥 ساخن جداً',
    icon: Flame,
    color: 'text-red-700 dark:text-red-300',
    bg: 'bg-red-50 dark:bg-red-900/20',
    border: 'border-red-300 dark:border-red-700',
    badge: 'bg-red-600 text-white',
  },
  hot: {
    label: '🟠 ساخن',
    icon: Zap,
    color: 'text-orange-700 dark:text-orange-300',
    bg: 'bg-orange-50 dark:bg-orange-900/20',
    border: 'border-orange-300 dark:border-orange-700',
    badge: 'bg-orange-500 text-white',
  },
  warm: {
    label: '🟡 دافي',
    icon: ThermometerSun,
    color: 'text-amber-700 dark:text-amber-300',
    bg: 'bg-amber-50 dark:bg-amber-900/20',
    border: 'border-amber-300 dark:border-amber-700',
    badge: 'bg-amber-500 text-white',
  },
  cold: {
    label: '⚪ بارد',
    icon: Snowflake,
    color: 'text-slate-700 dark:text-slate-300',
    bg: 'bg-slate-50 dark:bg-slate-900/40',
    border: 'border-slate-300 dark:border-slate-700',
    badge: 'bg-slate-500 text-white',
  },
};

function timeSinceText(ts?: Timestamp): { text: string; urgent: boolean } {
  if (!ts) return { text: '—', urgent: false };
  const ms = Date.now() - ts.toMillis();
  const min = Math.floor(ms / 60000);
  if (min < 1) return { text: 'الآن', urgent: false };
  if (min < 60) return { text: `${min} د`, urgent: min > 30 };
  const hr = Math.floor(min / 60);
  if (hr < 24) return { text: `${hr} س`, urgent: hr > 2 };
  const days = Math.floor(hr / 24);
  return { text: `${days} يوم`, urgent: true };
}

const PROFILE_LABELS: Record<string, string> = {
  student: 'طالب',
  fresh_grad: 'خريج',
  experienced: 'محترف',
  executive: 'تنفيذي',
  freelancer: 'فريلانس',
  business_owner: 'صاحب شركة',
};

export default function LeadTriagePage() {
  const router = useRouter();
  const firestore = useFirestore();
  const { user, loading: userLoading } = useUser();
  const [conversations, setConversations] = useState<QueueConversation[]>([]);
  const [loading, setLoading] = useState(true);
  const [refreshTick, setRefreshTick] = useState(0);

  useEffect(() => {
    if (!userLoading && !user) router.push('/login');
  }, [user, userLoading, router]);

  useEffect(() => {
    const userRole = (user as { role?: string } | null)?.role;
    if (userRole && !ALLOWED_ROLES.includes(userRole)) {
      router.push('/dashboard');
    }
  }, [user, router]);

  // Subscribe to active conversations — sort client-side by leadScore
  useEffect(() => {
    if (!firestore) return;
    setLoading(true);
    const q = query(
      collection(firestore, 'whatsapp_conversations'),
      where('status', '==', 'active'),
      orderBy('lastMessageAt', 'desc'),
      limit(150),
    );
    const unsub = onSnapshot(
      q,
      (snap) => {
        const items: QueueConversation[] = snap.docs.map((d) => {
          const data = d.data() as Record<string, unknown>;
          return {
            id: d.id,
            clientName: data.clientName as string | undefined,
            clientPhone: data.clientPhone as string | undefined,
            lastMessage: data.lastMessage as string | undefined,
            lastMessageAt: data.lastMessageAt as Timestamp | undefined,
            lastMessageDirection: data.lastMessageDirection as 'inbound' | 'outbound' | undefined,
            leadScore: typeof data.leadScore === 'number' ? data.leadScore : 0,
            leadLevel: (data.leadLevel as LeadLevel | undefined) || 'cold',
            clientProfile: data.clientProfile as string | undefined,
            clientIndustry: data.clientIndustry as string | undefined,
            assignedModeratorName: data.assignedModeratorName as string | undefined,
            assignedToAi: data.assignedToAi as boolean | undefined,
            experimentBucket: data.experimentBucket as 'ai_only' | 'control' | undefined,
            escalated: data.escalated as boolean | undefined,
            status: data.status as string | undefined,
            tags: (data.tags as string[] | undefined) || [],
            // حقول الملكية. الصفحة دي بتقرا نفس المجموعة وبتعرض **نص آخر رسالة**،
            // فلازم تعدّي على نفس قاعدة الحصرية بتاعت الإنبوكس بالحرف.
            assignedModerator: data.assignedModerator as string | undefined,
            ownerModerator: data.ownerModerator as string | undefined,
            ownerLocked: data.ownerLocked as boolean | undefined,
            needsCoverage: data.needsCoverage as boolean | undefined,
            coveredBy: data.coveredBy as string[] | string | undefined,
          };
        });
        setConversations(items);
        setLoading(false);
      },
      (err) => {
        console.error('[queue] snapshot error', err);
        setLoading(false);
      }
    );
    return () => unsub();
  }, [firestore, refreshTick]);

  // Bucket by lead level. Hide closed leads (sold/lost tags).
  // هوية المشاهد لقاعدة الحصرية. المشرفين بيشوفوا كل حاجة زي الإنبوكس.
  const viewer: Viewer | null = useMemo(() => {
    const uid = (user as { uid?: string } | null)?.uid;
    const role = (user as { role?: string } | null)?.role;
    return uid && role ? { uid, role } : null;
  }, [user]);

  const buckets = useMemo(() => {
    const by: Record<LeadLevel, QueueConversation[]> = { on_fire: [], hot: [], warm: [], cold: [] };
    for (const c of conversations) {
      // الحصرية. الصفحة دي بتقرا نفس المجموعة **من غير أي فلتر ملكية** وبتعرض
      // نص آخر رسالة، فمودريتور كان بيفتح «ترتيب أولوية المحادثات» من القايمة
      // الجانبية ويقرا أحدث 150 محادثة في الشركة — اسم العميل ورقمه ونص آخر
      // رسالة بعتها. نفس قاعدة الإنبوكس بالحرف.
      if (viewer && !canSeeConversation(c as OwnableConversation, viewer)) continue;
      const tags = c.tags || [];
      if (tags.includes('purchased') || tags.includes('completed') || tags.includes('lost')) continue;
      if (c.escalated) continue; // Already with a human moderator handling escalation
      const level = (c.leadLevel || 'cold') as LeadLevel;
      by[level].push(c);
    }
    // Sort each bucket: inbound-pending first, then by score desc, then by lastMessageAt desc
    for (const level of Object.keys(by) as LeadLevel[]) {
      by[level].sort((a, b) => {
        const aPending = a.lastMessageDirection === 'inbound' ? 1 : 0;
        const bPending = b.lastMessageDirection === 'inbound' ? 1 : 0;
        if (aPending !== bPending) return bPending - aPending;
        const aScore = a.leadScore || 0;
        const bScore = b.leadScore || 0;
        if (aScore !== bScore) return bScore - aScore;
        const aMs = a.lastMessageAt?.toMillis?.() || 0;
        const bMs = b.lastMessageAt?.toMillis?.() || 0;
        return bMs - aMs;
      });
    }
    return by;
  }, [conversations, viewer]);

  const totalActive = buckets.on_fire.length + buckets.hot.length + buckets.warm.length + buckets.cold.length;

  if (userLoading || loading) {
    return (
      <div className="flex flex-col gap-3 p-4">
        <Skeleton className="h-8 w-48" />
        <Skeleton className="h-32 w-full" />
        <Skeleton className="h-32 w-full" />
      </div>
    );
  }

  return (
    <div className="flex flex-col gap-3 p-3 md:p-4 max-w-5xl mx-auto w-full">
      {/* Header */}
      <div className="flex items-center justify-between gap-2 flex-wrap">
        <div className="flex flex-col gap-0.5">
          <h1 className="text-xl md:text-2xl font-bold flex items-center gap-2">
            <MessageCircle className="h-5 w-5 text-purple-600" />
            ترتيب أولوية المحادثات
          </h1>
          <p className="text-xs text-muted-foreground">
            {totalActive} محادثة نشطة — مرتبة حسب نية الشراء
          </p>
        </div>
        <div className="flex items-center gap-1">
          <Button
            variant="outline"
            size="sm"
            className="h-8 text-xs gap-1"
            onClick={() => setRefreshTick((t) => t + 1)}
          >
            <RefreshCw className="h-3.5 w-3.5" />
            تحديث
          </Button>
          <Link href="/dashboard/whatsapp">
            <Button variant="outline" size="sm" className="h-8 text-xs gap-1">
              <MessageCircle className="h-3.5 w-3.5" />
              الإنبوكس الكامل
            </Button>
          </Link>
        </div>
      </div>

      {/* Counters */}
      <div className="grid grid-cols-2 md:grid-cols-4 gap-2">
        {(['on_fire', 'hot', 'warm', 'cold'] as LeadLevel[]).map((lvl) => {
          const cfg = LEVEL_CONFIG[lvl];
          const Icon = cfg.icon;
          return (
            <Card key={lvl} className={cn('p-2.5 flex items-center gap-2 border', cfg.border, cfg.bg)}>
              <Icon className={cn('h-4 w-4 shrink-0', cfg.color)} />
              <div className="min-w-0 flex-1">
                <div className={cn('text-xs font-semibold', cfg.color)}>{cfg.label}</div>
                <div className="text-base font-bold">{buckets[lvl].length}</div>
              </div>
            </Card>
          );
        })}
      </div>

      {/* Bucket sections */}
      {(['on_fire', 'hot', 'warm', 'cold'] as LeadLevel[]).map((lvl) => {
        const cfg = LEVEL_CONFIG[lvl];
        const list = buckets[lvl];
        if (list.length === 0) return null;
        return (
          <section key={lvl} className="flex flex-col gap-1.5">
            <h2 className={cn('text-sm font-semibold flex items-center gap-1.5', cfg.color)}>
              {cfg.label}
              <span className="text-xs font-normal opacity-70">({list.length})</span>
            </h2>
            <div className="flex flex-col gap-1.5">
              {list.slice(0, 30).map((conv) => {
                const t = timeSinceText(conv.lastMessageAt);
                const pendingInbound = conv.lastMessageDirection === 'inbound';
                return (
                  <Link
                    key={conv.id}
                    href={`/dashboard/whatsapp?conversation=${conv.id}`}
                    className={cn(
                      'rounded-md border p-2.5 flex items-center gap-2 hover:bg-muted/40 transition',
                      cfg.border,
                      cfg.bg
                    )}
                  >
                    {/* Score badge */}
                    <div
                      className={cn(
                        'shrink-0 w-10 h-10 rounded-full flex items-center justify-center text-xs font-bold',
                        cfg.badge
                      )}
                      title={`Lead score: ${conv.leadScore}/100`}
                    >
                      {conv.leadScore ?? 0}
                    </div>
                    <div className="flex-1 min-w-0">
                      <div className="flex items-center gap-1.5 flex-wrap">
                        <span className="font-medium text-sm truncate max-w-[180px]">
                          {conv.clientName || conv.clientPhone || 'بدون اسم'}
                        </span>
                        {pendingInbound && (
                          <Badge variant="outline" className="h-4 text-[10px] border-emerald-500 text-emerald-700 dark:text-emerald-300">
                            🔔 بيستنى رد
                          </Badge>
                        )}
                        {conv.assignedToAi && (
                          <Badge variant="outline" className="h-4 text-[10px] border-purple-500 text-purple-700 dark:text-purple-300">
                            AI
                          </Badge>
                        )}
                        {conv.experimentBucket === 'ai_only' && (
                          <Badge variant="outline" className="h-4 text-[10px] border-amber-500 text-amber-700 dark:text-amber-300">
                            🧪 تجربة AI — متتدخلش
                          </Badge>
                        )}
                        {conv.clientProfile && PROFILE_LABELS[conv.clientProfile] && (
                          <Badge variant="outline" className="h-4 text-[10px] gap-0.5">
                            <GraduationCap className="h-2.5 w-2.5" />
                            {PROFILE_LABELS[conv.clientProfile]}
                          </Badge>
                        )}
                        {conv.clientIndustry && conv.clientIndustry !== 'Other' && (
                          <Badge variant="outline" className="h-4 text-[10px] gap-0.5">
                            <Building2 className="h-2.5 w-2.5" />
                            {conv.clientIndustry}
                          </Badge>
                        )}
                      </div>
                      {conv.lastMessage && (
                        <p className="text-xs text-muted-foreground truncate mt-0.5">
                          {conv.lastMessageDirection === 'inbound' ? '📩 ' : '↗ '}
                          {conv.lastMessage}
                        </p>
                      )}
                    </div>
                    <div className="shrink-0 flex flex-col items-end gap-0.5">
                      <span
                        className={cn(
                          'text-[11px] flex items-center gap-1',
                          t.urgent ? 'text-red-600 dark:text-red-400 font-semibold' : 'text-muted-foreground'
                        )}
                      >
                        <Clock className="h-3 w-3" />
                        {t.text}
                      </span>
                      <ArrowRight className="h-3.5 w-3.5 text-muted-foreground" />
                    </div>
                  </Link>
                );
              })}
              {list.length > 30 && (
                <p className="text-[11px] text-muted-foreground text-center py-1">
                  + {list.length - 30} محادثة إضافية — افتح الإنبوكس الكامل
                </p>
              )}
            </div>
          </section>
        );
      })}

      {totalActive === 0 && (
        <div className="text-center py-10 text-muted-foreground text-sm">
          مفيش محادثات نشطة دلوقتي 🎉
        </div>
      )}
    </div>
  );
}
