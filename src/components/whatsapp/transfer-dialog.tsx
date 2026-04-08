'use client';

import { useState, useEffect } from 'react';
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
import { ScrollArea } from '@/components/ui/scroll-area';
import { ArrowRightLeft, Loader2 } from 'lucide-react';
import { collection, getDocs } from 'firebase/firestore';
import { useFirestore } from '@/firebase';
import { CHANNELS, type WhatsAppChannel } from '@/lib/channel-config';

interface Moderator {
  id: string;
  name: string;
  email: string;
}

interface TransferDialogProps {
  conversationId: string;
  currentModeratorId?: string;
  disabled?: boolean;
  onTransfer?: () => void;
  channel?: WhatsAppChannel;
}

export function TransferDialog({ conversationId, currentModeratorId, disabled, onTransfer, channel = 'cveeez' }: TransferDialogProps) {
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
    getDocs(collection(firestore, 'users')).then(snap => {
      const mods = snap.docs
        .map(d => ({ id: d.id, name: d.data().name || d.data().displayName || d.data().email || d.id, email: d.data().email || '' } as Moderator))
        .filter(m => m.id !== currentModeratorId);
      setModerators(mods);
      setLoading(false);
    }).catch(() => setLoading(false));
  }, [open, currentModeratorId, firestore]);

  const handleTransfer = async () => {
    if (!selectedMod) return;
    setTransferring(true);
    const mod = moderators.find(m => m.id === selectedMod);
    try {
      const chConfig = CHANNELS[channel];
      await fetch(chConfig.conversationsEndpoint, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          conversationId,
          action: 'transfer',
          moderatorId: selectedMod,
          moderatorName: mod?.name || '',
          transferNote: note,
          transferredBy: mod?.name || 'مودريتور',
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
        <Button variant="ghost" size="icon" className="h-7 w-7" disabled={disabled} title="تحويل المحادثة">
          <ArrowRightLeft className="h-3.5 w-3.5" />
        </Button>
      </DialogTrigger>
      <DialogContent className="max-w-sm">
        <DialogHeader>
          <DialogTitle>🔄 تحويل المحادثة</DialogTitle>
        </DialogHeader>
        <div className="space-y-4">
          <div>
            <Label className="text-xs mb-2 block">اختر المودريتور</Label>
            {loading ? (
              <div className="flex justify-center py-4"><Loader2 className="h-4 w-4 animate-spin" /></div>
            ) : (
              <RadioGroup value={selectedMod} onValueChange={setSelectedMod}>
                <ScrollArea className="max-h-40">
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
                    <p className="text-xs text-muted-foreground text-center py-4">لا يوجد مودريتورز آخرين</p>
                  )}
                </ScrollArea>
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
        <DialogFooter>
          <Button onClick={handleTransfer} disabled={!selectedMod || transferring} size="sm">
            {transferring ? <Loader2 className="h-3 w-3 animate-spin mr-1" /> : null}
            تحويل
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
