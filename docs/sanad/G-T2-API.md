# Phase G-T2 API contract

All amounts are integer EGP. Dates ending in `Ms` are epoch milliseconds. No activation request accepts a price override: the saga snapshots the current owner-configured price. No UI was changed in G-T2.

## Shared wire types

The following notation describes the JSON fields exactly; `?` means the field is omitted when unavailable. All other fields are present. Existing simulator types are linked below.

```ts
type Track = 'accounting' | 'engineering';
type SubscriptionStatus = 'none' | 'active' | 'expired' | 'ended';
type Stage = import('../../src/lib/sanad/funnel/types').FunnelStage;
type Plan = {
  id: string; track: Track; labelAr: string; priceEgp: number | null;
  durationDays: number; returning: boolean; sellable: boolean;
};
type Config = {
  version: 1;
  plans: Array<Omit<Plan, 'sellable'> & { active: boolean }>;
  seats: Record<Track, number | null>;
  guarantee: {
    target: Record<Track, number>;
    extendStepDays: number;
    guarantee2ApprovedSends: number;
  };
  updatedBy: string | null; updatedAtMs: number | null;
};
type Summary = {
  status: SubscriptionStatus; track: Track | null; planId: string | null;
  endsAtMs: number | null; test: boolean;
};
type Seats = Record<Track, { held: number; cap: number | null }>;
type Flags = { guaranteeExtended?: boolean; guarantee2?: 'due' | 'granted'; endedBy?: string };
type ErrorResponse = { error: string };
```

`sellable` is `test || priceEgp !== null`. Only active plans appear in `Plan[]`. `Config.plans` includes archived plans and carries `active` instead of `sellable`.

All operator APIs pass through the existing `requireOperator` response unchanged: 401 `{error: 'unauthorized'|'invalid_token'}` (with `x-auth-retryable: 1`), 403 `{error: 'account_disabled'|'forbidden'}`, or 503 `{error: string, code: 'firestore_quota'|'auth_lookup_failed'}`. Admin APIs additionally return 403 `{"error":"forbidden"}` to other operator roles.

## `/api/sanad/gateway/activate`

### GET

Query: `conversationId`; optional `session` and `hasSanad=false` preserve the inbox's cheap negative path.

200:

```ts
{
  eligible: boolean;
  reasonIfNot?: string;
  test: boolean;
  plans: Plan[];
  seats: Seats | null;
  subscription: Summary | null;
  profileTrack: Track | null;
  waitlisted: boolean;
  pendingActivation: {
    activationId: string;
    status: 'reserved' | 'sale_recorded' | 'subscribed';
  } | null;
}
```

The cheap negative response is exactly:

```json
{"eligible":false,"reasonIfNot":"session_not_allowed","test":true,"plans":[],"seats":null,"subscription":null,"profileTrack":null,"waitlisted":false,"pendingActivation":null}
```

It performs zero reads with the unsupported session hint, or one conversation read without it; it does not expose conversation data. Its `test: true` is a conservative sentinel, not a runtime lookup.

Eligibility reasons: `not_gateway`, `session_not_allowed`, `session_off`, `runtime_disabled`, `dry_admin_only`, `opted_out`, `sanad_stopped`, `erased`, `inbound_too_old`. The last inbound must be within seven days, inclusive; future/missing timestamps fail.

### POST activate / resume

Requests:

```ts
{ conversationId: string; action: 'activate'; planId: string;
  paymentMethod: 'vodafone_cash' | 'e_wallet' | 'kashier' | 'other';
  activationKey: string; confirmPaid?: boolean }
{ conversationId: string; action: 'resume'; activationId: string }
```

`activationKey` matches `[A-Za-z0-9_-]{8,64}`. `confirmPaid` must be exactly `true` in live mode. Resume verifies both the internal conversation ID and gateway conversation ID before continuing the saga.

