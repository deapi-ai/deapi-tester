// Server-side bridge between the tester and the deAPI TypeScript SDK (`deapi-sdk`).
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
// Server-only: never import this from a client component (the token lives here).
import { AsyncLocalStorage } from 'node:async_hooks';
import { createHash, randomUUID } from 'node:crypto';
import { DeapiClient, DeapiError, ValidationError, type FetchLike } from 'deapi-sdk';
import { JsonValue, SdkErrorInfo } from './types';

// The SDK takes the API ORIGIN and adds this prefix itself; tester profiles
// store the full API URL including it.
const SDK_API_PREFIX = '/api/v2';

export interface RecordedRequest {
  method: string;
  url: string;
  headers: Record<string, string>;
  body: JsonValue;
}

export interface RecordedResponse {
  status: number;
  ok: boolean;
  headers: Record<string, string>;
  // Raw body text, exactly as received (parse with parseResponseText).
  text: string;
}

export interface RecordedExchange {
  request: RecordedRequest;
  // Absent when the request never got an HTTP response (DNS, refused, timeout).
  response?: RecordedResponse;
}

// Outcome of one SDK call run through TrafficRecorder.run(): the SDK's value or
// error, plus the last HTTP exchange the call made.
export interface RecordedCall<T> {
  value?: T;
  error?: unknown;
  exchange?: RecordedExchange;
}

// Statuses whose Response must be constructed with a null body.
const NULL_BODY_STATUSES = new Set([101, 103, 204, 205, 304]);

function formatFileSize(bytes: number): string {
  return `${(bytes / 1024).toFixed(1)}KB`;
}

// Readable FormData representation for logs: text fields verbatim, files as
// "[File: name, 12.3KB]", repeated keys collected into arrays.
export function describeFormData(form: FormData): { [key: string]: JsonValue } {
  const out: { [key: string]: JsonValue } = { _type: 'multipart/form-data' };
  form.forEach((value, key) => {
    const entry: string =
      typeof value === 'string' ? value : `[File: ${value.name}, ${formatFileSize(value.size)}]`;
    const existing = out[key];
    if (existing === undefined) {
      out[key] = entry;
    } else if (Array.isArray(existing)) {
      existing.push(entry);
    } else {
      out[key] = [existing, entry];
    }
  });
  return out;
}

function describeBody(body: BodyInit | null | undefined): JsonValue {
  if (body === undefined || body === null) return null;
  if (typeof body === 'string') {
    try {
      return JSON.parse(body) as JsonValue;
    } catch {
      return body;
    }
  }
  if (body instanceof FormData) return describeFormData(body);
  return '[binary body]';
}

function headersToRecord(headers: HeadersInit | undefined): Record<string, string> {
  const out: Record<string, string> = {};
  if (!headers) return out;
  if (headers instanceof Headers) {
    headers.forEach((value, key) => {
      out[key] = value;
    });
  } else if (Array.isArray(headers)) {
    for (const [key, value] of headers) out[key] = value;
  } else {
    Object.assign(out, headers);
  }
  return out;
}

// Never let the API token reach logs, history or the browser.
function maskHeaders(headers: Record<string, string>): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [key, value] of Object.entries(headers)) {
    out[key] = key.toLowerCase() === 'authorization' ? 'Bearer ***' : value;
  }
  return out;
}

// Records every HTTP exchange the SDK makes through the injected fetch. (The
// SDK's `onResponse` hook only sees status + headers; the inspector also needs
// the request body and the raw response text, so this stays a fetch wrapper.)
//
// Meant for short-lived, per-request clients: callers index into `exchanges`.
// A long-lived client (the realtime hub) passes `record: false`; as a backstop
// the list is capped at MAX_EXCHANGES (oldest dropped).
const MAX_EXCHANGES = 1000;

