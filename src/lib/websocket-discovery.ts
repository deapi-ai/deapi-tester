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
  // The SDK sends the channel authorization (it carries the API key) only to an
  // auth endpoint on the API's own origin: another one is ignored with a
  // warning and `{baseUrl}/broadcasting/auth` is used (`authEndpointUsed`).
  authEndpointIgnored: boolean;
  authEndpointUsed: string | null;
  protocol: string;
  appKey: string;
  host: string;
  port: number;
  tls: boolean;
  url: string; // wss://host[:port], computed by the SDK
}

const maskId = (id: string) => (id ? `***${id.slice(-4)}` : '');

const originOf = (url: string): string | null => {
  try {
    return new URL(url).origin;
  } catch {
    return null;
  }
};

// `apiBaseUrl`: the client's base URL (scheme, host and port of the API).
export function maskWebsocketConfig(config: WebSocketConfig, apiBaseUrl?: string): DiscoveredRealtime {
  const id = String(config.client_id ?? '');
  const apiOrigin = apiBaseUrl ? originOf(apiBaseUrl) : null;
  const announced = config.auth_endpoint;
  const ignored = !!announced && !!apiOrigin && originOf(announced) !== apiOrigin;
  return {
    clientId: maskId(id),
    channel: id ? config.channel.split(id).join('{client_id}') : config.channel,
    event: config.event,
    authEndpoint: announced,
    authEndpointIgnored: ignored,
    authEndpointUsed: ignored && apiBaseUrl ? `${apiBaseUrl.replace(/\/+$/, '')}/broadcasting/auth` : announced,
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
    const discovered = maskWebsocketConfig(config, session.client.config.baseUrl);
    return { status: 200, body: { sdkMethod: 'client.websocketConfig', discovered } };
  } catch (err) {
    if (isHttpError(err)) return { status: httpStatusOf(err) as number, body: { error: typedErrorMessage(err) } };
    const name = err instanceof Error ? err.name : 'Error';
    return { status: 502, body: { error: `${name}: ${errorMessage(err)}` } };
  }
}
