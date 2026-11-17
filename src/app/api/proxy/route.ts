import { NextResponse } from 'next/server';
import { loadConfig } from '@/lib/config';
import { createDeapiClient, DeapiSession, describeFormData, RecordedRequest } from '@/lib/deapi-sdk';
import type { RequestOptions } from 'deapi-sdk';
import { addJob, generateJobId, updateJob } from '@/lib/storage';
import { saveUploadedFile } from '@/lib/upload-storage';
import { getEndpointById } from '@/lib/endpoint-registry';
import { fetchAllPages, PAGE_LIMIT } from '@/lib/pagination';
import { buildPriceFilePayload } from '@/lib/price-payload';
import {
  INLINE_BOOST_FIELD,
  enhancementTypeForPath,
  supportsInlineBoost,
} from '@/lib/prompt-enhancement';
import { MODELS_LIST_ALL, DispatchInput, sdkBinding } from '@/lib/sdk-dispatch';
import { asJson, sendViaSdk } from '@/lib/proxy-sdk';
import { Job, JsonValue, SdkCallInfo, UploadedFile } from '@/lib/types';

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

// POST /api/proxy - Proxy request to deAPI
export async function POST(request: Request) {
  // Track a persisted job so the outer catch can mark it failed instead of
  // leaving a pre-created 'sending' stub stuck forever on an unexpected error.
  let persistedJobId: string | undefined;
  try {
    const contentType = request.headers.get('content-type') || '';
    let endpointId: string;
    let params: Record<string, JsonValue>;
    let formData: FormData | null = null;
    const fileEntries: { field: string; file: File }[] = [];

    // Parse request based on content type
    if (contentType.includes('multipart/form-data')) {
      formData = await request.formData();
      endpointId = formData.get('_endpointId') as string;
      params = {};

      // Convert FormData to params object (excluding files for logging)
      formData.forEach((value, key) => {
        if (key !== '_endpointId' && !(value instanceof File)) {
          params[key] = value;
        } else if (value instanceof File) {
          params[key] = `[File: ${value.name}]`;
          fileEntries.push({ field: key, file: value });
        }
      });
    } else {
      const body = await request.json();
      endpointId = body._endpointId;
      params = { ...body };
      delete params._endpointId;
    }

    // Check if this is a price-only request
    const isPriceCalc = params._priceCalc === true || params._priceCalc === 'true';
    delete params._priceCalc;

    // Optional tester job id: when the client pre-created a 'sending' stub, reuse
    // it so the job updates in place instead of creating a duplicate row.
    const providedJobId = typeof params._jobId === 'string' ? params._jobId : undefined;
    delete params._jobId;
    // From here on the stub must never be left in 'sending': the outer catch and
    // every early return below mark it failed.
    persistedJobId = providedJobId;
    const failEarly = (error: string, status: number) => {
      if (providedJobId) {
        updateJob(providedJobId, { status: 'failed', error, completedAt: new Date().toISOString() });
      }
      return NextResponse.json({ error }, { status });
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
      return failEarly(`Unknown endpoint: ${endpointId}`, 400);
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
      return failEarly('Endpoint does not support price calculation', 400);
    }

    // Load config
    const config = loadConfig();
    if (!config.apiToken.trim()) {
      return failEarly('API token not configured. Please set your token in settings.', 401);
    }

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

    const url = config.apiUrl.replace(/\/$/, '') + targetPath;

    // All deAPI traffic goes through the SDK (one attempt, raw traffic recorded).
    // sdk transport: the endpoint's typed SDK method; raw: client.http.request.
    const transport = config.apiTransport;
    const fillModelDefaults = transport === 'sdk' && config.sdkFillModelDefaults;
    let session: DeapiSession;
    try {
      session = createDeapiClient({ apiUrl: config.apiUrl, apiToken: config.apiToken, fillModelDefaults });
    } catch (err) {
      // A malformed profile API URL: a settings problem, not a server fault.
      return failEarly(err instanceof Error ? err.message : 'Invalid API configuration', 400);
    }
    const { client, recorder } = session;

    // Body for the SDK's low-level request, plus a readable copy for the log.
    // These headers are only the pre-send placeholder logged on the job stub;
    // the recorded request (with the SDK's actual headers) replaces it below.
    const headers: Record<string, string> = { Authorization: 'Bearer ***' };
    let sendOptions: RequestOptions;
    let bodyForLog: JsonValue;

    if (endpoint.contentType === 'multipart' && formData) {
      // Remove our internal fields
      formData.delete('_endpointId');
      formData.delete('_priceCalc');
      formData.delete('_jobId');
      // Sent unchanged as the SDK's raw `body`: stays multipart even without
      // files, with the original field order (ordered reference lists).
      sendOptions = { body: formData };
      bodyForLog = describeFormData(formData);
    } else {
      headers['Content-Type'] = 'application/json';
      sendOptions = endpoint.method === 'POST' ? { json: params } : {};
      bodyForLog = params;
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
    let uploadedFiles: UploadedFile[] | undefined;
    if (fileEntries.length > 0) {
      uploadedFiles = [];
      for (const { field, file } of fileEntries) {
        const buffer = Buffer.from(await file.arrayBuffer());
        uploadedFiles.push(saveUploadedFile(buffer, file.name, file.type, field));
      }
    }

    // Create or reuse the job entry before making the request. When the client
    // pre-created a 'sending' stub (providedJobId), update it in place so the row
    // transitions sending -> pending without duplicating. Price-only checks are
    // logged the same way (flagged with isPriceCheck) so the /price endpoints can
    // be exercised — and their request/response inspected — from the jobs list.
    const jobId = providedJobId || generateJobId();
    // Store the actual API path (without leading slash) as endpointId
    const jobEndpointId = targetPath.replace(/^\//, '');
    const job: Job = {
      id: jobId,
      requestId: '', // Will be updated after response
      endpointId: jobEndpointId,
      params: { ...pathParams, ...params }, // Include path params in logged params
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
      const updated = updateJob(jobId, jobUpdate);
      // Stub missing (e.g. cleared before the proxy ran) — fall back to creating it.
      if (!updated) addJob(job);
    } else {
      addJob(job);
    }
    persistedJobId = jobId;

    // Make request to deAPI
    const controller = new AbortController();
    // The page walker makes up to MAX_PAGES sequential requests, so it gets a
    // larger budget than a single call (each attempt also has the SDK's 30 s).
    const timeoutId = setTimeout(() => controller.abort(), shouldFetchAllPages ? 60000 : 30000);
    const firstExchangeIndex = recorder.exchanges.length;

    let rawResponse;
    let rawResponseHeaders: Record<string, string> = {};
    let responseOk: boolean;
    let responseStatus: number;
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

    try {
      if ('call' in binding) {
        const result = await sendViaSdk(session, binding, dispatchInput(controller.signal), targetPath, fillModelDefaults);
        sdkInfo = result.sdk;
        sentRequest = result.request;

        if (!result.response) {
          // The SDK refused the call before sending anything (its own
          // validation): no HTTP request, no response.
          const message = `SDK rejected the request before sending: ${result.sdk.error?.message ?? 'unknown error'}`;
          sentRequest = {
            ...job.rawRequest,
            headers: {},
            body: { _not_sent: 'No HTTP request was made.', form_values: job.rawRequest.body },
          };
          job.rawRequest = sentRequest;
          updateJob(jobId, {
            status: 'failed',
            error: message,
            rawResponse: null,
            sdk: sdkInfo,
            completedAt: new Date().toISOString(),
          });
          return NextResponse.json({
            success: false,
            jobId,
            error: message,
            rawRequest: job.rawRequest,
            rawResponse: null,
            sdk: sdkInfo,
          }, { status: 400 });
        }

        const response = result.response;
        responseOk = response.ok;
        responseStatus = response.status;
        rawResponseHeaders = response.headers;
        if (binding === MODELS_LIST_ALL && response.ok) {
          // The SDK walked the pages; report its merged (parsed) list.
          const models = Array.isArray(result.value) ? result.value : [];
          rawResponse = {
            data: asJson(models),
            _tester: {
              merged_pages: true,
              sdk_method: binding.method,
              pages_fetched: result.targets.length,
              items: models.length,
            },
          };
        } else {
          try {
            rawResponse = JSON.parse(response.text);
          } catch {
            rawResponse = {
              error: `Non-JSON response from API (HTTP ${response.status})`,
              status: response.status,
              body: response.text.slice(0, 4000),
            };
          }
        }
      } else if (shouldFetchAllPages) {
        sdkInfo = { transport, method: 'client.http.get', rawReason: binding.raw };
        const paged = await fetchAllPages(session, targetPath, {
          query: pagedQuery,
          signal: controller.signal,
        });

        responseOk = paged.ok;
        if (paged.ok) {
          responseStatus = 200;
          rawResponse = {
            data: paged.data,
            meta: paged.meta,
            // Marker so the inspector never reads this as a verbatim API
            // response - it is N page responses merged by the tester. `meta` is
            // carried over from the LAST page, hence current_page === last_page.
            _tester: {
              merged_pages: true,
              pages_fetched: paged.pagesFetched,
              items: paged.data.length,
              truncated: paged.truncated,
            },
          };
        } else {
          responseStatus = paged.status;
          rawResponse = paged.body;
        }
      } else {
        sdkInfo = { transport, method: 'client.http.request', rawReason: binding.raw };
        // The SDK maps HTTP errors to typed errors; the recorder keeps the raw
        // response either way, and that is what the tester reports. Only a
        // request that got no HTTP response at all throws (-> outer catch).
        const call = await recorder.run(() =>
          client.http.request(endpoint.method, targetPath, { ...sendOptions, signal: controller.signal })
        );
        const response = call.exchange?.response;
        if (!response) throw call.error ?? new Error('No response from API');

        responseOk = response.ok;
        responseStatus = response.status;

        // deAPI (or a gateway/proxy in front of it) can return a non-JSON body on
        // errors - an HTML 500/502 page, a plain string. Parse defensively so we
        // surface the real HTTP status + a body snippet instead.
        try {
          rawResponse = JSON.parse(response.text);
        } catch {
          rawResponse = {
            error: `Non-JSON response from API (HTTP ${response.status})`,
            status: response.status,
            body: response.text.slice(0, 4000),
          };
        }

        // Response headers so the UI can optionally display them
        rawResponseHeaders = response.headers;
      }
    } finally {
      clearTimeout(timeoutId);
      // Log what was actually sent in place of the pre-send placeholder.
      const sent = sentRequest ?? recorder.exchanges[firstExchangeIndex]?.request;
      if (sent) {
        job.rawRequest = sent;
        updateJob(jobId, { rawRequest: sent });
      }
    }
    job.sdk = sdkInfo;
    updateJob(jobId, { sdk: sdkInfo });

    // Update job with response
    if (!responseOk) {
      updateJob(jobId, {
        rawResponse,
        rawResponseHeaders,
        status: 'failed',
        error: rawResponse.error || rawResponse.message || `HTTP ${responseStatus}`,
        completedAt: new Date().toISOString(),
      });

      return NextResponse.json({
        success: false,
        jobId,
        error: rawResponse.error || rawResponse.message || `HTTP ${responseStatus}`,
        rawRequest: job.rawRequest,
        rawResponse,
        sdk: sdkInfo,
      }, { status: responseStatus });
    }

    // For async endpoints, extract request_id. A price check never gets one (the
    // /price endpoints answer synchronously), so it always falls through to the
    // sync completion path below.
    if (!isPriceCalc && endpoint.isAsync && rawResponse.data?.request_id) {
      // A request_id means the job was accepted and QUEUED — not yet being
      // computed. Mark it 'pending' (waiting in queue), not 'processing'; the
      // WebSocket / reconciliation poll flips it to 'processing' once a worker
      // actually starts, then to completed/failed. This avoids the misleading
      // "processing" flash (and the processing -> pending regression) right after
      // submit.
      updateJob(jobId, {
        requestId: rawResponse.data.request_id,
        rawResponse,
        rawResponseHeaders,
        status: 'pending',
      });

      return NextResponse.json({
        success: true,
        jobId,
        requestId: rawResponse.data.request_id,
        isAsync: true,
        rawRequest: job.rawRequest,
        rawResponse,
        sdk: sdkInfo,
      });
    }

    // Price-only check with the inline boost enabled: the /price endpoint quotes
    // the inference alone, so quote the boost as well and expose base/boost/total
    // under `_tester`. The API payload itself stays verbatim.
    let priceCheckBoost: number | undefined;
    if (isPriceCalc && boostRequested && responseOk) {
      const basePrice = rawResponse?.data?.price ?? rawResponse?.price;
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
          rawResponse._tester = {
            ...(rawResponse._tester || {}),
            base_price: basePrice,
            boost_price: boostPrice,
            total_price: (typeof basePrice === 'number' ? basePrice : 0) + boostPrice,
          };
        }
      }
    }

    // For sync endpoints, mark as completed
    // Only update costCredits if API returns it, otherwise keep the estimated price
    const syncUpdateData: Record<string, unknown> = {
      rawResponse,
      rawResponseHeaders,
      status: 'completed',
      completedAt: new Date().toISOString(),
      resultUrl: rawResponse.data?.result_url,
    };
    // Check for cost_credits (regular response), price (price-calculation), or balance (balance check)
    if (rawResponse.data?.cost_credits !== undefined) {
      syncUpdateData.costCredits = rawResponse.data.cost_credits;
    } else if (rawResponse.data?.price !== undefined) {
      syncUpdateData.costCredits = rawResponse.data.price;
    } else if (rawResponse.data?.balance !== undefined) {
      syncUpdateData.costCredits = rawResponse.data.balance;
    }
    // A price check's answer IS its price — there is no estimate/final pair to
    // reconcile, so record the quote as the job's price (and the separately
    // billed boost fee alongside it, when the check asked for one).
    if (isQuote) {
      const quoted = rawResponse.data?.price ?? rawResponse.price;
      if (typeof quoted === 'number') {
        syncUpdateData.finalPrice = {
          amount: quoted,
          isEstimated: (rawResponse.data?.is_estimated ?? rawResponse.is_estimated) === true,
        };
        if (priceCheckBoost !== undefined) {
          syncUpdateData.estimateBreakdown = { base: quoted, boost: priceCheckBoost };
        }
      }
    }
    updateJob(jobId, syncUpdateData);

    return NextResponse.json({
      success: true,
      jobId,
      isAsync: false,
      rawRequest: job.rawRequest,
      rawResponse,
      sdk: sdkInfo,
    });

  } catch (error) {
    console.error('[deapi-tester] POST /api/proxy error:', error);
    const errorMessage = error instanceof Error ? error.message : 'Unknown error';
    // Don't leave a pre-created job stuck (e.g. in 'sending'/'pending') when the
    // request throws before a response was recorded — mark it failed so the UI
    // reflects the error instead of spinning forever.
    if (persistedJobId) {
      updateJob(persistedJobId, {
        status: 'failed',
        error: errorMessage,
        completedAt: new Date().toISOString(),
      });
    }
    return NextResponse.json(
      { error: errorMessage },
      { status: 500 }
    );
  }
}
