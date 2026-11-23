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

console.log(`\ncheck-sdk-first: ${checks} checks passed.`);
