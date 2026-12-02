// Server-side bridge between the tester and the deAPI TypeScript SDK (`@deapi/sdk`).
//
// Every server route that talks to deAPI builds a client here, per request, so a
// profile switch takes effect immediately. The client is configured for a
// TESTER, not an app:
//   - `fillModelDefaults: false` — send exactly what the user entered; the SDK
//     must not fill width/steps/... from the model card behind the user's back.
//   - `maxRetries: 0` by default — the inspector must show the real first
//     response, not the outcome of a silent retry.
//   - an injected recording `fetch` — captures the raw request (token masked)
//     and the raw response of every call, so the RequestInspector and history
//     keep showing the actual wire traffic.
//
// Server-only (Node imports): never import this from a client component.
// The isomorphic part (recorder, masking, errors) is lib/sdk-traffic.ts.
import { AsyncLocalStorage } from 'node:async_hooks';
import { createHash, randomUUID } from 'node:crypto';
import { DeapiClient, DeapiError, ModelCardCache, type FetchLike } from '@deapi/sdk';
import { checkProfile, DeapiSession, resolveSdkBase, TrafficRecorder } from './sdk-traffic';

// Everything isomorphic (recorder, masking, error helpers, ...) is re-exported,
// so server code keeps importing from here.
export * from './sdk-traffic';

// The recorder of the request being served, for shared clients. Kept on
// globalThis like the shared-client cache below: after a module reload (dev
// HMR, a rebuilt SDK) cached clients still read the same storage, otherwise
// their traffic would go unrecorded and routes would see no response.
const globalForRecorder = globalThis as { __deapiTesterRequestRecorder?: AsyncLocalStorage<TrafficRecorder> };
const requestRecorder = (globalForRecorder.__deapiTesterRequestRecorder ??= new AsyncLocalStorage<TrafficRecorder>());

// The server recorder: scope() makes it the recorder of the request being
// served, so a shared client's routed fetch records into it.
export class ServerTrafficRecorder extends TrafficRecorder {
  scope<T>(call: () => Promise<T>): Promise<T> {
    return requestRecorder.run(this, call);
  }
}

export interface CreateClientOptions {
  apiUrl: string;
  apiToken: string;
  // Default 0 (see the header comment). 'sdk-default' keeps the SDK's own
  // policy (safe retries on 429 / 5xx / network errors).
  maxRetries?: number | 'sdk-default';
  // Per-attempt timeout in ms. Default 30 000 (the SDK default).
  timeout?: number;
  // SDK `fillModelDefaults`. Default false: send exactly what the user entered.
  fillModelDefaults?: boolean;
  // Record the traffic (default true). A long-lived client (e.g. the realtime
  // hub, which authorizes a channel on every reconnect) passes false so the
  // recorder does not grow; URLs are still rewritten for non-standard profiles.
  record?: boolean;
  // The profile's OpenAI-compatible URL: the client's `oaiBaseUrl` (client.chat).
  oaiUrl?: string;
}

// One model catalogue cache for every server client (shared clients, one-off
// checks, both fillModelDefaults settings): each key's catalogue is fetched
// once, not once per client. Keyed by an HMAC of the key and base URL.
const modelCards = new ModelCardCache();

// Throws a readable Error for a bad profile (empty token, malformed API URL).
// A dedicated client with its own recorder (one-off checks such as
// test-connection, and the long-lived realtime client with `record: false`).
// Request handlers use getDeapiSession() instead.
export function createDeapiClient(options: CreateClientOptions): DeapiSession {
  checkProfile(options.apiUrl, options.apiToken);
  const { baseUrl, rewriteUrl } = resolveSdkBase(options.apiUrl);
  const recorder = new ServerTrafficRecorder(rewriteUrl, options.record ?? true);
  return { client: buildClient(options, baseUrl, recorder.fetch), recorder };
}

function buildClient(options: CreateClientOptions, baseUrl: string, fetchImpl: FetchLike): DeapiClient {
  return new DeapiClient({
    apiKey: options.apiToken,
    baseUrl,
    fillModelDefaults: options.fillModelDefaults ?? false,
    maxRetries: options.maxRetries === 'sdk-default' ? undefined : (options.maxRetries ?? 0),
    timeout: options.timeout,
    fetch: fetchImpl,
    modelCache: modelCards,
    ...(options.oaiUrl?.trim() ? { oaiBaseUrl: options.oaiUrl.trim() } : {}),
    logger: {
      warn: (message: string, ...args: unknown[]) => console.warn(`[deapi-tester] ${message}`, ...args),
    },
  });
}

// ── Shared clients ──────────────────────────────────────────────
// One DeapiClient per (API URL, token, client settings), reused across requests
// so per-client SDK state survives — above all the model catalogue that
// fillModelDefaults reads (fetched once, by the first request that needs it,
// and recorded on that request). Its fetch hands each request's traffic to the
// recorder in scope (AsyncLocalStorage), so concurrent requests keep separate
// inspector traffic.

interface SharedEntry {
  client: DeapiClient;
  rewriteUrl?: (url: string) => string;
}

// Clients are shared per MODULE INSTANCE, not across them: Next bundles each
// route with its own copy of @deapi/sdk (and dev HMR / a rebuilt SDK makes new
// copies), and a client from another copy throws error classes this copy's
// `instanceof DeapiError` checks do not recognise. So the cache key carries
// this module instance's id; the map itself lives on globalThis only so that
// stale entries can be dropped.
const MODULE_INSTANCE = randomUUID();
const MAX_SHARED_CLIENTS = 32;
const globalForClients = globalThis as { __deapiTesterClients?: Map<string, SharedEntry> };
const sharedClients = (globalForClients.__deapiTesterClients ??= new Map<string, SharedEntry>());

// Drop every shared client (profile or settings changed).
export function invalidateDeapiClients(): void {
  sharedClients.clear();
  modelCards.clear();
}

function sharedKey(options: CreateClientOptions): string {
  return createHash('sha256')
    .update(
      JSON.stringify([
        MODULE_INSTANCE,
        options.apiUrl.trim(),
        options.apiToken.trim(),
        options.fillModelDefaults ?? false,
        options.maxRetries ?? 0,
        options.timeout ?? null,
        options.oaiUrl?.trim() ?? '',
      ])
    )
    .digest('hex');
}

// A session for one request: the shared client for these options plus a fresh
// recorder. Run every SDK call through `recorder.run()` / `recorder.scope()`;
// traffic outside a scope is sent but not recorded.
export function getDeapiSession(options: Omit<CreateClientOptions, 'record'>): DeapiSession {
  checkProfile(options.apiUrl, options.apiToken);
  const key = sharedKey(options);
  let entry = sharedClients.get(key);
  if (!entry) {
    const { baseUrl, rewriteUrl } = resolveSdkBase(options.apiUrl);
    const rewrite = rewriteUrl ?? ((url: string) => url);
    const routedFetch: FetchLike = (input, init) => {
      const recorder = requestRecorder.getStore();
      if (recorder) return recorder.fetch(input, init);
      const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
      return fetch(rewrite(url), init);
    };
    entry = { client: buildClient(options, baseUrl, routedFetch), rewriteUrl };
    if (sharedClients.size >= MAX_SHARED_CLIENTS) {
      const oldest = sharedClients.keys().next().value;
      if (oldest !== undefined) sharedClients.delete(oldest);
    }
    sharedClients.set(key, entry);
  }
  return { client: entry.client, recorder: new ServerTrafficRecorder(entry.rewriteUrl) };
}

export { DeapiError };
