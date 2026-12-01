import { SYNC_TRANSCRIPTION_MODEL } from '@deapi/sdk';
import { EndpointDefinition, EndpointGroupMeta, EndpointParam, Job } from './types';
import { ENHANCEMENT_TYPE_OPTIONS } from './prompt-enhancement';

// ============================================================
// ENDPOINT GROUPS
// ============================================================
export const ENDPOINT_GROUPS: EndpointGroupMeta[] = [
  {
    id: 'image-generation',
    label: 'Image Generation',
    icon: '🖼️',
    description: 'Text-to-Image, Image-to-Image',
  },
  {
    id: 'video-generation',
    label: 'Video Generation',
    icon: '🎬',
    description: 'Text-to-Video, Image-to-Video, Video Upscale',
  },
  {
    id: 'audio-generation',
    label: 'Audio / TTS',
    icon: '🔊',
    description: 'Text-to-Speech',
  },
  {
    id: 'music-generation',
    label: 'Music Generation',
    icon: '🎵',
    description: 'Text-to-Music',
  },
  {
    id: 'transcription',
    label: 'Transcription',
    icon: '📝',
    description: 'Video/Audio to Text (Whisper)',
  },
  {
    id: 'video-description',
    label: 'Video Description',
    icon: '🎞️',
    description: 'Timestamped index of what happens on screen',
  },
  {
    id: 'ocr',
    label: 'OCR',
    icon: '👁️',
    description: 'Image to Text extraction',
  },
  {
    id: 'image-utils',
    label: 'Image Utils',
    icon: '🔧',
    description: 'Background removal, upscaling',
  },
  {
    id: 'embeddings',
    label: 'Embeddings',
    icon: '🧮',
    description: 'Text to vector embeddings',
  },
  {
    id: 'prompt-enhancement',
    label: 'Prompt Booster',
    icon: '✨',
    description: 'Enhance prompts per model',
  },
  {
    id: 'utility',
    label: 'Utility',
    icon: '⚙️',
    description: 'Balance, models, job results',
  },
  {
    id: 'web',
    label: 'Web Search',
    icon: '🌐',
    description: 'Search the web, read known pages',
  },
  {
    id: 'oai',
    label: 'OpenAI-compatible',
    icon: '🧩',
    description: 'Chat and transcription on the OpenAI-compatible API (profile OAI URL)',
  },
  {
    id: 'account',
    label: 'Account & Keys',
    icon: '🔑',
    description: 'Account, usage, payments, API keys (admin keys only)',
  },
];

// ============================================================
// SHARED PARAM BUILDERS (DRY helpers)
// ============================================================
// NOTE: These define form STRUCTURE only.
// Actual values (options, min/max, defaults) come from /models API
// and are applied dynamically in EndpointForm.

const promptParam = (required = true): EndpointParam => ({
  name: 'prompt',
  label: 'Prompt',
  type: 'textarea',
  required,
  placeholder: 'Describe what you want to generate...',
  description: 'Text description of desired output',
});

const negativePromptParam = (): EndpointParam => ({
  name: 'negative_prompt',
  label: 'Negative Prompt',
  type: 'textarea',
  required: false,
  placeholder: 'What to avoid in the output...',
  description: 'Text describing what to exclude',
});

const modelSelectParam = (): EndpointParam => ({
  name: 'model',
  label: 'Model',
  type: 'select',
  required: true,
  description: 'AI model to use for generation',
});

// Model of the synchronous transcription endpoints: typed, because GET /models
// never lists sync transcription models (see the endpoints below). Prefilled
// with the SDK's default model id (SYNC_TRANSCRIPTION_MODEL), which is what the
// SDK sends when the field is left empty.
const syncModelParam = (): EndpointParam => ({
  name: 'model',
  label: 'Model',
  type: 'text',
  required: true,
  default: SYNC_TRANSCRIPTION_MODEL,
  description: 'Sync transcription model id (the SDK default is prefilled). It is not in the model list: the API leaves sync models out.',
});

// Webhook fields of a job endpoint. Both optional. The SDK refuses a secret
// without a URL, or a URL that is not https, before sending; every other rule
// (the secret's length, ...) is the API's (a 422 states it).
const webhookParams = (): EndpointParam[] => [
  {
    name: 'webhook_url',
    label: 'Webhook URL',
    type: 'text',
    required: false,
    placeholder: 'https://your-public-host/api/webhooks/deapi',
    description:
      'HTTPS URL that receives job events. To receive them in this tester, expose it publicly (e.g. a tunnel) and point it at /api/webhooks/deapi.',
  },
  {
    name: 'webhook_secret',
    label: 'Webhook Secret',
    type: 'text',
    required: false,
    placeholder: 'A long random string',
    description: 'Signs this job\'s webhook deliveries (requires Webhook URL; the API states its length rules). Set the same value as the profile\'s webhook secret to verify them here.',
  },
];

// Query of the account / key usage endpoints.
const usageParams = (withKeyGrouping: boolean): EndpointParam[] => [
  {
    name: 'from',
    label: 'From',
    type: 'text',
    required: false,
    placeholder: '2026-01-01',
    description: 'Start of the window (ISO 8601 date or datetime)',
  },
  {
    name: 'to',
    label: 'To',
    type: 'text',
    required: false,
    placeholder: '2026-01-31',
    description: 'End of the window (ISO 8601 date or datetime)',
  },
  {
    name: 'group_by',
    label: 'Group By',
    type: 'select',
    required: false,
    options: [
      { value: '', label: '(none)' },
      { value: 'day', label: 'day' },
      { value: 'hour', label: 'hour' },
      ...(withKeyGrouping ? [{ value: 'key', label: 'key' }] : []),
      { value: 'type', label: 'type' },
      { value: 'model', label: 'model' },
    ],
    description: 'Group the report rows',
  },
];

// Pagination of the account list endpoints.
const pageParams = (): EndpointParam[] => [
  {
    name: 'page',
    label: 'Page',
    type: 'number',
    required: false,
    min: 1,
    step: 1,
    placeholder: '1',
    description: 'Page number',
  },
  {
    name: 'limit',
    label: 'Limit',
    type: 'number',
    required: false,
    min: 1,
    max: 100,
    step: 1,
    placeholder: '50',
    description: 'Items per page (max 100)',
  },
];

const keyIdParam = (): EndpointParam => ({
  name: 'key_id',
  label: 'Key ID',
  type: 'text',
  required: true,
  isPathParam: true,
  placeholder: '123',
  description: 'API key id (see List Keys)',
});

const seedParam = (): EndpointParam => ({
  name: 'seed',
  label: 'Seed',
  type: 'number',
  required: false,
  nullable: true,
  default: Math.floor(Math.random() * 1000000),
  placeholder: 'Random seed for reproducibility',
  description: 'Seed for reproducible results',
});

const stepsParam = (): EndpointParam => ({
  name: 'steps',
  label: 'Steps',
  type: 'number',
  required: false,
  nullable: true,
  description: 'Inference steps. Higher = better quality, slower.',
});

const guidanceParam = (): EndpointParam => ({
  name: 'guidance',
  label: 'Guidance Scale',
  type: 'number',
  required: false,
  nullable: true,
  step: 0.5,
  description: 'How closely to follow the prompt. Higher = more literal.',
});

const widthParam = (): EndpointParam => ({
  name: 'width',
  label: 'Width',
  type: 'number',
  required: false,
  nullable: true,
  description: 'Output width in pixels',
});

