import { NextResponse } from 'next/server';
import { loadConfig } from '@/lib/config';
import { getDeapiSession, errorMessage } from '@/lib/deapi-sdk';
import { balanceCore } from '@/lib/route-core';
import { addJob, generateJobId, updateJob } from '@/lib/storage';
import { Job } from '@/lib/types';

// Force dynamic to prevent caching - config can change
export const dynamic = 'force-dynamic';

// GET /api/balance - Account balance. sdk transport: the SDK's Balance from
// `client.balance()` (the raw body only goes to the history row's inspector);
// raw transport: GET /account/balance as sent. See lib/route-core.
export async function GET(request: Request) {
  // Check if job creation is requested
  const url = new URL(request.url);
  const createJob = url.searchParams.get('createJob') === 'true';
  let jobId: string | undefined;

  try {
    const config = loadConfig();

    if (!config.apiToken.trim()) {
      return NextResponse.json(
        { error: 'API token not configured' },
        { status: 401 }
      );
    }

    const apiUrl = `${config.apiUrl.replace(/\/$/, '')}/account/balance`;

    // Create job if requested
    if (createJob) {
      jobId = generateJobId();
      const job: Job = {
        id: jobId,
        requestId: '',
        endpointId: 'balance',
        params: {},
        rawRequest: {
          method: 'GET',
          url: apiUrl,
          headers: { Authorization: 'Bearer ***' },
          body: null,
        },
        status: 'pending',
        createdAt: new Date().toISOString(),
      };
      addJob(job);
    }

    const session = getDeapiSession({ apiUrl: config.apiUrl, apiToken: config.apiToken });
    // Network failures (no HTTP response) throw to the catch below.
    const result = await balanceCore(session, config.apiTransport);

    if (jobId) {
      updateJob(jobId, { ...result.history, completedAt: new Date().toISOString() });
    }

    return NextResponse.json(result.body, {
      status: result.status,
      headers: {
        'Cache-Control': 'no-store, no-cache, must-revalidate',
      },
    });
  } catch (error) {
    console.error('[deapi-tester] GET /api/balance error:', error);
    if (jobId) {
      updateJob(jobId, {
        status: 'failed',
        error: errorMessage(error),
        completedAt: new Date().toISOString(),
      });
    }
    return NextResponse.json(
      { error: errorMessage(error) },
      { status: 500 }
    );
  }
}
