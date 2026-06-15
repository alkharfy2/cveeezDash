// TEMPORARY diagnostic for the CTWA business_messaging dataset issue.
// Identifies which dataset is actually WABA-linked (so business_messaging events
// are accepted) vs the misconfigured WHATSAPP_DATASET_ID. Read-only except for an
// explicit, opt-in test-post. account/dataset ids are not secrets; tokens are not
// returned. Remove after the correct WHATSAPP_DATASET_ID is set.

const GRAPH = 'https://graph.facebook.com';
const V = 'v25.0';

async function gget(path: string, token: string): Promise<unknown> {
  try {
    const sep = path.includes('?') ? '&' : '?';
    const r = await fetch(`${GRAPH}/${V}/${path}${sep}access_token=${encodeURIComponent(token)}`);
    return await r.json();
  } catch (e) {
    return { error: { message: e instanceof Error ? e.message : 'request failed' } };
  }
}

export interface CtwaDiagOpts {
  businessId?: string;       // defaults to the cveeez.eg business
  testDatasetId?: string;    // if doTestPost, POST a business_messaging event here
  doTestPost?: boolean;
  testEventCode?: string;    // Events Manager Test Events code (optional)
}

export async function ctwaDatasetDiagnostic(opts: CtwaDiagOpts = {}): Promise<Record<string, unknown>> {
  const CAPI = process.env.CAPI_ACCESS_TOKEN;
  const FB = process.env.FACEBOOK_ACCESS_TOKEN;
  const datasetId = process.env.WHATSAPP_DATASET_ID;
  const wabaId = process.env.WHATSAPP_BUSINESS_ACCOUNT_ID;
  const pixelId = process.env.META_PIXEL_ID;
  const businessId = opts.businessId || '935739434647192';

  const out: Record<string, unknown> = {
    env: {
      META_PIXEL_ID: pixelId || null,
      WHATSAPP_DATASET_ID: datasetId || null,
      WHATSAPP_BUSINESS_ACCOUNT_ID: wabaId || null,
      hasCapiToken: !!CAPI,
      hasFbToken: !!FB,
      capiSameAsFb: !!CAPI && !!FB && CAPI === FB,
    },
  };
  if (!CAPI) { out.error = 'CAPI_ACCESS_TOKEN missing'; return out; }

  // 1) CAPI token identity + scopes (does it have whatsapp_business_management?)
  const dbg = (await gget(`debug_token?input_token=${encodeURIComponent(CAPI)}`, CAPI)) as { data?: Record<string, unknown> };
  const d = dbg?.data || {};
  out.capiToken = {
    is_valid: d.is_valid, type: d.type, app_id: d.app_id, application: d.application,
    scopes: d.scopes,
  };

  // 2) All datasets owned by the business (need a token with business_management → FB token)
  const enumToken = FB || CAPI;
  out.owned_data_sources = await gget(`${businessId}/owned_data_sources?fields=id,name&limit=100`, enumToken);
  out.adspixels = await gget(`${businessId}/adspixels?fields=id,name&limit=100`, enumToken);

  // 3) WABA info + its connected page (the page whose dataset receives CTWA events)
  if (wabaId) {
    out.waba = await gget(`${wabaId}?fields=id,name,owner_business_info,on_behalf_of_business_info`, enumToken);
    // try common edges that expose the connected page / dataset
    out.waba_subscribed_apps = await gget(`${wabaId}/subscribed_apps`, enumToken);
  }

  // 4) Reachability of current dataset + pixel via the CAPI token (the one that posts events)
  if (datasetId) out.currentDataset_viaCapi = await gget(`${datasetId}?fields=id,name,owner_business`, CAPI);
  if (pixelId) out.pixel_viaCapi = await gget(`${pixelId}?fields=id,name,owner_business`, CAPI);

  // 5) Optional: prove a candidate dataset ACCEPTS business_messaging (events_received:1)
  if (opts.doTestPost && opts.testDatasetId) {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const body: any = {
      data: [{
        event_name: 'Lead', // non-Purchase → won't pollute Purchase optimization
        event_time: Math.floor(Date.now() / 1000),
        action_source: 'business_messaging',
        messaging_channel: 'whatsapp',
        event_id: 'ctwa_diag_probe',
        user_data: { whatsapp_business_account_id: wabaId, ctwa_clid: 'ARAozzdiagnosticprobe' },
      }],
    };
    if (opts.testEventCode) body.test_event_code = opts.testEventCode;
    try {
      const r = await fetch(`${GRAPH}/${V}/${opts.testDatasetId}/events`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${CAPI}` },
        body: JSON.stringify(body),
      });
      out.testPost = { datasetId: opts.testDatasetId, httpStatus: r.status, result: await r.json() };
    } catch (e) {
      out.testPost = { datasetId: opts.testDatasetId, error: e instanceof Error ? e.message : 'request failed' };
    }
  }

  return out;
}
