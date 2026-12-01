// Maps every endpoint of the registry to the TYPED deAPI SDK method that sends
// it (sdk transport). The proxy calls these instead of the generic
// client.http.request, so the tester exercises the SDK library itself: its
// parameter handling, local validation, model-default filling and typed errors.
//
// Form values already use the API wire names (snake_case), which are also the
// SDK parameter names, so they pass straight through after type coercion
// (multipart values arrive as strings; the SDK expects numbers / booleans).
// Uploaded files become SDK FileInputs ({ data, filename, contentType }).
//
// Endpoints whose body the tester has already shaped for the API (web search /
// contents, OpenAI-compatible chat) pass that body as-is (`bindBody`).
//
// An endpoint with no SDK method is listed in RAW_ENDPOINTS and sent with
// client.http.request (marked "raw HTTP (no SDK method)" in the inspector).
// `node scripts/check-sdk-dispatch.mjs` verifies that every registry endpoint
// is mapped or explicitly raw, and that every mapped method exists on the client.
import type {
  ChatCompletionCreateParamsNonStreaming,
  ChatCompletionCreateParamsStreaming,
  ComposeParams,
  ComposePriceParams,
  DeapiClient,
  EmbeddingParams,
  EmbeddingPriceParams,
  EnhancePromptParams,
  FileInput,
  ImageGenerateParams,
  ImageRemoveBackgroundParams,
  ImageSizePriceParams,
  ImageTransformParams,
  ModelListParams,
  OCRExtractParams,
  OCRExtractPriceParams,
  PageParams,
  SynthesizeParams,
  SynthesizePriceParams,
  TranscribeSyncParams,
  TranscribeSyncPriceParams,
  TranscriptionParams,
  TranscriptionPriceParams,
  UsageParams,
  VideoAnimateParams,
  VideoAnimatePriceParams,
  VideoDescribeParams,
  VideoDescribePriceParams,
  VideoFromAudioParams,
  VideoFromAudioPriceParams,
  VideoGenerateParams,
  VideoGeneratePriceParams,
  VideoUpscaleParams,
  VideoUpscalePriceParams,
  WebContentsParams,
  WebSearchParams,
} from '@deapi/sdk';
import { EndpointDefinition, EndpointParam, JsonValue } from './types';
import { OAI_RAW_REASON } from './oai';

export interface DispatchInput {
  endpoint: EndpointDefinition;
  // Form values by wire name (file placeholders and tester-only fields removed).
  params: Record<string, JsonValue>;
  // Values that went into the URL path (e.g. request_id).
  pathParams: Record<string, JsonValue>;
  // Uploaded files in form order, under the field name they were sent as.
  files: { field: string; file: File }[];
  signal?: AbortSignal;
}

// Coerced parameters plus the files grouped by parameter name.
interface Prepared {
  p: Record<string, unknown>;
  one: (name: string) => FileInput | undefined;
  many: (name: string) => FileInput[] | undefined;
  path: (name: string) => string;
  opts: { signal?: AbortSignal };
}

export interface SdkBinding {
  // How the call reads in code, e.g. "client.images.generate".
  method: string;
  call: (client: DeapiClient, input: DispatchInput) => Promise<unknown>;
}

interface EndpointBindings {
  submit: SdkBinding;
  price?: SdkBinding;
}

// The SDK's parameter types are exact; the tester's are a generic map. The SDK
// validates the values it needs, so the cast is only a type-level bridge.
function as<T>(value: Record<string, unknown>): T {
  return value as unknown as T;
}

const TRUE_VALUES = new Set(['true', '1', 'on', 'yes']);
const FALSE_VALUES = new Set(['false', '0', 'off', 'no']);

function toBool(value: JsonValue): boolean | undefined {
  if (typeof value === 'boolean') return value;
  if (typeof value === 'number') return value !== 0;
  if (typeof value === 'string') {
    const v = value.trim().toLowerCase();
    if (TRUE_VALUES.has(v)) return true;
    if (FALSE_VALUES.has(v)) return false;
  }
  return undefined;
}

