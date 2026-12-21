'use client';
// Presentational message renderers extracted verbatim from chat-panel.tsx
// (Phase 2 decomposition) — no behavior change.
import { useState, useEffect, useRef } from 'react';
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
  Play,
  Pause,
  Copy,
  Lock,
} from 'lucide-react';
import { useLanguage } from '@/contexts/LanguageContext';
import { Badge } from '@/components/ui/badge';
import { apiFetch } from '@/lib/api-client';
import { cn } from '@/lib/utils';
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

// `onPrimary`: the staff bubble is the solid primary fill, so grey ticks would vanish — light ticks there,
// read stays blue and failed stays red (on a white disc so it reads on any bubble).
export function StatusIcon({ status, onPrimary = false }: { status: string; onPrimary?: boolean }) {
  const muted = onPrimary ? 'text-primary-foreground/70' : 'text-slate-400';
  switch (status) {
    case 'sent':
      return <Check className={`h-3 w-3 ${muted}`} />;
    case 'delivered':
      return <CheckCheck className={`h-3 w-3 ${muted}`} />;
    case 'read':
      return <CheckCheck className={`h-3 w-3 ${onPrimary ? 'text-sky-300' : 'text-[#53bdeb]'}`} />;
    case 'failed':
      return <AlertCircle className={`h-3 w-3 text-red-500${onPrimary ? ' bg-white rounded-full' : ''}`} />;
    default:
      return <Clock className={`h-3 w-3 ${muted}`} />;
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

function VoiceMessagePlayer({ src }: { src: string }) {
  const audioRef = useRef<HTMLAudioElement | null>(null);
  const [isPlaying, setIsPlaying] = useState(false);
  const [currentTime, setCurrentTime] = useState(0);
  const [duration, setDuration] = useState(0);
  const [playbackRate, setPlaybackRate] = useState<number>(1);

  // Safety cleanup: pause audio if component unmounts while playing
  useEffect(() => {
    return () => {
      if (audioRef.current) {
        audioRef.current.pause();
      }
    };
  }, []);

  const togglePlay = () => {
    if (!audioRef.current) return;
    if (isPlaying) {
      audioRef.current.pause();
    } else {
      audioRef.current.play().catch(() => {});
    }
  };

  const handleTimeUpdate = () => {
    if (audioRef.current) {
      setCurrentTime(audioRef.current.currentTime);
      // Chromium bug: audio duration on streaming ogg/opus is sometimes Infinity initially
      if ((!duration || !isFinite(duration)) && isFinite(audioRef.current.duration) && audioRef.current.duration > 0) {
        setDuration(audioRef.current.duration);
      }
    }
  };

  const handleLoadedMetadata = () => {
    if (audioRef.current) {
      setDuration(audioRef.current.duration || 0);
      const d = audioRef.current.duration;
      if (isFinite(d) && !isNaN(d) && d > 0) {
        setDuration(d);
      }
    }
  };

  const handleEnded = () => {
    setIsPlaying(false);
    setCurrentTime(0);
  };

  const handleSeek = (e: React.ChangeEvent<HTMLInputElement>) => {
    const time = Number(e.target.value);
    if (isNaN(time) || !isFinite(time)) return;
    setCurrentTime(time);
    if (audioRef.current) {
      audioRef.current.currentTime = time;
    }
  };

  const toggleSpeed = () => {
    const nextRate = playbackRate === 1 ? 1.5 : playbackRate === 1.5 ? 2 : 1;
    setPlaybackRate(nextRate);
    if (audioRef.current) {
      audioRef.current.playbackRate = nextRate;
    }
  };

  const formatTime = (secs: number) => {
    if (isNaN(secs) || !isFinite(secs) || secs < 0) return '0:00';
    const m = Math.floor(secs / 60);
    const s = Math.floor(secs % 60);
    return `${m}:${s < 10 ? '0' : ''}${s}`;
  };

  const hasValidDuration = duration > 0 && isFinite(duration);
  const progressPercent = hasValidDuration ? Math.min(100, Math.max(0, (currentTime / duration) * 100)) : 0;

  return (
    <div className="flex items-center gap-2.5 w-full min-w-[220px] max-w-sm py-1 select-none" dir="ltr">
      <audio
        ref={audioRef}
        src={src}
        preload="metadata"
        onPlay={() => setIsPlaying(true)}
        onPause={() => setIsPlaying(false)}
        onTimeUpdate={handleTimeUpdate}
        onLoadedMetadata={handleLoadedMetadata}
        onEnded={handleEnded}
      />
      <button
        type="button"
        onClick={togglePlay}
        className="w-9 h-9 shrink-0 rounded-full bg-emerald-600 hover:bg-emerald-500 text-white flex items-center justify-center shadow-sm transition-all active:scale-95"
        title={isPlaying ? 'إيقاف مؤقت' : 'تشغيل'}
      >
        {isPlaying ? <Pause className="w-4 h-4 fill-white" /> : <Play className="w-4 h-4 fill-white translate-x-0.5" />}
      </button>

      <div className="flex-1 flex flex-col justify-center gap-1 min-w-0">
        <div className="relative w-full h-2 flex items-center">
          <input
            type="range"
            min={0}
            max={duration || 100}
            step="0.1"
            value={currentTime}
            onChange={handleSeek}
            className="absolute inset-0 w-full h-full opacity-0 cursor-pointer z-10"
          />
          <div className="w-full h-1.5 bg-muted/60 dark:bg-muted/40 rounded-full overflow-hidden">
            <div
              className="h-full bg-emerald-500 rounded-full transition-all"
              style={{ width: `${progressPercent}%` }}
            />
          </div>
        </div>

        <div className="flex items-center justify-between text-[11px] text-muted-foreground font-mono font-medium px-0.5">
          <span>{formatTime(currentTime)}</span>
          <span>{duration > 0 ? formatTime(duration) : '--:--'}</span>
        </div>
      </div>

      <button
        type="button"
        onClick={toggleSpeed}
        className="px-1.5 py-0.5 rounded text-[11px] font-mono font-bold bg-muted/60 hover:bg-muted text-foreground/80 transition-colors shrink-0"
        title="تغيير سرعة التشغيل"
      >
        {playbackRate}x
      </button>

      <a
        href={src}
        download
        target="_blank"
        rel="noopener noreferrer"
        className="p-1 rounded text-muted-foreground hover:text-foreground transition-colors shrink-0"
        title="تحميل المقطع الصوتي"
      >
        <Download className="w-3.5 h-3.5" />
      </a>
    </div>
  );
}

// Types a blob: URL on our origin may render inline; anything else (html, svg, …) is only downloaded.
const INLINE_SAFE = /^(image\/(jpeg|png|webp|gif)|audio\/[a-z0-9.+-]+|video\/(mp4|3gpp|webm)|application\/pdf)$/;

// Loaded private files per message, so a re-render/remount of the thread never re-downloads them.
// Bounded: the oldest blob URL is released once more than 40 files were opened in this tab.
const privateFileCache = new Map<string, { url: string; type: string }>();
function cachePrivateFile(id: string, value: { url: string; type: string }) {
  privateFileCache.set(id, value);
  if (privateFileCache.size > 40) {
    const [oldest] = privateFileCache.keys();
    URL.revokeObjectURL(privateFileCache.get(oldest)!.url);
    privateFileCache.delete(oldest);
  }
}

/**
 * Admin-only: a Sanad-private customer file rendered like any other file (owner, Dec 21 — no lock
 * for the admin). Images and voice notes load on their own; documents and videos load on click.
 * Moderators never mount this; they keep the lock line.
 */
function SanadPrivateFile({ msg }: { msg: MessageItem }) {
  const [file, setFile] = useState(() => privateFileCache.get(msg.id) ?? null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const name = msg.content.fileName || (msg.type === 'image' || msg.type === 'sticker' ? 'image' : 'file');
  const auto = ['image', 'sticker', 'audio', 'voice'].includes(msg.type);

  const load = async (target?: Window | null) => {
    setLoading(true);
    setError(null);
    try {
      const res = await apiFetch(`/api/sanad/gateway/private-file?messageId=${encodeURIComponent(msg.id)}`);
      if (!res.ok) {
        const body = await res.json().catch(() => ({}));
        const raw = typeof body?.error === 'string' ? body.error : '';
        target?.close();
        setError(isArabic(raw) ? raw : ARABIC_ERRORS[raw] ?? 'تعذّر فتح الملف');
        return;
      }
      const type = (res.headers.get('content-type') || '').split(';', 1)[0].trim().toLowerCase();
      const safe = INLINE_SAFE.test(type) ? type : 'application/octet-stream';
      const loaded = { url: URL.createObjectURL(new Blob([await res.arrayBuffer()], { type: safe })), type: safe };
      cachePrivateFile(msg.id, loaded);
      setFile(loaded);
      if (target) target.location.href = loaded.url; // PDF: the tab opened on click shows it
      else if (!auto && safe !== 'application/pdf') {
        const a = document.createElement('a'); a.href = loaded.url; a.download = name; a.click();
      }
    } catch {
      target?.close();
      setError('تعذّر فتح الملف');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    if (auto && !privateFileCache.has(msg.id)) void load();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [msg.id]);

  if (file?.type.startsWith('image/')) {
    return <a href={file.url} target="_blank" rel="noopener noreferrer">
      <img src={file.url} alt={name} className="max-h-72 max-w-full rounded-md object-contain" />
    </a>;
  }
  if (file?.type.startsWith('audio/')) return <audio controls src={file.url} className="max-w-full" />;
  if (file?.type.startsWith('video/')) return <video controls src={file.url} className="max-h-72 max-w-full rounded-md" />;

  const pdf = msg.type === 'pdf' || msg.content.mimeType === 'application/pdf' || /\.pdf$/i.test(name);
  const onClick = () => {
    if (file) {
      if (file.type === 'application/pdf') window.open(file.url, '_blank', 'noopener');
      else { const a = document.createElement('a'); a.href = file.url; a.download = name; a.click(); }
      return;
    }
    // Open the tab inside the click (popup blockers), then point it at the file once it arrives.
    void load(pdf ? window.open('', '_blank') : null);
  };
  return <div className="space-y-1">
    {auto && !error
      ? <p className="flex items-center gap-2 text-sm text-muted-foreground"><Loader2 className="h-4 w-4 animate-spin" />{name}</p>
      : <button type="button" onClick={onClick} disabled={loading}
          className="flex max-w-full items-center gap-2 text-sm underline underline-offset-2 disabled:opacity-60">
          {loading ? <Loader2 className="h-4 w-4 shrink-0 animate-spin" /> : <FileText className="h-4 w-4 shrink-0" />}
          <span className="truncate">{name}</span><Download className="h-3.5 w-3.5 shrink-0" />
        </button>}
    {error && <p className="text-xs text-destructive">{error}</p>}
  </div>;
}

export function MessageContent({ msg, channel = 'cveeez', canViewPrivate = false }: {
  msg: MessageItem; channel?: WhatsAppChannel; canViewPrivate?: boolean;
}) {
  const { t } = useLanguage();
  const [privateError, setPrivateError] = useState<string | null>(null);
  const [openingPrivate, setOpeningPrivate] = useState(false);
  const openPrivate = async () => {
    setOpeningPrivate(true); setPrivateError(null);
    try {
      const link = await apiFetch('/api/sanad/files/handoff', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ messageId: msg.id }) });
      if (!link.ok) throw new Error();
      const { url } = await link.json();
      const file = await apiFetch(url);
      if (!file.ok) throw new Error();
      const objectUrl = URL.createObjectURL(await file.blob());
      const a = document.createElement('a'); a.href = objectUrl; a.download = msg.content.fileName || 'file'; a.click();
      setTimeout(() => URL.revokeObjectURL(objectUrl), 60_000);
    } catch { setPrivateError(t('inbox.sanad.file_unavailable')); }
    finally { setOpeningPrivate(false); }
  };
  const purged = msg.content.purged === true;
  const privateFile = msg.privacy === 'sanad' && !msg.content.mediaUrl
    && ['image', 'video', 'audio', 'document', 'sticker', 'file', 'voice', 'pdf'].includes(msg.type);
  // Every other message (all channels) renders exactly as before, with no extra wrapper.
  if (!purged && !privateFile && msg.sentBy !== 'sanad-system' && msg.sanadDryRun !== true) {
    return <MessageBody msg={msg} channel={channel} />;
  }
  return <div className="min-w-0 space-y-1">
    {(msg.direction === 'outbound' && msg.sentBy === 'sanad-system' || msg.sanadDryRun === true) &&
      <div className="flex flex-wrap items-center gap-1 text-[10px]">
        {msg.direction === 'outbound' && msg.sentBy === 'sanad-system' && <span>{t('inbox.sanad.name')}</span>}
        {msg.sanadDryRun === true && <Badge variant="outline" className="text-[10px]">{t('inbox.sanad.dry_run')}</Badge>}
      </div>}
    {purged ? <p className="text-sm text-muted-foreground">{t('inbox.sanad.purged')}</p>
      : privateFile ? (canViewPrivate ? <SanadPrivateFile msg={msg} />
        : <p className="flex items-center gap-2 text-sm"><Lock className="h-4 w-4 shrink-0" />{t('inbox.sanad.private_file')}
          {msg.sanadHandoffMedia && <button type="button" className="underline" disabled={openingPrivate} onClick={openPrivate}>{t('inbox.sanad.open_file')}</button>}
          {privateError && <span role="alert">{privateError}</span>}</p>)
        : <MessageBody msg={msg} channel={channel} />}
  </div>;
}

function MessageBody({ msg, channel = 'cveeez' }: { msg: MessageItem; channel?: WhatsAppChannel }) {
  const [lightboxOpen, setLightboxOpen] = useState(false);
  const [copiedTranscript, setCopiedTranscript] = useState(false);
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
        <div className="flex flex-col gap-1 min-w-[240px]">
          {msg.content.mediaUrl ? (
            <VoiceMessagePlayer src={msg.content.mediaUrl} />
          ) : (
            <div className="flex items-center gap-2 py-1 text-sm opacity-80">
              <Mic className="h-4 w-4 shrink-0 text-emerald-500" />
              <span>رسالة صوتية</span>
            </div>
          )}
          {(msg.content.transcription || localTranscript) ? (
            <div
              role="status"
              className="text-xs text-muted-foreground whitespace-pre-wrap break-words msg-bidi border-t border-border/30 pt-1.5 mt-1 bg-black/5 dark:bg-white/5 rounded-md p-2"
            >
              <div className="flex items-center justify-between gap-2 mb-1">
                <span className="font-semibold text-[11px] text-foreground/80 flex items-center gap-1">
                  📝 تفريغ نصي
                </span>
                <button
                  type="button"
                  onClick={() => {
                    const textToCopy = msg.content.transcription || localTranscript || '';
                    if (textToCopy && typeof navigator !== 'undefined' && navigator.clipboard?.writeText) {
                      navigator.clipboard.writeText(textToCopy).catch(() => {});
                      setCopiedTranscript(true);
                      setTimeout(() => setCopiedTranscript(false), 2000);
                    }
                  }}
                  className={cn(
                    'text-[10px] inline-flex items-center gap-1 px-1.5 py-0.5 rounded transition-colors',
                    copiedTranscript
                      ? 'text-emerald-600 dark:text-emerald-400 bg-emerald-50 dark:bg-emerald-950/50 font-medium'
                      : 'text-muted-foreground hover:text-foreground hover:bg-black/5 dark:hover:bg-white/10'
                  )}
                  title="نسخ النص"
                >
                  {copiedTranscript ? (
                    <>
                      <Check className="h-3 w-3 text-emerald-500" /> تم النسخ
                    </>
                  ) : (
                    <>
                      <Copy className="h-3 w-3" /> نسخ
                    </>
                  )}
                </button>
              </div>
              <p className="leading-relaxed">{msg.content.transcription || localTranscript}</p>
            </div>
          ) : (
            // Only offer the button where it can actually work: every channel but the gateway needs
            // the audio already re-hosted (no stored url ⇒ a guaranteed 422), while a gateway
            // message can still have its bytes pulled from WAHA on demand. This also keeps the
            // button off outbound AI voice replies, which are audio-typed but carry no media.
            (msg.content.mediaUrl || channel === 'gateway') && (
              <div className="border-t border-border/30 pt-1.5 mt-1">
                <button
                  type="button"
                  onClick={handleTranscribe}
                  disabled={transcribing}
                  aria-busy={transcribing}
                  title="تحويل الرسالة الصوتية إلى نص"
                  className="inline-flex items-center gap-1.5 text-xs font-medium text-emerald-600 dark:text-emerald-400 hover:text-emerald-700 dark:hover:text-emerald-300 disabled:opacity-60 disabled:cursor-wait px-2 py-1 rounded hover:bg-emerald-500/10 transition-colors"
                >
                  {transcribing ? (
                    <>
                      <Loader2 className="h-3.5 w-3.5 animate-spin" /> جارٍ التفريغ…
                    </>
                  ) : (
                    <>
                      <FileAudio className="h-3.5 w-3.5" />
                      {transcribeError || msg.transcriptionStatus === 'failed' ? 'أعد محاولة التفريغ' : 'تفريغ النص بالذكاء الاصطناعي'}
                    </>
                  )}
                </button>
                {transcribeError && (
                  <p role="alert" className="text-[11px] text-red-500 msg-bidi mt-1">{transcribeError}</p>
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
