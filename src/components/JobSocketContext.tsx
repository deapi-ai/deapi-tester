'use client';

import { createContext, useContext, useEffect, useRef, useState, useCallback, ReactNode } from 'react';
import type { RealtimeRuntime, RealtimeState } from '@/lib/realtime-config';
import type { BrowserRealtimeCredentials } from '@/lib/browser-realtime';

// Realtime job-status event (WebSocket event "request.status.updated", parsed by
// the deAPI SDK — on the server and relayed over /api/events, or in the page).
export interface JobStatusEvent {
  request_id: string;
  status: string;                    // processing | in_progress | done  (error is webhook-only)
  preview?: string | null;           // base64 image (generation jobs only)
  result_url?: string | null;        // signed URL when complete
  progress?: string | number | null; // percentage (the SDK parses it to a number)
}

// Connection state as seen by the page: the SDK realtime state, plus
// "initialized" (nothing heard yet) and "unavailable" (the /api/events stream
// itself is down).
export type WsConnectionState =
  | 'initialized'
  | 'disabled'
  | 'connecting'
  | 'connected'
  | 'reconnecting'
  | 'error'
  | 'unavailable';

type JobStatusListener = (event: JobStatusEvent) => void;

interface JobSocketValue {
  connectionState: WsConnectionState;
  isConnected: boolean;
  isEnabled: boolean;              // active profile has WS configured & enabled
  runtime: RealtimeRuntime;        // where the SDK Realtime session runs
  realtime: RealtimeState | null;  // last state snapshot (error details)
  addListener: (fn: JobStatusListener) => () => void;
  reconnect: () => void;           // restart (after a profile / "SDK runs on" switch)
}

const JobSocketContext = createContext<JobSocketValue | null>(null);

export function useJobSocket() {
  const ctx = useContext(JobSocketContext);
  if (!ctx) {
    throw new Error('useJobSocket must be used within JobSocketProvider');
  }
  return ctx;
}

function parseJson<T>(text: string): T | null {
  try {
    return JSON.parse(text) as T;
  } catch {
    return null;
  }
}

type CredentialsAnswer =
  | ({ mode: 'browser' } & BrowserRealtimeCredentials)
  | { mode: 'server' };

// Which runtime the user chose, plus the credentials in browser mode. Anything
// unexpected (route missing, error) falls back to the server stream, whose
// state then explains what is going on.
async function fetchCredentials(): Promise<CredentialsAnswer> {
  try {
    const res = await fetch('/api/browser-credentials', { cache: 'no-store' });
    if (!res.ok) return { mode: 'server' };
    const data = (await res.json()) as Partial<CredentialsAnswer>;
    if (data && data.mode === 'browser') return data as CredentialsAnswer;
  } catch {
    // fall through
  }
  return { mode: 'server' };
}

// Server runtime: job status over Server-Sent Events from /api/events, relayed
// from the server hub's SDK session (lib/realtime-hub.ts).
function startServerStream(
  onState: (state: RealtimeState | 'unavailable') => void,
  onEvent: (event: JobStatusEvent) => void
): () => void {
  const source = new EventSource('/api/events');
  source.addEventListener('state', (e: MessageEvent<string>) => {
    const state = parseJson<RealtimeState>(e.data);
    if (state) onState(state);
  });
  source.addEventListener('job', (e: MessageEvent<string>) => {
    const event = parseJson<JobStatusEvent>(e.data);
    if (event && typeof event.request_id === 'string') onEvent(event);
  });
  // EventSource reconnects by itself; until the server answers again there is
  // no realtime source, so the polling fallback takes over.
  source.onerror = () => onState('unavailable');
  return () => source.close();
}

// Job status from the deAPI SDK Realtime session, running either on the tester
// server (default) or in this page ("SDK runs on: browser"). When it is down,
// `isConnected` is false and JobsPanel's polling takes over.
export function JobSocketProvider({ children }: { children: ReactNode }) {
  const [connectionState, setConnectionState] = useState<WsConnectionState>('initialized');
  const [realtime, setRealtime] = useState<RealtimeState | null>(null);
  const [runtime, setRuntime] = useState<RealtimeRuntime>('server');
  const [version, setVersion] = useState(0);
  const listenersRef = useRef<Set<JobStatusListener>>(new Set());

  const addListener = useCallback((fn: JobStatusListener) => {
    listenersRef.current.add(fn);
    return () => {
      listenersRef.current.delete(fn);
    };
  }, []);

  const reconnect = useCallback(() => {
    setVersion((v) => v + 1);
  }, []);

  // A page restored from the back/forward cache had its session closed on
  // pagehide: start a fresh one.
  useEffect(() => {
    const onPageShow = (e: PageTransitionEvent) => {
      if (e.persisted) reconnect();
    };
    window.addEventListener('pageshow', onPageShow);
    return () => window.removeEventListener('pageshow', onPageShow);
  }, [reconnect]);

  useEffect(() => {
    let disposed = false;
    let teardown: (() => void) | undefined;

    const onState = (state: RealtimeState | 'unavailable') => {
      if (disposed) return;
      if (state === 'unavailable') {
        setConnectionState('unavailable');
        return;
      }
      setRealtime(state);
      setConnectionState(state.state);
    };
    const onEvent = (event: JobStatusEvent) => {
      if (disposed) return;
      listenersRef.current.forEach((fn) => fn(event));
    };

    setConnectionState('initialized');
    (async () => {
      const answer = await fetchCredentials();
      if (disposed) return;
      if (answer.mode === 'browser') {
        setRuntime('browser');
        const { startBrowserRealtime } = await import('@/lib/browser-realtime');
        if (disposed) return;
        teardown = startBrowserRealtime(answer, { onState, onEvent });
      } else {
        setRuntime('server');
        teardown = startServerStream(onState, onEvent);
      }
    })();

    return () => {
      disposed = true;
      teardown?.();
    };
  }, [version]);

  return (
    <JobSocketContext.Provider
      value={{
        connectionState,
        isConnected: connectionState === 'connected',
        isEnabled: connectionState !== 'disabled',
        runtime,
        realtime,
        addListener,
        reconnect,
      }}
    >
      {children}
    </JobSocketContext.Provider>
  );
}