function toNumber(value: JsonValue): number | JsonValue | undefined {
  if (typeof value === 'number') return value;
  if (typeof value === 'string') {
    const v = value.trim();
    if (v === '') return undefined;
    const n = Number(v);
    // Not a number: pass it on unchanged and let the SDK / API reject it.
    return Number.isFinite(n) ? n : value;
  }
  return value;
}

function toJson(value: JsonValue): JsonValue | undefined {
  if (typeof value !== 'string') return value;
  if (value.trim() === '') return undefined;
  try {
    return JSON.parse(value) as JsonValue;
  } catch {
    return value;
  }
}

// Fields that are not in the registry but can reach the SDK.
const EXTRA_BOOLEANS = new Set(['enhance_prompt']);
const isCountField = (name: string) => name.endsWith('_count');

// Coerce one form value to the type its registry param declares.
function coerce(value: JsonValue, param: EndpointParam | undefined, name: string): unknown {
  if (value === null) return undefined;
  if (param?.type === 'number' || param?.valueType === 'number' || isCountField(name)) return toNumber(value);
  if (param?.type === 'boolean' || EXTRA_BOOLEANS.has(name)) return toBool(value);
  if (param?.type === 'lora-array' || param?.type === 'json') return toJson(value);
  if (typeof value === 'string' && value === '') return undefined;
  return value;
}

function toFileInput(file: File): FileInput {
  return { data: file, filename: file.name, contentType: file.type || undefined };
}

function prepare(input: DispatchInput): Prepared {
  const p: Record<string, unknown> = {};
  for (const [name, value] of Object.entries(input.params)) {
    const param = input.endpoint.params.find((x) => x.name === name);
    const coerced = coerce(value, param, name);
    if (coerced !== undefined) p[name] = coerced;
  }

  // `images[]` and `images` are the same SDK parameter (`images`).
  const groups = new Map<string, FileInput[]>();
  for (const { field, file } of input.files) {
    const name = field.replace(/\[\]$/, '');
    groups.set(name, [...(groups.get(name) ?? []), toFileInput(file)]);
  }

  return {
    p,
    one: (name) => groups.get(name)?.[0],
    many: (name) => groups.get(name),
    path: (name) => String(input.pathParams[name] ?? ''),
    opts: input.signal ? { signal: input.signal } : {},
  };
}

function bind(method: string, run: (client: DeapiClient, x: Prepared) => Promise<unknown>): SdkBinding {
  return { method, call: (client, input) => run(client, prepare(input)) };
}

// A body the tester already built in the API's shape (lib/web, lib/oai): passed
// as-is. Coercing it by the form's field types would break it (web `text` is a
// form checkbox but `true` or `{ max_length }` in the body).
function bindBody(
  method: string,
  run: (client: DeapiClient, body: Record<string, unknown>, opts: { signal?: AbortSignal }) => Promise<unknown>
): SdkBinding {
  return { method, call: (client, input) => run(client, input.params, input.signal ? { signal: input.signal } : {}) };
}

// A streamed chat completion is read to its end (the recorder keeps the raw
// events for the inspector); the chunks are its value.
async function chatCompletion(client: DeapiClient, body: Record<string, unknown>, opts: { signal?: AbortSignal }) {
  // Sent exactly as built (no `stream: false` added to a non-streamed body).
  if (body.stream !== true) return client.chat.completions.create(as<ChatCompletionCreateParamsNonStreaming>(body), opts);
  const stream = await client.chat.completions.create(as<ChatCompletionCreateParamsStreaming>(body), opts);
  const chunks: unknown[] = [];
  for await (const chunk of stream) chunks.push(chunk);
  return { object: 'chat.completion.stream', chunks };
}

// ── Shared bindings (several registry endpoints send the same SDK call) ──

const transcribeUrl: EndpointBindings = {
  submit: bind('client.transcription.create', (c, x) =>
    c.transcription.create(as<TranscriptionParams>(x.p), x.opts)),
  price: bind('client.transcription.createPrice', (c, x) =>
    c.transcription.createPrice(as<TranscriptionPriceParams>(x.p), x.opts)),
};

const transcribeFile: EndpointBindings = {
  submit: bind('client.transcription.create', (c, x) =>
    c.transcription.create(as<TranscriptionParams>({ ...x.p, source_file: x.one('source_file') }), x.opts)),
  price: bind('client.transcription.createPrice', (c, x) =>
    c.transcription.createPrice(as<TranscriptionPriceParams>({ ...x.p, source_file: x.one('source_file') }), x.opts)),
};

