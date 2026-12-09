# Architecture Rules

## Proxy Pattern
Frontend NEVER connects directly to deAPI in server mode (the default).
All requests go through Next.js API routes in src/app/api/.
API route adds Authorization header and logs to history.

Exception: Settings → "SDK runs on: Browser". UI code calls the deAPI-backed routes with
`apiFetch()` (src/lib/browser-sdk.ts), which then runs the same isomorphic cores
(request-engine, route-core, results-core) with an in-page SDK client and still persists through
the tester's API (history, uploads, download). Never call deAPI from a component directly.

## Endpoint Registry & Dynamic Models
Endpoint Registry (src/lib/endpoint-registry.ts) defines form STRUCTURE only:
- Field names, types, required flags, descriptions, placeholders
- NO hardcoded model slugs, options, limits, or defaults

All model data comes dynamically from `/api/models` → `ModelsContext`:
- Model dropdown options: filtered by `inference_type` matching `endpoint.id`
- Numeric field limits (min/max/step): from `model.info.limits`
- Numeric field defaults: from `model.info.defaults`
- Voice/language options (TTS): from `model.languages[]`
- LoRA adapters: from `model.loras[]`

EndpointForm applies model data via pure functions (wrapped by hooks):
- `src/lib/model-params.ts`:
  - `getSelectOptions()` — dynamic select options for model, voice, lang
  - `getEffectiveParam()` — overlays model limits/defaults onto param definitions
  - `withModelDefaultValues()` / `withModelDefaultDisabled()` — apply a model's defaults
- `src/lib/form-payload.ts`:
  - `buildFilteredValues()` — sends model defaults for disabled nullable fields
  - `buildProxyRequest()` — one builder for Execute AND Check Price (same payload)

Per-field feature gating: `featureFlag: 'supports_x'` on a registry param (opt-in, structure only)
hides the field AND drops it from Execute / Check Price when the selected model sets that
`info.features` flag to exactly `false` (absent = shown). Applied in `isParamVisible()`; do not apply
it blanket (txt2img needs `guidance` even when `supports_guidance: false`). A model's `spec`
(Markdown note from /models) is shown by `ModelSpec` inside `ModelInfo`.

Adding new endpoint = adding entry in registry (one file).
Adding new model to deAPI = ZERO code changes (auto-discovered via /models API).

## Storage
- data/config.json — configuration (token, api_url, output_dir)
- data/history.json — job history
- output/ — downloaded results
- Never add a database. JSON files are sufficient.

## Error Handling
- API routes: always try/catch, return { error: string } with proper status code
- Frontend: display user-friendly error toasts/alerts
- Never show raw error stack traces in UI
