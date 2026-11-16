import { NextResponse } from 'next/server';
import { loadFullConfig } from '@/lib/config';
import { apiErrorMessage, createDeapiClient, errorMessage, parseResponseText } from '@/lib/deapi-sdk';

// POST /api/test-connection - Verify a profile's API URL + token reach a live
// deAPI by listing /models through the SDK. Used by the settings drawer BEFORE saving a profile,
// so a typo'd URL or a bad/missing token is caught (and can be confirmed) up
// front instead of only surfacing later as a failed models/balance load.
//
// Body: { apiUrl, apiToken?, profileId? }. The token is resolved server-side:
// an explicit non-empty apiToken wins; otherwise the stored token for profileId
// is used — the browser only ever sees a masked token, so when editing an
// existing profile without retyping the token it must fall back to the stored
// one. The token is never echoed back.
//
// Always responds HTTP 200; the connection result is the JSON body's `ok` field.
export async function POST(request: Request) {
  try {
    const body = await request.json();
    const apiUrl: string = typeof body.apiUrl === 'string' ? body.apiUrl.trim() : '';
    const providedToken: string = typeof body.apiToken === 'string' ? body.apiToken : '';
    const profileId: string | undefined =
      typeof body.profileId === 'string' ? body.profileId : undefined;

    if (!apiUrl) {
      return NextResponse.json({ ok: false, status: 0, error: 'API URL is required' });
    }

    // Resolve the token to test with (explicit token wins, else stored profile token).
    let token = providedToken.trim();
    if (!token && profileId) {
      const cfg = loadFullConfig();
      token = cfg.profiles.find((p) => p.id === profileId)?.apiToken || '';
    }
    if (!token) {
      return NextResponse.json({ ok: false, status: 0, error: 'No API token to test with' });
    }

    // One attempt, 15 s: report the real first answer quickly.
    const { client, recorder } = createDeapiClient({ apiUrl, apiToken: token, timeout: 15000 });
    let call;
    try {
      call = await recorder.run(() => client.models.list({ limit: 1 }));
    } catch (err) {
      // No HTTP response at all (DNS, refused, timeout, malformed URL).
      return NextResponse.json({ ok: false, status: 0, error: `Cannot reach API: ${errorMessage(err)}` });
    }

    const response = call.exchange?.response;
    if (response && !response.ok) {
      // The body may be non-JSON (e.g. an HTML 404 page); extract a message best-effort.
      return NextResponse.json({
        ok: false,
        status: response.status,
        error: apiErrorMessage(parseResponseText(response), response.status),
      });
    }
    if (call.error !== undefined || !response) {
      // A 2xx that is not a models list — usually a URL that points at a web
      // page instead of the API.
      return NextResponse.json({
        ok: false,
        status: response?.status ?? 0,
        error: `Not a deAPI response: ${errorMessage(call.error)}`,
      });
    }

    return NextResponse.json({ ok: true, status: response.status });
  } catch (error) {
    const message = error instanceof Error ? error.message : 'Unknown error';
    return NextResponse.json({ ok: false, status: 0, error: message });
  }
}
