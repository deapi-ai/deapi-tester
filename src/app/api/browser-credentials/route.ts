import { NextResponse } from 'next/server';
import { loadFullConfig } from '@/lib/config';
import { browserCredentialsAnswer } from '@/lib/credentials-policy';

export const dynamic = 'force-dynamic';

// GET /api/browser-credentials - What the page needs to run the deAPI SDK
// itself ("SDK runs on: browser"): the active profile's API URL and token, its
// realtime (WebSocket) fields and the SDK settings.
//
// Only in browser mode, only to a local same-origin request (the middleware
// already blocks tunnels; checked again here), never cached; the policy is
// lib/credentials-policy.ts (self-checked by scripts/check-no-bypass.mjs). The
// page keeps the answer in memory only. In server mode: 403 `{ mode: 'server' }`
// (no secrets) — the page then uses the tester routes and the server SSE stream.
export async function GET(request: Request) {
  const answer = browserCredentialsAnswer(request.headers, loadFullConfig());
  return NextResponse.json(answer.body, { status: answer.status, headers: answer.headers });
}
