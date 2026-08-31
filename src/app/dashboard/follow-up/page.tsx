'use client';

// بورد متابعة العملاء — بيقرا **المحادثات** مباشرة.
//
// مجموعة `leads` اتشالت (أغسطس 2026). كانت تمثيل تاني لنفس العميل، وبالأرقام
// المقاسة على الإنتاج:
//   · 1,423 lead مقابل 9,863 محادثة → **86% من العملاء عمرهم ما دخلوا البورد**
//   · 89% من الـleads `assignedModerator` فاضي → `pipeline`/`converted` كانوا
//     صفر لكل مودريتور في تقارير الأداء
//   · «31% تحويل» كان 435÷1,423 — المقام ناقص 86%. الحقيقي ~4.4%
//   · البورد كان بيقرا الـ1,423 كلهم بلا `limit` وبلا فهرس
//
// دلوقتي المرحلة بتتشتق من المحادثة (`pipeline-stage.ts`) مع تعديل يدوي يغلبها،
// فالتغطية 100% بحكم البناء ومفيش خطوة يدوية تتنسى.
//
// زرار «عميل محتمل جديد» اتشال: مكانش ليه معنى غير إنه يعمل صف مالوش محادثة،
// وقياس الإنتاج قال إن **مفيش ولا lead واحد اتعمل يدوي** — كلهم `source:
// 'whatsapp'`. البورد بقى مرآة للإنبوكس مش دفتر منفصل.
import { useState, useEffect, useMemo, useCallback } from 'react';
import { Filter, Users, TrendingUp, Clock, XCircle, RefreshCw, Loader2 } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Card, CardContent } from '@/components/ui/card';
import { Label } from '@/components/ui/label';
import {
  Dialog, DialogContent, DialogHeader, DialogTitle, DialogFooter,
} from '@/components/ui/dialog';
import {
  Select, SelectContent, SelectItem, SelectTrigger, SelectValue,
} from '@/components/ui/select';
import { PipelineBoard } from '@/components/follow-up/PipelineBoard';
import { useFirebaseApp, useUser } from '@/firebase';
import { getFirestore, collection, query, where, getDocs, Timestamp } from 'firebase/firestore';
import {
  getBoardCards, setStageOverride, computeBoardStats, type BoardCard,
} from '@/lib/pipeline-board';
import { BOARD_WINDOW_DAYS, type PipelineStage } from '@/lib/whatsapp/pipeline-stage';
import { useToast } from '@/hooks/use-toast';
import { useQuickCreate } from '@/contexts/QuickCreateContext';
import { filterActiveUsers } from '@/lib/users';
import type { Lead, User } from '@/lib/types';

const LOST_REASONS = ['السعر مرتفع', 'اختار منافس', 'مش محتاج دلوقتي', 'مارودش', 'أخرى'];

/** نوافذ العرض. «كل الوقت» محدودة بسقف صلب جوّه `getBoardCards`. */
const WINDOWS: Array<{ value: string; label: string; days: number }> = [
  { value: '14', label: 'آخر 14 يوم', days: 14 },
  { value: '30', label: 'آخر شهر', days: 30 },
  { value: '90', label: 'آخر 3 شهور', days: 90 },
  { value: '0', label: 'كل الوقت', days: 0 },
];

/**
 * تحويل كارت البورد لشكل `Lead` اللي مكوّنات العرض بتفهمه.
 *
 * مكوّنات البورد (`PipelineBoard`/`LeadCard`) اتسابت زي ما هي عن قصد: هي رسم
 * بحت، وتغيير مصدر البيانات مالوش لازمة يلمسها. الحقول اللي كانت للـlead بس
 * (`expectedAmount`, `notes`, `followUpCount`) بتتملي بقيم فاضية — القياس على
 * الإنتاج قال إنها مكانتش مليانة أصلاً في ولا مستند.
 */
function toLeadShape(c: BoardCard): Lead {
  return {
    id: c.id,
    clientName: c.clientName,
    clientPhone: c.clientPhone,
    stage: c.stage,
    source: 'whatsapp',
    assignedModerator: c.assignedModerator,
    assignedModeratorName: c.assignedModeratorName,
    lostReason: c.lostReason,
    followUpCount: 0,
    whatsappConversationId: c.id,
    lastContactDate: c.lastMessageAt ?? undefined,
    createdAt: (c.lastMessageAt ?? Timestamp.now()),
    updatedAt: (c.lastMessageAt ?? Timestamp.now()),
    createdBy: 'system',
  } as Lead;
}

