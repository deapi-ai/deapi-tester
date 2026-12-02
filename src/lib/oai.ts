// The OpenAI-compatible API (OAI) endpoints, ISOMORPHIC (request-engine runs
// on the server and in the page).
//
// OAI is a separate base URL per profile (`oaiUrl`, e.g.
// https://oai.deapi.ai/v1) that takes the same API token. Chat and the model
// list go through the SDK's client.chat (the client's `oaiBaseUrl`, sdk
// transport); transcription has no SDK method and, like every OAI endpoint in
// the raw transport, is sent with the low-level client.http.request on a
// session built for `oaiUrl` (the recording fetch maps the SDK's "/api/v2"
// prefix away, see resolveSdkBase). Either way this module shapes the request
// body and reads the recorded answer:
//   - chat: form fields -> an OpenAI `messages` body (stream asks for usage);
//   - a streamed (SSE) answer -> its events, the assembled text and the final
//     usage chunk;
//   - the cost check: `usage.cost` against the `X-DeAPI-Cost` header (the
//     header is only sent without streaming);
//   - OpenAI error envelopes ({"error": {message, code}}) -> one message.
import type { RecordedResponse } from './sdk-traffic';
import { parseResponseText } from './sdk-traffic';
import type { JsonValue } from './types';

type Obj = { [key: string]: JsonValue };
const isObj = (v: unknown): v is Obj => !!v && typeof v === 'object' && !Array.isArray(v);
const isTrue = (v: unknown) => v === true || v === 'true' || v === '1' || v === 1;

export const OAI_CHAT_ENDPOINT = 'oai-chat';

// Why an OAI endpoint has no typed SDK method (inspector + sdk-dispatch).
export const OAI_RAW_REASON =
  'OpenAI-compatible transcription: no SDK method (client.http.request on the profile OAI URL)';

// Chat form -> OpenAI chat body. `message` (+ optional `system`) become
// `messages`; numeric fields typed in the form arrive as strings; empty
// optional fields are left out; a streamed call asks for the final usage chunk
// (`stream_options.include_usage`), the only place a stream reports its cost.
export function oaiChatBody(params: Record<string, JsonValue>): Record<string, JsonValue> {
  const { message, system, ...rest } = params;
  const body: Record<string, JsonValue> = {};
  for (const [key, value] of Object.entries(rest)) {
    if (value === '' || value === null || value === undefined) continue;
    body[key] = value;
  }
  const messages: JsonValue[] = [];
  if (typeof system === 'string' && system.trim()) messages.push({ role: 'system', content: system });
  messages.push({ role: 'user', content: typeof message === 'string' ? message : String(message ?? '') });
  body.messages = messages;

  for (const key of ['max_tokens', 'temperature']) {
    const value = body[key];
    if (typeof value === 'string') {
      const n = Number(value);
      if (Number.isFinite(n)) body[key] = n;
      else delete body[key];
    }
  }
  if (isTrue(body.stream)) {
    body.stream = true;
    body.stream_options = { include_usage: true };
  } else {
    delete body.stream;
  }
  return body;
}

// Multipart OAI form: empty optional fields are not sent (an empty
// `language` or `timestamp_granularities[]` is not the same as none).
export function dropEmptyFormFields(form: FormData): void {
  const empty: string[] = [];
  form.forEach((value, key) => {
    if (typeof value === 'string' && value.trim() === '') empty.push(key);
  });
  for (const key of empty) form.delete(key);
}

export interface OaiCostCheck {
  usage_cost: number | null;
  header_cost: number | null;
  // match: both present and equal; stream_usage_cost: a stream reported
  // usage.cost (it has no header by design); otherwise what is missing / wrong.
  result: 'match' | 'mismatch' | 'stream_usage_cost' | 'missing_usage_cost' | 'missing_header' | 'missing_both';
}

function headerCost(headers: Record<string, string>): number | null {
  const raw = headers['x-deapi-cost'] ?? headers['X-DeAPI-Cost'];
  if (raw === undefined) return null;
  const n = Number(raw);
  return Number.isFinite(n) ? n : null;
}

function usageCost(body: unknown): number | null {
  if (!isObj(body) || !isObj(body.usage)) return null;
  const cost = body.usage.cost;
  return typeof cost === 'number' && Number.isFinite(cost) ? cost : null;
}

