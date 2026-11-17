import { NextResponse } from 'next/server';
import type { JobResult, Transcript, VideoDescription } from 'deapi-sdk';
import { loadConfig } from '@/lib/config';
import { getDeapiSession, errorMessage } from '@/lib/deapi-sdk';
import { getJob } from '@/lib/storage';
import { AsrSegment, AsrTranscription, VideoDescriptionResult } from '@/lib/types';

export const dynamic = 'force-dynamic';

// Preview cap, so a huge result can never blow up the UI.
const MAX_BYTES = 4 * 1024 * 1024;

// The job's status payload (`data` of GET /jobs/{id}) as stored in history, or
// a bare `result_url` when the job has not stored one yet.
function jobResultFor(jobId: string | null, url: string | null): JobResult | null {
  const job = jobId ? getJob(jobId) : null;
  const raw = job?.rawResponse;
  if (raw && typeof raw === 'object' && !Array.isArray(raw)) {
    const data = (raw as Record<string, unknown>).data;
    if (data && typeof data === 'object' && !Array.isArray(data)) {
      const result = data as Record<string, unknown>;
      if (result.result || result.result_url) return { status: 'done', ...result } as JobResult;
    }
  }
  return url ? { status: 'done', result_url: url } : null;
}

function cap(text: string) {
  const size = Buffer.byteLength(text, 'utf8');
  return { size, truncated: size > MAX_BYTES, text: size > MAX_BYTES ? text.slice(0, MAX_BYTES) : text };
}

// SDK Transcript -> the tester's AsrTranscription. The SDK keeps unknown
// segment / word fields; `language_probability` it does not keep, so it is read
// from the raw document.
function toAsr(t: Transcript): AsrTranscription | null {
  if (t.format !== 'json') return null;
  let languageProbability: number | undefined;
  try {
    const doc = JSON.parse(t.raw) as Record<string, unknown>;
    if (typeof doc.language_probability === 'number') languageProbability = doc.language_probability;
  } catch {
    languageProbability = undefined;
  }
  const segments: AsrSegment[] = t.segments.map((seg) => ({
    ...seg,
    start: seg.start ?? 0,
    end: seg.end ?? 0,
    text: seg.text,
    speaker: seg.speaker ?? undefined,
    words: seg.words?.map((w) => ({
      ...w,
      start: w.start ?? 0,
      end: w.end ?? 0,
      speaker: w.speaker ?? undefined,
      score: w.score ?? undefined,
    })),
  })) as AsrSegment[];
  return {
    text: t.text,
    language: t.language ?? undefined,
    language_probability: languageProbability,
    ts_level: (t.ts_level ?? undefined) as AsrTranscription['ts_level'],
    diarization_available: t.diarization_available ?? undefined,
    segments,
  };
}

// SDK VideoDescription -> the tester's VideoDescriptionResult. The SDK reads
// `merged` as a boolean; the tester shows it only as a count (×N), so a
// boolean is dropped.
function toDescription(d: VideoDescription): VideoDescriptionResult {
  return {
    ...d,
    events: d.events.map((e) => {
      const event = { ...e } as Record<string, unknown>;
      if (typeof event.merged !== 'number') delete event.merged;
      return event as unknown as VideoDescriptionResult['events'][number];
    }),
    scenes: d.scenes as VideoDescriptionResult['scenes'],
    meta: d.meta as VideoDescriptionResult['meta'],
  };
}

// GET /api/result/parsed?kind=transcript|video-description&jobId=...[&url=...]
//
// A finished transcription / video description, fetched and parsed by the SDK
// (client.transcription.getTranscript / client.video.getDescription): inline
// `result` when the job has one, else a download of `result_url` WITHOUT the
// API key. Returns the raw text too, for the "Raw JSON" view. When the SDK
// cannot parse the document, `parsed` is null and `sdkError` says why.
export async function GET(request: Request) {
  const search = new URL(request.url).searchParams;
  const kind = search.get('kind');
  if (kind !== 'transcript' && kind !== 'video-description') {
    return NextResponse.json({ error: "kind must be 'transcript' or 'video-description'" }, { status: 400 });
  }
  const result = jobResultFor(search.get('jobId'), search.get('url'));
  if (!result) return NextResponse.json({ error: 'No result for this job yet' }, { status: 404 });

  const config = loadConfig();
  let session;
  try {
    session = getDeapiSession({ apiUrl: config.apiUrl, apiToken: config.apiToken });
  } catch (err) {
    return NextResponse.json({ error: errorMessage(err) }, { status: 400 });
  }
  const { client, recorder } = session;
  const inline = !!result.result;
  const downloaded = () => recorder.last?.response;

  try {
    if (kind === 'transcript') {
      const transcript = await recorder.scope(() => client.transcription.getTranscript(result));
      return NextResponse.json({
        sdkMethod: 'client.transcription.getTranscript',
        inline,
        ...cap(transcript.raw),
        parsed: toAsr(transcript),
      });
    }

    const sdkMethod = 'client.video.getDescription';
    try {
      const description = await recorder.scope(() => client.video.getDescription(result));
      const text = inline
        ? typeof result.result === 'string' ? result.result : JSON.stringify(result.result)
        : downloaded()?.text ?? '';
      return NextResponse.json({ sdkMethod, inline, ...cap(text), parsed: toDescription(description) });
    } catch (err) {
      // The document arrived but the SDK rejected its shape: hand back the raw
      // text so the panel can still show it.
      const res = downloaded();
      const text = inline ? String(result.result) : res?.ok ? res.text : undefined;
      if (text === undefined) throw err;
      return NextResponse.json({ sdkMethod, inline, ...cap(text), parsed: null, sdkError: errorMessage(err) });
    }
  } catch (err) {
    const name = err instanceof Error ? err.name : 'Error';
    return NextResponse.json({ error: `${name}: ${errorMessage(err)}` }, { status: 502 });
  }
}
