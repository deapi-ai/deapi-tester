// Isomorphic part of the tester's deAPI SDK bridge: runs on the server AND in
// the page ("SDK runs on: browser"). No Node-only imports here.
//
//   - TrafficRecorder: the injected recording `fetch` (token / secrets masked,
//     binary bodies passed through unread) behind the inspector and history.
//   - The profile -> SDK base URL rules and the profile check.
//   - SDK error helpers (duck-typed, never `instanceof`) and response parsing.
//
// Server-only additions (AsyncLocalStorage routing, shared clients) live in
// lib/deapi-sdk.ts; the in-page runtime in lib/browser-sdk.ts.
import { formatErrorDetail, parseRetryAfter, type DeapiClient, type FetchLike } from '@deapi/sdk';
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
  // Raw body text, exactly as received (parse with parseResponseText). For a
  // binary body (media) only a placeholder: it is never read or decoded.
  text: string;
  binary?: boolean;
}

// Bodies the recorder reads as text. Anything else (images, video, audio,
// octet-stream, unknown) is passed through unread: decoding binary as text
// would corrupt it, and reading a large result would defeat streaming.
function isTextual(contentType: string | null): boolean {
  if (!contentType) return false;
  const type = contentType.toLowerCase();
  return (
    type.startsWith('text/') ||
    type.includes('json') ||
    type.includes('xml') ||
    type.includes('javascript') ||
    type.includes('x-www-form-urlencoded')
  );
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
// Request fields that are secrets: never stored or shown in clear (history,
// inspector, proxy responses) — only `***` (+ the last 4 of a long value).
const SECRET_FIELDS = new Set(['webhook_secret']);

// The last 4 characters identify a long value (API token, webhook secret, a
// UUID Client ID) without giving it away; a short one (e.g. a numeric Client
// ID) would be shown whole, so it is masked completely.
const MIN_LENGTH_TO_SHOW_TAIL = 16;

export function maskSecret(value: string): string {
  if (!value) return '';
  if (value.startsWith('***')) return value; // already masked (idempotent)
  return value.length >= MIN_LENGTH_TO_SHOW_TAIL ? `***${value.slice(-4)}` : '***';
}

// Copy of a logged body / params object with its secret fields masked.
export function maskSecretFields<T extends JsonValue>(value: T): T {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return value;
  const out: { [key: string]: JsonValue } = {};
  for (const [key, field] of Object.entries(value)) {
    out[key] = SECRET_FIELDS.has(key) && typeof field === 'string' ? maskSecret(field) : field;
  }
  return out as T;
}

// The realtime Client ID (GET /websocket's `client_id`, the private channel
// `private-client.<id>`) is never recorded or shown in clear either: history
// rows, the inspector and proxy responses get `***` (+ last 4 of a long id) for client_id and
// `private-client.***` for the channel, in both "SDK runs on" modes (the
// in-page recorder is this same code). The SDK itself still receives the real
// response.
const CLIENT_ID_FIELD = /("client_id"\s*:\s*)("((?:[^"\\]|\\.)*)"|-?\d+)/g;
const PRIVATE_CHANNEL = /private-client\.(?!\*\*\*)[^\s"'&,;}\]]+/g;
const escapeRegExp = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

// Raw text (response bodies, URLs): keeps the original formatting.
export function maskRealtimeIds(text: string): string {
  if (!text.includes('client_id') && !text.includes('private-client.')) return text;
  const ids = new Set<string>();
  let out = text.replace(CLIENT_ID_FIELD, (_, key: string, raw: string, quoted: string | undefined) => {
    const id = quoted ?? raw;
    // Other occurrences are replaced only for ids that cannot be part of
    // unrelated values (a UUID, not a short number).
    if (id.length >= 8 && /\D/.test(id)) ids.add(id);
    return `${key}"${maskSecret(id)}"`;
  });
  out = out.replace(PRIVATE_CHANNEL, 'private-client.***');
  for (const id of ids) {
    out = out.replace(new RegExp(`(?<![\\w-])${escapeRegExp(id)}(?![\\w-])`, 'g'), maskSecret(id));
  }
  return out;
}

// The same masking on a parsed value (history writes, SDK values).
export function maskRealtimeIdsDeep<T extends JsonValue>(value: T): T {
  if (typeof value === 'string') return (value.includes('private-client.') ? maskRealtimeIds(value) : value) as T;
  if (!value || typeof value !== 'object') return value;
  if (Array.isArray(value)) return value.map((v) => maskRealtimeIdsDeep(v)) as T;
  const out: { [key: string]: JsonValue } = {};
  for (const [key, field] of Object.entries(value)) {
    out[key] =
      key === 'client_id' && (typeof field === 'string' || typeof field === 'number')
        ? maskSecret(String(field))
        : maskRealtimeIdsDeep(field);
  }
  return out as T;
}

export function describeFormData(form: FormData): { [key: string]: JsonValue } {
  const out: { [key: string]: JsonValue } = { _type: 'multipart/form-data' };
  form.forEach((value, key) => {
    const entry: string =
      typeof value !== 'string'
        ? `[File: ${value.name}, ${formatFileSize(value.size)}]`
        : SECRET_FIELDS.has(key)
          ? maskSecret(value)
          : value;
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
      return maskSecretFields(JSON.parse(body) as JsonValue);
    } catch {
      return body;
    }
  }
  if (body instanceof FormData) return describeFormData(body);
  if (body instanceof URLSearchParams) {
    const out: { [key: string]: JsonValue } = { _type: 'application/x-www-form-urlencoded' };
    body.forEach((value, key) => {
      out[key] = SECRET_FIELDS.has(key) ? maskSecret(value) : value;
    });
    return out;
  }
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
        url: maskRealtimeIds(url),
        headers: maskHeaders(headersToRecord(init?.headers)),
        body: maskRealtimeIdsDeep(describeBody(init?.body)),
      },
    };
    this.exchanges.push(exchange);
    if (this.exchanges.length > MAX_EXCHANGES) this.exchanges.splice(0, this.exchanges.length - MAX_EXCHANGES);

    const response = await fetch(url, init);
    const headers: Record<string, string> = {};
    response.headers.forEach((value, key) => {
      headers[key] = value;
    });
    const contentType = response.headers.get('content-type');
    if (!isTextual(contentType)) {
      exchange.response = {
        status: response.status,
        ok: response.ok,
        headers,
        text: `[binary body${contentType ? `: ${contentType}` : ''}, not recorded]`,
        binary: true,
      };
      return response;
    }
    // Read the body once, keep it (realtime ids masked), and hand the SDK an
    // equivalent Response with the real body.
    const text = await response.text();
    exchange.response = { status: response.status, ok: response.ok, headers, text: maskRealtimeIds(text) };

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
  // Run `call` as this recorder's call. Here (and in the browser) it simply
  // runs; on the server, ServerTrafficRecorder routes a SHARED client's traffic
  // to the recorder in scope (AsyncLocalStorage). Every SDK call made for a
  // request must run inside scope() / run().
  scope<T>(call: () => Promise<T>): Promise<T> {
    return call();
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
      if (!exchange?.response && httpStatusOf(error) === undefined) throw error;
      return { error, exchange };
    }
  }
}

