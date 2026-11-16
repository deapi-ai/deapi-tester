import { NextResponse } from 'next/server';
import { loadConfig } from '@/lib/config';
import { apiErrorMessage, createDeapiClient, errorMessage, parseResponseText } from '@/lib/deapi-sdk';
import { addJob, generateJobId, updateJob } from '@/lib/storage';
import { Job } from '@/lib/types';

// Force dynamic to prevent caching - config can change
export const dynamic = 'force-dynamic';

// GET /api/balance - Account balance via the SDK's `client.balance()`
// (GET /account/balance). The raw API payload is returned unchanged so the UI
// reads it exactly as before.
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

    const { client, recorder } = createDeapiClient({
      apiUrl: config.apiUrl,
      apiToken: config.apiToken,
    });
    // Network failures (no HTTP response) throw out of run() to the catch below.
    const call = await recorder.run(() => client.balance());
    const exchange = call.exchange;
    const response = exchange?.response;
    const data = response ? parseResponseText(response) : null;
    const recorded = exchange
      ? { rawRequest: exchange.request, rawResponseHeaders: response?.headers }
      : {};

    if (response && !response.ok) {
      const message = apiErrorMessage(data, response.status);
      if (jobId) {
        updateJob(jobId, {
          ...recorded,
          rawResponse: data,
          status: 'failed',
          error: message,
          completedAt: new Date().toISOString(),
        });
      }
      return NextResponse.json({ error: message }, { status: response.status });
    }

    // A non-JSON 2xx is an error (as a JSON parse failure always was). A JSON
    // payload the SDK's balance parser rejects (TypeError) is still shown raw.
    if (call.error !== undefined && !(call.error instanceof TypeError)) {
      throw call.error;
    }

    // Update job with response and balance
    if (jobId) {
      updateJob(jobId, {
        ...recorded,
        rawResponse: data,
        status: 'completed',
        completedAt: new Date().toISOString(),
        // Store balance as costCredits so it shows on the job
        costCredits: call.value?.balance,
      });
    }

    return NextResponse.json(data, {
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
