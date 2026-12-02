// Core of the balance and job-status routes, SDK-FIRST and free of storage /
// Next.js so it can be exercised directly (scripts/check-sdk-first.mjs).
//
// sdk transport: the UI payload and the history fields come from the SDK's
// typed values (Balance from client.balance(), JobResult from
// client.jobs.status()) or its typed errors (DeapiError.statusCode / body).
// The recorded raw exchange only fills the inspector, and everything works when
// nothing was recorded. raw transport: client.request(), read from the body.
import {
  DeapiSession,
  errorBodyOf,
  errorMessage,
  httpStatusOf,
  isHttpError,
  isLocalSdkError,
  parseResponseText,
  typedErrorMessage,
} from './sdk-traffic';
import { asJson, outcomeFromError, outcomeFromRawCall } from './proxy-sdk';
import { ApiTransport, Job, JsonValue } from './types';

type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj => !!v && typeof v === 'object' && !Array.isArray(v);
const str = (v: unknown) => (typeof v === 'string' && v ? v : undefined);

export interface RouteResult {
  status: number;
  body: JsonValue;
}

// ── Balance ─────────────────────────────────────────────────────

export interface BalanceResult extends RouteResult {
  // For the optional history row (createJob): what to store on it.
  history: Partial<Job>;
}

export async function balanceCore(session: DeapiSession, transport: ApiTransport): Promise<BalanceResult> {
  const { client, recorder } = session;
  // Throws only on a transport failure (no HTTP response).
  const call =
    transport === 'sdk'
      ? await recorder.run(() => client.balance())
      : await recorder.run(() => client.request('GET', 'account/balance'));
  const exchange = call.exchange;
  const recorded: Partial<Job> = exchange
    ? { rawRequest: exchange.request, rawResponseHeaders: exchange.response?.headers }
    : {};

  if (call.error !== undefined) {
    const outcome = outcomeFromError(call.error, exchange?.response);
    return {
      status: outcome.status,
      body: { error: outcome.error ?? `HTTP ${outcome.status}` },
      history: { ...recorded, rawResponse: outcome.rawResponse, status: 'failed', error: outcome.error },
    };
  }

  if (transport === 'sdk') {
    // UI gets the SDK's Balance ({ balance, ... }); the raw body is inspector-only.
    const balance = asJson(call.value);
    const amount = isObj(call.value) && typeof call.value.balance === 'number' ? call.value.balance : undefined;
    return {
      status: 200,
      body: balance,
      history: {
        ...recorded,
        rawResponse: exchange?.response ? parseResponseText(exchange.response) : balance,
        status: 'completed',
        costCredits: amount,
      },
    };
  }

  const outcome = outcomeFromRawCall(call);
  return {
    status: outcome.ok ? 200 : outcome.status,
    body: outcome.ok ? outcome.rawResponse : { error: outcome.error ?? `HTTP ${outcome.status}` },
    history: {
      ...recorded,
      rawResponse: outcome.rawResponse,
      status: outcome.ok ? 'completed' : 'failed',
      costCredits: outcome.costCredits,
    },
  };
}

// ── Job status ──────────────────────────────────────────────────

// deAPI reports what a request actually cost on the job status, but only once
// the request is terminal (`price` is null while it runs). For partner models
// the charge settles after inference, so `is_estimated` can still be true.
function readFinalPrice(result: Obj): Job['finalPrice'] {
  const price = result.price;
  if (!isObj(price) || typeof price.amount !== 'number') return undefined;
  return { amount: price.amount, isEstimated: price.is_estimated === true };
}

// Inline prompt booster (`enhance_prompt`) outcome; non-null once the boost ran.
function readPromptBoost(result: Obj): Job['promptBoost'] {
  const boost = result.prompt_boost;
  if (!isObj(boost)) return undefined;
  const s = (v: unknown) => (typeof v === 'string' ? v : null);
  return {
    prompt: s(boost.prompt),
    promptOriginal: s(boost.prompt_original),
    negativePrompt: s(boost.negative_prompt),
    negativePromptOriginal: s(boost.negative_prompt_original),
  };
}

