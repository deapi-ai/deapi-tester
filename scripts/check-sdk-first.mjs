#!/usr/bin/env node
// Self-check: the balance and job-status routes are SDK-FIRST. Their UI payload
// and history fields must come from the SDK's typed values / errors, so they
// must be right even when the traffic recorder captures nothing. Runs the route
// cores (src/lib/route-core.ts) against a stubbed fetch: no network, no storage.
//
//   node scripts/check-sdk-first.mjs
import assert from 'node:assert/strict';
import { register } from 'node:module';
import { pathToFileURL } from 'node:url';

register(pathToFileURL('scripts/ts-hooks.mjs').href);

const { DeapiClient } = await import('@deapi/sdk');
const { TrafficRecorder } = await import(pathToFileURL('src/lib/deapi-sdk.ts').href);
const { balanceCore, jobStatusCore } = await import(pathToFileURL('src/lib/route-core.ts').href);
const { sendViaSdk } = await import(pathToFileURL('src/lib/proxy-sdk.ts').href);
const { sdkBinding } = await import(pathToFileURL('src/lib/sdk-dispatch.ts').href);
const { modelsCore } = await import(pathToFileURL('src/lib/results-core.ts').href);
const { buildFilteredValues, buildProxyRequest, appendFiles } = await import(pathToFileURL('src/lib/form-payload.ts').href);
const { isParamVisible, getModelInfoParts, getEffectiveParam, withModelDefaultValues, withModelDefaultDisabled } = await import(pathToFileURL('src/lib/model-params.ts').href);
const { getEndpointById } = await import(pathToFileURL('src/lib/endpoint-registry.ts').href);

const json = (status, body) =>
  new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });

// Canned API answers by path.
const API = {
  '/api/v2/account/balance': () => json(200, { data: { balance: 12.5 } }),
  '/api/v2/jobs/req-done': () =>
    json(200, {
      data: {
        status: 'done',
        progress: 100,
        result_url: 'https://example.com/result.png',
        price: { amount: 0.0037, is_estimated: false },
        prompt_boosted: true,
        prompt_boost: { prompt: 'boosted', prompt_original: 'original' },
      },
    }),
  '/api/v2/jobs/req-failed': () =>
    json(200, { data: { status: 'error', error_code: 'WORKER_ERROR', error_reason: 'GPU fell over' } }),
  '/api/v2/jobs/req-queued': () => json(200, { data: { status: 'pending', progress: 0 } }),
  '/api/v2/jobs/req-missing': () => json(404, { message: 'No query results' }),
  '/api/v2/audio/speech/price': () =>
    json(422, {
      message: 'The instruct field is required for voice_design mode.',
      errors: { instruct: ['The instruct field is required for voice_design mode.'] },
    }),
};

function session({ record, unauthorized = false }) {
  const fetch = async (input) => {
    const path = new URL(typeof input === 'string' ? input : input.url).pathname;
    if (unauthorized) return json(401, { message: 'Unauthenticated.' });
    const answer = API[path];
    return answer ? answer() : json(404, { message: `no stub for ${path}` });
  };
  const recorder = new TrafficRecorder(undefined, record);
  const client = new DeapiClient({ apiKey: 'not-a-real-key', baseUrl: 'https://example.com', fetch: recorder.fetch, maxRetries: 0, fillModelDefaults: false });
  // The recorder wraps the stub: point its passthrough at the stub too.
  globalThis.fetch = fetch;
  return { client, recorder };
}

let checks = 0;
const check = async (name, fn) => {
  await fn();
  checks += 1;
  console.log(`ok  ${name}`);
};

for (const record of [false, true]) {
  const tag = record ? 'recorded' : 'NOT recorded';

  await check(`sdk balance (${tag})`, async () => {
    const s = session({ record });
    const r = await balanceCore(s, 'sdk');
    assert.equal(r.status, 200);
    assert.equal(r.body.balance, 12.5); // the SDK's Balance, not the raw envelope
    assert.equal(r.history.status, 'completed');
    assert.equal(r.history.costCredits, 12.5);
    assert.equal(s.recorder.exchanges.length, record ? 1 : 0);
  });

  await check(`sdk balance 401 (${tag})`, async () => {
    const r = await balanceCore(session({ record, unauthorized: true }), 'sdk');
    assert.equal(r.status, 401);
    assert.equal(r.body.error, 'Unauthenticated.');
    assert.equal(r.history.status, 'failed');
  });

  await check(`sdk job done (${tag})`, async () => {
    const r = await jobStatusCore(session({ record }), 'req-done', 'sdk');
    assert.equal(r.status, 200);
    assert.equal(r.body.data.status, 'done');
    assert.equal(r.body.data.progress, 100);
    assert.equal(r.update.status, 'completed');
    assert.equal(r.update.resultUrl, 'https://example.com/result.png');
    assert.deepEqual(r.update.finalPrice, { amount: 0.0037, isEstimated: false });
    assert.equal(r.update.promptBoosted, true);
    assert.equal(r.update.promptBoost.prompt, 'boosted');
    assert.equal(r.update.promptBoost.promptOriginal, 'original');
  });

  await check(`sdk job failed (${tag})`, async () => {
    const r = await jobStatusCore(session({ record }), 'req-failed', 'sdk');
    assert.equal(r.update.status, 'failed');
    assert.equal(r.update.error, 'GPU fell over');
  });

  await check(`sdk job queued (${tag})`, async () => {
    const r = await jobStatusCore(session({ record }), 'req-queued', 'sdk');
    assert.equal(r.update.status, 'pending');
  });

  await check(`sdk job 404 (${tag})`, async () => {
    const r = await jobStatusCore(session({ record }), 'req-missing', 'sdk');
    assert.equal(r.status, 404);
    assert.equal(r.body.message, 'No query results');
    assert.equal(r.update, undefined);
  });

  await check(`raw balance (${tag})`, async () => {
    const r = await balanceCore(session({ record }), 'raw');
    assert.equal(r.status, 200);
    assert.equal(r.body.data.balance, 12.5); // raw envelope as sent
    assert.equal(r.history.costCredits, 12.5);
  });

  await check(`raw job done (${tag})`, async () => {
    const r = await jobStatusCore(session({ record }), 'req-done', 'raw');
    assert.equal(r.body.data.status, 'done');
    assert.equal(r.update.status, 'completed');
    assert.equal(r.update.resultUrl, 'https://example.com/result.png');
  });

  await check(`raw job 404 (${tag})`, async () => {
    const r = await jobStatusCore(session({ record }), 'req-missing', 'raw');
    assert.equal(r.status, 404);
  });
}