const transcribeSyncPrice = bind('client.transcription.transcribeSyncPrice', (c, x) =>
  c.transcription.transcribeSyncPrice(
    as<TranscribeSyncPriceParams>({ ...x.p, source_file: x.one('source_file') }),
    x.opts
  ));

const describePrice = bind('client.video.describePrice', (c, x) =>
  c.video.describePrice(as<VideoDescribePriceParams>({ ...x.p, video_file: x.one('video_file') }), x.opts));

// ── Registry endpoint id -> SDK method ──

export const SDK_DISPATCH: Record<string, EndpointBindings> = {
  txt2img: {
    submit: bind('client.images.generate', (c, x) => c.images.generate(as<ImageGenerateParams>(x.p), x.opts)),
    price: bind('client.images.generatePrice', (c, x) =>
      c.images.generatePrice(as<ImageGenerateParams>(x.p), x.opts)),
  },
  img2img: {
    submit: bind('client.images.transform', (c, x) =>
      c.images.transform(as<ImageTransformParams>({ ...x.p, image: x.one('image'), images: x.many('images') }), x.opts)),
    price: bind('client.images.transformPrice', (c, x) =>
      c.images.transformPrice(as<ImageTransformParams>({ ...x.p, image: x.one('image'), images: x.many('images') }), x.opts)),
  },
  img2video: {
    submit: bind('client.video.animate', (c, x) =>
      c.video.animate(
        as<VideoAnimateParams>({
          ...x.p,
          first_frame_image: x.one('first_frame_image'),
          last_frame_image: x.one('last_frame_image'),
          ref_images: x.many('ref_images'),
          ref_videos: x.many('ref_videos'),
          ref_audios: x.many('ref_audios'),
        }),
        x.opts
      )),
    // The tester sends reference lists as *_count fields here (see price-payload).
    price: bind('client.video.animatePrice', (c, x) =>
      c.video.animatePrice(as<VideoAnimatePriceParams>(x.p), x.opts)),
  },
  audio2video: {
    submit: bind('client.video.generateFromAudio', (c, x) =>
      c.video.generateFromAudio(
        as<VideoFromAudioParams>({
          ...x.p,
          audio: x.one('audio'),
          first_frame_image: x.one('first_frame_image'),
          last_frame_image: x.one('last_frame_image'),
        }),
        x.opts
      )),
    price: bind('client.video.generateFromAudioPrice', (c, x) =>
      c.video.generateFromAudioPrice(as<VideoFromAudioPriceParams>(x.p), x.opts)),
  },
  txt2video: {
    submit: bind('client.video.generate', (c, x) => c.video.generate(as<VideoGenerateParams>(x.p), x.opts)),
    price: bind('client.video.generatePrice', (c, x) =>
      c.video.generatePrice(as<VideoGeneratePriceParams>(x.p), x.opts)),
  },
  'vid-upscale': {
    submit: bind('client.video.upscale', (c, x) =>
      c.video.upscale(as<VideoUpscaleParams>({ ...x.p, video: x.one('video') }), x.opts)),
    price: bind('client.video.upscalePrice', (c, x) =>
      c.video.upscalePrice(as<VideoUpscalePriceParams>({ ...x.p, video: x.one('video') }), x.opts)),
  },
  txt2audio: {
    submit: bind('client.audio.synthesize', (c, x) =>
      c.audio.synthesize(as<SynthesizeParams>({ ...x.p, ref_audio: x.one('ref_audio') }), x.opts)),
    price: bind('client.audio.synthesizePrice', (c, x) =>
      c.audio.synthesizePrice(as<SynthesizePriceParams>(x.p), x.opts)),
  },
  txt2music: {
    submit: bind('client.audio.compose', (c, x) =>
      c.audio.compose(as<ComposeParams>({ ...x.p, reference_audio: x.one('reference_audio') }), x.opts)),
    price: bind('client.audio.composePrice', (c, x) => c.audio.composePrice(as<ComposePriceParams>(x.p), x.opts)),
  },
  vid2txt: transcribeUrl,
  aud2txt: transcribeUrl,
  videofile2txt: transcribeFile,
  audiofile2txt: transcribeFile,
  'audiofile2txt-sync': {
    submit: bind('client.transcription.transcribeSync', (c, x) =>
      c.transcription.transcribeSync(as<TranscribeSyncParams>({ ...x.p, source_file: x.one('source_file') }), x.opts)),
    price: transcribeSyncPrice,
  },
  // The endpoint IS the price quote (by duration).
  'audiosync2txt-price': { submit: transcribeSyncPrice },
  vid2desc: {
    submit: bind('client.video.describe', (c, x) => c.video.describe(as<VideoDescribeParams>(x.p), x.opts)),
    price: describePrice,
  },
  videofile2desc: {
    submit: bind('client.video.describe', (c, x) =>
      c.video.describe(as<VideoDescribeParams>({ ...x.p, video_file: x.one('video_file') }), x.opts)),
    price: describePrice,
  },
  // The endpoint IS the price quote (by duration).
  'vid2desc-price': { submit: describePrice },
  img2txt: {
    submit: bind('client.ocr.extract', (c, x) =>
      c.ocr.extract(as<OCRExtractParams>({ ...x.p, image: x.one('image') }), x.opts)),
    price: bind('client.ocr.extractPrice', (c, x) =>
      c.ocr.extractPrice(as<OCRExtractPriceParams>({ ...x.p, image: x.one('image') }), x.opts)),
  },
  'img-rmbg': {
    submit: bind('client.images.removeBackground', (c, x) =>
      c.images.removeBackground(as<ImageRemoveBackgroundParams>({ ...x.p, image: x.one('image') }), x.opts)),
    price: bind('client.images.removeBackgroundPrice', (c, x) =>
      c.images.removeBackgroundPrice(as<ImageSizePriceParams>({ ...x.p, image: x.one('image') }), x.opts)),
  },
  'img-upscale': {
    submit: bind('client.images.upscale', (c, x) =>
      c.images.upscale(as<ImageRemoveBackgroundParams>({ ...x.p, image: x.one('image') }), x.opts)),
    price: bind('client.images.upscalePrice', (c, x) =>
      c.images.upscalePrice(as<ImageSizePriceParams>({ ...x.p, image: x.one('image') }), x.opts)),
  },
  txt2embedding: {
    submit: bind('client.embeddings.create', (c, x) => c.embeddings.create(as<EmbeddingParams>(x.p), x.opts)),
    price: bind('client.embeddings.createPrice', (c, x) =>
      c.embeddings.createPrice(as<EmbeddingPriceParams>(x.p), x.opts)),
  },
  'prompt-enhancement': {
    submit: bind('client.prompts.enhance', (c, x) =>
      c.prompts.enhance(as<EnhancePromptParams>({ ...x.p, image: x.one('image') }), x.opts)),
    price: bind('client.prompts.enhancePrice', (c, x) =>
      c.prompts.enhancePrice(as<EnhancePromptParams>({ ...x.p, image: x.one('image') }), x.opts)),
  },
  models: {
    submit: bind('client.models.list', (c, x) => c.models.list(as<ModelListParams>(x.p), x.opts)),
  },
  balance: { submit: bind('client.balance', (c) => c.balance()) },
  'websocket-config': { submit: bind('client.websocketConfig', (c, x) => c.websocketConfig(x.opts)) },
  'request-status': {
    submit: bind('client.jobs.status', (c, x) => c.jobs.status(x.path('request_id'))),
  },
  account: { submit: bind('client.account.get', (c, x) => c.account.get(x.opts)) },
  'account-usage': {
    submit: bind('client.account.usage', (c, x) => c.account.usage(as<UsageParams>(x.p), x.opts)),
  },
  'account-payments': {
    submit: bind('client.account.payments', (c, x) => c.account.payments(as<PageParams>(x.p), x.opts)),
  },
  'key-current': { submit: bind('client.keys.current', (c, x) => c.keys.current(x.opts)) },
  'key-current-usage': {
    submit: bind('client.keys.currentUsage', (c, x) => c.keys.currentUsage(as<UsageParams>(x.p), x.opts)),
  },
  'keys-list': { submit: bind('client.keys.list', (c, x) => c.keys.list(as<PageParams>(x.p), x.opts)) },
  'key-get': { submit: bind('client.keys.get', (c, x) => c.keys.get(x.path('key_id'), x.opts)) },
  'key-usage': {
    submit: bind('client.keys.usage', (c, x) => c.keys.usage(x.path('key_id'), as<UsageParams>(x.p), x.opts)),
  },
  // The body comes from lib/web (flat form -> API body), the same for the call
  // and its free quote.
  'web-search': {
    submit: bindBody('client.web.search', (c, body, opts) => c.web.search(as<WebSearchParams>(body), opts)),
    price: bindBody('client.web.searchPrice', (c, body, opts) => c.web.searchPrice(as<WebSearchParams>(body), opts)),
  },
  'web-contents': {
    submit: bindBody('client.web.contents', (c, body, opts) => c.web.contents(as<WebContentsParams>(body), opts)),
    price: bindBody('client.web.contentsPrice', (c, body, opts) =>
      c.web.contentsPrice(as<WebContentsParams>(body), opts)),
  },
  // OpenAI-compatible API (the client's `oaiBaseUrl`, set from the profile's
  // OAI URL). The chat body comes from lib/oai.
  'oai-models': { submit: bind('client.chat.models', (c, x) => c.chat.models(x.opts)) },
  'oai-chat': { submit: bindBody('client.chat.completions.create', chatCompletion) },
};