const heightParam = (): EndpointParam => ({
  name: 'height',
  label: 'Height',
  type: 'number',
  required: false,
  nullable: true,
  description: 'Output height in pixels',
});

const lorasParam = (): EndpointParam => ({
  name: 'loras',
  label: 'LoRA Adapters',
  type: 'lora-array',
  required: false,
  description: 'Array of LoRA adapters [{name, weight}]. Leave empty if not using.',
});

// Shared controls for every /audio/transcriptions endpoint.
//
// What a model can actually do is published by GET /models and the API
// validates against it, so these fields are capability-gated rather than
// hardcoded: `ts_level` appears only for models publishing
// `info.limits.timestamp_levels` (and takes its options from that list),
// `diarize` only for models with `info.features.supports_diarization`.
// A legacy model that publishes neither shows just Include Timestamps.
//
// `urlSource` adds Include Metadata, which only makes sense for URL sources —
// the API returns null metadata for an uploaded file.
const transcriptionParams = (opts?: { urlSource?: boolean }): EndpointParam[] => [
  {
    name: 'include_ts',
    label: 'Include Timestamps',
    type: 'boolean',
    required: false,
    default: false,
    description: 'Return times for each unit. Diarize or a Timestamp Level turns it on (the SDK sends include_ts: true).',
  },
  {
    name: 'ts_level',
    label: 'Timestamp Level',
    type: 'select',
    required: false,
    default: 'segment',
    // Fallback list; replaced by the model's own `timestamp_levels` when published.
    options: [
      { value: 'segment', label: 'Segment' },
      { value: 'word', label: 'Word' },
      { value: 'char', label: 'Char' },
    ],
    optionsFromModel: 'timestamp_levels',
    visibleFromModel: 'timestamp_levels',
    visibleWhen: [
      { field: 'include_ts', values: ['true'] },
      { field: 'diarize', values: ['true'] },
    ],
    description: 'Granularity of the timestamps. Sent only when timestamps are requested.',
  },
  {
    name: 'diarize',
    label: 'Diarize (speakers)',
    type: 'boolean',
    required: false,
    default: false,
    visibleFromModel: 'supports_diarization',
    description: 'Label each timed unit with a detected speaker. Implies timestamps.',
  },
  {
    name: 'lang',
    label: 'Language',
    type: 'text',
    required: false,
    placeholder: 'auto',
    description: 'ISO code hint (e.g. en, pl). Blank or "auto" = auto-detect.',
  },
  ...(opts?.urlSource
    ? [
        {
          name: 'include_metadata',
          label: 'Include Metadata',
          type: 'boolean' as const,
          required: false,
          default: false,
          description:
            'Return source info (title, channel, uploader, upload date, view/like/comment counts) on the job status.',
        },
      ]
    : []),
];

// Shared controls for every /videos/descriptions endpoint.
//
// `preset` is the only model knob: it fixes the per-frame detail and, through
// the model's constant pixel budget per call, the window length — so it is also
// what the price follows. It is capability-gated like ts_level: shown only for a
// model publishing `info.limits.available_presets` (the API publishes that list
// only with `supports_presets`), options taken from that list. Picking
// "Select..." sends it empty, which the API reads as "not sent" and pins the
// platform default (balanced).
//
// `urlSource` adds Include Metadata — an uploaded file never has any, and the
// flag is not charged on one. `withResult` adds Return Result in Response,
// which only means something on the job request, not on a quote.
const videoDescriptionParams = (opts?: {
  urlSource?: boolean;
  withResult?: boolean;
}): EndpointParam[] => [
  {
    name: 'preset',
    label: 'Preset',
    type: 'select',
    required: false,
    default: 'balanced',
    // Fallback list; replaced by the model's own `available_presets` when published.
    options: [
      { value: 'fast', label: 'Fast' },
      { value: 'balanced', label: 'Balanced' },
      { value: 'detail', label: 'Detail' },
    ],
    optionsFromModel: 'available_presets',
    visibleFromModel: 'available_presets',
    description:
      'Detail per frame. Higher presets read small on-screen text and logos, but cut the video into more windows — slower and pricier.',
  },
  ...(opts?.urlSource
    ? [
        {
          name: 'include_metadata',
          label: 'Include Metadata',
          type: 'boolean' as const,
          required: false,
          default: false,
          description:
            'Return source info (title, channel, uploader, upload date, view/like/comment counts) on the job status. Flat surcharge, same as transcription.',
        },
      ]
    : []),
  ...(opts?.withResult
    ? [
        {
          name: 'return_result_in_response',
          label: 'Return Result in Response',
          type: 'boolean' as const,
          required: false,
          default: false,
          description: 'Also put the description JSON inline in the job status `result`, next to result_url.',
        },
      ]
    : []),
];

// ============================================================
// ENDPOINT DEFINITIONS
// ============================================================