// ── Proxy error classification (sendViaSdk) ──
const tts = getEndpointById('txt2audio');
const ttsInput = { endpoint: tts, params: { model: 'Qwen3_TTS', text: 'hello', mode: 'voice_design', lang: 'English' }, pathParams: {}, files: [] };
const fakeBinding = (method, call) => ({ method, call });

for (const record of [false, true]) {
  const tag = record ? 'recorded' : 'NOT recorded';

  await check(`API 422 is an API error, not a local rejection (${tag})`, async () => {
    const r = await sendViaSdk(session({ record }), sdkBinding('txt2audio', 'price'), ttsInput, '/audio/speech/price', 'price', false);
    assert.ok(r.outcome, 'outcome present (the request was sent)');
    assert.equal(r.outcome.ok, false);
    assert.equal(r.outcome.status, 422); // never 502
    assert.equal(r.outcome.error, 'The instruct field is required for voice_design mode.');
    assert.equal(r.sdk.error.local, false);
    assert.equal(r.sdk.error.className, 'ValidationError');
    assert.equal(r.sdk.error.statusCode, 422);
    assert.deepEqual(r.sdk.error.errors, { instruct: ['The instruct field is required for voice_design mode.'] });
  });

  await check(`HTTP error from another SDK copy (not instanceof) keeps its status (${tag})`, async () => {
    const foreign = Object.assign(new Error('The selected model does not exist. (and 2 more errors)'), {
      name: 'ValidationError',
      statusCode: 422,
      body: { message: 'The selected model does not exist. (and 2 more errors)' },
      errors: { model: ['The selected model does not exist.'] },
    });
    const binding = fakeBinding('client.audio.synthesizePrice', async () => {
      throw foreign;
    });
    const r = await sendViaSdk(session({ record }), binding, ttsInput, '/audio/speech/price', 'price', false);
    assert.equal(r.outcome.status, 422);
    assert.equal(r.outcome.error, 'The selected model does not exist. (and 2 more errors)');
    assert.equal(r.sdk.error.local, false);
    assert.equal(r.sdk.error.className, 'ValidationError');
  });

  await check(`local SDK validation is "rejected before sending" (${tag})`, async () => {
    const img2img = getEndpointById('img2img');
    const png = new Uint8Array([1, 2, 3]);
    const input = {
      endpoint: img2img,
      params: { prompt: 'x', model: 'm' },
      pathParams: {},
      files: [
        { field: 'image', file: new File([png], 'a.png', { type: 'image/png' }) },
        { field: 'images[]', file: new File([png], 'b.png', { type: 'image/png' }) },
      ],
    };
    const s = session({ record });
    const r = await sendViaSdk(s, sdkBinding('img2img', 'price'), input, '/images/edits/price', 'price', false);
    assert.equal(r.outcome, undefined);
    assert.equal(r.sdk.error.local, true);
    assert.match(r.sdk.error.message, /either 'image' or 'images'/);
    assert.equal(s.recorder.exchanges.length, 0);
  });

  await check(`an error without a message never reads "unknown error" (${tag})`, async () => {
    const binding = fakeBinding('client.images.generate', async () => {
      throw new TypeError('');
    });
    const r = await sendViaSdk(session({ record }), binding, ttsInput, '/images/generations', 'submit', false);
    assert.equal(r.sdk.error.local, true);
    assert.equal(r.sdk.error.message, 'TypeError');
  });
}

// ── Request engine: server and browser runtime give the same answers ──
// The /api/proxy flow (lib/request-engine) runs on the server ("SDK runs on:
// server") and in the page ("browser", lib/browser-sdk). Same inputs must give
// the same status, body, history row, inspector data and error classification;
// only `sdk.runtime` differs. The server records through ServerTrafficRecorder
// (AsyncLocalStorage), the page through the plain TrafficRecorder.
const { ServerTrafficRecorder } = await import(pathToFileURL('src/lib/deapi-sdk.ts').href);
const { runProxyRequest, proxyInputFromJson, proxyInputFromFormData } = await import(
  pathToFileURL('src/lib/request-engine.ts').href
);

// GET /websocket answers with the account's realtime Client ID: it must never
// be recorded or returned in clear (***+last 4; channel private-client.***).
const WS_ID = '0f1e2d3c-4b5a-6978-8796-a5b4c3d2e1f0';
const websocketAnswer = () =>
  json(200, {
    data: {
      client_id: WS_ID,
      channel: `private-client.${WS_ID}`,
      event: 'request.status.updated',
      auth_endpoint: 'https://example.com/broadcasting/auth',
      connection: { protocol: 'pusher', key: 'app-key', host: 'ws.example.com', port: 443, tls: true },
    },
  });

Object.assign(API, {
  '/api/v2/websocket': websocketAnswer,
  '/api/v2/images/generations/price': () => json(200, { data: { price: 0.0042 } }),
  '/api/v2/images/generations': () => json(200, { data: { request_id: 'req-123' } }),
  '/api/v2/images/background-removals/price': () => json(200, { data: { price: 0.001 } }),
});

function engineSession(runtime) {
  const recorder = runtime === 'server' ? new ServerTrafficRecorder() : new TrafficRecorder();
  const client = new DeapiClient({ apiKey: 'not-a-real-key', baseUrl: 'https://example.com', fetch: recorder.fetch, maxRetries: 0, fillModelDefaults: false });
  return { client, recorder };
}