// "Fetch all pages" of the models list: the SDK walks the pages itself.
export const MODELS_LIST_ALL: SdkBinding = bind('client.models.listAll', (c, x) =>
  c.models.listAll(as<ModelListParams>(x.p), x.opts));

// Registry endpoints the SDK has no typed method for (sent with
// client.http.request), with the reason shown in the inspector.
export const RAW_ENDPOINTS: Record<string, string> = {
  'oai-transcriptions': OAI_RAW_REASON,
};

export type DispatchResult = SdkBinding | { raw: string };

// The SDK call for an endpoint: its job submission (`submit`) or its /price
// quote (`price`). `{ raw }` = no typed method; use client.http.request.
export function sdkBinding(endpointId: string, kind: 'submit' | 'price'): DispatchResult {
  const bindings = SDK_DISPATCH[endpointId];
  if (!bindings) return { raw: RAW_ENDPOINTS[endpointId] ?? 'raw HTTP (no SDK method)' };
  const binding = kind === 'price' ? bindings.price : bindings.submit;
  return binding ?? { raw: `raw HTTP (no SDK ${kind} method)` };
}

// Self-check: every registry endpoint is mapped (with a price method when it
// has a price path) or explicitly raw, and every mapped method exists on the
// given client. Returns the problems found (empty = OK).
export function checkDispatchCoverage(endpoints: EndpointDefinition[], client: DeapiClient): string[] {
  const problems: string[] = [];
  const methodExists = (method: string) => {
    let target: unknown = { client };
    for (const part of method.split('.')) {
      target = target && typeof target === 'object' ? (target as Record<string, unknown>)[part] : undefined;
    }
    return typeof target === 'function';
  };
  const bindingsOf = (b: EndpointBindings) => [b.submit, ...(b.price ? [b.price] : [])];

  for (const endpoint of endpoints) {
    const bindings = SDK_DISPATCH[endpoint.id];
    if (!bindings) {
      if (!(endpoint.id in RAW_ENDPOINTS)) problems.push(`${endpoint.id}: not mapped and not listed in RAW_ENDPOINTS`);
      continue;
    }
    if (endpoint.hasPriceCalc && !bindings.price) problems.push(`${endpoint.id}: has a price path but no price method`);
    for (const b of bindingsOf(bindings)) {
      if (!methodExists(b.method)) problems.push(`${endpoint.id}: ${b.method} is not a function on DeapiClient`);
    }
  }
  if (!methodExists(MODELS_LIST_ALL.method)) problems.push(`${MODELS_LIST_ALL.method} is not a function on DeapiClient`);
  const ids = new Set(endpoints.map((e) => e.id));
  for (const id of [...Object.keys(SDK_DISPATCH), ...Object.keys(RAW_ENDPOINTS)]) {
    if (!ids.has(id)) problems.push(`${id}: mapped but not in the registry`);
  }
  return problems;
}
