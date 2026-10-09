/**
 * Unit tests for the funnel gate — the single decision of whether the smart
 * funnel handles an inbound message.
 *
 * Run: npx tsx src/lib/__tests__/funnel-gate.test.ts
 * (Project has no test runner configured; these are assertion-based scripts.)
 *
 * This is the highest-consequence logic in the feature: it decides whether a
 * real customer talks to a script or to the existing system, and it is the
 * thing the owner reaches for when something looks wrong. Firestore is stubbed
 * via module mocking so every branch is exercised without a live database.
 */

import assert from 'node:assert';
import Module from 'node:module';

// ── Stub the two modules the gate reads from, BEFORE importing it ──
interface RuntimeDoc { killed?: boolean; enabledAt?: number; testPhones?: string[] }
let runtimeDoc: RuntimeDoc = {};
let runtimeThrows = false;
/** whatsapp_settings/ai — the team's existing master AI switch. */
let globalAiEnabled = true;
let activeFlow: unknown = { id: 'main', name: 'f', enabled: true, entryStepId: 'a', steps: [], version: 1 };

const originalResolve = (Module as unknown as { _resolveFilename: (...a: unknown[]) => string })._resolveFilename;
const originalLoad = (Module as unknown as { _load: (...a: unknown[]) => unknown })._load;

(Module as unknown as { _load: (...a: unknown[]) => unknown })._load = function (
  this: unknown,
  request: string,
  ...rest: unknown[]
) {
  // This suite isolates funnel state rules; ai-policy-gate.test covers the shared send policy.
  if (request.endsWith('ai-policy-gate')) return { canAiAutoReply: async () => ({ allowed: true }) };
  if (request.includes('firebase-admin')) {
    return {
      getAdminDb: () => ({
        // The gate reads TWO documents from whatsapp_settings: `funnel_runtime`
        // (its own kill switch) and `ai` (the team's master AI switch). A stub
        // that returned one blob for both silently answered the wrong question.
        collection: () => ({
          doc: (id: string) => ({
            get: async () => {
              if (runtimeThrows) throw new Error('firestore down');
              if (id === 'ai') {
                return { exists: true, data: () => ({ aiEnabled: globalAiEnabled }) };
              }
              return { exists: true, data: () => runtimeDoc };
            },
            set: async () => undefined,
          }),
        }),
      }),
    };
  }
  if (request.endsWith('/store') || request.endsWith('funnel/store')) {
    // getCachedFlow returns the flow REGARDLESS of `enabled` — the gate owns
    // that decision now, because a disabled flow still runs for test numbers.
    return { getCachedFlow: async () => activeFlow, getActiveFlow: async () => activeFlow };
  }
  return originalLoad.call(this, request, ...rest);
} as typeof originalLoad;
void originalResolve;

type GateModule = typeof import('../funnel/gate');
type GateConversation = GateModule['shouldFunnelHandle'] extends (c: infer C) => unknown ? C : never;

const gate = require('../funnel/gate') as GateModule;
const { shouldFunnelHandle, invalidateRuntimeCache } = gate;

let passed = 0;
function test(name: string, fn: () => Promise<void> | void) {
  return Promise.resolve()
    .then(fn)
    .then(() => {
      passed++;
      console.log(`  ✅ ${name}`);
    })
    .catch((e) => {
      console.error(`  ❌ ${name}`);
      console.error(`     ${e instanceof Error ? e.message : String(e)}`);
      process.exitCode = 1;
    });
}

const HOUR = 60 * 60 * 1000;
const ENABLED_AT = Date.now() - 2 * HOUR;

/** A conversation that SHOULD pass the gate — tests mutate one field at a time. */
function newConv(overrides: Partial<GateConversation> = {}): GateConversation {
  return { createdAt: Date.now() - HOUR, ...overrides };
}

function reset() {
  runtimeDoc = { killed: false, enabledAt: ENABLED_AT };
  runtimeThrows = false;
  globalAiEnabled = true;
  activeFlow = { id: 'main', name: 'f', enabled: true, entryStepId: 'a', steps: [], version: 1 };
  delete process.env.FUNNEL_KILL_SWITCH;
  invalidateRuntimeCache();
}

