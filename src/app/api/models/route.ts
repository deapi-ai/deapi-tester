import { NextResponse } from 'next/server';
import { loadConfig } from '@/lib/config';
import { getDeapiSession, errorMessage } from '@/lib/deapi-sdk';
import { modelsCore } from '@/lib/results-core';

// Force dynamic to prevent caching - config can change
export const dynamic = 'force-dynamic';

// GET /api/models - The full deAPI model catalogue (see lib/results-core).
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
    const out = await modelsCore(session, config.apiTransport);
    return NextResponse.json(out.body, {
      status: out.status,
      headers: { 'Cache-Control': 'no-store, no-cache, must-revalidate' },
    });
  } catch (error) {
    console.error('[deapi-tester] GET /api/models error:', error);
    return NextResponse.json(
      { error: errorMessage(error) },
      { status: 500 }
    );
  }
}
