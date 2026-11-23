import { NextResponse } from 'next/server';
import { constructEvent, InvalidSignatureError, type WebhookEvent } from '@deapi/sdk';
import { loadFullConfig } from '@/lib/config';
import { JsonValue, WebhookRecord } from '@/lib/types';
import { addWebhook } from '@/lib/webhook-storage';

export const dynamic = 'force-dynamic';

const MAX_STORED_TEXT = 16 * 1024;

function bodyForLog(raw: string): JsonValue {
  try {
    return JSON.parse(raw) as JsonValue;
  } catch {
    return raw.slice(0, MAX_STORED_TEXT);
  }
}

// POST /api/webhooks/deapi - Receive a deAPI webhook delivery.
//
// The signature (X-DeAPI-Signature, X-DeAPI-Timestamp) is verified with the
// SDK's constructEvent against each profile's webhookSecret (active profile
// first). Every delivery is stored for the Webhooks list, verified or not;
// unverified ones are answered 401. deAPI can only reach a public HTTPS URL, so
// receiving real deliveries needs a tunnel to this tester.
export async function POST(request: Request) {
  const raw = await request.text();
  const signature = request.headers.get('x-deapi-signature') ?? '';
  const timestamp = request.headers.get('x-deapi-timestamp') ?? '';

  const config = loadFullConfig();
  const candidates = config.profiles
    .filter((p) => !!p.webhookSecret)
    .sort((a, b) => Number(b.id === config.activeProfileId) - Number(a.id === config.activeProfileId));

  let event: WebhookEvent | undefined;
  let profileName: string | undefined;
  let error: string | undefined;
  let verified = false;

  if (candidates.length === 0) {
    error = 'No profile has a webhook secret: set one in Settings to verify deliveries';
  }
  for (const profile of candidates) {
    try {
      event = constructEvent({ payload: raw, signature, timestamp, secret: profile.webhookSecret! });
      verified = true;
      profileName = profile.name;
      break;
    } catch (err) {
      if (err instanceof InvalidSignatureError) {
        error = `Signature check failed: ${err.message}`;
        continue;
      }
      // Signature was valid, but the body is not a well-formed event.
      verified = true;
      profileName = profile.name;
      error = `Verified, but not a valid event: ${err instanceof Error ? err.message : String(err)}`;
      break;
    }
  }

  const record: WebhookRecord = {
    id: crypto.randomUUID(),
    receivedAt: new Date().toISOString(),
    verified,
    profileName,
    error: event ? undefined : error,
    event: event?.event,
    deliveryId: event?.delivery_id,
    requestId: event?.data.job_request_id,
    status: event?.data.status,
    payload: bodyForLog(raw),
  };
  try {
    addWebhook(record);
  } catch (err) {
    console.error('[deapi-tester] Failed to store webhook:', err);
  }

  if (!verified) {
    return NextResponse.json({ error: record.error ?? 'Invalid signature' }, { status: 401 });
  }
  return NextResponse.json({ received: true, event: record.event ?? null });
}
