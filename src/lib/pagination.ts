import { DeapiSession, errorBodyOf, errorMessage, httpStatusOf, parseResponseText } from './sdk-traffic';

// Shared pagination walker for deAPI list endpoints.
//
// deAPI paginates Laravel-style: responses carry `meta.current_page` /
// `meta.last_page`, and the query accepts `page` + `limit`. Two quirks, both
// verified against the live API:
//   - `per_page` is accepted but SILENTLY IGNORED — only `limit` has an effect.
//   - `limit` is capped at 50 server-side (limit=100 still returns per_page=50),
//     so collecting more than 50 items ALWAYS requires walking pages.
export const PAGE_LIMIT = 50;
export const MAX_PAGES = 20;

export interface PaginationMeta {
  current_page?: number;
  last_page?: number;
  per_page?: number;
  total?: number;
  [key: string]: unknown;
}

interface PaginatedPage {
  data?: unknown[];
  meta?: PaginationMeta;
}

export type FetchAllPagesResult =
  | {
      ok: true;
      data: unknown[];
      meta?: PaginationMeta;
      pagesFetched: number;
      truncated: boolean;
    }
  | { ok: false; status: number; body: Record<string, unknown> };

interface FetchAllPagesOptions {
  // Extra query params carried onto every page request. `page` and `limit` are
  // always set by this function and cannot be overridden.
  query?: Record<string, string>;
  signal?: AbortSignal;
}

// Walk every page of a paginated deAPI GET endpoint (through the SDK's
// low-level HTTP client) and concatenate the items. `path` is relative to the
// API URL (e.g. "/models"). Stops early (with `truncated: true`) at MAX_PAGES
// so a bad `last_page` can never spin forever. Any non-OK / non-JSON page
// aborts the walk and is returned verbatim so the caller can surface the real
// API error. Network failures (no HTTP response at all) are thrown.
export async function fetchAllPages(
  session: DeapiSession,
  path: string,
  options?: FetchAllPagesOptions
): Promise<FetchAllPagesResult> {
  const { client, recorder } = session;
  const data: unknown[] = [];
  let meta: PaginationMeta | undefined;
  let page = 1;
  let lastPage = 1;

  while (page <= lastPage && page <= MAX_PAGES) {
    const query: Record<string, string> = {
      ...options?.query,
      limit: String(PAGE_LIMIT),
      page: String(page),
    };

    const call = await recorder.run(() =>
      client.http.get<unknown>(path, { params: query, signal: options?.signal })
    );
    if (call.error !== undefined) {
      // The page's body for the caller: recorded raw text when there is one,
      // else the SDK error's parsed body. A 200 that isn't JSON is an upstream
      // fault, not a client error.
      const response = call.exchange?.response;
      const status = response?.status ?? httpStatusOf(call.error) ?? 502;
      const errBody = errorBodyOf(call.error);
      const body = response
        ? parseResponseText(response)
        : Object.keys(errBody).length > 0 ? errBody : { error: errorMessage(call.error) };
      return {
        ok: false,
        status: status >= 400 ? status : 502,
        body: (body && typeof body === 'object' && !Array.isArray(body) ? body : {}) as Record<string, unknown>,
      };
    }

    const pageBody = call.value as PaginatedPage;
    data.push(...(pageBody.data ?? []));
    meta = pageBody.meta;
    lastPage = pageBody.meta?.last_page ?? 1;
    page += 1;
  }

  const truncated = page > MAX_PAGES && page <= lastPage;
  if (truncated) {
    console.warn(
      `[deapi-tester] pagination stopped at ${MAX_PAGES} pages (last_page=${lastPage}) for ${path}`
    );
  }

  return { ok: true, data, meta, pagesFetched: page - 1, truncated };
}
