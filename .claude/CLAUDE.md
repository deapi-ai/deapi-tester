# deAPI Tester — Local Developer Testing App

## Project Description
Local developer application for testing deAPI.ai endpoints (unified AI inference API).
Allows easy request sending, raw JSON preview, async job status tracking,
history storage and result downloading.

## Tech Stack
- **Framework:** Next.js 15 (App Router)
- **Language:** TypeScript (strict mode)
- **Styling:** Tailwind CSS
- **Storage:** Local JSON files (data/history.json, data/config.json)
- **Output:** Configurable directory for downloaded results (default ./output/)

## Project Structure
```
deapi-tester/
├── src/
│   ├── app/
│   │   ├── page.tsx                    # Main UI
│   │   ├── layout.tsx                  # Root layout (theme flash prevention)
│   │   ├── globals.css                 # Global styles, CSS variables, theme defs
│   │   ├── api/
│   │   │   ├── proxy/route.ts          # Proxy to deAPI (adds auth, logs; sdk or raw transport)
│   │   │   ├── webhooks/deapi/route.ts # Receive webhooks (SDK constructEvent signature check)
│   │   │   ├── events/route.ts         # SSE stream of realtime job status (SDK Realtime)
│   │   │   ├── websocket-config/route.ts # Discovered realtime settings (client.websocketConfig), Client ID masked
│   │   │   ├── result/parsed/route.ts  # Transcripts / video descriptions parsed by the SDK
│   │   │   ├── poll/[id]/route.ts      # SSE stream for job status
│   │   │   ├── endpoints/route.ts      # GET endpoint registry
│   │   │   ├── history/route.ts        # CRUD job history (PUT/PATCH: jobs written by the page in browser mode)
│   │   │   ├── browser-credentials/route.ts # Token for the in-page SDK: browser mode + local same-origin only
│   │   │   ├── uploads/route.ts        # Persist a browser-mode request's files (uploads/[name] serves them)
│   │   │   ├── config/route.ts         # GET/PUT configuration
│   │   │   ├── models/route.ts         # Proxy to deAPI /models
│   │   │   ├── balance/route.ts        # Proxy to deAPI /balance
│   │   │   └── download/route.ts       # Download results to output_dir
│   ├── lib/
│   │   ├── endpoint-registry.ts        # All deAPI endpoint definitions
│   │   ├── storage.ts                  # JSON file operations
│   │   ├── deapi-sdk.ts                # Server-only SDK bridge: shared clients, AsyncLocalStorage recorder routing
│   │   ├── sdk-traffic.ts              # Isomorphic: recording fetch, masking, SDK error helpers, profile -> base URL
│   │   ├── request-engine.ts           # Isomorphic /api/proxy flow (server route AND the page in browser mode)
│   │   ├── results-core.ts             # Isomorphic models / parsed-result cores
│   │   ├── browser-sdk.ts              # "SDK runs on: browser": in-page SDK runtime, apiFetch() drop-in
│   │   ├── local-request.ts            # Is a request local? (middleware, browser-credentials)
│   │   ├── request-gate.ts             # What the middleware serves: local only, no cross-site writes (CSRF)
│   │   ├── credentials-policy.ts       # Who gets the token for browser mode (self-checked)
│   │   ├── sdk-dispatch.ts             # Registry endpoint -> typed SDK method (sdk transport)
│   │   ├── oai.ts                      # OpenAI-compatible endpoints (`api: 'oai'`): chat body, SSE, cost check
│   │   ├── web.ts                      # Web search / contents: form -> body, per-page results (JobWebResults)
│   │   ├── proxy-sdk.ts                # Run a typed SDK call, report request/response/SDK error
│   │   ├── webhook-storage.ts          # Received webhook deliveries (data/webhooks.json)
│   │   ├── realtime-hub.ts             # Server-side SDK Realtime session for the active profile
│   │   ├── realtime-config.ts          # Profile -> realtime overrides (the SDK discovers the rest)
│   │   ├── websocket-discovery.ts      # Isomorphic client.websocketConfig() core for Settings
│   │   ├── route-core.ts               # SDK-first balance / job-status logic (self-checked)
│   │   ├── result-url.ts               # resultMediaUrl(): results go through /api/result, never direct
│   │   ├── config.ts                   # Configuration management
│   │   ├── types.ts                    # Shared types
│   │   ├── constants.ts                # Shared constants (status colors, icons)
│   │   ├── format-utils.ts             # Formatting utilities (time, cost, file size, duration)
│   │   ├── form-utils.ts               # Form field utilities, categorization, file previews
│   │   ├── model-params.ts             # Model-derived form data: limits, defaults, options, visibility
│   │   ├── form-payload.ts             # Form state -> proxy request (Execute + Check Price)
│   │   └── media-types.ts              # Media kinds (image/video/audio): accept, extensions, MIME
│   ├── components/
│   │   ├── Providers.tsx               # Root providers wrapper (Contexts + Toast)
│   │   ├── BalanceContext.tsx          # Global balance state (useBalance hook)
│   │   ├── ModelsContext.tsx           # Global models cache (useModelsContext hook)
│   │   ├── ThemeContext.tsx             # Theme state (useTheme hook)
│   │   ├── Toast.tsx                   # Toast notifications (useToast hook)
│   │   ├── ConfigPanel.tsx             # Quick profile switcher (header)
│   │   ├── ConfigDrawer.tsx            # Full settings drawer (profiles CRUD)
│   │   ├── EndpointSelector.tsx        # Endpoint selection from groups
│   │   ├── EndpointForm.tsx            # Dynamic form from registry (orchestrator, layout only)
│   │   ├── RequestInspector.tsx        # Raw JSON request/response
│   │   ├── JobTracker.tsx              # Polling status, progress bar
│   │   ├── JobsPanel.tsx               # Main jobs panel (list/logs views)
│   │   ├── ResultViewer.tsx            # Preview img/video/audio/text
│   │   ├── HistoryPanel.tsx            # Previous jobs list
│   │   ├── ModelInfo.tsx               # Model metadata display
│   │   ├── ModelSpec.tsx               # Model `spec` note (safe Markdown subset: paragraphs, lists, bold, code)
│   │   ├── PriceCalculator.tsx         # Pre-calc costs
│   │   ├── form/                       # Form field components
│   │   │   ├── FormField.tsx           # Generic form field renderer
│   │   │   ├── FormHeader.tsx          # Endpoint title, price quote, Check Price / Execute
│   │   │   ├── PromptField.tsx         # Prompt with toolbar (random, boost, array mode)
│   │   │   ├── FileSections.tsx        # File fields grouped into registry sections
│   │   │   ├── CompactParamsColumn.tsx # Center column: numeric params + toggles
│   │   │   ├── SettingsColumn.tsx      # Right column: model, selects, more options
│   │   │   ├── PromptTextarea.tsx      # Resizable prompt field (height remembered)
│   │   │   ├── FileUploadField.tsx     # File upload: add/replace, model file cap
│   │   │   ├── FilePickList.tsx        # Chosen files as ordered tiles (drag to reorder)
│   │   │   └── AssetPicker.tsx         # Library of saved results (image/video/audio)
│   │   └── jobs/                       # Job-related components
│   │       ├── JobRow.tsx              # Single job row component
│   │       └── JobLogsView.tsx         # Logs view for jobs
│   └── hooks/
│       ├── useDeApi.ts                 # Main API hook
│       ├── useEndpointFormState.ts     # EndpointForm state: init, model defaults, prefill
│       ├── useFormFiles.ts             # Chosen files + previews (index-aligned)
│       ├── useModelDefaults.ts         # Auto-select model, apply its defaults
│       ├── useModelParams.ts           # Per-field lookups against the selected model
│       ├── useInlineBoost.ts           # "Boost in request" toggle (enhance_prompt)
│       ├── usePromptBoost.ts           # Boost button (rewrite prompt in place)
│       ├── usePriceCheck.ts            # Check Price
│       ├── usePolling.ts               # SSE/polling hook
│       └── useConfig.ts                # Configuration hook
├── data/                               # Local "database"
│   ├── history.json                    # Job history
│   └── config.json                     # Persisted configuration
├── output/                             # Downloaded results (configurable)
├── public/
├── .claude/                            # Claude Code config
├── next.config.mjs
├── tailwind.config.ts
├── tsconfig.json
└── package.json
```

