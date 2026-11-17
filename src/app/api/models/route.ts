import { NextResponse } from 'next/server';
import { loadConfig } from '@/lib/config';
import { apiErrorMessage, DeapiError, getDeapiSession, errorMessage, typedErrorMessage } from '@/lib/deapi-sdk';
import { fetchAllPages } from '@/lib/pagination';
import { asJson } from '@/lib/proxy-sdk';

// Force dynamic to prevent caching - config can change
export const dynamic = 'force-dynamic';

// GET /api/models - The full deAPI model catalogue (deAPI caps `limit` at 50,
// so every page is walked). One attempt per page: a 429 is reported at once.
//
// sdk transport: the SDK's ModelInfo list from `client.models.listAll()`. If the
// SDK rejects the catalogue's shape (e.g. one malformed model), the route falls
// back to the raw page walk so the UI keeps a catalogue, and says so in
// `warning`. raw transport: the raw page walk (lib/pagination).
export async function GET() {
  try {
    const config = loadConfig();

    if (!config.apiToken.trim()) {
      return NextResponse.json(
        { error: 'API token not configured' },
        { status: 401 }
      );
    }

    const session = getDeapiSession({ apiUrl: config.apiUrl, apiToken: config.apiToken });
    const headers = { 'Cache-Control': 'no-store, no-cache, must-revalidate' };
    let warning: string | undefined;

    if (config.apiTransport === 'sdk') {
      try {
        const models = await session.recorder.scope(() => session.client.models.listAll());
        return NextResponse.json({ data: asJson(models) }, { headers });
      } catch (err) {
        if (err instanceof DeapiError && err.statusCode !== undefined && err.statusCode >= 400) {
          return NextResponse.json({ error: typedErrorMessage(err) }, { status: err.statusCode });
        }
        if (err instanceof Error && (err.name === 'NetworkError' || err.name === 'AbortError')) throw err;
        warning = `SDK could not read the catalogue (${errorMessage(err)}); showing the raw list`;
        console.warn(`[deapi-tester] ${warning}`);
      }
    }

    const result = await fetchAllPages(session, '/models');

    if (!result.ok) {
      return NextResponse.json(
        { error: apiErrorMessage(result.body, result.status) },
        { status: result.status }
      );
    }

    return NextResponse.json({ data: result.data, meta: result.meta, ...(warning ? { warning } : {}) }, { headers });
  } catch (error) {
    console.error('[deapi-tester] GET /api/models error:', error);
    return NextResponse.json(
      { error: errorMessage(error) },
      { status: 500 }
    );
  }
}
