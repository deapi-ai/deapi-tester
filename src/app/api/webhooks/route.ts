import { NextResponse } from 'next/server';
import { clearWebhooks, loadWebhooks } from '@/lib/webhook-storage';

export const dynamic = 'force-dynamic';

// GET /api/webhooks - Webhook deliveries received so far (newest first).
export async function GET() {
  return NextResponse.json({ events: loadWebhooks() });
}

// DELETE /api/webhooks - Forget all received deliveries.
export async function DELETE() {
  try {
    clearWebhooks();
    return NextResponse.json({ success: true });
  } catch (error) {
    const message = error instanceof Error ? error.message : 'Failed to clear webhooks';
    return NextResponse.json({ error: message }, { status: 500 });
  }
}
