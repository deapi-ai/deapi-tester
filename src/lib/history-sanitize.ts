// Defence in depth for jobs written by the page ("SDK runs on: browser",
// PUT / PATCH /api/history): the in-page recorder masks already; never store a
// token, webhook secret or realtime Client ID in clear. Isomorphic, so
// scripts/check-sdk-first.mjs can run it.
import { maskRealtimeIdsDeep, maskSecretFields } from './sdk-traffic';
import { Job } from './types';

export function sanitizeJobWrite(update: Partial<Job>): Partial<Job> {
  const out: Partial<Job> = { ...update };
  if (out.params) out.params = maskSecretFields(out.params);
  if (out.rawRequest) {
    const headers: Record<string, string> = {};
    for (const [key, value] of Object.entries(out.rawRequest.headers ?? {})) {
      headers[key] = key.toLowerCase() === 'authorization' ? 'Bearer ***' : value;
    }
    out.rawRequest = {
      ...out.rawRequest,
      url: maskRealtimeIdsDeep(out.rawRequest.url),
      headers,
      body: maskRealtimeIdsDeep(maskSecretFields(out.rawRequest.body)),
    };
  }
  if (out.rawResponse !== undefined) out.rawResponse = maskRealtimeIdsDeep(out.rawResponse);
  return out;
}
