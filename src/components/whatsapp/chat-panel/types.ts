// Shared types for the WhatsApp chat panel. Extracted verbatim from
// chat-panel.tsx (Phase 2 decomposition) — no behavior change.
import type { ConversationItem } from '../conversation-list';
import type { WhatsAppChannel } from '@/lib/channel-config';

export interface MessageItem {
  id: string;
  providerMessageId?: string;
  conversationId: string;
  from: string;
  to: string;
  direction: 'inbound' | 'outbound';
  type: string;
  content: {
    purged?: boolean;
    text?: string;
    caption?: string;
    fileName?: string;
    templateName?: string;
    mediaUrl?: string;
    mimeType?: string;
    latitude?: number;
    longitude?: number;
    locationName?: string;
    address?: string;
    duration?: number;
    reactionEmoji?: string;
    reactionMessageId?: string;
    buttonReplyTitle?: string;
    buttonReplyDescription?: string;
    transcription?: string;
    replyToMessageId?: string;
    replyToKey?: string;
    replyToPreview?: string;
    replyToDirection?: string;
    buttons?: string[];
    listTemplate?: string;
    sections?: Array<{ title: string; rows: Array<{ id: string; title: string; description?: string }> }>;
  };
  status: string;
  // Voice-note transcription bookkeeping written by src/lib/transcribe-message.ts — lets the audio
  // bubble tell "never transcribed" apart from "the server tried and failed".
  transcriptionStatus?: 'done' | 'failed';
  transcriptionAttempts?: number;
  sentBy?: string;
  privacy?: 'sanad' | 'sales';
  sanadDryRun?: boolean;
  sanadHandoffMedia?: boolean;
  sanadFileId?: string;
  sentByName?: string;
  aiProvider?: string; // which engine produced an AI reply (gemini / diffgemma-fallback / …) — shown as an internal badge
  timestamp: { seconds: number };
  metadata?: {
    profileName?: string;
    errorCode?: number;
    errorMessage?: string;
  };
}

export interface ChatPanelProps {
  conversation: ConversationItem | null;
  userId: string;
  onBack: () => void;
  showBackButton: boolean;
  channel?: WhatsAppChannel;
}

export interface AiSuggestion {
  reply: string;
  intent: string;
  confidence: number;
  suggestedAction?: string;
}

export interface ExtractedInfo {
  name?: string;
  jobTitle?: string;
  education?: string;
  experience?: string;
  skills?: string;
  country?: string;
  email?: string;
  linkedIn?: string;
  requestedService?: string;
  language?: string;
  urgency?: string;
  summary: string;
}
