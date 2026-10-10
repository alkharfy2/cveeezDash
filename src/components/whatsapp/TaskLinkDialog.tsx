'use client';

import { useEffect, useMemo, useState } from 'react';
import type { Firestore } from 'firebase/firestore';
import { apiFetch } from '@/lib/api-client';
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { cn } from '@/lib/utils';
import { useToast } from '@/hooks/use-toast';
import { fetchRecentTasks, type TaskLite } from '@/lib/task-link';
import { Search, Check, Loader2, ClipboardList } from 'lucide-react';

interface Props {
  open: boolean;
  onOpenChange: (v: boolean) => void;
  firestore: Firestore;
  /** مُعرّف مستند المحادثة المفتوحة (= القيمة اللي هتتكتب على المهمة). */
  conversationId: string;
  /** رقم العميل الحالي — لإظهار تلميح المطابقة بالرقم في أعلى القائمة. */
  clientPhone?: string;
  /** يتنادى بعد نجاح الربط عشان الأب يحدّث linkedTaskId فوراً. */
  onLinked: (taskId: string) => void;
}

const STATUS_LABELS: Record<string, string> = {
  new: 'جديدة',
  in_progress: 'قيد التنفيذ',
  submitted: 'مُسلَّمة',
  to_review: 'للمراجعة',
  done: 'مكتملة',
  cancelled: 'ملغاة',
  revision: 'تعديل',
  rejected: 'مرفوضة',
};

const digits10 = (p?: string) => (p || '').replace(/\D/g, '').slice(-10);

function fmtDate(ms: number): string {
  if (!ms) return '';
  try {
    return new Date(ms).toLocaleDateString('ar-EG-u-nu-latn', { day: '2-digit', month: '2-digit' });
  } catch {
    return '';
  }
}

export function TaskLinkDialog({ open, onOpenChange, firestore, conversationId, clientPhone, onLinked }: Props) {
  const { toast } = useToast();
  const [tasks, setTasks] = useState<TaskLite[]>([]);
  const [loading, setLoading] = useState(false);
  const [search, setSearch] = useState('');
  const [linkingId, setLinkingId] = useState<string | null>(null);

  // حمّل أحدث المهام مرة واحدة عند فتح القائمة
  useEffect(() => {
    if (!open) return;
    let alive = true;
    setLoading(true);
    setSearch('');
    fetchRecentTasks(firestore, 100)
      .then((rows) => { if (alive) setTasks(rows); })
      .finally(() => { if (alive) setLoading(false); });
    return () => { alive = false; };
  }, [open, firestore]);

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    if (!q) return tasks;
    const qDigits = q.replace(/\D/g, '');
    return tasks.filter((t) => {
      const nameHit = t.clientName.toLowerCase().includes(q);
      const idHit = t.taskId.toLowerCase().includes(q);
      const phoneHit = qDigits.length > 0 && t.clientPhone.replace(/\D/g, '').includes(qDigits);
      return nameHit || idHit || phoneHit;
    });
  }, [tasks, search]);

  // تلميح المطابقة بالرقم: لو فيه مهمة بنفس رقم المحادثة الحالية
  const phoneMatch = useMemo(() => {
    const d = digits10(clientPhone);
    if (d.length < 9) return null;
    return tasks.find((t) => digits10(t.clientPhone) === d) || null;
  }, [tasks, clientPhone]);

  const pick = async (t: TaskLite) => {
    if (linkingId) return;
    setLinkingId(t.id);
    try {
      const res = await apiFetch('/api/tasks/link-conversation', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ taskId: t.id, conversationId }),
      });
      if (res.ok) {
        toast({ title: 'تم ربط المحادثة بالمهمة', description: `${t.clientName || 'بدون اسم'}${t.taskId ? ` · ${t.taskId}` : ''}` });
        onLinked(t.id);
        onOpenChange(false);
      } else {
        toast({ title: 'تعذّر ربط المهمة', description: 'حاول مرة أخرى', variant: 'destructive' });
      }
    } catch {
      toast({ title: 'تعذّر ربط المهمة', description: 'تحقق من الاتصال وحاول مرة أخرى', variant: 'destructive' });
    } finally {
      setLinkingId(null);
    }
  };

  const renderRow = (t: TaskLite, highlight = false) => (
    <button
      key={t.id}
      type="button"
      onClick={() => pick(t)}
      disabled={!!linkingId}
      className={cn(
        'flex w-full items-start gap-2 px-3 py-2 text-right transition-colors disabled:opacity-60',
        'hover:bg-slate-100 dark:hover:bg-slate-800',
        highlight && 'bg-violet-50 dark:bg-violet-950/30',
      )}
    >
      {linkingId === t.id ? (
        <Loader2 className="h-4 w-4 mt-0.5 shrink-0 animate-spin text-violet-600" />
      ) : (
        <ClipboardList className={cn('h-4 w-4 mt-0.5 shrink-0', highlight ? 'text-violet-600' : 'text-muted-foreground')} />
      )}
      <span className="flex-1 min-w-0">
        <span className="flex items-center justify-between gap-2">
          <span className="font-medium truncate">{t.clientName || 'بدون اسم'}</span>
          <span className="text-[11px] text-muted-foreground shrink-0">{fmtDate(t.createdAt)}</span>
        </span>
        <span className="block text-xs text-muted-foreground" dir="ltr">{t.clientPhone || '—'}</span>
        <span className="flex items-center gap-1.5 text-xs text-muted-foreground/80 truncate">
          {t.services && <span className="truncate">{t.services}</span>}
          {t.status && (
            <span className="shrink-0 rounded bg-slate-100 dark:bg-slate-800 px-1.5 py-0.5 text-[10px]">
              {STATUS_LABELS[t.status] || t.status}
            </span>
          )}
        </span>
      </span>
    </button>
  );

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-[440px] p-0 gap-0" dir="rtl">
        <DialogHeader className="px-4 pt-4 pb-2">
          <DialogTitle className="flex items-center gap-2 text-base">
            <ClipboardList className="h-4 w-4 text-violet-600" />
            ربط المحادثة بمهمة موجودة
          </DialogTitle>
        </DialogHeader>

        <div className="flex items-center gap-2 border-y px-3 py-2">
          <Search className="h-4 w-4 text-muted-foreground shrink-0" />
          <Input
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="ابحث بالاسم أو الرقم أو رقم المهمة..."
            className="h-8 border-0 shadow-none focus-visible:ring-0 px-0"
            autoFocus
          />
        </div>

        {/* تلميح المطابقة بالرقم */}
        {!search && phoneMatch && (
          <div className="px-3 pt-2">
            <p className="text-[11px] text-violet-700 dark:text-violet-400 flex items-center gap-1.5 mb-1">
              <Check className="h-3.5 w-3.5" /> مهمة بنفس رقم العميل
            </p>
            {renderRow(phoneMatch, true)}
            <div className="my-1 border-t" />
          </div>
        )}

        <div className="max-h-72 overflow-y-auto pb-2">
          {loading ? (
            <div className="flex items-center justify-center py-8 text-sm text-muted-foreground gap-2">
              <Loader2 className="h-4 w-4 animate-spin" /> جاري التحميل...
            </div>
          ) : filtered.length === 0 ? (
            <p className="py-8 text-center text-sm text-muted-foreground">
              {tasks.length === 0 ? 'لا توجد مهام' : 'لا نتائج للبحث'}
            </p>
          ) : (
            filtered.map((t) => renderRow(t, false))
          )}
        </div>
      </DialogContent>
    </Dialog>
  );
}
