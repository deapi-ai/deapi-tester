import { getRealtimeHub } from '@/lib/realtime-hub';

// GET /api/events - Server-Sent Events stream of realtime job status.
//
// The browser cannot hold the API token, so the WebSocket lives on the server:
// the realtime hub keeps ONE deAPI SDK `Realtime` session for the active profile
// and this route relays it. Events:
//   event: state  data: RealtimeState     (sent on connect and on every change)
//   event: job    data: JobStatusEvent    (request.status.updated, parsed by the SDK)
// plus a ": ping" comment every 15 s so proxies and the browser keep it open.
// Neither the token nor the Client ID is ever written to this stream.
export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const HEARTBEAT_MS = 15_000;

export async function GET(request: Request) {
  const encoder = new TextEncoder();
  let cleanup: () => void = () => {};

  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      let closed = false;
      const send = (chunk: string) => {
        if (closed) return;
        try {
          controller.enqueue(encoder.encode(chunk));
        } catch {
          cleanup();
        }
      };
      const sendEvent = (event: string, data: unknown) => {
        send(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
      };

      // Reconnect quickly if the stream drops (dev server restart, HMR).
      send('retry: 3000\n\n');

      const unsubscribe = getRealtimeHub().subscribe({
        onEvent: (event) => sendEvent('job', event),
        onState: (state) => sendEvent('state', state),
      });
      const heartbeat = setInterval(() => send(': ping\n\n'), HEARTBEAT_MS);

      cleanup = () => {
        if (closed) return;
        closed = true;
        clearInterval(heartbeat);
        unsubscribe();
        request.signal.removeEventListener('abort', cleanup);
        try {
          controller.close();
        } catch {
          // already closed / cancelled
        }
      };
      if (request.signal.aborted) cleanup();
      else request.signal.addEventListener('abort', cleanup);
    },
    cancel() {
      cleanup();
    },
  });

  return new Response(stream, {
    headers: {
      'Content-Type': 'text/event-stream; charset=utf-8',
      'Cache-Control': 'no-cache, no-transform',
      Connection: 'keep-alive',
      'X-Accel-Buffering': 'no',
    },
  });
}
