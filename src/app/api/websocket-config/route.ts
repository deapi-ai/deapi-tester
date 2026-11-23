import { NextResponse } from 'next/server';
import { loadFullConfig } from '@/lib/config';
import { errorMessage, getDeapiSession } from '@/lib/deapi-sdk';
import { websocketConfigCore } from '@/lib/websocket-discovery';

export const dynamic = 'force-dynamic';

// GET /api/websocket-config[?profileId=...] - The realtime settings the SDK
// discovers for a profile's API key (client.websocketConfig() = GET /websocket),
// shown read-only in Settings. Client ID masked. Default: the active profile.
export async function GET(request: Request) {
  const profileId = new URL(request.url).searchParams.get('profileId');
  const config = loadFullConfig();
  const profile = config.profiles.find((p) => p.id === (profileId || config.activeProfileId));
  if (!profile) return NextResponse.json({ error: 'Profile not found' }, { status: 404 });
  if (!profile.apiToken.trim()) return NextResponse.json({ error: 'API token not configured' }, { status: 401 });

  let session;
  try {
    session = getDeapiSession({ apiUrl: profile.apiUrl, apiToken: profile.apiToken });
  } catch (err) {
    return NextResponse.json({ error: errorMessage(err) }, { status: 400 });
  }
  const out = await websocketConfigCore(session);
  return NextResponse.json(out.body, { status: out.status, headers: { 'Cache-Control': 'no-store' } });
}
