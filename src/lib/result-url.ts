import { SdkRuntime } from './types';

// Where the UI loads / opens a result from.
// - SDK on the server (default): through the tester's /api/result route (the
//   SDK's downloadStream), never straight from deAPI's storage host.
// - SDK in the browser: the storage URL itself — in that mode the page talks
//   to deAPI and its storage directly by design (the SDK's own downloads use
//   the same unauthenticated GET), so media elements load it as-is.
// Client-safe: no server imports.
export function resultMediaUrl(resultUrl: string, runtime: SdkRuntime = 'server'): string {
  return runtime === 'browser' ? resultUrl : `/api/result?url=${encodeURIComponent(resultUrl)}`;
}
