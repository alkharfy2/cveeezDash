'use client';
// Presentational message renderers extracted verbatim from chat-panel.tsx
// (Phase 2 decomposition) — no behavior change.
import { useState, useEffect } from 'react';
import {
  Check,
  CheckCheck,
  AlertCircle,
  Clock,
  Download,
  X,
  Image as ImageIcon,
  Video,
  Mic,
  FileText,
  MapPin,
  Loader2,
  FileAudio,
} from 'lucide-react';
import { Badge } from '@/components/ui/badge';
import { apiFetch } from '@/lib/api-client';
import type { WhatsAppChannel } from '@/lib/channel-config';
import type { MessageItem } from './types';

// Shared, readability-tuned styling for message *body* text (captions, template,
// interactive, plain text) — NOT metadata/badges/timestamps. The old `text-sm`
// (14px, tight leading) was hard to read, especially Arabic on dark bubbles:
// Inter ships only the `latin` subset, so Arabic falls back to thin Arial.
// 16px (17px ≥md), relaxed line-height, medium weight = comfortable to read.
const MSG_TEXT = 'text-base md:text-[17px] leading-relaxed font-medium';

// The transcription route also answers the shared auth guard's machine-readable codes; show a
// moderator Arabic, never a raw token. Anything already Arabic is passed through as-is.
const ARABIC_ERRORS: Record<string, string> = {
  forbidden: 'مالكش صلاحية على المحادثة دي',
  forbidden_brand: 'الرسالة دي تبع براند مش مسموح لك بيه',
  unauthorized: 'الجلسة انتهت — اعمل تسجيل دخول تاني',
  invalid_token: 'الجلسة انتهت — اعمل تسجيل دخول تاني',
  account_disabled: 'الحساب معطّل',
  'bad json': 'طلب غير صالح',
  'Too many requests. Please try again later.': 'محاولات كتير — استنى دقيقة وجرّب تاني',
};
const isArabic = (s?: string) => !!s && /[؀-ۿ]/.test(s);

export function StatusIcon({ status }: { status: string }) {
  switch (status) {
    case 'sent':
      return <Check className="h-3 w-3 text-slate-400" />;
    case 'delivered':
      return <CheckCheck className="h-3 w-3 text-slate-400" />;
    case 'read':
      return <CheckCheck className="h-3 w-3 text-blue-500" />;
    case 'failed':
      return <AlertCircle className="h-3 w-3 text-red-500" />;
    default:
      return <Clock className="h-3 w-3 text-slate-400" />;
  }
}

// In-flight + finished manual transcriptions, keyed by message id and held OUTSIDE React.
// The message list is torn down and rebuilt whenever the loaded window grows (or the moderator
// switches threads), which would otherwise drop the spinner and the disabled state of a request
// that is still running — and let a second click bill a second speech-to-text inference for the
// same voice note. Module scope survives those remounts; the page reload that clears it is also
// the point at which no request can still be in flight.
const inFlightTranscriptions = new Set<string>();
const transcriptionResults = new Map<string, string>();

