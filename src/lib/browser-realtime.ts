// Browser-side realtime: the deAPI SDK `Realtime` session running IN THE PAGE
// (setting "SDK runs on: browser"), so the tester exercises the SDK's browser
// runtime (native WebSocket, CORS channel authorization) as well as Node.
//
// Mirrors the server hub (lib/realtime-hub.ts): same connection settings
// (lib/realtime-config.ts), relays the SDK's onStateChange, retries a failed
// first connect while running, closes on teardown and on page unload.
//
// The credentials come from /api/browser-credentials and live only in this
// closure (memory) — never in React state, storage or logs.
import type { JobStatusEvent, Realtime, RealtimeStateChange } from '@deapi/sdk';
import { resolveSdkBase, TrafficRecorder } from './sdk-traffic';
import {
  errorFields,
  realtimeArgsOf,
  realtimeSettingsOf,
  scrubSecrets,
  type RealtimeProfileFields,
  type RealtimeState,
} from './realtime-config';

// Browser-mode answer of /api/browser-credentials (raw profile fields).
export interface BrowserRealtimeCredentials extends RealtimeProfileFields {
  profileId?: string;
  apiToken: string;
}

export interface BrowserRealtimeHandlers {
  onState: (state: RealtimeState) => void;
  onEvent: (event: JobStatusEvent) => void;
}

// Retry delay after a failed connect / a session the SDK stopped.
const RETRY_DELAY_MS = 30_000;

// Start the session; returns the teardown (idempotent).
export function startBrowserRealtime(
  creds: BrowserRealtimeCredentials,
  handlers: BrowserRealtimeHandlers
): () => void {
  const secrets = { token: creds.apiToken, clientId: creds.wsClientId };
  const base = { runtime: 'browser' as const, profileId: creds.profileId };
  let stopped = false;
  let rt: Realtime | undefined;
  let abort: AbortController | undefined;
  let retryTimer: ReturnType<typeof setTimeout> | undefined;
  let last: Omit<RealtimeState, 'since'> | undefined;

  const emit = (next: Omit<RealtimeState, 'since' | 'runtime' | 'profileId'>) => {
    if (stopped) return;
    const full = { ...base, ...next };
    if (
      last &&
      last.state === full.state &&
      last.message === full.message &&
      last.closeCode === full.closeCode &&
      last.statusCode === full.statusCode
    ) {
      return;
    }
    last = full;
    handlers.onState({ ...full, since: Date.now() });
  };

  const resolved = realtimeSettingsOf(creds);
  if ('disabled' in resolved) {
    emit({ state: 'disabled', message: resolved.disabled });
    return () => {
      stopped = true;
    };
  }
  if (!creds.apiToken?.trim()) {
    emit({ state: 'disabled', message: 'API token not configured' });
    return () => {
      stopped = true;
    };
  }
  const settings = resolved.settings;

  const onSdkState = (session: Realtime, change: RealtimeStateChange) => {
    if (stopped || session !== rt) return;
    const details = change.error ? errorFields(change.error, secrets) : {};
    if (change.state === 'connecting') emit({ state: 'connecting', ...details });
    else if (change.state === 'connected') emit({ state: 'connected' });
    else if (change.state === 'reconnecting') {
      emit({ state: 'reconnecting', message: 'Connection lost; the SDK is reconnecting', ...details });
    }
    // "failed" / "closed" are handled where connect() / events() end.
  };

  const closeCurrent = () => {
    abort?.abort();
    abort = undefined;
    const session = rt;
    rt = undefined;
    session?.close().catch(() => {
      // already closed
    });
  };

  const run = async () => {
    if (stopped) return;
    const controller = new AbortController();
    abort = controller;
    emit({ state: 'connecting' });
    let session: Realtime | undefined;
    try {
      const { DeapiClient } = await import('@deapi/sdk');
      if (stopped) return;
      // Same base URL rules as every other client (a profile URL without
      // /api/v2 is mapped back), without recording: this client lives as long
      // as the session.
      const { baseUrl, rewriteUrl } = resolveSdkBase(creds.apiUrl);
      const client = new DeapiClient({
        apiKey: creds.apiToken,
        baseUrl,
        fetch: new TrafficRecorder(rewriteUrl, false).fetch,
        dangerouslyAllowBrowser: true,
        fillModelDefaults: false,
        logger: {
          warn: (message: string) => console.warn(`[deapi-tester] ${scrubSecrets(message, secrets)}`),
        },
      });
      // Only the profile's overrides; the SDK discovers the rest (GET /websocket).
      const { clientId, options } = realtimeArgsOf(settings);
      session = client.realtime(clientId, {
        ...options,
        onStateChange: (change) => onSdkState(session!, change),
      });
      rt = session;
      await session.connect();
      if (stopped || session !== rt) {
        await session.close();
        return;
      }
      if (session.state === 'connected') emit({ state: 'connected' });
      for await (const event of session.events({ signal: controller.signal })) {
        handlers.onEvent(event);
      }
      // events() ended without an error: closed by us.
    } catch (error) {
      if (stopped || (session && session !== rt) || controller.signal.aborted) return;
      const fields = errorFields(error, secrets);
      console.warn(`[deapi-tester] browser realtime session failed: ${fields.message}`);
      emit({ state: 'error', retryInMs: RETRY_DELAY_MS, ...fields });
      closeCurrent();
      retryTimer = setTimeout(() => {
        retryTimer = undefined;
        void run();
      }, RETRY_DELAY_MS);
    }
  };

  // Close the socket when the page goes away (reload, navigation, tab close).
  const onPageHide = () => teardown();
  window.addEventListener('pagehide', onPageHide);

  function teardown() {
    if (stopped) return;
    stopped = true;
    window.removeEventListener('pagehide', onPageHide);
    if (retryTimer) clearTimeout(retryTimer);
    retryTimer = undefined;
    closeCurrent();
  }

  void run();
  return teardown;
}
