// Is a request from this machine? Shared by the middleware and the routes that
// must never answer anything else (e.g. /api/browser-credentials). Edge-safe.

const LOCAL_HOSTS = new Set(['localhost', '127.0.0.1', '[::1]', '::1']);

// "localhost:3000" -> "localhost", "[::1]:3000" -> "[::1]".
function hostname(host: string): string {
  const h = host.trim().toLowerCase();
  if (h.startsWith('[')) return h.slice(0, h.indexOf(']') + 1);
  return h.split(':')[0];
}

export function isLocalRequest(headers: Headers): boolean {
  if (!LOCAL_HOSTS.has(hostname(headers.get('host') ?? ''))) return false;
  // A tunnel that rewrites Host to localhost still tells on itself.
  const forwardedHost = headers.get('x-forwarded-host');
  if (forwardedHost && !LOCAL_HOSTS.has(hostname(forwardedHost.split(',')[0]))) return false;
  if (headers.get('cf-connecting-ip')) return false; // Cloudflare tunnel
  return true;
}