## Code Conventions
- Components: functional components with hooks, one component per file
- Naming: PascalCase for components, camelCase for functions and variables
- Types: always explicit types, never `any`
- Imports: absolute paths via `@/` alias
- Error handling: try/catch with user-friendly messages
- API routes: always validate input, always proper HTTP status codes

## Component Organization
- Large components are split into smaller, focused sub-components
- Related components are grouped in subdirectories (e.g., `form/`, `jobs/`)
- Shared constants go to `lib/constants.ts` (status colors, icons)
- Shared formatting utilities go to `lib/format-utils.ts`
- Form-specific utilities go to `lib/form-utils.ts`
- Keep components under ~300 lines; split if larger

## Architecture Rules
- Nothing reaches deAPI or its storage except through the SDK: in server mode the browser only calls
  `/api/...` (results via `/api/result`), server code has no bare `fetch()` outside the SDK bridge
  (`src/lib/deapi-sdk.ts`, `src/lib/sdk-traffic.ts`; `node scripts/check-no-bypass.mjs`).
  `src/middleware.ts` (rules in `src/lib/request-gate.ts`) serves only `POST /api/webhooks/deapi` to
  non-localhost requests and refuses state-changing requests made by another site's page (CSRF:
  `Sec-Fetch-Site` cross-site / same-site, or an `Origin` host != `Host`); `node scripts/check-csrf.mjs`.
