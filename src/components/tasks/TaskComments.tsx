'use client';

import React, { useState, useEffect, useCallback, useMemo, useRef } from 'react';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { Textarea } from '@/components/ui/textarea';
import { Avatar, AvatarFallback } from '@/components/ui/avatar';
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogDescription,
} from '@/components/ui/dialog';
import { useToast } from '@/hooks/use-toast';
import { useUser, useFirestore } from '@/firebase';
import {
  collection,
  addDoc,
  query,
  where,
  orderBy,
  onSnapshot,
  deleteDoc,
  updateDoc,
  doc,
  serverTimestamp,
} from 'firebase/firestore';
import {
  MessageSquare,
  Trash2,
  Loader2,
  Send,
  Paperclip,
  X,
  FileText,
  Inbox,
  Download,
  UserCircle,
  Reply,
  CheckCircle2,
  Check,
} from 'lucide-react';
import { format } from 'date-fns';
import { ar } from 'date-fns/locale';
import { notifyCommentAdded } from '@/lib/notifications';
import { uploadMultipleFiles } from '@/lib/storage-service';
import { STORAGE_FOLDERS } from '@/lib/r2';
import { apiFetch } from '@/lib/api-client';
import { cn } from '@/lib/utils';
import { FilePreviewModal } from '@/components/tasks/FilePreviewModal';

interface CommentAttachment {
  url: string;
  name: string;
  type: 'image' | 'file';
}

interface Comment {
  id: string;
  taskId: string;
  userId: string;
  userName: string;
  userRole: string;
  text: string;
  attachments?: CommentAttachment[];
  source?: 'client' | 'internal';
  parentId?: string | null;
  sourceMessageId?: string;
  resolved?: boolean;
  resolvedBy?: string;
  resolvedByName?: string;
  resolvedAt?: any;
  reactions?: Record<string, string[]>;
  createdAt: any;
}

interface ConvMessage {
  id: string;
  direction: 'inbound' | 'outbound';
  type: string;
  text: string;
  mediaUrl?: string;
  timestamp: number;
  sentByName?: string;
}

interface TaskCommentsProps {
  taskId: string;
  taskDisplayId?: string;
  clientName?: string;
  designerId?: string;
  moderatorId?: string;
  /** WhatsApp conversation id of this task's client (enables "pull from chat"). */
  conversationId?: string | null;
}

const IMAGE_EXT = /\.(png|jpe?g|webp|gif|heic|bmp|svg)(\?|$)/i;
const isImageUrl = (url: string) => IMAGE_EXT.test(url);

const REACTION_OPTIONS = [
  { key: 'like', emoji: '👍' },
  { key: 'done', emoji: '✅' },
  { key: 'heart', emoji: '❤️' },
] as const;

const MANAGER_ROLES = ['admin', 'moderator', 'team_leader', 'designer_manager', 'moderator_manager'];

