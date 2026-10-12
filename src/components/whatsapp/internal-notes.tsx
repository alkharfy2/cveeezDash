'use client';
import { apiFetch } from '@/lib/api-client';

import { useState, useEffect, type ReactNode } from 'react';
import { Button } from '@/components/ui/button';
import { Textarea } from '@/components/ui/textarea';
import { Sheet, SheetContent, SheetHeader, SheetTitle, SheetTrigger } from '@/components/ui/sheet';
import { StickyNote, Trash2, Loader2 } from 'lucide-react';
import { type WhatsAppChannel } from '@/lib/channel-config';

export interface Note {
  id: string;
  text: string;
  createdBy: string;
  createdByName: string;
  createdAt: { _seconds: number };
  isPinned: boolean;
}

interface InternalNotesProps {
  conversationId: string;
  userId: string;
  userName?: string;
  channel?: WhatsAppChannel;
  /** Replaces the default icon button (the sheet's trigger). */
  trigger?: ReactNode;
  /** Called with the list after every load / delete, so a summary elsewhere can stay current. */
  onNotesLoaded?: (notes: Note[]) => void;
}

export function InternalNotes({ conversationId, userId, userName, channel = 'cveeez', trigger, onNotesLoaded }: InternalNotesProps) {
  const [notes, setNotes] = useState<Note[]>([]);
  const [newNote, setNewNote] = useState('');
  const [loading, setLoading] = useState(false);
  const [saving, setSaving] = useState(false);
  const [open, setOpen] = useState(false);

  const loadNotes = async () => {
    setLoading(true);
    try {
      const res = await apiFetch(`/api/whatsapp/notes?conversationId=${encodeURIComponent(conversationId)}&channel=${channel}`);
      const data = await res.json();
      if (data.notes) { setNotes(data.notes); onNotesLoaded?.(data.notes); }
    } catch { /* ignore */ }
    setLoading(false);
  };

  useEffect(() => {
    if (open && conversationId) loadNotes();
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, conversationId]);

  const handleAdd = async () => {
    if (!newNote.trim()) return;
    setSaving(true);
    try {
      await apiFetch('/api/whatsapp/notes', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          conversationId,
          text: newNote.trim(),
          createdBy: userId,
          createdByName: userName || 'مودريتور',
          channel,
        }),
      });
      setNewNote('');
      await loadNotes();
    } catch { /* ignore */ }
    setSaving(false);
  };

  const handleDelete = async (noteId: string) => {
    try {
      await apiFetch('/api/whatsapp/notes', {
        method: 'DELETE',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ conversationId, noteId, channel }),
      });
      const rest = notes.filter(n => n.id !== noteId);
      setNotes(rest);
      onNotesLoaded?.(rest);
    } catch { /* ignore */ }
  };

  return (
    <Sheet open={open} onOpenChange={setOpen}>
      <SheetTrigger asChild>
        {trigger ?? (
          <Button
            variant="ghost"
            size="icon"
            className="h-7 w-7 text-amber-600 dark:text-amber-400"
            title="ملاحظات داخلية"
          >
            <StickyNote className="h-3.5 w-3.5" />
          </Button>
        )}
      </SheetTrigger>
      <SheetContent side="left" className="w-80 sm:w-96 flex flex-col">
        <SheetHeader className="shrink-0">
          <SheetTitle>📝 ملاحظات داخلية</SheetTitle>
        </SheetHeader>
        <div className="mt-4 flex flex-col flex-1 min-h-0 gap-3">
          <div className="space-y-2 shrink-0">
            <Textarea
              placeholder="أكتب ملاحظة للفريق..."
              value={newNote}
              onChange={e => setNewNote(e.target.value)}
              rows={2}
              className="resize-none text-sm"
            />
            <Button
              size="sm"
              className="w-full"
              onClick={handleAdd}
              disabled={!newNote.trim() || saving}
            >
              {saving ? <Loader2 className="h-3 w-3 animate-spin mr-1" /> : null}
              إضافة ملاحظة
            </Button>
          </div>
          {/* flex-1 + min-h-0 so the list always fills the remaining height and
              scrolls — the old h-[calc(100vh-200px)] magic number pushed the
              bottom of long note lists off-screen. */}
          <div className="flex-1 min-h-0 overflow-y-auto overscroll-contain">
            {loading ? (
              <div className="flex justify-center py-8">
                <Loader2 className="h-4 w-4 animate-spin" />
              </div>
            ) : notes.length === 0 ? (
              <p className="text-xs text-muted-foreground text-center py-8">لا توجد ملاحظات بعد</p>
            ) : (
              <div className="space-y-2">
                {notes.map(note => (
                  <div
                    key={note.id}
                    className="bg-amber-50 dark:bg-amber-900/20 border border-amber-200 dark:border-amber-800 rounded-lg p-3 text-sm"
                  >
                    <p className="whitespace-pre-wrap text-slate-800 dark:text-slate-200">{note.text}</p>
                    <div className="flex items-center justify-between mt-2 text-[10px] text-muted-foreground">
                      <span>{note.createdByName} — {new Date(note.createdAt._seconds * 1000).toLocaleDateString('ar-EG-u-nu-latn', { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' })}</span>
                      {note.createdBy === userId && (
                        <button onClick={() => handleDelete(note.id)} className="text-red-400 hover:text-red-600">
                          <Trash2 className="h-3 w-3" />
                        </button>
                      )}
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>
        </div>
      </SheetContent>
    </Sheet>
  );
}
