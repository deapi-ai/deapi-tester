import { NextResponse } from 'next/server';
import { loadConfig } from '@/lib/config';
import { getDeapiSession, errorMessage } from '@/lib/deapi-sdk';
import { jobResultFrom, parsedResultCore } from '@/lib/results-core';
import { getJob } from '@/lib/storage';

export const dynamic = 'force-dynamic';

// GET /api/result/parsed?kind=transcript|video-description&jobId=...[&url=...]
// A finished transcription / video description parsed by the SDK (see
// lib/results-core). The job's stored status payload is the source; `url` is
// the fallback when the job has not stored one yet.
export async function GET(request: Request) {
  const search = new URL(request.url).searchParams;
  const kind = search.get('kind');
  if (kind !== 'transcript' && kind !== 'video-description') {
    return NextResponse.json({ error: "kind must be 'transcript' or 'video-description'" }, { status: 400 });
  }
  const jobId = search.get('jobId');
  const result = jobResultFrom(jobId ? getJob(jobId)?.rawResponse : undefined, search.get('url'));
  if (!result) return NextResponse.json({ error: 'No result for this job yet' }, { status: 404 });

  const config = loadConfig();
  let session;
  try {
    session = getDeapiSession({ apiUrl: config.apiUrl, apiToken: config.apiToken });
  } catch (err) {
    return NextResponse.json({ error: errorMessage(err) }, { status: 400 });
  }
  const out = await parsedResultCore(session, kind, result);
  return NextResponse.json(out.body, { status: out.status });
}
