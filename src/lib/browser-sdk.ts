// "SDK runs on: browser" — the @deapi/sdk running IN THE PAGE (bring-your-own-key
// style, `dangerouslyAllowBrowser: true`), talking to deAPI directly.
//
// `apiFetch(path, init)` is a drop-in for `fetch('/api/...')` on the routes that
// call deAPI (proxy, balance, models, jobs/:id, result/parsed, download). In
// server mode it simply fetches the route. In browser mode it runs the SAME
// isomorphic cores the routes run (request-engine, route-core, results-core)
// with an in-page SDK client and recording fetch, and answers with a Response
// of the same status and body — so history rows, the inspector, prices, SDK
// info and error classification are identical in both modes. Persistence still
// goes through the tester's local API (history, uploads, saving to output/).
//
// Credentials come from /api/browser-credentials (local requests only, never
// cached by the browser) and live in this module's closures only: never in
// React state, storage or logs.
import { DeapiClient, ModelCardCache, type JobResult } from '@deapi/sdk';
import { checkProfile, DeapiSession, errorMessage, resolveSdkBase, TrafficRecorder } from './sdk-traffic';
import { JobStore, proxyInputFromFormData, proxyInputFromJson, runProxyRequest } from './request-engine';
import { balanceCore, jobStatusCore } from './route-core';
import { jobResultFrom, modelsCore, parsedResultCore } from './results-core';
import { ApiTransport, Job, JsonValue, SdkRuntime, UploadedFile } from './types';
import { websocketConfigCore } from './websocket-discovery';

// Browser-mode answer of /api/browser-credentials (fields this module uses;
// the realtime provider reads the WebSocket ones).
export interface BrowserSdkCredentials {
  mode: 'browser';
  profileId?: string;
  apiUrl: string;
  apiToken: string;
  oaiUrl: string;
  apiTransport: ApiTransport;
  sdkFillModelDefaults: boolean;
}

// ── Runtime mode (for apiFetch and components that render differently) ──
// Read from /api/config once per page (lazily), again after Settings are saved
// and when the window regains focus (another tab may have switched it). In
// server mode apiFetch() goes straight to the tester route: no credentials
// request, the same traffic as before browser mode existed.

let runtime: SdkRuntime = 'server';
let loaded: Promise<SdkRuntime> | undefined;
let refreshing: Promise<SdkRuntime> | undefined;
const listeners = new Set<() => void>();

function setRuntime(next: SdkRuntime) {
  if (next === runtime) return;
  runtime = next;
  listeners.forEach((l) => l());
}

export function getSdkRuntime(): SdkRuntime {
  return runtime;
}

