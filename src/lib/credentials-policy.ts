// Who may read the active profile's API token ("SDK runs on: browser"), as a
// pure function so scripts/check-no-bypass.mjs can exercise every case. Used by
// GET /api/browser-credentials. Edge-safe, no Node imports.
import { isLocalRequest } from './local-request';
import { AppConfigFull } from './types';

export const NO_STORE = { 'Cache-Control': 'no-store, no-cache, must-revalidate, private' };

export interface CredentialsAnswer {
  status: number;
  body: Record<string, unknown>;
  headers: Record<string, string>;
}

// A request made by a page of another site (the browser says so): never
// answered, even when it reaches localhost. Requests without these headers
// (curl, the tester's own fetch in older browsers) fall back to the Host checks.
function isCrossSite(headers: Headers): boolean {
  const site = headers.get('sec-fetch-site');
  if (site && site !== 'same-origin' && site !== 'none') return true;
  const origin = headers.get('origin');
  if (origin) {
    try {
      return !isLocalRequest(new Headers({ host: new URL(origin).host }));
    } catch {
      return true;
    }
  }
  return false;
}

// Only in browser mode, only to a local same-origin request, never cached.
// Everything else gets a 403 without any secret.
export function browserCredentialsAnswer(headers: Headers, config: AppConfigFull): CredentialsAnswer {
  if (!isLocalRequest(headers) || isCrossSite(headers)) {
    return { status: 403, body: { error: 'Forbidden' }, headers: NO_STORE };
  }
  if (config.sdkRuntime !== 'browser') {
    return {
      status: 403,
      body: { mode: 'server', error: 'The SDK runs on the server (Settings → SDK runs on)' },
      headers: NO_STORE,
    };
  }
  const profile = config.profiles.find((p) => p.id === config.activeProfileId) ?? config.profiles[0];
  if (!profile) {
    return { status: 404, body: { error: 'No profile configured' }, headers: NO_STORE };
  }
  // Realtime: only the WebSocket overrides the profile actually sets (the SDK
  // discovers the rest from GET /websocket), so a profile without a Client ID
  // sends none to the page.
  const realtime: Record<string, unknown> = { wsEnabled: profile.wsEnabled };
  for (const key of ['wsClientId', 'wsKey', 'wsHost', 'wsAuthUrl'] as const) {
    const value = profile[key]?.trim();
    if (value) realtime[key] = value;
  }
  if (realtime.wsHost) {
    realtime.wsPort = profile.wsPort;
    realtime.wsForceTLS = profile.wsForceTLS;
  }
  return {
    status: 200,
    body: {
      mode: 'browser',
      profileId: profile.id,
      apiUrl: profile.apiUrl,
      apiToken: profile.apiToken,
      oaiUrl: profile.oaiUrl ?? '',
      ...realtime,
      apiTransport: config.apiTransport === 'raw' ? 'raw' : 'sdk',
      sdkFillModelDefaults: config.sdkFillModelDefaults !== false,
    },
    headers: NO_STORE,
  };
}
