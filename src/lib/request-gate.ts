// Which requests the tester serves at all (src/middleware.ts), as a pure
// function so scripts/check-csrf.mjs can run every case. Edge-safe.
//
// The tester is a LOCAL tool: its pages and API routes spend credits (proxy),
// write history, uploads and settings, expose them, and stream realtime events.
//   1. The external webhook receiver (POST /api/webhooks/deapi) is always
//      served: deAPI calls it from outside, with no Origin, and every delivery
//      is checked against its signature.
//   2. Anything not from this machine (a tunnel opened for webhooks, a LAN
//      address) is refused.
//   3. CSRF: a state-changing request (anything but GET / HEAD / OPTIONS) that a
//      page of another site made is refused, even though it reaches localhost.
//      The browser says so in `Sec-Fetch-Site` (`cross-site`, or `same-site`:
//      another localhost port is another app) or in an `Origin` whose host is
//      not the request's Host. Requests without either header (curl, scripts)
//      are local tools and pass.
import { isLocalRequest } from './local-request';

export const WEBHOOK_RECEIVER = '/api/webhooks/deapi';
const SAFE_METHODS = new Set(['GET', 'HEAD', 'OPTIONS']);

export interface GateRefusal {
  status: 403;
  message: string;
}

// "localhost:3000" / "LOCALHOST:3000" / "[::1]:3000" compared as written by the browser.
const normalizeHost = (host: string) => host.trim().toLowerCase();

export function isCrossSiteWrite(method: string, headers: Headers): boolean {
  if (SAFE_METHODS.has(method.toUpperCase())) return false;
  const site = headers.get('sec-fetch-site');
  if (site === 'cross-site' || site === 'same-site') return true;
  const origin = headers.get('origin');
  if (origin === null) return false;
  let originHost: string;
  try {
    originHost = new URL(origin).host; // "null" (sandboxed frame, file://) throws -> refused
  } catch {
    return true;
  }
  return normalizeHost(originHost) !== normalizeHost(headers.get('host') ?? '');
}

export function gateRequest(method: string, pathname: string, headers: Headers): GateRefusal | null {
  if (method.toUpperCase() === 'POST' && pathname === WEBHOOK_RECEIVER) return null;
  if (!isLocalRequest(headers)) {
    return { status: 403, message: 'Forbidden: the deAPI tester only serves the webhook receiver to non-local requests.' };
  }
  if (isCrossSiteWrite(method, headers)) {
    return { status: 403, message: 'Forbidden: cross-site request to the deAPI tester (CSRF protection).' };
  }
  return null;
}
