import { NextResponse } from 'next/server';
import { loadConfig } from '@/lib/config';
import { apiErrorMessage, createDeapiClient, errorMessage, parseResponseText } from '@/lib/deapi-sdk';

// Force dynamic to prevent caching - config can change
export const dynamic = 'force-dynamic';

// GET /api/models - The full deAPI model catalogue via the SDK's
// `models.listAll()`, which walks every page (deAPI caps `limit` at 50, so a
// single request can never hold them all). Uses the SDK's retry policy: this is
// a background catalogue load, not a request the user is inspecting.
export async function GET() {
  try {
    const config = loadConfig();

    if (!config.apiToken) {
      return NextResponse.json(
        { error: 'API token not configured' },
        { status: 401 }
      );
    }

    const { client, recorder } = createDeapiClient({
      apiUrl: config.apiUrl,
      apiToken: config.apiToken,
      maxRetries: 'sdk-default',
    });
    const call = await recorder.run(() => client.models.listAll());
    const response = call.exchange?.response;

    if (call.error !== undefined) {
      if (response && !response.ok) {
        return NextResponse.json(
          { error: apiErrorMessage(parseResponseText(response), response.status) },
          { status: response.status }
        );
      }
      // A 2xx the SDK could not use (e.g. non-JSON from a gateway).
      return NextResponse.json({ error: errorMessage(call.error) }, { status: 502 });
    }

    return NextResponse.json({ data: call.value }, {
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
