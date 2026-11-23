// What the SDK discovers for realtime (client.websocketConfig() = GET
// /websocket), for the Settings drawer. Isomorphic: the /api/websocket-config
// route runs it ("SDK runs on: server") and so does the page ("browser").
//
// The Client ID is masked (the channel shows it as a pattern); the rest is not
// secret: WebSocket server, public app key, event name, auth endpoint.
import type { WebSocketConfig } from '@deapi/sdk';
import { DeapiSession, errorMessage, httpStatusOf, isHttpError, typedErrorMessage } from './sdk-traffic';

export interface DiscoveredRealtime {
  clientId: string; // masked: ***1234
  channel: string; // e.g. private-client.{client_id}
  event: string;
  authEndpoint: string | null;
  protocol: string;
  appKey: string;
  host: string;
  port: number;
  tls: boolean;
  url: string; // wss://host[:port], computed by the SDK
}

const maskId = (id: string) => (id ? `***${id.slice(-4)}` : '');

export function maskWebsocketConfig(config: WebSocketConfig): DiscoveredRealtime {
  const id = String(config.client_id ?? '');
  return {
    clientId: maskId(id),
    channel: id ? config.channel.split(id).join('{client_id}') : config.channel,
    event: config.event,
    authEndpoint: config.auth_endpoint,
    protocol: config.connection.protocol,
    appKey: config.connection.key,
    host: config.connection.host,
    port: config.connection.port,
    tls: config.connection.tls,
    url: config.connection.url,
  };
}

export async function websocketConfigCore(session: DeapiSession): Promise<{ status: number; body: unknown }> {
  try {
    const config = await session.recorder.scope(() => session.client.websocketConfig());
    return { status: 200, body: { sdkMethod: 'client.websocketConfig', discovered: maskWebsocketConfig(config) } };
  } catch (err) {
    if (isHttpError(err)) return { status: httpStatusOf(err) as number, body: { error: typedErrorMessage(err) } };
    const name = err instanceof Error ? err.name : 'Error';
    return { status: 502, body: { error: `${name}: ${errorMessage(err)}` } };
  }
}
