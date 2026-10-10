import assert from 'node:assert/strict';
import { getBubbleClasses, type BubbleToneInput } from '../inbox/bubble-styles';

const surface = 'bg-surface text-text border border-border rounded-2xl';
const staff = 'bg-primary text-primary-foreground rounded-2xl rounded-se-sm shadow-sm [&_a]:text-primary-foreground [&_a]:underline';
const escalation = 'bg-warning/10 text-text border border-warning/30 rounded-2xl shadow-sm';
const cases: Array<{ input: BubbleToneInput; bubbleClass: string; metaClass: string; onPrimary: boolean }> = [
  { input: { direction: 'inbound' }, bubbleClass: surface + ' rounded-ss-sm shadow-sm', metaClass: 'text-text-muted', onPrimary: false },
  // Inbound is always the customer: AI/escalation markers never change it.
  { input: { direction: 'inbound', sentBy: 'escalation-system', isAi: true }, bubbleClass: surface + ' rounded-ss-sm shadow-sm', metaClass: 'text-text-muted', onPrimary: false },
  { input: { direction: 'outbound' }, bubbleClass: staff, metaClass: 'text-primary-foreground/75', onPrimary: true },
  { input: { direction: 'outbound', sentBy: 'moderator' }, bubbleClass: staff, metaClass: 'text-primary-foreground/75', onPrimary: true },
  { input: { direction: 'outbound', isAi: true }, bubbleClass: surface + ' rounded-se-sm shadow-sm', metaClass: 'text-text-muted', onPrimary: false },
  { input: { direction: 'outbound', sentBy: 'ai-auto-reply' }, bubbleClass: surface + ' rounded-se-sm shadow-sm', metaClass: 'text-text-muted', onPrimary: false },
  { input: { direction: 'outbound', sentBy: 'ai-hybrid-reply' }, bubbleClass: surface + ' rounded-se-sm shadow-sm', metaClass: 'text-text-muted', onPrimary: false },
  // Escalation notices win over the AI flag; multi-line text needs a card radius, not a pill.
  { input: { direction: 'outbound', sentBy: 'escalation-system' }, bubbleClass: escalation, metaClass: 'text-text-muted', onPrimary: false },
  { input: { direction: 'outbound', sentBy: 'escalation-system', isAi: true }, bubbleClass: escalation, metaClass: 'text-text-muted', onPrimary: false },
];
const allowed = new Set([
  'bg-surface', 'text-text', 'border', 'border-border', 'rounded-2xl',
  'rounded-ss-sm', 'rounded-se-sm', 'shadow-sm', 'text-text-muted',
  'bg-primary', 'text-primary-foreground', 'text-primary-foreground/75',
  '[&_a]:text-primary-foreground', '[&_a]:underline',
  'bg-warning/10', 'border-warning/30',
]);
for (const { input, bubbleClass, metaClass, onPrimary } of cases) {
  const result = getBubbleClasses(input);
  assert.deepEqual(result, { bubbleClass, metaClass, onPrimary });
  const classes = result.bubbleClass + ' ' + result.metaClass;
  assert.doesNotMatch(classes, /bg-white|bg-emerald|bg-slate|text-slate|rounded-full/);
  for (const token of classes.split(' ')) assert.ok(allowed.has(token), token);
}
console.log('✓ Bubble tones: directions, staff/AI/escalation, onPrimary flag, readable links and valid tokens');
