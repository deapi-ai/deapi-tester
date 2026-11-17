'use client';

import { createContext, useContext, useEffect, useRef, useState, useCallback, ReactNode } from 'react';
import type { RealtimeState } from '@/lib/realtime-hub';

// Realtime job-status event (WebSocket event "request.status.updated", parsed by
// the deAPI SDK on the server and relayed over /api/events).
export interface JobStatusEvent {
  request_id: string;
  status: string;                    // processing | in_progress | done  (error is webhook-only)
  preview?: string | null;           // base64 image (generation jobs only)
  result_url?: string | null;        // signed URL when complete
  progress?: string | number | null; // percentage (the SDK parses it to a number)
}

// Connection state as seen by the browser: the server's SDK realtime state, plus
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
  realtime: RealtimeState | null;  // last state snapshot from the server (error details)
  addListener: (fn: JobStatusListener) => () => void;
  reconnect: () => void;           // reopen the stream (e.g. after a profile switch)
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

// Job status over Server-Sent Events from /api/events. The WebSocket itself runs
// on the server (deAPI SDK `Realtime`, see lib/realtime-hub.ts) because the
// channel authorization needs the API token. When the stream or the realtime
// session is down, `isConnected` is false and JobsPanel's polling takes over.
export function JobSocketProvider({ children }: { children: ReactNode }) {
  const [connectionState, setConnectionState] = useState<WsConnectionState>('initialized');
  const [realtime, setRealtime] = useState<RealtimeState | null>(null);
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

  useEffect(() => {
    const source = new EventSource('/api/events');

    source.addEventListener('state', (e: MessageEvent<string>) => {
      const state = parseJson<RealtimeState>(e.data);
      if (!state) return;
      setRealtime(state);
      setConnectionState(state.state);
    });

    source.addEventListener('job', (e: MessageEvent<string>) => {
      const event = parseJson<JobStatusEvent>(e.data);
      if (!event || typeof event.request_id !== 'string') return;
      listenersRef.current.forEach((fn) => fn(event));
    });

    // EventSource reconnects by itself; until the server answers again there is
    // no realtime source, so the polling fallback takes over.
    source.onerror = () => {
      setConnectionState('unavailable');
    };

    return () => {
      source.close();
    };
  }, [version]);

  return (
    <JobSocketContext.Provider
      value={{
        connectionState,
        isConnected: connectionState === 'connected',
        isEnabled: connectionState !== 'disabled',
        realtime,
        addListener,
        reconnect,
      }}
    >
      {children}
    </JobSocketContext.Provider>
  );
}
