// Every result the UI shows or opens (img / video / audio / links) goes through
// the tester's /api/result route — the SDK's client.downloadStream on the
// server, Range requests passed on, nothing held in memory — in BOTH "SDK runs
// on" modes, never straight to deAPI's storage host. (The Download button in
// browser mode uses the in-page client.download instead; see lib/browser-sdk.)
// Client-safe: no server imports.
export function resultMediaUrl(resultUrl: string): string {
  return `/api/result?url=${encodeURIComponent(resultUrl)}`;
}
