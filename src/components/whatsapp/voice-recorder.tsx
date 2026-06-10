'use client';

import { useState, useRef, useCallback } from 'react';
import { Button } from '@/components/ui/button';
import { Mic, Square, Trash2, Send, Loader2 } from 'lucide-react';
import { cn } from '@/lib/utils';

interface VoiceRecorderProps {
  onSend: (audioBlob: Blob) => Promise<void>;
  disabled?: boolean;
}

export function VoiceRecorder({ onSend, disabled }: VoiceRecorderProps) {
  const [recording, setRecording] = useState(false);
  const [duration, setDuration] = useState(0);
  const [sending, setSending] = useState(false);
  const [audioBlob, setAudioBlob] = useState<Blob | null>(null);
  const mediaRecorderRef = useRef<MediaRecorder | null>(null);
  const chunksRef = useRef<Blob[]>([]);
  const timerRef = useRef<ReturnType<typeof setInterval> | null>(null);

  const startRecording = useCallback(async () => {
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      const mimeType = MediaRecorder.isTypeSupported('audio/ogg; codecs=opus')
        ? 'audio/ogg; codecs=opus'
        : MediaRecorder.isTypeSupported('audio/webm; codecs=opus')
        ? 'audio/webm; codecs=opus'
        : 'audio/webm';

      const recorder = new MediaRecorder(stream, { mimeType });
      mediaRecorderRef.current = recorder;
      chunksRef.current = [];

      recorder.ondataavailable = (e) => {
        if (e.data.size > 0) chunksRef.current.push(e.data);
      };

      recorder.onstop = () => {
        const blob = new Blob(chunksRef.current, { type: mimeType });
        setAudioBlob(blob);
        stream.getTracks().forEach(t => t.stop());
        if (timerRef.current) clearInterval(timerRef.current);
      };

      recorder.start();
      setRecording(true);
      setDuration(0);
      setAudioBlob(null);

      timerRef.current = setInterval(() => {
        setDuration(d => d + 1);
      }, 1000);
    } catch (err) {
      console.error('Microphone access denied:', err);
    }
  }, []);

  const stopRecording = useCallback(() => {
    mediaRecorderRef.current?.stop();
    setRecording(false);
  }, []);

  const cancelRecording = useCallback(() => {
    if (mediaRecorderRef.current && mediaRecorderRef.current.state !== 'inactive') {
      mediaRecorderRef.current.stop();
    }
    setRecording(false);
    setAudioBlob(null);
    setDuration(0);
  }, []);

  const handleSend = useCallback(async () => {
    if (!audioBlob) return;
    setSending(true);
    try {
      await onSend(audioBlob);
    } catch {
      // silent
    }
    setSending(false);
    setAudioBlob(null);
    setDuration(0);
  }, [audioBlob, onSend]);

  const formatDuration = (s: number) => `${Math.floor(s / 60)}:${(s % 60).toString().padStart(2, '0')}`;

  if (!recording && !audioBlob) {
    return (
      <Button
        variant="ghost"
        size="icon"
        className="h-10 w-10 rounded-full text-slate-500 hover:text-emerald-600 hover:bg-emerald-50 dark:hover:bg-emerald-900/20"
        onClick={startRecording}
        disabled={disabled}
        title="تسجيل رسالة صوتية"
      >
        <Mic className="h-5 w-5" />
      </Button>
    );
  }

  if (recording) {
    return (
      <div className="flex items-center gap-1 bg-red-50 dark:bg-red-900/20 rounded-full px-2 py-0.5 animate-in fade-in">
        <span className="w-2 h-2 rounded-full bg-red-500 animate-pulse" />
        <span className="text-xs font-mono text-red-600 dark:text-red-400 min-w-[40px]">{formatDuration(duration)}</span>
        <Button variant="ghost" size="icon" className="h-10 w-10 text-red-500" onClick={cancelRecording} title="إلغاء" aria-label="إلغاء التسجيل">
          <Trash2 className="h-4 w-4" />
        </Button>
        <Button variant="ghost" size="icon" className="h-10 w-10 text-red-600" onClick={stopRecording} title="وقف التسجيل" aria-label="وقف التسجيل">
          <Square className="h-4 w-4" />
        </Button>
      </div>
    );
  }

  return (
    <div className={cn("flex items-center gap-1 bg-emerald-50 dark:bg-emerald-900/20 rounded-full px-2 py-0.5 animate-in fade-in")}>
      <span className="text-xs text-emerald-600 dark:text-emerald-400">{formatDuration(duration)}</span>
      <Button variant="ghost" size="icon" className="h-10 w-10 text-red-400" onClick={cancelRecording} title="حذف" aria-label="حذف التسجيل">
        <Trash2 className="h-4 w-4" />
      </Button>
      <Button
        size="icon"
        className="h-10 w-10 rounded-full bg-emerald-600 hover:bg-emerald-700 text-white"
        onClick={handleSend}
        disabled={sending}
        title="إرسال"
        aria-label="إرسال الرسالة الصوتية"
      >
        {sending ? <Loader2 className="h-4 w-4 animate-spin" /> : <Send className="h-4 w-4" />}
      </Button>
    </div>
  );
}