const REGISTRY: EndpointDefinition[] = [
  // ── Image Generation ──────────────────────────────────────
  {
    id: 'txt2img',
    name: 'Text to Image',
    group: 'image-generation',
    method: 'POST',
    path: '/images/generations',
    description: 'Generate image from text prompt',
    contentType: 'json',
    isAsync: true,
    hasPriceCalc: true,
    priceCalcPath: '/images/generations/price',
    params: [
      promptParam(),
      negativePromptParam(),
      modelSelectParam(),
      widthParam(),
      heightParam(),
      guidanceParam(),
      stepsParam(),
      seedParam(),
      lorasParam(),
    ],
  },

  {
    id: 'img2img',
    name: 'Image to Image',
    group: 'image-generation',
    method: 'POST',
    path: '/images/edits',
    description: 'Edit/transform image using AI',
    contentType: 'multipart',
    isAsync: true,
    hasPriceCalc: true,
    priceCalcPath: '/images/edits/price',
    params: [
      {
        name: 'image',
        label: 'Input Image',
        type: 'file',
        required: true,
        accept: 'image/*',
        multiple: true,
        multiFieldName: 'images[]',
        maxFilesFromModel: 'max_input_images',
        description: 'Single image (image) or several (images[]). How many the model takes is shown on the field.',
      },
      promptParam(),
      modelSelectParam(),
      widthParam(),
      heightParam(),
      guidanceParam(),
      stepsParam(),
      seedParam(),
      lorasParam(),
    ],
  },

  // ── Video Generation ──────────────────────────────────────
  {
    id: 'img2video',
    name: 'Image to Video',
    group: 'video-generation',
    method: 'POST',
    path: '/videos/animations',
    description: 'Animate static image into video',
    contentType: 'multipart',
    isAsync: true,
    hasPriceCalc: true,
    priceCalcPath: '/videos/animations/price',
    params: [
      // Two mutually exclusive input shapes. The keyframe anchors below are the classic one;
      // the reference lists further down are MiniMax-H3's Ref2VA mode. Sending both is a 422
      // (`prohibits`), and sending neither is a 422 too — hence `required: false` on the first
      // frame, which the API spells `required_without_all:ref_images,ref_videos`.
      {
        name: 'first_frame_image',
        label: 'First Frame Image',
        type: 'file',
        required: false,
        accept: 'image/*',
        section: 'Keyframes',
        sectionNote: 'Animate between frames — cannot be combined with references',
        description: 'Starting frame image. Required unless you supply reference images/videos below — the two modes cannot be combined.',
      },
      {
        name: 'last_frame_image',
        label: 'Last Frame Image',
        type: 'file',
        required: false,
        accept: 'image/*',
        section: 'Keyframes',
        description: 'Optional ending frame image. Keyframe mode only.',
      },
      // ⛔ ORDER IS THE CONTRACT. Position in each list is what the prompt's <Picture N> /
      // <Video N> / <Audio N> tags resolve against, counted 1-based WITHIN each type. The API
      // binds by the index it receives, so the upload order here is the numbering — reordering
      // the files silently rebinds every tag the prompt refers to and nothing raises.
      //
      // ⚠️ A reference video that carries a soundtrack consumes an <Audio N> slot of its own,
      // immediately before its <Video N> — so ref_audios[0] becomes <Audio 2>, not <Audio 1>.
      // The response echoes `reference_labels` with the mapping each file actually answers to;
      // read it rather than assuming.
      //
      // Sent as `ref_images[]` etc. so PHP builds the dense 0-based array the API requires.
      // Shown only for models that declare the matching capability, which is exactly what the
      // API validates against — a model may take image references and not audio ones.
      {
        name: 'ref_images',
        label: 'Reference Images',
        type: 'file',
        required: false,
        accept: 'image/*',
        multiple: true,
        multiFieldName: 'ref_images[]',
        multiOnly: true,
        maxFilesFromModel: 'max_ref_images',
        // The quote takes the count, not the files: more than 2 images is x2.
        priceCountField: 'ref_images_count',
        section: 'References (Ref2VA)',
        sectionNote: 'Order = binding: 1st image is <Picture 1>. Drag tiles to renumber.',
        visibleFromModel: 'supports_image_refs',
        description: 'Ref2VA: reference images in binding order — the first is <Picture 1>. Aspect ratio must be within 1:4..4:1. The count the model accepts is shown on the field.',
      },
      {
        name: 'ref_videos',
        label: 'Reference Videos',
        type: 'file',
        required: false,
        accept: 'video/*,.mp4,.mov,.webm,.avi,.mkv',
        multiple: true,
        multiFieldName: 'ref_videos[]',
        multiOnly: true,
        maxFilesFromModel: 'max_ref_videos',
        // Any reference video is x3 (the highest multiplier wins, they do not compound).
        priceCountField: 'ref_videos_count',
        section: 'References (Ref2VA)',
        visibleFromModel: 'supports_video_refs',
        description: 'Ref2VA: reference video, 2-5 seconds. Its soundtrack, if any, takes <Audio 1> and pushes every reference audio down by one.',
      },
      {
        name: 'ref_audios',
        label: 'Reference Audios',
        type: 'file',
        required: false,
        accept: 'audio/*,.wav,.mp3,.flac,.ogg,.m4a',
        multiple: true,
        multiFieldName: 'ref_audios[]',
        multiOnly: true,
        maxFilesFromModel: 'max_ref_audios',
        // No surcharge and no count field — reference audio is not part of the quote.
        priceOmit: true,
        section: 'References (Ref2VA)',
        visibleFromModel: 'supports_audio_refs',
        description: 'Ref2VA: reference audio. Cannot stand alone — needs at least one reference image or video.',
      },
      promptParam(),
      negativePromptParam(),
      modelSelectParam(),
      widthParam(),
      heightParam(),
      guidanceParam(),
      stepsParam(),
      {
        name: 'frames',
        label: 'Frames',
        type: 'number',
        required: false,
        nullable: true,
        description: 'Number of frames to generate',
      },
      {
        name: 'fps',
        label: 'FPS',
        type: 'number',
        required: false,
        nullable: true,
        description: 'Frames per second',
      },
      seedParam(),
    ],
  },

  {
    id: 'audio2video',
    name: 'Audio to Video',
    group: 'video-generation',
    method: 'POST',
    path: '/videos/audio-syncs',
    description: 'Generate video from audio',
    contentType: 'multipart',
    isAsync: true,
    hasPriceCalc: true,
    priceCalcPath: '/videos/audio-syncs/price',
    params: [
      promptParam(),
      negativePromptParam(),
      {
        name: 'audio',
        label: 'Audio File',
        type: 'file',
        required: true,
        accept: 'audio/*,.mp3,.wav,.ogg,.flac',
        description: 'Audio to condition the video (mp3/wav/ogg/flac, max 20MB)',
      },
      {
        name: 'first_frame_image',
        label: 'First Frame Image',
        type: 'file',
        required: false,
        accept: 'image/*',
        description: 'Optional starting frame image',
      },
      {
        name: 'last_frame_image',
        label: 'Last Frame Image',
        type: 'file',
        required: false,
        accept: 'image/*',
        description: 'Optional ending frame image',
      },
      modelSelectParam(),
      widthParam(),
      heightParam(),
      guidanceParam(),
      stepsParam(),
      {
        name: 'frames',
        label: 'Frames',
        type: 'number',
        required: false,
        nullable: true,
        description: 'Number of frames to generate',
      },
      {
        name: 'fps',
        label: 'FPS',
        type: 'number',
        required: false,
        nullable: true,
        description: 'Frames per second',
      },
      seedParam(),
    ],
  },

  {
    id: 'txt2video',
    name: 'Text to Video',
    group: 'video-generation',
    method: 'POST',
    path: '/videos/generations',
    description: 'Generate video from text description',
    contentType: 'json',
    isAsync: true,
    hasPriceCalc: true,
    priceCalcPath: '/videos/generations/price',
    params: [
      promptParam(),
      negativePromptParam(),
      modelSelectParam(),
      widthParam(),
      heightParam(),
      guidanceParam(),
      stepsParam(),
      {
        name: 'frames',
        label: 'Frames',
        type: 'number',
        required: false,
        nullable: true,
        description: 'Number of frames to generate',
      },
      {
        name: 'fps',
        label: 'FPS',
        type: 'number',
        required: false,
        nullable: true,
        description: 'Frames per second',
      },
      seedParam(),
    ],
  },

  {
    id: 'vid-upscale',
    name: 'Video Upscale',
    group: 'video-generation',
    method: 'POST',
    path: '/videos/upscales',
    description: 'Upscale video resolution',
    contentType: 'multipart',
    isAsync: true,
    hasPriceCalc: true,
    priceCalcPath: '/videos/upscales/price',
    params: [
      {
        name: 'video',
        label: 'Input Video',
        type: 'file',
        required: true,
        accept: 'video/*,.mp4,.mpeg,.mov,.avi,.wmv,.ogg',
        description: 'Input video file to upscale (MP4, MPEG, QuickTime, AVI, WMV, OGG)',
      },
      modelSelectParam(),
      {
        name: 'scale',
        label: 'Scale',
        type: 'number',
        required: false,
        nullable: true,
        description: 'Upscale factor (e.g. 2 for 2x). Empty = model default.',
      },
    ],
  },

  // ── Audio / TTS ───────────────────────────────────────────
  {
    id: 'txt2audio',
    name: 'Text to Speech',
    group: 'audio-generation',
    method: 'POST',
    path: '/audio/speech',
    description: 'Convert text to natural speech',
    contentType: 'multipart',
    isAsync: true,
    hasPriceCalc: true,
    priceCalcPath: '/audio/speech/price',
    params: [
      {
        name: 'text',
        label: 'Text',
        type: 'textarea',
        required: true,
        placeholder: 'Text to convert to speech...',
      },
      {
        name: 'instruct',
        label: 'Instruct',
        type: 'textarea',
        required: false,
        placeholder: 'A young female voice, clear and warm',
        description: 'Voice description (voice_design) or style control (custom_voice)',
        visibleWhen: { field: 'mode', values: ['voice_design', 'custom_voice'], matchEmpty: true },
      },
      {
        name: 'ref_audio',
        label: 'Reference Audio',
        type: 'file',
        required: false,
        accept: 'audio/*,.mp3,.wav,.flac,.ogg,.m4a',
        description: 'Reference audio for voice cloning (mp3/wav/flac/ogg/m4a, max 10MB, 3-10s)',
        visibleWhen: { field: 'mode', values: ['voice_clone'] },
      },
      {
        name: 'ref_text',
        label: 'Reference Text',
        type: 'textarea',
        required: false,
        placeholder: 'Transcript of reference audio...',
        description: 'Transcript of ref audio for improved cloning accuracy',
        visibleWhen: { field: 'mode', values: ['voice_clone'] },
      },
      modelSelectParam(),
      {
        name: 'mode',
        label: 'Mode',
        type: 'select',
        required: false,
        nullable: true,
        options: [
          { value: 'custom_voice', label: 'Custom Voice' },
          { value: 'voice_clone', label: 'Voice Clone' },
          { value: 'voice_design', label: 'Voice Design' },
        ],
        description: 'TTS mode. Null = model default.',
      },
      {
        name: 'voice',
        label: 'Voice',
        type: 'select',
        required: false,
        nullable: true,
        description: 'Voice to use (custom_voice mode)',
        visibleWhen: { field: 'mode', values: ['custom_voice'], matchEmpty: true },
      },
      {
        name: 'lang',
        label: 'Language',
        type: 'select',
        required: true,
        description: 'Language for TTS',
      },
      {
        name: 'format',
        label: 'Format',
        type: 'select',
        required: false,
        nullable: true,
        options: [
          { value: 'mp3', label: 'MP3' },
          { value: 'wav', label: 'WAV' },
          { value: 'flac', label: 'FLAC' },
        ],
      },
      {
        name: 'speed',
        label: 'Speed',
        type: 'number',
        required: false,
        nullable: true,
        step: 0.1,
        description: 'Speech speed multiplier',
      },
      {
        name: 'sample_rate',
        label: 'Sample Rate',
        type: 'number',
        required: false,
        nullable: true,
        description: 'Audio sample rate in Hz',
      },
    ],
  },

  // ── Music Generation ────────────────────────────────────
  {
    id: 'txt2music',
    name: 'Text to Music',
    group: 'music-generation',
    method: 'POST',
    path: '/audio/music',
    description: 'Generate music from text description',
    contentType: 'multipart',
    isAsync: true,
    hasPriceCalc: true,
    priceCalcPath: '/audio/music/price',
    params: [
      {
        name: 'caption',
        label: 'Caption',
        type: 'textarea',
        required: true,
        placeholder: 'Describe the music (e.g. "upbeat pop song with electric guitar")',
        description: 'Music style and mood description',
      },
      {
        name: 'lyrics',
        label: 'Lyrics',
        type: 'textarea',
        required: false,
        nullable: true,
        default: '[Instrumental]',
        placeholder: '[verse]\nLyrics here...\n[chorus]\nChorus here...',
        description: 'Song lyrics or [Instrumental] for instrumental-only',
      },
      modelSelectParam(),
      {
        name: 'duration',
        label: 'Duration (s)',
        type: 'number',
        required: true,
        min: 10,
        max: 600,
        default: 30,
        description: 'Duration in seconds (10-600)',
      },
      {
        name: 'bpm',
        label: 'BPM',
        type: 'number',
        required: false,
        nullable: true,
        min: 30,
        max: 300,
        description: 'Beats per minute (empty for auto)',
      },
      {
        name: 'keyscale',
        label: 'Key / Scale',
        type: 'text',
        required: false,
        nullable: true,
        placeholder: 'C major',
        description: 'Musical key (e.g. "C major", "F# minor")',
      },
      {
        name: 'timesignature',
        label: 'Time Signature',
        type: 'select',
        required: false,
        nullable: true,
        valueType: 'number',
        options: [
          { value: '2', label: '2/4' },
          { value: '3', label: '3/4' },
          { value: '4', label: '4/4' },
          { value: '6', label: '6/8' },
        ],
        description: 'Time signature (null for auto)',
      },
      {
        name: 'vocal_language',
        label: 'Vocal Language',
        type: 'text',
        required: false,
        nullable: true,
        default: 'en',
        placeholder: 'en',
        description: 'Language code for vocals',
      },
      {
        name: 'inference_steps',
        label: 'Steps',
        type: 'number',
        required: false,
        nullable: true,
        default: 8,
        min: 1,
        max: 100,
        description: '8 = turbo (fast), 32-100 = base (higher quality)',
      },
      {
        name: 'guidance_scale',
        label: 'Guidance Scale',
        type: 'number',
        required: false,
        nullable: true,
        default: 7.0,
        step: 0.5,
        min: 0,
        max: 20,
        description: 'How closely to follow the caption',
      },
      seedParam(),
      {
        name: 'format',
        label: 'Format',
        type: 'select',
        required: false,
        nullable: true,
        default: 'flac',
        options: [
          { value: 'wav', label: 'WAV' },
          { value: 'mp3', label: 'MP3' },
          { value: 'flac', label: 'FLAC' },
        ],
      },
      {
        name: 'reference_audio',
        label: 'Reference Audio',
        type: 'file',
        required: false,
        accept: 'audio/*,.mp3,.wav,.flac,.ogg,.m4a',
        description: 'Optional reference audio for style transfer (mp3/wav/flac/ogg/m4a, max 10MB)',
      },
    ],
  },

  // ── Transcription ─────────────────────────────────────────
  {
    id: 'vid2txt',
    name: 'Video URL to Text',
    group: 'transcription',
    method: 'POST',
    path: '/audio/transcriptions',
    description: 'Transcribe video from YouTube/X/Twitch URL',
    contentType: 'multipart',
    isAsync: true,
    hasPriceCalc: true,
    priceCalcPath: '/audio/transcriptions/price',
    inferenceType: 'video2text',
    params: [
      {
        name: 'source_url',
        label: 'Video URL',
        type: 'text',
        required: true,
        placeholder: 'https://youtube.com/watch?v=...',
        description: 'YouTube, X, or Twitch video URL',
      },
      modelSelectParam(),
      ...transcriptionParams({ urlSource: true }),
    ],
  },

  {
    id: 'videofile2txt',
    name: 'Video File to Text',
    group: 'transcription',
    method: 'POST',
    path: '/audio/transcriptions',
    description: 'Transcribe uploaded video file',
    contentType: 'multipart',
    isAsync: true,
    hasPriceCalc: true,
    priceCalcPath: '/audio/transcriptions/price',
    inferenceType: 'video_file2text',
    params: [
      {
        name: 'source_file',
        label: 'Video File',
        type: 'file',
        required: true,
        accept: 'video/*',
      },
      modelSelectParam(),
      ...transcriptionParams(),
    ],
  },

  {
    id: 'aud2txt',
    name: 'Audio URL to Text',
    group: 'transcription',
    method: 'POST',
    path: '/audio/transcriptions',
    description: 'Transcribe audio from X/Twitter Spaces URL',
    contentType: 'multipart',
    isAsync: true,
    hasPriceCalc: true,
    priceCalcPath: '/audio/transcriptions/price',
    inferenceType: 'audio2text',
    params: [
      {
        name: 'source_url',
        label: 'Audio URL',
        type: 'text',
        required: true,
        placeholder: 'https://x.com/i/spaces/...',
        description: 'X/Twitter Spaces URL',
      },
      modelSelectParam(),
      ...transcriptionParams({ urlSource: true }),
    ],
  },

  {
    id: 'audiofile2txt',
    name: 'Audio File to Text',
    group: 'transcription',
    method: 'POST',
    path: '/audio/transcriptions',
    description: 'Transcribe uploaded audio file',
    contentType: 'multipart',
    isAsync: true,
    hasPriceCalc: true,
    priceCalcPath: '/audio/transcriptions/price',
    inferenceType: 'audio_file2text',
    params: [
      {
        name: 'source_file',
        label: 'Audio File',
        type: 'file',
        required: true,
        accept: 'audio/*',
      },
      modelSelectParam(),
      ...transcriptionParams(),
    ],
  },

  // Synchronous transcription: fast transcription for short audio clips. The
  // transcript (and the charged `price`) come back in the response itself, so
  // there is no job to track. The length / size limits are the API's and may
  // change: a clip over them gets a 422 on `source_file` that states the
  // current limit — longer audio goes to Audio File to Text. A 404, or a 422 on
  // `model`, means fast transcription is not available for the request (the
  // proxy adds that to the API's message).
  //
  // The model is typed, not picked: GET /models leaves sync transcription
  // models out on purpose (they are served by this endpoint only), even for
  // accounts with access, so a model dropdown would always be empty.
  {
    id: 'audiofile2txt-sync',
    name: 'Audio File to Text (sync)',
    group: 'transcription',
    method: 'POST',
    path: '/audio/transcriptions/sync',
    description:
      'Fast transcription for short audio clips: the transcript is in the response (no job, no polling). Longer audio gets a 422 stating the limit — use Audio File to Text.',
    contentType: 'multipart',
    isAsync: false,
    hasPriceCalc: true,
    priceCalcPath: '/audio/transcriptions/sync/price',
    inferenceType: 'audio_sync2text',
    params: [
      {
        name: 'source_file',
        label: 'Audio File',
        type: 'file',
        required: true,
        // Browser voice notes are WebM / MP4 containers.
        accept: 'audio/*,video/webm,video/mp4',
        description: 'A short clip. Over the API limit: 422 on source_file (the message states the limit).',
      },
      syncModelParam(),
      {
        name: 'include_ts',
        label: 'Include Timestamps',
        type: 'boolean',
        required: false,
        default: false,
        description: 'Return segments with times.',
      },
      {
        name: 'ts_level',
        label: 'Timestamp Level',
        type: 'select',
        required: false,
        default: 'segment',
        options: [
          { value: 'segment', label: 'Segment' },
          { value: 'word', label: 'Word' },
        ],
        optionsFromModel: 'timestamp_levels',
        visibleWhen: [{ field: 'include_ts', values: ['true'] }],
        description: 'Word = one segment for the clip with per-word times. Sent only with timestamps (a level always means include_ts: true).',
      },
    ],
  },

  {
    id: 'audiosync2txt-price',
    name: 'Sync Transcription Price by Duration',
    group: 'transcription',
    method: 'POST',
    path: '/audio/transcriptions/sync/price',
    description:
      'Quote a synchronous transcription by length alone (billed per second). Nothing is uploaded or charged.',
    contentType: 'multipart',
    isAsync: false,
    hasPriceCalc: false,
    priceOnly: true,
    inferenceType: 'audio_sync2text',
    params: [
      {
        name: 'duration_seconds',
        label: 'Duration (seconds)',
        type: 'number',
        required: true,
        min: 0.1,
        step: 1,
        placeholder: '10',
        description: 'Audio length in seconds.',
      },
      syncModelParam(),
    ],
  },

  // ── Video Description ─────────────────────────────────────
  // One API path for both sources, like transcription: deAPI resolves
  // video2desc vs video_file2desc from whether video_url or video_file is sent,
  // and a model lists each type separately in `inference_types`.
  {
    id: 'vid2desc',
    name: 'Video URL to Description',
    group: 'video-description',
    method: 'POST',
    path: '/videos/descriptions',
    description:
      'Timestamped events + scenes from YouTube/X/Twitch/Kick/TikTok URL. Reads the picture, not the audio.',
    contentType: 'multipart',
    isAsync: true,
    hasPriceCalc: true,
    priceCalcPath: '/videos/descriptions/price',
    inferenceType: 'video2desc',
    params: [
      {
        name: 'video_url',
        label: 'Video URL',
        type: 'text',
        required: true,
        placeholder: 'https://youtube.com/watch?v=...',
        description:
          'YouTube, X, Twitch, Kick or TikTok. Live streams and audio-only sources (X Spaces) are rejected. A price check from a TikTok URL is refused (the lookup costs money) — use Description Price by Duration.',
      },
      modelSelectParam(),
      ...videoDescriptionParams({ urlSource: true, withResult: true }),
    ],
  },

  {
    id: 'videofile2desc',
    name: 'Video File to Description',
    group: 'video-description',
    method: 'POST',
    path: '/videos/descriptions',
    description: 'Timestamped events + scenes from an uploaded video file',
    contentType: 'multipart',
    isAsync: true,
    hasPriceCalc: true,
    priceCalcPath: '/videos/descriptions/price',
    inferenceType: 'video_file2desc',
    params: [
      {
        name: 'video_file',
        label: 'Video File',
        type: 'file',
        required: true,
        accept: 'video/*,.mp4,.mpeg,.mov,.avi,.wmv,.ogg,.webm,.mkv',
        description:
          'MP4, MPEG, QuickTime, AVI, WMV, OGG, WebM, MKV. Must have a video stream. Upload cap is per environment (50 MB default).',
      },
      modelSelectParam(),
      ...videoDescriptionParams({ withResult: true }),
    ],
  },

  {
    id: 'vid2desc-price',
    name: 'Description Price by Duration',
    group: 'video-description',
    method: 'POST',
    path: '/videos/descriptions/price',
    description:
      'Quote by length alone — the only way to quote TikTok (fixed card by length, max 10 min). Nothing is fetched or charged.',
    contentType: 'multipart',
    isAsync: false,
    hasPriceCalc: false,
    priceOnly: true,
    inferenceType: 'video2desc',
    params: [
      {
        name: 'duration_seconds',
        label: 'Duration (seconds)',
        type: 'number',
        required: true,
        min: 0.1,
        step: 1,
        placeholder: '600',
        description: 'Source length in seconds. Checked against the model max duration.',
      },
      {
        name: 'platform',
        label: 'Platform',
        type: 'select',
        required: false,
        options: [
          { value: 'youtube', label: 'YouTube' },
          { value: 'twitter', label: 'Twitter / X' },
          { value: 'twitch', label: 'Twitch' },
          { value: 'kick', label: 'Kick' },
          { value: 'tiktok', label: 'TikTok' },
        ],
        description:
          'Where the source comes from. tiktok = fixed card; the rest = machine time. None = priced as an upload, and Include Metadata is then free.',
      },
      modelSelectParam(),
      ...videoDescriptionParams({ urlSource: true }),
    ],
  },

  // ── OCR ───────────────────────────────────────────────────
  {
    id: 'img2txt',
    name: 'Image to Text (OCR)',
    group: 'ocr',
    method: 'POST',
    path: '/images/ocr',
    description: 'Extract text from images',
    contentType: 'multipart',
    isAsync: true,
    hasPriceCalc: true,
    priceCalcPath: '/images/ocr/price',
    params: [
      {
        name: 'image',
        label: 'Image',
        type: 'file',
        required: true,
        accept: 'image/*',
      },
      modelSelectParam(),
      {
        name: 'language',
        label: 'Language',
        type: 'text',
        required: false,
        placeholder: 'auto',
        description: 'OCR language hint',
      },
    ],
  },

  // ── Image Utils ───────────────────────────────────────────
  {
    id: 'img-rmbg',
    name: 'Remove Background',
    group: 'image-utils',
    method: 'POST',
    path: '/images/background-removals',
    description: 'Remove image background',
    contentType: 'multipart',
    isAsync: true,
    hasPriceCalc: true,
    priceCalcPath: '/images/background-removals/price',
    params: [
      {
        name: 'image',
        label: 'Image',
        type: 'file',
        required: true,
        accept: 'image/*',
      },
      modelSelectParam(),
    ],
  },

  {
    id: 'img-upscale',
    name: 'Upscale Image',
    group: 'image-utils',
    method: 'POST',
    path: '/images/upscales',
    description: 'Upscale image resolution',
    contentType: 'multipart',
    isAsync: true,
    hasPriceCalc: true,
    priceCalcPath: '/images/upscales/price',
    params: [
      {
        name: 'image',
        label: 'Image',
        type: 'file',
        required: true,
        accept: 'image/*',
      },
      modelSelectParam(),
    ],
  },

  // ── Embeddings ────────────────────────────────────────────
  {
    id: 'txt2embedding',
    name: 'Text to Embedding',
    group: 'embeddings',
    method: 'POST',
    path: '/embeddings',
    description: 'Generate vector embeddings for RAG',
    contentType: 'json',
    isAsync: true,
    hasPriceCalc: true,
    priceCalcPath: '/embeddings/price',
    params: [
      {
        name: 'input',
        label: 'Input Text',
        type: 'textarea',
        required: true,
        placeholder: 'Text to embed...',
        supportsArray: true,
      },
      modelSelectParam(),
    ],
  },

  // ── Prompt Enhancement ────────────────────────────────────
  {
    id: 'prompt-enhancement',
    name: 'Prompt Enhancement',
    group: 'prompt-enhancement',
    method: 'POST',
    path: '/prompts/enhancements',
    description: 'Enhance/boost a prompt for a target model (model selects the guide)',
    contentType: 'multipart',
    isAsync: false,
    hasPriceCalc: true,
    priceCalcPath: '/prompts/enhancements/price',
    params: [
      {
        name: 'prompt',
        label: 'Prompt',
        type: 'textarea',
        required: true,
        placeholder: 'Prompt to enhance (min 3 chars)...',
        description: 'Raw prompt to rewrite/enhance',
      },
      {
        name: 'type',
        label: 'Inference Type',
        type: 'select',
        required: true,
        default: 'images.generations',
        options: ENHANCEMENT_TYPE_OPTIONS,
        description: 'Target inference type (v2 dot notation)',
      },
      {
        name: 'model_slug',
        label: 'Model',
        type: 'select',
        required: true,
        description: 'Target model — selects the enhancement guide',
      },
      {
        name: 'negative_prompt',
        label: 'Negative Prompt',
        type: 'textarea',
        required: false,
        placeholder: 'Optional (min 3 chars)...',
        description: 'Optional negative prompt to enhance',
      },
      {
        name: 'image',
        label: 'Reference Image',
        type: 'file',
        required: false,
        accept: 'image/*',
        description: 'Required for images.edits and videos.animations',
      },
    ],
  },

  // ── Utility ───────────────────────────────────────────────
  {
    id: 'models',
    name: 'List Models',
    group: 'utility',
    method: 'GET',
    path: '/models',
    description: 'Get all available models with specifications',
    contentType: 'json',
    isAsync: false,
    hasPriceCalc: false,
    // deAPI paginates this endpoint (Laravel-style `meta.current_page` /
    // `meta.last_page`). Defaults are page 1 / 25 per page, so without these
    // controls the tester could only ever see the first 25 models. Note the
    // param is `limit` — `per_page` is accepted but silently ignored — and the
    // server caps it at 50 (limit=100 still returns per_page=50), so more than
    // 50 models always requires walking pages.
    params: [
      {
        name: '_fetchAll',
        label: 'Fetch All Pages',
        type: 'boolean',
        required: false,
        default: false,
        description:
          'Tester-side: walk every page and merge into one response. Not sent to deAPI — the response is marked with _tester.merged_pages.',
      },
      {
        name: 'page',
        label: 'Page',
        type: 'number',
        required: false,
        min: 1,
        step: 1,
        placeholder: '1',
        description: 'Page number. Check meta.last_page in the response for the page count.',
        visibleWhen: { field: '_fetchAll', values: ['false'], matchEmpty: true },
      },
      {
        name: 'limit',
        label: 'Limit',
        type: 'number',
        required: false,
        default: 50,
        min: 1,
        max: 50,
        step: 1,
        placeholder: '25',
        description: 'Models per page. Server caps this at 50 (deAPI default is 25).',
        visibleWhen: { field: '_fetchAll', values: ['false'], matchEmpty: true },
      },
    ],
  },

  {
    id: 'balance',
    name: 'Check Balance',
    group: 'utility',
    method: 'GET',
    path: '/account/balance',
    description: 'Check account credit balance',
    contentType: 'json',
    isAsync: false,
    hasPriceCalc: false,
    params: [],
  },

  {
    id: 'websocket-config',
    name: 'WebSocket Config',
    group: 'utility',
    method: 'GET',
    path: '/websocket',
    description: 'Realtime connection settings of this key (client id, channel, WebSocket server, auth endpoint)',
    contentType: 'json',
    isAsync: false,
    hasPriceCalc: false,
    params: [],
  },

  {
    id: 'request-status',
    name: 'Get Job Result',
    group: 'utility',
    method: 'GET',
    path: '/jobs/{request_id}',
    description: 'Retrieve job status and results by request_id',
    contentType: 'json',
    isAsync: false,
    hasPriceCalc: false,
    params: [
      {
        name: 'request_id',
        label: 'Request ID',
        type: 'text',
        required: true,
        isPathParam: true,
        placeholder: 'c08a339c-73e5-4d67-a4d5-231302fbff9a',
        description: 'The request_id returned when job was submitted',
      },
    ],
  },

  // ── Web Search ────────────────────────────────────────────
  // Synchronous: results and the charged `cost` are in the response, so the
  // row completes at once and its panel lists each page with its status
  // (lib/web.ts builds the body from these flat fields). Both have a free
  // quote (Check Price) that takes the same body. Beta: accounts without web
  // search get a 404.
  {
    id: 'web-search',
    name: 'Web Search',
    group: 'web',
    method: 'POST',
    path: '/web/search',
    description:
      'Beta. Ranked web results in the response, optionally with each page\'s text, excerpts and summary. Charged only for a completed call; accounts without web search get 404.',
    contentType: 'json',
    isAsync: false,
    hasPriceCalc: true,
    priceCalcPath: '/web/search/price',
    params: [
      {
        name: 'query',
        label: 'Query',
        type: 'textarea',
        required: true,
        placeholder: 'What to search for, in natural language',
      },
      {
        name: 'goal',
        label: 'Goal',
        type: 'textarea',
        required: false,
        placeholder: 'What the results are for (helps ranking; not searched for)',
      },
      {
        name: 'mode',
        label: 'Mode',
        type: 'select',
        required: false,
        default: 'balanced',
        options: [
          { value: 'balanced', label: 'balanced' },
          { value: 'quick', label: 'quick' },
        ],
        description: 'quick = faster and cheaper; no summary, no freshness.',
      },
      {
        name: 'limit',
        label: 'Limit',
        type: 'number',
        required: false,
        default: 5,
        min: 1,
        step: 1,
        description: 'Maximum number of results. Above 10 costs more per result.',
      },
      {
        name: 'text',
        label: 'Text',
        type: 'boolean',
        required: false,
        default: false,
        description: 'The page as clean text.',
      },
      {
        name: 'text_max_length',
        label: 'Text Max Length',
        type: 'number',
        required: false,
        min: 1,
        step: 1000,
        placeholder: 'API default',
        visibleWhen: [{ field: 'text', values: ['true'] }],
        description: 'Cap on the text length, in characters. Empty = the API default.',
      },
      {
        name: 'excerpts',
        label: 'Excerpts',
        type: 'boolean',
        required: false,
        default: false,
        description: 'The most relevant passages.',
      },
      {
        name: 'excerpts_query',
        label: 'Excerpts Query',
        type: 'text',
        required: false,
        visibleWhen: [{ field: 'excerpts', values: ['true'] }],
        description: 'What the passages should be about. Default: the search query.',
      },
      {
        name: 'summary',
        label: 'Summary',
        type: 'boolean',
        required: false,
        default: false,
        description: 'An AI-written summary of each page. Not in quick mode (422). Billed per result.',
      },
      {
        name: 'summary_query',
        label: 'Summary Query',
        type: 'text',
        required: false,
        visibleWhen: [{ field: 'summary', values: ['true'] }],
        description: 'A question to focus the summary on.',
      },
      {
        name: 'freshness_hours',
        label: 'Freshness (hours)',
        type: 'number',
        required: false,
        min: 0,
        step: 1,
        placeholder: 'stored copy OK',
        description: 'Fetch a page again when its stored copy is older than this; 0 = always live. Not in quick mode (422).',
      },
      {
        name: 'only_domains',
        label: 'Only Domains',
        type: 'text',
        required: false,
        placeholder: 'arxiv.org, docs.deapi.ai',
        description: 'Bare hostnames, comma-separated (no scheme, path or wildcard).',
      },
      {
        name: 'skip_domains',
        label: 'Skip Domains',
        type: 'text',
        required: false,
        placeholder: 'example.com',
        description: 'Bare hostnames, comma-separated.',
      },
      {
        name: 'published_after',
        label: 'Published After',
        type: 'text',
        required: false,
        placeholder: 'YYYY-MM-DD',
      },
      {
        name: 'published_before',
        label: 'Published Before',
        type: 'text',
        required: false,
        placeholder: 'YYYY-MM-DD',
      },
      {
        name: 'country',
        label: 'Country',
        type: 'text',
        required: false,
        placeholder: 'US',
        description: 'ISO 3166-1 alpha-2. A ranking preference, not a filter.',
      },
    ],
  },

  {
    id: 'web-contents',
    name: 'Web Contents',
    group: 'web',
    method: 'POST',
    path: '/web/contents',
    description:
      'Beta. Read known pages: text, excerpts and/or summary per URL, in order. Each page has a status; pages that are not ok are not charged. Accounts without web search get 404.',
    contentType: 'json',
    isAsync: false,
    hasPriceCalc: true,
    priceCalcPath: '/web/contents/price',
    params: [
      {
        name: 'urls',
        label: 'URLs',
        type: 'textarea',
        required: true,
        placeholder: 'https://deapi.ai\nhttps://deapi.ai/nonexistent-page',
        description: 'One http(s) URL per line, no duplicates.',
      },
      {
        name: 'text',
        label: 'Text',
        type: 'boolean',
        required: false,
        default: true,
        description: 'The page as clean text.',
      },
      {
        name: 'text_max_length',
        label: 'Text Max Length',
        type: 'number',
        required: false,
        min: 1,
        step: 1000,
        placeholder: 'API default',
        visibleWhen: [{ field: 'text', values: ['true'] }],
        description: 'Cap on the text length, in characters. Empty = the API default.',
      },
      {
        name: 'excerpts',
        label: 'Excerpts',
        type: 'boolean',
        required: false,
        default: false,
        description: 'The most relevant passages.',
      },
      {
        name: 'excerpts_query',
        label: 'Excerpts Query',
        type: 'text',
        required: false,
        visibleWhen: [{ field: 'excerpts', values: ['true'] }],
        description: 'What the passages should be about.',
      },
      {
        name: 'summary',
        label: 'Summary',
        type: 'boolean',
        required: false,
        default: false,
        description: 'An AI-written summary of each page.',
      },
      {
        name: 'summary_query',
        label: 'Summary Query',
        type: 'text',
        required: false,
        visibleWhen: [{ field: 'summary', values: ['true'] }],
        description: 'A question to focus the summary on.',
      },
      {
        name: 'freshness_hours',
        label: 'Freshness (hours)',
        type: 'number',
        required: false,
        min: 0,
        step: 1,
        placeholder: 'stored copy OK',
        description: 'Fetch a page again when its stored copy is older than this; 0 = always live.',
      },
    ],
  },

  // ── OpenAI-compatible API ─────────────────────────────────
  // Sent to the profile's `oaiUrl` with the same token (lib/oai.ts). Model ids
  // here are typed, not picked: the OAI catalogue (chat models included) is
  // its own GET /models, not the native model list.
  {
    id: 'oai-models',
    name: 'Models (OpenAI-compatible)',
    group: 'oai',
    method: 'GET',
    path: '/models',
    description: 'The OpenAI-compatible model list for this key: chat models with pricing, plus media models.',
    contentType: 'json',
    isAsync: false,
    hasPriceCalc: false,
    api: 'oai',
    params: [],
  },

  {
    id: 'oai-chat',
    name: 'Chat Completion',
    group: 'oai',
    method: 'POST',
    path: '/chat/completions',
    description:
      'One chat turn. The inspector checks the cost: without streaming usage.cost must equal the X-DeAPI-Cost header; with streaming usage.cost comes in the final usage chunk (no header).',
    contentType: 'json',
    isAsync: false,
    hasPriceCalc: false,
    api: 'oai',
    params: [
      {
        name: 'model',
        label: 'Model',
        type: 'text',
        required: true,
        placeholder: 'seed-2.0-mini',
        description: 'A chat model id from Models (OpenAI-compatible). Pick a cheap one for tests.',
      },
      {
        name: 'message',
        label: 'Message',
        type: 'textarea',
        required: true,
        default: 'Say hello in three words.',
        description: 'Sent as the user message.',
      },
      {
        name: 'system',
        label: 'System',
        type: 'textarea',
        required: false,
        description: 'Optional system message.',
      },
      {
        name: 'max_tokens',
        label: 'Max Tokens',
        type: 'number',
        required: false,
        default: 32,
        min: 1,
        step: 1,
        description: 'Includes reasoning tokens: too small a cap can leave the answer empty.',
      },
      {
        name: 'reasoning_effort',
        label: 'Reasoning Effort',
        type: 'select',
        required: false,
        // No default: left on "Select...", nothing is sent and the model uses
        // its own default. Models take different subsets (a value the model
        // does not take is a 400 `unsupported_value` that lists the ones it does).
        options: [
          { value: 'none', label: 'none' },
          { value: 'minimal', label: 'minimal' },
          { value: 'low', label: 'low' },
          { value: 'medium', label: 'medium' },
          { value: 'high', label: 'high' },
          { value: 'xhigh', label: 'xhigh' },
          { value: 'max', label: 'max' },
        ],
        description: 'Not selected = the model\'s default. none or a low value keeps a test cheap on most models; a value the model does not take gets a 400 that lists the ones it does.',
      },
      {
        name: 'stream',
        label: 'Stream',
        type: 'boolean',
        required: false,
        default: false,
        description: 'Server-sent events; the tester asks for the final usage chunk and assembles the text.',
      },
    ],
  },

  {
    id: 'oai-transcriptions',
    name: 'Transcription (OpenAI-compatible)',
    group: 'oai',
    method: 'POST',
    path: '/audio/transcriptions',
    description:
      'OpenAI-shaped transcription. Expected today: the sync model is not served on this route yet and answers 404 model_not_found; job-based transcription models work. Cost: usage.cost and the X-DeAPI-Cost header.',
    contentType: 'multipart',
    isAsync: false,
    hasPriceCalc: false,
    api: 'oai',
    params: [
      {
        name: 'file',
        label: 'Audio File',
        type: 'file',
        required: true,
        accept: 'audio/*,video/webm,video/mp4',
      },
      {
        name: 'model',
        label: 'Model',
        type: 'text',
        required: true,
        description: 'A transcription model id from Models (OpenAI-compatible).',
      },
      {
        name: 'response_format',
        label: 'Response Format',
        type: 'select',
        required: false,
        default: 'verbose_json',
        options: [
          { value: 'json', label: 'json' },
          { value: 'text', label: 'text' },
          { value: 'verbose_json', label: 'verbose_json' },
        ],
      },
      {
        name: 'timestamp_granularities[]',
        label: 'Timestamp Granularity',
        type: 'select',
        required: false,
        options: [
          { value: 'segment', label: 'segment' },
          { value: 'word', label: 'word' },
        ],
        description: 'word adds top-level words[] to verbose_json.',
      },
      {
        name: 'language',
        label: 'Language',
        type: 'text',
        required: false,
        placeholder: 'auto',
        description: 'ISO-639-1 hint. Has no effect on models that detect the language themselves.',
      },
    ],
  },

  // ── Account & keys (GET only; ADMIN keys — an API-role key gets 403) ──
  {
    id: 'account',
    name: 'Account',
    group: 'account',
    method: 'GET',
    path: '/account',
    description: 'Account details',
    contentType: 'json',
    isAsync: false,
    hasPriceCalc: false,
    params: [],
  },

  {
    id: 'account-usage',
    name: 'Account Usage',
    group: 'account',
    method: 'GET',
    path: '/account/usage',
    description: 'Usage report for the whole account',
    contentType: 'json',
    isAsync: false,
    hasPriceCalc: false,
    params: usageParams(true),
  },

  {
    id: 'account-payments',
    name: 'Payments',
    group: 'account',
    method: 'GET',
    path: '/account/payments',
    description: 'Payment history (paginated)',
    contentType: 'json',
    isAsync: false,
    hasPriceCalc: false,
    params: pageParams(),
  },

  {
    id: 'key-current',
    name: 'Current Key',
    group: 'account',
    method: 'GET',
    path: '/key',
    description: 'The API key making the request',
    contentType: 'json',
    isAsync: false,
    hasPriceCalc: false,
    params: [],
  },

  {
    id: 'key-current-usage',
    name: 'Current Key Usage',
    group: 'account',
    method: 'GET',
    path: '/key/usage',
    description: 'Usage report for the API key making the request',
    contentType: 'json',
    isAsync: false,
    hasPriceCalc: false,
    params: usageParams(false),
  },

  {
    id: 'keys-list',
    name: 'List Keys',
    group: 'account',
    method: 'GET',
    path: '/keys',
    description: 'All API keys of the account (paginated)',
    contentType: 'json',
    isAsync: false,
    hasPriceCalc: false,
    params: pageParams(),
  },

  {
    id: 'key-get',
    name: 'Get Key',
    group: 'account',
    method: 'GET',
    path: '/keys/{key_id}',
    description: 'One API key by id',
    contentType: 'json',
    isAsync: false,
    hasPriceCalc: false,
    params: [keyIdParam()],
  },

  {
    id: 'key-usage',
    name: 'Key Usage',
    group: 'account',
    method: 'GET',
    path: '/keys/{key_id}/usage',
    description: 'Usage report for one API key',
    contentType: 'json',
    isAsync: false,
    hasPriceCalc: false,
    params: [keyIdParam(), ...usageParams(false)],
  },
];