export function subscribeSdkRuntime(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

// Re-read the setting (after Settings are saved, on focus). Concurrent calls
// share one request.
export function refreshSdkRuntime(): Promise<SdkRuntime> {
  refreshing ??= (async () => {
    try {
      const res = await fetch('/api/config', { cache: 'no-store' });
      const data = (await res.json()) as { sdkRuntime?: unknown } | null;
      if (res.ok) setRuntime(data?.sdkRuntime === 'browser' ? 'browser' : 'server');
    } catch {
      // keep the last known mode
    } finally {
      refreshing = undefined;
    }
    return runtime;
  })();
  return refreshing;
}

// The mode, read once per page and then kept current (see above).
export function ensureSdkRuntime(): Promise<SdkRuntime> {
  if (!loaded) {
    loaded = refreshSdkRuntime();
    if (typeof window !== 'undefined') {
      window.addEventListener('focus', () => void refreshSdkRuntime());
    }
  }
  return loaded.then(() => runtime);
}

// ── Credentials and clients ──

async function browserCredentials(): Promise<BrowserSdkCredentials | null> {
  const res = await fetch('/api/browser-credentials', { cache: 'no-store' });
  if (!res.ok) {
    setRuntime('server');
    return null;
  }
  const body = (await res.json()) as Partial<BrowserSdkCredentials>;
  if (body.mode !== 'browser' || typeof body.apiToken !== 'string' || typeof body.apiUrl !== 'string') {
    setRuntime('server');
    return null;
  }
  setRuntime('browser');
  return {
    mode: 'browser',
    profileId: body.profileId,
    apiUrl: body.apiUrl,
    apiToken: body.apiToken,
    oaiUrl: typeof body.oaiUrl === 'string' ? body.oaiUrl : '',
    apiTransport: body.apiTransport === 'raw' ? 'raw' : 'sdk',
    sdkFillModelDefaults: body.sdkFillModelDefaults !== false,
  };
}

// One base client per API URL + token + fillModelDefaults, and per request a
// derived client with its own recorder: `base.withOptions({ fetch })`. Derived
// clients share the base's caches (model catalogue for fillModelDefaults,
// realtime discovery), so the catalogue is loaded once and recorded on the
// request that needed it first — as with the server's shared clients — while
// concurrent requests keep separate inspector traffic (the server routes a
// shared client's traffic with AsyncLocalStorage; the browser has none).
//
// The base client itself never sends anything: its fetch refuses, so no
// traffic can bypass a recorder.
const unrecordedFetch = (): Promise<Response> =>
  Promise.reject(new Error('[deapi-tester] in-page base SDK client used without a recorder'));
const baseClients = new Map<string, DeapiClient>();
// One model catalogue cache for every in-page client (see lib/deapi-sdk).
const modelCards = new ModelCardCache();

function baseClient(creds: BrowserSdkCredentials, baseUrl: string, fillModelDefaults: boolean): DeapiClient {
  const key = JSON.stringify([creds.apiUrl.trim(), creds.apiToken.trim(), fillModelDefaults]);
  let client = baseClients.get(key);
  if (!client) {
    client = new DeapiClient({
      apiKey: creds.apiToken,
      baseUrl,
      fillModelDefaults,
      maxRetries: 0,
      fetch: unrecordedFetch,
      modelCache: modelCards,
      // Local tool, the user's own key: the documented bring-your-own-key case.
      dangerouslyAllowBrowser: true,
      logger: { warn: (message: string) => console.warn(`[deapi-tester] ${message}`) },
    });
    if (baseClients.size >= 8) baseClients.clear();
    baseClients.set(key, client);
  }
  return client;
}

// `oaiUrl`: the client's `oaiBaseUrl` (client.chat), for the OAI chat calls.
function browserSession(creds: BrowserSdkCredentials, fillModelDefaults: boolean, oaiUrl?: string): DeapiSession {
  checkProfile(creds.apiUrl, creds.apiToken);
  const { baseUrl, rewriteUrl } = resolveSdkBase(creds.apiUrl);
  const recorder = new TrafficRecorder(rewriteUrl);
  const oaiBaseUrl = oaiUrl?.trim() || undefined;
  const client = baseClient(creds, baseUrl, fillModelDefaults).withOptions({ fetch: recorder.fetch, oaiBaseUrl });
  return { client, recorder };
}

// ── Persistence through the tester's local API ──

const jsonInit = (method: string, body: unknown): RequestInit => ({
  method,
  headers: { 'Content-Type': 'application/json' },
  body: JSON.stringify(body),
});

const browserStore: JobStore = {
  generateJobId: () => crypto.randomUUID(),
  addJob: async (job: Job) => {
    await fetch('/api/history', jsonInit('PUT', job));
  },
  updateJob: async (id: string, update: Partial<Job>) => {
    const res = await fetch(`/api/history?id=${encodeURIComponent(id)}`, jsonInit('PATCH', update));
    return res.ok;
  },
  saveUploads: async (entries) => {
    const form = new FormData();
    for (const { field, file } of entries) form.append(field, file, file.name);
    const res = await fetch('/api/uploads', { method: 'POST', body: form });
    if (!res.ok) return undefined;
    const data = (await res.json()) as { files?: UploadedFile[] };
    return data.files;
  },
};

// ── Route handlers (same status + body as the server routes) ──

const respond = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });

