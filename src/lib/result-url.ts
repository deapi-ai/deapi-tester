// Every result the UI shows or opens goes through the tester's /api/result
// route (the SDK's downloadStream), never straight to deAPI's storage host.
// Client-safe: no server imports.
export function resultMediaUrl(resultUrl: string): string {
  return `/api/result?url=${encodeURIComponent(resultUrl)}`;
}
