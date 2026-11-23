// Is a request from this machine? Shared by the middleware and the routes that
// must never answer anything else (e.g. /api/browser-credentials). Edge-safe.
//
// The real protection is the bind address: `npm run dev` / `npm run start`
// listen on 127.0.0.1 only, so nothing off this machine can connect at all.
// These header checks are defence in depth (a server started on 0.0.0.0 by
// hand, a reverse proxy or tunnel on this machine):
//   - Host (and X-Forwarded-Host) must name a loopback host;
//   - Cloudflare's CF-Connecting-IP means a tunnel;
//   - every peer address in X-Forwarded-For / X-Real-IP / True-Client-IP /
//     Forwarded must be loopback. Next itself sets X-Forwarded-For to the
//     socket's peer address when the client sent none (verified in dev and
//     start), so a LAN client that forges `Host: localhost` is refused.
//     A client that also forges X-Forwarded-For: 127.0.0.1 is not caught
//     here - hence the loopback bind.
// In the Docker image the server must listen on 0.0.0.0 inside the container
// and every request arrives from the bridge gateway; the image sets
// DEAPI_TESTER_IN_DOCKER=1 to skip the peer-address check there (compose
// publishes the port on the host's 127.0.0.1 only). Host checks still apply.

const LOCAL_HOSTS = new Set(['localhost', '127.0.0.1', '[::1]', '::1']);
const PEER_HEADERS = ['x-forwarded-for', 'x-real-ip', 'true-client-ip'];

// "localhost:3000" -> "localhost", "[::1]:3000" -> "[::1]".
function hostname(host: string): string {
  const h = host.trim().toLowerCase();
  if (h.startsWith('[')) return h.slice(0, h.indexOf(']') + 1);
  return h.split(':')[0];
}

// One peer address as proxies write it: "127.0.0.1", "127.0.0.1:5000",
// "::1", "[::1]:5000", "::ffff:127.0.0.1", "\"[::1]:5000\"" (Forwarded).
export function isLoopbackAddress(raw: string): boolean {
  let a = raw.trim().toLowerCase().replace(/^"|"$/g, '');
  if (a.startsWith('[')) a = a.slice(1, a.indexOf(']'));
  else if (/^\d{1,3}(\.\d{1,3}){3}:\d+$/.test(a)) a = a.slice(0, a.lastIndexOf(':'));
  if (/^127(\.\d{1,3}){3}$/.test(a)) return true;
  if (a === '::1' || a === '0:0:0:0:0:0:0:1') return true;
  return /^::ffff:127(\.\d{1,3}){3}$/.test(a);
}

// Peer addresses the request names (empty when none).
function peerAddresses(headers: Headers): string[] {
  const out: string[] = [];
  for (const name of PEER_HEADERS) {
    const value = headers.get(name);
    if (value) out.push(...value.split(','));
  }
  const forwarded = headers.get('forwarded');
  if (forwarded) {
    for (const m of forwarded.matchAll(/(?:^|[;,\s])for=("[^"]*"|[^;,\s]*)/gi)) out.push(m[1]);
  }
  return out.map((a) => a.trim()).filter((a) => a.length > 0);
}

function inDocker(): boolean {
  return typeof process !== 'undefined' && process.env?.DEAPI_TESTER_IN_DOCKER === '1';
}

export function isLocalRequest(headers: Headers, options: { trustPeers?: boolean } = {}): boolean {
  if (!LOCAL_HOSTS.has(hostname(headers.get('host') ?? ''))) return false;
  // A tunnel that rewrites Host to localhost still tells on itself.
  const forwardedHost = headers.get('x-forwarded-host');
  if (forwardedHost && !LOCAL_HOSTS.has(hostname(forwardedHost.split(',')[0]))) return false;
  if (headers.get('cf-connecting-ip')) return false; // Cloudflare tunnel
  if (!(options.trustPeers ?? inDocker()) && !peerAddresses(headers).every(isLoopbackAddress)) return false;
  return true;
}
