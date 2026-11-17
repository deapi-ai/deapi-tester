import { NextRequest, NextResponse } from 'next/server';

// The tester is a LOCAL tool: its pages and API routes spend credits (proxy),
// expose history and settings, and stream realtime events. When it is reached
// through anything but localhost — a tunnel opened to receive webhooks, a LAN
// address — only the webhook receiver is served; everything else is 403.

const LOCAL_HOSTS = new Set(['localhost', '127.0.0.1', '[::1]', '::1']);
const PUBLIC_ROUTE = '/api/webhooks/deapi';

// "localhost:3000" -> "localhost", "[::1]:3000" -> "[::1]".
function hostname(host: string): string {
  const h = host.trim().toLowerCase();
  if (h.startsWith('[')) return h.slice(0, h.indexOf(']') + 1);
  return h.split(':')[0];
}

function isLocalRequest(request: NextRequest): boolean {
  const host = request.headers.get('host') ?? '';
  if (!LOCAL_HOSTS.has(hostname(host))) return false;
  // A tunnel that rewrites Host to localhost still tells on itself.
  const forwardedHost = request.headers.get('x-forwarded-host');
  if (forwardedHost && !LOCAL_HOSTS.has(hostname(forwardedHost.split(',')[0]))) return false;
  if (request.headers.get('cf-connecting-ip')) return false; // Cloudflare tunnel
  return true;
}

export function middleware(request: NextRequest) {
  if (isLocalRequest(request)) return NextResponse.next();
  if (request.method === 'POST' && request.nextUrl.pathname === PUBLIC_ROUTE) return NextResponse.next();
  return new NextResponse('Forbidden: the deAPI tester only serves the webhook receiver to non-local requests.', {
    status: 403,
    headers: { 'Content-Type': 'text/plain' },
  });
}

export const config = {
  matcher: '/:path*',
};
