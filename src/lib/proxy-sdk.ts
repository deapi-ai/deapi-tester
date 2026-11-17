// The proxy's sdk transport: run one typed SDK call (see sdk-dispatch) and pick
// out of the recorded traffic what the tester reports — the request the SDK
// sent to the endpoint, its raw response, any extra requests the SDK made on
// the side (e.g. the model catalogue it reads to fill defaults), and the SDK's
// error (typed HTTP error, or a local validation error with no request at all).
import { DeapiSession, RecordedExchange, RecordedRequest, RecordedResponse, requestPath, sdkErrorInfo } from './deapi-sdk';
import { DispatchInput, SdkBinding } from './sdk-dispatch';
import { JsonValue, SdkCallInfo } from './types';

export interface SdkSendResult {
  sdk: SdkCallInfo;
  // The SDK method's return value (e.g. the merged model list of listAll).
  value?: unknown;
  // Requests the SDK sent to the endpoint itself (several for a page walk).
  targets: RecordedExchange[];
  // The endpoint's response (the last one). Absent when the SDK rejected the
  // call locally — then `sdk.error.local` is true and nothing was sent.
  response?: RecordedResponse;
  // The first request to the endpoint, for the inspector.
  request?: RecordedRequest;
}

// The SDK and the API spell array fields `images[]` / `loras[0][name]`; the
// form calls them `images` / `loras`.
function baseKey(key: string): string {
  return key.replace(/\[.*$/, '');
}

// Field names the SDK actually sent: body keys plus query keys.
function sentKeys(request: RecordedRequest): Set<string> {
  const keys = new Set<string>();
  const body = request.body;
  if (body && typeof body === 'object' && !Array.isArray(body)) {
    for (const key of Object.keys(body)) if (key !== '_type') keys.add(baseKey(key));
  }
  try {
    new URL(request.url).searchParams.forEach((_, key) => keys.add(baseKey(key)));
  } catch {
    // not a URL: no query keys
  }
  return keys;
}

function isTransportError(error: unknown): boolean {
  if (!(error instanceof Error)) return false;
  return error.name === 'NetworkError' || error.name === 'AbortError' || error.name === 'TimeoutError';
}

// Run `binding` and report it. `targetPath` is the endpoint path with path
// params filled in (e.g. "/jobs/abc"); requests to other paths are extras.
// Throws only when the endpoint request failed without an HTTP response
// (network error, timeout, abort), like the raw transport does.
export async function sendViaSdk(
  session: DeapiSession,
  binding: SdkBinding,
  input: DispatchInput,
  targetPath: string,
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

  const sdk: SdkCallInfo = { transport: 'sdk', method: binding.method, fillModelDefaults };
  if (extras.length > 0) {
    sdk.extraRequests = extras.map((ex) => ({
      method: ex.request.method,
      url: ex.request.url,
      status: ex.response?.status,
    }));
  }

  const last = targets[targets.length - 1];
  if (!last) {
    // Nothing reached the endpoint. A transport failure is reported like the
    // raw transport reports it; anything else is the SDK's own validation.
    if (failed && isTransportError(error)) throw error;
    if (!failed) throw new Error(`${binding.method} returned without calling ${targetPath}`);
    sdk.error = sdkErrorInfo(error, true);
    return { sdk, targets };
  }
  if (!last.response) throw error ?? new Error('No response from API');

  if (failed) sdk.error = sdkErrorInfo(error, false);

  // What the SDK changed: fields it added (e.g. model defaults) or did not send.
  const formKeys = new Set([
    ...Object.keys(input.params).map(baseKey),
    ...input.files.map((f) => baseKey(f.field)),
  ]);
  const sent = sentKeys(targets[0].request);
  const added = [...sent].filter((k) => !formKeys.has(k));
  const dropped = [...formKeys].filter((k) => !sent.has(k));
  if (added.length > 0) sdk.addedFields = added;
  if (dropped.length > 0) sdk.droppedFields = dropped;

  return { sdk, value, targets, response: last.response, request: targets[0].request };
}

// Readable value for a JSON response field that may be anything.
export function asJson(value: unknown): JsonValue {
  return JSON.parse(JSON.stringify(value ?? null)) as JsonValue;
}