export function TaskComments({
  taskId,
  taskDisplayId,
  clientName,
  designerId,
  moderatorId,
  conversationId,
}: TaskCommentsProps) {
  const { user } = useUser();
  const firestore = useFirestore();
  const { toast } = useToast();

  const [comments, setComments] = useState<Comment[]>([]);
  const [newComment, setNewComment] = useState('');
  const [pendingFiles, setPendingFiles] = useState<File[]>([]);
  const [loading, setLoading] = useState(true);
  const [submitting, setSubmitting] = useState(false);
  const [replyTo, setReplyTo] = useState<{ id: string; name: string } | null>(null);
  const textareaRef = useRef<HTMLTextAreaElement>(null);

  // Lightbox preview state.
  const [previewFiles, setPreviewFiles] = useState<{ url: string; name?: string; type?: 'image' | 'pdf' | 'other' }[]>([]);
  const [previewIndex, setPreviewIndex] = useState(0);
  const [showPreview, setShowPreview] = useState(false);

  // "Pull from client chat" picker.
  const [pickerOpen, setPickerOpen] = useState(false);
  const [pickerLoading, setPickerLoading] = useState(false);
  const [pickerMessages, setPickerMessages] = useState<ConvMessage[]>([]);
  const [importingId, setImportingId] = useState<string | null>(null);

  const canImportFromChat = !!conversationId && user?.role !== 'designer';

  // تحميل التعليقات
  useEffect(() => {
    if (!taskId || !firestore) {
      setLoading(false);
      return;
    }

    const q = query(
      collection(firestore, 'taskComments'),
      where('taskId', '==', taskId),
      orderBy('createdAt', 'desc')
    );

    const unsubscribe = onSnapshot(
      q,
      (snapshot) => {
        const loadedComments = snapshot.docs.map((doc) => ({
          id: doc.id,
          ...doc.data(),
        })) as Comment[];
        setComments(loadedComments);
        setLoading(false);
      },
      (error) => {
        console.error('Error loading comments:', error);
        toast({
          variant: 'destructive',
          title: 'خطأ في التعليقات',
          description: 'تحقق من صلاحيات Firestore للمجموعة taskComments',
        });
        setLoading(false);
      }
    );

    return () => unsubscribe();
  }, [taskId, firestore, toast]);

  // تجميع: تعليقات رئيسية (الأحدث أولاً) + ردود كل تعليق (الأقدم أولاً).
  // تعليق parentId بتاعه محذوف يترندر كتعليق رئيسي بدل ما يختفي.
  const { topLevel, repliesByParent, importedMessageIds, resolvedCount } = useMemo(() => {
    const ids = new Set(comments.map((c) => c.id));
    const top: Comment[] = [];
    const replies = new Map<string, Comment[]>();
    const imported = new Set<string>();
    let resolved = 0;
    for (const c of comments) {
      if (c.sourceMessageId) imported.add(c.sourceMessageId);
      if (c.parentId && ids.has(c.parentId)) {
        const arr = replies.get(c.parentId) || [];
        arr.push(c);
        replies.set(c.parentId, arr);
      } else {
        top.push(c);
        if (c.resolved) resolved++;
      }
    }
    // replies asc (القائمة الأساسية desc)
    replies.forEach((arr) => arr.reverse());
    return { topLevel: top, repliesByParent: replies, importedMessageIds: imported, resolvedCount: resolved };
  }, [comments]);

  // إضافة الملفات المختارة لقائمة الانتظار
  const handlePickFiles = (e: React.ChangeEvent<HTMLInputElement>) => {
    const files = Array.from(e.target.files || []);
    if (files.length) setPendingFiles((prev) => [...prev, ...files]);
    e.target.value = ''; // allow re-selecting the same file
  };

  // لصق سكرين شوت مباشرة (Ctrl+V) في خانة التعليق
  const handlePaste = (e: React.ClipboardEvent<HTMLTextAreaElement>) => {
    const items = Array.from(e.clipboardData?.items || []);
    const images = items.filter((i) => i.type.startsWith('image/'));
    if (images.length === 0) return;
    e.preventDefault();
    const files = images
      .map((i, idx) => {
        const f = i.getAsFile();
        if (!f) return null;
        const ext = (f.type.split('/')[1] || 'png').replace('jpeg', 'jpg');
        return new File([f], `screenshot-${Date.now()}-${idx + 1}.${ext}`, { type: f.type });
      })
      .filter(Boolean) as File[];
    if (files.length) {
      setPendingFiles((prev) => [...prev, ...files]);
      toast({ title: '📋 تم اللصق', description: `أُضيفت ${files.length} صورة للمرفقات` });
    }
  };

  const removePendingFile = (idx: number) => {
    setPendingFiles((prev) => prev.filter((_, i) => i !== idx));
  };

  // كتابة تعليق في Firestore + إطلاق الإشعارات (الاتجاه حسب مين بيكتب)
  const saveComment = useCallback(
    async (opts: {
      text: string;
      attachments?: CommentAttachment[];
      source: 'client' | 'internal';
      parentId?: string | null;
      sourceMessageId?: string;
    }) => {
      const authorName = opts.source === 'client' ? clientName || 'العميل' : user?.name || user?.email || 'مستخدم';
      const authorRole = opts.source === 'client' ? 'client' : user?.role || 'user';

      await addDoc(collection(firestore, 'taskComments'), {
        taskId,
        userId: user?.uid || '',
        userName: authorName,
        userRole: authorRole,
        text: opts.text,
        attachments: opts.attachments || [],
        source: opts.source,
        parentId: opts.parentId || null,
        ...(opts.sourceMessageId ? { sourceMessageId: opts.sourceMessageId } : {}),
        createdAt: serverTimestamp(),
      });

      // اتجاه الإشعار: المصمم بيكتب → بلّغ المودريتور؛ غير كده → بلّغ المصمم.
      const isDesignerCommenting = !!designerId && user?.uid === designerId;
      const recipientId = isDesignerCommenting ? moderatorId : designerId;
      const recipientRole: 'designer' | 'moderator' = isDesignerCommenting ? 'moderator' : 'designer';

      if (recipientId && user?.uid !== recipientId && taskDisplayId && clientName) {
        try {
          await notifyCommentAdded(
            firestore,
            taskId,
            taskDisplayId,
            clientName,
            user?.name || user?.email || 'مستخدم',
            recipientId,
            {
              commentText: opts.text || (opts.attachments?.length ? '📎 مرفق' : ''),
              source: opts.source,
              attachmentCount: opts.attachments?.length || 0,
              recipientRole,
              attachments: opts.attachments,
            }
          );
        } catch (notifError) {
          console.error('Error sending notification:', notifError);
        }
      }
    },
    [firestore, taskId, taskDisplayId, clientName, designerId, moderatorId, user]
  );

  // إضافة تعليق جديد (نص + مرفقات اختيارية، وممكن يكون رد)
  const handleAddComment = async () => {
    if (!newComment.trim() && pendingFiles.length === 0) {
      toast({ variant: 'destructive', title: 'خطأ', description: 'اكتب تعليقاً أو أرفق ملفاً' });
      return;
    }
    if (!user) {
      toast({ variant: 'destructive', title: 'خطأ', description: 'يجب تسجيل الدخول أولاً' });
      return;
    }

    setSubmitting(true);
    try {
      let attachments: CommentAttachment[] = [];
      if (pendingFiles.length > 0) {
        const urls = await uploadMultipleFiles(pendingFiles, taskId, STORAGE_FOLDERS.COMMENTS);
        if (urls.length < pendingFiles.length) {
          toast({
            variant: 'destructive',
            title: 'تنبيه',
            description: `تعذّر رفع ${pendingFiles.length - urls.length} ملف (النوع أو الحجم غير مدعوم)`,
          });
        }
        attachments = urls.map((url, i) => ({
          url,
          name: pendingFiles[i]?.name || 'ملف',
          type: (pendingFiles[i]?.type || '').startsWith('image/') || isImageUrl(url) ? 'image' : 'file',
        }));
      }

      await saveComment({
        text: newComment.trim(),
        attachments,
        source: 'internal',
        parentId: replyTo?.id || null,
      });

      setNewComment('');
      setPendingFiles([]);
      setReplyTo(null);
      toast({ title: 'تم بنجاح', description: replyTo ? 'تم إضافة الرد' : 'تم إضافة التعليق' });
    } catch (error: any) {
      console.error('Error adding comment:', error);
      toast({ variant: 'destructive', title: 'فشل', description: error.message });
    } finally {
      setSubmitting(false);
    }
  };

  // فتح نافذة سحب رسالة من محادثة العميل
  const openPicker = async () => {
    if (!conversationId) return;
    setPickerOpen(true);
    setPickerLoading(true);
    try {
      const res = await apiFetch(
        `/api/whatsapp/task-messages?taskId=${encodeURIComponent(taskId)}&conversationId=${encodeURIComponent(conversationId)}`
      );
      if (!res.ok) {
        const d = await res.json().catch(() => ({}));
        toast({ variant: 'destructive', title: 'تعذّر تحميل المحادثة', description: d?.error || 'حدث خطأ' });
        setPickerMessages([]);
        return;
      }
      const data = await res.json();
      const msgs: ConvMessage[] = Array.isArray(data.messages) ? data.messages : [];
      // الأحدث أولاً + رسائل العميل فقط (inbound) لأنها "تعليق العميل"
      setPickerMessages(msgs.filter((m) => m.direction === 'inbound').reverse());
    } catch (e: any) {
      toast({ variant: 'destructive', title: 'فشل', description: e?.message || 'خطأ في الشبكة' });
      setPickerMessages([]);
    } finally {
      setPickerLoading(false);
    }
  };

  // اعتماد رسالة العميل كتعليق (مع منع التكرار عبر sourceMessageId)
  const handleImportMessage = async (m: ConvMessage) => {
    if (importedMessageIds.has(m.id)) {
      toast({ title: 'موجودة بالفعل', description: 'الرسالة دي اتضافت كتعليق قبل كده' });
      return;
    }
    setImportingId(m.id);
    try {
      const attachments: CommentAttachment[] = m.mediaUrl
        ? [{ url: m.mediaUrl, name: 'مرفق العميل', type: isImageUrl(m.mediaUrl) ? 'image' : 'file' }]
        : [];
      const text = (m.text || '').trim() || (attachments.length ? '📎 مرفق من العميل' : `[${m.type}]`);

      await saveComment({ text, attachments, source: 'client', sourceMessageId: m.id });

      toast({ title: 'تم', description: 'تمت إضافة تعليق العميل' });
      setPickerOpen(false);
    } catch (error: any) {
      toast({ variant: 'destructive', title: 'فشل', description: error.message });
    } finally {
      setImportingId(null);
    }
  };

  // حذف تعليق
  const handleDeleteComment = async (commentId: string, userId: string) => {
    if (user?.uid !== userId && user?.role !== 'admin') {
      toast({ variant: 'destructive', title: 'خطأ', description: 'غير مصرح لك بحذف هذا التعليق' });
      return;
    }
    try {
      await deleteDoc(doc(firestore, 'taskComments', commentId));
      toast({ title: 'تم الحذف', description: 'تم حذف التعليق بنجاح' });
    } catch (error: any) {
      console.error('Error deleting comment:', error);
      toast({ variant: 'destructive', title: 'فشل', description: error.message });
    }
  };

  // تفاعل سريع (👍 ✅ ❤️) — toggle
  const toggleReaction = async (comment: Comment, key: string) => {
    if (!user) return;
    const current = comment.reactions?.[key] || [];
    const mine = current.includes(user.uid);
    const next = {
      ...(comment.reactions || {}),
      [key]: mine ? current.filter((u) => u !== user.uid) : [...current, user.uid],
    };
    try {
      await updateDoc(doc(firestore, 'taskComments', comment.id), { reactions: next });
    } catch (error: any) {
      toast({ variant: 'destructive', title: 'فشل', description: error.message });
    }
  };

  // «تم الحل ✓» — المصمم/المشرف/صاحب التعليق
  const canResolve = (c: Comment) =>
    !c.parentId &&
    (user?.uid === designerId || MANAGER_ROLES.includes(user?.role || '') || user?.uid === c.userId);

  const toggleResolved = async (c: Comment) => {
    if (!user) return;
    try {
      await updateDoc(
        doc(firestore, 'taskComments', c.id),
        c.resolved
          ? { resolved: false, resolvedBy: null, resolvedByName: null, resolvedAt: null }
          : {
              resolved: true,
              resolvedBy: user.uid,
              resolvedByName: user.name || user.email || 'مستخدم',
              resolvedAt: serverTimestamp(),
            }
      );
    } catch (error: any) {
      toast({ variant: 'destructive', title: 'فشل', description: error.message });
    }
  };

  // فتح معاينة مرفق (lightbox) — الصور وPDF جوه المودال، الباقي تاب جديد
  const openAttachmentPreview = (attachments: CommentAttachment[], clicked: number) => {
    const previewable = attachments
      .map((a, originalIdx) => ({ a, originalIdx }))
      .filter(({ a }) => a.type === 'image' || /\.pdf(\?|$)/i.test(a.url));
    const files = previewable.map(({ a }) => ({
      url: a.url,
      name: a.name,
      type: (a.type === 'image' ? 'image' : 'pdf') as 'image' | 'pdf',
    }));
    const idx = previewable.findIndex(({ originalIdx }) => originalIdx === clicked);
    if (files.length === 0 || idx < 0) return;
    setPreviewFiles(files);
    setPreviewIndex(idx);
    setShowPreview(true);
  };

  const startReply = (c: Comment) => {
    setReplyTo({ id: c.id, name: c.userName });
    textareaRef.current?.focus();
  };

  const formatCommentDate = (timestamp: any) => {
    if (!timestamp) return '';
    const date = timestamp.toDate ? timestamp.toDate() : new Date(timestamp);
    return format(date, 'PPp', { locale: ar });
  };

  const fmtMsgTime = (ms: number) => {
    if (!ms) return '';
    try {
      return new Date(ms).toLocaleString('ar-EG', { dateStyle: 'short', timeStyle: 'short' });
    } catch {
      return '';
    }
  };

  const getRoleLabel = (role: string) => {
    const roles: Record<string, string> = {
      admin: 'مدير',
      moderator: 'مشرف',
      designer: 'مصمم',
      client: 'عميل',
      team_leader: 'قائد فريق',
      designer_manager: 'مدير المصممين',
      moderator_manager: 'مدير المودريتور',
    };
    return roles[role] || role;
  };

  const getInitials = (name: string) => {
    if (!name) return 'M';
    const words = name.split(' ');
    if (words.length >= 2) return words[0][0] + words[1][0];
    return name.slice(0, 2).toUpperCase();
  };

  // عرض مرفقات تعليق
  const renderAttachments = (attachments?: CommentAttachment[]) => {
    if (!attachments || attachments.length === 0) return null;
    return (
      <div className="mt-2 flex flex-wrap gap-2">
        {attachments.map((att, i) =>
          att.type === 'image' ? (
            <button
              key={i}
              type="button"
              onClick={() => openAttachmentPreview(attachments, i)}
              className="block focus:outline-none focus:ring-2 focus:ring-purple-500 rounded-lg"
            >
              {/* eslint-disable-next-line @next/next/no-img-element */}
              <img
                src={att.url}
                alt={att.name}
                className="h-20 w-20 rounded-lg object-cover border border-border hover:opacity-90 transition-opacity"
                loading="lazy"
              />
            </button>
          ) : /\.pdf(\?|$)/i.test(att.url) ? (
            <button
              key={i}
              type="button"
              onClick={() => openAttachmentPreview(attachments, i)}
              className="inline-flex items-center gap-2 rounded-lg border border-border bg-background px-3 py-2 text-xs hover:bg-muted transition-colors max-w-[200px]"
            >
              <FileText className="h-4 w-4 shrink-0 text-red-600" />
              <span className="truncate">{att.name}</span>
            </button>
          ) : (
            <a
              key={i}
              href={att.url}
              target="_blank"
              rel="noopener noreferrer"
              className="inline-flex items-center gap-2 rounded-lg border border-border bg-background px-3 py-2 text-xs hover:bg-muted transition-colors max-w-[200px]"
            >
              <FileText className="h-4 w-4 shrink-0 text-blue-600" />
              <span className="truncate">{att.name}</span>
              <Download className="h-3.5 w-3.5 shrink-0 opacity-60" />
            </a>
          )
        )}
      </div>
    );
  };

  // شريط التفاعلات أسفل التعليق
  const renderReactions = (c: Comment) => (
    <div className="mt-2 flex items-center gap-1.5 flex-wrap">
      {REACTION_OPTIONS.map(({ key, emoji }) => {
        const uids = c.reactions?.[key] || [];
        const mine = !!user && uids.includes(user.uid);
        if (uids.length === 0 && !mine) {
          return (
            <button
              key={key}
              type="button"
              onClick={() => toggleReaction(c, key)}
              className="rounded-full px-1.5 py-0.5 text-sm opacity-0 group-hover:opacity-60 hover:!opacity-100 transition-opacity"
              title="تفاعل"
            >
              {emoji}
            </button>
          );
        }
        return (
          <button
            key={key}
            type="button"
            onClick={() => toggleReaction(c, key)}
            className={cn(
              'inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-xs transition-colors',
              mine
                ? 'border-purple-400 bg-purple-50 dark:bg-purple-950/30 text-purple-700 dark:text-purple-300'
                : 'border-border bg-background hover:bg-muted'
            )}
          >
            <span>{emoji}</span>
            <span>{uids.length}</span>
          </button>
        );
      })}
    </div>
  );

  // كارت تعليق واحد (رئيسي أو رد)
  const renderComment = (comment: Comment, isReply = false) => {
    const fromClient = comment.source === 'client';
    return (
      <div
        key={comment.id}
        className={cn(
          'group flex gap-2 sm:gap-3 p-3 sm:p-4 rounded-lg transition-colors',
          fromClient
            ? 'bg-emerald-50 dark:bg-emerald-950/20 border border-emerald-200 dark:border-emerald-900'
            : 'bg-muted/50 hover:bg-muted',
          comment.resolved && !isReply && 'border-s-4 border-s-green-500',
          isReply && 'ms-8 sm:ms-12 bg-background border border-border'
        )}
      >
        {/* الأفاتار */}
        <Avatar className={cn('flex-shrink-0', isReply ? 'h-7 w-7' : 'h-8 w-8 sm:h-10 sm:w-10')}>
          <AvatarFallback
            className={cn(
              'text-white font-semibold',
              fromClient
                ? 'bg-gradient-to-br from-emerald-500 to-green-600'
                : 'bg-gradient-to-br from-purple-500 to-blue-500'
            )}
          >
            {fromClient ? <UserCircle className="h-5 w-5" /> : getInitials(comment.userName)}
          </AvatarFallback>
        </Avatar>

        {/* المحتوى */}
        <div className="flex-1 min-w-0">
          <div className="flex items-start justify-between gap-2 mb-1">
            <div>
              <div className="flex items-center gap-2 flex-wrap">
                <h4 className="font-semibold text-sm">{comment.userName}</h4>
                {fromClient && (
                  <span className="inline-flex items-center rounded-full bg-emerald-100 text-emerald-700 dark:bg-emerald-900/40 dark:text-emerald-400 px-2 py-0.5 text-[10px] font-medium">
                    تعليق العميل
                  </span>
                )}
                {comment.resolved && !isReply && (
                  <span className="inline-flex items-center gap-1 rounded-full bg-green-100 text-green-700 dark:bg-green-900/40 dark:text-green-400 px-2 py-0.5 text-[10px] font-medium">
                    <Check className="h-3 w-3" />
                    تم الحل{comment.resolvedByName ? ` — ${comment.resolvedByName}` : ''}
                  </span>
                )}
              </div>
              <p className="text-xs text-muted-foreground">
                {getRoleLabel(comment.userRole)} • {formatCommentDate(comment.createdAt)}
              </p>
            </div>
            <div className="flex items-center gap-0.5 shrink-0">
              {/* تم الحل */}
              {canResolve(comment) && (
                <Button
                  variant="ghost"
                  size="icon"
                  className={cn(
                    'h-9 w-9',
                    comment.resolved
                      ? 'text-green-600 hover:text-green-700'
                      : 'text-muted-foreground hover:text-green-600'
                  )}
                  onClick={() => toggleResolved(comment)}
                  title={comment.resolved ? 'إلغاء «تم الحل»' : 'تعليم كـ «تم الحل»'}
                >
                  <CheckCircle2 className="h-4 w-4" />
                </Button>
              )}
              {/* رد */}
              {!isReply && (
                <Button
                  variant="ghost"
                  size="icon"
                  className="h-9 w-9 text-muted-foreground hover:text-blue-600"
                  onClick={() => startReply(comment)}
                  title="رد"
                >
                  <Reply className="h-4 w-4" />
                </Button>
              )}
              {/* حذف */}
              {(user?.uid === comment.userId || user?.role === 'admin') && (
                <Button
                  variant="ghost"
                  size="icon"
                  className="h-9 w-9 text-red-600 hover:text-red-700 hover:bg-red-50"
                  onClick={() => handleDeleteComment(comment.id, comment.userId)}
                >
                  <Trash2 className="h-4 w-4" />
                </Button>
              )}
            </div>
          </div>
          {comment.text && <p className="text-sm whitespace-pre-wrap break-words">{comment.text}</p>}
          {renderAttachments(comment.attachments)}
          {renderReactions(comment)}
        </div>
      </div>
    );
  };

  return (
    <Card>
      <CardHeader>
        <div className="flex items-center justify-between gap-2 flex-wrap">
          <CardTitle className="flex items-center gap-2">
            <MessageSquare className="h-5 w-5" />
            التعليقات ({comments.length})
            {topLevel.length > 0 && resolvedCount > 0 && (
              <span className="text-xs font-normal text-green-600 dark:text-green-400">
                — {resolvedCount}/{topLevel.length} تم حلها ✓
              </span>
            )}
          </CardTitle>
          {canImportFromChat && (
            <Button variant="outline" size="sm" onClick={openPicker} className="gap-2">
              <Inbox className="h-4 w-4" />
              سحب من محادثة العميل
            </Button>
          )}
        </div>
      </CardHeader>
      <CardContent className="space-y-6">
        {/* نموذج إضافة تعليق جديد */}
        <div className="space-y-3">
          {replyTo && (
            <div className="flex items-center justify-between rounded-lg bg-blue-50 dark:bg-blue-950/30 border border-blue-200 dark:border-blue-900 px-3 py-2 text-xs">
              <span className="inline-flex items-center gap-1.5 text-blue-700 dark:text-blue-300">
                <Reply className="h-3.5 w-3.5" />
                رد على {replyTo.name}
              </span>
              <button type="button" onClick={() => setReplyTo(null)} className="text-blue-600 hover:text-blue-800">
                <X className="h-4 w-4" />
              </button>
            </div>
          )}
          <Textarea
            ref={textareaRef}
            placeholder={replyTo ? `اكتب ردك على ${replyTo.name}...` : 'اكتب تعليقك هنا... (ممكن تلصق سكرين شوت Ctrl+V)'}
            value={newComment}
            onChange={(e) => setNewComment(e.target.value)}
            onPaste={handlePaste}
            rows={3}
            className="resize-none"
          />

          {/* المرفقات المختارة قبل الإرسال */}
          {pendingFiles.length > 0 && (
            <div className="flex flex-wrap gap-2">
              {pendingFiles.map((f, i) => (
                <span
                  key={i}
                  className="inline-flex items-center gap-1.5 rounded-full bg-muted px-3 py-1 text-xs"
                >
                  <Paperclip className="h-3 w-3" />
                  <span className="truncate max-w-[140px]">{f.name}</span>
                  <button
                    type="button"
                    onClick={() => removePendingFile(i)}
                    className="text-red-500 hover:text-red-600"
                    aria-label="إزالة"
                  >
                    <X className="h-3.5 w-3.5" />
                  </button>
                </span>
              ))}
            </div>
          )}

          <div className="flex items-center gap-2">
            <input
              id="comment-files"
              type="file"
              multiple
              accept="image/*,application/pdf,.doc,.docx"
              className="hidden"
              onChange={handlePickFiles}
            />
            <Button
              type="button"
              variant="outline"
              onClick={() => document.getElementById('comment-files')?.click()}
              disabled={submitting}
              className="shrink-0"
            >
              <Paperclip className="h-4 w-4 mr-2" />
              إرفاق ملف
            </Button>
            <Button
              onClick={handleAddComment}
              disabled={submitting || (!newComment.trim() && pendingFiles.length === 0)}
              className="flex-1"
            >
              {submitting ? (
                <>
                  <Loader2 className="h-4 w-4 animate-spin mr-2" />
                  جاري الإرسال...
                </>
              ) : (
                <>
                  <Send className="h-4 w-4 mr-2" />
                  {replyTo ? 'إرسال الرد' : 'إضافة تعليق'}
                </>
              )}
            </Button>
          </div>
        </div>

        {/* قائمة التعليقات */}
        <div className="space-y-4">
          {loading ? (
            <div className="text-center py-8">
              <Loader2 className="h-8 w-8 animate-spin mx-auto text-purple-600" />
            </div>
          ) : comments.length === 0 ? (
            <div className="text-center py-8">
              <MessageSquare className="h-12 w-12 mx-auto text-gray-300 mb-2" />
              <p className="text-muted-foreground">لا توجد تعليقات بعد</p>
              <p className="text-sm text-muted-foreground">كن أول من يعلق على هذه المهمة</p>
            </div>
          ) : (
            topLevel.map((comment) => (
              <div key={comment.id} className="space-y-2">
                {renderComment(comment)}
                {(repliesByParent.get(comment.id) || []).map((reply) => renderComment(reply, true))}
              </div>
            ))
          )}
        </div>
      </CardContent>

      {/* Lightbox معاينة المرفقات */}
      <FilePreviewModal
        isOpen={showPreview}
        onClose={() => setShowPreview(false)}
        files={previewFiles}
        initialIndex={previewIndex}
      />

      {/* نافذة سحب رسالة من محادثة العميل */}
      <Dialog open={pickerOpen} onOpenChange={setPickerOpen}>
        <DialogContent className="max-w-lg max-h-[80vh] flex flex-col">
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2">
              <Inbox className="h-5 w-5 text-emerald-600" />
              اختر رسالة من العميل
            </DialogTitle>
            <DialogDescription>
              اضغط على «اعتمد كتعليق» لتحويل رسالة العميل إلى تعليق داخل المهمة، وسيصل المصمم إشعار بها.
            </DialogDescription>
          </DialogHeader>

          <div className="flex-1 overflow-y-auto -mx-1 px-1 space-y-2">
            {pickerLoading ? (
              <div className="text-center py-10">
                <Loader2 className="h-7 w-7 animate-spin mx-auto text-emerald-600" />
              </div>
            ) : pickerMessages.length === 0 ? (
              <p className="text-center text-sm text-muted-foreground py-10">
                لا توجد رسائل واردة من العميل
              </p>
            ) : (
              pickerMessages.map((m) => {
                const alreadyImported = importedMessageIds.has(m.id);
                return (
                  <div
                    key={m.id}
                    className={cn(
                      'rounded-lg border p-3 flex items-start justify-between gap-3',
                      alreadyImported
                        ? 'border-emerald-200 dark:border-emerald-900 bg-emerald-50/50 dark:bg-emerald-950/10 opacity-70'
                        : 'border-border bg-muted/40'
                    )}
                  >
                    <div className="min-w-0 flex-1">
                      <p className="text-sm whitespace-pre-wrap break-words">
                        {m.text || <span className="italic opacity-70">[{m.type}]</span>}
                      </p>
                      {m.mediaUrl && (
                        <span className="inline-flex items-center gap-1 text-[11px] text-blue-600 mt-1">
                          <Paperclip className="h-3 w-3" /> يحتوي مرفق
                        </span>
                      )}
                      <p className="text-[10px] text-muted-foreground mt-1">{fmtMsgTime(m.timestamp)}</p>
                    </div>
                    {alreadyImported ? (
                      <span className="shrink-0 inline-flex items-center gap-1 text-xs text-emerald-600 font-medium pt-1">
                        <Check className="h-3.5 w-3.5" />
                        تمت إضافتها
                      </span>
                    ) : (
                      <Button
                        size="sm"
                        variant="outline"
                        disabled={importingId === m.id}
                        onClick={() => handleImportMessage(m)}
                        className="shrink-0"
                      >
                        {importingId === m.id ? (
                          <Loader2 className="h-4 w-4 animate-spin" />
                        ) : (
                          'اعتمد كتعليق'
                        )}
                      </Button>
                    )}
                  </div>
                );
              })
            )}
          </div>
        </DialogContent>
      </Dialog>
    </Card>
  );
}
