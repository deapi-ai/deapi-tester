// Form parameter types
export type ParamType = 'text' | 'textarea' | 'number' | 'select' | 'file' | 'boolean' | 'json' | 'lora-array';

// Condition on another field's current value. An array of these means OR.
export interface VisibleWhen {
  field: string;
  values: string[];
  matchEmpty?: boolean;
}

export interface EndpointParam {
  name: string;
  label: string;
  type: ParamType;
  required: boolean;
  default?: string | number | boolean | null;
  placeholder?: string;
  description?: string;
  min?: number;
  max?: number;
  step?: number;
  options?: { value: string; label: string }[];  // for select
  accept?: string;  // for file (e.g. "image/*")
  nullable?: boolean;  // allows field to be disabled/set to null via toggle
  multiple?: boolean;  // for file: allows multiple file selection (array)
  multiFieldName?: string;  // for file with multiple: alternative field name when in multi mode (e.g. "images")
  // for file with multiFieldName: the field is ALWAYS an array, so start in multi mode and drop
  // the Single/Multiple switch. Used where the API has no single-file spelling of the field at all
  // (ref_images[] and friends), so offering "Single" would only ever produce a 422.
  multiOnly?: boolean;
  // File fields carrying the same `section` are boxed together under it, in
  // registry order. Use it where an endpoint takes two different sets of files
  // (e.g. keyframes vs. reference lists) that should not read as one form.
  section?: string;
  // One-line note rendered next to the section heading. Read from the first
  // param of the section.
  sectionNote?: string;
  // Key in the selected model's `info.limits` holding how many files this field
  // accepts (e.g. `max_ref_images`, `max_input_images`). The count is shown
  // against it and going over is flagged — the API rejects it. Never hardcode
  // the number here: it differs per model and only /models knows it.
  maxFilesFromModel?: string;
  // How this file field goes into the endpoint's /price call. `priceCountField`
  // sends how many files there are under that name (e.g. `ref_images_count`)
  // instead of the files; `priceOmit` leaves the field out of the quote entirely.
  // Without either, the files are uploaded exactly as in the main request.
  priceCountField?: string;
  priceOmit?: boolean;
  isPathParam?: boolean;  // for params that go in URL path (e.g. /request-status/{request_id})
  supportsArray?: boolean;  // allows toggling between single value and array of values (one per line)
  visibleWhen?: VisibleWhen | VisibleWhen[];  // conditional visibility based on other fields (array = OR)
  valueType?: 'number';  // for select fields: convert string value to number in payload
  // Capability gating from /models. The key is looked up in the selected model's
  // `info.features` first, then `info.limits`; the field is shown only when it is
  // truthy (a non-empty array counts). Models that publish no such capability get
  // the field hidden — which is exactly what the API validates against.
  visibleFromModel?: string;
  // Opt-in gate on one `info.features` flag (e.g. `supports_bpm`): the field is
  // hidden AND not sent only when the selected model sets that flag to exactly
  // `false`. An absent flag (or no model) keeps the field, unlike `visibleFromModel`.
  // A per-field mapping (structure) — never apply it blanket: some endpoints need
  // a field even when the model reports it unsupported (txt2img `guidance`).
  featureFlag?: string;
  // Key this field has in the model's `info.limits` (min_<key>/max_<key>) and
  // `info.defaults` when it differs from the wire name (txt2music
  // `inference_steps` -> `steps`). Without it the param's own name is used.
  modelKey?: string;
  // Select options taken from the selected model's `info.limits[<key>]`
  // (an array of strings, e.g. `timestamp_levels`).
  optionsFromModel?: string;
}

export interface EndpointDefinition {
  id: string;
  name: string;
  group: EndpointGroup;
  method: 'GET' | 'POST';
  path: string;                    // e.g. "/images/generations"
  description: string;
  contentType: 'json' | 'multipart';
  isAsync: boolean;                // returns request_id for polling
  hasPriceCalc: boolean;           // has price-calculation endpoint
  priceCalcPath?: string;          // e.g. "/images/generations/price"
  inferenceType?: string;          // maps to model inference_types when different from id (e.g. "vid_upscale" for id "vid-upscale")
  // The endpoint's own `path` IS a /price endpoint (a quote that no generation
  // form can produce, e.g. by duration alone). Its rows are logged as price
  // checks: the figure is a quote and nothing was charged.
  priceOnly?: boolean;
  // 'oai' = the OpenAI-compatible API: `path` is relative to the profile's
  // `oaiUrl` (e.g. https://oai.deapi.ai/v1), not to its `apiUrl`. Chat and its
  // model list use client.chat (the client's `oaiBaseUrl`); transcription has no
  // SDK method and is sent with client.http.request (lib/oai.ts).
  api?: 'oai';
  params: EndpointParam[];
}

