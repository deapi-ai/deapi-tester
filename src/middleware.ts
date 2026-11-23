import { NextRequest, NextResponse } from 'next/server';
import { gateRequest } from '@/lib/request-gate';

// Serves only what a local tool should: the webhook receiver to anyone (it
// verifies signatures), everything else only to local requests, and no
// state-changing request made by another site's page (CSRF). The rules are
// lib/request-gate.ts (self-checked by scripts/check-csrf.mjs).
export function middleware(request: NextRequest) {
  const refusal = gateRequest(request.method, request.nextUrl.pathname, request.headers);
  if (!refusal) return NextResponse.next();
  return new NextResponse(refusal.message, {
    status: refusal.status,
    headers: { 'Content-Type': 'text/plain' },
  });
}

export const config = {
  matcher: '/:path*',
};