200 completed (the nested subscription is the existing saga result, without the GET summary's `test` field):

```ts
{
  status: 'done'; kind: 'new' | 'renewal';
  subscription: { status: SubscriptionStatus; track: Track | null; planId: string | null; endsAtMs: number | null };
  stage: Stage; saleId: string | null;
}
```

202 deferred:

```ts
{ status: 'pending'; activationId: string; step: 'reserved' | 'sale_recorded' | 'subscribed' }
```

409 refused: `{"error":"<reason>"}`. A sale refusal carries the core's Arabic message:

```ts
{ error: 'sale_failed'; detail: string }
```

Saga reasons include `invalid_request`, `invalid_identity`, `plan_unavailable`, `price_unset`, `other_activation_pending`, `busy`, `period_limit`, `track_change`, `test_mode_change`, `stopped`, `abandoned`, `activation_not_found`, `sale_failed`. Eligibility refusals also use 409.

### POST waitlist / unwaitlist

```ts
{ conversationId: string; action: 'waitlist'; track: Track }
{ conversationId: string; action: 'unwaitlist' }
```

200: `{"status":"ok","waitlisted":true}` or `{"status":"ok","waitlisted":false}`. Same eligibility checks apply; full seats do not block waitlisting.

### Other activation errors

All use `{error: string}`: 400 `invalid_conversation_id`, `invalid_input`, `invalid_action`, `invalid_track`, `invalid_activation_id`, `confirm_paid_required`; 403 `forbidden`, `forbidden_brand`; 404 `conversation_not_found`, `activation_not_found`; 422 `identity_missing`; 500 `sanad_action_failed`.

## `/api/sanad/plans`

### GET

200:

```ts
{
  config: Config;
  defaultsUsed: boolean;
  seats: Seats;
  subscriptions: Array<{
    convId: string; transport: 'gateway' | 'sim'; test: boolean;
    status: 'active' | 'expired' | 'ended'; track: Track | null; planId: string | null;
    startedAtMs: number | null; endsAtMs: number | null; expiredAtMs: number | null;
    flags: Flags;
    guarantee: { type: 'email_sends' | 'kits_or_sends'; target: number; count: number; approvedSends: number } | null;
    periods: number; clientName: string | null; gatewayConversationId: string | null; stage: Stage | null;
  }>;
  waitlist: Array<{
    convId: string; track: Track; gatewayConversationId: string | null; session: string | null;
    by: string; atMs: number; status: 'waiting'; updatedAtMs: number; clientName: string | null;
  }>;
  pendingActivations: Array<{
    activationId: string; status: 'reserved' | 'sale_recorded' | 'subscribed';
    planId: string; createdAtMs: number; by: { uid: string; name: string | null };
  }>;
  audit: Array<{ byName: string; atMs: number }>;
}
```

Subscriptions: at most 50, newest `updatedAtMs` first; guarantee comes from the latest paid period. Sim `clientName` is its label. Waitlist: at most 50, oldest join first. Pending activations: at most 20, newest creation first. Audit: latest 10 plan changes; user name falls back to UID. Joined reads are bounded by these limits. Missing or invalid stored configuration sets `defaultsUsed: true`.

### POST

```ts
{ action: 'save'; config: Config }
{ action: 'extend'; convId: string; days: number; reasonAr: string }
{ action: 'grant_guarantee2'; convId: string }
{ action: 'end'; convId: string }
{ action: 'remove_waitlist'; convId: string }
```

Success responses, all 200:

```ts
// save
{ status: 'ok'; config: Config }
// extend / grant_guarantee2
{ status: 'ok'; subscription: Summary }
// end (durable expiry may await a later tick)
{ status: 'ok'; ended: boolean; delivered: boolean }
// remove_waitlist
{ status: 'ok'; waitlisted: false }
```

Invalid configuration, 400:

```ts
{ error: 'invalid_config'; errors: string[]; raw: string[] }
```

`errors` contains short Arabic validation lines naming the plan/field; `raw` contains the unchanged validation messages. Other errors use `{error: string}`: 400 `invalid_input`, `invalid_action`, `invalid_conv_id`, `invalid_extension`; 404 `no_subscription`; 409 `not_active`, `other_activation_pending`, `guarantee2_not_due`, `period_limit`, `invalid_days`, `invalid_reason`; 500 `sanad_plans_failed`.

## `/api/cron/sanad-subscriptions` (GET and POST)

401 exactly `{"error":"unauthorized"}` for a missing/empty secret or mismatched bearer.

200 (including the zero-read disabled environment path) or 500 (partial counts on failure):

```ts
{
  activations: { done: number; abandoned: number; pending: number };
  subscriptions: { expired: number; extended: number; turns: number };
}
```

All counts are zero when inert. Recovery never initiates a missing real sale; authenticated activation/resume provides that adapter. Cron spends about 20 seconds resuming and the rest of a 50-second budget on expiry. The existing gateway tick dispatches queued gateway replies.

## `/api/sanad/sim` GET with a label

Existing fields remain unchanged. `plans: Plan[]` and `subscription: Summary|null` are always added when a valid label is supplied (query or `x-sanad-sim-label`). Simulator plans always have `sellable: true`.

No conversation, 200:

```ts
{
  conversations: Array<{ label: string; synthetic: boolean; stage: Stage; owner: 'sanad' | 'human'; updatedAtMs: number }>;
  capabilities: { customerAi: boolean; publicAi: boolean; voice: boolean; search: boolean };
  plans: Plan[]; subscription: Summary | null;
  state: null; transcript: []; previewClaim: null; handoffs: []; events: [];
}
```

Existing conversation, 200:

```ts
{
  conversations: Array<{ label: string; synthetic: boolean; stage: Stage; owner: 'sanad' | 'human'; updatedAtMs: number }>;
  capabilities: { customerAi: boolean; publicAi: boolean; voice: boolean; search: boolean };
  plans: Plan[]; subscription: Summary | null;
  state: FunnelState;
  transcript: TranscriptMessage[];
  moderatorActive: boolean;
  previewClaim: { status: 'claimed' | 'shown' | 'none'; attempts: number; replacements: number } | null;
  handoffs: HandoffDocument[];
  events: FunnelEventDocument[];
}
```

`FunnelState` and event payloads are the existing [funnel types](../../src/lib/sanad/funnel/types.ts); transcript/handoff/event persistence remains in [store.ts](../../src/lib/sanad/funnel/store.ts), and preview status remains in [preview-claim.ts](../../src/lib/sanad/funnel/preview-claim.ts). These pre-existing payloads are unchanged. GET without a label, POST inbound messages, and existing errors are unchanged.

## `/api/sanad/sim/action` POST

Changed/new requests:

```ts
{ label: string; action: 'activate'; planId: string; activationKey?: string }
{ label: string; action: 'expire' }
```

An omitted/null activation key generates a random key; a supplied key must match `[A-Za-z0-9_-]{8,64}`. Activation always uses a test subscription and creates no sale or seat reservation.

200 for activation or expiry, preserving the existing simulator status convention:

```ts
{
  status: 'ok' | 'busy';
  replies: Array<{ kind: 'text'; text: string }>;
  stage: Stage; owner: 'sanad' | 'human';
  subscription: Summary | null;
  kind: 'new' | 'renewal' | 'pending' | 'expired';
}
```

`busy` + `pending` means activation was deferred. Expiry uses `kind: 'expired'`; its subscription status is `ended`, because this action uses `endSubscriptionNow`. Replies contain only newly appended outgoing transcript entries. Replaying a completed activation returns no duplicate replies.

New errors: 400 `{"error":"invalid_plan_id"}` / `{"error":"invalid_activation_key"}`; 409 `{"error":"<activation refusal reason>"}`; 404 `{"error":"no_subscription"}` when expiring without an active subscription. Existing `return`, `reset`, `set_moderator`, auth, input/storage/runtime errors keep their responses. The obsolete request `activationId` is no longer used.

## Shared access extraction

`/api/sanad/gateway/conversation` has no response or behavior changes; it delegates its existing visibility and brand checks to `sanadConversationAccess`. The new activation route delegates to the same helper.