export type EndpointGroup =
  | 'image-generation'
  | 'video-generation'
  | 'audio-generation'
  | 'music-generation'
  | 'transcription'
  | 'video-description'
  | 'ocr'
  | 'image-utils'
  | 'embeddings'
  | 'prompt-enhancement'
  | 'utility'
  | 'web'
  | 'oai'
  | 'account';

export interface EndpointGroupMeta {
  id: EndpointGroup;
  label: string;
  icon: string;        // emoji or lucide icon name
  description: string;
}

// Generic JSON type for API responses
export type JsonValue = string | number | boolean | null | JsonValue[] | { [key: string]: JsonValue };

// An uploaded file persisted to disk (content-addressed), so a multipart
// request can be duplicated with its files intact. Stored on the Job.
export interface UploadedFile {
  field: string;        // form field name as sent (e.g. "image", "images[]", "ref_audio")
  fileName: string;     // original file name
  storedName: string;   // on-disk name: "<sha256>.<ext>" (dedup key for ref-counting)
  mimeType: string;
  size: number;         // bytes
}

// Job / history
export interface Job {
  id: string;                      // uuid
  requestId: string;               // deAPI request_id
  endpointId: string;              // from registry
  params: Record<string, JsonValue>; // sent parameters
  rawRequest: {                    // raw HTTP request
    method: string;
    url: string;
    headers: Record<string, string>;
    body: JsonValue;
  };
  rawResponse?: JsonValue;         // raw HTTP response from deAPI
  rawResponseHeaders?: Record<string, string>; // response HTTP headers from deAPI (submit response)
  uploadedFiles?: UploadedFile[];  // persisted multipart uploads (for duplicate)
  // 'sending' is a tester-internal status: the job is persisted the moment the
  // user clicks Execute and stays 'sending' until the proxy responds (the API's
  // request_id / 'pending'/'processing' status is not known yet).
  status: 'sending' | 'pending' | 'processing' | 'completed' | 'failed' | 'cancelled';
  resultUrl?: string;              // result URL from deAPI
  localPath?: string;              // path to downloaded file
  error?: string;
  createdAt: string;               // ISO timestamp
  completedAt?: string;
  // Price-only pre-calculation (the "Check Price" button): the request went to
  // the endpoint's /price path, not the generation path. Logged like every other
  // request so the price endpoints can be exercised from the jobs list — it has
  // no request_id, is never polled, and nothing was charged for it.
  isPriceCheck?: boolean;
  // Pre-request estimate (from the endpoint's /price call made at submit time).
  // Includes the inline prompt-boost fee when the request asked for a boost.
  costCredits?: number;
  // Breakdown of the estimate, present only when an inline boost was requested.
  estimateBreakdown?: { base?: number; boost?: number };
  // What the request actually cost, read from the job status once it is terminal
  // (deAPI `price`). `isEstimated` is true for partner models whose charge is
  // still settling — the figure can change afterwards.
  finalPrice?: { amount: number; isEstimated: boolean } | null;
  // Inline prompt booster (`enhance_prompt`) outcome, from the job status.
  promptBoosted?: boolean;
  promptBoost?: {
    prompt?: string | null;
    promptOriginal?: string | null;
    negativePrompt?: string | null;
    negativePromptOriginal?: string | null;
  } | null;
  // How the request went through the deAPI SDK (transport, typed method, SDK
  // error details). Absent on jobs recorded before the SDK integration.
  sdk?: SdkCallInfo;
}

// ── deAPI SDK transport ──────────────────────────────────────
// `sdk`: each registry endpoint is sent through its typed SDK method
// (client.images.generate, ...). `raw`: the generic proxy (client.request(),
// client.http.request for a multipart body).
export type ApiTransport = 'sdk' | 'raw';

// Where the deAPI SDK runs: on the Next.js server (default) or in the page
// (bring-your-own-key style: the browser talks to deAPI directly).
export type SdkRuntime = 'server' | 'browser';

// A typed SDK error (or a local SDK validation error), for the inspector.
export interface SdkErrorInfo {
  className: string;               // e.g. ValidationError, InsufficientBalanceError, Error
  message: string;
  code?: string;                   // API error `code`, when sent
  statusCode?: number;
  errors?: Record<string, string[]>; // ValidationError field errors
  // True when the SDK rejected the call before sending anything (no HTTP request).
  local: boolean;
}

