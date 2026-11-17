// Server-side realtime hub: ONE deAPI SDK `Realtime` session (WebSocket) for the
// active profile, fanned out to any number of subscribers (the /api/events SSE
// streams, one per open browser tab).
//
// - The session is built from `createDeapiClient(profile)` +
//   `client.realtime(clientId, { wsUrl, appKey, authUrl, onStateChange })`, so the
//   tester exercises the SDK's own WebSocket code (handshake, channel auth,
//   keepalive, reconnects) and relays the SDK's own connection states.
// - It lives on `globalThis` so Next dev HMR re-evaluating this module does not
//   open a second socket.
// - It is closed when the last subscriber leaves (after a grace period, so a page
//   reload does not reconnect) and replaced when the active profile changes.
// - Reconnecting a live session is the SDK's job. The hub only retries the
//   INITIAL connect (or a session the SDK gave up on) while someone listens.
//
// Server-only: the API token and the Client ID never leave this module. The SDK
// redacts both from its errors; the hub scrubs every message once more anyway.
import { createHash } from 'crypto';
import {
  DeapiError,
  RealtimeError,
  type JobStatusEvent,
  type Realtime,
  type RealtimeStateChange,
} from 'deapi-sdk';
import { getActiveProfile, resolveWsAuthUrl } from './config';
import { createDeapiClient } from './deapi-sdk';
import { ConfigProfile } from './types';

export type { JobStatusEvent };

export type RealtimeConnectionState =
  | 'disabled' // the active profile has no usable WebSocket configuration
  | 'connecting' // first connect in progress (SDK state "connecting")
  | 'connected' // channel subscription live (SDK "connected")
  | 'reconnecting' // was live, the SDK is reconnecting (SDK "reconnecting")
  | 'error'; // connect failed or the SDK gave up (SDK "failed"); the hub retries later

// Snapshot sent to the browser. Never contains the token or the Client ID.
export interface RealtimeState {
  state: RealtimeConnectionState;
  profileId?: string;
  message?: string; // why disabled / the last connection error
  errorName?: string; // e.g. RealtimeError, AuthenticationError
  closeCode?: number; // RealtimeError.closeCode (Pusher close code)
  statusCode?: number; // HTTP status of a refused channel authorization
  retryInMs?: number; // set with state "error": the hub retries after this delay
  since: number; // ms epoch of the last state change
}

export interface RealtimeSubscriber {
  onEvent: (event: JobStatusEvent) => void;
  onState: (state: RealtimeState) => void;
}

// How long a session outlives its last subscriber.
const IDLE_GRACE_MS = 10_000;
// Retry delay after a failed connect / a session the SDK stopped.
const RETRY_DELAY_MS = 30_000;
// How often the active profile is re-read while someone listens (a profile
// switch made elsewhere replaces the session).
const PROFILE_CHECK_MS = 5_000;

