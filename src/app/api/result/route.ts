import { NextResponse } from 'next/server';
import { loadConfig } from '@/lib/config';
import { errorMessage, getDeapiSession, httpStatusOf } from '@/lib/deapi-sdk';

export const dynamic = 'force-dynamic';

// Request headers forwarded to the storage host (byte ranges + cache
// validators, so <video> seeking and revalidation work). The SDK refuses any
// other header, and never sends the API key to storage.
const FORWARDED_REQUEST_HEADERS = ['range', 'if-range', 'if-none-match', 'if-modified-since'];
// Storage response headers passed back to the browser.
const FORWARDED_RESPONSE_HEADERS = [
  'content-type',
  'content-length',
  'content-range',
  'accept-ranges',
  'etag',
  'last-modified',
  'cache-control',
];

// GET /api/result?url=<result_url> — a job result (image / video / audio /
// text) streamed from its storage URL through the SDK's
// `client.downloadStream()`. Every media element and "open" link in the UI
// points here, so the browser never talks to deAPI's storage directly.
export async function GET(request: Request) {
  const url = new URL(request.url).searchParams.get('url');
  if (!url) {
    return NextResponse.json({ error: 'Missing url parameter' }, { status: 400 });
  }

  const config = loadConfig();
  let session;
  try {
    session = getDeapiSession({ apiUrl: config.apiUrl, apiToken: config.apiToken });
  } catch (err) {
    return NextResponse.json({ error: errorMessage(err) }, { status: 400 });
  }

  const headers: Record<string, string> = {};
  for (const name of FORWARDED_REQUEST_HEADERS) {
    const value = request.headers.get(name);
    if (value) headers[name] = value;
  }

  try {
    // Outside any recorder scope on purpose: media is streamed, never buffered.
    const upstream = await session.client.downloadStream(url, { headers, signal: request.signal });
    const out = new Headers();
    for (const name of FORWARDED_RESPONSE_HEADERS) {
      const value = upstream.headers.get(name);
      if (value) out.set(name, value);
    }
    return new Response(upstream.body, { status: upstream.status, headers: out });
  } catch (err) {
    // A storage error status (e.g. 403 expired link, 404) is passed through;
    // a bad URL is a 400, anything else (network) a 502.
    const status = httpStatusOf(err);
    const message = errorMessage(err);
    console.error('[deapi-tester] GET /api/result error:', message);
    return NextResponse.json(
      { error: message },
      { status: status !== undefined && status >= 400 ? status : err instanceof TypeError ? 400 : 502 }
    );
  }
}