// A request the SDK made besides the endpoint call itself (e.g. the model
// catalogue it reads for fillModelDefaults).
export interface SdkExtraRequest {
  method: string;
  url: string;
  status?: number;
}

export interface SdkCallInfo {
  transport: ApiTransport;
  // Where the SDK ran (absent on older jobs = server).
  runtime?: SdkRuntime;
  // The SDK method that was called, e.g. "client.images.generate", or
  // "client.request" / "client.http.request" for the generic proxy / endpoints
  // without a typed method.
  method: string;
  // Why no typed method was used (raw transport, or no SDK method for the endpoint).
  rawReason?: string;
  fillModelDefaults?: boolean;
  error?: SdkErrorInfo;
  extraRequests?: SdkExtraRequest[];
  // Body fields the SDK added (e.g. filled from the model card) / form fields it did not send.
  addedFields?: string[];
  droppedFields?: string[];
}

// A webhook delivery received at /api/webhooks/deapi (data/webhooks.json).
export interface WebhookRecord {
  id: string;
  receivedAt: string;
  verified: boolean;
  profileName?: string;            // profile whose webhookSecret verified it
  error?: string;                  // why verification / parsing failed
  event?: string;                  // job.completed, job.failed, ...
  deliveryId?: string;
  requestId?: string;              // data.job_request_id
  status?: string;                 // data.status
  payload: JsonValue;              // the body (parsed JSON, or a text snippet)
}

// Configuration Profile (for multiple API keys/environments)
export interface ConfigProfile {
  id: string;                      // uuid
  name: string;                    // user-friendly name (e.g. "Production", "Dev")
  apiUrl: string;
  apiToken: string;
  // WebSocket (Pusher/soketi) realtime config — per environment. Non-secret,
  // so these are safe to expose to the client (the API token is NOT).
  wsEnabled?: boolean;             // use WebSocket as the primary status source
  wsKey?: string;                  // Pusher app key override (empty = discovered)
  wsHost?: string;                 // e.g. "soketi.deapi.ai"
  wsPort?: number;                 // e.g. 443
  wsForceTLS?: boolean;            // wss
  wsCluster?: string;              // Pusher cluster (cosmetic for self-hosted), e.g. "mt1"
  wsClientId?: string;             // private channel id: private-client.{id} (from dashboard)
  wsAuthUrl?: string;              // broadcasting/auth URL; blank = derive from apiUrl origin
  // Secret that signs webhook deliveries for this profile (verified by
  // /api/webhooks/deapi). Secret like the token: masked in config responses.
  webhookSecret?: string;
  // Base URL of the OpenAI-compatible API for this environment (e.g.
  // https://oai.deapi.ai/v1), used by the "OpenAI-compatible" endpoints with
  // the same API token. Blank = those endpoints are unavailable.
  oaiUrl?: string;
}

// Full configuration with multiple profiles
export interface AppConfigFull {
  activeProfileId: string;
  profiles: ConfigProfile[];
  outputDir: string;
  pollingIntervalMs: number;       // default 2000 (legacy; submit-time price/poll spacing)
  maxPollingAttempts: number;      // default 120 — caps reconciliation ticks per job
  fallbackPollIntervalMs: number;  // default 10000 — reconciliation poll cadence (WS is primary)
  apiTransport: ApiTransport;      // default 'sdk' — typed SDK methods vs generic HTTP proxy
  sdkFillModelDefaults: boolean;   // default true — SDK `fillModelDefaults` in sdk transport
  sdkRuntime: SdkRuntime;          // default 'server' — where the SDK runs (server or the page)
}

// Flat configuration (for backward compatibility with existing code)
export interface AppConfig {
  apiUrl: string;
  apiToken: string;
  oaiUrl: string;                  // '' when the profile has none
  outputDir: string;
  pollingIntervalMs?: number;      // default 2000
  maxPollingAttempts?: number;     // default 120 (4 minutes)
  apiTransport: ApiTransport;
  sdkFillModelDefaults: boolean;
  sdkRuntime: SdkRuntime;
}

// Model data from deAPI /models endpoint
export interface ModelLora {
  display_name: string;
  name: string;
}

export interface ModelVoice {
  name: string;
  slug: string;
  gender: 'male' | 'female';
}

export interface ModelLanguage {
  name: string;
  slug: string;
  voices: ModelVoice[];
}

export interface ModelFeatures {
  supports_steps?: boolean;
  supports_guidance?: boolean;
  supports_negative_prompt?: boolean;
  supports_last_frame?: boolean;
  supports_custom_output_size?: boolean;
  // ASR capabilities (transcription models)
  supports_timestamps?: boolean;
  supports_diarization?: boolean;
  // Video description: the model honours `preset` (its list is `limits.available_presets`)
  supports_presets?: boolean;
  // Text-to-music: when false the API drops the field and omits its limits
  supports_bpm?: boolean;
  supports_keyscale?: boolean;
  supports_timesignature?: boolean;
  supports_vocal_language?: boolean;
  supports_reference_audio?: boolean;
}

