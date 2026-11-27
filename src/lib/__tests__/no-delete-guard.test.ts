// Guard for the owner's rule (2026-10-08, DASHBOARD_V2_PLAN.md ق31): nothing in the production
// database is ever deleted — records are archived or voided instead. Every remaining delete call
// in src/ is listed below with WHY it is allowed (ephemeral queue/lock/cache data, or a
// "move" that copies the document into an archive in the same batch). A new delete anywhere
// else — or one more in an allowed file — fails this test, so it cannot ship by accident.
import assert from 'node:assert/strict';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative, sep } from 'node:path';

const ALLOWED: Record<string, { max: number; why: string }> = {
  'src/app/api/academy/admin/retake/route.ts': { max: 1, why: 'move: previous attempt copied to academy_attempts_archive in the same batch' },
  'src/app/api/waha/sessions/route.ts': { max: 1, why: 'move: removed number copied to gateway_sessions_archive in the same batch' },
  'src/lib/broadcast-service.ts': { max: 1, why: 'move: opt-out copied to broadcast_optouts_history in the same batch' },
  'src/app/api/cron/conversation-qc/route.ts': { max: 4, why: 'ephemeral: finished/invalid review-queue jobs' },
  'src/app/api/cron/gateway-quarantine/route.ts': { max: 3, why: 'ephemeral: dead-letter entries already threaded or classified as noise' },
  'src/app/api/whatsapp/notify/route.ts': { max: 1, why: 'ephemeral: FCM device tokens Google reports as dead' },
  'src/lib/push-fcm.ts': { max: 1, why: 'ephemeral: FCM device tokens Google reports as dead' },
  'src/lib/bridge/verify.ts': { max: 1, why: 'ephemeral: expired bridge nonces' },
  'src/lib/funnel/runtime.ts': { max: 1, why: 'ephemeral: per-conversation turn lock' },
  'src/lib/gateway/campaign-store.ts': { max: 1, why: 'ephemeral: campaign build scratch rows' },
  'src/lib/mcp/oauth.ts': { max: 3, why: 'ephemeral: one-time OAuth codes / revoked tokens' },
  'src/app/dashboard/notifications/page.tsx': { max: 2, why: "user's own in-app notifications" },
  'src/components/dashboard/notifications-dropdown.tsx': { max: 1, why: "user's own in-app notifications" },
  'src/components/tasks/TaskComments.tsx': { max: 1, why: "author removing their own comment (TODO: soft delete)" },
  'src/app/api/cv/cover-letters/route.ts': { max: 1, why: 'CV-builder customer removing their own cover letter' },
  'src/app/api/cv/versions/route.ts': { max: 2, why: 'CV-builder customer version pruning / own version removal' },
  'src/services/cv-v2-template-meta-server.ts': { max: 2, why: 'CV template meta tooling (not business records)' },
  'src/lib/funnel/store.ts': { max: 1, why: 'funnel flow version pruning (config history) — TODO: keep all versions' },
  'src/lib/list-templates.ts': { max: 1, why: 'interactive list template config' },
  'src/lib/whatsapp/starred-replies.ts': { max: 1, why: 'starred reply config' },
  // Sanad customer data MUST be physically deleted (owner decisions, docs/sanad/DECISIONS.md #20 «امسح بياناتي»
  // within 30 days, #28 non-buyers after 90 days; PLAN F8/K4). Proof survives as hashed ids (consents, events).
  'src/lib/sanad/funnel/purge.ts': { max: 3, why: 'Sanad F8/K4 legal purge of customer data, including master CVs and sanad_tailored applications, Phase E private outbox entries and ack indexes' },
  'src/lib/sanad/funnel/store.ts': { max: 1, why: 'Sanad batched delete helper used by purge and the staff simulator reset' },
  'src/lib/sanad/funnel/runner.ts': { max: 5, why: 'Sanad staff simulator reset (test conversations only, transport sim)' },
  // Sanad Gmail privacy/erasure removes retired grants; expired OAuth links and states are ephemeral.
  'src/lib/sanad/gmail/oauth.ts': { max: 4, why: 'Sanad Phase C retired OAuth grant deletion, K4 erasure, and expired connect link/state cleanup' },
  'src/lib/sanad/daily/digest.ts': { max: 1, why: 'ephemeral: fenced digest preparation lease only; immutable digest records are retained until legal purge' },
  'src/lib/sanad/storage/r2-private.ts': { max: 1, why: 'Sanad private CV/voice blob purge (D1, #20/#28)' },
};

const DELETE_CALL = /\.delete\(\)|\b(tx|transaction|batch|t)\.delete\(|\bdeleteDoc\(|\.deleteUser\(|DeleteObjectCommand\(|DeleteObjectsCommand\(|\.recursiveDelete\(/;

function walk(dir: string, out: string[]): string[] {
  for (const name of readdirSync(dir)) {
    const p = join(dir, name);
    if (statSync(p).isDirectory()) {
      if (name === '__tests__' || name === 'node_modules') continue;
      walk(p, out);
    } else if (/\.(ts|tsx)$/.test(name)) {
      out.push(p);
    }
  }
  return out;
}

const root = process.cwd();
const counts = new Map<string, string[]>();
for (const file of walk(join(root, 'src'), [])) {
  const rel = relative(root, file).split(sep).join('/');
  readFileSync(file, 'utf8').split('\n').forEach((line, i) => {
    const t = line.trimStart();
    if (t.startsWith('//') || t.startsWith('*')) return;
    // FieldValue.delete() removes a FIELD, not a document.
    if (DELETE_CALL.test(line.replace(/FieldValue\.delete\(\)/g, ''))) {
      counts.set(rel, [...(counts.get(rel) ?? []), `${rel}:${i + 1}: ${line.trim()}`]);
    }
  });
}

const problems: string[] = [];
for (const [file, hits] of counts) {
  const allowed = ALLOWED[file];
  if (!allowed) problems.push(`NEW delete in ${file} — archive or void instead:\n    ${hits.join('\n    ')}`);
  else if (hits.length > allowed.max) problems.push(`${file} has ${hits.length} deletes (allowed ${allowed.max}: ${allowed.why}):\n    ${hits.join('\n    ')}`);
}
assert.equal(problems.length, 0, `\nOwner rule: nothing is deleted.\n${problems.join('\n')}`);
console.log(`  ✓ no new delete calls (${counts.size} files with reviewed ephemeral/move deletes)`);