async function proxyHandler(creds: BrowserSdkCredentials, init?: RequestInit): Promise<Response> {
  const body = init?.body;
  const input =
    body instanceof FormData
      ? proxyInputFromFormData(body)
      : proxyInputFromJson(JSON.parse(typeof body === 'string' ? body : '{}') as Record<string, JsonValue>);
  const result = await runProxyRequest(
    input,
    {
      apiUrl: creds.apiUrl,
      apiToken: creds.apiToken,
      oaiUrl: creds.oaiUrl,
      apiTransport: creds.apiTransport,
      sdkFillModelDefaults: creds.sdkFillModelDefaults,
      runtime: 'browser',
    },
    browserStore,
    ({ fillModelDefaults, apiUrl, oaiUrl }) =>
      browserSession({ ...creds, apiUrl: apiUrl ?? creds.apiUrl }, fillModelDefaults, oaiUrl)
  );
  return respond(result.body, result.status);
}

// The server routes answer 401 before touching the SDK when the profile has no
// token (balance, models, job status); so does the page.
const noToken = (creds: BrowserSdkCredentials) =>
  !creds.apiToken.trim() ? respond({ error: 'API token not configured' }, 401) : null;

// Mirrors /api/balance: the optional history row is created before the call
// and marked failed when the call throws (no HTTP response).
async function balanceHandler(creds: BrowserSdkCredentials, url: URL): Promise<Response> {
  const missing = noToken(creds);
  if (missing) return missing;
  let jobId: string | undefined;
  try {
    if (url.searchParams.get('createJob') === 'true') {
      jobId = browserStore.generateJobId();
      await browserStore.addJob({
        id: jobId,
        requestId: '',
        endpointId: 'balance',
        params: {},
        rawRequest: {
          method: 'GET',
          url: `${creds.apiUrl.replace(/\/$/, '')}/account/balance`,
          headers: { Authorization: 'Bearer ***' },
          body: null,
        },
        status: 'pending',
        createdAt: new Date().toISOString(),
      });
    }
    const result = await balanceCore(browserSession(creds, false), creds.apiTransport);
    if (jobId) await browserStore.updateJob(jobId, { ...result.history, completedAt: new Date().toISOString() });
    return respond(result.body, result.status);
  } catch (error) {
    console.error('[deapi-tester] in-page balance error:', errorMessage(error));
    if (jobId) {
      await browserStore.updateJob(jobId, {
        status: 'failed',
        error: errorMessage(error),
        completedAt: new Date().toISOString(),
      });
    }
    return respond({ error: errorMessage(error) }, 500);
  }
}

async function modelsHandler(creds: BrowserSdkCredentials): Promise<Response> {
  const missing = noToken(creds);
  if (missing) return missing;
  const out = await modelsCore(browserSession(creds, false), creds.apiTransport);
  return respond(out.body, out.status);
}

async function jobsHandler(creds: BrowserSdkCredentials, requestId: string): Promise<Response> {
  const missing = noToken(creds);
  if (missing) return missing;
  const result = await jobStatusCore(browserSession(creds, false), requestId, creds.apiTransport);
  if (result.update) {
    await fetch(`/api/history?requestId=${encodeURIComponent(requestId)}`, jsonInit('PATCH', result.update));
  }
  return respond(result.body, result.status);
}

async function parsedHandler(creds: BrowserSdkCredentials, url: URL): Promise<Response> {
  const kind = url.searchParams.get('kind');
  if (kind !== 'transcript' && kind !== 'video-description') {
    return respond({ error: "kind must be 'transcript' or 'video-description'" }, 400);
  }
  const jobId = url.searchParams.get('jobId');
  let stored: JsonValue | undefined;
  if (jobId) {
    const res = await fetch(`/api/history?id=${encodeURIComponent(jobId)}`, { cache: 'no-store' });
    if (res.ok) stored = ((await res.json()) as Job).rawResponse;
  }
  const result: JobResult | null = jobResultFrom(stored, url.searchParams.get('url'));
  if (!result) return respond({ error: 'No result for this job yet' }, 404);
  let session: DeapiSession;
  try {
    session = browserSession(creds, false);
  } catch (err) {
    return respond({ error: errorMessage(err) }, 400); // a bad profile, as the server route answers
  }
  const out = await parsedResultCore(session, kind, result);
  return respond(out.body, out.status);
}

