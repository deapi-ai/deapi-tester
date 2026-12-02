# deAPI Tester

[![License: MIT](https://img.shields.io/badge/License-MIT-yellow.svg)](https://opensource.org/licenses/MIT)
[![Node.js 22+](https://img.shields.io/badge/Node.js-22%2B-green.svg)](https://nodejs.org/)
[![Next.js 15](https://img.shields.io/badge/Next.js-15-black.svg)](https://nextjs.org/)
[![Docker](https://img.shields.io/badge/Docker-ready-blue.svg)](https://www.docker.com/)

A local developer tool for testing [deAPI.ai](https://deapi.ai) endpoints — unified AI inference API for image generation, video creation, audio synthesis, and more.

> **What is deAPI?** A single API to access multiple AI models (Stable Diffusion, Flux, Kling, Minimax, etc.) for image generation, video creation, text-to-speech, transcription and more. Learn more at [deapi.ai](https://deapi.ai).

## Screenshot

![deAPI Tester — Dark Mode](docs/screenshot-dark.png)

## Features

- **Endpoint Browser** - Browse and select from all available deAPI endpoints organized by category
- **Dynamic Forms** - Automatically generated forms based on endpoint parameters with model-aware limits and defaults
- **Dynamic Models** - Model options, limits, defaults, voices, and languages auto-discovered from API (zero code changes to add models)
- **Real-Time Job Tracking** - Live status, progress, and previews from the SDK's realtime session (server-side, relayed to the browser over Server-Sent Events), with polling as an automatic fallback
- **Request Inspector** - View raw request/response JSON for debugging
- **Job History** - Persistent history of all requests with status, cost, and results
- **Result Preview** - Inline previews for images, videos, and audio
- **Download Manager** - Save generated results to local directory
- **Asset Library** - Reuse saved results (images, videos, audio) from the output folder as inputs (e.g. a txt2img result in img2img)
- **Ordered File Lists** - Multi-file fields show numbered tiles you can drag to reorder; for Ref2VA references the order is the `<Picture N>` / `<Video N>` binding
- **Result Panels** - Transcriptions, video descriptions and prompt boosts render as readable panels, not just raw JSON
- **Random Prompts** - Dice button fills in creative prompts for quick testing
- **Balance Display** - Track your deAPI credit balance
- **Multi-Profile Config** - Multiple API profiles for different environments (production, staging, etc.)
- **Light/Dark Theme** - Toggle between light and dark mode with system preference support
- **Price Calculator** - Pre-calculate costs before sending requests
- **SDK Transport** - Requests go through the typed deAPI SDK methods (or raw HTTP), with SDK errors and model-default filling visible in the inspector
- **Webhooks** - Optional webhook fields on every job; deliveries verified with the SDK and listed in Settings
- **Account & Keys** - Account, usage, payments and API key endpoints (admin keys)
- **Synchronous Transcription** - Fast transcription for short audio clips: the transcript comes back in the response, no job to track
- **Web Search** - Web search and page contents in the response, with each page's status and the charged cost, plus free price quotes (beta)
- **OpenAI-compatible API** - Chat completions (with and without streaming) and transcription on the OpenAI-compatible base URL, with a cost check of `usage.cost` against `X-DeAPI-Cost`

## Tech Stack

- **Framework:** Next.js 15 (App Router)
- **Language:** TypeScript (strict mode)
- **Styling:** Tailwind CSS
- **Storage:** Local JSON files (no database required)
- **deAPI access:** the official TypeScript SDK ([`@deapi/sdk`](https://www.npmjs.com/package/@deapi/sdk)), on the server by default or in the page (Settings → SDK runs on)

## Getting Started

### Prerequisites

- Node.js 22+ (the server-side realtime session needs the global `WebSocket`)
- npm
- deAPI account and API token from [deapi.ai](https://deapi.ai)

### Installation

```bash
# Clone the repository
git clone https://github.com/deapi-ai/deapi-tester.git
cd deapi-tester
```

### Docker (recommended)

```bash
docker compose up -d
```

Open [http://localhost:1337](http://localhost:1337) — enter your API token in the settings drawer that opens automatically. Inside the container the server listens on `0.0.0.0` (it has to); `docker-compose.yml` publishes the port on the host's `127.0.0.1` only, so the tester is not reachable from your network.

### Manual

```bash
npm install

# Start development server
npm run dev
```

Open [http://localhost:3000](http://localhost:3000) in your browser. `npm run dev` / `npm run start` bind to `127.0.0.1` only (`-H 127.0.0.1`).

### Configuration

A ready-to-use **Production** profile (pointing at `https://api.deapi.ai/api/v2`) is pre-defined out of the box — you only need to add your API token. `data/config.json` is **not** shipped in the repo: it is created the first time you save, so your token is never committed.

**Option 1: UI Configuration (Recommended for local use)**

1. Click the **gear icon** in the top right corner
2. Enter your deAPI token — that is all realtime needs too (see [Real-Time Updates](#real-time-updates-sdk-realtime))
3. Create additional profiles for other environments if needed
4. Click **Save** — your configuration is written to `data/config.json` (created on first save)

**Option 2: Environment Variables**

Copy `.env.local.example` to `.env.local`:

```bash
cp .env.local.example .env.local
```

Edit `.env.local`:

```env
DEAPI_API_TOKEN=your_token_here
DEAPI_API_URL=https://api.deapi.ai/api/v2
DEAPI_OUTPUT_DIR=./output
DEAPI_POLLING_INTERVAL_MS=2000
DEAPI_MAX_POLLING_ATTEMPTS=120
# Fallback poll interval (ms) used while the WebSocket is the primary source
DEAPI_FALLBACK_POLLING_INTERVAL_MS=10000
# Optional — only for OG/Twitter metadata (defaults to http://localhost:3000)
# NEXT_PUBLIC_SITE_URL=https://your-domain.com
```

`DEAPI_API_TOKEN` and `DEAPI_API_URL` override the active profile while the app runs and are never written to `data/config.json`: saving settings keeps each profile's stored token and URL.

> **Note:** WebSocket overrides (Client ID, key, host, auth URL) are optional, **per profile**, and set in the UI, not via environment variables.

**Priority:** Environment variables override `data/config.json` values when both exist.

**Git-ignored files:**
- `.env.local` - excluded from git (safe to store tokens)
- `data/config.json` - excluded from git (local configuration, created on first save)
- `data/history.json` - excluded from git (your job history)
- `output/` - excluded from git (generated files)

### Real-Time Updates (SDK Realtime)

Realtime status comes from the deAPI SDK's `Realtime` session, opened server-side (`src/lib/realtime-hub.ts`) and relayed to the browser over Server-Sent Events (`/api/events`); the token and Client ID never reach the browser (in "SDK runs on: browser" mode the session runs in the page instead). HTTP polling stays as an automatic fallback.

- **Realtime = primary.** Live `processing` → `done` status, progress, and image previews arrive through the SDK session (one WebSocket for the active profile, shared by every open tab). The connection indicator sits in the header, left of the balance: **WS live / connecting / reconnecting / down / off** — the SDK's own connection states.
- **Polling = fallback.** A slow reconciliation poll runs only when realtime is quiet (configurable via the **Fallback poll interval** setting, default 10s). It is also what surfaces **failures**, which deAPI delivers via webhooks rather than over the socket.
- **What you need to enable it:** just the profile's **API token**. The SDK discovers the rest from the API (`GET /websocket`, `client.websocketConfig()`): your Client ID and private channel, the WebSocket server (host, port, TLS), its app key and the channel auth endpoint. **Settings → edit profile → WebSocket** shows what was discovered (Client ID masked). Untick **Enabled** to run a profile on polling only.
- **Overrides (optional):** the profile's Client ID, app key, host / port / TLS and auth URL fields override the discovered value one by one; leave them empty to use discovery. Only the fields you fill are passed to `client.realtime()`. The **cluster** field has no effect.
- **WebSocket Config** (Utility group) calls `GET /websocket` through `client.websocketConfig()` like any other endpoint. The realtime Client ID is never recorded or shown in clear, in either "SDK runs on" mode: history rows, the inspector and proxy responses carry `client_id` as `***` (plus its last 4 characters only for a long id such as a UUID; a short numeric id is hidden completely) and the channel as `private-client.***` (the SDK itself still gets the real values).

> WebSocket overrides are stored per profile in `data/config.json`; switching or editing the active profile re-opens the session for the new profile. Profiles saved by older versions may hold the former production preset (app key / host) as overrides: clear those fields to use discovery.

### API transport (SDK)

All deAPI traffic goes through the official TypeScript SDK (`@deapi/sdk`). **Settings → API transport** picks how:

- **SDK methods** (default): each endpoint is sent through its typed SDK method — `client.images.generate`, `client.video.animate`, `client.transcription.createPrice`, `client.jobs.status`, `client.keys.list`, ... — so the SDK's own parameter handling, local validation and typed errors are exercised. The job's **Raw** panel shows the method that was called, the SDK error (class such as `ValidationError` or `InsufficientBalanceError`, its `code` and field errors), and when the SDK rejected a call **before sending** (e.g. a non-HTTPS `webhook_url`, or both `image` and `images`) — no HTTP request is made then.
- **Raw HTTP**: every endpoint goes through the SDK's raw `client.request()` (a multipart body through the low-level `client.http.request`) exactly as the form values are, with no SDK validation of the values. `client.request()` still checks the path, so an id such as `..` cannot reach another endpoint.
- **SDK: fill model defaults** (default on, SDK transport only): unset width / height / steps / ... are filled from the model card by the SDK. The Raw panel shows the body actually sent, which fields the SDK added, and the catalogue request it made for them.

In the SDK transport the tester is **SDK-first**: success, status codes, error messages, request IDs, prices, balances and job status fields come from the SDK's typed return values and typed errors; the recorded raw traffic only feeds the inspector.

Error messages read the same in both transports: every field error the API listed (not only the first), the wait a `429` asks for (the tester makes one attempt; the SDK throws a `RateLimitError` at once when `Retry-After` is longer than `maxRetryAfter`), and for a retired model (`410 model_retired`) the replacement model. A request or key id the SDK would not put into a URL (anything but letters, digits, `-` and `_`) is refused before sending: a `400`, with nothing sent.

`node scripts/check-sdk-dispatch.mjs` checks that every registry endpoint is mapped to an SDK method (`src/lib/sdk-dispatch.ts`); `node scripts/check-sdk-first.mjs` checks that the balance and job-status payloads come from the SDK even when nothing is recorded (and that API errors are never reported as local SDK rejections); `node scripts/check-no-bypass.mjs` checks that nothing reaches deAPI or its storage except through the SDK — the browser only talks to `/api/...` (results are streamed through `/api/result` with the SDK's `downloadStream`, Range requests included) and server code has no bare `fetch()` outside the SDK bridge (`src/lib/deapi-sdk.ts`, `src/lib/sdk-traffic.ts`). Media and result links go through `/api/result` in both modes. For browser mode it also checks that only the in-page runtime builds an SDK client (recording its traffic), that the code the page runs has no server-only imports, and runs the `/api/browser-credentials` policy against every case (server mode, non-local / tunnelled / cross-site requests). `check-sdk-first.mjs` also runs the request flow both ways (server and in-page recorder) and requires identical answers, history rows and masking. `node scripts/check-csrf.mjs` runs the request gate (`src/lib/request-gate.ts`, used by the middleware) against every case: non-local, tunnelled and cross-site requests, and the webhook receiver exemption. `node scripts/check-config.mjs` checks that `DEAPI_API_TOKEN` / `DEAPI_API_URL` never reach `data/config.json`, whatever is saved.

### Where the SDK runs: server vs browser

**Settings → SDK runs on** picks where `@deapi/sdk` itself runs:

- **Server** (default): the tester's Next.js server runs the SDK. The browser only talks to the tester's `/api/...` routes and never sees the API token; results are streamed to the page through `/api/result` (the SDK's `downloadStream`).
- **Browser**: the SDK runs **in the page** (`new DeapiClient({ apiKey, dangerouslyAllowBrowser: true })`, the SDK's bring-your-own-key mode) and calls deAPI and its realtime socket **directly** (CORS is open for them). Every endpoint goes through the same typed SDK methods (or `client.http.request` with the Raw transport), job status polling uses `client.jobs.status`, realtime runs `client.realtime()` in the page, **Download** uses `client.download` and the server only saves the bytes to `output/`. Result images / videos / audio and "open" links still go through `/api/result` (the SDK's `downloadStream` on the server, Range requests passed on), as in server mode: no request from the page bypasses the SDK, and no video is held in page memory. History rows, the inspector (token shown as `Bearer ***`, `webhook_secret` masked), prices, SDK info and error classification are the same as in server mode; such jobs carry an **SDK in browser** badge.

> **Security:** in browser mode the page fetches the active profile's API token from `/api/browser-credentials` and keeps it in memory. Anyone with DevTools on that page — or any script running in it — can read the key. That is acceptable only for a local tool with your own key: the route answers only in browser mode, only to requests from `localhost` / `127.0.0.1` / `[::1]` (the middleware blocks everything else) that are not cross-site (`Sec-Fetch-Site` / `Origin`), with `Cache-Control: no-store`, and the key is never written to browser storage. Never expose the tester publicly in browser mode.

What always stays on the server: receiving webhooks (needs a server), the profile **Test connection** in Settings, history / settings / uploads storage, streaming results to media elements (`/api/result`), and saving results to `output/`.

### Webhooks

Every job form has optional **Webhook URL** / **Webhook Secret** fields (under *More options*). The tester can receive the deliveries at `POST /api/webhooks/deapi`: the signature is verified with the SDK's `constructEvent` against the **webhook secret** set on a profile (Settings → edit profile), and received events are listed under **Settings → Webhooks**.

deAPI only delivers to a **public HTTPS URL**, so receiving webhooks on your machine needs a tunnel. Use the tunnel URL plus `/api/webhooks/deapi` as the job's Webhook URL.

> **Warning:** a tunnel to the tester exposes the **whole app** — the proxy spends your credits, and history, settings and live events are readable. Tunnel **only the webhook path**. As a second line of defence the tester answers every request that does not come from `localhost` / `127.0.0.1` / `[::1]` with **403**, except `POST /api/webhooks/deapi`.

> **Bind address:** the tester binds to `127.0.0.1`. Never run it with `-H 0.0.0.0` (or any other non-loopback address) on a shared network: anyone who can reach the port could spend your credits and, in browser mode, read your API token. Tunnels still work because they connect from loopback. Behind that, the middleware also refuses requests whose `Host` / `X-Forwarded-Host` is not a loopback name or whose peer address (`X-Forwarded-For`, which Next fills in with the real peer, `X-Real-IP`, `True-Client-IP`, `Forwarded`) is not loopback — defence in depth only, since a client on the network can forge those headers; the bind address is what keeps it out. The Docker image is the one exception (`DEAPI_TESTER_IN_DOCKER=1`: requests come from the bridge; the port is published on the host's loopback only).

> **Cross-site requests (CSRF):** any website you visit can make your browser send requests to `localhost`. The tester therefore refuses every state-changing request (anything but `GET` / `HEAD` / `OPTIONS`) that another site's page made — `Sec-Fetch-Site: cross-site` or `same-site` (another app on another localhost port), or an `Origin` whose host differs from the request's `Host` — with **403**. Only the webhook receiver `POST /api/webhooks/deapi` is exempt: deAPI calls it from outside without an `Origin`, and every delivery is verified against its signature. Requests without those headers (curl, scripts on your machine) are served. The rules live in `src/lib/request-gate.ts` and are self-checked by `node scripts/check-csrf.mjs`.

A path-restricted `cloudflared` tunnel (`~/.cloudflared/config.yml`):

```yaml
tunnel: <your-tunnel-id>
credentials-file: /path/to/<your-tunnel-id>.json
ingress:
  - hostname: webhooks.example.com
    path: ^/api/webhooks/deapi$
    service: http://localhost:3000
  - service: http_status:404
```

### Synchronous transcription

Endpoints carry a badge in the list and in the form header: yellow `async` for a job that is tracked until it finishes (`request_id`, then status updates), blue `sync` for an inference whose result is in the response (fast transcription, web search and contents, OpenAI-compatible chat and transcription, prompt enhancement). Reads (models, balance, keys) and standalone quotes have none.


**Transcription → Audio File to Text** with the blue `sync` badge sends `POST /audio/transcriptions/sync`: fast transcription for short audio clips (the API sets the length limit, see [docs.deapi.ai](https://docs.deapi.ai)). The transcript and the charged `price` are in the response, so the row completes at once. Timestamps are optional (segment or word level; a level always sends `include_ts: true`). A clip over the limit gets a `422` on `source_file` whose message states the current limit; use **Audio File to Text** for longer audio. **Check Price** quotes the clip itself (`/audio/transcriptions/sync/price` with the file), as on every other form. In the SDK transport they go through `client.transcription.transcribeSync` / `transcribeSyncPrice`. A 404, or a 422 on `model`, means fast transcription is not available for the request, and the tester says so next to the API's message. The model id is typed, not picked (prefilled with the SDK's default model): `GET /models` leaves sync transcription models out on purpose, since they are served by their own endpoint only.

### Web search

The **Web Search** group sends `POST /web/search` and `POST /web/contents`. Both are synchronous: the results and the charged `cost` come back in the response, the row completes at once and its panel lists each page with its `status` (and `reason`, when the API gives one). On **Web Contents** pages that are not `ok` are not charged, and one failed URL does not fail the call. **Check Price** quotes either call for free with the same body (`/web/search/price`, `/web/contents/price`). Web search is in beta: accounts without it get a 404. In the SDK transport both go through `client.web.search` / `client.web.contents` (quotes: `searchPrice` / `contentsPrice`) with the body the form builds.

### OpenAI-compatible API

The **OpenAI-compatible** group calls the OpenAI-compatible API with the active profile's token. Its base URL is a profile setting (**Settings → edit profile → OpenAI-compatible URL**); the Production profile uses `https://oai.deapi.ai/v1`, and a profile without one cannot use these endpoints. In the SDK transport, chat and the model list go through the SDK's `client.chat` (`completions.create`, `models()`) with the profile's OpenAI-compatible URL as the client's `oaiBaseUrl`; transcription has no SDK method and goes through the low-level `client.http.request` (in the raw transport all three do). Every call is recorded like any other.

- **Models (OpenAI-compatible)** — `GET /models`: chat models with their pricing, plus media models.
- **Chat Completion** — `POST /chat/completions` with one user message (and an optional system message). Keep tests cheap: a small model and a small `max_tokens`. **Reasoning Effort** is sent only when you pick one (otherwise the model's default applies): models take different values, and one a model does not take is a `400 unsupported_value` that lists the ones it does. API errors are shown in full (code and message). With **Stream** on, the tester asks for the final usage chunk (`stream_options.include_usage`) and shows the assembled text under `_tester`. The inspector's `_tester.cost_check` compares the cost: without streaming `usage.cost` must equal the `X-DeAPI-Cost` header (`match`); a stream has no header and reports `usage.cost` in its last usage chunk (`stream_usage_cost`).
- **Transcription (OpenAI-compatible)** — `POST /audio/transcriptions` (multipart `file`, `model`, `response_format`, `timestamp_granularities[]`, `language`). The synchronous model is not served on this route yet: expect `404 model_not_found` for it; job-based transcription models work.

Rows of these endpoints are stored under `oai/<path>`, since their paths overlap with the native API's.

## Usage

1. **Select an endpoint** from the left sidebar (grouped by category: Image, Video, Audio, etc.)
2. **Fill in the form** with required parameters (prompt, model, dimensions, etc.)
3. **Click Execute** to send the request
4. **Track progress** in the Jobs panel below:
   - View polling status for async operations
   - Click "Raw" to see the full request/response JSON
   - Preview results inline
   - Download completed results

## Project Structure

```
deapi-tester/
├── src/
│   ├── app/
│   │   ├── page.tsx              # Main UI layout
│   │   ├── layout.tsx            # Root layout (theme script)
│   │   ├── globals.css           # Global styles, CSS variables, theme definitions
│   │   ├── api/
│   │   │   ├── proxy/            # Proxy requests to deAPI
│   │   │   ├── events/           # SSE stream of realtime job status (SDK Realtime)
│   │   │   ├── websocket-config/ # Discovered realtime settings (client.websocketConfig), Client ID masked
│   │   │   ├── jobs/[id]/        # One-shot job status fetch + persist (poll fallback)
│   │   │   ├── endpoints/        # GET endpoint registry
│   │   │   ├── history/          # Job history CRUD
│   │   │   ├── browser-credentials/ # Token for the in-page SDK (browser mode, local only)
│   │   │   ├── config/           # Configuration management
│   │   │   ├── models/           # Proxy to deAPI /models
│   │   │   ├── balance/          # Proxy to deAPI /balance
│   │   │   ├── files/            # List/serve files from output dir
│   │   │   ├── uploads/          # Persist (POST) and serve ([name]) uploaded files
│   │   │   ├── result/           # Fetch text/JSON results server-side
│   │   │   │   └── parsed/       # Transcripts / video descriptions, parsed by the SDK
│   │   │   ├── webhooks/         # List received webhooks; deapi/ receives + verifies them
│   │   │   ├── test-connection/  # Check a profile's URL + token before saving
│   │   │   └── download/         # Download results
│   ├── components/
│   │   ├── Providers.tsx         # Root providers (Contexts + Toast)
│   │   ├── BalanceContext.tsx     # Balance state (useBalance hook)
│   │   ├── ModelsContext.tsx      # Models cache (useModelsContext hook)
│   │   ├── JobSocketContext.tsx   # Realtime job updates (subscribes to /api/events)
│   │   ├── ThemeContext.tsx       # Theme state (useTheme hook)
│   │   ├── SettingsContext.tsx    # Shared app settings (useSettings hook)
│   │   ├── Toast.tsx             # Toast notifications (useToast hook)
│   │   ├── WsIndicator.tsx       # Header realtime connection indicator
│   │   ├── ConfigPanel.tsx       # Quick profile switcher (header)
│   │   ├── ConfigDrawer.tsx      # Full settings drawer (profiles + WebSocket)
│   │   ├── EndpointSelector.tsx  # Endpoint browser
│   │   ├── EndpointForm.tsx      # Dynamic form generator (orchestrator, layout only)
│   │   ├── RequestInspector.tsx  # Raw JSON viewer
│   │   ├── JobsPanel.tsx         # Job tracking & history
│   │   ├── ResultViewer.tsx      # Preview img/video/audio
│   │   ├── HistoryPanel.tsx      # Previous jobs list
│   │   ├── ModelInfo.tsx         # Model metadata display
│   │   ├── PriceCalculator.tsx   # Cost pre-calculator
│   │   ├── form/                 # Form field components
│   │   │   ├── FormField.tsx     # Generic form field renderer
│   │   │   ├── FormHeader.tsx    # Endpoint title, price quote, Check Price / Execute
│   │   │   ├── PromptField.tsx   # Prompt with toolbar (random, boost, array mode)
│   │   │   ├── FileSections.tsx  # File fields grouped into registry sections
│   │   │   ├── CompactParamsColumn.tsx # Numeric params + toggles column
│   │   │   ├── SettingsColumn.tsx      # Model, selects, "More options" column
│   │   │   ├── PromptTextarea.tsx  # Resizable prompt field (height remembered)
│   │   │   ├── FileUploadField.tsx # File upload: add/replace, model file cap
│   │   │   ├── FilePickList.tsx  # Chosen files as ordered tiles (drag to reorder)
│   │   │   └── AssetPicker.tsx   # Library of saved results (image/video/audio)
│   │   └── jobs/                 # Job-related components
│   │       ├── JobRow.tsx        # Single job row
│   │       ├── JobLogsView.tsx   # Logs view
│   │       ├── JobTranscription.tsx    # Transcription result panel
│   │       ├── JobVideoDescription.tsx # Video description result panel
│   │       ├── JobPromptBoost.tsx      # Prompt boost result panel
│   │       └── KeyValueGrid.tsx  # Shared key/value layout for result panels
│   ├── hooks/
│   │   ├── useDeApi.ts           # Main API hook
│   │   ├── useConfig.ts          # Configuration hook
│   │   ├── useEndpointFormState.ts # EndpointForm state: init, model defaults, prefill
│   │   ├── useFormFiles.ts       # Chosen files + previews (index-aligned)
│   │   ├── useModelDefaults.ts   # Auto-select a model, apply its defaults
│   │   ├── useModelParams.ts     # Per-field lookups against the selected model
│   │   ├── useInlineBoost.ts     # "Boost in request" toggle (enhance_prompt)
│   │   ├── usePromptBoost.ts     # Boost button (rewrite the prompt in place)
│   │   └── usePriceCheck.ts      # Check Price
│   └── lib/
│       ├── endpoint-registry.ts  # Endpoint definitions (form structure only)
│       ├── deapi-sdk.ts          # deAPI SDK client per profile + raw traffic recorder
│       ├── realtime-hub.ts       # Server-side SDK Realtime session, fanned out to /api/events
│       ├── sdk-dispatch.ts       # Registry endpoint -> typed SDK method (sdk transport)
│       ├── oai.ts                # OpenAI-compatible endpoints: chat body, SSE reading, cost check
│       ├── web.ts                # Web search / contents: form -> body, per-page results
│       ├── proxy-sdk.ts          # Run a typed SDK call, report request/response/SDK error
│       ├── webhook-storage.ts    # Received webhook deliveries (data/webhooks.json)
│       ├── config.ts             # Configuration management
│       ├── storage.ts            # JSON file operations
│       ├── types.ts              # TypeScript types
│       ├── constants.ts          # Shared constants
│       ├── format-utils.ts       # Formatting utilities
│       ├── form-utils.ts         # Form utilities, categorization, file previews
│       ├── model-params.ts       # Model-derived form data: limits, defaults, options
│       ├── form-payload.ts       # Form state -> proxy request (Execute + Check Price)
│       ├── media-types.ts        # Media kinds (image/video/audio): accept, extensions, MIME
│       ├── price-payload.ts      # Reshape files for /price (reference lists by count)
│       ├── prompt-enhancement.ts # Prompt boost types and inline-boost endpoints
│       ├── upload-storage.ts     # Content-addressed storage for uploaded files
│       ├── pagination.ts         # Walk paginated deAPI list endpoints
│       └── sample-prompts.ts     # Random prompt data
├── data/                         # Local storage (auto-created, git-ignored)
├── output/                       # Downloaded results (git-ignored)
└── ...
```

## Adding New Endpoints

Endpoints are defined in `src/lib/endpoint-registry.ts`. To add a new endpoint:

```typescript
{
  id: 'my-new-endpoint',
  name: 'My New Endpoint',
  group: 'image-generation',
  method: 'POST',
  path: '/my-endpoint',
  description: 'Does something cool',
  contentType: 'json',
  isAsync: true,
  hasPriceCalc: true,
  priceCalcPath: '/my-endpoint/price-calculation',
  params: [
    { name: 'prompt', label: 'Prompt', type: 'textarea', required: true },
    { name: 'model', label: 'Model', type: 'select', required: true },
    // NO hardcoded options/limits — they come from /models API
  ]
}
```

The form is automatically generated. Model options, limits, and defaults are loaded dynamically from the API.

## Architecture

- All requests to deAPI go through the backend proxy (`/api/proxy`) which adds the Authorization header and logs to history
- Real-time job status comes from the SDK's `Realtime` session, opened server-side (`src/lib/realtime-hub.ts`) and relayed to the browser over Server-Sent Events (`/api/events`, consumed by `JobSocketContext`); the token and Client ID never reach the browser. A slow reconciliation poll (`/api/jobs/[id]`, every `fallbackPollIntervalMs`) is the fallback and surfaces failures (delivered by webhook, not over the socket)
- Endpoint registry defines form **structure** only (field names, types, required flags)
- All model data (slugs, limits, defaults, voices, languages) comes dynamically from `/api/models`
- Adding a new model to deAPI requires **zero code changes** — it auto-appears in the UI
- Configuration and history are stored in local JSON files

## Contributing

Contributions are welcome! Please read the [Contributing Guide](.github/CONTRIBUTING.md) before submitting a PR.

1. Fork the repository
2. Create your branch: `git checkout -b feature/my-feature`
3. Commit your changes
4. Push and open a Pull Request

## License

[MIT](LICENSE)

## deAPI Ecosystem

- [deAPI.ai](https://deapi.ai) — Unified AI inference API
- [API Documentation](https://docs.deapi.ai) — Full endpoint reference, auth, webhooks, WebSockets
- [Claude Code Skills](https://github.com/deapi-ai/claude-code-skills) — Use deAPI directly from Claude Code terminal (generate images, videos, audio, transcribe and more)
- [Report a Bug](https://github.com/deapi-ai/deapi-tester/issues)
