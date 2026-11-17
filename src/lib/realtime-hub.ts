// Server-side realtime hub: ONE deAPI SDK `Realtime` session (WebSocket) for the
// active profile, fanned out to any number of subscribers (the /api/events SSE
// streams, one per open browser tab).
//
// - The session is built from `createDeapiClient(profile)` +
//   `client.realtime(clientId, { wsUrl, appKey })`, so the tester exercises the
//   SDK's own WebSocket code (handshake, channel auth, keepalive, reconnects).
// - It lives on `globalThis` so Next dev HMR re-evaluating this module does not
//   open a second socket.
// - It is closed when the last subscriber leaves (after a grace period, so a page
//   reload does not reconnect) and replaced when the active profile changes.
// - Reconnecting a live session is the SDK's job. The hub only retries the
//   INITIAL connect (or a session the SDK gave up on) while someone listens.
//
// Server-only: the API token and the Client ID never leave this module; state
// messages are scrubbed of both before they reach subscribers.
import { createHash } from 'crypto';
import { DeapiError, RealtimeError, type JobStatusEvent, type Realtime } from 'deapi-sdk';
import { getActiveProfile, resolveWsAuthUrl } from './config';
import { createDeapiClient } from './deapi-sdk';
import { ConfigProfile } from './types';

export type { JobStatusEvent };

export type RealtimeConnectionState =
  | 'disabled' // the active profile has no usable WebSocket configuration
  | 'connecting' // first connect in progress
  | 'connected' // channel subscription live
  | 'reconnecting' // was live, the SDK is reconnecting
  | 'error'; // connect failed or the SDK gave up; the hub retries later

// Snapshot sent to the browser. Never contains the token or the Client ID.
export interface RealtimeState {
  state: RealtimeConnectionState;
  profileId?: string;
  message?: string; // why disabled / the error (RealtimeError message etc.)
  errorName?: string; // e.g. RealtimeError, AuthenticationError
  closeCode?: number; // RealtimeError.closeCode (Pusher close code)
  statusCode?: number; // HTTP status of a refused channel authorization
  warning?: string; // non-fatal configuration notice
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
// How often the hub samples `rt.connected` (the SDK has no state callback) and
// re-reads the active profile (a profile switch replaces the session).
const TICK_MS = 1_000;
const PROFILE_CHECK_EVERY_TICKS = 5;

interface SessionSpec {
  key: string; // hash of everything that identifies the connection
  profileId: string;
  apiUrl: string;
  apiToken: string;
  clientId: string;
  wsUrl: string;
  appKey: string;
  warning?: string;
}

interface Session {
  spec: SessionSpec;
  rt?: Realtime;
  abort: AbortController;
  connectedOnce: boolean;
}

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

// The SDK always authorizes the channel at <API origin>/broadcasting/auth (it
// has no auth-URL option). Flag a profile that asks for something else.
function authUrlWarning(profile: ConfigProfile): string | undefined {
  const wanted = resolveWsAuthUrl(profile);
  let sdkUrl = '';
  try {
    sdkUrl = `${new URL(profile.apiUrl).origin}/broadcasting/auth`;
  } catch {
    return undefined;
  }
  if (!wanted || wanted === sdkUrl) return undefined;
  return `Custom broadcasting auth URL is ignored: the SDK authorizes at ${sdkUrl}`;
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
  const key = createHash('sha256')
    .update(JSON.stringify([profileId, profile.apiUrl, profile.apiToken, clientId, wsUrl, appKey]))
    .digest('hex');
  return {
    spec: {
      key,
      profileId,
      apiUrl: profile.apiUrl,
      apiToken: profile.apiToken,
      clientId,
      wsUrl,
      appKey,
      warning: authUrlWarning(profile),
    },
  };
}

function escapeRegExp(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

// Error text for the browser: no token, no Client ID (the SDK's subscription
// errors name the channel, private-client.<id>).
function scrub(text: string, spec: SessionSpec): string {
  let out = text;
  for (const secret of [spec.apiToken, spec.clientId]) {
    if (secret) out = out.replace(new RegExp(escapeRegExp(secret), 'g'), '***');
  }
  return out;
}

function errorFields(error: unknown, spec: SessionSpec): Pick<RealtimeState, 'message' | 'errorName' | 'closeCode' | 'statusCode'> {
  const out: Pick<RealtimeState, 'message' | 'errorName' | 'closeCode' | 'statusCode'> = {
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
  private ticker: ReturnType<typeof setInterval> | undefined;
  private ticks = 0;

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
    this.ensureTicker();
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
      prev.statusCode !== next.statusCode ||
      prev.warning !== next.warning;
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

  private ensureTicker(): void {
    if (this.ticker) return;
    this.ticker = setInterval(() => this.tick(), TICK_MS);
    // Never keep the process alive just for this.
    (this.ticker as { unref?: () => void }).unref?.();
  }

  private tick(): void {
    this.ticks += 1;
    if (this.ticks % PROFILE_CHECK_EVERY_TICKS === 0) this.syncProfile(false);
    const session = this.session;
    const rt = session?.rt;
    if (!session || !rt) return;
    // The SDK exposes only `connected`; derive connected <-> reconnecting from it.
    if (rt.connected && this.current.state !== 'connected') {
      session.connectedOnce = true;
      this.setState({ state: 'connected', profileId: session.spec.profileId, warning: session.spec.warning });
    } else if (!rt.connected && this.current.state === 'connected') {
      this.setState({
        state: 'reconnecting',
        profileId: session.spec.profileId,
        message: 'Connection lost; the SDK is reconnecting',
        warning: session.spec.warning,
      });
    }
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
    const session: Session = { spec, abort: new AbortController(), connectedOnce: false };
    this.session = session;
    this.setState({ state: 'connecting', profileId: spec.profileId, warning: spec.warning });
    void this.run(session);
  }

  private async run(session: Session): Promise<void> {
    const { spec } = session;
    const live = () => this.session === session && !session.abort.signal.aborted;
    try {
      const { client } = createDeapiClient({ apiUrl: spec.apiUrl, apiToken: spec.apiToken });
      const rt = client.realtime(spec.clientId, { wsUrl: spec.wsUrl, appKey: spec.appKey });
      session.rt = rt;
      await rt.connect();
      if (!live()) {
        await rt.close();
        return;
      }
      session.connectedOnce = true;
      this.setState({ state: 'connected', profileId: spec.profileId, warning: spec.warning });
      for await (const event of rt.events({ signal: session.abort.signal })) {
        this.dispatch(event);
      }
      // events() ended without an error: the session was closed (by us).
    } catch (error) {
      if (!live()) return;
      console.warn('[deapi-tester] realtime session failed:', scrub(error instanceof Error ? error.message : String(error), spec));
      this.setState({
        state: 'error',
        profileId: spec.profileId,
        warning: spec.warning,
        retryInMs: RETRY_DELAY_MS,
        ...errorFields(error, spec),
      });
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
      if (this.ticker) {
        clearInterval(this.ticker);
        this.ticker = undefined;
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
