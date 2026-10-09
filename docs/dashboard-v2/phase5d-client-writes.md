# Phase 5d client-write inventory

Scanned all non-API files in src/app, src/components, src/hooks, src/firebase and src/lib for updateDoc, setDoc, addDoc, writeBatch, runTransaction, deleteField, aliases imported from firebase/firestore, and batch mutations. Lines refer to the pre-change source (sale marker: 160). Client SDK writers are listed below; Admin SDK transactions in server-only libraries are excluded. Task ownership/designer fields are other-collection writes, outside inbox attribution. No browser message or inbox ownership-attribution write remains. No client Firestore writer exists in src/firebase. chat-panel.tsx imports read operations only. useBulkOperations has one caller, the tasks page.

| Client file | Original write lines (including batch mutations/sentinels) | Collection / fields | Classification | Result |
| --- | --- | --- | --- | --- |
| `src/app/dashboard/accounting/page.tsx` | 457, 495, 532, 562, 592, 620, 621, 727, 738, 782, 811, 851, 894, 936, 976, 978, 1052 | salaries (+ auditLog), users, payroll_entries | Other collection | Unchanged |
| `src/app/dashboard/create-task/page.tsx` | 640, 724 | tasks | Other collection | Unchanged |
| `src/app/dashboard/notifications/page.tsx` | 126, 157, 160, 205, 208 | notifications | Other collection | Unchanged |
| `src/app/dashboard/profile/page.tsx` | 190, 209, 248 | users | Other collection | Unchanged |
| `src/app/dashboard/settings/notifications/page.tsx` | 146 | users/{uid}/prefs/notifications | Other collection | Unchanged |
| `src/app/dashboard/shifts/page.tsx` | 114, 131 | users, shift_settings/config | Other collection | Unchanged |
| `src/app/dashboard/sms-payments/page.tsx` | 383, 423 | sms_payments | Other collection | Unchanged |
| `src/app/dashboard/tasks/[id]/edit/page.tsx` | 293, 366 | tasks | Other collection | Unchanged |
| `src/app/dashboard/tasks/[id]/page.tsx` | 420, 477, 502, 533, 673, 701, 729, 757, 785, 825, 1416 | tasks | Other collection | Unchanged |
| `src/app/dashboard/unverified-payments/page.tsx` | 246, 274, 313 | tasks | Other collection | Unchanged |
| `src/components/dashboard/notifications-dropdown.tsx` | 89, 105 | notifications | Other collection | Unchanged |
| `src/components/dashboard/time-tracker.tsx` | 143, 157, 183 | timeEntries | Other collection | Unchanged |
| `src/components/qc-checklist/qc-checklist-tab.tsx` | 168, 193 | tasks | Other collection | Unchanged |
| `src/components/tasks/ClientFeedback.tsx` | 59 | tasks | Other collection | Unchanged |
| `src/components/tasks/QuickCreateModal.tsx` | 232 | tasks | Other collection | Unchanged |
| `src/components/tasks/TaskComments.tsx` | 246, 414, 428 | taskComments | Other collection | Unchanged |
| `src/components/tasks/TransferTaskDialog.tsx` | 120 | tasks | Other collection | Unchanged |
| `src/components/whatsapp/register-sale-dialog.tsx` | 160 | whatsapp_conversations.policySentAt | Harmless conversation marker | Moved to authenticated /api/whatsapp/send; server-resolved thread |
| `src/hooks/use-bulk-operations.ts` | 37, 149, 152, 202, 209, 262, 267, 314, 319, 367, 372 | tasks (only caller), activities | Other collection | Unchanged |
| `src/hooks/use-qc-checklist.ts` | 82 | tasks | Other collection | Unchanged |
| `src/lib/activity-logger.ts` | 92 | activities | Other collection | Unchanged |
| `src/lib/clients-service.ts` | 130, 160, 187 | clients | Other collection | Unchanged |
| `src/lib/fcm-service.ts` | 113, 233 | users | Other collection | Unchanged |
| `src/lib/native/push.ts` | 87 | users/{uid}/devices | Other collection | Unchanged |
| `src/lib/notifications.ts` | 57 | notifications | Other collection | Unchanged |
| `src/lib/payment-reminders.ts` | 145 | notifications | Other collection | Unchanged |
| `src/lib/rejection-service.ts` | 47, 53 | rejections, tasks | Other collection | Unchanged |

| Inbox collection | Client update field allow-list | Create / delete |
| --- | --- | --- |
| whatsapp_conversations | [] | Denied |
| whatsapp_messages | [] (all updates denied) | Denied |
| sales_whatsapp_conversations | [] | Denied |
| sales_whatsapp_messages | [] (all updates denied) | Denied |
| gateway_conversations | [] | Denied |
| gateway_messages | [] (all updates denied) | Denied |
| messenger_conversations | [] | Denied |
| messenger_messages | [] (all updates denied) | Denied |

Read predicates are unchanged. No speculative isRead/readAt/pinned exception is granted: read markers and pins already use server APIs. policySentAt is saved only after successful delivery and message persistence, on the resolved official thread. Seller and sender identity continue to come from the verified token.

Validation: TypeScript (npx --no-install tsc --noEmit) passed. npm test (tsx) was attempted, but Windows blocked esbuild subprocess creation with spawn EPERM before assertions. All 71 suites, including the new DI/rules-intent suite, passed using an offline CommonJS require hook with the installed TypeScript compiler, preserving module boundaries and existing mocks. Temporary validation artifacts were removed. No emulator, Firebase command, network, install, commit or push was used.