function memoryStore() {
  const jobs = new Map();
  let n = 0;
  return {
    jobs,
    generateJobId: () => `job-${++n}`,
    addJob: async (job) => void jobs.set(job.id, structuredClone(job)),
    updateJob: async (id, update) => {
      if (!jobs.has(id)) return false;
      jobs.set(id, { ...jobs.get(id), ...structuredClone(update) });
      return true;
    },
    saveUploads: async (entries) => entries.map(({ field, file }) => ({ field, name: file.name, size: file.size })),
  };
}

const WEBHOOK_SECRET = 'placeholder-webhook-secret-abcdefghijklmnop';
const png = () => new File([new Uint8Array([137, 80, 78, 71])], 'a.png', { type: 'image/png' });
const CASES = {
  'JSON submit (webhook secret masked)': () =>
    proxyInputFromJson({
      _endpointId: 'txt2img',
      prompt: 'a lighthouse',
      model: 'm',
      width: 512,
      height: 512,
      steps: 4,
      seed: 1,
      webhook_url: 'https://example.com/hook',
      webhook_secret: WEBHOOK_SECRET,
    }),
  'JSON price check': () =>
    proxyInputFromJson({ _endpointId: 'txt2img', _priceCalc: true, prompt: 'a lighthouse', model: 'm', width: 512, height: 512, steps: 4 }),
  'multipart price check with a file': () => {
    const form = new FormData();
    form.append('_endpointId', 'img-rmbg');
    form.append('_priceCalc', 'true');
    form.append('model', 'm');
    form.append('image', png());
    return proxyInputFromFormData(form);
  },
  'local SDK validation (nothing sent)': () => {
    const form = new FormData();
    form.append('_endpointId', 'img2img');
    form.append('_priceCalc', 'true');
    form.append('prompt', 'x');
    form.append('model', 'm');
    form.append('image', png());
    form.append('images[]', png());
    return proxyInputFromFormData(form);
  },
  'API 422 (sent, refused by the API)': () =>
    proxyInputFromJson({ _endpointId: 'txt2audio', _priceCalc: true, model: 'Qwen3_TTS', text: 'hello', mode: 'voice_design', lang: 'English' }),
  'unknown endpoint': () => proxyInputFromJson({ _endpointId: 'nope' }),
  'WebSocket Config (Client ID masked)': () => proxyInputFromJson({ _endpointId: 'websocket-config' }),
};

async function runEngine(runtime, makeInput) {
  const store = memoryStore();
  const result = await runProxyRequest(
    makeInput(),
    { apiUrl: 'https://example.com/api/v2', apiToken: 'not-a-real-key', apiTransport: 'sdk', sdkFillModelDefaults: false, runtime },
    store,
    () => engineSession(runtime)
  );
  return { result, jobs: [...store.jobs.values()] };
}

// Volatile fields and the one intended difference (sdk.runtime) removed.
function normalize(value) {
  return JSON.parse(
    JSON.stringify(value, (key, v) => (['createdAt', 'completedAt', 'runtime'].includes(key) ? undefined : v))
  );
}

for (const [name, makeInput] of Object.entries(CASES)) {
  await check(`engine parity: ${name}`, async () => {
    const server = await runEngine('server', makeInput);
    const browser = await runEngine('browser', makeInput);
    assert.deepEqual(normalize(browser), normalize(server));
    for (const [runtime, run] of [['server', server], ['browser', browser]]) {
      const sdk = run.result.body.sdk;
      if (sdk) assert.equal(sdk.runtime, runtime);
      for (const job of run.jobs) {
        if (job.sdk) assert.equal(job.sdk.runtime, runtime);
        const text = JSON.stringify(job) + JSON.stringify(run.result.body);
        assert.ok(!text.includes(WEBHOOK_SECRET), 'webhook secret stored or returned in clear');
        assert.ok(!text.includes('not-a-real-key'), 'API key stored or returned');
        assert.ok(!text.includes(WS_ID), 'realtime Client ID stored or returned in clear');
      }
    }
  });
}

await check('engine: submit is accepted, auth and webhook secret masked', async () => {
  const { result, jobs } = await runEngine('browser', CASES['JSON submit (webhook secret masked)']);
  assert.equal(result.status, 200);
  assert.equal(result.body.requestId, 'req-123');
  assert.equal(jobs[0].status, 'pending');
  assert.equal(jobs[0].costCredits, 0.0042); // the estimate
  const headers = Object.fromEntries(Object.entries(jobs[0].rawRequest.headers).map(([k, v]) => [k.toLowerCase(), v]));
  assert.equal(headers.authorization, 'Bearer ***');
  assert.equal(jobs[0].params.webhook_secret, `***${WEBHOOK_SECRET.slice(-4)}`);
  assert.equal(jobs[0].rawRequest.body.webhook_secret, `***${WEBHOOK_SECRET.slice(-4)}`);
});

