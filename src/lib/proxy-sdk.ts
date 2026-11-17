// The proxy's outcome model, SDK-FIRST.
//
// In the sdk transport everything the tester decides (success, HTTP status,
// error message, request_id, price, result URL) comes from the typed SDK call:
// its return value (Job, PriceResult, JobResult, Balance, ...) or its typed
// error (DeapiError.statusCode / body / code / headers). The recorded raw
// traffic only feeds the inspector (raw request / response panels), and the
// proxy works the same when nothing was recorded.
//
// The raw transport (client.http.request) is raw by definition: its outcome is
// read from the response body.
import { DeapiError } from 'deapi-sdk';
import {
  DeapiSession,
  RecordedExchange,
  RecordedRequest,
  RecordedResponse,
  parseResponseText,
  requestPath,
  sdkErrorInfo,
} from './deapi-sdk';
import { DispatchInput, SdkBinding } from './sdk-dispatch';
import { JsonValue, SdkCallInfo } from './types';

// What the proxy reports for one call, whichever transport made it.
export interface CallOutcome {
  ok: boolean;
  status: number;
  error?: string;
  requestId?: string;          // accepted async job
  quote?: { amount: number; isEstimated: boolean }; // a /price answer
  resultUrl?: string;
  costCredits?: number;        // cost_credits, a quote, or a balance (shown on the row)
  // Inspector only: the raw body (recorded) and headers.
  rawResponse: JsonValue;
  rawResponseHeaders: Record<string, string>;
}

type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj => !!v && typeof v === 'object' && !Array.isArray(v);
const num = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) ? v : undefined);
const str = (v: unknown) => (typeof v === 'string' && v ? v : undefined);

// Readable JSON copy of any value (class instances lose their methods).
export function asJson(value: unknown): JsonValue {
  return JSON.parse(JSON.stringify(value ?? null)) as JsonValue;
}

function headersRecord(headers: Headers | undefined): Record<string, string> {
  const out: Record<string, string> = {};
  headers?.forEach((value, key) => {
    out[key] = value;
  });
  return out;
}

// The tester's message convention for an API error body: error, then message.
function bodyMessage(body: unknown): string | undefined {
  if (!isObj(body)) return undefined;
  return str(body.error) ?? str(body.message);
}

// ── sdk transport ───────────────────────────────────────────────

export interface SdkSendResult {
  sdk: SdkCallInfo;
  outcome?: CallOutcome;       // absent = the SDK rejected the call locally (nothing sent)
  value?: unknown;             // the SDK method's return value
  targets: RecordedExchange[]; // recorded requests to the endpoint (inspector)
  request?: RecordedRequest;   // the first of them
}

// The SDK's "this is a quote" return value (PriceResult).
function quoteOf(value: unknown): CallOutcome['quote'] {
  if (!isObj(value)) return undefined;
  const amount = num(value.price);
  return amount === undefined ? undefined : { amount, isEstimated: value.is_estimated === true };
}

// Success: fields from the SDK's typed return value.
export function outcomeFromValue(
  value: unknown,
  kind: 'submit' | 'price',
  response?: RecordedResponse
): CallOutcome {
  const outcome: CallOutcome = {
    ok: true,
    status: response?.status ?? 200,
    rawResponse: response ? parseResponseText(response) : { _tester: { from_sdk_value: true }, value: asJson(value) },
    rawResponseHeaders: response?.headers ?? {},
  };
  if (!isObj(value)) return outcome;
  const requestId = str(value.requestId); // Job (typed submit methods)
  if (requestId) outcome.requestId = requestId;
  if (kind === 'price') outcome.quote = quoteOf(value);
  outcome.resultUrl = str(value.result_url); // JobResult (jobs.status)
  outcome.costCredits = num(value.cost_credits) ?? outcome.quote?.amount ?? num(value.balance);
  return outcome;
}

// Failure: fields from the SDK's typed error.
export function outcomeFromError(error: unknown, response?: RecordedResponse): CallOutcome {
  const headers = response?.headers ?? (error instanceof DeapiError ? headersRecord(error.headers) : {});
  if (error instanceof DeapiError && error.statusCode !== undefined && error.statusCode >= 400) {
    const body = error.body && Object.keys(error.body).length > 0 ? error.body : undefined;
    return {
      ok: false,
      status: error.statusCode,
      error: bodyMessage(body) ?? error.message,
      rawResponse: response ? parseResponseText(response) : asJson(body ?? { error: error.message }),
      rawResponseHeaders: headers,
    };
  }
  // A response the SDK could not use (non-JSON 2xx, unexpected shape).
  const message = error instanceof Error ? error.message : String(error);
  return {
    ok: false,
    status: 502,
    error: `SDK could not read the response: ${message}`,
    rawResponse: response ? parseResponseText(response) : { error: message },
    rawResponseHeaders: headers,
  };
}