// Split a profile apiUrl (".../api/v2") into the origin the SDK expects. A
// profile URL WITHOUT the standard prefix is still honoured: the SDK builds
// "<apiUrl>/api/v2/<path>" and the recording fetch maps it back onto
// "<apiUrl>/<path>", so every environment keeps hitting exactly the URL it did
// before the SDK.
export function resolveSdkBase(apiUrl: string): { baseUrl: string; rewriteUrl?: (url: string) => string } {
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

// Profile-level validation, so a bad profile reads as such in the UI instead of
// as an SDK option error (the SDK validates `baseUrl` / `apiKey` on its own too).
export function checkProfile(apiUrl: string, apiToken: string): void {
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
// "HTTP <status>" (the SDK prefers `message`; the UI has always shown `error`),
// with the additions of apiErrorText.
export function apiErrorMessage(body: unknown, status: number, headers?: Record<string, string>): string {
  return apiErrorText({ status, body: body && typeof body === 'object' && !Array.isArray(body) ? (body as Obj) : {}, headers });
}

// ── API error text ──────────────────────────────────────────────
// One message for an API error, the same in both transports (built from the
// SDK's typed error or from the raw body + headers):
//   - every field error the API listed, not only the first (the API's own 422
//     message names one; the SDK's DeapiError.detail format);
//   - 429: the wait the server asked for. The SDK throws a 429 whose
//     Retry-After is longer than `maxRetryAfter` at once (RateLimitError), and
//     the tester makes one attempt anyway, so the message says when to retry;
//   - 410 model_retired: the replacement model (or that there is none).

type Obj = Record<string, unknown>;
const isObject = (v: unknown): v is Obj => !!v && typeof v === 'object' && !Array.isArray(v);
const nonEmpty = (v: unknown): string | undefined => (typeof v === 'string' && v ? v : undefined);

// `errors` of an API error body as field -> messages (`_` for a bare list).
function fieldErrors(errors: unknown): Record<string, string[]> {
  if (Array.isArray(errors)) return errors.length > 0 ? { _: errors.map(String) } : {};
  if (!isObject(errors)) return {};
  const out: Record<string, string[]> = {};
  for (const [field, value] of Object.entries(errors)) {
    out[field] = Array.isArray(value) ? value.map(String) : [String(value)];
  }
  return out;
}

export interface ApiErrorFacts {
  status: number;
  body: Obj;
  // Seconds from the SDK's RateLimitError, else read from the headers.
  retryAfter?: number;
  headers?: Record<string, string>;
  // Message to use when the body has none.
  fallback?: string;
}

function retryAfterSeconds(facts: ApiErrorFacts): number | undefined {
  if (typeof facts.retryAfter === 'number' && facts.retryAfter > 0) return facts.retryAfter;
  const header = Object.entries(facts.headers ?? {}).find(([k]) => k.toLowerCase() === 'retry-after')?.[1];
  const seconds = header ? parseRetryAfter(header) : 0;
  return seconds > 0 ? seconds : undefined;
}

export function apiErrorText(facts: ApiErrorFacts): string {
  const { status, body } = facts;
  const nested = isObject(body.error) ? body.error : undefined;
  // The tester's convention: body.error, then body.message (then an OpenAI-style
  // nested error.message).
  const message =
    nonEmpty(body.error) ?? nonEmpty(body.message) ?? nonEmpty(nested?.message) ?? facts.fallback ?? `HTTP ${status}`;
  let text = formatErrorDetail(message, fieldErrors(body.errors));

  const code = nonEmpty(body.code) ?? nonEmpty(body.error_code) ?? nonEmpty(nested?.code);
  if (status === 410 && (code === 'model_retired' || 'retired_at' in body)) {
    // Named once: the API's own message usually says "Use <replacement> instead".
    const replacement = nonEmpty(body.replacement);
    if (!replacement) text += ' There is no replacement model.';
    else if (!message.includes(replacement)) text += ` Replacement model: ${replacement}.`;
  }
  if (status === 429) {
    const wait = retryAfterSeconds(facts);
    const retry = wait !== undefined ? ` Retry in ${Math.ceil(wait)} s.` : ' Retry later.';
    text = `Rate limited (HTTP 429): ${text}${/[.!?]$/.test(text) ? '' : '.'}${retry}`;
  }
  return text;
}

// ── SDK errors, duck-typed ──────────────────────────────────────
// Never `instanceof DeapiError`: Next bundles a copy of @deapi/sdk per route (and
// HMR / a rebuilt SDK makes more), so an error can come from another copy whose
// classes this one does not know. The SDK's error fields are read instead.

type ErrorFields = {
  name?: unknown;
  message?: unknown;
  statusCode?: unknown;
  body?: unknown;
  code?: unknown;
  errors?: unknown;
  headers?: unknown;
};

const fieldsOf = (error: unknown): ErrorFields =>
  error && typeof error === 'object' ? (error as ErrorFields) : {};

// HTTP status of an SDK error that came from an HTTP response, else undefined.
export function httpStatusOf(error: unknown): number | undefined {
  const status = fieldsOf(error).statusCode;
  return typeof status === 'number' && Number.isFinite(status) ? status : undefined;
}

// True for an SDK error carrying an API error response (status >= 400).
export function isHttpError(error: unknown): boolean {
  const status = httpStatusOf(error);
  return status !== undefined && status >= 400;
}

// The parsed error body of an SDK HTTP error ({} when none).
export function errorBodyOf(error: unknown): Record<string, unknown> {
  const body = fieldsOf(error).body;
  return body && typeof body === 'object' && !Array.isArray(body) ? (body as Record<string, unknown>) : {};
}

// Response headers of an SDK HTTP error, as a plain record.
export function errorHeadersOf(error: unknown): Record<string, string> {
  const headers = fieldsOf(error).headers;
  const out: Record<string, string> = {};
  if (headers instanceof Headers) headers.forEach((value, key) => (out[key] = value));
  return out;
}

// Message for an error thrown by an SDK call (or anything else). Never empty:
// falls back to the error's name, then its HTTP status.
export function errorMessage(error: unknown): string {
  const f = fieldsOf(error);
  if (typeof f.message === 'string' && f.message) return f.message;
  if (typeof f.name === 'string' && f.name) return f.name;
  const status = httpStatusOf(error);
  if (status !== undefined) return `HTTP ${status}`;
  return typeof error === 'string' && error ? error : 'Error';
}

// Message of an SDK HTTP error by the tester's convention (see apiErrorText):
// the body's `error`, then its `message`, then the SDK's own message, with
// every field error, the 429 wait and a retired model's replacement.
export function typedErrorMessage(error: unknown): string {
  const status = httpStatusOf(error);
  if (status === undefined) return errorMessage(error);
  const retryAfter = (error as { retryAfter?: unknown }).retryAfter;
  return apiErrorText({
    status,
    body: errorBodyOf(error),
    retryAfter: typeof retryAfter === 'number' ? retryAfter : undefined,
    headers: errorHeadersOf(error),
    fallback: errorMessage(error),
  });
}

// A request that got no HTTP response: network error, timeout, abort.
export function isTransportError(error: unknown): boolean {
  if (!(error instanceof Error)) return false;
  return error.name === 'NetworkError' || error.name === 'AbortError' || error.name === 'TimeoutError';
}

// The SDK refused the call itself, before sending anything (its own
// validation: an id or path that could reach another endpoint, a secret
// without a webhook URL, ...). Neither an API answer nor a transport failure.
export function isLocalSdkError(error: unknown): boolean {
  return httpStatusOf(error) === undefined && !isTransportError(error);
}

// Inspector view of an error thrown by an SDK call. `local` = the SDK rejected
// the call before any HTTP request (its own validation), so there is no
// response to show.
export function sdkErrorInfo(error: unknown, local: boolean): SdkErrorInfo {
  const f = fieldsOf(error);
  const info: SdkErrorInfo = {
    className:
      (typeof f.name === 'string' && f.name) ||
      (error instanceof Error ? error.constructor.name : typeof error),
    message: errorMessage(error),
    local,
  };
  if (typeof f.code === 'string' && f.code) info.code = f.code;
  const status = httpStatusOf(error);
  if (status !== undefined) info.statusCode = status;
  if (f.errors && typeof f.errors === 'object' && !Array.isArray(f.errors) && Object.keys(f.errors).length > 0) {
    info.errors = f.errors as Record<string, string[]>;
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

