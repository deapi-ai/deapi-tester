import { NextResponse } from 'next/server';
import { loadConfig } from '@/lib/config';
import { apiErrorMessage, createDeapiClient, errorMessage } from '@/lib/deapi-sdk';
import { fetchAllPages } from '@/lib/pagination';

// Force dynamic to prevent caching - config can change
export const dynamic = 'force-dynamic';

// GET /api/models - The full deAPI model catalogue. Walks every page (see
// lib/pagination; deAPI caps `limit` at 50, so a single request can never hold
// them all) through the SDK's low-level HTTP client.
//
// Deliberately NOT `client.models.listAll()`: that validates every model, so one
// malformed entry would fail the whole catalogue. The tester passes the raw
// models through, as it always has. One attempt per page (no retries): a 429
// is reported at once instead of being slept on.
export async function GET() {
  try {
    const config = loadConfig();

    if (!config.apiToken.trim()) {
      return NextResponse.json(
        { error: 'API token not configured' },
        { status: 401 }
      );
    }

    const session = createDeapiClient({ apiUrl: config.apiUrl, apiToken: config.apiToken });
    const result = await fetchAllPages(session, '/models');

    if (!result.ok) {
      return NextResponse.json(
        { error: apiErrorMessage(result.body, result.status) },
        { status: result.status }
      );
    }

    return NextResponse.json({ data: result.data, meta: result.meta }, {
      headers: {
        'Cache-Control': 'no-store, no-cache, must-revalidate',
      },
    });
  } catch (error) {
    console.error('[deapi-tester] GET /api/models error:', error);
    return NextResponse.json(
      { error: errorMessage(error) },
      { status: 500 }
    );
  }
}