function isTransportError(error: unknown): boolean {
  if (!(error instanceof Error)) return false;
  return error.name === 'NetworkError' || error.name === 'AbortError' || error.name === 'TimeoutError';
}

// Field names in a sent body / query, without array suffixes (`images[]`, `loras[0][name]`).
const baseKey = (key: string) => key.replace(/\[.*$/, '');

function sentKeys(request: RecordedRequest): Set<string> {
  const keys = new Set<string>();
  if (isObj(request.body)) for (const key of Object.keys(request.body)) if (key !== '_type') keys.add(baseKey(key));
  try {
    new URL(request.url).searchParams.forEach((_, key) => keys.add(baseKey(key)));
  } catch {
    // not a URL
  }
  return keys;
}

// Run `binding` and derive the outcome from the SDK. `targetPath` is the
// endpoint path with path params filled in (e.g. "/jobs/abc"): recorded
// requests to it are the endpoint call, others are extras (model catalogue).
// Throws only for a transport failure (network error, timeout, abort).
export async function sendViaSdk(
  session: DeapiSession,
  binding: SdkBinding,
  input: DispatchInput,
  targetPath: string,
  kind: 'submit' | 'price',
  fillModelDefaults: boolean
): Promise<SdkSendResult> {
  const { client, recorder } = session;
  const start = recorder.exchanges.length;
  let value: unknown;
  let error: unknown;
  let failed = false;
  try {
    value = await recorder.scope(() => binding.call(client, input));
  } catch (err) {
    error = err;
    failed = true;
  }

  const made = recorder.exchanges.slice(start);
  const wanted = targetPath.replace(/\/+$/, '');
  const isTarget = (ex: RecordedExchange) => requestPath(ex.request.url).replace(/\/+$/, '').endsWith(wanted);
  const targets = made.filter(isTarget);
  const extras = made.filter((ex) => !isTarget(ex));
  const response = targets[targets.length - 1]?.response;

  const sdk: SdkCallInfo = { transport: 'sdk', method: binding.method, fillModelDefaults };
  if (extras.length > 0) {
    sdk.extraRequests = extras.map((ex) => ({ method: ex.request.method, url: ex.request.url, status: ex.response?.status }));
  }

  if (failed) {
    if (isTransportError(error)) throw error;
    const httpError = error instanceof DeapiError && error.statusCode !== undefined;
    // Neither an HTTP error nor anything sent to the endpoint: the SDK's own
    // validation refused the call.
    if (!httpError && targets.length === 0) {
      sdk.error = sdkErrorInfo(error, true);
      return { sdk, targets };
    }
    sdk.error = sdkErrorInfo(error, false);
  }

  const outcome = failed ? outcomeFromError(error, response) : outcomeFromValue(value, kind, response);

  // What the SDK changed in the request (needs the recording).
  if (targets[0]) {
    const formKeys = new Set([...Object.keys(input.params).map(baseKey), ...input.files.map((f) => baseKey(f.field))]);
    const sent = sentKeys(targets[0].request);
    const added = [...sent].filter((k) => !formKeys.has(k));
    const dropped = [...formKeys].filter((k) => !sent.has(k));
    if (added.length > 0) sdk.addedFields = added;
    if (dropped.length > 0) sdk.droppedFields = dropped;
  }

  return { sdk, outcome, value, targets, request: targets[0]?.request };
}

// ── raw transport ───────────────────────────────────────────────

// Outcome of a raw call, read from the response body (raw by definition).
export function outcomeFromRawBody(body: JsonValue, status: number, headers: Record<string, string>): CallOutcome {
  const ok = status >= 200 && status < 300;
  const outcome: CallOutcome = { ok, status, rawResponse: body, rawResponseHeaders: headers };
  const top = isObj(body) ? body : {};
  const data = isObj(top.data) ? top.data : {};
  if (!ok) {
    outcome.error = bodyMessage(top) ?? `HTTP ${status}`;
    return outcome;
  }
  outcome.requestId = str(data.request_id);
  const price = num(data.price) ?? num(top.price);
  if (price !== undefined) {
    outcome.quote = { amount: price, isEstimated: (data.is_estimated ?? top.is_estimated) === true };
  }
  outcome.resultUrl = str(data.result_url);
  outcome.costCredits = num(data.cost_credits) ?? price ?? num(data.balance);
  return outcome;
}

// Raw outcome from a recorded response, or — when nothing was recorded — from
// the value / typed error the low-level client returned.
export function outcomeFromRawCall(call: { value?: unknown; error?: unknown; exchange?: RecordedExchange }): CallOutcome {
  const response = call.exchange?.response;
  if (response) return outcomeFromRawBody(parseResponseText(response), response.status, response.headers);
  if (call.error !== undefined) return outcomeFromError(call.error, undefined);
  return outcomeFromRawBody(asJson(call.value), 200, {});
}