- "SDK runs on" (`sdkRuntime`): `server` (default) or `browser`. UI code calls deAPI-backed routes
  with `apiFetch()` (lib/browser-sdk), which in browser mode runs the same isomorphic cores
  (request-engine, route-core, results-core) with an in-page SDK client. Keep those cores free of
  Node-only imports; server-only code goes in deapi-sdk.ts / the route files. The in-page client
  records through sdk-traffic's TrafficRecorder (inspector, masking); components never build a
  DeapiClient; only `src/lib/browser-*.ts` may pass `dangerouslyAllowBrowser`. Media elements and
  result links always use `resultMediaUrl()` -> `/api/result` (server SDK `downloadStream`), in
  both modes; in browser mode Download uses the in-page `client.download` and the server only
  saves the bytes. The token reaches the page only via
  `/api/browser-credentials` (lib/credentials-policy.ts). All of it: `check-no-bypass.mjs`.
- In server mode (default) the frontend never talks to deAPI directly — always through the backend routes
- Proxy adds auth header, logs request/response to history
- Job status polling via Server-Sent Events (SSE) from backend to frontend
- Realtime needs only the API key: `client.realtime(clientId?, overrides)` discovers the client id,
  channel, WebSocket server, app key and auth endpoint (`GET /websocket`). Profile WebSocket fields
  are optional overrides; pass only the ones a profile sets (`realtimeArgsOf`). `wsEnabled: false`
  is the only way realtime is off. Never send the page a Client ID the profile does not set.
- Endpoint Registry defines form STRUCTURE only (field names, types, required) — NO hardcoded values
- All model data (slugs, limits, defaults, voices, languages) comes from `/api/models` → `ModelsContext`
- Adding new endpoint = adding entry in registry (one file)
- OpenAI-compatible endpoints (`api: 'oai'` in the registry) go to the profile's `oaiUrl` with the same
  token: chat and its model list through `client.chat` (the client's `oaiBaseUrl`), transcription through
  `client.http.request` (no SDK method; listed in `RAW_ENDPOINTS`). Their job
  rows are stored as `oai/<path>` (`jobPathOf`), since `/models` and `/audio/transcriptions` also
  exist on the native API
- Adding new model to deAPI = ZERO code changes (auto-discovered via /models API)

## deAPI Base URL
- Production: https://api.deapi.ai/api/v2 (API v2)
- Dev: configurable in settings (via profiles)

## Configuration (Multi-Profile)
The app supports multiple configuration profiles for different API keys/environments.

**Config structure (data/config.json):**
```json
{
  "activeProfileId": "default",
  "profiles": [
    {
      "id": "default",
      "name": "Production",
      "apiUrl": "https://api.deapi.ai/api/v2",
      "apiToken": "xxx"
    },
    {
      "id": "abc123",
      "name": "Other environment",
      "apiUrl": "https://api.example.com/api/v2",
      "apiToken": "yyy"
    }
  ],
  "outputDir": "./output",
  "pollingIntervalMs": 2000,
  "maxPollingAttempts": 120
}
```

**Profile management:**
- Profiles are stored as an array (easy to add/remove/reorder)
- Each profile has: id, name, apiUrl, apiToken
- Global settings (outputDir, polling) are shared across profiles
- UI allows: add profile, edit profile, delete profile, switch active profile
- Old config format (flat) is auto-migrated to new format on first load

## React Contexts
The app uses four React contexts, all wrapped in `Providers.tsx`:

**BalanceContext** (`useBalance` hook):
- Fetches and caches user's credit balance from `/api/balance`
- Auto-refreshes on mount if token exists
- Use `refreshBalance()` after operations that change balance

**ModelsContext** (`useModelsContext` hook):
- Fetches and caches all available models from `/api/models`
- Provides `getModelBySlug(slug)` for quick model lookup
- Used by EndpointForm for: model dropdown options, voice/language options (TTS), numeric field limits/defaults
- Model data includes: `info.limits`, `info.defaults`, `info.features`, `languages[]`, `loras[]`

**ThemeContext** (`useTheme` hook):
- Supports `'light' | 'dark' | 'system'` modes
- `toggleTheme()` switches between light and dark
- `resolvedTheme` returns the actual active theme
- Persists to `localStorage` key `deapi-theme`
- Flash prevention via inline `<script>` in `layout.tsx`

**ToastContext** (`useToast` hook):
- Global toast notifications (error, success, info, warning)
- `showError(msg)` — red toast for errors
- `showSuccess(msg)` — green toast for success
- `showToast(msg, type)` — generic toast
- Auto-dismisses after 5 seconds

## Notes
- App runs ONLY locally (no need for token security in localStorage)
- JSON storage is enough — do not add any database
- Simplicity > elegance — this is a dev tool, not a product
