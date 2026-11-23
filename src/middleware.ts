import { NextRequest, NextResponse } from 'next/server';
import { isLocalRequest } from '@/lib/local-request';

// The tester is a LOCAL tool: its pages and API routes spend credits (proxy),
// expose history and settings, and stream realtime events. When it is reached
// through anything but localhost — a tunnel opened to receive webhooks, a LAN
// address — only the webhook receiver is served; everything else is 403.

const PUBLIC_ROUTE = '/api/webhooks/deapi';

export function middleware(request: NextRequest) {
  if (isLocalRequest(request.headers)) return NextResponse.next();
  if (request.method === 'POST' && request.nextUrl.pathname === PUBLIC_ROUTE) return NextResponse.next();
  return new NextResponse('Forbidden: the deAPI tester only serves the webhook receiver to non-local requests.', {
    status: 403,
    headers: { 'Content-Type': 'text/plain' },
  });
}

export const config = {
  matcher: '/:path*',
};
