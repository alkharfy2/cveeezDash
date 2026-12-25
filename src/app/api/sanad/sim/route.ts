import { randomUUID } from 'node:crypto';
import { NextRequest, NextResponse } from 'next/server';
import { requireOperator } from '@/lib/api-auth';
import { can } from '@/lib/access/capabilities';
import { sanadLog } from '@/lib/sanad/redact';
import { simTranscriptView, simReplyView, simStateView } from '@/lib/sanad/funnel/sim-api';

export const dynamic = 'force-dynamic';

export async function GET(request: NextRequest) {
  const op = await requireOperator(request, { checkRevoked: true });
  if (op instanceof NextResponse) return op;
  if (op.role !== 'admin' || !can(op.access ?? op, 'settings.funnel')) return NextResponse.json({ error: 'forbidden' }, { status: 403 });
  try {
    const { simContext, simLabel, simIdentity, ownSimConversation, simCapabilities } = await import('@/lib/sanad/funnel/sim-api');
    const { listSimConversations, readTranscript, SANAD_HANDOFFS_COLLECTION, SANAD_FUNNEL_EVENTS_COLLECTION } =
      await import('@/lib/sanad/funnel/store');
    const ctx = await simContext();
    if (ctx instanceof NextResponse) return ctx;
    const capabilities = simCapabilities(ctx.db, process.env);
    const conversations = (await listSimConversations(ctx.db, op.uid)).map(doc => ({
      label: doc.sim!.label, synthetic: doc.state.synthetic, stage: doc.state.stage, owner: doc.state.owner, updatedAtMs: doc.updatedAtMs,
    }));
    const headerLabel = request.headers.get('x-sanad-sim-label');
    let rawLabel = request.nextUrl.searchParams.get('label');
    if (rawLabel === null && headerLabel !== null) {
      try { rawLabel = decodeURIComponent(headerLabel); }
      catch { return NextResponse.json({ error: 'invalid_label' }, { status: 400 }); }
    }
    if (rawLabel === null) return NextResponse.json({ conversations, capabilities });
    const label = simLabel(rawLabel);
    if (!label) return NextResponse.json({ error: 'invalid_label' }, { status: 400 });
    const { convId, numberHash } = simIdentity(op.uid, label);
    const doc = await ownSimConversation(ctx.db, convId, op.uid);
    const { readSanadPlans } = await import('@/lib/sanad/plans/config');
    const { activePlans, subscriptionSummary } = await import('@/lib/sanad/plans/presentation');
    const [config, sub] = await Promise.all([readSanadPlans(ctx.db), ctx.db.doc(`sanad_subscriptions/${convId}`).get()]);
    const plans = activePlans(config, true);
    const subscription = subscriptionSummary(sub.data() as import('@/lib/sanad/plans/types').Subscription | undefined);
    if (!doc) return NextResponse.json({ conversations, capabilities, plans, subscription, state: null, transcript: [], previewClaim: null, handoffs: [], events: [] });
    const { SANAD_PREVIEWS_COLLECTION } = await import('@/lib/sanad/funnel/preview-claim');
    const [transcript, preview, handoffDocs, eventDocs] = await Promise.all([
      readTranscript(ctx.db, convId), ctx.db.collection(SANAD_PREVIEWS_COLLECTION).doc(numberHash).get(),
      ctx.db.collection(SANAD_HANDOFFS_COLLECTION).where('convId', '==', convId).orderBy('atMs', 'desc').limit(100).get(),
      ctx.db.collection(SANAD_FUNNEL_EVENTS_COLLECTION).where('convId', '==', convId)
        .orderBy('atMs', 'desc').orderBy('turnSeq', 'desc').orderBy('eventIndex', 'desc').limit(100).get(),
    ]);
    const p = preview.data();
    return NextResponse.json({ conversations, capabilities, plans, subscription, state: simStateView(doc.state), transcript: simTranscriptView(transcript),
      moderatorActive: doc.sim?.moderatorActive !== false,
      previewClaim: p ? { status: p.status, attempts: p.attempts, replacements: p.replacements } : null,
      handoffs: handoffDocs.docs.map(d => d.data()),
      events: eventDocs.docs.map(d => d.data()),
    });
  } catch (error) {
    const { simKnownError } = await import('@/lib/sanad/funnel/sim-api');
    const known = simKnownError(error); if (known) return known;
    sanadLog.error('sim', 'read failed');
    return NextResponse.json({ error: 'sim_failed' }, { status: 500 });
  }
}

