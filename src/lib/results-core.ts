// Isomorphic cores of /api/models and /api/result/parsed: the server routes
// run them ("SDK runs on: server") and so does the page ("browser").
import type { JobResult, Transcript, VideoDescription } from '@deapi/sdk';
import { apiErrorMessage, DeapiSession, errorMessage, httpStatusOf, isHttpError, typedErrorMessage } from './sdk-traffic';
import { fetchAllPages } from './pagination';
import { asJson } from './proxy-sdk';
import { ApiTransport, AsrSegment, AsrTranscription, JsonValue, VideoDescriptionResult } from './types';

export interface CoreResult {
  status: number;
  body: unknown;
}

// ── Models ──────────────────────────────────────────────────────

// The full catalogue (deAPI caps `limit` at 50, so every page is walked). One
// attempt per page: a 429 is reported at once. sdk transport: the SDK's
// ModelInfo list (`client.models.listAll()`); if the SDK rejects the
// catalogue's shape, the raw page walk is the fallback and `warning` says so.
// raw transport: the raw page walk.
export async function modelsCore(session: DeapiSession, transport: ApiTransport): Promise<CoreResult> {
  let warning: string | undefined;
  if (transport === 'sdk') {
    try {
      const models = await session.recorder.scope(() => session.client.models.listAll());
      return { status: 200, body: { data: asJson(models) } };
    } catch (err) {
      if (isHttpError(err)) return { status: httpStatusOf(err) as number, body: { error: typedErrorMessage(err) } };
      if (err instanceof Error && (err.name === 'NetworkError' || err.name === 'AbortError')) throw err;
      warning = `SDK could not read the catalogue (${errorMessage(err)}); showing the raw list`;
      console.warn(`[deapi-tester] ${warning}`);
    }
  }
  const result = await fetchAllPages(session, '/models');
  if (!result.ok) return { status: result.status, body: { error: apiErrorMessage(result.body, result.status) } };
  return { status: 200, body: { data: result.data, meta: result.meta, ...(warning ? { warning } : {}) } };
}

// ── Parsed results (transcripts, video descriptions) ────────────

// The job's status payload (`data` of GET /jobs/{id}) as stored in history, or
// a bare `result_url` when the job has not stored one yet.
export function jobResultFrom(raw: JsonValue | undefined, url: string | null): JobResult | null {
  if (raw && typeof raw === 'object' && !Array.isArray(raw)) {
    const data = (raw as Record<string, unknown>).data;
    if (data && typeof data === 'object' && !Array.isArray(data)) {
      const result = data as Record<string, unknown>;
      if (result.result || result.result_url) return { status: 'done', ...result } as JobResult;
    }
  }
  return url ? { status: 'done', result_url: url } : null;
}

// Preview cap, so a huge result can never blow up the UI.
const MAX_BYTES = 4 * 1024 * 1024;

function cap(text: string) {
  const size = new TextEncoder().encode(text).byteLength;
  return { size, truncated: size > MAX_BYTES, text: size > MAX_BYTES ? text.slice(0, MAX_BYTES) : text };
}

// SDK Transcript -> the tester's AsrTranscription. The SDK keeps unknown fields
// (e.g. `language_probability`, segment `avg_logprob`, word `chars`).
function toAsr(t: Transcript): AsrTranscription | null {
  if (t.format !== 'json') return null;
  const languageProbability =
    typeof t.language_probability === 'number' ? t.language_probability : undefined;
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

// SDK VideoDescription -> the tester's VideoDescriptionResult. `merged` (a
// boolean flag or a count) is kept as sent; a null one is dropped.
function toDescription(d: VideoDescription): VideoDescriptionResult {
  return {
    ...d,
    events: d.events.map((e) => {
      const event = { ...e } as Record<string, unknown>;
      if (event.merged === null) delete event.merged;
      return event as unknown as VideoDescriptionResult['events'][number];
    }),
    scenes: d.scenes as VideoDescriptionResult['scenes'],
    meta: d.meta as VideoDescriptionResult['meta'],
  };
}


// A finished transcription / video description, fetched and parsed by the SDK
// (client.transcription.getTranscript / client.video.getDescription): inline
// `result` when the job has one, else a download of `result_url` WITHOUT the
// API key. Returns the raw text too, for the "Raw JSON" view. When the SDK
// rejects the document as invalid, `parsed` is null and `sdkError` says why.
export async function parsedResultCore(
  session: DeapiSession,
  kind: 'transcript' | 'video-description',
  result: JobResult
): Promise<CoreResult> {
  const done = (body: unknown, status = 200): CoreResult => ({ status, body });
  const { client, recorder } = session;
  const inline = !!result.result;
  const downloaded = () => recorder.last?.response;

  try {
    if (kind === 'transcript') {
      const transcript = await recorder.scope(() => client.transcription.getTranscript(result));
      return done({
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
        : (() => {
            const res = downloaded();
            return res && !res.binary ? res.text : JSON.stringify(description);
          })();
      return done({ sdkMethod, inline, ...cap(text), parsed: toDescription(description) });
    } catch (err) {
      // The document arrived but is not a valid description: hand back the
      // raw text with the SDK's error.
      const res = downloaded();
      const text = inline ? String(result.result) : res?.ok && !res.binary ? res.text : undefined;
      if (text === undefined) throw err;
      return done({ sdkMethod, inline, ...cap(text), parsed: null, sdkError: errorMessage(err) });
    }
  } catch (err) {
    const name = err instanceof Error ? err.name : 'Error';
    return done({ error: `${name}: ${errorMessage(err)}` }, 502);
  }
}