export default function FollowUpPage() {
  const app = useFirebaseApp();
  const firestore = getFirestore(app);
  const { user } = useUser();
  const { toast } = useToast();
  const { openQuickCreate } = useQuickCreate();

  const [cards, setCards] = useState<BoardCard[]>([]);
  const [moderators, setModerators] = useState<User[]>([]);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [windowValue, setWindowValue] = useState(String(BOARD_WINDOW_DAYS));
  const [filterModerator, setFilterModerator] = useState<string>('all');
  const [lostDialogId, setLostDialogId] = useState<string | null>(null);
  const [lostReason, setLostReason] = useState('');

  const windowDays = useMemo(
    () => WINDOWS.find((w) => w.value === windowValue)?.days ?? BOARD_WINDOW_DAYS,
    [windowValue],
  );

  // قراءة مرة واحدة، مش listener حي: مستند المحادثة بيتكتب ~9 مرات لكل رسالة
  // واردة، فبورد مشترك عليه كان هيعيد الرسم 9 مرات لكل رسالة على كل الكروت.
  const load = useCallback(async (silent = false) => {
    if (silent) setRefreshing(true); else setLoading(true);
    try {
      setCards(await getBoardCards(firestore, windowDays));
    } catch (err) {
      console.error('[follow-up] load failed', err);
      toast({ variant: 'destructive', title: 'فشل تحميل البورد' });
    } finally {
      setLoading(false);
      setRefreshing(false);
    }
  }, [firestore, windowDays, toast]);

  useEffect(() => { void load(); }, [load]);

  useEffect(() => {
    (async () => {
      try {
        const snap = await getDocs(query(
          collection(firestore, 'users'),
          where('role', 'in', ['moderator', 'admin', 'team_leader', 'moderator_manager']),
        ));
        setModerators(filterActiveUsers(snap.docs.map((d) => ({ id: d.id, ...d.data() } as User))));
      } catch (err) {
        console.error('[follow-up] moderators failed', err);
      }
    })();
  }, [firestore]);

  const filtered = useMemo(
    () => (filterModerator === 'all'
      ? cards
      : cards.filter((c) => c.assignedModerator === filterModerator)),
    [cards, filterModerator],
  );

  const stats = useMemo(() => computeBoardStats(filtered), [filtered]);
  const leadShaped = useMemo(() => filtered.map(toLeadShape), [filtered]);

  const move = async (id: string, stage: PipelineStage, extra?: { lostReason?: string }) => {
    // تحديث متفائل: البورد بيتحرك فورًا، ولو الكتابة فشلت بنرجّع الحالة من
    // السيرفر بدل ما نسيب الكارت في عمود هو مش فيه فعلاً.
    const prev = cards;
    setCards((cs) => cs.map((c) => (c.id === id
      ? { ...c, stage, isOverridden: true, lostReason: extra?.lostReason }
      : c)));
    try {
      await setStageOverride(firestore, id, stage, {
        lostReason: extra?.lostReason,
        byName: (user as { name?: string } | null)?.name || undefined,
      });
    } catch (err) {
      setCards(prev);
      toast({
        variant: 'destructive',
        title: 'فشل النقل',
        description: err instanceof Error ? err.message : undefined,
      });
    }
  };

  if (loading) {
    return (
      <div className="flex items-center justify-center py-20">
        <div className="animate-spin rounded-full h-8 w-8 border-b-2 border-primary" />
      </div>
    );
  }

  return (
    <div className="space-y-6 p-4 md:p-6">
      <div className="flex flex-col sm:flex-row items-start sm:items-center justify-between gap-4">
        <div>
          <h1 className="text-xl sm:text-2xl font-bold">متابعة العملاء</h1>
          <p className="text-sm text-muted-foreground">
            كل محادثة بتظهر هنا تلقائيًا — مفيش خطوة إضافة يدوية.
          </p>
        </div>
        <Button variant="outline" onClick={() => load(true)} disabled={refreshing}>
          {refreshing ? <Loader2 className="h-4 w-4 ml-2 animate-spin" /> : <RefreshCw className="h-4 w-4 ml-2" />}
          تحديث
        </Button>
      </div>

      <div className="grid grid-cols-1 sm:grid-cols-2 md:grid-cols-5 gap-3">
        <StatCard icon={<Users className="h-4 w-4 text-blue-500" />} label="إجمالي" value={stats.total} />
        <StatCard icon={<Clock className="h-4 w-4 text-amber-500" />} label="نشط"
          value={stats.byStage.new + stats.byStage.in_conversation + stats.byStage.thinking} />
        <StatCard icon={<TrendingUp className="h-4 w-4 text-green-500" />} label="تم البيع" value={stats.byStage.sold} />
        <StatCard icon={<XCircle className="h-4 w-4 text-red-500" />} label="خسارة" value={stats.byStage.lost} />
        <StatCard
          icon={<TrendingUp className="h-4 w-4 text-purple-500" />}
          label="معدل التحويل"
          value={`${stats.conversionRate.toFixed(1)}%`}
          hint="على كل المحادثات في الفترة"
        />
      </div>

      <div className="flex flex-wrap items-center gap-2">
        <Filter className="h-4 w-4 text-muted-foreground" />
        <Select value={windowValue} onValueChange={setWindowValue}>
          <SelectTrigger className="w-40"><SelectValue /></SelectTrigger>
          <SelectContent>
            {WINDOWS.map((w) => <SelectItem key={w.value} value={w.value}>{w.label}</SelectItem>)}
          </SelectContent>
        </Select>
        <Select value={filterModerator} onValueChange={setFilterModerator}>
          <SelectTrigger className="w-48"><SelectValue placeholder="كل المودريتورز" /></SelectTrigger>
          <SelectContent>
            <SelectItem value="all">كل المودريتورز</SelectItem>
            {moderators.map((m) => (
              <SelectItem key={m.uid || m.id} value={m.uid || m.id}>{m.name || m.email}</SelectItem>
            ))}
          </SelectContent>
        </Select>
      </div>

      <PipelineBoard
        leads={leadShaped}
        onMoveLead={(id, stage) => void move(id, stage as PipelineStage)}
        onEditLead={(lead) => { window.location.href = `/dashboard/whatsapp?conversation=${lead.id}`; }}
        onDeleteLead={() => {
          // مفيش حذف: الكارت مرآة لمحادثة حقيقية. اللي المودريتور عايزه هنا هو
          // «شيلها من قدامي» = انقلها لـ«خسارة»، وده موجود بالسحب.
          toast({
            title: 'مفيش حذف من هنا',
            description: 'الكارت ده محادثة حقيقية. لو خلصت، انقلها لـ«خسارة».',
          });
        }}
        onCreateTask={(lead) => openQuickCreate({
          clientName: lead.clientName,
          clientPhone: lead.clientPhone,
        })}
        lostReasonPrompt={(id) => setLostDialogId(id)}
      />

      <Dialog open={!!lostDialogId} onOpenChange={(o) => !o && setLostDialogId(null)}>
        <DialogContent>
          <DialogHeader><DialogTitle>سبب الخسارة</DialogTitle></DialogHeader>
          <div className="space-y-2">
            <Label className="text-sm">اختار السبب</Label>
            <Select value={lostReason} onValueChange={setLostReason}>
              <SelectTrigger><SelectValue placeholder="اختار..." /></SelectTrigger>
              <SelectContent>
                {LOST_REASONS.map((r) => <SelectItem key={r} value={r}>{r}</SelectItem>)}
              </SelectContent>
            </Select>
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setLostDialogId(null)}>إلغاء</Button>
            <Button
              disabled={!lostReason}
              onClick={async () => {
                if (!lostDialogId || !lostReason) return;
                await move(lostDialogId, 'lost', { lostReason });
                setLostDialogId(null);
                setLostReason('');
              }}
            >
              تأكيد
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}

function StatCard({ icon, label, value, hint }: {
  icon: React.ReactNode; label: string; value: string | number; hint?: string;
}) {
  return (
    <Card>
      <CardContent className="p-4">
        <div className="flex items-center gap-2 text-xs text-muted-foreground">{icon}{label}</div>
        <p className="text-2xl font-bold mt-1">{value}</p>
        {hint && <p className="text-[10px] text-muted-foreground mt-0.5">{hint}</p>}
      </CardContent>
    </Card>
  );
}