// Download with the SDK in the page; the server only saves the bytes to output/.
async function downloadHandler(creds: BrowserSdkCredentials, init?: RequestInit): Promise<Response> {
  const { jobId, resultUrl } = JSON.parse(typeof init?.body === 'string' ? init.body : '{}') as {
    jobId?: string;
    resultUrl?: string;
  };
  if (!resultUrl) return respond({ error: 'Missing resultUrl parameter' }, 400);
  const { client } = browserSession(creds, false);
  let downloaded;
  try {
    downloaded = await client.download(resultUrl, { timeout: 120000 });
  } catch (err) {
    const status = (err as { statusCode?: unknown }).statusCode;
    return respond({ error: `Failed to download: ${errorMessage(err)}` }, typeof status === 'number' && status >= 400 ? status : 502);
  }
  const form = new FormData();
  const bytes = new Uint8Array(downloaded.data);
  form.append('file', new Blob([bytes], { type: downloaded.contentType ?? 'application/octet-stream' }), 'result');
  if (jobId) form.append('jobId', jobId);
  form.append('resultUrl', resultUrl);
  return fetch('/api/download', { method: 'POST', body: form });
}

// ── The drop-in fetch ──

type Route =
  | { kind: 'proxy' }
  | { kind: 'balance' }
  | { kind: 'models' }
  | { kind: 'jobs'; requestId: string }
  | { kind: 'parsed' }
  | { kind: 'download' }
  | { kind: 'websocket-config' };

function routeOf(path: string, method: string): Route | null {
  const url = new URL(path, 'http://local');
  const p = url.pathname;
  if (p === '/api/proxy' && method === 'POST') return { kind: 'proxy' };
  if (p === '/api/balance' && method === 'GET') return { kind: 'balance' };
  if (p === '/api/models' && method === 'GET') return { kind: 'models' };
  if (p === '/api/result/parsed' && method === 'GET') return { kind: 'parsed' };
  if (p === '/api/download' && method === 'POST') return { kind: 'download' };
  if (p === '/api/websocket-config' && method === 'GET') return { kind: 'websocket-config' };
  const jobs = /^\/api\/jobs\/([^/]+)$/.exec(p);
  if (jobs && method === 'GET') return { kind: 'jobs', requestId: decodeURIComponent(jobs[1]) };
  return null;
}

// fetch() for the tester routes that reach deAPI: served by the server in
// server mode, by the SDK in this page in browser mode.
export async function apiFetch(path: string, init?: RequestInit): Promise<Response> {
  if (!path.startsWith('/api/')) throw new TypeError(`apiFetch() only serves tester routes (/api/...), got ${path}`);
  const route = routeOf(path, (init?.method ?? 'GET').toUpperCase());
  if (!route || (await ensureSdkRuntime()) === 'server') {
    return fetch(path, init); // no-bypass: allow `path` is a tester /api/... route (checked above)
  }
  const creds = await browserCredentials();
  if (!creds) return fetch(path, init); // no-bypass: allow the server refused browser mode: the tester route itself
  try {
    const url = new URL(path, window.location.origin);
    switch (route.kind) {
      case 'proxy':
        return await proxyHandler(creds, init);
      case 'balance':
        return await balanceHandler(creds, url);
      case 'models':
        return await modelsHandler(creds);
      case 'jobs':
        return await jobsHandler(creds, route.requestId);
      case 'parsed':
        return await parsedHandler(creds, url);
      case 'websocket-config': {
        // The in-page client knows the active profile only; another profile's
        // discovery is answered by the server route (its SDK).
        const profileId = url.searchParams.get('profileId');
        if (profileId && profileId !== creds.profileId) return fetch(path, init); // no-bypass: allow tester route
        const missing = noToken(creds);
        if (missing) return missing;
        const out = await websocketConfigCore(browserSession(creds, false));
        return respond(out.body, out.status);
      }
      case 'download':
        return await downloadHandler(creds, init);
    }
  } catch (err) {
    console.error('[deapi-tester] in-page SDK request failed:', errorMessage(err));
    return respond({ error: errorMessage(err) }, 500);
  }
}