// History fields of a job from its status (a JobResult, or the raw `data`
// object — same field names). deAPI statuses: pending, processing, done, error.
export function jobUpdateFromResult(result: Obj, rawResponse: JsonValue): Partial<Job> {
  const fields: Partial<Job> = { rawResponse };
  const finalPrice = readFinalPrice(result);
  if (finalPrice) fields.finalPrice = finalPrice;
  if (result.prompt_boosted !== undefined && result.prompt_boosted !== null) {
    fields.promptBoosted = result.prompt_boosted === true;
  }
  const promptBoost = readPromptBoost(result);
  if (promptBoost) fields.promptBoost = promptBoost;

  const status = result.status;
  if (status === 'done') {
    fields.status = 'completed';
    fields.resultUrl = str(result.result_url);
    fields.completedAt = new Date().toISOString();
    if (typeof result.cost_credits === 'number') fields.costCredits = result.cost_credits;
  } else if (status === 'error') {
    // v2 reports failures via error_reason / error_code.
    fields.status = 'failed';
    fields.error =
      str(result.error_reason) ??
      str(result.error_message) ??
      str(result.error) ??
      (str(result.error_code) ? `Error: ${result.error_code}` : undefined);
    fields.completedAt = new Date().toISOString();
  } else {
    // A queued job stays 'pending' until a worker actually starts.
    fields.status =
      status === 'pending' || status === 'queued' || status === 'in_queue' || status === 'waiting'
        ? 'pending'
        : 'processing';
  }
  return fields;
}

export interface JobStatusResult extends RouteResult {
  // History fields for the job with this request_id (absent on an error).
  update?: Partial<Job>;
}

// One job status fetch. The UI payload keeps the `{ data: <status> }` envelope
// the jobs panel reads; in the sdk transport `data` is the SDK's JobResult.
export async function jobStatusCore(
  session: DeapiSession,
  requestId: string,
  transport: ApiTransport
): Promise<JobStatusResult> {
  const { client, recorder } = session;
  let call;
  try {
    call =
      transport === 'sdk'
        ? await recorder.run(() => client.jobs.status(requestId))
        : await recorder.run(() => client.request('GET', `jobs/${encodeURIComponent(requestId)}`));
  } catch (err) {
    // The SDK refuses an id it would not put into a URL (only letters, digits,
    // `-` and `_`) before sending anything: a bad request, not a server fault.
    if (isLocalSdkError(err)) return { status: 400, body: { error: `Invalid request id: ${errorMessage(err)}` } };
    throw err;
  }
  const response = call.exchange?.response;

  if (call.error !== undefined) {
    const err = call.error;
    if (isHttpError(err)) {
      // The API's error body as sent (e.g. 404 { message }), plus the tester's
      // message as `error` (with the 429 wait, every field error) when the
      // body has no `error` of its own.
      const body: Record<string, JsonValue> = {};
      for (const [key, value] of Object.entries(errorBodyOf(err))) body[key] = asJson(value);
      if (typeof body.error !== 'string') body.error = typedErrorMessage(err);
      return { status: httpStatusOf(err) as number, body };
    }
    const outcome = outcomeFromError(err, response);
    return { status: outcome.status, body: { error: outcome.error ?? 'Request failed' } };
  }

  if (transport === 'sdk') {
    const result = isObj(call.value) ? call.value : {};
    const body: JsonValue = { data: asJson(result) };
    const inspector = response ? parseResponseText(response) : body;
    return { status: 200, body, update: jobUpdateFromResult(result, inspector) };
  }

  const outcome = outcomeFromRawCall(call);
  const raw = outcome.rawResponse;
  const data = isObj(raw) && isObj(raw.data) ? raw.data : isObj(raw) ? raw : {};
  return { status: 200, body: raw, update: jobUpdateFromResult(data, raw) };
}