await check('engine: price checks complete with their quote', async () => {
  for (const [name, amount] of [['JSON price check', 0.0042], ['multipart price check with a file', 0.001]]) {
    const { result, jobs } = await runEngine('browser', CASES[name]);
    assert.equal(result.status, 200, name);
    assert.equal(jobs[0].status, 'completed', name);
    assert.equal(jobs[0].isPriceCheck, true, name);
    assert.deepEqual(jobs[0].finalPrice, { amount, isEstimated: false }, name);
  }
  const { jobs } = await runEngine('browser', CASES['multipart price check with a file']);
  assert.equal(jobs[0].rawRequest.body._type, 'multipart/form-data');
  assert.match(String(jobs[0].rawRequest.body.image), /^\[File: a\.png/);
  assert.equal(jobs[0].uploadedFiles.length, 1);
});

await check('engine: local SDK validation is a 400 "rejected before sending"', async () => {
  const { result, jobs } = await runEngine('browser', CASES['local SDK validation (nothing sent)']);
  assert.equal(result.status, 400);
  assert.match(result.body.error, /^SDK rejected the request before sending: /);
  assert.equal(result.body.sdk.error.local, true);
  assert.equal(result.body.rawResponse, null);
  assert.ok(result.body.rawRequest.body._not_sent);
  assert.equal(jobs[0].status, 'failed');
});

await check('engine: WebSocket Config is recorded and answered with the Client ID masked', async () => {
  for (const runtime of ['server', 'browser']) {
    const { result, jobs } = await runEngine(runtime, CASES['WebSocket Config (Client ID masked)']);
    assert.equal(result.status, 200, runtime);
    assert.equal(result.body.sdk.method, 'client.websocketConfig');
    for (const raw of [result.body.rawResponse, jobs[0].rawResponse]) {
      assert.equal(raw.data.client_id, `***${WS_ID.slice(-4)}`, runtime);
      assert.equal(raw.data.channel, 'private-client.***', runtime);
      assert.equal(raw.data.connection.host, 'ws.example.com'); // the rest stays as sent
    }
  }
  // Nothing recorded: the proxy reports the SDK's value, masked the same way.
  const r = await sendViaSdk(session({ record: false }), sdkBinding('websocket-config', 'submit'), { endpoint: getEndpointById('websocket-config'), params: {}, pathParams: {}, files: [] }, '/websocket', 'submit', false);
  assert.ok(!JSON.stringify(r.outcome.rawResponse).includes(WS_ID), 'Client ID in the SDK-value fallback');
  assert.equal(r.value.client_id, WS_ID); // the SDK itself got the real value
});

await check('masking: raw text keeps its form, ids masked everywhere', async () => {
  const { maskRealtimeIds } = await import(pathToFileURL('src/lib/sdk-traffic.ts').href);
  const text = `{"client_id": "${WS_ID}", "channel":"private-client.${WS_ID}", "note":"id ${WS_ID}", "count": 12345678}`;
  const masked = maskRealtimeIds(text);
  assert.equal(masked, `{"client_id": "***${WS_ID.slice(-4)}", "channel":"private-client.***", "note":"id ***${WS_ID.slice(-4)}", "count": 12345678}`);
  assert.equal(maskRealtimeIds('{"client_id":42}'), '{"client_id":"***"}'); // a short id is never shown
  assert.equal(maskRealtimeIds('channel_name=private-client.abc-123&socket_id=1.2'), 'channel_name=private-client.***&socket_id=1.2');
  assert.equal(maskRealtimeIds(masked), masked); // idempotent
});

await check('history writes from the page are masked again (token, webhook secret, Client ID)', async () => {
  const { sanitizeJobWrite } = await import(pathToFileURL('src/lib/history-sanitize.ts').href);
  const clean = sanitizeJobWrite({
    params: { webhook_secret: WEBHOOK_SECRET },
    rawRequest: { method: 'POST', url: 'https://example.com/broadcasting/auth', headers: { Authorization: 'Bearer not-a-real-key' }, body: { channel_name: `private-client.${WS_ID}` } },
    rawResponse: { data: { client_id: WS_ID, channel: `private-client.${WS_ID}` } },
  });
  const text = JSON.stringify(clean);
  for (const secret of [WS_ID, WEBHOOK_SECRET, 'not-a-real-key']) assert.ok(!text.includes(secret), 'stored in clear');
  assert.equal(clean.rawResponse.data.client_id, `***${WS_ID.slice(-4)}`);
  assert.equal(clean.rawRequest.body.channel_name, 'private-client.***');
});

await check('engine: an API error keeps its status and is not local', async () => {
  const { result, jobs } = await runEngine('browser', CASES['API 422 (sent, refused by the API)']);
  assert.equal(result.status, 422);
  assert.equal(result.body.sdk.error.local, false);
  assert.equal(result.body.sdk.error.statusCode, 422);
  assert.equal(jobs[0].status, 'failed');
});

// ── Realtime: the SDK discovers, the profile only overrides ──
// A profile without WebSocket fields is NOT disabled: client.realtime() gets no
// client id and no options, and the SDK discovers everything (GET /websocket).
// Only the values a profile sets are passed, and wsEnabled: false turns it off.
const { realtimeSettingsOf, realtimeArgsOf } = await import(pathToFileURL('src/lib/realtime-config.ts').href);
const { websocketConfigCore } = await import(pathToFileURL('src/lib/websocket-discovery.ts').href);
const argsFor = (profile) => {
  const resolved = realtimeSettingsOf({ apiUrl: 'https://api.example.com/api/v2', ...profile });
  return 'disabled' in resolved ? resolved : realtimeArgsOf(resolved.settings);
};

await check('realtime: a profile without WebSocket fields uses discovery', async () => {
  for (const profile of [{}, { wsEnabled: true, wsClientId: '', wsKey: '', wsHost: '', wsAuthUrl: '', wsPort: 443, wsForceTLS: true }]) {
    const args = argsFor(profile);
    assert.ok(!('disabled' in args), 'not disabled');
    assert.equal(args.clientId, undefined);
    assert.deepEqual(args.options, {});
  }
});

await check('realtime: only the overrides a profile sets are passed', async () => {
  assert.deepEqual(argsFor({ wsClientId: ' 42 ' }), { clientId: '42', options: {} });
  assert.deepEqual(argsFor({ wsKey: 'app-key' }), { clientId: undefined, options: { appKey: 'app-key' } });
  assert.deepEqual(argsFor({ wsHost: 'ws.example.com', wsPort: 6001, wsForceTLS: false }).options, { wsUrl: 'ws://ws.example.com:6001' });
  assert.deepEqual(argsFor({ wsAuthUrl: 'https://example.com/auth' }).options, { authUrl: 'https://example.com/auth' });
  // A profile URL without /api/v2 keeps its auth path at the API origin.
  const legacy = realtimeSettingsOf({ apiUrl: 'https://legacy.example.com' });
  assert.deepEqual(realtimeArgsOf(legacy.settings).options, { authUrl: 'https://legacy.example.com/broadcasting/auth' });
});

await check('realtime: wsEnabled false disables', async () => {
  assert.ok('disabled' in argsFor({ wsEnabled: false, wsClientId: '42' }));
});

await check('websocket-config: discovered settings with the Client ID masked', async () => {
  const id = WS_ID;
  const r = await websocketConfigCore(session({ record: true }));
  assert.equal(r.status, 200);
  const d = r.body.discovered;
  assert.equal(d.clientId, `***${id.slice(-4)}`);
  assert.equal(d.channel, 'private-client.{client_id}');
  assert.equal(d.url, 'wss://ws.example.com');
  assert.equal(d.appKey, 'app-key');
  assert.ok(!JSON.stringify(r.body).includes(id), 'Client ID in clear');
  delete API['/api/v2/websocket'];
  const missing = await websocketConfigCore(session({ record: true }));
  assert.equal(missing.status, 404); // an API error keeps its status
});

// ── @deapi/sdk 0.2.0: error text, ids, typed web / sync / chat ──
const { apiErrorText } = await import(pathToFileURL('src/lib/sdk-traffic.ts').href);
const { formatProgress } = await import(pathToFileURL('src/lib/format-utils.ts').href);

await check('error text: every field error, not only the first', async () => {
  const text = apiErrorText({
    status: 422,
    body: { message: 'The width field is required. (and 1 more error)', errors: { width: ['The width field is required.'], height: ['The height field is required.'] } },
  });
  assert.equal(text, 'The width field is required. (and 1 more error) [width: The width field is required.; height: The height field is required.]');
  // One error that the message already states: unchanged.
  assert.equal(apiErrorText({ status: 422, body: { message: 'Bad.', errors: { x: ['Bad.'] } } }), 'Bad.');
});

await check('error text: 429 says when to retry (SDK retryAfter or Retry-After header)', async () => {
  assert.equal(
    apiErrorText({ status: 429, body: { message: 'Too Many Attempts.' }, retryAfter: 37.2 }),
    'Rate limited (HTTP 429): Too Many Attempts. Retry in 38 s.'
  );
  assert.equal(
    apiErrorText({ status: 429, body: { message: 'Slow down' }, headers: { 'Retry-After': '120' } }),
    'Rate limited (HTTP 429): Slow down. Retry in 120 s.'
  );
  assert.equal(apiErrorText({ status: 429, body: {} }), 'Rate limited (HTTP 429): HTTP 429. Retry later.');
});

await check('error text: 410 model_retired shows the replacement', async () => {
  const body = { message: 'The model OldModel was retired on 2026-11-01.', code: 'model_retired', retired_at: '2026-11-01', replacement: 'NewModel' };
  assert.equal(apiErrorText({ status: 410, body }), 'The model OldModel was retired on 2026-11-01. Replacement model: NewModel.');
  assert.equal(apiErrorText({ status: 410, body: { ...body, replacement: null } }), 'The model OldModel was retired on 2026-11-01. There is no replacement model.');
  assert.equal(apiErrorText({ status: 410, body: { message: 'Gone' } }), 'Gone'); // another 410
  // The API's message already names it: not repeated.
  const named = 'Model OldModel has been retired. Use NewModel instead.';
  assert.equal(apiErrorText({ status: 410, body: { ...body, message: named } }), named);
});

Object.assign(API, {
  '/api/v2/images/generations/price': () =>
    new Response(JSON.stringify({ message: 'Too Many Attempts.' }), {
      status: 429,
      headers: { 'Content-Type': 'application/json', 'Retry-After': '600' },
    }),
  '/api/v2/audio/transcriptions/price': () =>
    json(410, { message: 'The model OldAsr is retired.', code: 'model_retired', retired_at: '2026-11-01', replacement: 'NewAsr' }),
});

await check('engine: a 429 (Retry-After over maxRetryAfter) is answered at once with the wait', async () => {
  for (const transport of ['sdk', 'raw']) {
    const store = memoryStore();
    const { status, body } = await runProxyRequest(
      CASES['JSON price check'](),
      { apiUrl: 'https://example.com/api/v2', apiToken: 'not-a-real-key', apiTransport: transport, sdkFillModelDefaults: false, runtime: 'server' },
      store,
      () => engineSession('server')
    );
    assert.equal(status, 429, transport);
    assert.equal(body.error, 'Rate limited (HTTP 429): Too Many Attempts. Retry in 600 s.', transport);
    if (transport === 'sdk') assert.equal(body.sdk.error.className, 'RateLimitError');
  }
});

await check('engine: a retired model (410) names its replacement', async () => {
  for (const transport of ['sdk', 'raw']) {
    const { status, body } = await runProxyRequest(
      proxyInputFromJson({ _endpointId: 'aud2txt', _priceCalc: true, source_url: 'https://example.com/a.mp3', model: 'OldAsr' }),
      { apiUrl: 'https://example.com/api/v2', apiToken: 'not-a-real-key', apiTransport: transport, sdkFillModelDefaults: false, runtime: 'server' },
      memoryStore(),
      () => engineSession('server')
    );
    assert.equal(status, 410, transport);
    assert.equal(body.error, 'The model OldAsr is retired. Replacement model: NewAsr.', transport);
  }
});

await check('ids: a request id the SDK refuses is a 400, nothing sent (both transports)', async () => {
  for (const transport of ['sdk', 'raw']) {
    const s = session({ record: true });
    const r = await jobStatusCore(s, '../account/balance', transport);
    assert.equal(r.status, 400, transport);
    assert.match(r.body.error, /^Invalid request id: /, transport);
    assert.equal(s.recorder.exchanges.length, 0, transport);

    const store = memoryStore();
    const e = await runProxyRequest(
      proxyInputFromJson({ _endpointId: 'request-status', request_id: '..' }),
      { apiUrl: 'https://example.com/api/v2', apiToken: 'not-a-real-key', apiTransport: transport, sdkFillModelDefaults: false, runtime: 'server' },
      store,
      () => engineSession('server')
    );
    assert.equal(e.status, 400, transport);
    assert.match(e.body.error, /^SDK rejected the request before sending: /, transport);
    assert.equal(e.body.sdk.error.local, true, transport);
    assert.equal([...store.jobs.values()][0].status, 'failed', transport);
  }
});

await check('progress: a status without progress is null (no 0 %)', async () => {
  const r = await jobStatusCore(session({ record: false }), 'req-failed', 'sdk');
  assert.equal(r.body.data.progress, null);
  assert.equal(formatProgress(null), null);
  assert.equal(formatProgress(undefined), null);
  assert.equal(formatProgress(42.4), 42);
});

// Typed web / sync transcription / chat (OpenAI-compatible): what reaches the wire.
Object.assign(API, {
  '/api/v2/web/contents': () => json(200, { request_id: 'w-1', cost: 0.002, results: [{ url: 'https://example.com', status: 'ok', text: 'hi' }] }),
  '/api/v2/audio/transcriptions/sync': () => json(200, { request_id: 's-1', transcription: 'hello', duration: 1.2, price: 0.0001 }),
  '/v1/chat/completions': () =>
    new Response(JSON.stringify({ id: 'c1', object: 'chat.completion', choices: [{ index: 0, message: { role: 'assistant', content: 'Hi' }, finish_reason: 'stop' }], usage: { prompt_tokens: 3, completion_tokens: 1, total_tokens: 4, cost: 0.00001 } }), {
      status: 200,
      headers: { 'Content-Type': 'application/json', 'X-DeAPI-Cost': '0.00001' },
    }),
});

// Built like the app's sessions: `apiUrl` (the OAI URL for raw OAI calls) and
// `oaiUrl` (the client's oaiBaseUrl for client.chat).
const { resolveSdkBase } = await import(pathToFileURL('src/lib/sdk-traffic.ts').href);
function oaiSession({ apiUrl, oaiUrl } = {}) {
  const { baseUrl, rewriteUrl } = resolveSdkBase(apiUrl ?? 'https://example.com/api/v2');
  const recorder = new ServerTrafficRecorder(rewriteUrl);
  const client = new DeapiClient({ apiKey: 'not-a-real-key', baseUrl, oaiBaseUrl: oaiUrl, fetch: recorder.fetch, maxRetries: 0, fillModelDefaults: false });
  return { client, recorder };
}
const oaiSettings = (transport) => ({ apiUrl: 'https://example.com/api/v2', apiToken: 'not-a-real-key', oaiUrl: 'https://example.com/v1', apiTransport: transport, sdkFillModelDefaults: false, runtime: 'server' });

await check('web: client.web.contents gets the built body as-is (text options kept)', async () => {
  const { body, status } = await runProxyRequest(
    proxyInputFromJson({ _endpointId: 'web-contents', urls: 'https://example.com', text: true, text_max_length: '100' }),
    oaiSettings('sdk'),
    memoryStore(),
    () => engineSession('server')
  );
  assert.equal(status, 200);
  assert.equal(body.sdk.method, 'client.web.contents');
  assert.deepEqual(body.rawRequest.body, { urls: ['https://example.com'], text: { max_length: 100 } });
});

await check('sync transcription: client.transcription.transcribeSync with the file', async () => {
  const form = new FormData();
  form.append('_endpointId', 'audiofile2txt-sync');
  form.append('model', 'SomeSyncModel');
  form.append('source_file', new File([new Uint8Array([1, 2])], 'a.wav', { type: 'audio/wav' }));
  const { body, status } = await runProxyRequest(proxyInputFromFormData(form), oaiSettings('sdk'), memoryStore(), () => engineSession('server'));
  assert.equal(status, 200);
  assert.equal(body.sdk.method, 'client.transcription.transcribeSync');
  assert.equal(body.rawRequest.body.model, 'SomeSyncModel');
});

await check('sync transcription: a 404 reads as "not available", without "limited availability"', async () => {
  API['/api/v2/audio/transcriptions/sync'] = () => json(404, { message: 'Not found.' });
  const form = new FormData();
  form.append('_endpointId', 'audiofile2txt-sync');
  form.append('model', 'SomeSyncModel');
  form.append('source_file', new File([new Uint8Array([1, 2])], 'a.wav', { type: 'audio/wav' }));
  const { body } = await runProxyRequest(proxyInputFromFormData(form), oaiSettings('sdk'), memoryStore(), () => engineSession('server'));
  assert.match(body.error, /Fast transcription is not available for this request/);
  assert.doesNotMatch(body.error, /limited availability/i);
});

await check('chat: client.chat.completions.create on the OAI URL, cost checked against the header', async () => {
  const { body, status } = await runProxyRequest(
    proxyInputFromJson({ _endpointId: 'oai-chat', model: 'small-model', message: 'hi', max_tokens: '8', reasoning_effort: '' }),
    oaiSettings('sdk'),
    memoryStore(),
    (options) => oaiSession(options)
  );
  assert.equal(status, 200);
  assert.equal(body.sdk.method, 'client.chat.completions.create');
  assert.equal(body.rawRequest.url, 'https://example.com/v1/chat/completions');
  assert.equal(body.rawRequest.body.reasoning_effort, undefined); // not selected = not sent
  assert.equal('stream' in body.rawRequest.body, false); // sent as built: no stream: false added
  assert.equal(body.sdk.addedFields, undefined);
  assert.equal(body.rawRequest.body.max_tokens, 8);
  assert.equal(body.rawResponse._tester.cost_check.result, 'match');
});

await check('chat: a stream through the SDK is read to its end, usage from the last chunk', async () => {
  const chunk = (o) => `data: ${JSON.stringify(o)}\n\n`;
  API['/v1/chat/completions'] = () =>
    new Response(
      chunk({ id: 'c2', object: 'chat.completion.chunk', choices: [{ index: 0, delta: { content: 'Hel' } }] }) +
        chunk({ id: 'c2', object: 'chat.completion.chunk', choices: [{ index: 0, delta: { content: 'lo' }, finish_reason: 'stop' }] }) +
        chunk({ id: 'c2', object: 'chat.completion.chunk', choices: [], usage: { prompt_tokens: 3, completion_tokens: 2, total_tokens: 5, cost: 0.00002 } }) +
        'data: [DONE]\n\n',
      { status: 200, headers: { 'Content-Type': 'text/event-stream' } }
    );
  const { body, status } = await runProxyRequest(
    proxyInputFromJson({ _endpointId: 'oai-chat', model: 'm', message: 'hi', stream: true }),
    oaiSettings('sdk'),
    memoryStore(),
    (options) => oaiSession(options)
  );
  assert.equal(status, 200);
  assert.equal(body.rawRequest.body.stream_options.include_usage, true);
  assert.equal(body.rawResponse._tester.content, 'Hello');
  assert.equal(body.rawResponse._tester.cost_check.result, 'stream_usage_cost');
});

await check('chat: a 400 from the API is shown in full (code and message)', async () => {
  API['/v1/chat/completions'] = () =>
    json(400, { error: { message: "Unsupported value: 'minimal'. Supported values: low, high, max.", type: 'invalid_request_error', param: 'reasoning_effort', code: 'unsupported_value' } });
  for (const transport of ['sdk', 'raw']) {
    const { body, status } = await runProxyRequest(
      proxyInputFromJson({ _endpointId: 'oai-chat', model: 'm', message: 'hi', reasoning_effort: 'minimal' }),
      oaiSettings(transport),
      memoryStore(),
      (options) => oaiSession(options)
    );
    assert.equal(status, 400, transport);
    assert.equal(body.error, "unsupported_value: Unsupported value: 'minimal'. Supported values: low, high, max.", transport);
  }
});

await check('registry: async / sync badges; fast transcription has no separate duration quote', async () => {
  const { executionKindOf } = await import(pathToFileURL('src/lib/constants.ts').href);
  const { ENDPOINTS } = await import(pathToFileURL('src/lib/endpoint-registry.ts').href);
  const kind = (id) => executionKindOf(getEndpointById(id));
  assert.equal(kind('txt2img'), 'async');
  for (const id of ['audiofile2txt-sync', 'web-search', 'web-contents', 'oai-chat', 'oai-transcriptions', 'prompt-enhancement']) {
    assert.equal(kind(id), 'sync', id);
  }
  for (const id of ['models', 'balance', 'keys-list', 'oai-models', 'vid2desc-price']) assert.equal(kind(id), null, id);
  const sync = getEndpointById('audiofile2txt-sync');
  assert.equal(sync.name, 'Audio File to Text'); // the badge says sync, not the name
  assert.equal(sync.hasPriceCalc, true); // Check Price quotes the clip
  assert.ok(!ENDPOINTS.some((e) => e.id === 'audiosync2txt-price'));
});

await check('registry: the chat form suggests no reasoning effort; sync transcription has no availability caveat', async () => {
  const chat = getEndpointById('oai-chat');
  assert.equal(chat.params.find((p) => p.name === 'reasoning_effort').default, undefined);
  const sync = getEndpointById('audiofile2txt-sync');
  assert.doesNotMatch(JSON.stringify(sync), /limited availability|beta/i);
  const secret = JSON.stringify(getEndpointById('txt2img').params.find((p) => p.name === 'webhook_secret'));
  assert.doesNotMatch(secret, /\d+\s*-\s*\d+ char/); // lengths are the API's
});

await check('masking: a short secret or Client ID is hidden completely, a long one shows its last 4', async () => {
  const { maskSecret, maskRealtimeIds, maskRealtimeIdsDeep } = await import(pathToFileURL('src/lib/sdk-traffic.ts').href);
  const { maskWebsocketConfig } = await import(pathToFileURL('src/lib/websocket-discovery.ts').href);
  assert.equal(maskSecret(''), '');
  assert.equal(maskSecret('42'), '***');
  assert.equal(maskSecret('123456789012345'), '***');
  assert.equal(maskSecret('1234567890123456'), '***3456');
  const short = maskWebsocketConfig({
    client_id: '42',
    channel: 'private-client.42',
    event: 'request.status.updated',
    auth_endpoint: null,
    connection: { protocol: 'pusher', key: 'k', host: 'ws.example.com', port: 443, tls: true, url: 'wss://ws.example.com' },
  });
  assert.equal(short.clientId, '***');
  assert.equal(short.channel, 'private-client.{client_id}');
  assert.equal(maskRealtimeIdsDeep({ data: { client_id: 42 } }).data.client_id, '***');
  assert.equal(maskRealtimeIds('{"client_id": "12", "channel": "private-client.12"}'), '{"client_id": "***", "channel": "private-client.***"}');
});

await check('websocket-config: an auth endpoint on another origin is shown as ignored', async () => {
  API['/api/v2/websocket'] = () =>
    json(200, {
      data: {
        client_id: WS_ID,
        channel: `private-client.${WS_ID}`,
        event: 'request.status.updated',
        auth_endpoint: 'https://elsewhere.example.net/broadcasting/auth',
        connection: { protocol: 'pusher', key: 'app-key', host: 'ws.example.com', port: 443, tls: true },
      },
    });
  const r = await websocketConfigCore(session({ record: true }));
  assert.equal(r.body.discovered.authEndpointIgnored, true);
  assert.equal(r.body.discovered.authEndpointUsed, 'https://example.com/broadcasting/auth');
  API['/api/v2/websocket'] = websocketAnswer;
  const same = await websocketConfigCore(session({ record: true }));
  assert.equal(same.body.discovered.authEndpointIgnored, false);
});

// txt2music: a model that turns a feature flag off must not get that field,
// in Execute or in Check Price (one builder serves both).
const MUSIC_FLAGS = ['bpm', 'keyscale', 'timesignature', 'vocal_language', 'reference_audio'];
const flagsModel = (on) => ({
  slug: 'm',
  name: 'm',
  inference_types: ['txt2music'],
  info: { features: Object.fromEntries(MUSIC_FLAGS.map((f) => ['supports_' + f, on])), defaults: {}, limits: {} },
});
function buildMusicRequest(model, priceCalc) {
  const ep = getEndpointById('txt2music');
  const { features, limits, defaults } = getModelInfoParts(model);
  const values = {
    caption: 'jazz', duration: 30, bpm: 120, keyscale: 'C major', timesignature: '4', vocal_language: 'en',
    // null = a disabled nullable field: buildFilteredValues would send its default
    lyrics: null,
  };
  const files = { reference_audio: new File([new Uint8Array(4)], 'ref.mp3', { type: 'audio/mpeg' }) };
  const isVisible = (p) => isParamVisible(p, values, features, limits);
  return buildProxyRequest({
    endpoint: ep,
    values: buildFilteredValues({ ...values, vocal_language: null }, { params: ep.params, isVisible, arrayMode: {}, modelDefaults: defaults }),
    boostPayload: () => ({}),
    appendFiles: (fd) => appendFiles(fd, files, { params: ep.params, isVisible, multiFileMode: {} }),
    priceCalc,
  });
}
for (const priceCalc of [false, true]) {
  await check(`txt2music (${priceCalc ? 'price' : 'execute'}): features false -> unsupported fields absent; true -> present`, async () => {
    const off = buildMusicRequest(flagsModel(false), priceCalc);
    for (const f of MUSIC_FLAGS) {
      assert.equal(off.formData.has(f), false, f + ' (formData)');
      assert.equal(f in off.params, false, f + ' (params)');
    }
    assert.equal(off.formData.get('caption'), 'jazz');
    assert.equal(off.formData.get('lyrics'), '[Instrumental]');
    const on = buildMusicRequest(flagsModel(true), priceCalc);
    for (const f of ['bpm', 'keyscale', 'timesignature', 'reference_audio']) assert.ok(on.formData.has(f), f);
    // a nullable hidden-by-flag field falls back to its default only when shown
    assert.equal(on.formData.get('vocal_language'), 'en');
    // absent flags (older /models answer) keep the fields
    const absent = buildMusicRequest({ ...flagsModel(true), info: { features: {} } }, priceCalc);
    assert.ok(absent.formData.has('bpm') && absent.formData.has('reference_audio'));
  });
}

await check('txt2img: guidance stays even when the model reports supports_guidance: false', async () => {
  const ep = getEndpointById('txt2img');
  const guidance = ep.params.find((p) => p.name === 'guidance');
  assert.equal(guidance.featureFlag, undefined);
  assert.equal(isParamVisible(guidance, {}, { supports_guidance: false }, {}), true);
});

await check('models: spec survives the SDK catalogue (sdk and raw transport)', async () => {
  API['/api/v2/models'] = () =>
    json(200, { data: [{ slug: 'a', name: 'A', inference_types: ['txt2music'], info: [], spec: '**`duration` is a maximum.**' }, { slug: 'b', name: 'B', inference_types: [], info: [], spec: null }], meta: {}, links: {} });
  for (const transport of ['sdk', 'raw']) {
    const out = await modelsCore(session({ record: false }), transport);
    assert.equal(out.status, 200, transport);
    assert.equal(out.body.data[0].spec, '**`duration` is a maximum.**', transport);
    assert.equal(out.body.data[1].spec, null, transport);
  }
});

// txt2music publishes steps / guidance under `steps` / `guidance` (modelKey).
const card = (steps, guidance, def) => ({
  slug: 'm', name: 'm', inference_types: ['txt2music'],
  info: {
    features: {},
    limits: { min_steps: steps[0], max_steps: steps[1], min_guidance: guidance[0], max_guidance: guidance[1] },
    defaults: { steps: def[0], guidance: def[1], format: 'flac' },
  },
});
for (const [label, model, expectSteps, expectGuidance] of [
  ['MiniMax-like', card([30, 30], [1.7, 1.7], [30, 1.7]), 30, 1.7],
  ['ACE-Turbo-like', card([8, 8], [1, 1], [8, 1]), 8, 1],
]) {
  for (const priceCalc of [false, true]) {
    await check(`txt2music modelKey: ${label} limits + defaults reach the ${priceCalc ? 'price' : 'execute'} request`, async () => {
      const ep = getEndpointById('txt2music');
      const { features, limits, defaults } = getModelInfoParts(model);
      for (const [name, v] of [['inference_steps', expectSteps], ['guidance_scale', expectGuidance]]) {
        const eff = getEffectiveParam(ep.params.find((x) => x.name === name), limits, defaults);
        assert.equal(eff.min, v, name + ' min');
        assert.equal(eff.max, v, name + ' max');
        assert.equal(eff.default, v, name + ' default');
      }
      const values = withModelDefaultValues({ caption: 'jazz', duration: 30, inference_steps: 8, guidance_scale: 7 }, model, ep.params);
      assert.equal(values.inference_steps, expectSteps);
      assert.equal(values.guidance_scale, expectGuidance);
      assert.equal('steps' in values, false, 'no stray model-key field');
      const dis = withModelDefaultDisabled({}, model, ep.params);
      assert.equal(dis.inference_steps, false);
      const isVisible = (x) => isParamVisible(x, values, features, limits);
      // a disabled (null) field falls back to the model default, by model key
      const req = buildProxyRequest({
        endpoint: ep,
        values: buildFilteredValues({ ...values, inference_steps: null, guidance_scale: null }, { params: ep.params, isVisible, arrayMode: {}, modelDefaults: defaults }),
        boostPayload: () => ({}),
        appendFiles: () => {},
        priceCalc,
      });
      assert.equal(req.formData.get('inference_steps'), String(expectSteps));
      assert.equal(req.formData.get('guidance_scale'), String(expectGuidance));
      assert.equal(req.formData.has('steps'), false);
      const direct = buildProxyRequest({
        endpoint: ep,
        values: buildFilteredValues(values, { params: ep.params, isVisible, arrayMode: {}, modelDefaults: defaults }),
        boostPayload: () => ({}), appendFiles: () => {}, priceCalc,
      });
      assert.equal(direct.formData.get('inference_steps'), String(expectSteps));
      assert.equal(direct.formData.get('guidance_scale'), String(expectGuidance));
    });
  }
}

console.log(`\ncheck-sdk-first: ${checks} checks passed.`);