export async function POST(request: NextRequest) {
  const op = await requireOperator(request, { checkRevoked: true });
  if (op instanceof NextResponse) return op;
  if (op.role !== 'admin' || !can(op.access ?? op, 'settings.funnel')) return NextResponse.json({ error: 'forbidden' }, { status: 403 });
  try {
    const { simContext, simLabel, simIdentity, SIM_MAX_UPLOAD_BYTES, boundedSimBody, SimPayloadTooLarge, withSimUploadCleanup } = await import('@/lib/sanad/funnel/sim-api');
    const ctx = await simContext(); if (ctx instanceof NextResponse) return ctx;
    // Bound the envelope before formData buffers it; allow bounded multipart headers.
    const contentLength = Number(request.headers.get('content-length'));
    if (contentLength > SIM_MAX_UPLOAD_BYTES + 64 * 1024) return NextResponse.json({ error: 'file_too_large' }, { status: 413 });
    const multipart = request.headers.get('content-type')?.includes('multipart/form-data');
    let body: Record<string, unknown>, file: File | null = null;
    try {
      const bounded = await boundedSimBody(request);
      if (multipart) {
        const form = await bounded.formData();
        body = Object.fromEntries(form.entries());
        if (!(body.file instanceof File)) return NextResponse.json({ error: 'invalid_file' }, { status: 400 });
        file = body.file;
      } else {
        const json: unknown = await bounded.json();
        if (!json || typeof json !== 'object' || Array.isArray(json)) return NextResponse.json({ error: 'invalid_input' }, { status: 400 });
        body = json as Record<string, unknown>;
      }
    } catch (error) {
      if (error instanceof SimPayloadTooLarge) return NextResponse.json({ error: 'file_too_large' }, { status: 413 });
      return NextResponse.json({ error: 'invalid_input' }, { status: 400 });
    }
    const label = simLabel(body.label);
    if (!label) return NextResponse.json({ error: 'invalid_label' }, { status: 400 });
    const text = (multipart ? body.caption : body.text) ?? '';
    if (typeof text !== 'string' || text.length > 4000 || (!file && !text.trim())) return NextResponse.json({ error: 'invalid_text' }, { status: 400 });
    if (file && file.size > SIM_MAX_UPLOAD_BYTES) return NextResponse.json({ error: 'file_too_large' }, { status: 413 });
    if (file && file.size === 0) return NextResponse.json({ error: 'invalid_file' }, { status: 400 });
    const { ensureConversation, validateInboundId, hasProcessedInbound } = await import('@/lib/sanad/funnel/store');
    const inboundId = body.inboundId ?? randomUUID();
    try { if (typeof inboundId !== 'string') throw new Error(); validateInboundId(inboundId); }
    catch { return NextResponse.json({ error: 'invalid_inbound_id' }, { status: 400 }); }
    const id = inboundId as string;
    const flag = (value: unknown) => value === true || value === 'true';
    const identity = simIdentity(op.uid, label), nowMs = Date.now();
    const doc = await ensureConversation(ctx.db, { ...identity, transport: 'sim', nowMs, synthetic: flag(body.synthetic), sim: { staffUid: op.uid, label },
      ...(body.style === 'guided' || body.style === 'classic' ? { style: body.style } : {}) });
    if (doc.transport !== 'sim' || doc.sim?.staffUid !== op.uid) return NextResponse.json({ error: 'not_found' }, { status: 404 });
    if (file && doc.state.synthetic) return NextResponse.json({ error: 'synthetic_no_files' }, { status: 400 });
    if (await hasProcessedInbound(ctx.db, identity.convId, id)) return NextResponse.json({ status: 'duplicate', replies: [], stage: doc.state.stage, owner: doc.state.owner });
    const { runFunnelTurn, storeInboundFile } = await import('@/lib/sanad/funnel/runner');
    const stored = file ? await storeInboundFile(ctx, { convId: identity.convId, subjectId: doc.subjectId,
      bytes: new Uint8Array(await file.arrayBuffer()), mimeType: file.type }) : { kind: 'text' as const, file: null };
    const result = await withSimUploadCleanup(stored.file?.fileId, () => runFunnelTurn({ ...ctx, nowMs }, { ...identity, transport: 'sim', synthetic: flag(body.synthetic),
      sim: { staffUid: op.uid, label }, input: { kind: 'inbound', adLead: doc.seq === 0 && flag(body.adLead),
        message: { ...stored, id, atMs: nowMs, text } } }), async fileId => {
      const { purgeUnownedSimUpload } = await import('@/lib/sanad/funnel/sim-api');
      await purgeUnownedSimUpload(ctx, { convId: identity.convId, inboundId: id, fileId });
    });
    return NextResponse.json({ status: result.status, replies: result.status === 'ok' ? simReplyView(result.replies) : [],
      stage: result.status === 'ok' ? result.state.stage : doc.state.stage, owner: result.status === 'ok' ? result.state.owner : doc.state.owner });
  } catch (error) {
    const { simKnownError } = await import('@/lib/sanad/funnel/sim-api');
    const known = simKnownError(error); if (known) return known;
    sanadLog.error('sim', 'turn failed');
    return NextResponse.json({ error: 'sim_failed' }, { status: 500 });
  }
}
