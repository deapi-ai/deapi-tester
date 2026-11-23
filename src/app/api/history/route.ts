import { NextResponse } from 'next/server';
import { loadHistory, deleteJob, clearHistory, getJob, getJobByRequestId, addJob, generateJobId, updateJob } from '@/lib/storage';
import { getEndpointById } from '@/lib/endpoint-registry';
import { Job, JsonValue } from '@/lib/types';
import { maskSecretFields } from '@/lib/deapi-sdk';

// Defence in depth for jobs written by the page ("SDK runs on: browser"): the
// page masks secrets already; never store a token or webhook secret in clear.
function sanitize(update: Partial<Job>): Partial<Job> {
  const out: Partial<Job> = { ...update };
  if (out.params) out.params = maskSecretFields(out.params);
  if (out.rawRequest) {
    const headers: Record<string, string> = {};
    for (const [key, value] of Object.entries(out.rawRequest.headers ?? {})) {
      headers[key] = key.toLowerCase() === 'authorization' ? 'Bearer ***' : value;
    }
    out.rawRequest = { ...out.rawRequest, headers, body: maskSecretFields(out.rawRequest.body) };
  }
  return out;
}

// GET /api/history - Get all jobs or single job by ID
export async function GET(request: Request) {
  try {
    const { searchParams } = new URL(request.url);
    const id = searchParams.get('id');

    if (id) {
      const job = getJob(id);
      if (!job) {
        return NextResponse.json(
          { error: `Job '${id}' not found` },
          { status: 404 }
        );
      }
      return NextResponse.json(job);
    }

    const history = loadHistory();
    // Return newest first
    return NextResponse.json(history.reverse());
  } catch (error) {
    console.error('[deapi-tester] GET /api/history error:', error);
    return NextResponse.json(
      { error: 'Failed to load history' },
      { status: 500 }
    );
  }
}

// POST /api/history - Create a 'sending' job stub immediately, before the proxy
// round-trip. The UI shows the job the moment Execute is clicked; the proxy then
// updates this same job (by id) with the request_id and real status.
export async function POST(request: Request) {
  try {
    const body = await request.json();
    const endpointId: string = body.endpointId;
    // Secrets (webhook_secret) are never stored in clear.
    const params: Record<string, JsonValue> = maskSecretFields(
      body.params && typeof body.params === 'object' ? body.params : {}
    );

    const endpoint = getEndpointById(endpointId);
    if (!endpoint) {
      return NextResponse.json(
        { error: `Unknown endpoint: ${endpointId}` },
        { status: 400 }
      );
    }

    const jobId = generateJobId();
    const job: Job = {
      id: jobId,
      requestId: '',
      // Store the API path (without leading slash), matching the proxy convention.
      endpointId: endpoint.path.replace(/^\//, ''),
      params,
      rawRequest: {
        method: endpoint.method,
        url: endpoint.path,
        headers: {},
        body: params,
      },
      status: 'sending',
      createdAt: new Date().toISOString(),
    };
    addJob(job);

    return NextResponse.json({ jobId });
  } catch (error) {
    console.error('[deapi-tester] POST /api/history error:', error);
    return NextResponse.json(
      { error: 'Failed to create job' },
      { status: 500 }
    );
  }
}

// DELETE /api/history - Delete job(s)
export async function DELETE(request: Request) {
  try {
    const { searchParams } = new URL(request.url);
    const id = searchParams.get('id');
    const all = searchParams.get('all');

    if (all === 'true') {
      clearHistory();
      return NextResponse.json({ success: true, message: 'All history cleared' });
    }

    if (!id) {
      return NextResponse.json(
        { error: 'Missing id parameter. Use ?id=xxx or ?all=true' },
        { status: 400 }
      );
    }

    const deleted = deleteJob(id);
    if (!deleted) {
      return NextResponse.json(
        { error: `Job '${id}' not found` },
        { status: 404 }
      );
    }

    return NextResponse.json({ success: true, message: `Job '${id}' deleted` });
  } catch (error) {
    console.error('[deapi-tester] DELETE /api/history error:', error);
    return NextResponse.json(
      { error: 'Failed to delete job(s)' },
      { status: 500 }
    );
  }
}

// PUT /api/history - Store a complete job (the page's request engine in
// "SDK runs on: browser" mode). Creates it, or replaces the fields of an
// existing job with the same id.
export async function PUT(request: Request) {
  try {
    const job = (await request.json()) as Job;
    if (!job || typeof job.id !== 'string' || !job.id || typeof job.endpointId !== 'string') {
      return NextResponse.json({ error: 'A job with id and endpointId is required' }, { status: 400 });
    }
    const clean = sanitize(job) as Job;
    if (!updateJob(clean.id, clean)) addJob(clean);
    return NextResponse.json({ success: true, id: clean.id });
  } catch (error) {
    console.error('[deapi-tester] PUT /api/history error:', error);
    return NextResponse.json({ error: 'Failed to store job' }, { status: 500 });
  }
}

// PATCH /api/history?id=... (or ?requestId=...) - Update fields of one job
// (status polls and request results from the page in browser mode).
export async function PATCH(request: Request) {
  try {
    const { searchParams } = new URL(request.url);
    const id = searchParams.get('id');
    const requestId = searchParams.get('requestId');
    const target = id ? getJob(id) : requestId ? getJobByRequestId(requestId) : null;
    if (!target) {
      return NextResponse.json({ error: 'Job not found' }, { status: 404 });
    }
    const update = (await request.json()) as Partial<Job>;
    if (!update || typeof update !== 'object' || Array.isArray(update)) {
      return NextResponse.json({ error: 'An object of job fields is required' }, { status: 400 });
    }
    const clean = sanitize(update);
    delete clean.id;
    updateJob(target.id, clean);
    return NextResponse.json({ success: true, id: target.id });
  } catch (error) {
    console.error('[deapi-tester] PATCH /api/history error:', error);
    return NextResponse.json({ error: 'Failed to update job' }, { status: 500 });
  }
}