// The recorder of the request being served, for shared clients. Kept on
// globalThis like the shared-client cache below: after a module reload (dev
// HMR, a rebuilt SDK) cached clients still read the same storage, otherwise
// their traffic would go unrecorded and routes would see no response.
const globalForRecorder = globalThis as { __deapiTesterRequestRecorder?: AsyncLocalStorage<TrafficRecorder> };
const requestRecorder = (globalForRecorder.__deapiTesterRequestRecorder ??= new AsyncLocalStorage<TrafficRecorder>());

export class TrafficRecorder {
  readonly exchanges: RecordedExchange[] = [];

  constructor(
    private readonly rewriteUrl: (url: string) => string = (url) => url,
    private readonly record: boolean = true
  ) {}

  readonly fetch: FetchLike = async (input, init) => {
    const url = this.rewriteUrl(
      typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url
    );
    if (!this.record) return fetch(url, init);
    const exchange: RecordedExchange = {
      request: {
        method: (init?.method || 'GET').toUpperCase(),
        url,
        headers: maskHeaders(headersToRecord(init?.headers)),
        body: describeBody(init?.body),
      },
    };
    this.exchanges.push(exchange);
    if (this.exchanges.length > MAX_EXCHANGES) this.exchanges.splice(0, this.exchanges.length - MAX_EXCHANGES);

    const response = await fetch(url, init);
    // Read the body once, keep it, and hand the SDK an equivalent Response.
    const text = await response.text();
    const headers: Record<string, string> = {};
    response.headers.forEach((value, key) => {
      headers[key] = value;
    });
    exchange.response = { status: response.status, ok: response.ok, headers, text };

    return new Response(NULL_BODY_STATUSES.has(response.status) ? null : text, {
      status: response.status,
      statusText: response.statusText,
      headers: response.headers,
    });
  };

  get last(): RecordedExchange | undefined {
    return this.exchanges[this.exchanges.length - 1];
  }

  // Run one SDK call and return its value or error with the exchange it made.
  // Only rethrows when the call failed before ANY HTTP response arrived (network
  // error, timeout, abort) — callers decide how to surface that.
  // Run `call` with this recorder as the request's recorder: a SHARED client
  // (getDeapiSession) records into whichever recorder is in scope. Every SDK
  // call made for a request must run inside scope() / run().
  scope<T>(call: () => Promise<T>): Promise<T> {
    return requestRecorder.run(this, call);
  }

  async run<T>(call: () => Promise<T>): Promise<RecordedCall<T>> {
    const start = this.exchanges.length;
    const exchangeAfterStart = () =>
      this.exchanges.length > start ? this.exchanges[this.exchanges.length - 1] : undefined;
    try {
      const value = await this.scope(call);
      return { value, exchange: exchangeAfterStart() };
    } catch (error) {
      const exchange = exchangeAfterStart();
      // An HTTP response came back (recorded, or known from the SDK's typed
      // error even when nothing was recorded): report it. Otherwise it is a
      // transport failure (network, timeout, abort) or a local error: rethrow.
      const httpError = error instanceof DeapiError && error.statusCode !== undefined;
      if (!exchange?.response && !httpError) throw error;
      return { error, exchange };
    }
  }
}

// Split a profile apiUrl (".../api/v2") into the origin the SDK expects. A
// profile URL WITHOUT the standard prefix is still honoured: the SDK builds
// "<apiUrl>/api/v2/<path>" and the recording fetch maps it back onto
// "<apiUrl>/<path>", so every environment keeps hitting exactly the URL it did
// before the SDK.
function resolveSdkBase(apiUrl: string): { baseUrl: string; rewriteUrl?: (url: string) => string } {
  const trimmed = apiUrl.trim().replace(/\/+$/, '');
  if (trimmed.toLowerCase().endsWith(SDK_API_PREFIX)) {
    return { baseUrl: trimmed.slice(0, -SDK_API_PREFIX.length) };
  }
  const sdkPrefix = `${trimmed}${SDK_API_PREFIX}`;
  return {
    baseUrl: trimmed,
    rewriteUrl: (url) => (url.startsWith(sdkPrefix) ? trimmed + url.slice(sdkPrefix.length) : url),
  };
}

