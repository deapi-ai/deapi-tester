// The request flow behind /api/proxy, ISOMORPHIC: the server route runs it
// ("SDK runs on: server") and so does the page ("SDK runs on: browser",
// lib/browser-sdk.ts), so both produce the same history rows, inspector data,
// prices, SDK info and errors. Only persistence differs (the JobStore: direct
// storage on the server, the history API from the page) and where the SDK
// session comes from.
import type { RequestOptions } from '@deapi/sdk';
import {
  DeapiSession,
  describeFormData,
  errorMessage as errorText,
  isLocalSdkError,
  maskSecretFields,
  RecordedCall,
  RecordedRequest,
  RecordedResponse,
  sdkErrorInfo,
} from './sdk-traffic';
import { getEndpointById, jobPathOf } from './endpoint-registry';
import { fetchAllPages, PAGE_LIMIT } from './pagination';
import { buildPriceFilePayload } from './price-payload';
import { INLINE_BOOST_FIELD, enhancementTypeForPath, supportsInlineBoost } from './prompt-enhancement';
import { MODELS_LIST_ALL, DispatchInput, sdkBinding } from './sdk-dispatch';
import { asJson, CallOutcome, outcomeFromRawBody, outcomeFromRawCall, sendViaSdk } from './proxy-sdk';
import { dropEmptyFormFields, OAI_CHAT_ENDPOINT, oaiChatBody, readOaiResponse } from './oai';
import { WEB_CONTENTS_ENDPOINT, WEB_SEARCH_ENDPOINT, webBody } from './web';
import { ApiTransport, Job, JsonValue, SdkCallInfo, SdkRuntime, UploadedFile } from './types';

export interface FileEntry {
  field: string;
  file: File;
}

// One proxied request, as the UI sends it to /api/proxy.
export interface ProxyInput {
  endpointId: string;
  // Form values incl. the tester controls (_priceCalc, _jobId, _fetchAll);
  // file fields carry "[File: name]" placeholders.
  params: Record<string, JsonValue>;
  formData: FormData | null;
  fileEntries: FileEntry[];
}

export interface ProxySettings {
  apiUrl: string;
  apiToken: string;
  // Base URL of the OpenAI-compatible API ('' = the OAI endpoints are off).
  oaiUrl?: string;
  apiTransport: ApiTransport;
  sdkFillModelDefaults: boolean;
  runtime: SdkRuntime;
}

// Where jobs and uploads are persisted.
export interface JobStore {
  generateJobId(): string;
  addJob(job: Job): Promise<void>;
  // false when no job has that id
  updateJob(id: string, update: Partial<Job>): Promise<boolean>;
  saveUploads(entries: FileEntry[]): Promise<UploadedFile[] | undefined>;
}

// `apiUrl` overrides the profile's API URL (the raw OAI endpoints use the OAI
// URL as their base); `oaiUrl` is the client's `oaiBaseUrl` (client.chat).
export type CreateSession = (options: { fillModelDefaults: boolean; apiUrl?: string; oaiUrl?: string }) => DeapiSession;

export interface ProxyResult {
  status: number;
  body: Record<string, unknown>;
}

// The proxy input of a multipart request (FormData as the UI builds it).
export function proxyInputFromFormData(formData: FormData): ProxyInput {
  const params: Record<string, JsonValue> = {};
  const fileEntries: FileEntry[] = [];
  formData.forEach((value, key) => {
    if (typeof value !== 'string') {
      params[key] = `[File: ${value.name}]`;
      fileEntries.push({ field: key, file: value });
    } else if (key !== '_endpointId') {
      params[key] = value;
    }
  });
  // String(null) = "null": the "Unknown endpoint" message the route has always given.
  return { endpointId: String(formData.get('_endpointId')), params, formData, fileEntries };
}

// The proxy input of a JSON request.
export function proxyInputFromJson(body: Record<string, JsonValue>): ProxyInput {
  const params: Record<string, JsonValue> = { ...body };
  delete params._endpointId;
  return { endpointId: String(body._endpointId), params, formData: null, fileEntries: [] };
}

// Job-only fields: a /price endpoint does not take them.
const WEBHOOK_FIELDS = ['webhook_url', 'webhook_secret'];

