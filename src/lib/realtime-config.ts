// Realtime connection settings derived from a profile's fields. Pure functions
// with no Node imports, shared by the server hub (lib/realtime-hub.ts) and the
// browser-side SDK session (components/JobSocketContext.tsx), so both runtimes
// connect exactly the same way.

// The profile fields realtime needs (a subset of ConfigProfile).
export interface RealtimeProfileFields {
  apiUrl: string;
  wsEnabled?: boolean;
  wsClientId?: string;
  wsKey?: string;
  wsHost?: string;
  wsPort?: number;
  wsForceTLS?: boolean;
  wsAuthUrl?: string;
}

export interface RealtimeConnectionSettings {
  baseUrl: string; // SDK baseUrl (API origin, without /api/v2)
  clientId: string;
  wsUrl: string;
  appKey: string;
  authUrl?: string; // undefined = the SDK's default (<baseUrl>/broadcasting/auth)
}

const API_PREFIX_RE = /\/api\/v2\/*$/i;

// The SDK takes the API ORIGIN and adds /api/v2 itself; tester profiles store
// the full API URL including it. (Same rule as lib/deapi-sdk.ts.)
export function sdkBaseUrlOf(apiUrl: string): string {
  const trimmed = apiUrl.trim().replace(/\/+$/, '');
  return API_PREFIX_RE.test(trimmed) ? trimmed.replace(API_PREFIX_RE, '') : trimmed;
}

// ws(s)://host[:port] from the profile's WebSocket fields. A wsHost that is
// already a ws:// or wss:// URL is used as-is.
export function wsUrlOf(profile: RealtimeProfileFields): string {
  const host = (profile.wsHost ?? '').trim().replace(/\/+$/, '');
  if (/^wss?:\/\//i.test(host)) return host;
  const tls = profile.wsForceTLS ?? true;
  const port = profile.wsPort;
  const defaultPort = tls ? 443 : 80;
  return `${tls ? 'wss' : 'ws'}://${host}${port && port !== defaultPort ? `:${port}` : ''}`;
}

// Channel authorization URL to hand the SDK:
// - the profile's explicit wsAuthUrl when set;
// - nothing for a standard ".../api/v2" profile, so the SDK derives
//   <API origin>/broadcasting/auth itself (the path the tester tests);
// - <apiUrl origin>/broadcasting/auth for a profile URL WITHOUT the prefix: the
//   SDK baseUrl is then the full URL and its default would be wrong.
export function authUrlOf(profile: RealtimeProfileFields): string | undefined {
  const explicit = profile.wsAuthUrl?.trim();
  if (explicit) return explicit;
  if (API_PREFIX_RE.test(profile.apiUrl.trim())) return undefined;
  try {
    return `${new URL(profile.apiUrl).origin}/broadcasting/auth`;
  } catch {
    return undefined;
  }
}

// Connection settings, or the reason realtime is off for this profile. Token
// presence is checked by the caller (it is not part of these fields).
export function realtimeSettingsOf(
  profile: RealtimeProfileFields
): { settings: RealtimeConnectionSettings } | { disabled: string } {
  if (profile.wsEnabled === false) return { disabled: 'WebSocket disabled for this profile' };
  const clientId = (profile.wsClientId ?? '').trim();
  if (!clientId) return { disabled: 'No Client ID configured for this profile' };
  const appKey = (profile.wsKey ?? '').trim();
  if (!appKey || !(profile.wsHost ?? '').trim()) {
    return { disabled: 'WebSocket key/host not configured for this profile' };
  }
  return {
    settings: {
      baseUrl: sdkBaseUrlOf(profile.apiUrl),
      clientId,
      wsUrl: wsUrlOf(profile),
      appKey,
      authUrl: authUrlOf(profile),
    },
  };
}

function escapeRegExp(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

// Text shown to the user or logged, without the token (anywhere) or the Client
// ID (as a channel name; a short numeric ID is not replaced inside other
// numbers). The SDK already redacts both from its errors; this is a backstop.
export function scrubSecrets(text: string, secrets: { token?: string; clientId?: string }): string {
  let out = text;
  if (secrets.token) out = out.replace(new RegExp(escapeRegExp(secrets.token), 'g'), '***');
  if (secrets.clientId) {
    out = out.replace(new RegExp(`(client\\.)${escapeRegExp(secrets.clientId)}(?![\\w-])`, 'g'), '$1***');
  }
  return out;
}

export type RealtimeConnectionState =
  | 'disabled' // no usable WebSocket configuration (or the session runs elsewhere)
  | 'connecting' // first connect in progress (SDK state "connecting")
  | 'connected' // channel subscription live (SDK "connected")
  | 'reconnecting' // was live, the SDK is reconnecting (SDK "reconnecting")
  | 'error'; // connect failed or the SDK gave up (SDK "failed"); retried later

// Where the SDK Realtime session runs: the tester server (relayed over SSE) or
// the page itself.
export type RealtimeRuntime = 'server' | 'browser';

// Realtime state snapshot. Never contains the token or the Client ID.
export interface RealtimeState {
  state: RealtimeConnectionState;
  runtime?: RealtimeRuntime;
  profileId?: string;
  message?: string; // why disabled / the last connection error
  errorName?: string; // e.g. RealtimeError, AuthenticationError
  closeCode?: number; // RealtimeError.closeCode (Pusher close code)
  statusCode?: number; // HTTP status of a refused channel authorization
  retryInMs?: number; // set with state "error": retried after this delay
  since: number; // ms epoch of the last state change
}

export type ErrorFields = Pick<RealtimeState, 'message' | 'errorName' | 'closeCode' | 'statusCode'>;

// Error details for a RealtimeState (duck-typed so it works with any copy of
// the SDK's error classes).
export function errorFields(error: unknown, secrets: { token?: string; clientId?: string }): ErrorFields {
  const out: ErrorFields = {
    message: scrubSecrets(error instanceof Error ? error.message : String(error), secrets),
    errorName: error instanceof Error ? error.name : undefined,
  };
  if (error && typeof error === 'object') {
    const { closeCode, statusCode } = error as { closeCode?: unknown; statusCode?: unknown };
    if (typeof closeCode === 'number') out.closeCode = closeCode;
    if (typeof statusCode === 'number') out.statusCode = statusCode;
  }
  return out;
}
