/** «المسؤول دلوقتي»: while Sanad handles a gateway conversation it is Sanad, not the staff member
 * a Sanad activation's sale lock assigned it to. The sale and its lock stay as they are (owner 2-أ, Dec 14 2026). */
export function currentOwnerLabel(conversation: { assignedModeratorName?: string | null; sanad?: unknown } | null | undefined): string {
  const sanad = conversation?.sanad as { owner?: string } | null | undefined;
  if (sanad?.owner === 'sanad') return 'سند';
  return conversation?.assignedModeratorName || 'غير معين';
}