export interface ModelLimits {
  max_steps?: number;
  min_steps?: number;
  max_width?: number;
  min_width?: number;
  max_height?: number;
  min_height?: number;
  max_frames?: number;
  min_frames?: number;
  max_fps?: number;
  min_fps?: number;
  max_text?: number;
  min_text?: number;
  max_speed?: number;
  min_speed?: number;
  max_input_tokens?: number;
  max_total_tokens?: number;
  resolution_step?: number;
  available_ratios?: number[];
  max_input_images?: number;
  min_scale?: number;
  max_scale?: number;
  max_video_duration_seconds?: number;
  // ASR: timestamp granularities the model can deliver, e.g. ["segment", "word"]
  timestamp_levels?: string[];
  // ASR: language codes the model accepts; absent means "any value accepted"
  languages?: string[];
  // Video description: presets the model offers, e.g. ["fast", "balanced", "detail"].
  // Published only for a model with `features.supports_presets`.
  available_presets?: string[];
}

export interface ModelDefaults {
  steps?: number;
  width?: number;
  height?: number;
  frames?: number;
  fps?: number;
  prompt?: string;
  negative_prompt?: string;
  lang?: string;
  speed?: number;
  voice?: string;
  format?: string;
  sample_rate?: number;
}

export interface ModelInfo {
  limits?: ModelLimits;
  defaults?: ModelDefaults;
  features?: ModelFeatures;
}

// ── Transcription results ────────────────────────────────────
// deAPI reports what a transcription job actually produced under
// `data.transcription` on GET /jobs/{id}. `structured` decides how to read the
// result file: true → JSON object with `segments`, false → plain text.
export type TsLevel = 'none' | 'segment' | 'word' | 'char';

export interface TranscriptionMeta {
  language?: string | null;
  ts_level?: TsLevel | null;
  diarization_available?: boolean;
  structured?: boolean;
}

export interface AsrChar {
  char: string;
  start: number;
  end: number;
  score?: number;
}

export interface AsrWord {
  word: string;
  start: number;
  end: number;
  score?: number;
  speaker?: string;
  chars?: AsrChar[];
}

export interface AsrSegment {
  start: number;
  end: number;
  text: string;
  avg_logprob?: number;
  speaker?: string;
  words?: AsrWord[];
}

// The JSON result file produced when `structured` is true. Self-contained:
// full text, language and (when timestamps were asked for) segments.
export interface AsrTranscription {
  text?: string;
  language?: string;
  language_probability?: number;
  ts_level?: TsLevel;
  diarization_available?: boolean;
  segments?: AsrSegment[];
}

// ── Video description results ────────────────────────────────
// The JSON document behind `result_url` of a /videos/descriptions job (and,
// with `return_result_in_response`, the string in `data.result`). The API only
// guarantees numeric start/end and a description on every event; everything
// else is carried through from the worker as-is, so all of it is optional.
export interface VideoDescriptionEvent {
  start: number;
  end: number;
  description: string;
  // Merged from overlapping windows — a confidence signal. A count (how many
  // windows saw it independently, 2+) or a plain flag. Absent = seen once.
  merged?: number | boolean;
  // Seconds from its window's nearer edge — less context on one side.
  edge_distance?: number;
}

export interface VideoDescriptionScene {
  idx?: number;
  start?: number;
  end?: number;
  text?: string;
}

export interface VideoDescriptionMeta {
  duration?: number;
  // What the decoder actually delivered. Below `duration` = the source ended early.
  decoded_duration?: number;
  preset?: string;
  windows?: number;
  window_seconds?: number;
  // Windows that hit the token cap — their tails are unreliable.
  truncated_windows?: number[];
  [key: string]: JsonValue | undefined;
}

export interface VideoDescriptionResult {
  events: VideoDescriptionEvent[];
  scenes?: VideoDescriptionScene[];
  meta?: VideoDescriptionMeta;
}

export interface DeApiModel {
  name: string;
  slug: string;
  // v2 returns this as an object keyed by inference type; v1 returned a string array.
  inference_types: string[] | Record<string, unknown>;
  info: ModelInfo | [];
  loras?: ModelLora[];
  languages?: ModelLanguage[];
  // CommonMark note on behaviour the limits cannot express; null when there is none.
  spec?: string | null;
}
