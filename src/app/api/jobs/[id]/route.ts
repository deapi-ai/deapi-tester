import { loadConfig } from '@/lib/config';
import { getDeapiSession, errorMessage } from '@/lib/deapi-sdk';
import { jobStatusCore } from '@/lib/route-core';
import { updateJob, getJobByRequestId } from '@/lib/storage';

// GET /api/jobs/[id] - One-shot job status fetch + persist.
//
// This is the reconciliation/fallback layer behind the WebSocket: the client
// calls it on a slow interval (fallbackPollIntervalMs) for active jobs, and
// immediately when the socket reports "done". It fetches deAPI /jobs/{id},
// persists the result to history, and returns `{ data: <status> }` so the UI
// can render status / progress / preview / result_url. sdk transport: <status>
// is the SDK's JobResult (client.jobs.status) and the history fields come from
// it; raw transport: the API body as sent. See lib/route-core.
//
// Failures (`error`) only ever arrive here — deAPI delivers them via webhooks,
// never over the WebSocket — so this poll is what surfaces failed jobs.
export async function GET(
  request: Request,
  { params }: { params: Promise<{ id: string }> }
) {
  const { id: requestId } = await params;
  const config = loadConfig();

  if (!config.apiToken.trim()) {
    return new Response(JSON.stringify({ error: 'API token not configured' }), {
      status: 401,
      headers: { 'Content-Type': 'application/json' },
    });
  }

  try {
    const session = getDeapiSession({ apiUrl: config.apiUrl, apiToken: config.apiToken });
    const result = await jobStatusCore(session, requestId, config.apiTransport);

    // Persist to history.
    if (result.update) {
      const job = getJobByRequestId(requestId);
      if (job) updateJob(job.id, result.update);
    }

    return new Response(JSON.stringify(result.body), {
      status: result.status,
      headers: { 'Content-Type': 'application/json' },
    });
  } catch (error) {
    return new Response(JSON.stringify({ error: errorMessage(error) }), {
      status: 500,
      headers: { 'Content-Type': 'application/json' },
    });
  }
}
