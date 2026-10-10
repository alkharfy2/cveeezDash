export type MessageDirection = 'inbound' | 'outbound';

export interface BubbleToneInput {
  direction: MessageDirection;
  sentBy?: string;
  isAi?: boolean;
}

export interface BubbleTone {
  bubbleClass: string;
  metaClass: string;
  /** True when the bubble is the solid primary fill — inner icons/links must use light-on-primary colours. */
  onPrimary: boolean;
}

export function getBubbleClasses({ direction, sentBy, isAi }: BubbleToneInput): BubbleTone {
  if (direction === 'outbound') {
    if (sentBy === 'escalation-system') {
      return {
        bubbleClass: 'bg-warning/10 text-text border border-warning/30 rounded-2xl shadow-sm',
        metaClass: 'text-text-muted',
        onPrimary: false,
      };
    }
    if (isAi || sentBy === 'ai-auto-reply' || sentBy === 'ai-hybrid-reply') {
      return {
        bubbleClass: 'bg-surface text-text border border-border rounded-2xl rounded-se-sm shadow-sm',
        metaClass: 'text-text-muted',
        onPrimary: false,
      };
    }
    return {
      // Links keep the staff bubble readable (message links are often payment links).
      bubbleClass: 'bg-primary text-primary-foreground rounded-2xl rounded-se-sm shadow-sm [&_a]:text-primary-foreground [&_a]:underline',
      metaClass: 'text-primary-foreground/75',
      onPrimary: true,
    };
  }
  return {
    bubbleClass: 'bg-surface text-text border border-border rounded-2xl rounded-ss-sm shadow-sm',
    metaClass: 'text-text-muted',
    onPrimary: false,
  };
}
