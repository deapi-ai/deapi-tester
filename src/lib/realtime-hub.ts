// Server-side realtime hub: ONE deAPI SDK `Realtime` session (WebSocket) for the
// active profile, fanned out to any number of subscribers (the /api/events SSE
// streams, one per open browser tab).
//
// - The session is built from `createDeapiClient(profile)` +
//   `client.realtime(clientId?, { ...overrides, onStateChange })`: the SDK
//   discovers the client id, WebSocket server, app key and auth endpoint from
//   GET /websocket, and only the values the profile sets are passed as
//   overrides. So the tester exercises the SDK's own discovery and WebSocket
//   code (handshake, channel auth, keepalive, reconnects) and relays the SDK's
//   own connection states.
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
import { type JobStatusEvent, type Realtime, type RealtimeStateChange } from '@deapi/sdk';
import { loadFullConfig } from './config';
import { createDeapiClient } from './deapi-sdk';
import {
  errorFields as errorFieldsFor,
  realtimeArgsOf,
  realtimeSettingsOf,
  type ErrorFields,
  type RealtimeConnectionSettings,
  type RealtimeState,
} from './realtime-config';
import { ConfigProfile } from './types';

export type { JobStatusEvent, RealtimeState };
export type { RealtimeConnectionState } from './realtime-config';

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

interface SessionSpec {
  key: string; // hash of everything that identifies the connection
  profileId: string;
  apiUrl: string;
  apiToken: string;
  settings: RealtimeConnectionSettings; // overrides; the rest is discovered by the SDK
}

interface Session {
  spec: SessionSpec;
  rt?: Realtime;
  abort: AbortController;
}

type SpecResult = { spec: SessionSpec } | { disabled: string; profileId?: string };

// The session spec for the active profile, or why the server opens none. When
// the user chose to run the SDK in the browser, the page opens its own Realtime
// session and the server must not open one.
function activeSpec(): SpecResult {
  const config = loadFullConfig();
  const profile = config.profiles.find((p) => p.id === config.activeProfileId);
  if (!profile) return { disabled: 'No active profile' };
  if ((config as { sdkRuntime?: unknown }).sdkRuntime === 'browser') {
    return { disabled: 'SDK runs in the browser', profileId: profile.id };
  }
  return specFor(profile);
}

function specFor(profile: ConfigProfile): SpecResult {
  const profileId = profile.id;
  const resolved = realtimeSettingsOf(profile);
  if ('disabled' in resolved) return { disabled: resolved.disabled, profileId };
  if (!profile.apiToken?.trim()) return { disabled: 'API token not configured', profileId };
  const settings = resolved.settings;
  const key = createHash('sha256')
    .update(JSON.stringify([profileId, profile.apiUrl, profile.apiToken, settings]))
    .digest('hex');
  return { spec: { key, profileId, apiUrl: profile.apiUrl, apiToken: profile.apiToken, settings } };
}

function errorFields(error: unknown, spec: SessionSpec): ErrorFields {
  return errorFieldsFor(error, { token: spec.apiToken, clientId: spec.settings.clientId });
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
    this.current = { ...next, runtime: 'server', since: Date.now() };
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
      result = activeSpec();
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
      const { clientId, options } = realtimeArgsOf(spec.settings);
      const rt = client.realtime(clientId, {
        ...options,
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