export interface DeapiSession {
  client: DeapiClient;
  recorder: TrafficRecorder;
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
}

// Profile-level validation, so a bad profile reads as such in the UI instead of
// as an SDK option error (the SDK validates `baseUrl` / `apiKey` on its own too).
function checkProfile(apiUrl: string, apiToken: string): void {
  if (!apiToken.trim()) throw new Error('API token not configured');
  let parsed: URL | undefined;
  try {
    parsed = new URL(apiUrl.trim());
  } catch {
    parsed = undefined;
  }
  if (!parsed || (parsed.protocol !== 'http:' && parsed.protocol !== 'https:')) {
    throw new Error(
      `Invalid API URL "${apiUrl}": expected an absolute http(s) URL such as https://api.deapi.ai/api/v2`
    );
  }
}

// Throws a readable Error for a bad profile (empty token, malformed API URL).
// A dedicated client with its own recorder (one-off checks such as
// test-connection, and the long-lived realtime client with `record: false`).
// Request handlers use getDeapiSession() instead.
export function createDeapiClient(options: CreateClientOptions): DeapiSession {
  checkProfile(options.apiUrl, options.apiToken);
  const { baseUrl, rewriteUrl } = resolveSdkBase(options.apiUrl);
  const recorder = new TrafficRecorder(rewriteUrl, options.record ?? true);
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
// route with its own copy of deapi-sdk (and dev HMR / a rebuilt SDK makes new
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
  return { client: entry.client, recorder: new TrafficRecorder(entry.rewriteUrl) };
}

// Parse a raw response body the way the tester always has: JSON when it is,
// otherwise a marker object carrying the HTTP status and a body snippet (a
// gateway can answer with an HTML error page).
export function parseResponseText(response: RecordedResponse): JsonValue {
  try {
    return JSON.parse(response.text) as JsonValue;
  } catch {
    return {
      error: `Non-JSON response from API (HTTP ${response.status})`,
      status: response.status,
      body: response.text.slice(0, 4000),
    };
  }
}

// The tester's error message convention: body.error, then body.message, then
// "HTTP <status>". (The SDK prefers `message`; the UI has always shown `error`.)
export function apiErrorMessage(body: unknown, status: number): string {
  if (body && typeof body === 'object' && !Array.isArray(body)) {
    const { error, message } = body as Record<string, unknown>;
    if (typeof error === 'string' && error) return error;
    if (typeof message === 'string' && message) return message;
  }
  return `HTTP ${status}`;
}

// Message of a typed SDK HTTP error, by the tester's convention: the body's
// `error`, then its `message`, then the SDK's own message.
export function typedErrorMessage(err: DeapiError): string {
  const body = err.body ?? {};
  if (typeof body.error === 'string' && body.error) return body.error;
  if (typeof body.message === 'string' && body.message) return body.message;
  return err.message;
}

// Message for an error thrown by an SDK call (or anything else).
export function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : 'Unknown error';
}

// Inspector view of an error thrown by an SDK call. `local` = the SDK rejected
// the call before any HTTP request (its own validation), so there is no
// response to show.
export function sdkErrorInfo(error: unknown, local: boolean): SdkErrorInfo {
  const info: SdkErrorInfo = {
    className: error instanceof Error ? error.name || error.constructor.name : typeof error,
    message: errorMessage(error),
    local,
  };
  if (error instanceof DeapiError) {
    if (error.code) info.code = error.code;
    if (error.statusCode !== undefined) info.statusCode = error.statusCode;
  }
  if (error instanceof ValidationError && Object.keys(error.errors).length > 0) {
    info.errors = error.errors;
  }
  return info;
}

// Path of a recorded request URL (decoded, without query), for matching the
// SDK's requests against the endpoint the tester meant to call.
export function requestPath(url: string): string {
  try {
    return decodeURIComponent(new URL(url).pathname);
  } catch {
    return url;
  }
}

export { DeapiError };