// Price of the inline prompt boost (`enhance_prompt`), quoted by the same
// endpoint the standalone booster uses. The generation /price endpoints do not
// accept `enhance_prompt` and the job's own `price` covers the inference only,
// so the boost fee is quoted here and reported alongside the estimate.
async function fetchInlineBoostPrice(
  session: DeapiSession,
  args: {
    type: string;
    modelSlug: string;
    prompt: string;
    negativePrompt?: string;
    image?: File;
  }
): Promise<number | undefined> {
  const { client, recorder } = session;
  try {
    const call = await recorder.run(() =>
      client.prompts.enhancePrice({
        type: args.type,
        model_slug: args.modelSlug,
        prompt: args.prompt,
        negative_prompt:
          args.negativePrompt && args.negativePrompt.length >= 3 ? args.negativePrompt : undefined,
        image: args.image,
      })
    );
    const res = call.exchange?.response;
    console.log('[deapi-tester] Boost price response:', res?.status, res?.text.slice(0, 300));
    const price = call.value?.price;
    return typeof price === 'number' ? price : undefined;
  } catch (err) {
    console.error('[deapi-tester] Boost price calculation failed:', err);
    return undefined;
  }
}

// What an error on the synchronous transcription and web endpoints means when
// the feature is not available for the request (the API answers 404, or 422 on
// `model` for fast transcription). Added to the API's message.
const SYNC_TRANSCRIPTION_ENDPOINTS = new Set(['audiofile2txt-sync', 'audiosync2txt-price']);
const WEB_ENDPOINTS = new Set([WEB_SEARCH_ENDPOINT, WEB_CONTENTS_ENDPOINT]);

function unavailableHint(endpointId: string, status: number, body: JsonValue): string | undefined {
  if (SYNC_TRANSCRIPTION_ENDPOINTS.has(endpointId)) {
    const errors = body && typeof body === 'object' && !Array.isArray(body) ? body.errors : undefined;
    const onModel = !!errors && typeof errors === 'object' && !Array.isArray(errors) && 'model' in errors;
    if (status === 404 || (status === 422 && onModel)) {
      return 'Fast transcription is not available for this request; use Audio File to Text.';
    }
  }
  if (WEB_ENDPOINTS.has(endpointId) && status === 404) {
    return 'Web search (beta) is not available for this account.';
  }
  return undefined;
}

// GET query params as the tester has always sent them: empty values dropped,
// everything stringified.
function toQuery(params: Record<string, JsonValue>, skip: string[] = []): Record<string, string> {
  const query: Record<string, string> = {};
  Object.entries(params).forEach(([key, value]) => {
    if (skip.includes(key)) return;
    if (value !== undefined && value !== null && value !== '') {
      query[key] = String(value);
    }
  });
  return query;
}