const API_PREFIX_RE = /\/api\/v2\/*$/i;

interface SessionSpec {
  key: string; // hash of everything that identifies the connection
  profileId: string;
  apiUrl: string;
  apiToken: string;
  clientId: string;
  wsUrl: string;
  appKey: string;
  authUrl?: string; // undefined = the SDK's default (<API origin>/broadcasting/auth)
}

interface Session {
  spec: SessionSpec;
  rt?: Realtime;
  abort: AbortController;
}

type ErrorFields = Pick<RealtimeState, 'message' | 'errorName' | 'closeCode' | 'statusCode'>;

// ws(s)://host[:port] from the profile's WebSocket fields. A wsHost that is
// already a ws:// or wss:// URL is used as-is.
function wsUrlOf(profile: ConfigProfile): string {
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
// - <apiUrl origin>/broadcasting/auth for a profile URL WITHOUT the prefix:
//   deapi-sdk.ts then passes the full URL as the SDK baseUrl, and the SDK
//   default would wrongly become "<apiUrl>/broadcasting/auth".
function authUrlOf(profile: ConfigProfile): string | undefined {
  if (profile.wsAuthUrl?.trim()) return resolveWsAuthUrl(profile);
  if (API_PREFIX_RE.test(profile.apiUrl.trim())) return undefined;
  return resolveWsAuthUrl(profile) || undefined;
}

type SpecResult = { spec: SessionSpec } | { disabled: string; profileId?: string };

function specFor(profile: ConfigProfile | undefined): SpecResult {
  if (!profile) return { disabled: 'No active profile' };
  const profileId = profile.id;
  if (profile.wsEnabled === false) return { disabled: 'WebSocket disabled for this profile', profileId };
  const clientId = (profile.wsClientId ?? '').trim();
  if (!clientId) return { disabled: 'No Client ID configured for this profile', profileId };
  if (!profile.apiToken?.trim()) return { disabled: 'API token not configured', profileId };
  const appKey = (profile.wsKey ?? '').trim();
  if (!appKey || !(profile.wsHost ?? '').trim()) {
    return { disabled: 'WebSocket key/host not configured for this profile', profileId };
  }
  const wsUrl = wsUrlOf(profile);
  const authUrl = authUrlOf(profile);
  const key = createHash('sha256')
    .update(JSON.stringify([profileId, profile.apiUrl, profile.apiToken, clientId, wsUrl, appKey, authUrl ?? '']))
    .digest('hex');
  return {
    spec: { key, profileId, apiUrl: profile.apiUrl, apiToken: profile.apiToken, clientId, wsUrl, appKey, authUrl },
  };
}

function escapeRegExp(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

// Error text for the browser: no token, no Client ID.
function scrub(text: string, spec: SessionSpec): string {
  let out = text;
  for (const secret of [spec.apiToken, spec.clientId]) {
    if (secret) out = out.replace(new RegExp(escapeRegExp(secret), 'g'), '***');
  }
  return out;
}

function errorFields(error: unknown, spec: SessionSpec): ErrorFields {
  const out: ErrorFields = {
    message: scrub(error instanceof Error ? error.message : String(error), spec),
    errorName: error instanceof Error ? error.name : undefined,
  };
  if (error instanceof RealtimeError && error.closeCode !== undefined) out.closeCode = error.closeCode;
  if (error instanceof DeapiError && typeof error.statusCode === 'number') out.statusCode = error.statusCode;
  return out;
}

class RealtimeHub {
  private readonly subscribers = new Set<RealtimeSubscriber>();
  private session: Session | undefined;
  private current: RealtimeState = { state: 'disabled', message: 'Not started', since: Date.now() };
  private idleTimer: ReturnType<typeof setTimeout> | undefined;
  private retryTimer: ReturnType<typeof setTimeout> | undefined;
  private profileTimer: ReturnType<typeof setInterval> | undefined;

  get state(): RealtimeState {
    return this.current;
  }

  // Register a subscriber; it immediately receives the current state. Returns
  // the unsubscribe function (idempotent).
  subscribe(subscriber: RealtimeSubscriber): () => void {
    this.subscribers.add(subscriber);
    if (this.idleTimer) {
      clearTimeout(this.idleTimer);
      this.idleTimer = undefined;
    }
    this.ensureProfileTimer();
    // A new subscriber is the moment a profile switch is noticed fastest.
    const before = this.current;
    this.syncProfile(true);
    // Send the current state unless syncProfile just broadcast a new one.
    if (this.current === before) subscriber.onState(this.current);
    return () => {
      if (!this.subscribers.delete(subscriber)) return;
      if (this.subscribers.size === 0) this.scheduleIdleClose();
    };
  }

  private setState(next: Omit<RealtimeState, 'since'>): void {
    const prev = this.current;
    const changed =
      prev.state !== next.state ||
      prev.message !== next.message ||
      prev.profileId !== next.profileId ||
      prev.closeCode !== next.closeCode ||
      prev.statusCode !== next.statusCode;
    if (!changed) return;
    this.current = { ...next, since: Date.now() };
    if (prev.state !== next.state) {
      console.log(`[deapi-tester] realtime: ${prev.state} -> ${next.state}${next.message ? ` (${next.message})` : ''}`);
    }
    for (const sub of [...this.subscribers]) {
      try {
        sub.onState(this.current);
      } catch {
        // a broken subscriber must not stop the others
      }
    }
  }

  private dispatch(event: JobStatusEvent): void {
    for (const sub of [...this.subscribers]) {
      try {
        sub.onEvent(event);
      } catch {
        // ignore
      }
    }
  }

  private ensureProfileTimer(): void {
    if (this.profileTimer) return;
    this.profileTimer = setInterval(() => this.syncProfile(false), PROFILE_CHECK_MS);
    // Never keep the process alive just for this.
    (this.profileTimer as { unref?: () => void }).unref?.();
  }

  // Compare the active profile with the running session; replace / stop it.
  // `force` also (re)starts a session after an error when someone subscribes.
  private syncProfile(force: boolean): void {
    if (this.subscribers.size === 0) return;
    let result: SpecResult;
    try {
      result = specFor(getActiveProfile());
    } catch (error) {
      result = { disabled: error instanceof Error ? error.message : 'Could not load the configuration' };
    }
    if ('disabled' in result) {
      this.stopSession();
      this.setState({ state: 'disabled', profileId: result.profileId, message: result.disabled });
      return;
    }
    if (this.session && this.session.spec.key === result.spec.key) return;
    if (!this.session && this.retryTimer && !force) return; // waiting for the retry
    this.startSession(result.spec);
  }

  private startSession(spec: SessionSpec): void {
    this.stopSession();
    const session: Session = { spec, abort: new AbortController() };
    this.session = session;
    this.setState({ state: 'connecting', profileId: spec.profileId });
    void this.run(session);
  }

  // Relay the SDK's connection state. "failed" / "closed" are handled where
  // connect() / events() end (that is where the hub decides to retry).
  private onSdkState(session: Session, change: RealtimeStateChange): void {
    if (this.session !== session || session.abort.signal.aborted) return;
    const { spec } = session;
    const details = change.error ? errorFields(change.error, spec) : {};
    switch (change.state) {
      case 'connecting':
        this.setState({ state: 'connecting', profileId: spec.profileId, ...details });
        break;
      case 'connected':
        this.setState({ state: 'connected', profileId: spec.profileId });
        break;
      case 'reconnecting':
        this.setState({
          state: 'reconnecting',
          profileId: spec.profileId,
          message: 'Connection lost; the SDK is reconnecting',
          ...details,
        });
        break;
      default:
        break;
    }
  }

  private async run(session: Session): Promise<void> {
    const { spec } = session;
    const live = () => this.session === session && !session.abort.signal.aborted;
    try {
      // record: false - this client lives as long as the session and re-authorizes
      // the channel on every reconnect; nothing reads its traffic log.
      const { client } = createDeapiClient({ apiUrl: spec.apiUrl, apiToken: spec.apiToken, record: false });
      const rt = client.realtime(spec.clientId, {
        wsUrl: spec.wsUrl,
        appKey: spec.appKey,
        authUrl: spec.authUrl,
        onStateChange: (change) => this.onSdkState(session, change),
      });
      session.rt = rt;
      await rt.connect();
      if (!live()) {
        await rt.close();
        return;
      }
      // connect() resolves once subscribed; onStateChange has normally reported
      // it already, this just makes sure.
      if (rt.state === 'connected') this.setState({ state: 'connected', profileId: spec.profileId });
      for await (const event of rt.events({ signal: session.abort.signal })) {
        this.dispatch(event);
      }
      // events() ended without an error: the session was closed (by us).
    } catch (error) {
      if (!live()) return;
      // The thrown error is the SDK's fatal error (== rt.lastError, e.g. a
      // RealtimeError with closeCode) or connect()'s timeout, which names it.
      const fields = errorFields(error, spec);
      console.warn(`[deapi-tester] realtime session failed: ${fields.message}`);
      this.setState({ state: 'error', profileId: spec.profileId, retryInMs: RETRY_DELAY_MS, ...fields });
      this.closeSession(session);
      if (this.session === session) this.session = undefined;
      this.scheduleRetry();
    }
  }

  private scheduleRetry(): void {
    if (this.retryTimer) clearTimeout(this.retryTimer);
    this.retryTimer = setTimeout(() => {
      this.retryTimer = undefined;
      this.syncProfile(true);
    }, RETRY_DELAY_MS);
    (this.retryTimer as { unref?: () => void }).unref?.();
  }

  private closeSession(session: Session): void {
    session.abort.abort();
    const rt = session.rt;
    session.rt = undefined;
    if (rt) {
      rt.close().catch(() => {
        // already closed
      });
    }
  }

  private stopSession(): void {
    if (this.retryTimer) {
      clearTimeout(this.retryTimer);
      this.retryTimer = undefined;
    }
    const session = this.session;
    this.session = undefined;
    if (session) this.closeSession(session);
  }

  private scheduleIdleClose(): void {
    if (this.idleTimer) clearTimeout(this.idleTimer);
    this.idleTimer = setTimeout(() => {
      this.idleTimer = undefined;
      if (this.subscribers.size > 0) return;
      this.stopSession();
      if (this.profileTimer) {
        clearInterval(this.profileTimer);
        this.profileTimer = undefined;
      }
      this.setState({ state: 'disabled', message: 'Idle (no listeners)' });
    }, IDLE_GRACE_MS);
    (this.idleTimer as { unref?: () => void }).unref?.();
  }
}

// One hub per server process, surviving dev HMR.
const HUB_KEY = '__deapiTesterRealtimeHub';
const store = globalThis as typeof globalThis & { [HUB_KEY]?: RealtimeHub };

export function getRealtimeHub(): RealtimeHub {
  if (!store[HUB_KEY]) store[HUB_KEY] = new RealtimeHub();
  return store[HUB_KEY];
}
