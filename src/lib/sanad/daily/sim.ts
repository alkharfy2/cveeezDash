import type { DigestDeps } from './digest';
import { runDigests } from './digest';
import { runSummaries } from './summary';
import { runAutopilot } from './autopilot';
import { ownSimConversation } from '../funnel/sim-api';
import { reserveAllocation } from '../alloc/ledger';
import { readSanadHolidays } from '../alloc/config';
import { loadDailySimFixtures } from './sim-fixtures';

export const DAILY_SIM_ACTIONS = ['digest_now', 'summary_now', 'autopilot_tick', 'seed_jobs', 'load_fixtures'] as const;
export type DailySimAction = typeof DAILY_SIM_ACTIONS[number];
/** No sender here. Real builders and the runner write the staff transcript only. */
export async function runDailySimAction(deps: DigestDeps, input: { convId: string; uid: string; action: DailySimAction; nowMs: number }) {
  const conv = await ownSimConversation(deps.db, input.convId, input.uid);
  if (!conv) return { status: 'refused', message: 'الإجراء متاح لمحادثتك في المحاكي فقط.' };
  if (input.action === 'load_fixtures') {
    const loaded = await loadDailySimFixtures(deps.db, input.nowMs);
    return { status: 'ok', loaded, message: `حمّلنا ${loaded} وظائف تجريبية. اضغط «جهّز وظائف وهمية» بعد تفعيل اشتراك المحاكي.` };
  }
  const opts = { nowMs: input.nowMs, onlyConvId: input.convId, holidays: await readSanadHolidays(deps.db) };
  if (input.action === 'digest_now' || input.action === 'summary_now') {
    const result = await (input.action === 'digest_now' ? runDigests(deps, opts) : runSummaries(deps, opts));
    return { ...result, message: result.status === 'disabled' ? 'سند موقوف من إعدادات التشغيل أو الطوارئ.'
      : result.queued ? 'القائمة ظهرت في سجل المحادثة.' : 'مفيش قائمة جديدة جاهزة؛ راجع الوظائف والموافقات وسجل اليوم.' };
  }
  if (input.action === 'autopilot_tick') {
    const result = await runAutopilot(deps, opts);
    return { ...result, message: result.status === 'autopilot_disabled' ? 'مفتاح التلقائي موقوف. شغّله من متابعة اليوم للتجربة.'
      : `راجعنا التلقائي: ${result.approved} موافقات جديدة، ${result.needsReview} محتاجة مراجعة. مهلة الاستلام والموافقة الصريحة تفضل مطلوبة.` };
  }
  const sub = (await deps.db.doc(`sanad_subscriptions/${input.convId}`).get()).data();
  if (sub?.test !== true) return { status: 'refused', message: 'فعّل اشتراك المحاكي التجريبي الأول.' };
  // Only explicitly synthetic public fixture records; never use the real vacancy pool as simulator jobs.
  const vacancies = await deps.db.collection('sanad_vacancies').where('synthetic', '==', true).limit(200).get();
  let reserved = 0;
  for (const row of vacancies.docs) {
    if (reserved >= 3) break;
    const v = row.data();
    for (const postingId of Object.keys(v.members ?? {}).slice(0, 10)) {
      const p = (await deps.db.doc(`sanad_postings/${postingId}`).get()).data();
      if (p?.synthetic !== true || p.dataClass !== 'public') continue;
      const channel = p.channel === 'email' ? 'email' : p.channel === 'site' ? 'kit' : null;
      if (!channel) continue;
      const result = await reserveAllocation(deps.db, { convId: input.convId, vacancyId: row.id, sourcePostingId: postingId,
        channel, score: 90, tieBreak: input.convId, policyVersion: 'sim-fixture', runId: null, nowMs: input.nowMs, simToday: true, holidays: opts.holidays });
      if (result.status === 'reserved' || result.status === 'already') {
        const a = (await deps.db.doc(`sanad_allocations/${result.allocId}`).get()).data();
        if (a?.scope !== 'test' || a.convId !== input.convId || a.state !== 'reserved') continue;
        reserved++; break;
      }
    }
  }
  return { status: 'ok', reserved, message: reserved ? `جهّزنا ${reserved} حجوزات وهمية للمحاكي.`
    : 'مفيش وظائف وهمية عامة مناسبة متاحة. اضغط «حمّل وظائف تجريبية» الأول وتأكد من الاشتراك والموافقات.' };
}
