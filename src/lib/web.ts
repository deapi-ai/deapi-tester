// Web search and web contents (`POST /web/search`, `POST /web/contents`, and
// their free `/price` quotes), ISOMORPHIC (request-engine runs on the server
// and in the page).
//
// Both are synchronous: the results and the charged `cost` are in the
// response, so a row completes at once (like the sync transcription form).
// The sdk transport sends them with client.web.search / contents (and their
// searchPrice / contentsPrice quotes). This module turns the flat form into
// the API body — the request and its quote take the same body, in either
// transport — and reads the per-page results for the row's panel.
import type { JsonValue } from './types';

export const WEB_SEARCH_ENDPOINT = 'web-search';
export const WEB_CONTENTS_ENDPOINT = 'web-contents';

type Obj = { [key: string]: JsonValue };
const isObj = (v: unknown): v is Obj => !!v && typeof v === 'object' && !Array.isArray(v);
const isTrue = (v: unknown) => v === true || v === 'true' || v === '1' || v === 1;

const text = (v: JsonValue | undefined): string | undefined =>
  typeof v === 'string' && v.trim() ? v.trim() : undefined;

const number = (v: JsonValue | undefined): number | undefined => {
  if (typeof v === 'number' && Number.isFinite(v)) return v;
  if (typeof v === 'string' && v.trim() !== '') {
    const n = Number(v);
    return Number.isFinite(n) ? n : undefined;
  }
  return undefined;
};

// One entry per line (or comma): URL lists and domain lists.
export function listOf(v: JsonValue | undefined): string[] {
  if (Array.isArray(v)) return v.filter((x): x is string => typeof x === 'string' && x.trim() !== '').map((x) => x.trim());
  if (typeof v !== 'string') return [];
  return v
    .split(/[\n,]/)
    .map((s) => s.trim())
    .filter(Boolean);
}

// The content options shared by both endpoints: `text` / `excerpts` /
// `summary` toggles with their optional refinements, and `freshness_hours`.
function contentOptions(params: Record<string, JsonValue>): Obj {
  const out: Obj = {};
  if (isTrue(params.text)) {
    const maxLength = number(params.text_max_length);
    out.text = maxLength !== undefined ? { max_length: maxLength } : true;
  }
  if (isTrue(params.excerpts)) {
    const query = text(params.excerpts_query);
    out.excerpts = query ? { query } : true;
  }
  if (isTrue(params.summary)) {
    const query = text(params.summary_query);
    out.summary = query ? { query } : true;
  }
  const freshness = number(params.freshness_hours);
  if (freshness !== undefined) out.freshness_hours = freshness;
  return out;
}

// Web search form -> body. Page content goes under `include` (left out when
// nothing is asked for: links, titles and metadata only).
export function webSearchBody(params: Record<string, JsonValue>): Record<string, JsonValue> {
  const body: Record<string, JsonValue> = { query: typeof params.query === 'string' ? params.query : '' };
  const goal = text(params.goal);
  if (goal) body.goal = goal;
  const mode = text(params.mode);
  if (mode) body.mode = mode;
  const limit = number(params.limit);
  if (limit !== undefined) body.limit = limit;
  const only = listOf(params.only_domains);
  if (only.length > 0) body.only_domains = only;
  const skip = listOf(params.skip_domains);
  if (skip.length > 0) body.skip_domains = skip;
  for (const key of ['published_after', 'published_before', 'country']) {
    const value = text(params[key]);
    if (value) body[key] = value;
  }
  const include = contentOptions(params);
  if (Object.keys(include).length > 0) body.include = include;
  return body;
}

// Web contents form -> body. At least one of text / excerpts / summary is
// required by the API (a 422 otherwise — left to the API to say).
export function webContentsBody(params: Record<string, JsonValue>): Record<string, JsonValue> {
  return { urls: listOf(params.urls), ...contentOptions(params) };
}

// Body for a web endpoint, or undefined for any other endpoint.
export function webBody(endpointId: string, params: Record<string, JsonValue>): Record<string, JsonValue> | undefined {
  if (endpointId === WEB_SEARCH_ENDPOINT) return webSearchBody(params);
  if (endpointId === WEB_CONTENTS_ENDPOINT) return webContentsBody(params);
  return undefined;
}

// ── Reading a response (the row's panel) ──

export interface WebPage {
  url: string;
  // Contents results always carry one; search results are pages that were
  // found, reported as 'ok' here.
  status: string;
  reason?: string;
  title?: string;
  publishedAt?: string;
  textLength?: number;
  excerpts?: number;
  summary?: string;
}

export interface WebResultView {
  requestId?: string;
  cost?: number;
  pages: WebPage[];
  // status -> count (e.g. { ok: 2, not_found: 1 })
  statusCounts: Record<string, number>;
}

// The parsed results of a web search / contents response, or null when the
// body is not one (an error, a quote).
export function readWebResults(body: JsonValue | undefined): WebResultView | null {
  if (!isObj(body) || !Array.isArray(body.results)) return null;
  const pages: WebPage[] = [];
  const statusCounts: Record<string, number> = {};
  for (const item of body.results) {
    if (!isObj(item)) continue;
    const status = typeof item.status === 'string' && item.status ? item.status : 'ok';
    const page: WebPage = { url: typeof item.url === 'string' ? item.url : '', status };
    if (typeof item.reason === 'string' && item.reason) page.reason = item.reason;
    if (typeof item.title === 'string' && item.title) page.title = item.title;
    if (typeof item.published_at === 'string' && item.published_at) page.publishedAt = item.published_at;
    if (typeof item.text === 'string') page.textLength = item.text.length;
    if (Array.isArray(item.excerpts)) page.excerpts = item.excerpts.length;
    if (typeof item.summary === 'string' && item.summary) page.summary = item.summary;
    pages.push(page);
    statusCounts[status] = (statusCounts[status] ?? 0) + 1;
  }
  const cost = typeof body.cost === 'number' && Number.isFinite(body.cost) ? body.cost : undefined;
  const requestId = typeof body.request_id === 'string' ? body.request_id : undefined;
  return { requestId, cost, pages, statusCounts };
}