async function main() {
  console.log('\n── the happy path ──');

  await test('a conversation started after the cutoff runs the funnel', async () => {
    reset();
    const d = await shouldFunnelHandle(newConv());
    assert.equal(d.run, true);
    if (d.run) assert.equal(d.resume, false);
  });

  console.log('\n── the kill switch ──');

  await test('the env break-glass switch stops everything, with no Firestore read', async () => {
    reset();
    process.env.FUNNEL_KILL_SWITCH = '1';
    // Make Firestore fail: if the env check did any I/O this would not be clean.
    runtimeThrows = true;
    const d = await shouldFunnelHandle(newConv());
    assert.equal(d.run, false);
    if (!d.run) assert.equal(d.reason, 'env_kill_switch');
  });

  await test('the dashboard kill switch stops the funnel', async () => {
    reset();
    runtimeDoc = { killed: true, enabledAt: ENABLED_AT };
    invalidateRuntimeCache();
    const d = await shouldFunnelHandle(newConv());
    assert.equal(d.run, false);
    if (!d.run) assert.equal(d.reason, 'runtime_killed');
  });

  await test('the kill switch stops clients who are ALREADY mid-funnel too', async () => {
    // The whole point of an emergency stop: it must not leave the clients
    // already inside the broken thing still inside it.
    reset();
    runtimeDoc = { killed: true, enabledAt: ENABLED_AT };
    invalidateRuntimeCache();
    const d = await shouldFunnelHandle(newConv({
      funnelState: { stepId: 'ask_name', lastAdvancedAt: Date.now() - 60_000 },
    }));
    assert.equal(d.run, false);
    if (!d.run) assert.equal(d.reason, 'runtime_killed');
  });

  await test('a Firestore failure FAILS CLOSED — the funnel stays off', async () => {
    reset();
    runtimeThrows = true;
    invalidateRuntimeCache();
    const d = await shouldFunnelHandle(newConv());
    assert.equal(d.run, false, 'must not run when the switch is unreadable');
    if (!d.run) assert.equal(d.reason, 'runtime_killed');
  });

  await test('releasing the kill switch lets the funnel run again', async () => {
    reset();
    runtimeDoc = { killed: true, enabledAt: ENABLED_AT };
    invalidateRuntimeCache();
    assert.equal((await shouldFunnelHandle(newConv())).run, false);

    runtimeDoc = { killed: false, enabledAt: ENABLED_AT };
    invalidateRuntimeCache();
    assert.equal((await shouldFunnelHandle(newConv())).run, true);
  });

  console.log('\n── rollout mode: new conversations only ──');

  await test('a conversation that started BEFORE the funnel was enabled is skipped', async () => {
    reset();
    // Someone mid-negotiation with a human must not suddenly get a menu.
    const d = await shouldFunnelHandle(newConv({ createdAt: ENABLED_AT - HOUR }));
    assert.equal(d.run, false);
    if (!d.run) assert.equal(d.reason, 'pre_existing_conversation');
  });

  await test('with no cutoff recorded, nothing runs', async () => {
    reset();
    runtimeDoc = { killed: false };
    invalidateRuntimeCache();
    const d = await shouldFunnelHandle(newConv());
    assert.equal(d.run, false);
  });

  await test('an old conversation ALREADY in the funnel keeps going', async () => {
    reset();
    // Once someone is inside, the cutoff is irrelevant — dropping them
    // mid-question because of a timestamp would be worse than either policy.
    const d = await shouldFunnelHandle(newConv({
      createdAt: ENABLED_AT - 10 * HOUR,
      funnelState: { stepId: 'ask_email', lastAdvancedAt: Date.now() - 60_000 },
    }));
    assert.equal(d.run, true);
    if (d.run) assert.equal(d.resume, true);
  });

  await test('a client who finished the funnel is handed back to the normal path', async () => {
    reset();
    const d = await shouldFunnelHandle(newConv({ funnelState: { stepId: 'done', completed: true } }));
    assert.equal(d.run, false);
    if (!d.run) assert.equal(d.reason, 'pre_existing_conversation');
  });

  await test('a funnel position idle > 24h restarts instead of resuming', async () => {
    reset();
    const d = await shouldFunnelHandle(newConv({
      funnelState: { stepId: 'ask_email', lastAdvancedAt: Date.now() - 30 * HOUR },
    }));
    assert.equal(d.run, true);
    if (d.run) assert.equal(d.resume, false, 'a client back after days must not resume at question 4');
  });

  console.log('\n── never speak over a human ──');

  await test('a human reply in the last 12h silences the funnel', async () => {
    reset();
    const d = await shouldFunnelHandle(newConv({ lastHumanReplyAt: Date.now() - HOUR }));
    assert.equal(d.run, false);
    if (!d.run) assert.equal(d.reason, 'human_in_thread');
  });

  await test('a human reply 20h ago no longer silences it', async () => {
    reset();
    const d = await shouldFunnelHandle(newConv({ lastHumanReplyAt: Date.now() - 20 * HOUR }));
    assert.equal(d.run, true);
  });

  await test('the human check beats an in-flight funnel', async () => {
    // A moderator stepping into a funnel conversation takes it over. The funnel
    // must go quiet even though the client is mid-flow.
    reset();
    const d = await shouldFunnelHandle(newConv({
      lastHumanReplyAt: Date.now() - 60_000,
      funnelState: { stepId: 'ask_name', lastAdvancedAt: Date.now() - 120_000 },
    }));
    assert.equal(d.run, false);
    if (!d.run) assert.equal(d.reason, 'human_in_thread');
  });

  console.log('\n── other stop conditions ──');

  await test('an escalated conversation is skipped', async () => {
    reset();
    const d = await shouldFunnelHandle(newConv({ escalated: true }));
    assert.equal(d.run, false);
    if (!d.run) assert.equal(d.reason, 'escalated');
  });

  await test('an opted-out client is skipped', async () => {
    reset();
    const d = await shouldFunnelHandle(newConv({ optedOut: true }));
    assert.equal(d.run, false);
    if (!d.run) assert.equal(d.reason, 'opted_out');
  });

  await test('a conversation with the AI paused is skipped', async () => {
    reset();
    const d = await shouldFunnelHandle(newConv({ aiPaused: true }));
    assert.equal(d.run, false);
    if (!d.run) assert.equal(d.reason, 'ai_paused');
  });

  await test('turning the team\'s master AI switch off silences the funnel', async () => {
    // The funnel runs earlier in the webhook than the settings read, so without
    // this it would keep talking after someone flipped the switch everyone
    // already knows as "turn the AI off".
    reset();
    globalAiEnabled = false;
    invalidateRuntimeCache();
    const d = await shouldFunnelHandle(newConv());
    assert.equal(d.run, false);
    if (!d.run) assert.equal(d.reason, 'global_ai_disabled');
  });

  await test('the master AI switch also stops clients already mid-funnel', async () => {
    reset();
    globalAiEnabled = false;
    invalidateRuntimeCache();
    const d = await shouldFunnelHandle(newConv({
      funnelState: { stepId: 'ask_name', lastAdvancedAt: Date.now() - 60_000 },
    }));
    assert.equal(d.run, false);
    if (!d.run) assert.equal(d.reason, 'global_ai_disabled');
  });

  await test('no stored flow means no funnel', async () => {
    reset();
    activeFlow = null;
    const d = await shouldFunnelHandle(newConv());
    assert.equal(d.run, false);
    if (!d.run) assert.equal(d.reason, 'no_active_flow');
  });

  await test('a DISABLED flow means no funnel for a normal customer', async () => {
    reset();
    activeFlow = { ...(activeFlow as object), enabled: false };
    const d = await shouldFunnelHandle(newConv(), '201111111111');
    assert.equal(d.run, false);
    if (!d.run) assert.equal(d.reason, 'no_active_flow');
  });

  console.log('\n── staging mode: staff test numbers ──');

  const TESTER = '201029010778';

  await test('a test number runs the flow even while it is switched OFF', async () => {
    // Without this there is no way to walk the whole funnel before exposing it:
    // "test send" delivers only the FIRST step, and tapping a row hits a
    // disabled gate. The only alternative was to enable it for real customers
    // and find out there — exactly backwards.
    reset();
    activeFlow = { ...(activeFlow as object), enabled: false };
    runtimeDoc = { killed: false, enabledAt: ENABLED_AT, testPhones: [TESTER] };
    invalidateRuntimeCache();
    const d = await shouldFunnelHandle(newConv({ createdAt: ENABLED_AT - 100 * HOUR }), TESTER);
    assert.equal(d.run, true, 'the tester must get through');
  });

  await test('a tester bypasses the new-conversations-only cutoff', async () => {
    // A staff member's own thread with the business is by definition old.
    reset();
    runtimeDoc = { killed: false, enabledAt: ENABLED_AT, testPhones: [TESTER] };
    invalidateRuntimeCache();
    const d = await shouldFunnelHandle(newConv({ createdAt: ENABLED_AT - 500 * HOUR }), TESTER);
    assert.equal(d.run, true);
  });

  await test("a tester's own past replies do not silence the funnel", async () => {
    // The tester IS the human in the thread — the human-silence rule would mute
    // the funnel forever on the very conversation being tested.
    reset();
    runtimeDoc = { killed: false, enabledAt: ENABLED_AT, testPhones: [TESTER] };
    invalidateRuntimeCache();
    const d = await shouldFunnelHandle(newConv({ lastHumanReplyAt: Date.now() - 60_000 }), TESTER);
    assert.equal(d.run, true);
  });

  await test('phone formats all match one stored entry', async () => {
    reset();
    runtimeDoc = { killed: false, enabledAt: ENABLED_AT, testPhones: ['01029010778'] };
    invalidateRuntimeCache();
    for (const variant of ['201029010778', '+201029010778', '01029010778']) {
      const d = await shouldFunnelHandle(newConv({ createdAt: ENABLED_AT - 50 * HOUR }), variant);
      assert.equal(d.run, true, `${variant} should match the stored tester`);
    }
  });

  await test('a NON-test number is still blocked while the flow is off', async () => {
    reset();
    activeFlow = { ...(activeFlow as object), enabled: false };
    runtimeDoc = { killed: false, enabledAt: ENABLED_AT, testPhones: [TESTER] };
    invalidateRuntimeCache();
    const d = await shouldFunnelHandle(newConv(), '201999999999');
    assert.equal(d.run, false, 'staging mode must not leak to customers');
  });

  await test('a tester also bypasses the master AI switch', async () => {
    // Otherwise staging mode is useless: validating the funnel would require
    // switching the AI on for EVERYONE first — the exact exposure staging mode
    // exists to avoid.
    reset();
    globalAiEnabled = false;
    activeFlow = { ...(activeFlow as object), enabled: false };
    runtimeDoc = { killed: false, enabledAt: ENABLED_AT, testPhones: [TESTER] };
    invalidateRuntimeCache();
    const d = await shouldFunnelHandle(newConv(), TESTER);
    assert.equal(d.run, true);
  });

  await test('a customer is still blocked by the master AI switch', async () => {
    reset();
    globalAiEnabled = false;
    runtimeDoc = { killed: false, enabledAt: ENABLED_AT, testPhones: [TESTER] };
    invalidateRuntimeCache();
    const d = await shouldFunnelHandle(newConv(), '201999999999');
    assert.equal(d.run, false);
    if (!d.run) assert.equal(d.reason, 'global_ai_disabled');
  });

  await test('a tester can retry after triggering an escalation', async () => {
    // Escalation is the single most important path to test, and being locked
    // out of retrying it made staging mode a one-shot.
    reset();
    runtimeDoc = { killed: false, enabledAt: ENABLED_AT, testPhones: [TESTER] };
    invalidateRuntimeCache();
    const d = await shouldFunnelHandle(newConv({ escalated: true, aiPaused: true }), TESTER);
    assert.equal(d.run, true);
  });

  await test('a CUSTOMER who escalated is still blocked', async () => {
    reset();
    runtimeDoc = { killed: false, enabledAt: ENABLED_AT, testPhones: [TESTER] };
    invalidateRuntimeCache();
    const d = await shouldFunnelHandle(newConv({ escalated: true }), '201999999999');
    assert.equal(d.run, false);
    if (!d.run) assert.equal(d.reason, 'escalated');
  });

  await test('opt-out is NOT bypassed for testers — it is the customer\'s own instruction', async () => {
    reset();
    runtimeDoc = { killed: false, enabledAt: ENABLED_AT, testPhones: [TESTER] };
    invalidateRuntimeCache();
    const d = await shouldFunnelHandle(newConv({ optedOut: true }), TESTER);
    assert.equal(d.run, false);
    if (!d.run) assert.equal(d.reason, 'opted_out');
  });

  await test('the kill switch is reported even when the thread is also escalated', async () => {
    // Reporting the local reason hid the global stop from the diagnostics page:
    // the admin saw a per-client excuse while the whole feature was off.
    reset();
    runtimeDoc = { killed: true, enabledAt: ENABLED_AT };
    invalidateRuntimeCache();
    const d = await shouldFunnelHandle(newConv({ escalated: true }), '201999999999');
    assert.equal(d.run, false);
    if (!d.run) assert.equal(d.reason, 'runtime_killed');
  });

  await test('a funnel state with NO lastAdvancedAt is treated as stale', async () => {
    // The old guard silently disabled the staleness rule for any conversation
    // whose timestamp was never written — those resumed a months-old step.
    reset();
    const d = await shouldFunnelHandle(newConv({
      createdAt: ENABLED_AT - 400 * HOUR,
      funnelState: { stepId: 'ask_email' },
    }));
    assert.equal(d.run, true);
    if (d.run) assert.equal(d.resume, false, 'must restart, not resume');
  });

  await test('a client waiting to pay is NEVER stale', async () => {
    // The 24h rule discarded the awaiting-payment state, and `lastAdvancedAt`
    // freezes when the teaser goes out — so a client who saw the price on Monday
    // night and transferred on Wednesday morning (waiting for their salary; the
    // normal case) crossed the line while doing exactly what we asked.
    //
    // Their receipt then arrived with resume:false, which drops `prior` to null
    // and skips the awaiting-payment branch entirely: no acknowledgement, no
    // awaitingPaymentReview, nobody told the money came in — they were answered
    // with the welcome menu, and walking it again re-sent the same teaser
    // asking for another 150 EGP.
    reset();
    const d = await shouldFunnelHandle(newConv({
      createdAt: ENABLED_AT - 400 * HOUR,
      funnelState: {
        stepId: 'done',
        lastAdvancedAt: Date.now() - 40 * HOUR,
        vars: { __awaitingPayment: '1' },
      },
    }));
    assert.equal(d.run, true);
    if (d.run) assert.equal(d.resume, true, 'a paid-and-waiting client must resume, not restart');
  });

  await test('a client NOT waiting to pay still goes stale at 24h', async () => {
    reset();
    const d = await shouldFunnelHandle(newConv({
      createdAt: ENABLED_AT - 400 * HOUR,
      funnelState: { stepId: 'ask_email', lastAdvancedAt: Date.now() - 40 * HOUR, vars: {} },
    }));
    assert.equal(d.run, true);
    if (d.run) assert.equal(d.resume, false);
  });

  await test('an ancient awaiting-payment state eventually restarts', async () => {
    // Not unbounded — a thread nobody remembers must not resume a months-old
    // offer at today's prices.
    reset();
    const d = await shouldFunnelHandle(newConv({
      createdAt: ENABLED_AT - 4000 * HOUR,
      funnelState: {
        stepId: 'done',
        lastAdvancedAt: Date.now() - 60 * 24 * HOUR,
        vars: { __awaitingPayment: '1' },
      },
    }));
    assert.equal(d.run, true);
    if (d.run) assert.equal(d.resume, false);
  });

  await test('the kill switch beats staging mode — no exceptions', async () => {
    // An emergency stop with exceptions is not an emergency stop.
    reset();
    runtimeDoc = { killed: true, enabledAt: ENABLED_AT, testPhones: [TESTER] };
    invalidateRuntimeCache();
    const d = await shouldFunnelHandle(newConv(), TESTER);
    assert.equal(d.run, false);
    if (!d.run) assert.equal(d.reason, 'runtime_killed');
  });

  await test('Firestore Timestamp objects are accepted, not just numbers', async () => {
    reset();
    const asTs = (ms: number) => ({ toMillis: () => ms });
    const d = await shouldFunnelHandle({
      createdAt: asTs(Date.now() - HOUR),
      lastHumanReplyAt: asTs(Date.now() - 20 * HOUR),
    });
    assert.equal(d.run, true);
  });

  console.log('\n── regressions from the adversarial review ──');

  await test('FUNNEL_SENT_BY starts with "ai" — or the funnel mutes itself', async () => {
    // saveOutboundMessage (lib/whatsapp/messages.ts) classifies a sender as
    // HUMAN unless it starts with "ai" or is in its automation list, and a
    // human send stamps lastHumanReplyAt — which this gate reads as "a
    // moderator is here, go quiet for 12 hours".
    //
    // So a funnel sending as e.g. 'funnel' would be logged as a human reply and
    // silence itself right after its OWN first message: the client gets the
    // menu, taps an option, and hears nothing ever again. It would also hand
    // the conversation to a "moderator" named funnel.
    assert.ok(
      gate.FUNNEL_SENT_BY.startsWith('ai'),
      `FUNNEL_SENT_BY must start with "ai" (got "${gate.FUNNEL_SENT_BY}")`,
    );
    const automationSenders = [
      'smart-follow-up', 'cross-sell', 'broadcast', 'scheduled', 'auto-follow-up', 'system',
    ];
    assert.ok(!automationSenders.includes(gate.FUNNEL_SENT_BY));
    assert.ok(!gate.FUNNEL_SENT_BY.endsWith('-system'));
  });

  await test('a funnel-sent message must not look like a human reply to the gate', async () => {
    // End-to-end statement of the same rule: replay the classifier from
    // saveOutboundMessage over our sender id and assert it lands on "not human".
    const sb = gate.FUNNEL_SENT_BY;
    const isHumanSender = !!sb && !sb.startsWith('ai') && !sb.endsWith('-system')
      && !['smart-follow-up', 'cross-sell', 'broadcast', 'scheduled', 'auto-follow-up', 'system'].includes(sb);
    assert.equal(isHumanSender, false, 'the funnel sender would be recorded as a human reply');
  });

  console.log(`\n${passed} assertions passed.\n`);
}

void main();