export function costCheck(usage: number | null, header: number | null, stream: boolean): OaiCostCheck {
  let result: OaiCostCheck['result'];
  if (stream) {
    result = usage !== null ? 'stream_usage_cost' : 'missing_usage_cost';
  } else if (usage !== null && header !== null) {
    // The header is the same figure written as a plain decimal; JSON may use
    // an exponent (6.3e-7). Compare as numbers.
    result = Math.abs(usage - header) <= 1e-12 * Math.max(1, Math.abs(usage)) ? 'match' : 'mismatch';
  } else if (usage === null && header === null) {
    result = 'missing_both';
  } else {
    result = usage === null ? 'missing_usage_cost' : 'missing_header';
  }
  return { usage_cost: usage, header_cost: header, result };
}

// Max SSE events kept on the job row (the assembled text is always complete).
const MAX_EVENTS = 200;

interface StreamSummary {
  events: JsonValue[];
  eventCount: number;
  done: boolean;
  content: string;
  reasoning: string;
  finishReason: string | null;
  usage: JsonValue;
  error: JsonValue;
}

export function parseSse(text: string): StreamSummary {
  const out: StreamSummary = {
    events: [],
    eventCount: 0,
    done: false,
    content: '',
    reasoning: '',
    finishReason: null,
    usage: null,
    error: null,
  };
  for (const line of text.split(/\r?\n/)) {
    if (!line.startsWith('data:')) continue;
    const data = line.slice(5).trim();
    if (!data) continue;
    if (data === '[DONE]') {
      out.done = true;
      continue;
    }
    let event: JsonValue;
    try {
      event = JSON.parse(data) as JsonValue;
    } catch {
      event = data;
    }
    out.eventCount += 1;
    if (out.events.length < MAX_EVENTS) out.events.push(event);
    if (!isObj(event)) continue;
    if (event.error !== undefined) out.error = event.error;
    if (isObj(event.usage)) out.usage = event.usage;
    const choice = Array.isArray(event.choices) && isObj(event.choices[0]) ? event.choices[0] : undefined;
    if (!choice) continue;
    const delta = isObj(choice.delta) ? choice.delta : {};
    if (typeof delta.content === 'string') out.content += delta.content;
    if (typeof delta.reasoning_content === 'string') out.reasoning += delta.reasoning_content;
    if (typeof choice.finish_reason === 'string') out.finishReason = choice.finish_reason;
  }
  return out;
}

export interface OaiReading {
  rawResponse: JsonValue;
  error?: string;
  costCredits?: number;
}

// "<code>: <message>" of an OpenAI error envelope, or undefined.
function oaiErrorMessage(body: unknown): string | undefined {
  if (!isObj(body) || !isObj(body.error)) return undefined;
  const { message, code, type } = body.error;
  const label = typeof code === 'string' && code ? code : typeof type === 'string' ? type : '';
  const text = typeof message === 'string' ? message : '';
  if (!label && !text) return undefined;
  return label && text ? `${label}: ${text}` : label || text;
}

// Read one OAI answer: SSE, JSON or plain text (response_format=text). The
// API payload is kept as sent; what the tester worked out goes under `_tester`.
export function readOaiResponse(response: RecordedResponse): OaiReading {
  const contentType = (response.headers['content-type'] ?? '').toLowerCase();
  const header = headerCost(response.headers);

  if (contentType.includes('text/event-stream')) {
    const s = parseSse(response.text);
    const usage = usageCost({ usage: s.usage });
    return {
      rawResponse: {
        _tester: {
          stream: true,
          events: s.eventCount,
          done: s.done,
          content: s.content,
          ...(s.reasoning ? { reasoning_content: s.reasoning } : {}),
          finish_reason: s.finishReason,
          usage: s.usage,
          cost_check: { ...costCheck(usage, header, true) },
          ...(s.eventCount > s.events.length ? { events_truncated_to: s.events.length } : {}),
        },
        events: s.events,
      },
      error: s.error !== null ? (oaiErrorMessage({ error: s.error }) ?? 'error event in stream') : undefined,
      costCredits: usage ?? undefined,
    };
  }

  const body: JsonValue = contentType.includes('json')
    ? parseResponseText(response)
    : { text: response.text };
  const error = response.status >= 400 ? oaiErrorMessage(body) : undefined;
  if (response.status >= 400) return { rawResponse: body, error };

  const usage = usageCost(body);
  const check = costCheck(usage, header, false);
  const rawResponse: JsonValue = isObj(body)
    ? { ...body, _tester: { cost_check: { ...check } } }
    : body;
  return { rawResponse, costCredits: usage ?? header ?? undefined };
}