// Every async job endpoint takes the optional webhook fields. Added here rather
// than per entry so a new job endpoint gets them automatically.
export const ENDPOINTS: EndpointDefinition[] = REGISTRY.map((endpoint) =>
  endpoint.isAsync && !endpoint.priceOnly
    ? { ...endpoint, params: [...endpoint.params, ...webhookParams()] }
    : endpoint
);

// Helper: get endpoints by group
export function getEndpointsByGroup(group: string): EndpointDefinition[] {
  return ENDPOINTS.filter(e => e.group === group);
}

// Helper: get endpoint by ID
export function getEndpointById(id: string): EndpointDefinition | undefined {
  return ENDPOINTS.find(e => e.id === id);
}

// Helper: get endpoint by the value stored as Job.endpointId.
// The proxy stores the API path without its leading slash (e.g. "aud2video",
// "videos/upscales"), which often differs from the registry id (e.g. "audio2video",
// "vid-upscale"). Used to map a history job back to its endpoint definition.
// The path a job row stores for an endpoint (no leading slash). OpenAI-compatible
// endpoints are prefixed with "oai/": their paths (/models, /audio/transcriptions)
// collide with the native API's.
export function jobPathOf(endpoint: Pick<EndpointDefinition, 'path' | 'api'>, path: string = endpoint.path): string {
  const bare = path.replace(/^\//, '');
  return endpoint.api === 'oai' ? `oai/${bare}` : bare;
}

export function getEndpointByApiPath(apiPath: string): EndpointDefinition | undefined {
  const normalized = apiPath.replace(/^\//, '');
  const byPath = ENDPOINTS.find(e => jobPathOf(e) === normalized);
  if (byPath) return byPath;
  // Price-check jobs store the /price path they called — map them back to the
  // endpoint they priced so the row can be duplicated into the same form. A few
  // endpoints share one price path (the transcription variants), so this resolves
  // to the first of them.
  const byPricePath = ENDPOINTS.find(
    e => e.priceCalcPath?.replace(/^\//, '') === normalized
  );
  if (byPricePath) return byPricePath;
  // Fallback: some jobs may have been stored using the registry id directly
  return ENDPOINTS.find(e => e.id === normalized);
}

// Helper: get the endpoint a history job was sent from.
// Several endpoints share one API path and differ only in their source field
// (video URL vs uploaded file on /videos/descriptions and /audio/transcriptions,
// plus the duration-only quote on /videos/descriptions/price), so the path alone
// resolves a file job to the URL form and drops its upload. Among the endpoints
// the path maps to, pick the first whose required fields the job actually sent.
export function getEndpointForJob(
  job: Pick<Job, 'endpointId' | 'params' | 'uploadedFiles'>
): EndpointDefinition | undefined {
  const normalized = job.endpointId.replace(/^\//, '');
  const candidates = ENDPOINTS.filter(
    e =>
      jobPathOf(e) === normalized ||
      e.priceCalcPath?.replace(/^\//, '') === normalized
  );
  if (candidates.length > 1) {
    const sent = new Set([
      ...Object.keys(job.params),
      ...(job.uploadedFiles ?? []).map(f => f.field),
    ]);
    const match = candidates.find(e =>
      e.params
        .filter(p => p.required && !p.isPathParam)
        .every(p => sent.has(p.name) || (!!p.multiFieldName && sent.has(p.multiFieldName)))
    );
    if (match) return match;
  }
  return getEndpointByApiPath(job.endpointId);
}