export function MessageContent({ msg, channel = 'cveeez' }: { msg: MessageItem; channel?: WhatsAppChannel }) {
  const [lightboxOpen, setLightboxOpen] = useState(false);
  // Manual voice-note transcription (the 📝 line is written server-side on arrival, but that can
  // fail — no speech-to-text key, a quota outage, or the serverless instance reclaimed before the
  // post-response work ran — and older gateway/Messenger voice notes predate auto-transcription).
  const [transcribing, setTranscribing] = useState(() => inFlightTranscriptions.has(msg.id));
  const [transcribeError, setTranscribeError] = useState<string | null>(null);
  const [localTranscript, setLocalTranscript] = useState<string | null>(
    () => transcriptionResults.get(msg.id) ?? null,
  );

  const handleTranscribe = async () => {
    if (inFlightTranscriptions.has(msg.id)) return; // already running (possibly from a previous mount)
    inFlightTranscriptions.add(msg.id);
    setTranscribing(true);
    setTranscribeError(null);
    try {
      const res = await apiFetch('/api/whatsapp/transcribe-message', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ channel, messageId: msg.id }),
      });
      const data = (await res.json().catch(() => ({}))) as { transcription?: string; error?: string };
      if (!res.ok || !data.transcription) {
        setTranscribeError(ARABIC_ERRORS[data.error || ''] || (isArabic(data.error) ? data.error! : 'تعذّر التفريغ — جرّب تاني'));
        return;
      }
      // Optimistic: the Firestore listener will deliver the same text a moment later.
      transcriptionResults.set(msg.id, data.transcription);
      setLocalTranscript(data.transcription);
    } catch {
      setTranscribeError('تعذّر الاتصال بالخادم');
    } finally {
      inFlightTranscriptions.delete(msg.id);
      setTranscribing(false);
    }
  };

  // Close the image lightbox on Escape (it's a bespoke overlay, not a Radix
  // Dialog, so it had no keyboard close).
  useEffect(() => {
    if (!lightboxOpen) return;
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') setLightboxOpen(false); };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [lightboxOpen]);

  switch (msg.type) {
    case 'image':
      return (
        <div>
          {msg.content.mediaUrl ? (
            <>
              <img
                src={msg.content.mediaUrl}
                alt=""
                className="rounded-md max-w-[240px] max-h-[280px] object-contain cursor-pointer hover:opacity-90 transition-opacity"
                onClick={() => setLightboxOpen(true)}
              />
              {lightboxOpen && (
                <div
                  role="dialog"
                  aria-modal="true"
                  aria-label="عرض الصورة"
                  className="fixed inset-0 z-[100] bg-black/80 flex items-center justify-center p-4"
                  onClick={() => setLightboxOpen(false)}
                >
                  <div className="absolute top-4 left-4 flex gap-2 z-[101]" dir="ltr">
                    <a
                      href={msg.content.mediaUrl}
                      download
                      target="_blank"
                      rel="noopener noreferrer"
                      className="bg-white/20 hover:bg-white/30 text-white rounded-full p-2 transition-colors"
                      title="تحميل"
                      onClick={(e) => e.stopPropagation()}
                    >
                      <Download className="h-5 w-5" />
                    </a>
                    <button
                      className="bg-white/20 hover:bg-white/30 text-white rounded-full p-2 transition-colors"
                      onClick={() => setLightboxOpen(false)}
                      title="إغلاق"
                    >
                      <X className="h-5 w-5" />
                    </button>
                  </div>
                  <img
                    src={msg.content.mediaUrl}
                    alt=""
                    className="max-w-[90vw] max-h-[90vh] object-contain rounded-lg"
                    onClick={(e) => e.stopPropagation()}
                  />
                </div>
              )}
            </>
          ) : (
            <div className="flex items-center gap-2 text-sm opacity-70">
              <ImageIcon className="h-4 w-4" /> صورة
            </div>
          )}
          {msg.content.caption && (
            <p className={`${MSG_TEXT} msg-bidi mt-1`}>{msg.content.caption}</p>
          )}
        </div>
      );
    case 'video':
      return (
        <div>
          {msg.content.mediaUrl ? (
            <div className="relative">
              <video
                src={msg.content.mediaUrl}
                controls
                className="rounded-md max-w-[280px] max-h-[280px]"
                preload="metadata"
              />
              <a
                href={msg.content.mediaUrl}
                download
                target="_blank"
                rel="noopener noreferrer"
                className="absolute top-2 left-2 bg-black/50 hover:bg-black/70 text-white rounded-full p-1.5 transition-colors"
                title="تحميل"
              >
                <Download className="h-3.5 w-3.5" />
              </a>
            </div>
          ) : (
            <div className="flex items-center gap-2 text-sm opacity-70">
              <Video className="h-4 w-4" /> فيديو
            </div>
          )}
          {msg.content.caption && (
            <p className={`${MSG_TEXT} msg-bidi mt-1`}>{msg.content.caption}</p>
          )}
        </div>
      );
    case 'audio':
      return (
        <div className="flex flex-col gap-1 min-w-[200px]">
          <div className="flex items-center gap-2">
          {msg.content.mediaUrl ? (
            <div className="flex items-center gap-2 w-full">
              <audio src={msg.content.mediaUrl} controls className="w-full h-8" preload="metadata" />
              <a
                href={msg.content.mediaUrl}
                download
                target="_blank"
                rel="noopener noreferrer"
                className="shrink-0 text-blue-500 hover:text-blue-600"
                title="تحميل"
              >
                <Download className="h-3.5 w-3.5" />
              </a>
            </div>
          ) : (
            <>
              <Mic className="h-4 w-4 shrink-0" />
              <span className="text-sm opacity-70">رسالة صوتية</span>
            </>
          )}
          </div>
          {(msg.content.transcription || localTranscript) ? (
            <p
              role="status"
              className="text-xs text-muted-foreground whitespace-pre-wrap break-words msg-bidi border-t border-border/40 pt-1 mt-0.5"
            >
              📝 {msg.content.transcription || localTranscript}
            </p>
          ) : (
            // Only offer the button where it can actually work: every channel but the gateway needs
            // the audio already re-hosted (no stored url ⇒ a guaranteed 422), while a gateway
            // message can still have its bytes pulled from WAHA on demand. This also keeps the
            // button off outbound AI voice replies, which are audio-typed but carry no media.
            (msg.content.mediaUrl || channel === 'gateway') && (
              <div className="border-t border-border/40 pt-1 mt-0.5">
                <button
                  type="button"
                  onClick={handleTranscribe}
                  disabled={transcribing}
                  aria-busy={transcribing}
                  title="تحويل الرسالة الصوتية إلى نص"
                  className="inline-flex items-center gap-1 text-[11px] text-blue-500 hover:text-blue-600 disabled:opacity-60 disabled:cursor-wait"
                >
                  {transcribing ? (
                    <>
                      <Loader2 className="h-3 w-3 animate-spin" /> جارٍ التفريغ…
                    </>
                  ) : (
                    <>
                      <FileAudio className="h-3 w-3" />
                      {transcribeError || msg.transcriptionStatus === 'failed' ? 'أعد محاولة التفريغ' : 'فرّغ الصوت'}
                    </>
                  )}
                </button>
                {transcribeError && (
                  <p role="alert" className="text-[10px] text-red-500 msg-bidi mt-0.5">{transcribeError}</p>
                )}
              </div>
            )
          )}
        </div>
      );
    case 'document':
      return (
        <div className="flex items-center gap-2 text-sm">
          <FileText className="h-4 w-4 shrink-0" />
          <span className="truncate">{msg.content.fileName || 'مستند'}</span>
          {msg.content.mediaUrl && (
            <a
              href={msg.content.mediaUrl}
              target="_blank"
              rel="noopener noreferrer"
              className="shrink-0 text-blue-500 hover:text-blue-600"
              title="تحميل"
            >
              <Download className="h-3.5 w-3.5" />
            </a>
          )}
        </div>
      );
    case 'location':
      return (
        <div>
          <a
            href={`https://www.google.com/maps?q=${msg.content.latitude},${msg.content.longitude}`}
            target="_blank"
            rel="noopener noreferrer"
            className="flex items-center gap-2 text-sm text-blue-600 dark:text-blue-400 hover:underline"
          >
            <MapPin className="h-4 w-4 shrink-0" />
            <span>{msg.content.locationName || msg.content.address || 'موقع'}</span>
          </a>
        </div>
      );
    case 'sticker':
      return (
        <div>
          {msg.content.mediaUrl ? (
            <img src={msg.content.mediaUrl} alt="ملصق" className="max-w-[120px]" />
          ) : (
            <span className="text-sm opacity-70">ملصق</span>
          )}
        </div>
      );
    case 'template':
      return (
        <div className="text-sm">
          <Badge variant="outline" className="text-[10px] mb-1">قالب</Badge>
          <p className="font-medium text-xs opacity-70 mb-1">{msg.content.templateName}</p>
          {msg.content.mediaUrl && (
            <img src={msg.content.mediaUrl} alt="" className="max-w-[200px] max-h-[220px] object-contain rounded-lg mb-1" />
          )}
          {msg.content.text && (
            <p className={`${MSG_TEXT} msg-bidi whitespace-pre-wrap break-words`}>{msg.content.text}</p>
          )}
          {!msg.content.text && !msg.content.mediaUrl && (
            <p>{msg.content.templateName || 'رسالة قالب'}</p>
          )}
          {msg.content.buttons && msg.content.buttons.length > 0 && (
            <div className="flex flex-wrap gap-1.5 mt-2 pt-2 border-t border-white/10">
              {msg.content.buttons.map((btn: string, i: number) => (
                <span key={i} className="px-3 py-1 rounded-full text-xs bg-white/10 border border-white/20">
                  {btn}
                </span>
              ))}
            </div>
          )}
        </div>
      );
    case 'reaction':
      return <p className="text-2xl">{msg.content.reactionEmoji || msg.content.text || '👍'}</p>;
    case 'interactive': {
      // Outbound interactive list (sent by AI/moderator) — render preview
      if (msg.direction === 'outbound' && msg.content.sections && msg.content.sections.length > 0) {
        return (
          <div className="text-sm space-y-1.5 max-w-xs">
            {msg.content.text && (
              <p className={`${MSG_TEXT} msg-bidi whitespace-pre-wrap break-words`}>{msg.content.text}</p>
            )}
            <div className="rounded-md border border-emerald-300/40 dark:border-emerald-700/40 bg-emerald-50/50 dark:bg-emerald-900/20 p-2 space-y-1">
              <p className="text-[10px] uppercase tracking-wide text-emerald-700 dark:text-emerald-400 font-medium">📋 قائمة تفاعلية</p>
              {msg.content.sections.map((sec, si) => (
                <div key={si}>
                  {sec.title && <p className="text-[10px] text-muted-foreground font-medium mt-1">{sec.title}</p>}
                  {sec.rows.map((row) => (
                    <div key={row.id} className="text-[11px] py-0.5 border-r-2 border-emerald-400 pr-1.5">
                      <span className="font-medium">{row.title}</span>
                      {row.description && <span className="text-muted-foreground"> — {row.description}</span>}
                    </div>
                  ))}
                </div>
              ))}
            </div>
          </div>
        );
      }
      // Inbound interactive (client tapped a button/list row) — show the chosen option (+ description)
      return (
        <p className={`${MSG_TEXT} msg-bidi`}>
          🔘 <span className="font-semibold">{msg.content.buttonReplyTitle || msg.content.text || 'رد تفاعلي'}</span>
          {msg.content.buttonReplyDescription && <span className="text-muted-foreground"> — {msg.content.buttonReplyDescription}</span>}
        </p>
      );
    }
    case 'button':
      return (
        <div className="text-sm">
          <span className="inline-flex items-center gap-1 px-2.5 py-1 rounded-full bg-blue-500/20 border border-blue-400/30 text-blue-300 msg-bidi">
            🔘 {msg.content.buttonReplyTitle || msg.content.text || 'رد سريع'}
          </span>
        </div>
      );
    case 'contacts':
      return <p className="text-sm opacity-70">📇 جهة اتصال</p>;
    case 'unsupported':
      return (
        <div className="text-sm flex items-start gap-2 px-2 py-1.5 rounded-md bg-amber-500/10 border border-amber-500/30 text-amber-200">
          <span>⚠️</span>
          <span className="whitespace-pre-wrap break-words">
            رسالة من نوع غير مدعوم — قد تكون View Once أو استطلاع رأي. اطلب من العميل إعادة إرسالها كنص أو صورة عادية.
          </span>
        </div>
      );
    default: {
      // Safety net for legacy rows that stored raw JSON in content.text
      const raw = msg.content.text || '';
      const looksLikeJson = raw.trim().startsWith('{') && raw.length > 80;
      if (looksLikeJson) {
        return (
          <div className="text-sm flex items-start gap-2 px-2 py-1.5 rounded-md bg-amber-500/10 border border-amber-500/30 text-amber-200">
            <span>⚠️</span>
            <span>رسالة من نوع غير مدعوم</span>
          </div>
        );
      }
      return <p className={`${MSG_TEXT} msg-bidi whitespace-pre-wrap break-words`}>{raw || '...'}</p>;
    }
  }
}
