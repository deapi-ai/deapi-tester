import { NextResponse } from 'next/server';
import { loadConfig } from '@/lib/config';
import { errorMessage, getDeapiSession } from '@/lib/deapi-sdk';
import { proxyInputFromFormData, proxyInputFromJson, runProxyRequest, JobStore } from '@/lib/request-engine';
import { addJob, generateJobId, updateJob } from '@/lib/storage';
import { saveUploadedFile } from '@/lib/upload-storage';
import { JsonValue } from '@/lib/types';

// Server-side persistence for the request engine.
const serverStore: JobStore = {
  generateJobId,
  addJob: async (job) => {
    addJob(job);
  },
  updateJob: async (id, update) => updateJob(id, update) !== null,
  saveUploads: async (entries) => {
    const saved = [];
    for (const { field, file } of entries) {
      const buffer = Buffer.from(await file.arrayBuffer());
      saved.push(saveUploadedFile(buffer, file.name, file.type, field));
    }
    return saved;
  },
};

// POST /api/proxy - Send one registry request to deAPI through the SDK
// ("SDK runs on: server"). The flow itself is lib/request-engine.ts, which the
// page runs too in "SDK runs on: browser".
export async function POST(request: Request) {
  try {
    const contentType = request.headers.get('content-type') || '';
    const input = contentType.includes('multipart/form-data')
      ? proxyInputFromFormData(await request.formData())
      : proxyInputFromJson((await request.json()) as Record<string, JsonValue>);

    const config = loadConfig();
    const result = await runProxyRequest(
      input,
      {
        apiUrl: config.apiUrl,
        apiToken: config.apiToken,
        oaiUrl: config.oaiUrl,
        apiTransport: config.apiTransport,
        sdkFillModelDefaults: config.sdkFillModelDefaults,
        runtime: 'server',
      },
      serverStore,
      ({ fillModelDefaults, apiUrl, oaiUrl }) =>
        getDeapiSession({ apiUrl: apiUrl ?? config.apiUrl, apiToken: config.apiToken, fillModelDefaults, oaiUrl })
    );
    return NextResponse.json(result.body, { status: result.status });
  } catch (error) {
    // An unreadable request body: 500 + its message, as the route always answered.
    console.error('[deapi-tester] POST /api/proxy error:', error);
    return NextResponse.json({ error: errorMessage(error) }, { status: 500 });
  }
}