export async function runProxyRequest(
  input: ProxyInput,
  settings: ProxySettings,
  store: JobStore,
  createSession: CreateSession
): Promise<ProxyResult> {
  // Track a persisted job so the catch can mark it failed instead of leaving a
  // pre-created 'sending' stub stuck forever on an unexpected error.
  const state: { persistedJobId?: string } = {};
  try {
    const { endpointId, params, formData, fileEntries } = input;

    // Check if this is a price-only request
    const isPriceCalc = params._priceCalc === true || params._priceCalc === 'true';
    delete params._priceCalc;

    // Optional tester job id: when the client pre-created a 'sending' stub, reuse
    // it so the job updates in place instead of creating a duplicate row.
    const providedJobId = typeof params._jobId === 'string' ? params._jobId : undefined;
    delete params._jobId;
    // From here on the stub must never be left in 'sending': the outer catch and
    // every early return below mark it failed.
    state.persistedJobId = providedJobId;
    const failEarly = async (error: string, status: number): Promise<ProxyResult> => {
      if (providedJobId) {
        await store.updateJob(providedJobId, { status: 'failed', error, completedAt: new Date().toISOString() });
      }
      return { status, body: { error } };
    };

    // Tester-only control: walk every page of a paginated GET and merge the
    // results into one response. deAPI caps `limit` at 50, so this is the only
    // way to see more than 50 items at once. Deleted from params so it is never
    // forwarded to the API as a query param.
    const fetchAllRequested = params._fetchAll === true || params._fetchAll === 'true';
    delete params._fetchAll;

    // Validate endpoint
    const endpoint = getEndpointById(endpointId);
    if (!endpoint) {
      return await failEarly(`Unknown endpoint: ${endpointId}`, 400);
    }

    // A quote either way: the "Check Price" button on a generation form, or an
    // endpoint that is itself a /price path. Both are logged as price checks.
    const isQuote = isPriceCalc || endpoint.priceOnly === true;

    // Inline prompt booster: `enhance_prompt` travels with the generation
    // request itself. The /price endpoints do not accept it, so it is stripped
    // from every price payload and the boost fee is quoted separately (below).
    const boostFlag = params[INLINE_BOOST_FIELD];
    const boostRequested =
      supportsInlineBoost(endpoint.path) &&
      (boostFlag === true || boostFlag === 'true' || boostFlag === '1' || boostFlag === 1);
    if (isPriceCalc && boostFlag !== undefined) {
      delete params[INLINE_BOOST_FIELD];
      formData?.delete(INLINE_BOOST_FIELD);
    }
    if (isPriceCalc) {
      for (const field of WEBHOOK_FIELDS) {
        delete params[field];
        formData?.delete(field);
      }
    }

    // A price check arrives with the same files as the request it quotes. Where
    // the /price contract takes a count instead (reference lists), swap the
    // files for it. The uploads are still kept on the job below, so the check
    // can be duplicated back into the form with its references intact.
    if (isPriceCalc && formData) {
      const pricePayload = buildPriceFilePayload(endpoint.params, fileEntries);
      for (const field of pricePayload.dropped) {
        formData.delete(field);
        delete params[field];
      }
      for (const [name, count] of Object.entries(pricePayload.counts)) {
        formData.set(name, String(count));
        params[name] = count;
      }
    }

    // For price calculation, check if endpoint supports it
    if (isPriceCalc && (!endpoint.hasPriceCalc || !endpoint.priceCalcPath)) {
      return await failEarly('Endpoint does not support price calculation', 400);
    }

    // Settings of the active profile
    const config = settings;
    if (!config.apiToken.trim()) {
      return await failEarly('API token not configured. Please set your token in settings.', 401);
    }

    // OpenAI-compatible endpoints: another base URL, same token. Chat and its
    // model list have typed SDK methods (client.chat, the client's oaiBaseUrl);
    // transcription is sent raw with the OAI URL as the base.
    const isOai = endpoint.api === 'oai';
    const oaiUrl = (config.oaiUrl ?? '').trim();
    if (isOai && !oaiUrl) {
      return await failEarly(
        'No OpenAI-compatible URL set for this profile (Settings → edit profile → OpenAI-compatible URL).',
        400
      );
    }
    const baseUrl = isOai ? oaiUrl : config.apiUrl;

    // Build request - use priceCalcPath if price calculation mode
    let targetPath = isPriceCalc ? endpoint.priceCalcPath! : endpoint.path;

    // Handle path parameters (e.g. /request-status/{request_id})
    const pathParams: Record<string, JsonValue> = {};
    targetPath = targetPath.replace(/\{(\w+)\}/g, (_, paramName) => {
      const value = params[paramName];
      if (value !== undefined && value !== null) {
        pathParams[paramName] = value;
        delete params[paramName]; // Remove from params so it doesn't go in query/body
      }
      return value !== undefined && value !== null ? String(value) : '';
    });

    const url = baseUrl.replace(/\/$/, '') + targetPath;

    // All deAPI traffic goes through the SDK (one attempt, raw traffic recorded).
    // sdk transport: the endpoint's typed SDK method; raw: client.request()
    // (client.http.request for a multipart body or the OAI base).
    const transport = config.apiTransport;
    const fillModelDefaults = !isOai && transport === 'sdk' && config.sdkFillModelDefaults;
    const typedOai = isOai && transport === 'sdk' && 'call' in sdkBinding(endpoint.id, 'submit');
    let session: DeapiSession;
    try {
      session = createSession(
        typedOai
          ? { fillModelDefaults: false, oaiUrl }
          : isOai
            ? { fillModelDefaults: false, apiUrl: oaiUrl }
            : { fillModelDefaults }
      );
    } catch (err) {
      // A malformed profile API URL: a settings problem, not a server fault.
      return await failEarly(err instanceof Error ? err.message : 'Invalid API configuration', 400);
    }
    const { client, recorder } = session;

    // Body for the SDK's low-level request, plus a readable copy for the log.
    // These headers are only the pre-send placeholder logged on the job stub;
    // the recorded request (with the SDK's actual headers) replaces it below.
    const headers: Record<string, string> = { Authorization: 'Bearer ***' };
    let sendOptions: RequestOptions;
    let bodyForLog: JsonValue;

    // The chat form's fields become an OpenAI chat body (messages, stream
    // options); it is also what the job is logged with.
    if (isOai && endpoint.id === OAI_CHAT_ENDPOINT) {
      const chatBody = oaiChatBody(params);
      for (const key of Object.keys(params)) delete params[key];
      Object.assign(params, chatBody);
    }
    // Web search / contents: the flat form becomes the API body (`include`,
    // URL and domain lists). Done here, so the request, its estimate and a
    // Check Price all send the same body.
    const webPayload = webBody(endpoint.id, params);
    if (webPayload) {
      for (const key of Object.keys(params)) delete params[key];
      Object.assign(params, webPayload);
    }

    if (endpoint.contentType === 'multipart' && formData) {
      // Remove our internal fields
      formData.delete('_endpointId');
      formData.delete('_priceCalc');
      formData.delete('_jobId');
      if (isOai) dropEmptyFormFields(formData);
      // Sent unchanged as the SDK's raw `body`: stays multipart even without
      // files, with the original field order (ordered reference lists).
      sendOptions = { body: formData };
      bodyForLog = describeFormData(formData);
    } else {
      headers['Content-Type'] = 'application/json';
      sendOptions = endpoint.method === 'POST' ? { json: params } : {};
      bodyForLog = maskSecretFields(params);
    }

    // Only paginate GETs - the flag is meaningless for a POST body, and a price
    // pre-calculation is a single POST regardless.
    const shouldFetchAllPages = fetchAllRequested && endpoint.method === 'GET' && !isPriceCalc;

    // Add query params for GET requests
    let finalUrl = url;
    if (endpoint.method === 'GET' && Object.keys(params).length > 0) {
      const query = toQuery(params);
      sendOptions.params = query;
      finalUrl = url + '?' + new URLSearchParams(query).toString();
    }

    // In "fetch all pages" mode the walker owns page/limit. Log the first page
    // it will actually request; `_tester.pages_fetched` on the response records
    // how many followed.
    let pagedQuery: Record<string, string> = {};
    if (shouldFetchAllPages) {
      pagedQuery = toQuery(params, ['page', 'limit']);
      const firstPage = new URLSearchParams(pagedQuery);
      firstPage.set('limit', String(PAGE_LIMIT));
      firstPage.set('page', '1');
      finalUrl = `${url}?${firstPage.toString()}`;
    }

    // Inputs of the typed SDK call (sdk transport). Form values without the
    // "[File: ...]" placeholders; the files themselves travel separately.
    const fileFields = new Set(fileEntries.map((f) => f.field));
    const formParams: Record<string, JsonValue> = {};
    for (const [key, value] of Object.entries(params)) {
      if (!fileFields.has(key)) formParams[key] = value;
    }
    const pricePayload = buildPriceFilePayload(endpoint.params, fileEntries);
    const dispatchInput = (signal?: AbortSignal): DispatchInput => ({
      endpoint,
      params: formParams,
      pathParams,
      // A price check carries the quote's files (reference lists became counts).
      files: isPriceCalc ? pricePayload.files : fileEntries,
      signal,
    });

    // Fetch estimated price if endpoint supports price calculation (skip if this IS a price calc request)
    let estimatedPrice: number | undefined;
    let estimateBreakdown: { base?: number; boost?: number } | undefined;
    const estimateBinding = transport === 'sdk' ? sdkBinding(endpoint.id, 'price') : undefined;
    if (!isPriceCalc && endpoint.hasPriceCalc && estimateBinding && 'call' in estimateBinding) {
      // The quote takes the same values minus the job-only fields; reference
      // lists go as counts (as on the raw path).
      const estimateParams: Record<string, JsonValue> = { ...formParams, ...pricePayload.counts };
      for (const field of [INLINE_BOOST_FIELD, ...WEBHOOK_FIELDS]) delete estimateParams[field];
      try {
        const call = await recorder.run(() =>
          estimateBinding.call(client, { endpoint, params: estimateParams, pathParams, files: pricePayload.files })
        );
        const res = call.exchange?.response;
        console.log(`[deapi-tester] Price (${estimateBinding.method}):`, res?.status, res?.text.slice(0, 300));
        const quoted = (call.value as { price?: unknown } | undefined)?.price;
        if (call.error === undefined && typeof quoted === 'number') estimatedPrice = quoted;
      } catch (priceErr) {
        console.error('[deapi-tester] Price calculation failed:', priceErr);
      }
    } else if (!isPriceCalc && endpoint.hasPriceCalc && endpoint.priceCalcPath) {
      try {
        console.log(
          '[deapi-tester] Fetching price from:',
          config.apiUrl.replace(/\/$/, '') + endpoint.priceCalcPath
        );

        let priceOptions: RequestOptions;
        if (endpoint.contentType === 'multipart') {
          // The price endpoint validates the SAME payload as the main request,
          // including uploaded file(s). Sending JSON with "[File: ...]" placeholder
          // strings fails with 422 ("The image field must be a file."), so mirror
          // the real multipart payload (fields + actual files). Built as FormData
          // and passed as the raw `body` so it stays multipart even without files.
          const priceForm = new FormData();
          for (const [key, value] of Object.entries(params)) {
            if (fileEntries.some((f) => f.field === key)) continue; // skip file placeholders
            if (key === INLINE_BOOST_FIELD || WEBHOOK_FIELDS.includes(key)) continue; // not part of the /price contract
            if (value !== undefined && value !== null) {
              priceForm.append(key, String(value));
            }
          }
          // Reference lists are quoted by count, not by upload.
          const pricePayload = buildPriceFilePayload(endpoint.params, fileEntries);
          for (const [name, count] of Object.entries(pricePayload.counts)) {
            priceForm.append(name, String(count));
          }
          for (const { field, file } of pricePayload.files) {
            priceForm.append(field, file);
          }
          priceOptions = { body: priceForm };
        } else {
          const priceParams = { ...params };
          delete priceParams[INLINE_BOOST_FIELD]; // not part of the /price contract
          for (const field of WEBHOOK_FIELDS) delete priceParams[field];
          priceOptions = { json: priceParams };
        }

        // A failed or non-JSON price response does not fail the request, it
        // only skips the estimate.
        const priceCall = await recorder.run(() =>
          client.http.post<{ price?: number; data?: { price?: number } }>(
            endpoint.priceCalcPath!,
            priceOptions
          )
        );
        const priceRes = priceCall.exchange?.response;
        console.log('[deapi-tester] Price response:', priceRes?.status, priceRes?.text.slice(0, 300));
        // Most price endpoints return { data: { price } }; prompt-enhancement
        // returns a top-level { price }.
        const price = priceCall.value?.data?.price ?? priceCall.value?.price;
        if (priceCall.error === undefined && price !== undefined) {
          estimatedPrice = price;
        }
      } catch (priceErr) {
        console.error('[deapi-tester] Price calculation failed:', priceErr);
      }
    }

    // The inline boost is charged separately from the inference: the job's
    // reported `price` covers the inference only (verified against the live
    // API). So quote the boost on the side and keep it out of the estimate the
    // final price is compared against, rather than folding it in.
    if (!isPriceCalc && boostRequested) {
      const boostType = enhancementTypeForPath(endpoint.path);
      const modelSlug = typeof params.model === 'string' ? params.model : undefined;
      const promptText = typeof params.prompt === 'string' ? params.prompt : undefined;
      if (boostType && modelSlug && promptText) {
        const boostPrice = await fetchInlineBoostPrice(session, {
          type: boostType,
          modelSlug,
          prompt: promptText,
          negativePrompt:
            typeof params.negative_prompt === 'string' ? params.negative_prompt : undefined,
          image: fileEntries.find((f) => f.file.type.startsWith('image/'))?.file,
        });
        if (boostPrice !== undefined) {
          estimateBreakdown = { base: estimatedPrice, boost: boostPrice };
        }
      }
    }

    // Persist uploaded files (content-addressed) so the request can be duplicated
    // later with its files intact — price checks included, since they are logged
    // as jobs too. Reading a File's bytes does not consume it, so formData is
    // still sent to deAPI below.
    const uploadedFiles: UploadedFile[] | undefined =
      fileEntries.length > 0 ? await store.saveUploads(fileEntries) : undefined;

    // Create or reuse the job entry before making the request. When the client
    // pre-created a 'sending' stub (providedJobId), update it in place so the row
    // transitions sending -> pending without duplicating. Price-only checks are
    // logged the same way (flagged with isPriceCheck) so the /price endpoints can
    // be exercised — and their request/response inspected — from the jobs list.
    const jobId = providedJobId || store.generateJobId();
    // Store the actual API path (without leading slash) as endpointId
    const jobEndpointId = jobPathOf(endpoint, targetPath);
    const job: Job = {
      id: jobId,
      requestId: '', // Will be updated after response
      endpointId: jobEndpointId,
      params: maskSecretFields({ ...pathParams, ...params }), // path params included; secrets masked
      rawRequest: {
        method: endpoint.method,
        url: finalUrl,
        headers: { ...headers, Authorization: 'Bearer ***' }, // Mask token in logs
        body: bodyForLog,
      },
      uploadedFiles,
      status: 'pending',
      createdAt: new Date().toISOString(),
      costCredits: estimatedPrice,
      estimateBreakdown,
      isPriceCheck: isQuote || undefined,
    };
    if (providedJobId) {
      // Preserve the stub's original createdAt (set when the user clicked Execute).
      const jobUpdate: Partial<Job> = { ...job };
      delete jobUpdate.createdAt;
      const updated = await store.updateJob(jobId, jobUpdate);
      // Stub missing (e.g. cleared before the request ran) — fall back to creating it.
      if (!updated) await store.addJob(job);
    } else {
      await store.addJob(job);
    }
    state.persistedJobId = jobId;

    // Make request to deAPI
    const controller = new AbortController();
    // The page walker makes up to MAX_PAGES sequential requests, so it gets a
    // larger budget than a single call (each attempt also has the SDK's 30 s).
    const timeoutId = setTimeout(() => controller.abort(), shouldFetchAllPages ? 60000 : 30000);
    const firstExchangeIndex = recorder.exchanges.length;

    // What happened, SDK-first in the sdk transport (see lib/proxy-sdk): the
    // typed return value / typed error decide; the recorded traffic only fills
    // the inspector.
    let outcome: CallOutcome;
    let sdkInfo: SdkCallInfo;
    // The request to report; default: the first one this call made.
    let sentRequest: RecordedRequest | undefined;

    // The typed SDK method for this call (sdk transport), or why there is none.
    const binding =
      transport !== 'sdk'
        ? { raw: 'raw transport (API transport setting)' }
        : shouldFetchAllPages
          ? endpoint.id === 'models'
            ? MODELS_LIST_ALL
            : { raw: 'tester page walk (no SDK method)' }
          : sdkBinding(endpoint.id, isPriceCalc ? 'price' : 'submit');

    // The SDK refused the call before sending anything (its own validation, e.g.
    // an id that could reach another endpoint): no HTTP request, no response.
    const rejectLocally = async (reason: string, info: SdkCallInfo): Promise<ProxyResult> => {
      const message = `SDK rejected the request before sending: ${reason}`;
      job.rawRequest = {
        ...job.rawRequest,
        headers: {},
        body: { _not_sent: 'No HTTP request was made.', form_values: job.rawRequest.body },
      };
      await store.updateJob(jobId, {
        rawRequest: job.rawRequest,
        status: 'failed',
        error: message,
        rawResponse: null,
        sdk: info,
        completedAt: new Date().toISOString(),
      });
      return { status: 400, body: {
        success: false,
        jobId,
        error: message,
        rawRequest: job.rawRequest,
        rawResponse: null,
        sdk: info,
      } };
    };

    // The OAI answer to read (SSE, OpenAI error envelope, cost header).
    let oaiResponse: RecordedResponse | undefined;

    try {
      if ('call' in binding) {
        const kind = isPriceCalc || endpoint.priceOnly ? 'price' : 'submit';
        const result = await sendViaSdk(session, binding, dispatchInput(controller.signal), targetPath, kind, fillModelDefaults);
        sdkInfo = { ...result.sdk, runtime: settings.runtime };
        sentRequest = result.request;

        if (!result.outcome) {
          const rejected = await rejectLocally(result.sdk.error?.message || result.sdk.error?.className || 'Error', sdkInfo);
          sentRequest = job.rawRequest;
          return rejected;
        }

        outcome = result.outcome;
        if (isOai) oaiResponse = result.targets[result.targets.length - 1]?.response;
        if (binding === MODELS_LIST_ALL && outcome.ok) {
          // The SDK walked the pages; report its merged (parsed) list.
          const models = Array.isArray(result.value) ? result.value : [];
          outcome = {
            ...outcome,
            rawResponse: {
              data: asJson(models),
              _tester: {
                merged_pages: true,
                sdk_method: binding.method,
                pages_fetched: result.targets.length,
                items: models.length,
              },
            },
          };
        }
      } else if (shouldFetchAllPages) {
        sdkInfo = { transport, method: 'client.http.get', rawReason: binding.raw };
        const paged = await fetchAllPages(session, targetPath, {
          query: pagedQuery,
          signal: controller.signal,
        });
        outcome = paged.ok
          ? {
              ok: true,
              status: 200,
              rawResponseHeaders: {},
              rawResponse: {
                data: asJson(paged.data),
                meta: asJson(paged.meta ?? null),
                // Marker so the inspector never reads this as a verbatim API
                // response - it is N page responses merged by the tester. `meta` is
                // carried over from the LAST page, hence current_page === last_page.
                _tester: {
                  merged_pages: true,
                  pages_fetched: paged.pagesFetched,
                  items: paged.data.length,
                  truncated: paged.truncated,
                },
              },
            }
          : outcomeFromRawBody(asJson(paged.body), paged.status, {});
      } else {
        // Raw by definition: the outcome is read from the response body. JSON
        // and GET go through client.request() (the public raw call: its path is
        // checked, so a path value such as `..` cannot reach another endpoint);
        // a multipart body (sent as built, field order kept) and the OAI base
        // use the low-level client.http.request.
        const lowLevel = isOai || sendOptions.body !== undefined;
        sdkInfo = { transport, method: lowLevel ? 'client.http.request' : 'client.request', rawReason: binding.raw };
        let call: RecordedCall<unknown>;
        try {
          call = await recorder.run<unknown>(() =>
            lowLevel
              ? client.http.request(endpoint.method, targetPath, { ...sendOptions, signal: controller.signal })
              : client.request(endpoint.method, targetPath, {
                  json: sendOptions.json,
                  params: sendOptions.params,
                  signal: controller.signal,
                })
          );
        } catch (err) {
          // Only a request that got no HTTP response at all throws: a path the
          // SDK refuses is answered here, a transport failure in the outer catch.
          if (!isLocalSdkError(err)) throw err;
          sdkInfo = { ...sdkInfo, error: sdkErrorInfo(err, true) };
          const rejected = await rejectLocally(errorText(err), { ...sdkInfo, runtime: settings.runtime });
          sentRequest = job.rawRequest;
          return rejected;
        }
        outcome = outcomeFromRawCall(call);
        if (isOai) oaiResponse = call.exchange?.response;
      }

      // OAI answers: SSE streams and plain text are not JSON, errors are OpenAI
      // envelopes (shown in full: code and message), and the cost is checked
      // against X-DeAPI-Cost.
      if (oaiResponse) {
        const reading = readOaiResponse(oaiResponse);
        outcome = {
          ...outcome,
          ok: oaiResponse.status >= 200 && oaiResponse.status < 300 && reading.error === undefined,
          rawResponse: reading.rawResponse,
          error: reading.error ?? outcome.error,
          costCredits: reading.costCredits,
          requestId: undefined,
          quote: undefined,
        };
        if (!outcome.ok && outcome.error === undefined) outcome.error = `HTTP ${oaiResponse.status}`;
      }
    } finally {
      clearTimeout(timeoutId);
      // Log what was actually sent in place of the pre-send placeholder.
      const sent = sentRequest ?? recorder.exchanges[firstExchangeIndex]?.request;
      if (sent) {
        job.rawRequest = sent;
        await store.updateJob(jobId, { rawRequest: sent });
      }
    }
    sdkInfo.runtime = settings.runtime;
    job.sdk = sdkInfo;
    await store.updateJob(jobId, { sdk: sdkInfo });

    const rawResponse = outcome.rawResponse;
    const rawResponseHeaders = outcome.rawResponseHeaders;

    // Update job with response
    if (!outcome.ok) {
      const hint = unavailableHint(endpoint.id, outcome.status, rawResponse);
      const error = [outcome.error ?? `HTTP ${outcome.status}`, hint].filter(Boolean).join(' ');
      await store.updateJob(jobId, {
        rawResponse,
        rawResponseHeaders,
        status: 'failed',
        error,
        completedAt: new Date().toISOString(),
      });

      return { status: outcome.status, body: {
        success: false,
        jobId,
        error,
        rawRequest: job.rawRequest,
        rawResponse,
        sdk: sdkInfo,
      } };
    }

    // For async endpoints: the accepted job's request_id. A price check never
    // gets one (the /price endpoints answer synchronously), so it always falls
    // through to the sync completion path below.
    if (!isPriceCalc && endpoint.isAsync && outcome.requestId) {
      // A request_id means the job was accepted and QUEUED — not yet being
      // computed. Mark it 'pending' (waiting in queue), not 'processing'; the
      // realtime updates / reconciliation poll flip it to 'processing' once a
      // worker actually starts, then to completed/failed.
      await store.updateJob(jobId, {
        requestId: outcome.requestId,
        rawResponse,
        rawResponseHeaders,
        status: 'pending',
      });

      return { status: 200, body: {
        success: true,
        jobId,
        requestId: outcome.requestId,
        isAsync: true,
        rawRequest: job.rawRequest,
        rawResponse,
        sdk: sdkInfo,
      } };
    }

    // Price-only check with the inline boost enabled: the /price endpoint quotes
    // the inference alone, so quote the boost as well and expose base/boost/total
    // under `_tester`. The API payload itself stays verbatim.
    let priceCheckBoost: number | undefined;
    if (isPriceCalc && boostRequested) {
      const basePrice = outcome.quote?.amount;
      const boostType = enhancementTypeForPath(endpoint.path);
      const modelSlug = typeof params.model === 'string' ? params.model : undefined;
      const promptText = typeof params.prompt === 'string' ? params.prompt : undefined;
      if (boostType && modelSlug && promptText) {
        const boostPrice = await fetchInlineBoostPrice(session, {
          type: boostType,
          modelSlug,
          prompt: promptText,
          negativePrompt:
            typeof params.negative_prompt === 'string' ? params.negative_prompt : undefined,
          image: fileEntries.find((f) => f.file.type.startsWith('image/'))?.file,
        });
        if (boostPrice !== undefined) {
          priceCheckBoost = boostPrice;
          if (rawResponse && typeof rawResponse === 'object' && !Array.isArray(rawResponse)) {
            const previous = rawResponse._tester;
            rawResponse._tester = {
              ...(previous && typeof previous === 'object' && !Array.isArray(previous) ? previous : {}),
              base_price: basePrice ?? null,
              boost_price: boostPrice,
              total_price: (basePrice ?? 0) + boostPrice,
            };
          }
        }
      }
    }

    // For sync endpoints, mark as completed. costCredits only when the call
    // reports one (cost_credits, a quote or a balance); otherwise the estimate stays.
    const syncUpdateData: Partial<Job> = {
      rawResponse,
      rawResponseHeaders,
      status: 'completed',
      completedAt: new Date().toISOString(),
      resultUrl: outcome.resultUrl,
    };
    if (outcome.costCredits !== undefined) syncUpdateData.costCredits = outcome.costCredits;
    // A price check's answer IS its price — there is no estimate/final pair to
    // reconcile, so record the quote as the job's price (and the separately
    // billed boost fee alongside it, when the check asked for one).
    if (isQuote && outcome.quote) {
      syncUpdateData.finalPrice = { amount: outcome.quote.amount, isEstimated: outcome.quote.isEstimated };
      if (priceCheckBoost !== undefined) {
        syncUpdateData.estimateBreakdown = { base: outcome.quote.amount, boost: priceCheckBoost };
      }
    }
    await store.updateJob(jobId, syncUpdateData);

    return { status: 200, body: {
      success: true,
      jobId,
      isAsync: false,
      rawRequest: job.rawRequest,
      rawResponse,
      sdk: sdkInfo,
    } };

  } catch (error) {
    console.error('[deapi-tester] proxy request error:', error);
    const message = errorText(error);
    // Don't leave a pre-created job stuck (e.g. in 'sending'/'pending') when the
    // request throws before a response was recorded — mark it failed so the UI
    // reflects the error instead of spinning forever.
    if (state.persistedJobId) {
      await store.updateJob(state.persistedJobId, {
        status: 'failed',
        error: message,
        completedAt: new Date().toISOString(),
      });
    }
    return { status: 500, body: { error: message } };
  }
}
