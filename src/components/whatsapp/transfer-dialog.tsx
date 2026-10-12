'use client';
import { apiFetch } from '@/lib/api-client';

import { useState, useEffect, type ReactNode } from 'react';
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
  DialogFooter,
} from '@/components/ui/dialog';
import { Button } from '@/components/ui/button';
import { Textarea } from '@/components/ui/textarea';
import { Label } from '@/components/ui/label';
import { RadioGroup, RadioGroupItem } from '@/components/ui/radio-group';
import { ArrowRightLeft, Loader2 } from 'lucide-react';
import { collection, getDocs, query, where } from 'firebase/firestore';
import { useFirestore } from '@/firebase';
import { CHANNELS, type WhatsAppChannel } from '@/lib/channel-config';
import { filterActiveUsers } from '@/lib/users';

interface Moderator {
  id: string;
  name: string;
  email: string;
  isActive?: boolean;
}

interface TransferDialogProps {
  conversationId: string;
  currentModeratorId?: string;
  disabled?: boolean;
  onTransfer?: () => void;
  channel?: WhatsAppChannel;
  /** Replaces the default icon button (the dialog's trigger). */
  trigger?: ReactNode;
}

export function TransferDialog({ conversationId, currentModeratorId, disabled, onTransfer, channel = 'cveeez', trigger }: TransferDialogProps) {
  const firestore = useFirestore();
  const [open, setOpen] = useState(false);
  const [moderators, setModerators] = useState<Moderator[]>([]);
  const [selectedMod, setSelectedMod] = useState('');
  const [note, setNote] = useState('');
  const [loading, setLoading] = useState(false);
  const [transferring, setTransferring] = useState(false);

  useEffect(() => {
    if (!open || !firestore) return;
    setLoading(true);
    getDocs(query(
      collection(firestore, 'users'),
      where('role', 'in', ['admin', 'moderator', 'team_leader', 'moderator_manager']),
    )).then(snap => {
      const mods = filterActiveUsers(snap.docs
        .map(d => ({ id: d.id, name: d.data().name || d.data().displayName || d.data().email || d.id, email: d.data().email || '', isActive: d.data().isActive as boolean | undefined } as Moderator)))
        .filter(m => m.id !== currentModeratorId);
      // Add AI Assistant as a virtual moderator option (always at top)
      const aiOption: Moderator = { id: 'AI', name: '🤖 AI Assistant', email: 'رد تلقائي ذكي' };
      if (currentModeratorId !== 'AI') {
        setModerators([aiOption, ...mods]);
      } else {
        setModerators(mods);
      }
      setLoading(false);
    }).catch(() => setLoading(false));
  }, [open, currentModeratorId, firestore]);

  const handleTransfer = async () => {
    if (!selectedMod) return;
    setTransferring(true);
    const mod = moderators.find(m => m.id === selectedMod);
    try {
      const chConfig = CHANNELS[channel];
      await apiFetch(chConfig.conversationsEndpoint, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          conversationId,
          action: 'transfer',
          moderatorId: selectedMod,
          moderatorName: mod?.name || '',
          transferNote: note,
          transferredBy: mod?.name || 'خدمة العملاء',
        }),
      });
      setOpen(false);
      setSelectedMod('');
      setNote('');
      onTransfer?.();
    } catch {
      // silent
    }
    setTransferring(false);
  };

  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogTrigger asChild>
        {trigger ?? (
          <Button variant="ghost" size="icon" className="h-7 w-7" disabled={disabled} title="تحويل المحادثة">
            <ArrowRightLeft className="h-3.5 w-3.5" />
          </Button>
        )}
      </DialogTrigger>
      <DialogContent className="w-[95vw] max-w-sm max-h-[85dvh] flex flex-col p-0">
        <DialogHeader className="px-4 pt-4 pb-2 shrink-0">
          <DialogTitle>🔄 تحويل المحادثة</DialogTitle>
        </DialogHeader>
        <div className="space-y-4 px-4 pb-2 flex-1 overflow-y-auto">
          <div>
            <Label className="text-xs mb-2 block">اختر مسؤول خدمة العملاء</Label>
            {loading ? (
              <div className="flex justify-center py-4"><Loader2 className="h-4 w-4 animate-spin" /></div>
            ) : (
              <RadioGroup value={selectedMod} onValueChange={setSelectedMod}>
                {/* Plain overflow div — Radix ScrollArea doesn't scroll with max-h on root */}
                <div className="max-h-52 overflow-y-auto overscroll-contain">
                  {moderators.map(mod => (
                    <label key={mod.id} className="flex items-center gap-2 p-2 rounded hover:bg-slate-50 dark:hover:bg-slate-800 cursor-pointer text-sm">
                      <RadioGroupItem value={mod.id} />
                      <div>
                        <p className="font-medium text-xs">{mod.name}</p>
                        <p className="text-[10px] text-muted-foreground">{mod.email}</p>
                      </div>
                    </label>
                  ))}
                  {moderators.length === 0 && !loading && (
                    <p className="text-xs text-muted-foreground text-center py-4">لا يوجد مسؤولو خدمة عملاء آخرون</p>
                  )}
                </div>
              </RadioGroup>
            )}
          </div>
          <div>
            <Label className="text-xs">سبب التحويل (اختياري)</Label>
            <Textarea
              value={note}
              onChange={e => setNote(e.target.value)}
              rows={2}
              placeholder="مثلاً: العميل محتاج متخصص في السير الذاتية الخليجية"
              className="text-sm mt-1"
            />
          </div>
        </div>
        <DialogFooter className="px-4 pb-4 pt-2 shrink-0 border-t border-slate-200 dark:border-slate-800">
          <Button onClick={handleTransfer} disabled={!selectedMod || transferring} size="sm" className="w-full sm:w-auto">
            {transferring ? <Loader2 className="h-3 w-3 animate-spin mr-1" /> : null}
            تحويل
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
